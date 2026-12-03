import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { apiRequest } from '../services/api.js';
import { AlertBanner } from '../components/AlertBanner.jsx';

export function VerifyEmailPage() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [state, setState] = useState({ loading: true, message: '', error: '' });

  useEffect(() => {
    if (!token) {
      setState({ loading: false, message: '', error: 'Doğrulama belirteci bulunamadı.' });
      return;
    }
    apiRequest(`/auth/verify-email?token=${encodeURIComponent(token)}`)
      .then((res) => setState({ loading: false, message: res.mesaj, error: '' }))
      .catch((err) => setState({ loading: false, message: '', error: err.message }));
  }, [token]);

  return (
    <div className="min-h-screen bg-[#f4f6f5] flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-6 max-w-md w-full space-y-4">
        <h1 className="text-xl font-bold text-slate-900">E-posta Doğrulama</h1>
        {state.loading && <p className="text-sm text-slate-600">Doğrulanıyor...</p>}
        <AlertBanner type="success" message={state.message} />
        <AlertBanner type="error" message={state.error} />
        <Link
          to="/giris"
          className="inline-block px-4 py-2 text-sm font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg"
        >
          Giriş Sayfasına Git
        </Link>
      </div>
    </div>
  );
}
