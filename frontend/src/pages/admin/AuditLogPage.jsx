import React, { useCallback, useEffect, useState } from 'react';
import { apiRequest } from '../../services/api.js';
import { AlertBanner } from '../../components/AlertBanner.jsx';

const EVENT_TYPES = [
  '',
  'HESAP_OLUSTURULDU',
  'EPOSTA_DOGRULANDI',
  'GIRIS_BASARILI',
  'GIRIS_BASARISIZ',
  'AYDINLATMA_ONAYLANDI',
  'KASA_OLUSTURULDU',
  'VARLIK_EKLENDI',
  'VARLIK_SILINDI',
  'MIRASCI_EKLENDI',
  'YETKI_VERILDI',
  'YETKI_GERI_ALINDI',
  'GUVENILIR_KISI_EKLENDI',
  'PARCA_DAGITIM_BASLATILDI',
  'PARCA_YENIDEN_DAGITILDI',
  'PARCA_TESLIM_EDILDI',
  'SUREC_BASLADI',
  'SUREC_KADEME_GONDERILDI',
  'SUREC_SURE_DOLDU',
  'SUREC_SAHIP_IPTAL',
  'YASAM_KANITI_ONAYLANDI',
  'ARALIK_GUNCELLENDI',
  'PAROLA_DEGISTIRILDI',
  'ERISIM_TALEBI_OLUSTURULDU',
  'PARCA_SUNULDU',
  'PARCA_SUNUMU_RED',
  'BOZUK_PARCA_DISLANDI',
  'KASA_ICERIGI_GORUNTULENDI',
  'EPOSTA_HATASI',
  'YETKISIZ_ERISIM_DENEMESI',
  'YETKISIZ_TALEP_DENEMESI',
  'YETKISIZ_PAKET_DENEMESI',
];

/**
 * UC-12 Denetim Günlüğünü Görüntüle — Tablo 4.20 & FR-4.10.1..FR-4.10.4
 */
export function AuditLogPage() {
  const [filters, setFilters] = useState({
    baslangic: '',
    bitis: '',
    olayTuru: '',
    kasaNo: '',
    sayfa: 1,
  });
  const [result, setResult] = useState({ toplam: 0, sayfa: 1, sayfaBoyutu: 50, kayitlar: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadLogs = useCallback(async (f) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (f.baslangic) params.set('baslangic', new Date(f.baslangic).toISOString());
      if (f.bitis) params.set('bitis', new Date(f.bitis).toISOString());
      if (f.olayTuru) params.set('olayTuru', f.olayTuru);
      if (f.kasaNo) params.set('kasaNo', f.kasaNo);
      params.set('sayfa', String(f.sayfa || 1));

      const data = await apiRequest(`/admin/audit-logs?${params.toString()}`);
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLogs(filters);
  }, [loadLogs, filters]);

  function handleFilterSubmit(e) {
    e.preventDefault();
    setFilters((prev) => ({ ...prev, sayfa: 1 }));
  }

  const totalPages = Math.max(1, Math.ceil((result.toplam || 0) / (result.sayfaBoyutu || 50)));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Denetim Günlüğü</h1>
        <p className="text-sm text-slate-600">
          İçeriksiz güvenlik ve süreç olayları (yalnız eklenebilir; kasa içeriği, parça veya parola içermez).
        </p>
      </div>

      <AlertBanner type="error" message={error} />

      {/* Filtre Formu (Tablo 4.20 Adım 3) */}
      <form
        onSubmit={handleFilterSubmit}
        className="bg-white rounded-xl border border-slate-200 p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end"
      >
        <div>
          <label htmlFor="f-start" className="block text-xs font-medium text-slate-700 mb-1">
            Başlangıç tarihi
          </label>
          <input
            id="f-start"
            type="datetime-local"
            value={filters.baslangic}
            onChange={(e) => setFilters((p) => ({ ...p, baslangic: e.target.value, sayfa: 1 }))}
            className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300"
          />
        </div>

        <div>
          <label htmlFor="f-end" className="block text-xs font-medium text-slate-700 mb-1">
            Bitiş tarihi
          </label>
          <input
            id="f-end"
            type="datetime-local"
            value={filters.bitis}
            onChange={(e) => setFilters((p) => ({ ...p, bitis: e.target.value, sayfa: 1 }))}
            className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300"
          />
        </div>

        <div>
          <label htmlFor="f-type" className="block text-xs font-medium text-slate-700 mb-1">
            Olay türü
          </label>
          <select
            id="f-type"
            value={filters.olayTuru}
            onChange={(e) => setFilters((p) => ({ ...p, olayTuru: e.target.value, sayfa: 1 }))}
            className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 bg-white"
          >
            <option value="">Tümü</option>
            {EVENT_TYPES.filter(Boolean).map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor="f-vault" className="block text-xs font-medium text-slate-700 mb-1">
            Kasa No
          </label>
          <input
            id="f-vault"
            type="number"
            min={1}
            value={filters.kasaNo}
            onChange={(e) => setFilters((p) => ({ ...p, kasaNo: e.target.value, sayfa: 1 }))}
            placeholder="Örn: 12"
            className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300"
          />
        </div>

        <button
          type="button"
          onClick={() =>
            setFilters({ baslangic: '', bitis: '', olayTuru: '', kasaNo: '', sayfa: 1 })
          }
          className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
        >
          Filtreleri Temizle
        </button>
      </form>

      {/* Kayıt Tablosu (Tablo 4.20 Adım 2: sayfa başı 50 kayıt, yeniden eskiye) */}
      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        {loading ? (
          <p className="p-6 text-sm text-slate-600">Kayıtlar yükleniyor...</p>
        ) : result.kayitlar.length === 0 ? (
          // Tablo 4.20 A1
          <p className="p-8 text-sm text-slate-600 text-center">
            Seçilen ölçütlere uyan kayıt bulunamadı.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="px-4 py-3 font-semibold">Zaman (İstanbul)</th>
                  <th className="px-4 py-3 font-semibold">Olay Türü</th>
                  <th className="px-4 py-3 font-semibold">Aktör Rolü / No</th>
                  <th className="px-4 py-3 font-semibold">Kasa No</th>
                  <th className="px-4 py-3 font-semibold">Sonuç</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {result.kayitlar.map((row) => (
                  <tr key={row.kayitNo} className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-mono whitespace-nowrap">
                      {row.zamanIstanbul}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-900">{row.olayTuru}</td>
                    <td className="px-4 py-3 text-slate-700">
                      {row.aktorRolu} {row.aktorNo ? `#${row.aktorNo}` : ''}
                    </td>
                    <td className="px-4 py-3 font-mono text-slate-700">
                      {row.kasaNo ? `#${row.kasaNo}` : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-800 font-medium">
                        {row.sonuc}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Sayfalama */}
        <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
          <span>
            Toplam {result.toplam} kayıt · Sayfa {result.sayfa} / {totalPages}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={filters.sayfa <= 1}
              onClick={() => setFilters((p) => ({ ...p, sayfa: p.sayfa - 1 }))}
              className="px-3 py-1 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40"
            >
              Önceki
            </button>
            <button
              type="button"
              disabled={filters.sayfa >= totalPages}
              onClick={() => setFilters((p) => ({ ...p, sayfa: p.sayfa + 1 }))}
              className="px-3 py-1 border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40"
            >
              Sonraki
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
