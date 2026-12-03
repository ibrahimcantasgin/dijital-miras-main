import React from 'react';
import { AlertCircle, CheckCircle2, Info, AlertTriangle } from 'lucide-react';

const VARIANTS = {
  error: {
    box: 'bg-red-50 border-red-300 text-red-900',
    Icon: AlertCircle,
    role: 'alert',
    live: 'assertive',
  },
  success: {
    box: 'bg-emerald-50 border-emerald-300 text-emerald-900',
    Icon: CheckCircle2,
    role: 'status',
    live: 'polite',
  },
  warning: {
    box: 'bg-amber-50 border-amber-300 text-amber-900',
    Icon: AlertTriangle,
    role: 'status',
    live: 'polite',
  },
  info: {
    box: 'bg-brand-50 border-brand-200 text-brand-900',
    Icon: Info,
    role: 'status',
    live: 'polite',
  },
};

/**
 * AK-04 & AK-06: Sayfa üstü işlem hatası/durum kutusu, ekran okuyucuya duyurulur.
 */
export function AlertBanner({ type = 'info', message, children, className = '' }) {
  if (!message && !children) return null;
  const v = VARIANTS[type] || VARIANTS.info;
  const Icon = v.Icon;

  return (
    <div
      role={v.role}
      aria-live={v.live}
      className={`flex items-start gap-2.5 px-4 py-3 rounded-lg border text-sm ${v.box} ${className}`}
    >
      <Icon className="w-4 h-4 mt-0.5 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 break-words">{message || children}</div>
    </div>
  );
}
