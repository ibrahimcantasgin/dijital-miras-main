import React, { useCallback, useEffect, useState } from 'react';
import { Download, Copy, Check, Plus, Trash2, AlertTriangle } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { apiRequest } from '../../services/api.js';
import {
  buildShareCardText,
  decryptAsset,
  decryptTextCompact,
  encryptAsset,
  encryptTextCompact,
  generateVaultKeyBytes,
  splitVaultKey,
  wrapVaultKey,
} from '../../crypto/index.js';
import { maskEmail, normalizeEmailAscii } from '../../services/format.js';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import { ProgressBar } from '../../components/ProgressBar.jsx';
import tr from '../../locales/tr.json';

/**
 * UC-06 Anahtar Parçalarını Dağıt — Şekil 3.3 birebir tasarım, FR-4.4.1..FR-4.4.10
 */
export function GuardiansPage() {
  const { masterKeyBytes, activeVault, activeVaultUnlocked, loadOwnerVaults, cryptoSupport } =
    useAuth();

  const [guardians, setGuardians] = useState([]);
  const [dahaOnceOlusturuldu, setDahaOnceOlusturuldu] = useState(false);
  const [thresholdK, setThresholdK] = useState(2);

  // Yeni güvenilir kişi ekleme
  const [showAddForm, setShowAddForm] = useState(false);
  const [ad, setAd] = useState('');
  const [eposta, setEposta] = useState('');
  const [addErrors, setAddErrors] = useState({});

  // Tablo 4.8 A3: Parça kartları YALNIZCA tarayıcı belleğinde tutulur! Sayfa kapanınca silinir.
  const [memoryCards, setMemoryCards] = useState({}); // kisiNo -> { parcaNo, indeks, parcaKodu, taahhutOzeti, guvenilirKisiAd }
  const [copiedId, setCopiedId] = useState(null);

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ label: '', percent: 0 });
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const isLocked =
    activeVault?.durum === 'ONAY_SURECINDE' || activeVault?.durum === 'TALEBE_ACIK';

  const fetchGuardians = useCallback(async () => {
    if (!activeVault) {
      setGuardians([]);
      return;
    }
    try {
      const data = await apiRequest(`/vaults/${activeVault.kasaNo}/guardians`);
      setDahaOnceOlusturuldu(Boolean(data.dahaOnceOlusturuldu));
      if (data.esikK) setThresholdK(data.esikK);

      const list = [];
      for (const g of data.guvenilirKisiler || []) {
        let decodedName = g.eposta;
        if (activeVaultUnlocked?.vaultKeyBytes) {
          try {
            decodedName = await decryptTextCompact(
              activeVaultUnlocked.vaultKeyBytes,
              g.sifreliAd
            );
          } catch {
            // ignore
          }
        }
        list.push({ ...g, ad: decodedName });
      }
      setGuardians(list);
    } catch (err) {
      setError(err.message);
    }
  }, [activeVault, activeVaultUnlocked]);

  useEffect(() => {
    fetchGuardians();
  }, [fetchGuardians]);

  const n = guardians.length;
  // FR-4.4.1 & Şekil 3.3: 2 <= K <= N <= 10 denetimi
  let thresholdError = '';
  if (n < 2) {
    thresholdError = 'Parça oluşturmak için en az 2 güvenilir kişi ekleyin (2 ≤ K ≤ N ≤ 10).';
  } else if (n > 10) {
    thresholdError = 'En fazla 10 güvenilir kişi eklenebilir.';
  } else if (thresholdK < 2) {
    thresholdError = 'Eşik (K) en az 2 olmalıdır (2 ≤ K ≤ N).';
  } else if (thresholdK > n) {
    thresholdError = tr.validation.kGreaterThanN;
  }

  const hasUndeliveredWithoutMemory =
    guardians.some((g) => g.parcaDurumu === 'DAGITIM_BEKLIYOR' && !memoryCards[g.kisiNo]);

  async function handleAddGuardian(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    const errs = {};
    const cleanEmail = normalizeEmailAscii(eposta);
    if (!ad.trim()) errs.ad = tr.validation.required;
    if (!cleanEmail || !cleanEmail.includes('@')) errs.eposta = tr.validation.invalidEmail;
    setAddErrors(errs);
    if (Object.keys(errs).length > 0) return;

    if (!activeVaultUnlocked?.vaultKeyBytes) {
      setError('Önce kasanın kilidini ana parolanızla açın.');
      return;
    }

    setBusy(true);
    try {
      const sifreliAd = await encryptTextCompact(activeVaultUnlocked.vaultKeyBytes, ad.trim());
      await apiRequest(`/vaults/${activeVault.kasaNo}/guardians`, {
        method: 'POST',
        body: { eposta: cleanEmail, sifreliAd },
      });
      setAd('');
      setEposta('');
      setShowAddForm(false);
      await fetchGuardians();
      setSuccess('Güvenilir kişi eklendi.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveGuardian(kisiNo) {
    setError('');
    try {
      await apiRequest(`/vaults/${activeVault.kasaNo}/guardians/${kisiNo}`, { method: 'DELETE' });
      await loadOwnerVaults();
      await fetchGuardians();
    } catch (err) {
      setError(err.message);
    }
  }

  async function executeDistribute() {
    if (!activeVault || !activeVaultUnlocked?.vaultKeyBytes || !masterKeyBytes) return;
    setConfirmOpen(false);
    setBusy(true);
    setError('');
    setSuccess('');

    try {
      let targetVaultKey = activeVaultUnlocked.vaultKeyBytes;
      let nextVersion = activeVault.anahtarSurumu;
      let reencryptPayload = {};

      if (dahaOnceOlusturuldu) {
        // Tablo 4.8 A2 & FR-4.4.7..FR-4.4.9: Yeniden dağıtımda yeni 256-bit kasa anahtarı üret,
        // tüm varlıkları ve şifreli adları tarayıcıda yeniden şifrele!
        setProgress({ label: 'Yeni 256-bit kasa anahtarı üretiliyor ve varlıklar yeniden şifreleniyor...', percent: 30 });
        const oldKey = activeVaultUnlocked.vaultKeyBytes;
        targetVaultKey = generateVaultKeyBytes();
        nextVersion = activeVault.anahtarSurumu + 1;

        const [assetsRes, heirsRes] = await Promise.all([
          apiRequest(`/vaults/${activeVault.kasaNo}/assets`),
          apiRequest(`/vaults/${activeVault.kasaNo}/heirs`),
        ]);

        const yenidenSifrelenenVarliklar = [];
        for (const a of assetsRes.varliklar || []) {
          const plain = await decryptAsset(oldKey, a.iv, a.sifreliIcerik);
          const reenc = await encryptAsset(targetVaultKey, plain);
          yenidenSifrelenenVarliklar.push({
            varlikNo: a.varlikNo,
            iv: reenc.iv,
            sifreliIcerik: reenc.sifreliIcerik,
          });
        }

        const yenidenSifrelenenMirascilar = [];
        for (const m of heirsRes.mirascilar || []) {
          const plain = await decryptTextCompact(oldKey, m.sifreliAdSoyad);
          const reenc = await encryptTextCompact(targetVaultKey, plain);
          yenidenSifrelenenMirascilar.push({ mirasciNo: m.mirasciNo, sifreliAdSoyad: reenc });
        }

        const yenidenSifrelenenGuvenilirKisiler = [];
        for (const g of guardians) {
          const reenc = await encryptTextCompact(targetVaultKey, g.ad);
          yenidenSifrelenenGuvenilirKisiler.push({ kisiNo: g.kisiNo, sifreliAd: reenc });
        }

        reencryptPayload = {
          yenidenDagitim: true,
          yeniSarmalanmisKasaAnahtari: await wrapVaultKey(masterKeyBytes, targetVaultKey),
          yeniSifreliAd: await encryptTextCompact(targetVaultKey, activeVaultUnlocked.ad),
          yenidenSifrelenenVarliklar,
          yenidenSifrelenenMirascilar,
          yenidenSifrelenenGuvenilirKisiler,
        };
      }

      // FR-4.4.2 & FR-4.4.5: Kasa anahtarını tarayıcıda Shamir ile N parçaya böl, SHA-256 özetleri üret
      setProgress({ label: 'Anahtar tarayıcıda Shamir parçalarına bölünüyor...', percent: 65 });
      const shares = await splitVaultKey(
        targetVaultKey,
        n,
        thresholdK,
        activeVault.kisaKod,
        nextVersion
      );

      // FR-4.4.4: Sunucuya YALNIZCA indeks, kişi eşleşmesi ve SHA-256 taahhüt özeti gider!
      setProgress({ label: 'Taahhüt özetleri sunucuya kaydediliyor...', percent: 85 });
      const apiShares = guardians.map((g, idx) => ({
        kisiNo: g.kisiNo,
        indeks: shares[idx].indeks,
        taahhutOzeti: shares[idx].taahhutOzeti,
      }));

      const res = await apiRequest(`/vaults/${activeVault.kasaNo}/shares/distribute`, {
        method: 'POST',
        body: {
          esikK: thresholdK,
          parcalar: apiShares,
          ...reencryptPayload,
        },
      });

      // Parça kartlarını YALNIZ tarayıcı belleğinde sakla
      const cardsMap = {};
      res.parcalar.forEach((srvP, idx) => {
        const g = guardians.find((x) => x.kisiNo === srvP.kisiNo);
        cardsMap[srvP.kisiNo] = {
          parcaNo: srvP.parcaNo,
          indeks: srvP.indeks,
          anahtarSurumu: srvP.anahtarSurumu,
          parcaKodu: shares[idx].parcaKodu,
          taahhutOzeti: shares[idx].taahhutOzeti,
          guvenilirKisiAd: g?.ad || '',
        };
      });
      setMemoryCards(cardsMap);
      setProgress({ label: '', percent: 0 });
      await loadOwnerVaults();
      await fetchGuardians();
      setSuccess(
        `Anahtar v${res.anahtarSurumu} sürümüyle ${n} parçaya bölündü. Parça kartlarını indirip güvenilir kişilere iletin ve "Teslim edildi" olarak işaretleyin.`
      );
    } catch (err) {
      setProgress({ label: '', percent: 0 });
      // Tablo 4.8 A4: Ağ kesilirse kartları kullanmayın uyarısı
      setError(`${err.message} Oluşturulan kartları kullanmayın; bağlantıyı kontrol edip yeniden oluşturun.`);
    } finally {
      setBusy(false);
    }
  }

  function handleDownloadCard(kisiNo) {
    const card = memoryCards[kisiNo];
    if (!card || !activeVault) return;
    const content = buildShareCardText({
      kisaKod: activeVault.kisaKod,
      anahtarSurumu: card.anahtarSurumu,
      indeks: card.indeks,
      toplamParca: n,
      esikK: thresholdK,
      guvenilirKisiAd: card.guvenilirKisiAd,
      parcaKodu: card.parcaKodu,
      taahhutOzeti: card.taahhutOzeti,
    });
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `parca-karti-${activeVault.kisaKod}-v${card.anahtarSurumu}-0${card.indeks}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleCopyCard(kisiNo) {
    const card = memoryCards[kisiNo];
    if (!card) return;
    await navigator.clipboard.writeText(card.parcaKodu);
    setCopiedId(kisiNo);
    setTimeout(() => setCopiedId(null), 2000);
  }

  async function handleMarkDelivered(parcaNo, kisiNo) {
    setError('');
    setBusy(true);
    try {
      const res = await apiRequest(
        `/vaults/${activeVault.kasaNo}/shares/${parcaNo}/delivered`,
        { method: 'PATCH' }
      );
      // Bellekten bu kartı temizle
      setMemoryCards((prev) => {
        const next = { ...prev };
        delete next[kisiNo];
        return next;
      });
      await loadOwnerVaults();
      await fetchGuardians();
      setSuccess(
        res.kasaDurum === 'HAZIR'
          ? 'Parça teslim edildi. Tüm koşullar sağlandığı için kasanız HAZIR durumuna geçti!'
          : res.mesaj
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!activeVault) {
    return (
      <AlertBanner
        type="info"
        message="Güvenilir kişi ve parça dağıtımı için önce Kasalarım sayfasından bir kasa oluşturun."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Güvenilir Kişiler</h1>
        <p className="text-sm text-slate-600">Anahtar parçaları bu kişilere dağıtılır.</p>
      </div>

      <AlertBanner type="error" message={error} />
      <AlertBanner type="success" message={success} />

      {isLocked && (
        <AlertBanner
          type="warning"
          message="Kasa kilitli. Güvenilir kişi, eşik ve parça değişikliği için önce yaşam kanıtınızı onaylayın."
        />
      )}

      {/* Tablo 4.8 A3: Kartlar teslim edilmeden sayfa kapandıysa uyarı */}
      {hasUndeliveredWithoutMemory && (
        <AlertBanner
          type="warning"
          message="Dağıtım tamamlanmadı: Teslim edilmemiş parça kartları güvenlik gereği yalnızca tarayıcı belleğinde tutulduğu için silinmiştir. Tüm kartları iletmek için parçaları yeniden oluşturun."
        />
      )}

      <ProgressBar label={progress.label} percent={progress.percent} />

      {/* Şekil 3.3 İki Sütunlu Yerleşim */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Sol Sütun: Kişiler (N = ...) */}
        <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">Kişiler (N = {n})</h2>
            <span className="text-xs text-slate-500">Anahtar sürümü: v{activeVault.anahtarSurumu}</span>
          </div>

          {guardians.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              Henüz güvenilir kişi eklenmemiş. En az 2 güvenilir kişi ekleyin.
            </p>
          ) : (
            <div className="divide-y divide-slate-200">
              {guardians.map((g) => {
                const card = memoryCards[g.kisiNo];
                return (
                  <div key={g.kisiNo} className="py-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-slate-900">
                          {g.ad}{' '}
                          {g.indeks && (
                            <span className="text-xs font-mono text-slate-500">
                              (Parça #{String(g.indeks).padStart(2, '0')})
                            </span>
                          )}
                        </p>
                        <p className="text-xs text-slate-500">{maskEmail(g.eposta)}</p>
                      </div>
                      <div className="flex items-center gap-2">
                        {g.parcaDurumu && <StatusBadge status={g.parcaDurumu} />}
                        {!isLocked && g.parcaDurumu !== 'DAGITILDI' && (
                          <button
                            type="button"
                            onClick={() => handleRemoveGuardian(g.kisiNo)}
                            className="p-1 text-red-700 hover:bg-red-50 rounded"
                            aria-label={`${g.ad} kişisini çıkar`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Bellek içi Parça Kartı (FR-4.4.6) */}
                    {card && (
                      <div className="p-3 rounded-lg bg-brand-50/70 border border-brand-200 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-brand-950 font-semibold">
                          <span>
                            Kasa: {activeVault.kisaKod} • Sürüm: v{card.anahtarSurumu} • İndeks: #
                            {String(card.indeks).padStart(2, '0')}
                          </span>
                        </div>
                        <p className="text-[11px] font-mono bg-white px-2.5 py-1.5 rounded border border-brand-200 break-all text-slate-800">
                          {card.parcaKodu}
                        </p>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleDownloadCard(g.kisiNo)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-md text-slate-800 hover:bg-slate-50"
                          >
                            <Download className="w-3.5 h-3.5" />
                            <span>Kartı İndir</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCopyCard(g.kisiNo)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-md text-slate-800 hover:bg-slate-50"
                          >
                            {copiedId === g.kisiNo ? (
                              <Check className="w-3.5 h-3.5 text-emerald-700" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedId === g.kisiNo ? 'Kopyalandı' : 'Kodu Kopyala'}</span>
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleMarkDelivered(card.parcaNo, g.kisiNo)}
                            className="ml-auto px-3 py-1.5 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-md disabled:opacity-50"
                          >
                            Teslim edildi
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {showAddForm && !isLocked && (
            <form
              onSubmit={handleAddGuardian}
              noValidate
              className="pt-4 border-t border-slate-200 space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="gk-name" className="block text-xs font-medium text-slate-700 mb-1">
                    Ad soyad <span className="text-slate-500">(zorunlu)</span>
                  </label>
                  <input
                    id="gk-name"
                    type="text"
                    value={ad}
                    onChange={(e) => setAd(e.target.value)}
                    placeholder="Ahmet Kara"
                    className={`w-full px-3 py-2 text-sm rounded-lg border ${
                      addErrors.ad ? 'border-red-500' : 'border-slate-300'
                    }`}
                  />
                  <FieldError message={addErrors.ad} />
                </div>
                <div>
                  <label htmlFor="gk-email" className="block text-xs font-medium text-slate-700 mb-1">
                    E-posta <span className="text-slate-500">(zorunlu)</span>
                  </label>
                  <input
                    id="gk-email"
                    type="email"
                    value={eposta}
                    onChange={(e) => setEposta(e.target.value)}
                    placeholder="ahmet@ornek.com"
                    className={`w-full px-3 py-2 text-sm rounded-lg border ${
                      addErrors.eposta ? 'border-red-500' : 'border-slate-300'
                    }`}
                  />
                  <FieldError message={addErrors.eposta} />
                </div>
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="px-4 py-2 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg"
                >
                  Kişiyi Kaydet
                </button>
                <button
                  type="button"
                  onClick={() => setShowAddForm(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg"
                >
                  Vazgeç
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Sağ Sütun: Eşik (K) ve Parça Oluşturma (Şekil 3.3) */}
        <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">Eşik (K)</h2>
            <p className="text-xs text-slate-600 mt-0.5">Kasayı açmak için gereken parça</p>
          </div>

          <div
            className={`flex items-center justify-between border rounded-lg p-1 ${
              thresholdError ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
            }`}
          >
            <button
              type="button"
              disabled={isLocked || thresholdK <= 1}
              onClick={() => setThresholdK((k) => Math.max(1, k - 1))}
              className="w-10 h-10 rounded-md text-lg font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              aria-label="Eşiği azalt"
            >
              −
            </button>
            <span className="text-lg font-bold text-slate-900" aria-live="polite">
              {thresholdK}
            </span>
            <button
              type="button"
              disabled={isLocked || thresholdK >= 10}
              onClick={() => setThresholdK((k) => Math.min(10, k + 1))}
              className="w-10 h-10 rounded-md text-lg font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40"
              aria-label="Eşiği artır"
            >
              +
            </button>
          </div>

          {thresholdError ? (
            <FieldError message={thresholdError} />
          ) : (
            <p className="text-xs font-medium text-brand-900 bg-brand-50 border border-brand-200 rounded-lg p-2.5">
              {n} kişiden en az {thresholdK} tanesi olmadan kasa açılamaz.
            </p>
          )}

          <button
            type="button"
            disabled={
              busy ||
              isLocked ||
              Boolean(thresholdError) ||
              !cryptoSupport.supported ||
              !activeVaultUnlocked
            }
            onClick={() => setConfirmOpen(true)}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:bg-slate-300 disabled:text-slate-600 disabled:cursor-not-allowed"
          >
            {dahaOnceOlusturuldu ? 'Parçaları Yeniden Oluştur' : 'Parçaları Oluştur'}
          </button>

          {!isLocked && n < 10 && (
            <button
              type="button"
              onClick={() => setShowAddForm(true)}
              className="w-full py-2 px-4 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 inline-flex items-center justify-center gap-1.5"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Kişi Ekle</span>
            </button>
          )}

          <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-start gap-2 text-xs text-slate-600">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              Parça değerleri sunucuya veya e-postalara gönderilmez. Kartları indirip kişilere elden
              veya güvenli bir kanalla iletin.
            </span>
          </div>
        </div>
      </div>

      {/* AK-07: Parçaları oluşturma / yeniden oluşturma onay penceresi */}
      <ConfirmModal
        open={confirmOpen}
        title={dahaOnceOlusturuldu ? 'Parçaları Yeniden Oluştur' : 'Anahtar Parçalarını Oluştur'}
        description={
          dahaOnceOlusturuldu
            ? `Dikkat: Yeni bir 256-bit kasa anahtarı üretilecek, tüm varlıklarınız tarayıcınızda yeniden şifrelenecek, anahtar sürümü v${activeVault.anahtarSurumu + 1} olacak ve eski parça kartlarının tümü GEÇERSİZ kılınacaktır. Yeni kartların hepsi teslim edilene kadar kasa TASLAK durumunda kalır.`
            : `Kasa anahtarınız tarayıcınızda ${n} parçaya bölünecek (${thresholdK}/${n} eşiği). Sunucuya yalnızca parçaların SHA-256 taahhüt özetleri kaydedilecektir.`
        }
        confirmLabel={dahaOnceOlusturuldu ? 'Yeniden Oluştur' : 'Oluştur'}
        danger={dahaOnceOlusturuldu}
        busy={busy}
        onConfirm={executeDistribute}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
