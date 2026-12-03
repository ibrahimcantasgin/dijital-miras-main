import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Upload } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.jsx';
import { apiRequest } from '../../services/api.js';
import {
  computeCommitmentHash,
  encryptShareForClaim,
  parseShareCode,
} from '../../crypto/index.js';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { AlertBanner } from '../../components/AlertBanner.jsx';
import { FieldError } from '../../components/FieldError.jsx';
import { ProgressBar } from '../../components/ProgressBar.jsx';
import tr from '../../locales/tr.json';

/**
 * UC-11 Anahtar Parçası Sun — Şekil 3.6 birebir tasarım, FR-4.8.1..FR-4.8.10
 */
export function GuardianClaimsPage() {
  const { cryptoSupport } = useAuth();
  const fileInputRef = useRef(null);

  const [claims, setClaims] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [codeInput, setCodeInput] = useState('');
  const [codeErr, setCodeErr] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ label: '', percent: 0 });

  const loadClaims = useCallback(async () => {
    try {
      const res = await apiRequest('/guardian/open-claims');
      const list = res.talepler || [];
      setClaims(list);
      if (list.length > 0) {
        setSelectedId((prev) => (prev && list.some((c) => c.talepNo === prev) ? prev : list[0].talepNo));
      } else {
        setSelectedId(null);
      }
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadClaims();
  }, [loadClaims]);

  const selectedClaim = claims.find((c) => c.talepNo === selectedId) || null;

  async function handleFileLoad(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setCodeErr('');
    const text = await file.text();
    const parsed = parseShareCode(text);
    if (parsed) {
      setCodeInput(parsed.parcaKodu);
    } else {
      setCodeInput(text.trim());
    }
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleSubmitShare(e) {
    e.preventDefault();
    setError('');
    setSuccess('');
    setCodeErr('');

    if (!selectedClaim) return;
    if (!cryptoSupport.supported) {
      setError(tr.app.webCryptoUnsupported);
      return;
    }

    const parsed = parseShareCode(codeInput);
    if (!parsed) {
      setCodeErr(tr.validation.invalidShareFormat);
      return;
    }

    // FR-4.8.1: Kasa kısa kimliği seçili talebin kasasıyla eşleşmiyorsa sunucuya İSTEK GÖNDERİLMEZ!
    if (parsed.kisaKod !== selectedClaim.kisaKod.toUpperCase()) {
      setCodeErr(tr.validation.wrongVaultShare);
      return;
    }

    // FR-4.8.2: Eski anahtar sürümü istemcide (ve sunucuda) reddedilir
    if (parsed.anahtarSurumu !== selectedClaim.anahtarSurumu) {
      setCodeErr(tr.validation.oldVersionShare);
      return;
    }

    setBusy(true);
    try {
      setProgress({ label: 'Taahhüt özeti hesaplanıyor (SHA-256)...', percent: 35 });
      const taahhutOzeti = await computeCommitmentHash(parsed.parcaKodu);

      // FR-4.8.3: Parça sunucuya YALNIZCA talebin RSA-OAEP açık anahtarıyla şifreli gönderilir!
      setProgress({ label: 'Parça talep açık anahtarıyla şifreleniyor (RSA-OAEP)...', percent: 70 });
      const sifreliParca = await encryptShareForClaim(
        parsed.parcaKodu,
        selectedClaim.talepAcikAnahtari
      );

      setProgress({ label: 'Şifreli parça gönderiliyor...', percent: 90 });
      const res = await apiRequest(`/guardian/claims/${selectedClaim.talepNo}/submit-share`, {
        method: 'POST',
        body: {
          parcaIndeksi: parsed.indeks,
          anahtarSurumu: parsed.anahtarSurumu,
          taahhutOzeti,
          sifreliParca,
        },
      });

      setProgress({ label: '', percent: 0 });
      setCodeInput('');
      setSuccess(res.mesaj);
      await loadClaims();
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
        <h1 className="text-2xl font-bold text-slate-900">Anahtar Parçası Sun</h1>
        <p className="text-sm text-slate-600">Sana verilen parça kartındaki kodu gir veya kart dosyasını yükle.</p>
      </div>

      <AlertBanner type="error" message={error} />
      <AlertBanner type="success" message={success} />

      {claims.length === 0 ? (
        <div className="bg-white rounded-xl border border-slate-200 p-8 text-center text-sm text-slate-600">
          Parçası size atanmış açık bir miras erişim talebi bulunmuyor.
        </div>
      ) : (
        <>
          {/* Açık Talepler Listesi (Şekil 3.6) */}
          <div className="space-y-2.5">
            {claims.map((c) => {
              const isSelected = c.talepNo === selectedId;
              return (
                <button
                  key={c.talepNo}
                  type="button"
                  onClick={() => {
                    setSelectedId(c.talepNo);
                    setCodeErr('');
                    setError('');
                  }}
                  className={`w-full text-left p-4 rounded-xl border transition-colors flex flex-wrap items-center justify-between gap-3 ${
                    isSelected
                      ? 'bg-brand-50/60 border-brand-600'
                      : 'bg-white border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    <CheckCircle2
                      className={`w-5 h-5 mt-0.5 shrink-0 ${
                        isSelected ? 'text-brand-600' : 'text-slate-300'
                      }`}
                      aria-hidden="true"
                    />
                    <div>
                      <p className="text-sm font-bold text-slate-900">
                        {c.sahipEposta} kasası{' '}
                        <span className="font-mono text-xs text-slate-500">
                          ({c.kisaKod} · v{c.anahtarSurumu})
                        </span>
                      </p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Talep eden: {c.mirasciEposta} · {c.olusturmaZamaniIstanbul} · Durum:{' '}
                        <strong>
                          {c.gecerliParcaSayisi} / {c.esikK}
                        </strong>
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <StatusBadge status={c.talepDurumu} />
                    {isSelected && (
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-brand-100 text-brand-900">
                        Seçildi
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>

          {/* Parça Kodu Sunma Kartı (Şekil 3.6) */}
          {selectedClaim && (
            <form
              onSubmit={handleSubmitShare}
              noValidate
              className="bg-white rounded-xl border border-slate-200 p-6 space-y-4"
            >
              <h2 className="text-base font-bold text-slate-900">Parça kodu</h2>

              {selectedClaim.zatenSunuldu ? (
                <AlertBanner
                  type="success"
                  message={`Bu talep için parçanız zaten sunuldu. Talep durumu: ${selectedClaim.gecerliParcaSayisi} / ${selectedClaim.esikK}`}
                />
              ) : selectedClaim.talepDurumu !== 'PARCA_BEKLIYOR' ? (
                <AlertBanner
                  type="info"
                  message={`Bu talep artık parça beklemiyor (${tr.statuses[selectedClaim.talepDurumu]}).`}
                />
              ) : (
                <>
                  <div>
                    <label htmlFor="share-code-input" className="block text-sm font-medium text-slate-800">
                      Kod <span className="text-xs text-slate-500">(zorunlu)</span>
                    </label>
                    <input
                      id="share-code-input"
                      type="text"
                      value={codeInput}
                      onChange={(e) => {
                        setCodeInput(e.target.value);
                        setCodeErr('');
                      }}
                      placeholder={`${selectedClaim.kisaKod}-v${selectedClaim.anahtarSurumu}-0${selectedClaim.atanmisIndeks}-...`}
                      className={`mt-1 w-full px-3.5 py-2.5 text-sm font-mono rounded-lg border ${
                        codeErr ? 'border-red-500 bg-red-50/30' : 'border-slate-300'
                      }`}
                    />
                    <FieldError message={codeErr} />
                  </div>

                  <ProgressBar label={progress.label} percent={progress.percent} />

                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={busy || !cryptoSupport.supported}
                      className="px-5 py-2.5 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
                    >
                      {busy ? 'Şifreleniyor...' : 'Parçayı Sun'}
                    </button>

                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".txt,.dmcard,text/plain"
                      onChange={handleFileLoad}
                      className="hidden"
                      id="share-file-upload"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50"
                    >
                      <Upload className="w-4 h-4" aria-hidden="true" />
                      <span>Dosyadan yükle</span>
                    </button>
                  </div>
                </>
              )}
            </form>
          )}
        </>
      )}
    </div>
  );
}
