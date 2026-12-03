import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext.jsx';
import { apiRequest } from '../../services/api.js';
import { generateClaimKeyPair } from '../../crypto/index.js';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import { ConfirmModal } from '../../components/ConfirmModal.jsx';
import { ProgressBar } from '../../components/ProgressBar.jsx';
import tr from '../../locales/tr.json';

/**
 * UC-09 Miras Erişim Talebi Oluştur — Şekil 3.5 birebir yerleşim, FR-4.7.2..FR-4.7.7, Dİ-6.1.7
 */
export function HeirVaultsPage() {
  const navigate = useNavigate();
  const { cryptoSupport } = useAuth();

  const [vaults, setVaults] = useState([]);
  const [selectedVault, setSelectedVault] = useState(null);
  const [claimPassword, setClaimPassword] = useState('');
  const [claimPasswordRepeat, setClaimPasswordRepeat] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [confirmOpen, setConfirmOpen] = useState(false);

  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ label: '', percent: 0 });

  const loadVaults = useCallback(async () => {
    try {
      const res = await apiRequest('/claims/my-vaults');
      setVaults(res.kasalar || []);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadVaults();
  }, [loadVaults]);

  function handleSelectVault(v) {
    setError('');
    setFieldErrors({});
    if (v.yetkiDurumu !== 'AKTIF') {
      setError(`${v.sahipEposta} kasası için erişim yetkiniz bulunmuyor.`);
      setSelectedVault(null);
      return;
    }
    if (v.kasaDurumu !== 'TALEBE_ACIK') {
      setError('Bu kasa için miras süreci açık değil.');
      setSelectedVault(null);
      return;
    }
    if (v.acikTalepNo) {
      // Tablo 4.14 A3: Bu süreçte açık talep varsa mevcut talebin ekranına yönlendir
      navigate('/mirasci/taleplerim');
      return;
    }
    setSelectedVault(v);
  }

  function handleValidateAndConfirm(e) {
    e.preventDefault();
    setError('');
    const errs = {};
    if (claimPassword.length < 12) errs.pw = tr.validation.shortPassword;
    if (claimPassword !== claimPasswordRepeat) errs.pw2 = tr.validation.passwordMismatch;
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    if (!cryptoSupport.supported) {
      setError(tr.app.webCryptoUnsupported);
      return;
    }
    // AK-07: Talep gönderme onay penceresi
    setConfirmOpen(true);
  }

  async function executeCreateClaim() {
    if (!selectedVault) return;
    setConfirmOpen(false);
    setBusy(true);
    setError('');
    try {
      // FR-4.7.5 & FR-4.7.6: RSA-OAEP 3072 anahtar çiftini tarayıcıda üret, özel anahtarı sarmala
      setProgress({ label: 'Tarayıcıda 3072-bit RSA-OAEP talep anahtar çifti üretiliyor...', percent: 45 });
      const { talepAcikAnahtari, sarmalanmisTalepOzelAnahtari } = await generateClaimKeyPair(
        claimPassword
      );

      setProgress({ label: 'Erişim talebi gönderiliyor...', percent: 85 });
      await apiRequest('/claims', {
        method: 'POST',
        body: {
          kasaNo: selectedVault.kasaNo,
          talepAcikAnahtari,
          sarmalanmisTalepOzelAnahtari,
        },
      });

      setProgress({ label: '', percent: 0 });
      setClaimPassword('');
      setClaimPasswordRepeat('');
      setSelectedVault(null);
      navigate('/mirasci/taleplerim');
    } catch (err) {
      setProgress({ label: '', percent: 0 });
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Mirası olduğum kasalar</h1>
        <p className="text-sm text-slate-600">Yetkin olan bir kasa için erişim talebi oluştur.</p>
      </div>

      {/* Dİ-6.1.7: Mirasçı portalında zorunlu yasal uyarı */}
      <AlertBanner type="warning" message={tr.app.legalDisclaimer} />
      <AlertBanner type="error" message={error} />

      <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-200">
        {vaults.length === 0 ? (
          <p className="p-6 text-sm text-slate-600 text-center">
            E-posta adresinizin mirasçı olarak kayıtlı olduğu bir kasa bulunamadı.
          </p>
        ) : (
          vaults.map((v) => {
            const canCreate = v.yetkiDurumu === 'AKTIF' && v.kasaDurumu === 'TALEBE_ACIK';
            return (
              <div
                key={v.kasaNo}
                className="p-5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="text-sm font-bold text-slate-900">
                    {v.sahipEposta}{' '}
                    <span className="font-mono text-xs text-slate-500">({v.kisaKod})</span>
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Kasa durumu: <strong>{tr.statuses[v.kasaDurumu] || v.kasaDurumu}</strong>
                  </p>
                </div>

                <div className="flex items-center gap-3">
                  <StatusBadge status={v.yetkiDurumu} />
                  {v.acikTalepNo ? (
                    <button
                      type="button"
                      onClick={() => navigate('/mirasci/taleplerim')}
                      className="text-xs font-semibold text-brand-700 hover:underline"
                    >
                      Talebi gör ({v.gecerliParcaSayisi} / {v.esikK})
                    </button>
                  ) : canCreate ? (
                    <button
                      type="button"
                      onClick={() => handleSelectVault(v)}
                      className="px-3.5 py-1.5 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg"
                    >
                      Talep oluştur
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Talep Oluştur Formu (Şekil 3.5) */}
      {selectedVault && (
        <form
          onSubmit={handleValidateAndConfirm}
          noValidate
          className="bg-white rounded-xl border border-slate-200 p-6 space-y-4"
        >
          <h2 className="text-base font-bold text-slate-900">
            Talep oluştur · {selectedVault.sahipEposta} ({selectedVault.kisaKod})
          </h2>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="claim-pw" className="block text-sm font-medium text-slate-800">
                Talep parolası (en az 12 karakter){' '}
                <span className="text-xs text-slate-500">(zorunlu)</span>
              </label>
              <input
                id="claim-pw"
                type="password"
                value={claimPassword}
                onChange={(e) => setClaimPassword(e.target.value)}
                className={`mt-1 w-full px-3.5 py-2 text-sm rounded-lg border ${
                  fieldErrors.pw ? 'border-red-500' : 'border-slate-300'
                }`}
              />
              <FieldError message={fieldErrors.pw} />
            </div>

            <div>
              <label htmlFor="claim-pw2" className="block text-sm font-medium text-slate-800">
                Talep parolası (tekrar) <span className="text-xs text-slate-500">(zorunlu)</span>
              </label>
              <input
                id="claim-pw2"
                type="password"
                value={claimPasswordRepeat}
                onChange={(e) => setClaimPasswordRepeat(e.target.value)}
                className={`mt-1 w-full px-3.5 py-2 text-sm rounded-lg border ${
                  fieldErrors.pw2 ? 'border-red-500' : 'border-slate-300'
                }`}
              />
              <FieldError message={fieldErrors.pw2} />
            </div>
          </div>

          <p className="text-xs text-slate-600">{tr.app.claimPasswordWarning}</p>

          <ProgressBar label={progress.label} percent={progress.percent} />

          <div className="flex gap-3">
            <button
              type="submit"
              disabled={busy || !cryptoSupport.supported}
              className="px-5 py-2.5 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
            >
              {busy ? 'Gönderiliyor...' : 'Talebi Gönder'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => setSelectedVault(null)}
              className="px-4 py-2.5 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
            >
              Vazgeç
            </button>
          </div>
        </form>
      )}

      <ConfirmModal
        open={confirmOpen}
        title="Miras Erişim Talebini Gönder"
        description={`"${selectedVault?.sahipEposta}" kasası (${selectedVault?.kisaKod}) için erişim talebi oluşturulacak. Kasa sahibine ve güncel sürümdeki güvenilir kişilere bilgilendirme e-postası gönderilecektir. Belirlediğiniz talep parolası kurtarılamaz.`}
        confirmLabel="Talebi Gönder"
        busy={busy}
        onConfirm={executeCreateClaim}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}
