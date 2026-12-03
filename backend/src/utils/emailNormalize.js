/**
 * Dİ-6.1.11: E-postalar yerel ayardan bağımsız (ASCII) küçük harfle karşılaştırılır.
 * Türkçe I -> ı dönüşümü UYGULANMAZ ("INFO@..." === "info@...").
 */
export function normalizeEmail(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  let out = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      out += String.fromCharCode(code + 32);
    } else {
      out += trimmed[i];
    }
  }
  return out;
}

const BASIC_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function isValidEmail(raw) {
  const norm = normalizeEmail(raw);
  return norm.length > 3 && norm.length <= 320 && BASIC_EMAIL_RE.test(norm);
}
