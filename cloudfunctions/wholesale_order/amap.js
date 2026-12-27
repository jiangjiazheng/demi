const DEFAULT_ORIGIN_ADDRESS = '广州市花都区雅瑶综合市场 A10栋13档';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;
const REQUEST_TIMEOUT_MS = 3500;
const COARSE_LEVELS = new Set(['国家', '省']);

const geocodeCache = new Map();
const poiCache = new Map();
const regeoCache = new Map();
const routeCache = new Map();

function readCache(cache, key) {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return undefined;
  }
  return entry.value;
}

function writeCache(cache, key, value) {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }
  cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

function clearAmapCache() {
  geocodeCache.clear();
  poiCache.clear();
  regeoCache.clear();
  routeCache.clear();
}

function buildAddressText(address) {
  if (!address || typeof address !== 'object') return '';
  return [
    address.provinceName,
    address.cityName,
    address.districtName,
    address.detailAddress,
    address.address,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim())
    .join('');
}

function stringOrEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

async function fetchJson(url, fetchImpl) {
  const fn = fetchImpl || globalThis.fetch;
  if (typeof fn !== 'function') return null;
  const init = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }
    : undefined;
  const res = await fn(url, init);
  if (!res || !res.ok) return null;
  return res.json();
}

async function geocodeEntry(addressText, city, apiKey, fetchImpl, expectedDistrict = '') {
  const text = String(addressText || '').trim();
  const key = String(apiKey || '').trim();
  if (!text || !key) return null;
  const cityText = String(city || '').trim();
  const districtText = String(expectedDistrict || '').trim();
  const cacheKey = `${cityText}::${districtText}::${text}`;
  const cached = readCache(geocodeCache, cacheKey);
  if (cached !== undefined) return cached;

  try {
    const params = new URLSearchParams({ address: text, key });
    if (cityText) params.set('city', cityText);
    const data = await fetchJson(`https://restapi.amap.com/v3/geocode/geo?${params.toString()}`, fetchImpl);
    if (!data || data.status !== '1' || !Array.isArray(data.geocodes) || !data.geocodes.length) {
      return null;
    }
    const candidates = data.geocodes.filter((g) => g && typeof g.location === 'string' && g.location.includes(',') &&
      !COARSE_LEVELS.has(stringOrEmpty(g.level)));
    const chosen = districtText
      ? candidates.find((g) => stringOrEmpty(g.district) === districtText)
      : candidates[0];
    if (!chosen) return null;
    const entry = {
      location: chosen.location.trim(),
      level: stringOrEmpty(chosen.level),
      district: stringOrEmpty(chosen.district),
    };
    writeCache(geocodeCache, cacheKey, entry);
    return entry;
  } catch {
    return null;
  }
}

async function geocodeAddress(addressText, city, apiKey, fetchImpl, expectedDistrict = '') {
  const entry = await geocodeEntry(addressText, city, apiKey, fetchImpl, expectedDistrict);
  return entry ? entry.location : null;
}

async function searchPoiLocation(keywords, city, apiKey, fetchImpl, expectedDistrict = '') {
  const kw = String(keywords || '').trim();
  const key = String(apiKey || '').trim();
  if (!kw || !key) return null;
  const cityText = String(city || '').trim();
  const districtText = String(expectedDistrict || '').trim();
  const cacheKey = `${cityText}::${districtText}::${kw}`;
  const cached = readCache(poiCache, cacheKey);
  if (cached !== undefined) return cached;

  try {
    const params = new URLSearchParams({ keywords: kw, citylimit: 'true', offset: '3', key });
    if (cityText) params.set('city', cityText);
    const data = await fetchJson(`https://restapi.amap.com/v3/place/text?${params.toString()}`, fetchImpl);
    if (!data || data.status !== '1' || !Array.isArray(data.pois) || !data.pois.length) {
      return null;
    }
    const candidates = data.pois.filter((p) => p && typeof p.location === 'string' && p.location.includes(','));
    const chosen = districtText
      ? candidates.find((p) => stringOrEmpty(p.adname) === districtText)
      : candidates[0];
    if (!chosen) return null;
    const entry = {
      location: chosen.location.trim(),
      district: stringOrEmpty(chosen.adname),
      name: stringOrEmpty(chosen.name),
    };
    writeCache(poiCache, cacheKey, entry);
    return entry;
  } catch {
    return null;
  }
}

