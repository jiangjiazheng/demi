const {
  rulesCollection, rolesCollection, retail, validRole, normalizeTierPricingMode, customerKey, readOptionalDocument,
  validRows, effectiveTiers, maxLines,
} = require('./pricing-rules');

class PricingError extends Error {}

async function loadTiers(db, openid, products, partial = false) {
  const configured = products.filter(({ pricingRevision }) => pricingRevision != null);
  if (!configured.length) return new Map();
  const grant = await readOptionalDocument(db.collection(rolesCollection).doc(customerKey(openid)));
  const role = validRole(grant?.role) ? grant.role : retail;
  const schedules = new Map();
  // Keep transaction reads sequential.
  for (const product of configured) {
    const rule = await readOptionalDocument(db.collection(rulesCollection).doc(product._id));
    const mode = normalizeTierPricingMode(product.tierPricingMode);
    if (typeof product.pricingRevision !== 'string' || rule?.revision !== product.pricingRevision ||
        !validRows(rule.rows, product.skuList, mode)) {
      if (partial) continue;
      throw new PricingError('商品阶梯价格配置有误，请联系商家');
    }
    schedules.set(product._id, effectiveTiers(rule.rows, role, mode));
  }
  return schedules;
}

async function quoteTiers(db, openid, ids, partial = false) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > maxLines || new Set(ids).size !== ids.length ||
      ids.some((id) => typeof id !== 'string' || !id.trim() || id.length > 128)) {
    throw new PricingError('商品编号无效');
  }
  // Resolve the caller's tiers against one consistent product/configuration snapshot.
  return db.runTransaction(async (transaction) => {
    const products = [];
    for (const id of [...ids].sort()) {
      const product = await readOptionalDocument(transaction.collection('wholesale_goods').doc(id));
      if (!product || product.archivedByMerchant || [0, '0', false].includes(product.isPutOnSale)) {
        if (partial) continue;
        throw new PricingError('商品不存在或已下架');
      }
      products.push({ ...product, _id: id });
    }
    const schedules = await loadTiers(transaction, openid, products, partial);
    return products.map(({ _id: id, pricingRevision }) => ({
      id, revision: pricingRevision ?? null, tiers: schedules.get(id) || [],
    }));
  });
}

module.exports = { PricingError, loadTiers, quoteTiers };
