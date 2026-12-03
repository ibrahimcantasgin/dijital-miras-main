import React, { useEffect } from 'react';
import { X, BookOpen } from 'lucide-react';
import tr from '../locales/tr.json';

/**
 * 2.6 Kullanıcı Belgeleri (KB-1..KB-4 & KB-6): Uygulama içi yardım paneli.
 */
export function HelpDrawer({ open, onClose }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const docs = [tr.help.kb1, tr.help.kb2, tr.help.kb3, tr.help.kb4];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/40"
      role="dialog"
      aria-modal="true"
      aria-label="Yardım ve Kullanım Rehberi"
    >
      <div className="bg-white w-full max-w-md h-full shadow-2xl border-l border-slate-200 flex flex-col">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200">
          <div className="flex items-center gap-2 font-semibold text-slate-900">
            <BookOpen className="w-5 h-5 text-brand-600" aria-hidden="true" />
            <span>Yardım ve Rehberler</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Yardım panelini kapat"
            className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
        <div className="p-5 space-y-5 overflow-y-auto flex-1">
          {docs.map((doc) => (
            <section key={doc.title} className="p-4 rounded-xl bg-slate-50 border border-slate-200">
              <h3 className="text-sm font-semibold text-brand-900">{doc.title}</h3>
              <p className="mt-2 text-xs text-slate-700 leading-relaxed">{doc.body}</p>
            </section>
          ))}
          <section className="p-4 rounded-xl bg-amber-50 border border-amber-200">
            <h3 className="text-sm font-semibold text-amber-900">Hukuki Bilgilendirme (KB-6)</h3>
            <p className="mt-1.5 text-xs text-amber-900 leading-relaxed">{tr.app.legalDisclaimer}</p>
          </section>
        </div>
      </div>
    </div>
  );
}
