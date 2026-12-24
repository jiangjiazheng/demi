export function parsePriceRange(minValue, maxValue) {
  const parse = (value) => {
    if (value === '') return null;
    if (!/^\d+(\.\d{1,2})?$/.test(value)) return NaN;
    const [yuan, fraction = ''] = value.split('.');
    return Number(yuan) * 100 + Number(fraction.padEnd(2, '0'));
  };
  const min = parse(minValue);
  const max = parse(maxValue);
  if ([min, max].some((value) => value !== null && !Number.isSafeInteger(value)) ||
      (min !== null && max !== null && min > max)) return null;
  return { min, max };
}
