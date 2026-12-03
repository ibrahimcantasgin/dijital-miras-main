import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Download, LockOpen } from 'lucide-react';
import { apiRequest } from '../../services/api.js';
import {
  combineShareCodes,
  computeCommitmentHash,
  decryptAsset,
  decryptShareForClaim,
  decryptTextCompact,
  unwrapClaimPrivateKey,
} from '../../crypto/index.js';
import { sortTurkish } from '../../services/format.js';
import { useAuth } from '../../context/AuthContext.jsx';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import { ProgressBar } from '../../components/ProgressBar.jsx';
import tr from '../../locales/tr.json';

/**
 * UC-10 Kasa İçeriğini Görüntüle — FR-4.9.1..FR-4.9.7, Tablo 4.18
 */
export function ClaimViewPage() {
  const { talepNo } = useParams();
  const { cryptoSupport } = useAuth();

  const [pkg, setPkg] = useState(null);
  const [loading, setLoading] = useState(true);
  const [claimPassword, setClaimPassword] = useState('');
  const [pwErr, setPwErr] = useState('');
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ label: '', percent: 0 });
  const [decryptedVaultName, setDecryptedVaultName] = useState('');
  const [decryptedAssets, setDecryptedAssets] = useState(null);

  useEffect(() => {
    setLoading(true);
    apiRequest(`/claims/${talepNo}/package`)
      .then((res) => setPkg(res))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [talepNo]);

  async function handleDecryptVault(e) {
    e.preventDefault();
    setError('');
    setWarning('');
    if (claimPassword.length < 12) {
      setPwErr(tr.validation.shortPassword);
      return;
    }
    setPwErr('');
    if (!pkg || !cryptoSupport.supported) return;

    setBusy(true);
    try {
      // 1. FR-4.9.3: Talep özel anahtarını talep parolasıyla tarayıcıda aç
      setProgress({ label: 'Talep özel anahtarı açılıyor...', percent: 25 });
      let privateKey;
      try {
        privateKey = await unwrapClaimPrivateKey(
          pkg.talep.sarmalanmisTalepOzelAnahtari,
          claimPassword
        );
      } catch {
        setProgress({ label: '', percent: 0 });
        setError('Talep parolası hatalı.');
        return;
      }

      // 2. FR-4.9.4: Her parçayı RSA-OAEP ile çöz ve SHA-256 taahhüt özetini doğrula
      setProgress({ label: 'Anahtar parçaları doğrulanıyor...', percent: 50 });
      const verifiedCodes = [];
      const invalidSubmissions = [];

      for (const s of pkg.parcalar || []) {
        try {
          const shareCode = await decryptShareForClaim(s.sifreliParca, privateKey);
          const computedHash = await computeCommitmentHash(shareCode);
          if (computedHash.toLowerCase() === s.beklenenTaahhutOzeti.toLowerCase()) {
            verifiedCodes.push(shareCode);
          } else {
            invalidSubmissions.push(s.sunumNo);
          }
        } catch {
          invalidSubmissions.push(s.sunumNo);
        }
      }

      // FR-4.9.6 & Tablo 4.18 A3: Bozuk parçaları sunucuya bildir
      for (const sunumNo of invalidSubmissions) {
        await apiRequest(`/claims/${talepNo}/report-invalid-share`, {
          method: 'POST',
          body: { sunumNo },
        });
      }

      if (verifiedCodes.length < pkg.kasa.esikK) {
        setProgress({ label: '', percent: 0 });
        setError(
          `Doğrulanamayan parça dışlandığı için geçerli parça sayısı eşiğin (${pkg.kasa.esikK}) altına düştü. Talep yeniden PARÇA BEKLİYOR durumuna alındı.`
        );
        setPkg(null);
        return;
      }

      // 3. FR-4.9.5: Doğrulanmış >= K parçayı Shamir ile birleştirip kasa anahtarını oluştur
      setProgress({ label: 'Parçalar birleştiriliyor ve varlıklar çözülüyor...', percent: 75 });
      const vaultKeyBytes = combineShareCodes(verifiedCodes.slice(0, pkg.kasa.esikK));

      const vaultName = await decryptTextCompact(vaultKeyBytes, pkg.kasa.sifreliAd);
      setDecryptedVaultName(vaultName);

      // 4. FR-4.9.7: Varlıkları AES-256-GCM ile çöz (GCM doğrulaması başarısız olan gösterilmez!)
      const assetsOut = [];
      let failedGcmCount = 0;
      for (const a of pkg.varliklar || []) {
        try {
          const plain = await decryptAsset(vaultKeyBytes, a.iv, a.sifreliIcerik);
          assetsOut.push({
            varlikNo: a.varlikNo,
            eklenmeZamaniIstanbul: a.eklenmeZamaniIstanbul,
            ...plain,
          });
        } catch {
          failedGcmCount += 1;
        }
      }

      if (failedGcmCount > 0) {
        setWarning(
          `${failedGcmCount} varlığın bütünlük (GCM) doğrulaması başarısız oldu ve güvenlik gereği listelenmedi.`
        );
      }

      setDecryptedAssets(sortTurkish(assetsOut, (x) => x.baslik));
      setProgress({ label: '', percent: 0 });

      // UC-10 Adım 3: İçeriksiz görüntüleme olayını kaydet (ilk görüntülemede sahibe e-posta gider)
      await apiRequest(`/claims/${talepNo}/viewed`, { method: 'POST' });
      setClaimPassword('');
    } catch (err) {
      setProgress({ label: '', percent: 0 });
      setError(err.message || 'Paket çözülemedi.');
    } finally {
      setBusy(false);
    }
  }

  function downloadFile(dosya) {
    const link = document.createElement('a');
    link.href = `data:${dosya.mime || 'application/octet-stream'};base64,${dosya.veriBase64}`;
    link.download = dosya.ad || 'belge';
    link.click();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            {decryptedVaultName ? `Kasa İçeriği · ${decryptedVaultName}` : 'Kasa İçeriğini Görüntüle'}
          </h1>
          <p className="text-sm text-slate-600">
            Parçalar ve varlıklar yalnızca bu tarayıcıda birleştirilip çözülür.
          </p>
        </div>
        <Link to="/mirasci/taleplerim" className="text-sm font-semibold text-brand-700 hover:underline">
          ← Taleplerime dön
        </Link>
      </div>

      <AlertBanner type="error" message={error} />
      <AlertBanner type="warning" message={warning} />

      {loading ? (
        <p className="text-sm text-slate-600">Şifreli kasa paketi indiriliyor...</p>
      ) : decryptedAssets !== null ? (
        <div className="bg-white rounded-xl border border-slate-200 p-6 space-y-4">
          <div className="flex items-center gap-2 text-emerald-800 font-semibold text-sm">
            <LockOpen className="w-4 h-4" aria-hidden="true" />
            <span>Kasa başarıyla tarayıcıda çözüldü ({decryptedAssets.length} varlık)</span>
          </div>

          {decryptedAssets.length === 0 ? (
            <p className="text-sm text-slate-600 py-4">Kasada kayıtlı varlık bulunmuyor.</p>
          ) : (
            <div className="divide-y divide-slate-200">
              {decryptedAssets.map((a) => (
                <div key={a.varlikNo} className="py-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 text-xs font-semibold rounded bg-brand-50 text-brand-900 border border-brand-200">
                        {tr.assetTypes[a.tur] || a.tur}
                      </span>
                      <span className="font-bold text-sm text-slate-900">{a.baslik}</span>
                    </div>
                    <span className="text-xs text-slate-500">{a.eklenmeZamaniIstanbul}</span>
                  </div>

                  <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs space-y-1.5">
                    {a.alanlar &&
                      Object.entries(a.alanlar).map(([k, v]) =>
                        v ? (
                          <div key={k} className="flex flex-wrap gap-2">
                            <span className="font-semibold text-slate-700">{k}:</span>
                            <span className="font-mono text-slate-900 break-all">{v}</span>
                          </div>
                        ) : null
                      )}
                    {a.not && (
                      <div>
                        <span className="font-semibold text-slate-700">Mirasçıya not: </span>
                        <span className="text-slate-800 whitespace-pre-line">{a.not}</span>
                      </div>
                    )}
                    {a.dosya && (
                      <button
                        type="button"
                        onClick={() => downloadFile(a.dosya)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-brand-900 bg-brand-50 border border-brand-200 rounded-md hover:bg-brand-100"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Belgeyi İndir ({a.dosya.ad})</span>
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : pkg ? (
        <form
          onSubmit={handleDecryptVault}
          noValidate
          className="bg-white rounded-xl border border-slate-200 p-6 max-w-lg space-y-4"
        >
          <p className="text-sm text-slate-700">
            <strong>{pkg.kasa.kisaKod}</strong> kodlu kasanın şifreli paketi ve{' '}
            <strong>{pkg.parcalar.length}</strong> adet şifreli anahtar parçası indirildi. İçeriği
            çözmek için talebi oluştururken belirlediğiniz talep parolasını girin.
          </p>

          <div>
            <label htmlFor="view-claim-pw" className="block text-sm font-medium text-slate-800">
              Talep parolası <span className="text-xs text-slate-500">(zorunlu)</span>
            </label>
            <input
              id="view-claim-pw"
              type="password"
              value={claimPassword}
              onChange={(e) => setClaimPassword(e.target.value)}
              className={`mt-1 w-full px-3.5 py-2.5 text-sm rounded-lg border ${
                pwErr ? 'border-red-500' : 'border-slate-300'
              }`}
            />
            <FieldError message={pwErr} />
          </div>

          <ProgressBar label={progress.label} percent={progress.percent} />

          <button
            type="submit"
            disabled={busy || !cryptoSupport.supported}
            className="w-full py-2.5 px-4 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
          >
            {busy ? 'Çözülüyor...' : 'Parçaları Birleştir ve Çöz'}
          </button>
        </form>
      ) : null}
    </div>
  );
}
