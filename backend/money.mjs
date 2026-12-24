export function centsToYuan(cents) {
  if (!Number.isSafeInteger(cents) || cents < 0) return '';
  return String(BigInt(cents) / 100n) + '.' + String(cents % 100).padStart(2, '0');
}

export function yuanToCents(value) {
  const text = value.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return NaN;
  const [whole, fraction = ''] = text.split('.');
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : NaN;
}
