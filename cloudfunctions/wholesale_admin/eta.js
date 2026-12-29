const DAY_MS = 86400000;
const BEIJING_OFFSET_MS = 8 * 3600000;
const RELATIVE_OFFSETS = {
  今天: 0,
  今日: 0,
  明天: 1,
  明日: 1,
  后天: 2,
};

function getBeijingDateParts(now = new Date()) {
  const ms = now instanceof Date ? now.getTime() : Number(now);
  const shifted = new Date(ms + BEIJING_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    dayIndex: Math.floor((ms + BEIJING_OFFSET_MS) / DAY_MS),
  };
}

function addDaysToBeijingParts(parts, offsetDays) {
  const target = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + offsetDays));
  return {
    year: target.getUTCFullYear(),
    month: target.getUTCMonth() + 1,
    day: target.getUTCDate(),
  };
}

function toValidDateIndex(year, month, day) {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return Math.floor(utc / DAY_MS);
}

function normalizeEtaInput(raw, now = new Date()) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const relMatch = text.match(/^(今天|今日|明天|明日|后天)\s*(.*)$/);
  if (relMatch) {
    const today = getBeijingDateParts(now);
    const target = addDaysToBeijingParts(today, RELATIVE_OFFSETS[relMatch[1]]);
    const rest = relMatch[2].trim();
    return `${target.year}年${target.month}月${target.day}日${rest ? ` ${rest}` : ''}`;
  }
  const isoMatch = text.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s*(.*))?$/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    if (toValidDateIndex(year, month, day) != null) {
      const rest = (isoMatch[4] || '').trim();
      return `${year}年${month}月${day}日${rest ? ` ${rest}` : ''}`;
    }
  }
  return text;
}

module.exports = { normalizeEtaInput };
