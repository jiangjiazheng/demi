const { createHash } = require('node:crypto');
const { first } = require('./catalog');
const { grantOrderPoints } = require('./points');

const methods = new Set(['cash', 'transfer', 'other']);
const invalid = message => ({ code: 'INVALID_REQUEST', message });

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
  const { paymentAmount, paidAmount, unpaidAmount, payStatus } = row;
  if (![paymentAmount, paidAmount, unpaidAmount].every(Number.isSafeInteger) ||
      paidAmount < 0 || unpaidAmount <= 0 || paymentAmount - paidAmount !== unpaidAmount ||
      ![0, 1].includes(payStatus) || amount > unpaidAmount || orderNo !== String(row.orderNo)) {
    return invalid('应收金额已变化，请刷新订单后核对');
  }

  const remaining = unpaidAmount - amount;
  const now = Date.now();
  const pointsPatch = remaining === 0
    ? await grantOrderPoints(transaction, row, { operatorUid: uid, now })
    : {};
  await receipt.set({ orderNo, requestId, amount, method, note: note.trim(), operatorUid: uid, receivedAt: now });
  await order.update({
    paidAmount: paidAmount + amount,
    unpaidAmount: remaining,
    payStatus: remaining ? 1 : 2,
    ...(remaining ? {} : { orderStatus: 50, orderStatusName: '交易完成', merchantCompletedAt: now, ...pointsPatch }),
  });
  return { code: 'OK', data: { receiptId: id } };
}

module.exports = { receiveOffline };
