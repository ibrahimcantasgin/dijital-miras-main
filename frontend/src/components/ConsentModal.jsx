import React, { useState } from 'react';
import { apiRequest } from '../services/api.js';
import { AlertBanner } from './AlertBanner.jsx';

/**
 * Dİ-6.1.6: Yeni sürüm aydınlatma metni sahibe sonraki girişte gösterilip onayı kaydedilir.
 */
export function ConsentModal({ consent, onAccepted }) {
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  if (!consent) return null;

  async function handleAccept(e) {
    e.preventDefault();
    if (!checked) {
      setError('Devam etmek için güncellenen aydınlatma metnini onaylayın.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await apiRequest('/auth/consent/accept', {
        method: 'POST',
        body: { metinSurumu: consent.metinSurumu },
      });
      onAccepted();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="consent-modal-title"
    >
      <form
        onSubmit={handleAccept}
        className="bg-white rounded-xl shadow-xl border border-slate-200 max-w-2xl w-full p-6 max-h-[90vh] flex flex-col"
      >
        <h2 id="consent-modal-title" className="text-lg font-bold text-slate-900">
          {consent.baslik}
        </h2>
        <p className="text-xs text-slate-600 mt-1">Sürüm: {consent.metinSurumu}</p>

        <div className="mt-4 p-4 bg-slate-50 border border-slate-200 rounded-lg overflow-y-auto text-sm text-slate-800 whitespace-pre-line flex-1 max-h-72">
          {consent.icerik}
        </div>

        <AlertBanner type="error" message={error} className="mt-3" />

        <label className="mt-4 flex items-start gap-2.5 text-sm text-slate-800 cursor-pointer">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => setChecked(e.target.checked)}
            className="mt-1 h-4 w-4 accent-brand-600"
          />
          <span>
            Güncellenen KVKK Aydınlatma Metni (Sürüm {consent.metinSurumu}) içeriğini okudum ve
            açık rızamla onaylıyorum. (zorunlu)
          </span>
        </label>

        <div className="mt-5 flex justify-end">
          <button
            type="submit"
            disabled={busy}
            className="px-5 py-2.5 text-sm font-medium text-white bg-brand-600 hover:bg-brand-700 rounded-lg disabled:opacity-50"
          >
            {busy ? 'Kaydediliyor...' : 'Onayla ve Devam Et'}
          </button>
        </div>
      </form>
    </div>
  );
}
