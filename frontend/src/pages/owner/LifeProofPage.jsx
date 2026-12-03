import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { apiRequest } from '../../services/api.js';
import { deriveMasterCredentials } from '../../crypto/index.js';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import tr from '../../locales/tr.json';

/**
 * UC-07 Yaşam Kanıtı Onayla — Şekil 3.4 birebir yerleşim, FR-4.5.6..FR-4.5.9
 */
export function LifeProofPage() {
  const { user, activeVault, loadOwnerVaults } = useAuth();
  const [data, setData] = useState(null);
  const [parola, setParola] = useState('');
  const [parolaErr, setParolaErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmedInfo, setConfirmedInfo] = useState(null);

  const loadLifeProof = useCallback(async () => {
    if (!activeVault) {
      setData(null);
      return;
    }
    try {
      const res = await apiRequest(`/vaults/${activeVault.kasaNo}/life-proof`);
      setData(res);
    } catch (err) {
      setError(err.message);
    }
  }, [activeVault]);

  useEffect(() => {
    loadLifeProof();
  }, [loadLifeProof]);

  async function handleConfirm(e) {
    e.preventDefault();
    setError('');
    setConfirmedInfo(null);
    if (parola.length < 12) {
      setParolaErr(tr.validation.shortPassword);
      return;
    }
    setParolaErr('');
    setBusy(true);
    try {
      // FR-4.5.6: Ana parolayla yeniden kimlik doğrulama (doğrulayıcı tarayıcıda türetilir)
      const kdf = await apiRequest('/auth/kdf-params', {
        method: 'POST',
        body: { eposta: user.eposta },
      });
      const { authVerifier } = await deriveMasterCredentials(parola, kdf.istemciTuzu);

      const res = await apiRequest(`/vaults/${activeVault.kasaNo}/life-proof/confirm`, {
        method: 'POST',
        body: { girisDogrulayici: authVerifier },
      });

      setParola('');
      setConfirmedInfo(res);
      await loadOwnerVaults();
      await loadLifeProof();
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
        message="Yaşam kanıtı durumunu görmek için önce Kasalarım sayfasından bir kasa oluşturun."
      />
    );
  }

  const proc = data?.acikSurec;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Yaşam Kanıtı</h1>
          <p className="text-sm text-slate-600">
            Kademeli onay sürecini izleyin veya ana parolanızla yaşam kanıtınızı onaylayın.
          </p>
        </div>
        {data && <StatusBadge status={data.kasaDurum} />}
      </div>

      <AlertBanner type="error" message={error} />

      {/* Aktif Onay Süreci Kartı ve Kademe Çizelgesi (Şekil 3.4) */}
      {proc ? (
        <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-5">
          <div>
            <div className="flex items-baseline gap-2">
              <span className="text-4xl font-extrabold text-orange-700">{proc.kalanGun}</span>
              <span className="text-base font-semibold text-slate-800">gün kaldı</span>
            </div>
            <p className="text-sm text-slate-600 mt-1">
              {proc.durum === 'SURE_DOLDU'
                ? '30 günlük onay süresi doldu ve kasa TALEBE AÇIK durumunda. Hâlâ aşağıdan onay vererek süreci durdurabilirsiniz.'
                : `Onay vermezseniz ${proc.bitisTarihiIstanbul} tarihinde kasa yetkili mirasçıların erişim talebine açılır.`}
            </p>
          </div>

          {/* 0 → 7 → 14 → 21 → 28 Gün Kademe Çizelgesi */}
          <div className="pt-2">
            <div className="flex items-center justify-between relative">
              <div className="absolute left-0 right-0 top-3 h-1 bg-slate-200 rounded" aria-hidden="true" />
              {proc.kademeler.map((k) => (
                <div key={k.gun} className="relative z-10 flex flex-col items-center gap-1.5">
                  <div
                    className={`w-6 h-6 rounded-full border-2 flex items-center justify-center ${
                      k.gonderildi
                        ? 'bg-orange-600 border-orange-600 text-white'
                        : 'bg-white border-slate-300 text-slate-400'
                    }`}
                    title={k.gonderimZamaniIstanbul || 'Bekliyor'}
                  >
                    <span className="w-2 h-2 rounded-full bg-current" />
                  </div>
                  <span
                    className={`text-xs font-medium ${
                      k.gonderildi ? 'text-slate-900 font-semibold' : 'text-slate-500'
                    }`}
                  >
                    {k.gun}. gün
                  </span>
                </div>
              ))}
            </div>
            <p className="mt-4 text-xs text-slate-600">
              Hatırlatma e-postaları: {proc.gonderilenSayisi} gönderildi, {proc.bekleyenSayisi} bekliyor
            </p>
          </div>
        </div>
      ) : (
        data && (
          <div className="bg-white rounded-xl border border-slate-200 p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <p className="text-sm font-semibold text-slate-900">
                Etkin bir onay süreci bulunmuyor
              </p>
              <p className="text-xs text-slate-600">
                Son yaşam kanıtı: <span className="font-medium">{data.sonYasamKanitiIstanbul}</span> • Aralık:{' '}
                <span className="font-medium">{data.yasamKanitiAraligiGun} gün</span> • Sonraki son tarih:{' '}
                <span className="font-semibold text-slate-900">{data.sonrakiSonTarihIstanbul}</span>
              </p>
            </div>
            <StatusBadge status={data.kasaDurum} />
          </div>
        )
      )}

      {/* Hayattayım — Süreci Durdur Formu (Şekil 3.4) */}
      <div className="bg-white rounded-xl border border-slate-200 p-6">
        <h2 className="text-base font-bold text-slate-900">Hayattayım</h2>
        <p className="text-xs text-slate-600 mt-1">
          Güvenlik gereği yaşam kanıtı onayı için ana parolanızla yeniden kimlik doğrulamanız gerekir.
        </p>

        <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-5 items-start">
          <form onSubmit={handleConfirm} noValidate className="space-y-3">
            <div>
              <label htmlFor="lp-password" className="block text-sm font-medium text-slate-800">
                Ana parola <span className="text-xs text-slate-500">(zorunlu)</span>
              </label>
              <input
                id="lp-password"
                type="password"
                value={parola}
                onChange={(e) => setParola(e.target.value)}
                className={`mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border ${
                  parolaErr ? 'border-red-500' : 'border-slate-300'
                }`}
              />
              <FieldError message={parolaErr} />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
            >
              {busy
                ? 'Doğrulanıyor...'
                : proc
                ? 'Hayattayım — Süreci Durdur'
                : 'Hayattayım — Süreyi Yenile'}
            </button>
          </form>

          {confirmedInfo && (
            <div
              role="status"
              aria-live="polite"
              className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-1.5"
            >
              <p className="text-sm font-bold text-emerald-900 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                <span>Onaylandı</span>
              </p>
              <p className="text-xs text-emerald-900">
                Kasa yeniden <strong>{confirmedInfo.kasaDurum}</strong> durumda.
              </p>
              <p className="text-xs text-emerald-800">
                Sonraki son tarih: <strong>{confirmedInfo.sonrakiSonTarihIstanbul}</strong>
              </p>
              {confirmedInfo.iptalEdilenTalepSayisi > 0 && (
                <p className="text-xs text-emerald-800">
                  {confirmedInfo.iptalEdilenTalepSayisi} açık talep iptal edildi ve{' '}
                  {confirmedInfo.silinenSunumSayisi} şifreli parça sunumu silindi.
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
