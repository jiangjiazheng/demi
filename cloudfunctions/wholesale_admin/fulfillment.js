const { groupOrderItems, releaseOrConsume } = require('./order-stock');

const invalid = message => ({ code: 'INVALID_REQUEST', message });
const success = { code: 'OK', data: null };

async function fulfill(db, transaction, doc, row, event, uid) {
  if (row.archivedByMerchant || row.paymentMethod !== 'offline' || !groupOrderItems(row.orderItemVOs)) {
    return invalid('只有使用新版库存流程的线下订单可执行此操作');
  }
  const status = Number(row.orderStatus);
  const now = Date.now();
  const pending = row.cancelRequest?.status === 'pending';
  if (pending && ['orders.prepare', 'orders.dispatch'].includes(event.action)) {
    return invalid('请先处理客户的取消申请');
  }
  if (pending && ['orders.approveCancel', 'orders.rejectCancel'].includes(event.action) &&
      event.requestedAt !== row.cancelRequest.requestedAt) return invalid('取消申请已更新，请重新打开订单');
  if (event.action === 'orders.rejectCancel') {
    if (!pending) return invalid('没有待审核的取消申请');
    if (typeof event.reason !== 'string' || !event.reason.trim() || event.reason.length > 200) {
      return invalid('请输入 200 字以内的拒绝原因');
    }
    await doc.update({ cancelRequest: db.command.set({
      ...row.cancelRequest, status: 'rejected', reviewReason: event.reason.trim(), reviewedAt: now,
    }) });
    return success;
  }
  if (event.action === 'orders.approveCancel' && !pending) {
    return row.cancelRequest?.status === 'approved' ? success : invalid('没有待审核的取消申请');
  }
  if (event.action === 'orders.prepare') {
    if (row.merchantPreparedAt) return success;
    if (status !== 10 || !row.merchantConfirmedAt) return invalid('请先确认接单');
    const patch = { merchantPreparedAt: now, orderStatusName: '已配货·待发货' };
    await doc.update({ ...patch, merchantPreparedBy: uid });
    return { code: 'OK', data: { order: { ...patch, orderNo: row.orderNo, orderStatus: row.orderStatus } } };
  } else if (event.action === 'orders.dispatch') {
    if (row.merchantDispatchedAt) return success;
    if (status !== 10 || !row.merchantPreparedAt) return invalid('请先完成配货');
    await doc.update({
      orderStatus: 40, orderStatusName: '送货中', merchantDispatchedAt: now, merchantDispatchedBy: uid,
    });
  } else {
    const cancel = ['orders.cancel', 'orders.approveCancel'].includes(event.action);
    if (cancel ? row.merchantCancelledAt : row.merchantDeliveredAt) return success;
    if (cancel && (status !== 10 || row.payStatus !== 0 || row.paidAmount !== 0)) {
      return invalid('只有未发货且未收款的订单可取消');
    }
    if (!cancel && (status !== 40 || !row.merchantDispatchedAt)) return invalid('请先发货');
    if (event.action === 'orders.cancel' && (typeof event.reason !== 'string' || !event.reason.trim() || event.reason.length > 200)) {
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
      ? { orderStatus: 80, orderStatusName: '已取消', merchantCancelledAt: now, merchantCancelledBy: uid, merchantCancelReason: pending ? row.cancelRequest.reason : event.reason.trim(),
        ...(pending ? { cancelRequest: db.command.set({ ...row.cancelRequest, status: 'approved', reviewedAt: now }) } : {}) }
      : { ...delivered, merchantDeliveredAt: now, merchantDeliveredBy: uid });
  }
  return success;
}

module.exports = { fulfill };
