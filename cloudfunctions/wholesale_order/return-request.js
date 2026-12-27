const { CheckoutError } = require('./checkout');
const { orderNumberValues } = require('./order-number');
const { groupOrderItems } = require('./order-stock');
const { dispatchMail } = require('./mail-dispatch');
const { queueMail } = require('./mail-outbox');

function validateOrderNo(orderNo) {
  if (!(typeof orderNo === 'string' || Number.isSafeInteger(orderNo)) ||
      !String(orderNo).trim() || String(orderNo).length > 128) {
    throw new CheckoutError('缺少有效订单号');
  }
  return orderNo;
}

function formatSpecs(specifications) {
  if (!Array.isArray(specifications)) return '';
  return specifications
    .map((spec) => (typeof spec === 'string' ? spec : spec?.specValue))
    .filter(Boolean)
    .join(' / ');
}

function findOrderItemIndex(orderItems, reqItem) {
  const itemId = reqItem?.itemId != null ? String(reqItem.itemId).trim() : '';
  const skuId = reqItem?.skuId != null ? String(reqItem.skuId).trim() : '';
  if (itemId) {
    return orderItems.findIndex((item) => String(item.id ?? item.skuId) === itemId &&
      (!skuId || String(item.skuId) === skuId));
  }
  if (skuId) {
    const matches = orderItems.map((item, index) => ({ item, index })).filter(({ item }) =>
      String(item.skuId) === skuId &&
      (reqItem.spuId == null || String(item.spuId) === String(reqItem.spuId)));
    if (matches.length === 1) return matches[0].index;
  }
  return -1;
}

async function applyReturnRequest(db, openid, payload = {}) {
  const orderNo = validateOrderNo(payload?.orderNo);
  const reason = typeof payload?.reason === 'string' ? payload.reason.trim() : '';
  if (!reason || reason.length > 200) {
    throw new CheckoutError('请填写 1 至 200 字的退货原因');
  }
  const requestedItems = Array.isArray(payload?.items) ? payload.items : [];
  if (!requestedItems.length || requestedItems.length > 50) {
    throw new CheckoutError('请选择需要退货的商品及数量');
  }

  const orders = db.collection('wholesale_orders');
  const { data } = await orders.where({
    _openid: openid,
    orderNo: db.command.in(orderNumberValues(orderNo)),
  }).field({ _id: true }).limit(2).get();
  if (data.length !== 1) throw new CheckoutError('订单不存在或订单号异常');

  const application = await db.runTransaction(async (transaction) => {
    const doc = transaction.collection('wholesale_orders').doc(data[0]._id);
    const result = await doc.get();
    const row = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!row || row._openid !== openid) throw new CheckoutError('订单不存在');
    const status = Number(row.orderStatus);
    if (![40, 50].includes(status) || row.paymentMethod !== 'offline' ||
        row.hiddenByUser || (row.archivedByMerchant && status !== 50) ||
        row.cancelRequest?.status === 'pending' ||
        (status === 40 && !row.merchantDeliveredAt && (Number(row.payStatus) !== 0 || Number(row.paidAmount) !== 0))) {
      throw new CheckoutError('当前订单状态不支持申请退货');
    }
    if (row.returnRequest?.status === 'pending') {
      throw new CheckoutError('已有待处理的退货申请，请等待商家处理或先撤销');
    }
    const orderItems = row.orderItemVOs;
    if (!groupOrderItems(orderItems)) throw new CheckoutError('该订单不支持自助退货，请联系商家');

    const seen = new Set();
    const normalizedItems = [];
    for (const reqItem of requestedItems) {
      const qty = Number(reqItem?.quantity);
      if (!Number.isSafeInteger(qty) || qty <= 0) {
        throw new CheckoutError('退货数量须为正整数');
      }
      const idx = findOrderItemIndex(orderItems, reqItem);
      if (idx < 0) throw new CheckoutError('申请退货的商品不在该订单中');
      if (seen.has(idx)) throw new CheckoutError('退货商品存在重复项');
      seen.add(idx);
      const item = orderItems[idx];
      const bought = Number(item.buyQuantity) || 0;
      const returned = Number(item.returnedQuantity) || 0;
      const maxQty = Math.max(0, bought - returned);
      if (qty > maxQty) {
        throw new CheckoutError(`「${item.goodsName || item.skuId || '商品'}」最多可退 ${maxQty} 件`);
      }
      normalizedItems.push({
        itemId: String(item.id ?? item.skuId),
        spuId: String(item.spuId ?? ''),
        skuId: String(item.skuId ?? ''),
        goodsName: String(item.goodsName || item.skuId || ''),
        specs: formatSpecs(item.specifications),
        quantity: qty,
      });
    }

    const previous = row.returnRequest?.requestedAt;
    const now = Math.max(Date.now(), Number.isSafeInteger(previous) ? previous + 1 : 0);
    const returnRequest = {
      status: 'pending',
      requestedAt: now,
      reason,
      items: normalizedItems,
    };
    await doc.update({
      returnRequest: db.command.set(returnRequest),
      ...(row.archivedByMerchant ? { archivedByMerchant: false } : {}),
    });
    await queueMail(transaction, 'return', row, returnRequest);
    return { pending: true, returnRequest };
  });
  await dispatchMail();
  return application;
}

async function cancelReturnRequest(db, openid, payload = {}) {
  const orderNo = validateOrderNo(payload?.orderNo);
  const orders = db.collection('wholesale_orders');
  const { data } = await orders.where({
    _openid: openid,
    orderNo: db.command.in(orderNumberValues(orderNo)),
  }).field({ _id: true }).limit(2).get();
  if (data.length !== 1) throw new CheckoutError('订单不存在或订单号异常');

  return db.runTransaction(async (transaction) => {
    const doc = transaction.collection('wholesale_orders').doc(data[0]._id);
    const result = await doc.get();
    const row = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!row || row._openid !== openid) throw new CheckoutError('订单不存在');
    if (row.returnRequest?.status !== 'pending') {
      throw new CheckoutError('当前没有可撤销的退货申请');
    }
    if (payload.requestedAt !== undefined && payload.requestedAt !== row.returnRequest.requestedAt) {
      throw new CheckoutError('退货申请已更新，请刷新订单后再撤销');
    }
    const now = Date.now();
    await doc.update({
      returnRequest: db.command.set({
        ...row.returnRequest,
        status: 'cancelled',
        cancelledAt: now,
      }),
    });
    return { cancelled: true };
  });
}

module.exports = { applyReturnRequest, cancelReturnRequest };
