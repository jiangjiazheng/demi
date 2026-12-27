// Shared implementation mirrored into both independently deployed functions.
const first = result => Array.isArray(result.data) ? result.data[0] : result.data;

function groupOrderItems(items) {
  const products = new Map();
  if (!Array.isArray(items) || !items.length) return null;
  for (const { goodsDocumentId, skuId, buyQuantity } of items) {
    if (typeof goodsDocumentId !== 'string' || !goodsDocumentId ||
        typeof skuId !== 'string' || !skuId || !Number.isSafeInteger(buyQuantity) || buyQuantity <= 0) return null;
    if (!products.has(goodsDocumentId)) products.set(goodsDocumentId, new Map());
    const skus = products.get(goodsDocumentId);
    const quantity = (skus.get(skuId) || 0) + buyQuantity;
    if (!Number.isSafeInteger(quantity)) return null;
    skus.set(skuId, quantity);
  }
  return products;
}

function remainingLockedItems(items) {
  if (!groupOrderItems(items)) return null;
  const remaining = [];
  for (const item of items) {
    const released = item.preDeliveryReturnedQuantity ?? 0;
    if (!Number.isSafeInteger(released) || released < 0 || released > item.buyQuantity) return null;
    if (released < item.buyQuantity) remaining.push({ ...item, buyQuantity: item.buyQuantity - released });
  }
  return remaining;
}

async function releaseOrConsume(db, transaction, items, release) {
  const products = groupOrderItems(items);
  if (!products) return false;
  const updates = [];
  for (const [id, skus] of [...products.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ref = transaction.collection('wholesale_goods').doc(id);
    const product = first(await ref.get());
    if (!Array.isArray(product?.skuList)) return false;
    const skuList = structuredClone(product.skuList);
    for (const [id, quantity] of skus) {
      const matches = skuList.filter(sku => String(sku.skuId) === id);
      if (matches.length !== 1) return false;
      const sku = matches[0];
      const locked = Number(sku.lockedStockQuantity);
      if (!Number.isSafeInteger(locked) || locked < quantity) return false;
      sku.lockedStockQuantity = locked - quantity;
      if (release) {
        const stock = sku.stockInfo?.stockQuantity != null ? sku.stockInfo : sku;
        const available = Number(stock.stockQuantity);
        if (!Number.isSafeInteger(available) || available < 0 || !Number.isSafeInteger(available + quantity)) return false;
        stock.stockQuantity = available + quantity;
      }
    }
    updates.push({ ref, skuList });
  }
  for (const { ref, skuList } of updates) await ref.update({ skuList: db.command.set(skuList) });
  return true;
}

async function restockOrderItems(db, transaction, items) {
  const products = groupOrderItems(items);
  if (!products) return false;
  const updates = [];
  for (const [id, skus] of [...products.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const ref = transaction.collection('wholesale_goods').doc(id);
    const product = first(await ref.get());
    if (!Array.isArray(product?.skuList)) return false;
    const skuList = structuredClone(product.skuList);
    for (const [skuId, quantity] of skus) {
      const matches = skuList.filter(sku => String(sku.skuId) === skuId);
      if (matches.length !== 1) return false;
      const sku = matches[0];
      const stock = sku.stockInfo?.stockQuantity != null ? sku.stockInfo : sku;
      const available = Number(stock.stockQuantity);
      if (!Number.isSafeInteger(available) || available < 0 || !Number.isSafeInteger(available + quantity)) return false;
      stock.stockQuantity = available + quantity;
    }
    updates.push({ ref, skuList });
  }
  for (const { ref, skuList } of updates) await ref.update({ skuList: db.command.set(skuList) });
  return true;
}

module.exports = { remainingLockedItems, groupOrderItems, releaseOrConsume, restockOrderItems };
