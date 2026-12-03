import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Diamond, Shield } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { apiRequest } from '../services/api.js';
import { deriveMasterCredentials } from '../crypto/index.js';
import { normalizeEmailAscii } from '../services/format.js';
import { AlertBanner } from '../components/AlertBanner.jsx';
import { FieldError } from '../components/FieldError.jsx';
import { ProgressBar } from '../components/ProgressBar.jsx';
import tr from '../locales/tr.json';

const TABS = [
  { id: 'KASA_SAHIBI', label: 'Kasa Sahibi' },
  { id: 'MIRASCI', label: 'Mirasçı' },
  { id: 'GUVENILIR_KISI', label: 'Güvenilir Kişi' },
  { id: 'SISTEM_YONETICISI', label: 'Yönetici' },
];

export function LoginPage() {
  const navigate = useNavigate();
  const { loginSuccess, cryptoSupport } = useAuth();

  const [tab, setTab] = useState('KASA_SAHIBI');
  const [eposta, setEposta] = useState('');
  const [parola, setParola] = useState('');
  const [otpRequested, setOtpRequested] = useState(false);
  const [otpKodu, setOtpKodu] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ label: '', percent: 0 });

  function resetTab(nextTab) {
    setTab(nextTab);
    setError('');
    setInfo('');
    setFieldErrors({});
    setOtpRequested(false);
    setOtpKodu('');
  }

  async function handlePasswordLogin(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    const errs = {};
    const cleanEmail = normalizeEmailAscii(eposta);
    if (!cleanEmail || !cleanEmail.includes('@')) errs.eposta = tr.validation.invalidEmail;
    if (parola.length < 12) errs.parola = tr.validation.shortPassword;
    setFieldErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setBusy(true);
    try {
      if (tab === 'KASA_SAHIBI') {
        if (!cryptoSupport.supported) {
          setError(tr.app.webCryptoUnsupported);
          return;
        }
        setProgress({ label: 'Tarayıcıda anahtarlar türetiliyor (Argon2id)...', percent: 35 });
        const kdf = await apiRequest('/auth/kdf-params', {
          method: 'POST',
          body: { eposta: cleanEmail },
        });
        const { masterKeyBytes, authVerifier } = await deriveMasterCredentials(parola, kdf.istemciTuzu);

        setProgress({ label: 'Oturum açılıyor...', percent: 80 });
        // FR-4.1.3: Ana parola sunucuya ASLA gönderilmez; yalnız girisDogrulayici gider!
        const res = await apiRequest('/auth/login', {
          method: 'POST',
          body: {
            eposta: cleanEmail,
            girisDogrulayici: authVerifier,
            girisTipi: 'KASA_SAHIBI',
          },
        });
        setProgress({ label: '', percent: 0 });
        loginSuccess(res.kullanici, masterKeyBytes, res.yeniAydinlatmaGerekli ? res.guncelAydinlatma : null);
        navigate('/sahip/kasalarim');
      } else {
        setProgress({ label: 'Yönetici oturumu açılıyor...', percent: 60 });
        const res = await apiRequest('/auth/login', {
          method: 'POST',
          body: {
            eposta: cleanEmail,
            parola,
            girisTipi: 'YONETICI',
          },
        });
        setProgress({ label: '', percent: 0 });
        loginSuccess(res.kullanici, null, null);
        navigate('/yonetici/denetim-gunlugu');
      }
    } catch (err) {
      setProgress({ label: '', percent: 0 });
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRequestOtp(e) {
    e.preventDefault();
    setError('');
    setInfo('');
    const cleanEmail = normalizeEmailAscii(eposta);
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setFieldErrors({ eposta: tr.validation.invalidEmail });
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const res = await apiRequest('/auth/otp/request', {
        method: 'POST',
        body: { eposta: cleanEmail, rol: tab },
      });
      setOtpRequested(true);
      setInfo(res.mesaj);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp(e) {
    e.preventDefault();
    setError('');
    const cleanEmail = normalizeEmailAscii(eposta);
    if (!/^\d{6}$/.test(otpKodu.trim())) {
      setFieldErrors({ otpKodu: '6 haneli doğrulama kodunu eksiksiz girin.' });
      return;
    }
    setFieldErrors({});
    setBusy(true);
    try {
      const res = await apiRequest('/auth/otp/verify', {
        method: 'POST',
        body: { eposta: cleanEmail, rol: tab, kod: otpKodu.trim() },
      });
      loginSuccess(res.kullanici, null, null);
      navigate(tab === 'MIRASCI' ? '/mirasci/kasalarim' : '/guvenilir/acik-talepler');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const isPasswordTab = tab === 'KASA_SAHIBI' || tab === 'SISTEM_YONETICISI';

  return (
    <div className="min-h-screen bg-[#f4f6f5] flex items-center justify-center p-4">
      <div className="w-full max-w-md space-y-5">
        <div className="text-center">
          <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-brand-900 text-white shadow-md">
            <Diamond className="w-6 h-6 fill-current" aria-hidden="true" />
          </div>
          <h1 className="mt-3 text-2xl font-bold text-slate-900">{tr.app.name}</h1>
          <p className="text-sm text-slate-600">{tr.app.tagline}</p>
        </div>

        <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          <div className="grid grid-cols-2 sm:grid-cols-4 border-b border-slate-200 bg-slate-50" role="tablist">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                onClick={() => resetTab(t.id)}
                className={`py-3 px-2 text-xs font-semibold border-b-2 transition-colors ${
                  tab === t.id
                    ? 'border-brand-600 text-brand-900 bg-white'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="p-6 space-y-4">
            <AlertBanner type="error" message={error} />
            <AlertBanner type="success" message={info} />

            {isPasswordTab ? (
              <form onSubmit={handlePasswordLogin} noValidate className="space-y-4">
                <div>
                  <label htmlFor="login-email" className="block text-sm font-medium text-slate-800">
                    E-posta adresi <span className="text-xs text-slate-500">(zorunlu)</span>
                  </label>
                  <input
                    id="login-email"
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
                  <label htmlFor="login-password" className="block text-sm font-medium text-slate-800">
                    {tab === 'KASA_SAHIBI' ? 'Ana parola' : 'Yönetici parolası'}{' '}
                    <span className="text-xs text-slate-500">(zorunlu)</span>
                  </label>
                  <input
                    id="login-password"
                    type="password"
                    autoComplete="current-password"
                    value={parola}
                    onChange={(e) => setParola(e.target.value)}
                    className={`mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border ${
                      fieldErrors.parola ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
                    }`}
                  />
                  <FieldError message={fieldErrors.parola} />
                </div>

                <ProgressBar label={progress.label} percent={progress.percent} />

                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
                >
                  {busy ? 'Giriş yapılıyor...' : 'Giriş Yap'}
                </button>
              </form>
            ) : !otpRequested ? (
              <form onSubmit={handleRequestOtp} noValidate className="space-y-4">
                <p className="text-xs text-slate-600">
                  {tab === 'MIRASCI'
                    ? 'Mirasçı portalına kayıtlı e-posta adresinize gönderilecek 6 haneli tek kullanımlık kod (10 dk geçerli) ile giriş yapın.'
                    : 'Güvenilir kişi portalına kayıtlı e-posta adresinize gönderilecek 6 haneli kod ile giriş yapın.'}
                </p>
                <div>
                  <label htmlFor="otp-email" className="block text-sm font-medium text-slate-800">
                    E-posta adresi <span className="text-xs text-slate-500">(zorunlu)</span>
                  </label>
                  <input
                    id="otp-email"
                    type="email"
                    value={eposta}
                    onChange={(e) => setEposta(e.target.value)}
                    className={`mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border ${
                      fieldErrors.eposta ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
                    }`}
                  />
                  <FieldError message={fieldErrors.eposta} />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
                >
                  {busy ? 'Kod gönderiliyor...' : 'Tek Kullanımlık Kod Gönder'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleVerifyOtp} noValidate className="space-y-4">
                <div>
                  <label htmlFor="otp-code" className="block text-sm font-medium text-slate-800">
                    6 haneli doğrulama kodu <span className="text-xs text-slate-500">(zorunlu)</span>
                  </label>
                  <input
                    id="otp-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    value={otpKodu}
                    onChange={(e) => setOtpKodu(e.target.value.replace(/\D/g, ''))}
                    className={`mt-1 w-full px-3.5 py-2.5 text-center text-lg tracking-widest font-mono rounded-lg border ${
                      fieldErrors.otpKodu ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
                    }`}
                  />
                  <FieldError message={fieldErrors.otpKodu} />
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setOtpRequested(false)}
                    className="px-4 py-2.5 text-sm font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50"
                  >
                    Geri
                  </button>
                  <button
                    type="submit"
                    disabled={busy}
                    className="flex-1 py-2.5 px-4 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
                  >
                    {busy ? 'Doğrulanıyor...' : 'Kodu Doğrula ve Gir'}
                  </button>
                </div>
              </form>
            )}

            <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
              <span className="text-slate-600">Hesabınız yok mu?</span>
              <Link to="/kayit" className="font-semibold text-brand-700 hover:underline">
                Kasa Sahibi Hesabı Oluştur
              </Link>
            </div>
          </div>
        </div>

        <p className="text-[11px] text-slate-600 text-center leading-relaxed flex items-center justify-center gap-1.5">
          <Shield className="w-3.5 h-3.5 text-brand-700 shrink-0" aria-hidden="true" />
          <span>Sıfır bilgi mimarisi: Ana parolanız ve varlıklarınız tarayıcınızdan düz metin olarak çıkmaz.</span>
        </p>
      </div>
    </div>
  );
}
