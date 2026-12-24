const { createHash } = require('node:crypto');

const rulesCollection = 'wholesale_pricing_rules';
const rolesCollection = 'wholesale_pricing_roles';
const retail = 'retail';
const largeCustomer = 'largeCustomer';
const roleCatalogId = 'catalog';
const customRole = (role) => typeof role === 'string' && /^role_[a-f0-9]{32}$/.test(role);
const validRole = (role) => role === retail || role === largeCustomer || customRole(role);
const validTierPricingMode = (mode) => mode === undefined || mode === null || mode === 'combined' || mode === 'per_sku';
const normalizeTierPricingMode = (mode) => (mode === 'per_sku' ? 'per_sku' : 'combined');
const referenceKey = (code) => 'ref_' + createHash('sha256').update(code).digest('hex');
const maxLines = 100;
const maxSkuQuantity = 9999;
const maxProductQuantity = maxLines * maxSkuQuantity;

const customerKey = (openid) => createHash('sha256').update(openid).digest('hex');

async function readOptionalDocument(reference) {
  try {
    const { data } = await reference.get();
    return Array.isArray(data) ? data[0] : data;
  } catch (error) {
    if (error.code !== 'DOCUMENT_NOT_FOUND') throw error;
    return null;
  }
}

function defaultRow(rows) {
  return rows.find(({ role, minimum }) => role === retail && minimum === 1);
}

function baselinePrices(rows, skus) {
  if (!Array.isArray(rows) || !Array.isArray(skus)) return [];
  const baseBySku = new Map();
  for (const row of rows) {
    if (!row || row.role !== retail || row.minimum !== 1 || !Array.isArray(row.prices)) continue;
    for (const entry of row.prices) {
      if (entry && typeof entry.id === 'string' && Number.isSafeInteger(entry.price) && entry.price >= 0) {
        baseBySku.set(entry.id, entry.price);
      }
    }
  }
  return skus.map((sku) => {
    const id = String(sku?.skuId ?? '');
    return { id, price: baseBySku.get(id) };
  });
}

function validRows(rows, skus, mode = 'combined') {
  if (!Array.isArray(rows) || !rows.length || rows.length > 30 || !Array.isArray(skus) || !skus.length) return false;
  const ids = skus.map((sku) => String(sku?.skuId ?? ''));
  const validIds = new Set(ids);
  if (validIds.size !== ids.length || validIds.has('') || ids.some((id) => !id.trim() || id.length > 128)) return false;
  if (!validTierPricingMode(mode)) return false;
  const isPerSku = mode === 'per_sku';
  const thresholds = new Set();
  const skuThresholds = new Set();
  const retailBaseline = new Set();

  for (const row of rows) {
    if (!row || !validRole(row.role) || !Number.isSafeInteger(row.minimum) ||
        row.minimum < 1 || row.minimum > maxProductQuantity || !Array.isArray(row.prices)) return false;
    if (isPerSku) {
      if (!row.prices.length || row.prices.length > ids.length) return false;
    } else {
      if (row.prices.length !== ids.length) return false;
      const key = JSON.stringify([row.role, row.minimum]);
      if (thresholds.has(key)) return false;
      thresholds.add(key);
    }
    const seen = new Set();
    for (const entry of row.prices) {
      if (!entry || !validIds.has(entry.id) || seen.has(entry.id) ||
          !Number.isSafeInteger(entry.price) || entry.price < 0) return false;
      seen.add(entry.id);
      if (isPerSku) {
        const skuKey = JSON.stringify([row.role, entry.id, row.minimum]);
        if (skuThresholds.has(skuKey)) return false;
        skuThresholds.add(skuKey);
        if (row.role === retail && row.minimum === 1) retailBaseline.add(entry.id);
      }
    }
  }
  if (isPerSku) return retailBaseline.size === ids.length;
  return Boolean(defaultRow(rows));
}

function effectiveTiers(rows, role, mode = 'combined') {
  if (mode !== 'per_sku') {
    const own = role !== retail && validRole(role) ? rows.filter((row) => row.role === role) : [];
    const firstOwn = Math.min(Infinity, ...own.map(({ minimum }) => minimum));
    return own.concat(rows.filter((row) => row.role === retail && row.minimum < firstOwn))
      .sort((left, right) => right.minimum - left.minimum)
      .map(({ minimum, prices }) => ({ minimum, prices: prices.map(({ id, price }) => ({ id, price })) }));
  }
  const hasOwnRole = role !== retail && validRole(role);
  const perSkuEntries = new Map();
  for (const row of rows) {
    if (row.role !== retail && (!hasOwnRole || row.role !== role)) continue;
    for (const entry of row.prices) {
      if (!perSkuEntries.has(entry.id)) perSkuEntries.set(entry.id, []);
      perSkuEntries.get(entry.id).push({ role: row.role, minimum: row.minimum, price: entry.price });
    }
  }
  const merged = new Map();
  for (const [skuId, entries] of perSkuEntries) {
    const own = hasOwnRole ? entries.filter((entry) => entry.role === role) : [];
    const firstOwn = Math.min(Infinity, ...own.map(({ minimum }) => minimum));
    const active = own.concat(entries.filter((entry) => entry.role === retail && entry.minimum < firstOwn));
    for (const entry of active) {
      if (!merged.has(entry.minimum)) merged.set(entry.minimum, []);
      merged.get(entry.minimum).push({ id: skuId, price: entry.price });
    }
  }
  return [...merged.entries()]
    .sort((left, right) => right[0] - left[0])
    .map(([minimum, prices]) => ({ minimum, prices }));
}

function resolveSkuTierPrice(tiers, skuId, quantity) {
  if (!Array.isArray(tiers) || !tiers.length) return undefined;
  const targetId = String(skuId);
  const count = Number(quantity);
  for (const tier of tiers) {
    if (tier.minimum > count) continue;
    const hit = tier.prices?.find(({ id }) => String(id) === targetId);
    if (hit !== undefined) return hit.price;
  }
  return undefined;
}

module.exports = {
  rulesCollection, rolesCollection, retail, largeCustomer, roleCatalogId, customRole, validRole,
  validTierPricingMode, normalizeTierPricingMode, referenceKey, customerKey, readOptionalDocument,
  defaultRow, baselinePrices, validRows, effectiveTiers, resolveSkuTierPrice, maxLines, maxSkuQuantity,
};
