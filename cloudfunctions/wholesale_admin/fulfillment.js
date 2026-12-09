const { first } = require('./catalog');

const invalid = message => ({ code: 'INVALID_REQUEST', message });
const success = { code: 'OK', data: null };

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

async function releaseOrConsume(db, transaction, items, release) {
  const products = groupOrderItems(items);
  if (!products) return false;
  const updates = [];
  for (const [id, skus] of products) {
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

async function fulfill(db, transaction, doc, row, event, uid) {
  if (row.archivedByMerchant || row.paymentMethod !== 'offline' || !groupOrderItems(row.orderItemVOs)) {
    return invalid('只有使用新版库存流程的线下订单可执行此操作');
  }
  const status = Number(row.orderStatus);
  const now = Date.now();
  if (event.action === 'orders.prepare') {
    if (row.merchantPreparedAt) return success;
    if (status !== 10 || !row.merchantConfirmedAt) return invalid('请先确认接单');
    const patch = { merchantPreparedAt: now, orderStatusName: '已配货·待发货' };
    await doc.update({ ...patch, merchantPreparedBy: uid });
    return { code: 'OK', data: { order: { ...patch, orderNo: row.orderNo, orderStatus: row.orderStatus } } };
  } else if (event.action === 'orders.dispatch') {
    if (row.merchantDispatchedAt) return success;
    if (status !== 10 || !row.merchantPreparedAt) return invalid('请先完成配货');
    const { trackingNo, carrier } = event;
    if (typeof trackingNo !== 'string' || trackingNo.length > 100 ||
        typeof carrier !== 'string' || !carrier.trim() || carrier.length > 60) return invalid('物流信息无效');
    await doc.update({
      orderStatus: 40, orderStatusName: '待收货', merchantDispatchedAt: now, merchantDispatchedBy: uid,
      logisticsVO: db.command.set({ ...row.logisticsVO, logisticsNo: trackingNo.trim(), logisticsCompanyName: carrier.trim() }),
    });
  } else {
    const cancel = event.action === 'orders.cancel';
    if (cancel ? row.merchantCancelledAt : row.merchantDeliveredAt) return success;
    if (cancel && (status !== 10 || row.payStatus !== 0 || row.paidAmount !== 0)) {
      return invalid('只有未发货且未收款的订单可取消');
    }
    if (!cancel && (status !== 40 || !row.merchantDispatchedAt)) return invalid('请先发货');
    if (cancel && (typeof event.reason !== 'string' || !event.reason.trim() || event.reason.length > 200)) {
      return invalid('请输入 200 字以内的取消原因');
    }
    if (!(await releaseOrConsume(db, transaction, row.orderItemVOs, cancel))) {
      return invalid('库存锁定记录异常，请核对后再操作');
    }
    const zeroDue = row.paymentAmount === 0 && row.paidAmount === 0 && row.unpaidAmount === 0;
    const delivered = zeroDue
      ? { orderStatus: 50, orderStatusName: '交易完成', payStatus: 2, merchantCompletedAt: now }
      : { orderStatusName: '已交货·待结算' };
    await doc.update(cancel
      ? { orderStatus: 80, orderStatusName: '已取消', merchantCancelledAt: now, merchantCancelledBy: uid, merchantCancelReason: event.reason.trim() }
      : { ...delivered, merchantDeliveredAt: now, merchantDeliveredBy: uid });
  }
  return success;
}

module.exports = { fulfill };
