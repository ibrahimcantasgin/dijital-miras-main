import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const trLocale = JSON.parse(
  fs.readFileSync(path.join(__dirname, '../locales/tr.json'), 'utf8')
);

export function interpolate(template, params = {}) {
  if (!template) return '';
  return template.replace(/\{(\w+)\}/g, (_, key) =>
    params[key] !== undefined && params[key] !== null ? String(params[key]) : ''
  );
}

export function tError(kod, params) {
  const tpl = trLocale.errors[kod] || trLocale.errors.GENEL_HATA;
  return interpolate(tpl, params);
}

export function tMessage(kod, params) {
  const tpl = trLocale.messages[kod] || '';
  return interpolate(tpl, params);
}

/**
 * Standart uygulama hatası — Tablo 3.2: HTTP kodu + {"kod","mesaj","olayNo"}
 * NFR-5.2.11: Yığın izi, içerik veya kişisel veri asla istemciye dönmez.
 */
export class AppError extends Error {
  constructor(statusCode, kod, params = {}) {
    super(tError(kod, params));
    this.statusCode = statusCode;
    this.kod = kod;
    this.olayNo = crypto.randomUUID();
    this.isOperational = true;
  }

  toJSON() {
    return {
      kod: this.kod,
      mesaj: this.message,
      olayNo: this.olayNo,
    };
  }
}
