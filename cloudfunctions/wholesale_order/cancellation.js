const { orderNumberValues } = require('./order-number');
const { CheckoutError } = require('./checkout');
const { remainingLockedItems, releaseOrConsume } = require('./order-stock');

async function cancelOrder(db, openid, { orderNo, reason = '' } = {}, apply) {
  if (typeof orderNo !== 'string' || !orderNo.trim() || orderNo.length > 128 ||
      typeof reason !== 'string' || reason.length > 200 || (apply && !reason.trim())) {
    throw new CheckoutError('请填写有效订单号及取消原因');
  }
  const orders = db.collection('wholesale_orders');
  const { data } = await orders.where({ _openid: openid, orderNo: db.command.in(orderNumberValues(orderNo)) }).field({ _id: true }).limit(2).get();
  if (data.length !== 1) throw new CheckoutError('订单不存在或订单号异常');

  return db.runTransaction(async transaction => {
    const doc = transaction.collection('wholesale_orders').doc(data[0]._id);
    const result = await doc.get();
    const row = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!row || row._openid !== openid) throw new CheckoutError('订单不存在');
    if (apply && row.cancelRequest?.status === 'pending') return { pending: true };
    if (!apply && Number(row.orderStatus) === 80 && row.customerCancelledAt) return { cancelled: true };
    if (Number(row.orderStatus) !== 10 || row.archivedByMerchant || row.merchantDispatchedAt ||
        row.paymentMethod !== 'offline' || row.payStatus !== 0 || row.paidAmount !== 0 ||
        !remainingLockedItems(row.orderItemVOs)?.length) {
      throw new CheckoutError('该订单目前不能取消，请联系商家');
    }
    const confirmed = Boolean(row.merchantConfirmedAt);
    const isPendingConfirm = row.orderStatusName === '待确认' || row.orderStatusName === '待商家确认';
    if (confirmed !== apply || (!confirmed && !isPendingConfirm)) {
      throw new CheckoutError('订单状态已变更，请刷新后重试');
    }
    const now = Date.now();
    if (apply) {
      await doc.update({ cancelRequest: db.command.set({ status: 'pending', reason: reason.trim(), requestedAt: now }) });
      return { pending: true };
    }
    if (!(await releaseOrConsume(db, transaction, remainingLockedItems(row.orderItemVOs), true))) {
      throw new CheckoutError('库存记录异常，请联系商家处理');
    }
    await doc.update({ orderStatus: 80, orderStatusName: '已取消', customerCancelledAt: now });
    return { cancelled: true };
  });
}

module.exports = { cancelOrder };
