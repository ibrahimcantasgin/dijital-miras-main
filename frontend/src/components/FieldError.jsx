import React from 'react';

/**
 * AK-04: Alan hatası alanın altında kırmızı ve "✕" işareti ile verilir.
 */
export function FieldError({ id, message }) {
  if (!message) return null;
  return (
    <p id={id} role="alert" className="mt-1.5 text-xs font-medium text-red-700 flex items-center gap-1">
      <span aria-hidden="true">✕</span>
      <span>{message}</span>
    </p>
  );
}
