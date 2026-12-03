/**
 * Dİ-6.1.10: Zamanlar UTC saklanır, Europe/Istanbul saatiyle GG.AA.YYYY SS:DD gösterilir.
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
  const date = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(date.getTime())) return '';
  const parts = istanbulFormatter.formatToParts(date);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.day}.${map.month}.${map.year} ${map.hour}:${map.minute}`;
}

export function formatIstanbulDate(dateInput) {
  const full = formatIstanbulDateTime(dateInput);
  return full ? full.split(' ')[0] : '';
}

export function addDaysUtc(dateInput, days) {
  const d = new Date(dateInput instanceof Date ? dateInput.getTime() : new Date(dateInput).getTime());
  d.setUTCDate(d.getUTCDate() + days);
  return d;
}

export function diffWholeDaysUtc(startDate, endDate) {
  const startMs = new Date(startDate).getTime();
  const endMs = new Date(endDate).getTime();
  return Math.floor((endMs - startMs) / (24 * 60 * 60 * 1000));
}
