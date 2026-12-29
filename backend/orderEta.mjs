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
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  return { year, month, day, dayIndex: Math.floor((ms + BEIJING_OFFSET_MS) / DAY_MS) };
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

export function normalizeEtaInput(raw, now = new Date()) {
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

export function parseEtaDate(raw, now = new Date()) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  const today = getBeijingDateParts(now);

  const fullMatch = text.match(/^(\d{4})(?:年|[-/])(\d{1,2})(?:月|[-/])(\d{1,2})日?\s*(.*)$/);
  if (fullMatch) {
    const year = Number(fullMatch[1]);
    const month = Number(fullMatch[2]);
    const day = Number(fullMatch[3]);
    const dayIndex = toValidDateIndex(year, month, day);
    if (dayIndex == null) return null;
    return { year, month, day, rest: fullMatch[4].trim(), dayIndex };
  }

  const shortMatch = text.match(/^(\d{1,2})月(\d{1,2})日\s*(.*)$/);
  if (shortMatch) {
    const month = Number(shortMatch[1]);
    const day = Number(shortMatch[2]);
    let best = null;
    for (const candidateYear of [today.year - 1, today.year, today.year + 1]) {
      const dayIndex = toValidDateIndex(candidateYear, month, day);
      if (dayIndex == null) continue;
      if (!best || Math.abs(dayIndex - today.dayIndex) < Math.abs(best.dayIndex - today.dayIndex)) {
        best = { year: candidateYear, month, day, rest: shortMatch[3].trim(), dayIndex };
      }
    }
    return best;
  }

  return null;
}

export function formatEtaDisplay(raw, now = new Date()) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  const parsed = parseEtaDate(text, now);
  if (!parsed) return text;
  const today = getBeijingDateParts(now);
  const diffDays = parsed.dayIndex - today.dayIndex;
  if (diffDays === 0) return `今天${parsed.rest}`;
  if (diffDays === 1) return `明天${parsed.rest}`;
  if (diffDays === 2) return `后天${parsed.rest}`;
  const datePrefix = parsed.year === today.year
    ? `${parsed.month}月${parsed.day}日`
    : `${parsed.year}年${parsed.month}月${parsed.day}日`;
  return `${datePrefix}${parsed.rest ? ` ${parsed.rest}` : ''}`;
}

export function isEtaOverdue(raw, orderStatus, now = new Date()) {
  if (Number(orderStatus) !== 40) return false;
  const parsed = parseEtaDate(raw, now);
  if (!parsed) return false;
  const today = getBeijingDateParts(now);
  return parsed.dayIndex < today.dayIndex;
}
