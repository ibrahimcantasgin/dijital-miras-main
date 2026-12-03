import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { apiRequest } from '../../services/api.js';
import { decryptTextCompact, encryptTextCompact } from '../../crypto/index.js';
import { normalizeEmailAscii, sortTurkish } from '../../services/format.js';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import tr from '../../locales/tr.json';

const RELATIONS = ['Eşi', 'Kızı', 'Oğlu', 'Kardeşi', 'Annesi', 'Babası', 'Diğer'];

/**
 * UC-04 Mirasçı Belirle & UC-05 Kasa Erişim Yetkisi Ata — Şekil 3.2 birebir tasarım
 */
export function HeirsPage() {
  const { activeVault, activeVaultUnlocked, loadOwnerVaults, cryptoSupport } = useAuth();

  const [heirs, setHeirs] = useState([]);
  const [adSoyad, setAdSoyad] = useState('');
  const [eposta, setEposta] = useState('');
  const [yakinlik, setYakinlik] = useState('Kızı');

  const [fieldErrors, setFieldErrors] = useState({});
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmAction, setConfirmAction] = useState(null);

  const isLocked =
    activeVault?.durum === 'ONAY_SURECINDE' || activeVault?.durum === 'TALEBE_ACIK';

  const fetchHeirs = useCallback(async () => {
    if (!activeVault) {
      setHeirs([]);
      return;
    }
    try {
      const data = await apiRequest(`/vaults/${activeVault.kasaNo}/heirs`);
      const list = [];
      for (const m of data.mirascilar || []) {
        let decoded = { adSoyad: m.eposta, yakinlik: '' };
        if (activeVaultUnlocked?.vaultKeyBytes) {
          try {
            const raw = await decryptTextCompact(
              activeVaultUnlocked.vaultKeyBytes,
              m.sifreliAdSoyad
            );
            decoded = JSON.parse(raw);
          } catch {
            // ignore
          }
        }
        list.push({ ...m, adSoyad: decoded.adSoyad, yakinlik: decoded.yakinlik });
      }
      // Dİ-6.1.10: Türkçe alfabe sıralaması
      setHeirs(sortTurkish(list, (x) => x.adSoyad));
    } catch (err) {
      setError(err.message);
    }
  }, [activeVault, activeVaultUnlocked]);

  useEffect(() => {
    fetchHeirs();
  }, [fetchHeirs]);

  async function handleAddHeir(e) {
    e.preventDefault();
    setError('');
    setSuccess('');

    const errs = {};
    const cleanEmail = normalizeEmailAscii(eposta);
    if (!adSoyad.trim()) errs.adSoyad = tr.validation.required;
    if (!cleanEmail || !cleanEmail.includes('@')) errs.eposta = tr.validation.invalidEmail;
    // FR-4.3.2: İstemci ön kontrolü (sunucu da zorunlu kılar)
    if (heirs.some((h) => normalizeEmailAscii(h.eposta) === cleanEmail)) {
      errs.eposta = 'Bu e-posta zaten kayıtlı.';
    }
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    if (!activeVault || !activeVaultUnlocked?.vaultKeyBytes) {
      setError('Önce kasanın kilidini ana parolanızla açın.');
      return;
    }

    setBusy(true);
    try {
      // Tablo 2.3 KVKK: Ad soyad & yakınlık cihazda şifrelenir
      const sifreliAdSoyad = await encryptTextCompact(
        activeVaultUnlocked.vaultKeyBytes,
        JSON.stringify({ adSoyad: adSoyad.trim(), yakinlik })
      );

      await apiRequest(`/vaults/${activeVault.kasaNo}/heirs`, {
        method: 'POST',
        body: { eposta: cleanEmail, sifreliAdSoyad },
      });

      setAdSoyad('');
      setEposta('');
      setSuccess('Mirasçı eklendi ve bilgilendirme e-postası gönderildi.');
      await fetchHeirs();
    } catch (err) {
      if (err.kod === 'MIRASCI_ZATEN_KAYITLI') {
        setFieldErrors({ eposta: err.message });
      } else {
        setError(err.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function executePermissionChange() {
    if (!confirmAction || !activeVault) return;
    setBusy(true);
    setError('');
    try {
      await apiRequest(
        `/vaults/${activeVault.kasaNo}/heirs/${confirmAction.mirasci.mirasciNo}/permission`,
        {
          method: 'PATCH',
          body: { durum: confirmAction.nextStatus },
        }
      );
      setConfirmAction(null);
      await loadOwnerVaults();
      await fetchHeirs();
      setSuccess(
        confirmAction.nextStatus === 'AKTIF'
          ? 'Mirasçıya kasa erişim yetkisi verildi.'
          : 'Mirasçının erişim yetkisi geri alındı.'
      );
    } catch (err) {
      setConfirmAction(null);
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleResend(mirasciNo) {
    setError('');
    try {
      await apiRequest(`/vaults/${activeVault.kasaNo}/heirs/${mirasciNo}/resend-notification`, {
        method: 'POST',
      });
      await fetchHeirs();
      setSuccess('Bilgilendirme e-postası yeniden gönderildi.');
    } catch (err) {
      setError(err.message);
    }
  }

  if (!activeVault) {
    return (
      <AlertBanner type="info" message="Mirasçı eklemek için önce Kasalarım sayfasından bir kasa oluşturun." />
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Mirasçılar</h1>
        <p className="text-sm text-slate-600">Kasana kimlerin erişebileceğini belirle.</p>
      </div>

      <AlertBanner type="error" message={error} />
      <AlertBanner type="success" message={success} />
      {isLocked && (
        <AlertBanner
          type="warning"
          message="Kasa kilitli. Mirasçı ve yetki değişikliği için önce yaşam kanıtınızı onaylayın."
        />
      )}

      {/* Mirasçı Ekleme Formu (Şekil 3.2) */}
      <form
        onSubmit={handleAddHeir}
        noValidate
        className="bg-white rounded-xl border border-slate-200 p-5 space-y-4"
      >
        <h2 className="text-sm font-semibold text-slate-900">Mirasçı ekle</h2>
        <div className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-start">
          <div className="sm:col-span-4">
            <label htmlFor="heir-name" className="block text-xs font-medium text-slate-700 mb-1">
              Ad soyad <span className="text-slate-500">(zorunlu)</span>
            </label>
            <input
              id="heir-name"
              type="text"
              value={adSoyad}
              onChange={(e) => setAdSoyad(e.target.value)}
              placeholder="Ayşe Yılmaz"
              className={`w-full px-3 py-2 text-sm rounded-lg border ${
                fieldErrors.adSoyad ? 'border-red-500' : 'border-slate-300'
              }`}
            />
            <FieldError message={fieldErrors.adSoyad} />
          </div>

          <div className="sm:col-span-4">
            <label htmlFor="heir-email" className="block text-xs font-medium text-slate-700 mb-1">
              E-posta <span className="text-slate-500">(zorunlu)</span>
            </label>
            <input
              id="heir-email"
              type="email"
              value={eposta}
              onChange={(e) => setEposta(e.target.value)}
              placeholder="ayse@ornek.com"
              className={`w-full px-3 py-2 text-sm rounded-lg border ${
                fieldErrors.eposta ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
              }`}
            />
            <FieldError message={fieldErrors.eposta} />
          </div>

          <div className="sm:col-span-2">
            <label htmlFor="heir-relation" className="block text-xs font-medium text-slate-700 mb-1">
              Yakınlık
            </label>
            <select
              id="heir-relation"
              value={yakinlik}
              onChange={(e) => setYakinlik(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-300 bg-white"
            >
              {RELATIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-2 sm:pt-5">
            <button
              type="submit"
              disabled={busy || isLocked || !cryptoSupport.supported || !activeVaultUnlocked}
              className="w-full py-2 px-4 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
            >
              Ekle
            </button>
          </div>
        </div>
      </form>

      {/* Mirasçı Listesi (Şekil 3.2) */}
      <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
        <h2 className="text-sm font-semibold text-slate-900">Mirasçı listesi</h2>

        {heirs.length === 0 ? (
          <p className="text-sm text-slate-500 py-4 text-center">
            Bu kasaya henüz mirasçı eklenmemiş.
          </p>
        ) : (
          <div className="divide-y divide-slate-200">
            {heirs.map((h) => (
              <div
                key={h.mirasciNo}
                className="py-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-900">{h.adSoyad}</p>
                  <p className="text-xs text-slate-600 flex flex-wrap items-center gap-1.5">
                    <span>{h.eposta}</span>
                    {h.yakinlik && <span>• {h.yakinlik}</span>}
                    <span>
                      • {h.bildirimDurumu === 'GONDERILDI' ? 'bildirim gönderildi' : 'bildirim gönderilemedi'}
                    </span>
                    {h.bildirimDurumu !== 'GONDERILDI' && (
                      <button
                        type="button"
                        onClick={() => handleResend(h.mirasciNo)}
                        className="inline-flex items-center gap-1 text-brand-700 hover:underline font-medium"
                        title="Bildirimi yeniden gönder"
                      >
                        <RefreshCw className="w-3 h-3" /> Yeniden gönder
                      </button>
                    )}
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <StatusBadge status={h.yetkiDurumu} />
                  {!isLocked &&
                    (h.yetkiDurumu === 'AKTIF' ? (
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmAction({ mirasci: h, nextStatus: 'GERI_ALINDI' })
                        }
                        className="text-xs font-semibold text-red-700 hover:underline"
                      >
                        Geri al
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmAction({ mirasci: h, nextStatus: 'AKTIF' })}
                        className="text-xs font-semibold text-brand-700 hover:underline"
                      >
                        Yetki ver
                      </button>
                    ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* AK-07: Yetki verme/geri alma onay penceresi */}
      <ConfirmModal
        open={Boolean(confirmAction)}
        title={
          confirmAction?.nextStatus === 'AKTIF'
            ? 'Kasa Erişim Yetkisi Ver'
            : 'Kasa Erişim Yetkisini Geri Al'
        }
        description={
          confirmAction?.nextStatus === 'AKTIF'
            ? `${confirmAction?.mirasci.adSoyad} (${confirmAction?.mirasci.eposta}) için bu kasada erişim yetkisi AKTİF yapılacak. Kasa TALEBE AÇIK olduğunda erişim talebi oluşturabilecek.`
            : `${confirmAction?.mirasci.adSoyad} için erişim yetkisi GERİ ALINDI yapılacak. Kasada başka AKTİF yetkili mirasçı kalmazsa kasa TASLAK durumuna dönecektir.`
        }
        confirmLabel={confirmAction?.nextStatus === 'AKTIF' ? 'Yetki Ver' : 'Yetkiyi Geri Al'}
        danger={confirmAction?.nextStatus === 'GERI_ALINDI'}
        busy={busy}
        onConfirm={executePermissionChange}
        onCancel={() => setConfirmAction(null)}
      />
    </div>
  );
}
