import React, { useState } from 'react';
import { useAuth } from '../../context/AuthContext.jsx';
import { apiRequest } from '../../services/api.js';
import {
  deriveMasterCredentials,
  generateSaltBase64,
  unwrapVaultKey,
  wrapVaultKey,
} from '../../crypto/index.js';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import { ProgressBar } from '../../components/ProgressBar.jsx';
import tr from '../../locales/tr.json';

const INTERVAL_OPTIONS = [30, 60, 90, 180];

/**
 * UC-08 Güvenlik Ayarlarını Yapılandır — FR-4.6.1..FR-4.6.5
 */
export function SecurityPage() {
  const { user, vaults, activeVault, setMasterKeyBytes, loadOwnerVaults, cryptoSupport } =
    useAuth();

  const [selectedInterval, setSelectedInterval] = useState(
    activeVault?.yasamKanitiAraligiGun || 90
  );
  const [intervalBusy, setIntervalBusy] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newPasswordRepeat, setNewPasswordRepeat] = useState('');
  const [pwErrors, setPwErrors] = useState({});
  const [pwBusy, setPwBusy] = useState(false);
  const [progress, setProgress] = useState({ label: '', percent: 0 });

  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const isLocked =
    activeVault?.durum === 'ONAY_SURECINDE' || activeVault?.durum === 'TALEBE_ACIK';

  async function handleSaveInterval(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    if (!activeVault) return;
    if (isLocked) {
      setError('Onay süreci açıkken aralık değiştirilemez.');
      return;
    }

    setIntervalBusy(true);
    try {
      const res = await apiRequest(`/security/vaults/${activeVault.kasaNo}/interval`, {
        method: 'PATCH',
        body: { aralikGun: Number(selectedInterval) },
      });
      await loadOwnerVaults();
      setSuccess(
        `Yaşam kanıtı aralığı ${res.yasamKanitiAraligiGun} gün olarak güncellendi. Yeni son tarih: ${res.sonrakiSonTarihIstanbul}`
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setIntervalBusy(false);
    }
  }

  async function handleChangePassword(e) {
    e.preventDefault();
    setError('');
    setSuccess('');

    const errs = {};
    if (currentPassword.length < 12) errs.current = tr.validation.shortPassword;
    if (newPassword.length < 12) errs.next = tr.validation.shortPassword;
    if (newPassword !== newPasswordRepeat) errs.repeat = tr.validation.passwordMismatch;
    setPwErrors(errs);
    if (Object.keys(errs).length > 0) return;

    if (!cryptoSupport.supported) {
      setError(tr.app.webCryptoUnsupported);
      return;
    }

    setPwBusy(true);
    try {
      setProgress({ label: 'Mevcut anahtar doğrulanıyor...', percent: 25 });
      const kdf = await apiRequest('/auth/kdf-params', {
        method: 'POST',
        body: { eposta: user.eposta },
      });
      const oldCreds = await deriveMasterCredentials(currentPassword, kdf.istemciTuzu);

      // FR-4.6.4: Sahibin tüm kasa anahtarlarını tarayıcıda aç ve yeni masterKey ile yeniden sarmala
      setProgress({ label: 'Yeni anahtar türetiliyor...', percent: 55 });
      const newSalt = generateSaltBase64();
      const newCreds = await deriveMasterCredentials(newPassword, newSalt);

      setProgress({ label: 'Tüm kasa anahtarları yeniden sarmalanıyor...', percent: 75 });
      const sarmalanmisKasalar = [];
      for (const v of vaults) {
        let rawVaultKey;
        try {
          rawVaultKey = await unwrapVaultKey(oldCreds.masterKeyBytes, v.sarmalanmisKasaAnahtari);
        } catch {
          throw new Error('Mevcut ana parolanız hatalı. Eski parolanız geçerliliğini koruyor.');
        }
        const rewrapped = await wrapVaultKey(newCreds.masterKeyBytes, rawVaultKey);
        sarmalanmisKasalar.push({ kasaNo: v.kasaNo, sarmalanmisKasaAnahtari: rewrapped });
      }

      setProgress({ label: 'Tek atomik işlemde kaydediliyor...', percent: 90 });
      const res = await apiRequest('/security/change-password', {
        method: 'POST',
        body: {
          mevcutDogrulayici: oldCreds.authVerifier,
          yeniDogrulayici: newCreds.authVerifier,
          yeniIstemciTuzu: newSalt,
          sarmalanmisKasalar,
        },
      });

      setMasterKeyBytes(newCreds.masterKeyBytes);
      await loadOwnerVaults(newCreds.masterKeyBytes);
      setCurrentPassword('');
      setNewPassword('');
      setNewPasswordRepeat('');
      setProgress({ label: '', percent: 0 });
      setSuccess(res.mesaj);
    } catch (err) {
      setProgress({ label: '', percent: 0 });
      setError(err.message);
    } finally {
      setPwBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Güvenlik Ayarları</h1>
        <p className="text-sm text-slate-600">
          Yaşam kanıtı aralığını yapılandırın veya ana parolanızı güvenle değiştirin.
        </p>
      </div>

      <AlertBanner type="error" message={error} />
      <AlertBanner type="success" message={success} />

      {/* Yaşam Kanıtı Aralığı (FR-4.6.1, FR-4.6.2) */}
      {activeVault && (
        <form
          onSubmit={handleSaveInterval}
          className="bg-white rounded-xl border border-slate-200 p-6 space-y-4"
        >
          <h2 className="text-base font-bold text-slate-900">Yaşam Kanıtı Aralığı</h2>
          <p className="text-xs text-slate-600">
            Son yaşam kanıtı: <strong>{activeVault.sonYasamKanitiIstanbul}</strong> • Mevcut son
            tarih: <strong>{activeVault.sonrakiSonTarihIstanbul}</strong>
          </p>

          {isLocked && (
            <AlertBanner type="warning" message="Onay süreci açıkken aralık değiştirilemez." />
          )}

          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Yaşam kanıtı aralığı">
            {INTERVAL_OPTIONS.map((days) => (
              <button
                key={days}
                type="button"
                role="radio"
                disabled={isLocked}
                aria-checked={Number(selectedInterval) === days}
                onClick={() => setSelectedInterval(days)}
                className={`px-4 py-2 text-sm font-semibold rounded-lg border transition-colors ${
                  Number(selectedInterval) === days
                    ? 'bg-brand-600 text-white border-brand-600'
                    : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-50'
                } disabled:opacity-50`}
              >
                {days} gün
              </button>
            ))}
          </div>

          <button
            type="submit"
            disabled={intervalBusy || isLocked}
            className="px-5 py-2 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
          >
            {intervalBusy ? 'Kaydediliyor...' : 'Aralığı Kaydet'}
          </button>
        </form>
      )}

      {/* Ana Parola Değiştirme (FR-4.6.3..FR-4.6.5) */}
      <form
        onSubmit={handleChangePassword}
        noValidate
        className="bg-white rounded-xl border border-slate-200 p-6 space-y-4"
      >
        <div>
          <h2 className="text-base font-bold text-slate-900">Ana Parola Değiştir</h2>
          <p className="text-xs text-slate-600 mt-0.5">
            Tüm kasa anahtarlarınız tarayıcınızda yeni parolayla yeniden sarmalanır ve diğer açık
            oturumlarınız kapatılır.
          </p>
        </div>

        <div className="max-w-md space-y-3">
          <div>
            <label htmlFor="sec-cur-pw" className="block text-sm font-medium text-slate-800">
              Mevcut ana parola <span className="text-xs text-slate-500">(zorunlu)</span>
            </label>
            <input
              id="sec-cur-pw"
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              className={`mt-1 w-full px-3.5 py-2 text-sm rounded-lg border ${
                pwErrors.current ? 'border-red-500' : 'border-slate-300'
              }`}
            />
            <FieldError message={pwErrors.current} />
          </div>

          <div>
            <label htmlFor="sec-new-pw" className="block text-sm font-medium text-slate-800">
              Yeni ana parola (en az 12 karakter){' '}
              <span className="text-xs text-slate-500">(zorunlu)</span>
            </label>
            <input
              id="sec-new-pw"
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className={`mt-1 w-full px-3.5 py-2 text-sm rounded-lg border ${
                pwErrors.next ? 'border-red-500' : 'border-slate-300'
              }`}
            />
            <FieldError message={pwErrors.next} />
          </div>

          <div>
            <label htmlFor="sec-rep-pw" className="block text-sm font-medium text-slate-800">
              Yeni ana parola (tekrar) <span className="text-xs text-slate-500">(zorunlu)</span>
            </label>
            <input
              id="sec-rep-pw"
              type="password"
              value={newPasswordRepeat}
              onChange={(e) => setNewPasswordRepeat(e.target.value)}
              className={`mt-1 w-full px-3.5 py-2 text-sm rounded-lg border ${
                pwErrors.repeat ? 'border-red-500' : 'border-slate-300'
              }`}
            />
            <FieldError message={pwErrors.repeat} />
          </div>
        </div>

        <ProgressBar label={progress.label} percent={progress.percent} />

        <button
          type="submit"
          disabled={pwBusy || !cryptoSupport.supported}
          className="px-5 py-2.5 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
        >
          {pwBusy ? 'Parola güncelleniyor...' : 'Parolayı Değiştir'}
        </button>
      </form>
    </div>
  );
}
