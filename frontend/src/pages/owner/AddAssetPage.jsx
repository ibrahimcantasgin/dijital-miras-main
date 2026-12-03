import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { apiRequest } from '../../services/api.js';
import { bytesToBase64, encryptAsset, MAX_ASSET_PLAINTEXT_BYTES } from '../../crypto/index.js';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import { ProgressBar } from '../../components/ProgressBar.jsx';
import tr from '../../locales/tr.json';

const ASSET_TYPES = [
  { id: 'hesap', label: 'Hesap' },
  { id: 'kripto', label: 'Kripto notu' },
  { id: 'belge', label: 'Belge' },
  { id: 'not', label: 'Not' },
];

/**
 * UC-03 Varlık Ekleme — Şekil 3.1 birebir yerleşim, FR-4.2.2..FR-4.2.7
 */
export function AddAssetPage() {
  const navigate = useNavigate();
  const { activeVault, activeVaultUnlocked, loadOwnerVaults, cryptoSupport } = useAuth();

  const [tur, setTur] = useState('hesap');
  const [baslik, setBaslik] = useState('');
  const [kullaniciAdi, setKullaniciAdi] = useState('');
  const [parola, setParola] = useState('');
  const [cuzdanAdi, setCuzdanAdi] = useState('');
  const [kurtarmaIfadesi, setKurtarmaIfadesi] = useState('');
  const [notMetni, setNotMetni] = useState('');
  const [dosya, setDosya] = useState(null);

  // FR-4.2.5 & Tablo 4.4 A2: Ağ kesilmesinde aynı istek anahtarıyla tekrar deneme
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const [fieldErrors, setFieldErrors] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ label: '', percent: 0 });

  const isLocked =
    activeVault?.durum === 'ONAY_SURECINDE' || activeVault?.durum === 'TALEBE_ACIK';

  async function handleFileChange(e) {
    const file = e.target.files?.[0];
    setFieldErrors((prev) => ({ ...prev, dosya: undefined }));
    if (!file) {
      setDosya(null);
      return;
    }
    // FR-4.2.4: 1 MB sınırı (base64 json yükü de 1 MB altında kalsın diye <= 720 KB dosya veya toplam <= 1 MB kontrolü)
    if (file.size > MAX_ASSET_PLAINTEXT_BYTES) {
      setDosya(null);
      setFieldErrors((prev) => ({ ...prev, dosya: tr.validation.assetTooLarge }));
      return;
    }
    const buf = new Uint8Array(await file.arrayBuffer());
    setDosya({
      ad: file.name,
      mime: file.type || 'application/octet-stream',
      boyut: file.size,
      veriBase64: bytesToBase64(buf),
    });
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    if (!activeVault || !activeVaultUnlocked?.vaultKeyBytes) {
      setError('Önce bir kasa seçin ve ana parolanızla kasanın kilidini açın.');
      return;
    }
    if (isLocked) {
      setError('Önce yaşam kanıtınızı onaylayın.');
      return;
    }
    if (!cryptoSupport.supported) {
      setError(tr.app.webCryptoUnsupported);
      return;
    }

    const errs = {};
    if (!baslik.trim()) errs.baslik = tr.validation.required;
    if (tur === 'belge' && !dosya) errs.dosya = 'Lütfen şifrelenecek bir belge seçin.';
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    const payload = {
      tur,
      baslik: baslik.trim(),
      alanlar:
        tur === 'hesap'
          ? { 'Kullanıcı adı': kullaniciAdi.trim(), Parola: parola }
          : tur === 'kripto'
          ? { 'Cüzdan / Ağ': cuzdanAdi.trim(), 'Kurtarma notu': kurtarmaIfadesi }
          : {},
      not: notMetni.trim(),
      ...(tur === 'belge' && dosya ? { dosya } : {}),
    };

    // FR-4.2.4: 1 MB üstü varlıkta şifrelemeyi başlatma!
    const plainSize = new TextEncoder().encode(JSON.stringify(payload)).length;
    if (plainSize > MAX_ASSET_PLAINTEXT_BYTES) {
      setFieldErrors({ dosya: tr.validation.assetTooLarge });
      return;
    }

    setBusy(true);
    try {
      // AK-05 & Şekil 3.1: Tarayıcıda şifreleme aşaması ve ilerleme çubuğu
      setProgress({ label: 'Tarayıcıda şifreleniyor (AES-256-GCM)...', percent: 45 });
      const encrypted = await encryptAsset(activeVaultUnlocked.vaultKeyBytes, payload);

      setProgress({ label: 'Şifreli veri bloğu gönderiliyor...', percent: 80 });
      await apiRequest(`/vaults/${activeVault.kasaNo}/assets`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: {
          istekAnahtari: idempotencyKey,
          iv: encrypted.iv,
          sifreliIcerik: encrypted.sifreliIcerik,
          duzBoyut: encrypted.duzBoyut,
        },
      });

      setProgress({ label: 'Tamamlandı', percent: 100 });
      setIdempotencyKey(crypto.randomUUID());
      await loadOwnerVaults();
      navigate('/sahip/kasalarim');
    } catch (err) {
      setProgress({ label: '', percent: 0 });
      // Tablo 4.4 A2: Ağ kesilirse form korunur, aynı idempotencyKey ile tekrar denenebilir
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Yeni Varlık</h1>
        <p className="text-sm text-slate-600">Kaydetmeden önce bu cihazda şifrelenir.</p>
      </div>

      <AlertBanner type="error" message={error} />
      {isLocked && (
        <AlertBanner type="warning" message="Önce yaşam kanıtınızı onaylayın. Kilitli kasaya varlık eklenemez." />
      )}

      <form
        onSubmit={handleSubmit}
        noValidate
        className="bg-white rounded-xl border border-slate-200 p-6 space-y-5"
      >
        {/* Varlık türü hap düğmeleri (Şekil 3.1) */}
        <div>
          <span className="block text-sm font-medium text-slate-800 mb-2">Varlık türü</span>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Varlık türü">
            {ASSET_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={tur === t.id}
                onClick={() => setTur(t.id)}
                className={`px-4 py-1.5 rounded-full text-sm font-medium border transition-colors ${
                  tur === t.id
                    ? 'bg-brand-50 text-brand-900 border-brand-600'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>
        </div>

        {/* Başlık (AK-03: görünür etiket + zorunlu) */}
        <div>
          <label htmlFor="asset-title" className="block text-sm font-medium text-slate-800">
            Başlık <span className="text-xs text-slate-500">(zorunlu)</span>
          </label>
          <input
            id="asset-title"
            type="text"
            value={baslik}
            onChange={(e) => setBaslik(e.target.value)}
            placeholder="Örn: E-posta hesabı"
            className={`mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border ${
              fieldErrors.baslik ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
            }`}
          />
          <FieldError message={fieldErrors.baslik} />
        </div>

        {tur === 'hesap' && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="asset-username" className="block text-sm font-medium text-slate-800">
                Kullanıcı adı
              </label>
              <input
                id="asset-username"
                type="text"
                value={kullaniciAdi}
                onChange={(e) => setKullaniciAdi(e.target.value)}
                placeholder="ornek.kisi@posta.com"
                className="mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300"
              />
            </div>
            <div>
              <label htmlFor="asset-password" className="block text-sm font-medium text-slate-800">
                Parola
              </label>
              <input
                id="asset-password"
                type="password"
                value={parola}
                onChange={(e) => setParola(e.target.value)}
                className="mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300"
              />
            </div>
          </div>
        )}

        {tur === 'kripto' && (
          <div className="space-y-4">
            <div>
              <label htmlFor="crypto-wallet" className="block text-sm font-medium text-slate-800">
                Cüzdan / Ağ adı
              </label>
              <input
                id="crypto-wallet"
                type="text"
                value={cuzdanAdi}
                onChange={(e) => setCuzdanAdi(e.target.value)}
                placeholder="Örn: Ledger / Ethereum Cüzdanı"
                className="mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300"
              />
            </div>
            <div>
              <label htmlFor="crypto-seed" className="block text-sm font-medium text-slate-800">
                Cüzdan kurtarma notu / tohum ifadesi
              </label>
              <textarea
                id="crypto-seed"
                rows={3}
                value={kurtarmaIfadesi}
                onChange={(e) => setKurtarmaIfadesi(e.target.value)}
                className="mt-1 w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border border-slate-300"
              />
            </div>
          </div>
        )}

        {tur === 'belge' && (
          <div>
            <label htmlFor="asset-file" className="block text-sm font-medium text-slate-800">
              Belge / Dosya (en fazla 1 MB) <span className="text-xs text-slate-500">(zorunlu)</span>
            </label>
            <input
              id="asset-file"
              type="file"
              onChange={handleFileChange}
              className="mt-1 block w-full text-sm text-slate-700 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-sm file:font-semibold file:bg-brand-50 file:text-brand-900 hover:file:bg-brand-100"
            />
            {dosya && (
              <p className="mt-1 text-xs text-slate-600">
                Seçilen dosya: {dosya.ad} ({Math.round(dosya.boyut / 1024)} KB)
              </p>
            )}
            <FieldError message={fieldErrors.dosya} />
          </div>
        )}

        <div>
          <label htmlFor="asset-note" className="block text-sm font-medium text-slate-800">
            Mirasçıya not
          </label>
          <textarea
            id="asset-note"
            rows={3}
            value={notMetni}
            onChange={(e) => setNotMetni(e.target.value)}
            placeholder="Hesabın nasıl değerlendirilmesini istediğinizi yazın..."
            className="mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border border-slate-300"
          />
        </div>

        <ProgressBar label={progress.label} percent={progress.percent} />

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <button
            type="submit"
            disabled={busy || isLocked || !cryptoSupport.supported || !activeVaultUnlocked}
            className="px-5 py-2.5 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
          >
            {busy ? 'Şifreleniyor...' : 'Şifrele ve Kaydet'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => navigate('/sahip/kasalarim')}
            className="px-5 py-2.5 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
          >
            Vazgeç
          </button>
        </div>
      </form>
    </div>
  );
}
