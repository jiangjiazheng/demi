const { createHash } = require('node:crypto');
const { first } = require('./catalog');
const { grantOrderPoints } = require('./points');

const methods = new Set(['cash', 'transfer', 'other']);
const invalid = message => ({ code: 'INVALID_REQUEST', message });

function offlineBalance(paymentAmount, paidAmount, refundedAmount) {
  const netPaidAmount = paidAmount - refundedAmount;
  const unpaidAmount = Math.max(0, paymentAmount - netPaidAmount);
  const refundDueAmount = Math.max(0, netPaidAmount - paymentAmount);
  const payStatus = refundedAmount > 0 ? (netPaidAmount === 0 ? 4 : 3)
    : (unpaidAmount === 0 ? (paidAmount > 0 ? 2 : 0) : paidAmount > 0 ? 1 : 0);
  return { unpaidAmount, refundDueAmount, payStatus };
}

async function refundOffline(db, order, row, event, uid) {
  const { requestId, amount, method, note = '' } = event;
  if (typeof requestId !== 'string' || !/^[\w-]{16,100}$/.test(requestId) ||
      !Number.isSafeInteger(amount) || amount <= 0 || !methods.has(method) ||
      typeof note !== 'string' || note.length > 200) return invalid('退款金额、方式或备注无效');

  const records = Array.isArray(row.refundRecords) ? row.refundRecords : [];
  const previous = records.find((record) => record.requestId === requestId);
  if (previous) {
    return previous.amount === amount && previous.method === method && previous.note === note.trim()
      ? { code: 'OK', data: null } : invalid('该退款编号已使用，请核对退款记录');
  }

  const { paymentAmount, paidAmount, refundDueAmount } = row;
  const refundedAmount = row.refundedAmount ?? 0;
  if (row.archivedByMerchant || row.paymentMethod !== 'offline' || ![40, 50, 90].includes(Number(row.orderStatus)) ||
      ![paymentAmount, paidAmount, refundedAmount, refundDueAmount].every(Number.isSafeInteger) ||
      paymentAmount < 0 || refundedAmount < 0 || refundDueAmount !== paidAmount - refundedAmount - paymentAmount ||
      amount > refundDueAmount) return invalid('退款不能超过当前待退款金额，请刷新订单后核对');

  const refunded = refundedAmount + amount;
  await order.update({
    ...offlineBalance(paymentAmount, paidAmount, refunded),
    refundedAmount: refunded,
    refundRecords: db.command.set([...records, {
      requestId, amount, method, note: note.trim(), operatorUid: uid, refundedAt: Date.now(),
    }]),
  });
  return { code: 'OK', data: null };
}

async function receiveOffline(transaction, order, row, event, uid) {
  const { orderNo, requestId, amount, method, note = '' } = event;
  if (process.env.WHOLESALE_OFFLINE_RECEIPTS !== 'true') return invalid('线下收款登记尚未启用');
  if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId) ||
      !Number.isSafeInteger(amount) || amount <= 0 || !methods.has(method) ||
      typeof note !== 'string' || note.length > 200) return invalid('收款金额、方式或备注无效');

  const id = createHash('sha256').update(JSON.stringify([String(row.orderNo), requestId])).digest('hex').slice(0, 24);
  const receipt = transaction.collection('wholesale_payment_records').doc(id);
  let previous;
  try {
    previous = first(await receipt.get());
  } catch (error) {
    if (error.code !== 'DOCUMENT_NOT_FOUND') throw error;
  }
  if (previous) {
    return previous.orderNo === String(row.orderNo) && previous.requestId === requestId &&
      previous.amount === amount && previous.method === method && previous.note === note.trim()
      ? { code: 'OK', data: { receiptId: id } }
      : invalid('该收款编号已被使用，请核对登记记录');
  }

  if (row.archivedByMerchant || row.paymentMethod !== 'offline' ||
      !row.merchantDeliveredAt || Number(row.orderStatus) !== 40) {
    return invalid('只有已确认交货的线下订单可登记收款');
  }
  if (row.returnRequest?.status === 'pending') return invalid('请先处理客户退货申请');
  const { paymentAmount, paidAmount, unpaidAmount, payStatus } = row;
  const refundedAmount = row.refundedAmount ?? 0;
  if (![paymentAmount, paidAmount, refundedAmount, unpaidAmount].every(Number.isSafeInteger) ||
      paidAmount < 0 || refundedAmount < 0 || refundedAmount > paidAmount || unpaidAmount <= 0 ||
      paymentAmount - (paidAmount - refundedAmount) !== unpaidAmount ||
      ![0, 1, 3].includes(Number(payStatus)) || amount > unpaidAmount || orderNo !== String(row.orderNo)) {
    return invalid('应收金额已变化，请刷新订单后核对');
  }

  const nextPaid = paidAmount + amount;
  const balance = offlineBalance(paymentAmount, nextPaid, refundedAmount);
  const remaining = balance.unpaidAmount;
  const now = Date.now();
  const pointsPatch = remaining === 0
    ? await grantOrderPoints(transaction, row, { operatorUid: uid, now })
    : {};
  await receipt.set({ orderNo, requestId, amount, method, note: note.trim(), operatorUid: uid, receivedAt: now });
  await order.update({
    paidAmount: nextPaid,
    ...balance,
    ...(remaining ? {} : { orderStatus: 50, orderStatusName: '订单完成', merchantCompletedAt: now, ...pointsPatch }),
  });
  return { code: 'OK', data: { receiptId: id } };
}

module.exports = { offlineBalance, receiveOffline, refundOffline };
