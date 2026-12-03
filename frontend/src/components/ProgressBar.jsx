import React from 'react';

/**
 * AK-05: Şifreleme, gönderme ve çözme sırasında aşama metni ve ilerleme çubuğu.
 */
export function ProgressBar({ label, percent = 0 }) {
  if (!label) return null;
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  return (
    <div role="status" aria-live="polite" className="my-3">
      <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
        <div
          className="h-full bg-brand-600 transition-all duration-200"
          style={{ width: `${clamped}%` }}
        />
      </div>
      <p className="mt-1.5 text-xs font-medium text-slate-700">
        {label} %{clamped}
      </p>
    </div>
  );
}
