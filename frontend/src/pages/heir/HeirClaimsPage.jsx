import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiRequest } from '../../services/api.js';
import { StatusBadge } from '../../components/StatusBadge.jsx';
import { AlertBanner } from '../../components/AlertBanner.jsx';

export function HeirClaimsPage() {
  const [claims, setClaims] = useState([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    apiRequest('/claims')
      .then((res) => setClaims(res.talepler || []))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Taleplerim</h1>
        <p className="text-sm text-slate-600">
          Oluşturduğunuz miras erişim taleplerinin parça eşik durumunu buradan izleyin.
        </p>
      </div>

      <AlertBanner type="error" message={error} />

      <div className="bg-white rounded-xl border border-slate-200 divide-y divide-slate-200">
        {loading ? (
          <p className="p-6 text-sm text-slate-600">Yükleniyor...</p>
        ) : claims.length === 0 ? (
          <p className="p-6 text-sm text-slate-600 text-center">
            Henüz bir erişim talebi oluşturmadınız.
          </p>
        ) : (
          claims.map((c) => (
            <div key={c.talepNo} className="p-5 flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm font-bold text-slate-900">
                  {c.sahipEposta}{' '}
                  <span className="font-mono text-xs text-slate-500">
                    ({c.kisaKod} · v{c.anahtarSurumu})
                  </span>
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  Oluşturulma: {c.olusturmaZamaniIstanbul} • Geçerli parça:{' '}
                  <strong>
                    {c.gecerliParcaSayisi} / {c.esikK}
                  </strong>
                </p>
              </div>

              <div className="flex items-center gap-3">
                <StatusBadge status={c.durum} />
                {c.durum === 'ERISIME_HAZIR' && (
                  <Link
                    to={`/mirasci/talep/${c.talepNo}`}
                    className="px-4 py-2 text-xs font-semibold text-white bg-brand-600 hover:bg-brand-700 rounded-lg"
                  >
                    Kasa İçeriğini Görüntüle
                  </Link>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
