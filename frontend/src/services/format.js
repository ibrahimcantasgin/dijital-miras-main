/**
 * Dİ-6.1.10: Zamanlar UTC saklanır, Europe/Istanbul saatiyle GG.AA.YYYY SS:DD gösterilir;
 * listeler Türkçe alfabeyle sıralanır ("Cem, Çiğdem, Dilek").
 */
const istanbulFormatter = new Intl.DateTimeFormat('tr-TR', {
  timeZone: 'Europe/Istanbul',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatIstanbulDateTime(dateInput) {
  if (!dateInput) return '-';
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) return '-';
  const parts = istanbulFormatter.formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.day}.${map.month}.${map.year} ${map.hour}:${map.minute}`;
}

export function sortTurkish(items, getText) {
  return [...items].sort((a, b) =>
    String(getText(a) || '').localeCompare(String(getText(b) || ''), 'tr', { sensitivity: 'base' })
  );
}

/**
 * Dİ-6.1.11: E-postalar yerel ayardan bağımsız (ASCII) küçük harfle karşılaştırılır.
 */
export function normalizeEmailAscii(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  let out = '';
  for (let i = 0; i < trimmed.length; i += 1) {
    const code = trimmed.charCodeAt(i);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : trimmed[i];
  }
  return out;
}

export function maskEmail(email) {
  if (!email || !email.includes('@')) return email || '';
  const [local, domain] = email.split('@');
  if (local.length <= 1) return `${local}***@${domain}`;
  return `${local[0]}***@${domain}`;
}
