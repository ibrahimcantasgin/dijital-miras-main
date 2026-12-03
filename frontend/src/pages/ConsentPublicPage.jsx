import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../services/api.js';
import tr from '../locales/tr.json';

export function ConsentPublicPage() {
  const [doc, setDoc] = useState(null);

  useEffect(() => {
    apiRequest('/auth/consent/current').then(setDoc).catch(() => {});
  }, []);

  return (
    <div className="min-h-screen bg-[#f4f6f5] py-10 px-4">
      <div className="max-w-2xl mx-auto bg-white rounded-2xl shadow-sm border border-slate-200 p-6 sm:p-8 space-y-4">
        <h1 className="text-xl font-bold text-slate-900">
          {doc?.baslik || 'KVKK Aydınlatma Metni'}
        </h1>
        {doc?.metinSurumu && (
          <p className="text-xs font-medium text-slate-500">Sürüm: {doc.metinSurumu}</p>
        )}
        <div className="text-sm text-slate-800 whitespace-pre-line leading-relaxed">
          {doc?.icerik || tr.app.legalDisclaimer}
        </div>
        <div className="pt-4 border-t border-slate-100">
          <Link to="/giris" className="text-sm font-semibold text-brand-700 hover:underline">
            ← Giriş sayfasına dön
          </Link>
        </div>
      </div>
    </div>
  );
}
