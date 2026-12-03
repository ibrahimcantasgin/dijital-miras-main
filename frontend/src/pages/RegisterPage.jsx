import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Diamond, AlertTriangle } from 'lucide-react';
import { apiRequest } from '../services/api.js';
import { deriveMasterCredentials, generateSaltBase64 } from '../crypto/index.js';
import { normalizeEmailAscii } from '../services/format.js';
import { useAuth } from '../context/AuthContext.jsx';
import { AlertBanner } from '../components/AlertBanner.jsx';
import { FieldError } from '../components/FieldError.jsx';
import { ProgressBar } from '../components/ProgressBar.jsx';
import tr from '../locales/tr.json';

/**
 * UC-01 Hesap Oluştur: FR-4.1.1..FR-4.1.4, Dİ-6.1.7, Tablo 4.2
 */
export function RegisterPage() {
  const { cryptoSupport } = useAuth();
  const [eposta, setEposta] = useState('');
  const [parola, setParola] = useState('');
  const [parolaTekrar, setParolaTekrar] = useState('');
  const [rizaOnayi, setRizaOnayi] = useState(false);
  const [consentDoc, setConsentDoc] = useState(null);
  const [showConsentModal, setShowConsentModal] = useState(false);

  const [fieldErrors, setFieldErrors] = useState({});
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [smtpFailed, setSmtpFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ label: '', percent: 0 });

  useEffect(() => {
    apiRequest('/auth/consent/current')
      .then(setConsentDoc)
      .catch(() => {});
  }, []);

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setSmtpFailed(false);

    const errs = {};
    const cleanEmail = normalizeEmailAscii(eposta);
    if (!cleanEmail || !cleanEmail.includes('@')) errs.eposta = tr.validation.invalidEmail;
    // FR-4.1.2: 12 karakterden kısa ana parola kabul edilmez
    if (parola.length < 12) errs.parola = tr.validation.shortPassword;
    if (parola !== parolaTekrar) errs.parolaTekrar = tr.validation.passwordMismatch;
    // FR-4.1.1: Açık rıza kutusu işaretli değilse sunucuya istek GÖNDERİLMEZ
    if (!rizaOnayi) errs.rizaOnayi = tr.validation.consentRequired;

    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    if (!cryptoSupport.supported) {
      setError(tr.app.webCryptoUnsupported);
      return;
    }

    setBusy(true);
    try {
      setProgress({ label: 'Tarayıcıda giriş doğrulayıcısı türetiliyor (Argon2id)...', percent: 45 });
      const istemciTuzu = generateSaltBase64();
      const { authVerifier } = await deriveMasterCredentials(parola, istemciTuzu);

      setProgress({ label: 'Hesap oluşturuluyor...', percent: 85 });
      // FR-4.1.3: Ana parola sunucuya ASLA gönderilmez!
      const res = await apiRequest('/auth/register', {
        method: 'POST',
        body: {
          eposta: cleanEmail,
          girisDogrulayici: authVerifier,
          istemciTuzu,
          acikRizaOnayi: true,
          metinSurumu: consentDoc?.metinSurumu || '1.0',
        },
      });
      setProgress({ label: '', percent: 0 });
      setSuccess(res.mesaj);
      setSmtpFailed(Boolean(res.smtpBasarisiz));
      setParola('');
      setParolaTekrar('');
    } catch (err) {
      setProgress({ label: '', percent: 0 });
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleResend() {
    setError('');
    setBusy(true);
    try {
      const res = await apiRequest('/auth/resend-verification', {
        method: 'POST',
        body: { eposta: normalizeEmailAscii(eposta) },
      });
      setSuccess(res.mesaj);
      setSmtpFailed(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-[#f4f6f5] flex items-center justify-center p-4">
      <div className="w-full max-w-lg space-y-4">
        <div className="text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-brand-900 text-white shadow-md">
            <Diamond className="w-6 h-6 fill-current" aria-hidden="true" />
          </div>
          <h1 className="mt-3 text-2xl font-bold text-slate-900">Kasa Sahibi Hesabı Oluştur</h1>
          <p className="text-sm text-slate-600">{tr.app.tagline}</p>
        </div>

        {/* Dİ-6.1.7: Kayıt ekranında zorunlu yasal uyarı */}
        <AlertBanner type="warning" message={tr.app.legalDisclaimer} />

        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 space-y-4">
          <AlertBanner type="error" message={error} />
          <AlertBanner type="success" message={success} />

          {/* Tablo 4.2 A3: SMTP başarısızsa yeniden gönder seçeneği */}
          {smtpFailed && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 flex items-center justify-between gap-3">
              <span className="text-xs text-amber-900">
                Doğrulama e-postası gönderilemedi. Hesap doğrulama bekliyor durumunda.
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={handleResend}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg shrink-0"
              >
                Yeniden gönder
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            <div>
              <label htmlFor="reg-email" className="block text-sm font-medium text-slate-800">
                E-posta adresi <span className="text-xs text-slate-500">(zorunlu)</span>
              </label>
              <input
                id="reg-email"
                type="email"
                autoComplete="email"
                value={eposta}
                onChange={(e) => setEposta(e.target.value)}
                className={`mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border ${
                  fieldErrors.eposta ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
                }`}
              />
              <FieldError message={fieldErrors.eposta} />
            </div>

            <div>
              <label htmlFor="reg-password" className="block text-sm font-medium text-slate-800">
                Ana parola (en az 12 karakter) <span className="text-xs text-slate-500">(zorunlu)</span>
              </label>
              <input
                id="reg-password"
                type="password"
                autoComplete="new-password"
                value={parola}
                onChange={(e) => setParola(e.target.value)}
                className={`mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border ${
                  fieldErrors.parola ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
                }`}
              />
              <FieldError message={fieldErrors.parola} />
            </div>

            <div>
              <label htmlFor="reg-password2" className="block text-sm font-medium text-slate-800">
                Ana parola (tekrar) <span className="text-xs text-slate-500">(zorunlu)</span>
              </label>
              <input
                id="reg-password2"
                type="password"
                autoComplete="new-password"
                value={parolaTekrar}
                onChange={(e) => setParolaTekrar(e.target.value)}
                className={`mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border ${
                  fieldErrors.parolaTekrar ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
                }`}
              />
              <FieldError message={fieldErrors.parolaTekrar} />
            </div>

            {/* Tablo 4.2 Adım 1: Ana parola kurtarılamaz uyarısı */}
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex items-start gap-2 text-xs text-slate-700">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{tr.app.masterPasswordWarning}</span>
            </div>

            <div>
              <label className="flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rizaOnayi}
                  onChange={(e) => setRizaOnayi(e.target.checked)}
                  className="mt-1 h-4 w-4 accent-brand-600"
                />
                <span>
                  <button
                    type="button"
                    onClick={() => setShowConsentModal(true)}
                    className="font-semibold text-brand-700 underline hover:text-brand-900"
                  >
                    6698 Sayılı KVKK Aydınlatma Metni (Sürüm {consentDoc?.metinSurumu || '1.0'})
                  </button>{' '}
                  içeriğini okudum ve açık rızamla onaylıyorum.{' '}
                  <span className="text-xs text-slate-500">(zorunlu)</span>
                </span>
              </label>
              <FieldError message={fieldErrors.rizaOnayi} />
            </div>

            <ProgressBar label={progress.label} percent={progress.percent} />

            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
            >
              {busy ? 'Hesap oluşturuluyor...' : 'Hesap Oluştur'}
            </button>
          </form>

          <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
            <span className="text-slate-600">Zaten hesabınız var mı?</span>
            <Link to="/giris" className="font-semibold text-brand-700 hover:underline">
              Giriş Sayfasına Dön
            </Link>
          </div>
        </div>
      </div>

      {showConsentModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="bg-white rounded-xl max-w-2xl w-full p-6 shadow-xl border border-slate-200 max-h-[85vh] flex flex-col">
            <h2 className="text-lg font-bold text-slate-900">
              {consentDoc?.baslik || 'KVKK Aydınlatma Metni'}
            </h2>
            <div className="mt-3 p-4 bg-slate-50 border border-slate-200 rounded-lg text-sm text-slate-800 whitespace-pre-line overflow-y-auto flex-1">
              {consentDoc?.icerik || tr.app.legalDisclaimer}
            </div>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                onClick={() => setShowConsentModal(false)}
                className="px-4 py-2 text-sm font-semibold text-white bg-brand-600 rounded-lg hover:bg-brand-700"
              >
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