async function reverseGeocode(location, apiKey, fetchImpl) {
  const loc = String(location || '').trim();
  const key = String(apiKey || '').trim();
  if (!loc || !loc.includes(',') || !key) return null;
  const cached = readCache(regeoCache, loc);
  if (cached !== undefined) return cached;

  try {
    const params = new URLSearchParams({ location: loc, extensions: 'base', key });
    const data = await fetchJson(`https://restapi.amap.com/v3/geocode/regeo?${params.toString()}`, fetchImpl);
    const comp = data?.status === '1' ? data?.regeocode?.addressComponent : null;
    if (!comp) return null;
    const resolved = {
      provinceName: stringOrEmpty(comp.province),
      cityName: stringOrEmpty(comp.city) || stringOrEmpty(comp.province),
      districtName: stringOrEmpty(comp.district),
      township: stringOrEmpty(comp.township),
      formattedAddress: stringOrEmpty(data.regeocode.formatted_address),
    };
    if (!resolved.districtName) return null;
    writeCache(regeoCache, loc, resolved);
    return resolved;
  } catch {
    return null;
  }
}

async function resolveAddressLocation(address, apiKey, fetchImpl) {
  const destText = buildAddressText(address);
  if (!destText) return null;
  const destCity = stringOrEmpty(address?.cityName);
  const destDistrict = stringOrEmpty(address?.districtName);
  const detail = stringOrEmpty(address?.detailAddress) || stringOrEmpty(address?.address);

  const geo = await geocodeEntry(destText, destCity, apiKey, fetchImpl, destDistrict);
  if (geo && geo.level !== '区县') {
    return geo.location;
  }
  if (detail) {
    const poi = await searchPoiLocation(detail, destDistrict || destCity, apiKey, fetchImpl, destDistrict);
    if (poi) return poi.location;
  }
  return geo ? geo.location : null;
}

async function drivingRoute(originLoc, destLoc, apiKey, fetchImpl) {
  const origin = String(originLoc || '').trim();
  const dest = String(destLoc || '').trim();
  const key = String(apiKey || '').trim();
  if (!origin || !dest || !key) return null;
  const cacheKey = `${origin}->${dest}`;
  const cached = readCache(routeCache, cacheKey);
  if (cached !== undefined) return cached;

  try {
    const params = new URLSearchParams({
      origin,
      destination: dest,
      strategy: '0',
      extensions: 'base',
      key,
    });
    const data = await fetchJson(`https://restapi.amap.com/v3/direction/driving?${params.toString()}`, fetchImpl);
    const path = data?.status === '1' && Array.isArray(data?.route?.paths) ? data.route.paths[0] : null;
    if (!path) return null;
    const meters = Number(path.distance);
    const seconds = Number(path.duration);
    if (!Number.isFinite(meters) || meters < 0 || !Number.isFinite(seconds) || seconds < 0) {
      return null;
    }
    const result = {
      distanceKm: Math.round((meters / 1000) * 10) / 10,
      durationMinutes: Math.ceil(seconds / 60),
    };
    writeCache(routeCache, cacheKey, result);
    return result;
  } catch {
    return null;
  }
}

async function estimateDrivingRoute(shippingCfg, address, options = {}) {
  if (!shippingCfg || shippingCfg.distanceEnabled !== true) return null;
  const apiKey = String(options.apiKey ?? process.env.AMAP_KEY ?? '').trim();
  if (!apiKey) return null;
  const destText = buildAddressText(address);
  if (!destText) return null;

  const amapMode = shippingCfg.amapMode === 'region' ? 'region' : 'drive';
  if (amapMode === 'region') {
    const destLoc = await resolveAddressLocation(address, apiKey, options.fetchImpl);
    if (!destLoc) return null;
    const regeo = await reverseGeocode(destLoc, apiKey, options.fetchImpl);
    if (!regeo) return null;
    const expectedDistrict = stringOrEmpty(address?.districtName);
    if (expectedDistrict && regeo.districtName && regeo.districtName !== expectedDistrict) {
      return null;
    }
    return {
      mode: 'region',
      resolvedAddress: {
        ...regeo,
        detailAddress: stringOrEmpty(address?.detailAddress) || stringOrEmpty(address?.address),
      },
    };
  }

  const originText = typeof shippingCfg.originAddress === 'string' && shippingCfg.originAddress.trim()
    ? shippingCfg.originAddress.trim()
    : DEFAULT_ORIGIN_ADDRESS;
  const destCity = stringOrEmpty(address?.cityName);
  const destDistrict = stringOrEmpty(address?.districtName);
  const originLoc = await geocodeAddress(originText, '广州市', apiKey, options.fetchImpl);
  if (!originLoc) return null;
  const destLoc = await geocodeAddress(destText, destCity, apiKey, options.fetchImpl, destDistrict);
  if (!destLoc) return null;
  return drivingRoute(originLoc, destLoc, apiKey, options.fetchImpl);
}

module.exports = {
  DEFAULT_ORIGIN_ADDRESS,
  estimateDrivingRoute,
  geocodeAddress,
  searchPoiLocation,
  reverseGeocode,
  resolveAddressLocation,
  drivingRoute,
  clearAmapCache,
};
