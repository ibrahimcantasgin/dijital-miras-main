import React from 'react';
import { CheckCircle2, Clock, AlertTriangle, Lock, XCircle, CircleDashed } from 'lucide-react';
import tr from '../locales/tr.json';

const STYLE_MAP = {
  TASLAK: { bg: 'bg-amber-50 text-amber-900 border-amber-300', Icon: CircleDashed },
  HAZIR: { bg: 'bg-emerald-50 text-emerald-900 border-emerald-300', Icon: CheckCircle2 },
  ONAY_SURECINDE: { bg: 'bg-orange-50 text-orange-900 border-orange-300', Icon: Clock },
  TALEBE_ACIK: { bg: 'bg-red-50 text-red-900 border-red-300', Icon: AlertTriangle },
  AKTIF: { bg: 'bg-emerald-50 text-emerald-900 border-emerald-300', Icon: CheckCircle2 },
  YOK: { bg: 'bg-slate-100 text-slate-800 border-slate-300', Icon: Lock },
  GERI_ALINDI: { bg: 'bg-red-50 text-red-900 border-red-300', Icon: XCircle },
  DAGITIM_BEKLIYOR: { bg: 'bg-slate-100 text-slate-800 border-slate-300', Icon: Clock },
  DAGITILDI: { bg: 'bg-emerald-50 text-emerald-900 border-emerald-300', Icon: CheckCircle2 },
  GECERSIZ: { bg: 'bg-red-50 text-red-900 border-red-300', Icon: XCircle },
  PARCA_BEKLIYOR: { bg: 'bg-amber-50 text-amber-900 border-amber-300', Icon: Clock },
  ERISIME_HAZIR: { bg: 'bg-emerald-50 text-emerald-900 border-emerald-300', Icon: CheckCircle2 },
  IPTAL: { bg: 'bg-red-50 text-red-900 border-red-300', Icon: XCircle },
};

/**
 * AK-06: Durum yalnızca renkle verilmez; metin + ikon + kontrast >= 4.5:1 kullanılır.
 */
export function StatusBadge({ status, className = '' }) {
  const cfg = STYLE_MAP[status] || {
    bg: 'bg-slate-100 text-slate-800 border-slate-300',
    Icon: CircleDashed,
  };
  const label = tr.statuses[status] || status;
  const Icon = cfg.Icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border whitespace-nowrap ${cfg.bg} ${className}`}
    >
      <Icon className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
