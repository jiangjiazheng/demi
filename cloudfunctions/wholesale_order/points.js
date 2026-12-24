// Shared implementation mirrored into both independently deployed functions.
const { createHash } = require('node:crypto');
const { customerKey, readOptionalDocument } = require('./pricing-rules');

const pointsCollection = 'wholesale_user_points';
const ledgerCollection = 'wholesale_points_ledger';

function ledgerDocId(key, type) {
  return createHash('sha256').update(JSON.stringify([String(key), type])).digest('hex').slice(0, 24);
}

function normalizePoints(value) {
  const num = Number(value);
  return Number.isSafeInteger(num) && num >= 0 && num <= 1000000 ? num : 0;
}

function plannedOrderPoints(orderRow) {
  const items = Array.isArray(orderRow?.orderItemVOs) ? orderRow.orderItemVOs : [];
  if (items.length) {
    const fromItems = items.reduce((sum, item) => {
      const unit = normalizePoints(item?.unitPoints);
      const bought = Math.max(0, Math.floor(Number(item?.buyQuantity) || 0));
      const returned = Math.max(0, Math.floor(Number(item?.returnedQuantity) || 0));
      const remaining = Math.max(0, bought - returned);
      if (unit > 0) return sum + unit * remaining;
      if (returned === 0 && Number.isSafeInteger(Number(item?.earnedPoints)) && Number(item.earnedPoints) > 0) {
        return sum + Number(item.earnedPoints);
      }
      return sum;
    }, 0);
    if (fromItems > 0 || items.some((item) => item?.unitPoints !== undefined || item?.returnedQuantity)) {
      return fromItems;
    }
  }
  const planned = Number(orderRow?.plannedPoints);
  return Number.isSafeInteger(planned) && planned >= 0 ? planned : 0;
}

async function grantOrderPoints(transaction, orderRow, { operatorUid = '', now = Date.now() } = {}) {
  if (!orderRow || orderRow.pointsGrantedAt) return {};
  const amount = plannedOrderPoints(orderRow);
  if (amount <= 0 || !orderRow._openid) {
    return { pointsGrantedAmount: 0, pointsGrantedAt: now };
  }
  const key = customerKey(orderRow._openid);
  const ledgerRef = transaction.collection(ledgerCollection).doc(ledgerDocId(orderRow.orderNo, 'order_earn'));
  const existingLedger = await readOptionalDocument(ledgerRef);
  if (existingLedger) {
    return { pointsGrantedAmount: amount, pointsGrantedAt: existingLedger.createdAt || now };
  }
  const accountRef = transaction.collection(pointsCollection).doc(key);
  const prev = await readOptionalDocument(accountRef);
  const prevBalance = Number(prev?.balance) || 0;
  const nextBalance = prevBalance + amount;
  const totalEarned = (Number(prev?.totalEarned) || 0) + amount;
  const totalDeducted = Number(prev?.totalDeducted) || 0;

  await accountRef.set({
    _openid: orderRow._openid,
    customerKey: key,
    balance: nextBalance,
    totalEarned,
    totalDeducted,
    updatedAt: now,
  });
  await ledgerRef.set({
    _openid: orderRow._openid,
    customerKey: key,
    orderNo: String(orderRow.orderNo),
    type: 'order_earn',
    delta: amount,
    balanceAfter: nextBalance,
    note: '订单完成赠送积分',
    operatorUid: String(operatorUid || ''),
    createdAt: now,
  });
  return { pointsGrantedAmount: amount, pointsGrantedAt: now };
}

async function clawbackReturnPoints(transaction, orderRow, { returnId, amount, operatorUid = '', now = Date.now(), reason = '' } = {}) {
  const deduct = Math.max(0, Math.floor(Number(amount) || 0));
  if (!orderRow || deduct <= 0 || !orderRow._openid) return { clawedBack: 0 };
  const key = customerKey(orderRow._openid);
  const ledgerRef = transaction.collection(ledgerCollection).doc(ledgerDocId(`${orderRow.orderNo}:${returnId}`, 'order_return_clawback'));
  const existingLedger = await readOptionalDocument(ledgerRef);
  if (existingLedger) {
    return { clawedBack: Math.abs(Number(existingLedger.delta) || 0) };
  }
  const accountRef = transaction.collection(pointsCollection).doc(key);
  const prev = await readOptionalDocument(accountRef);
  const prevBalance = Number(prev?.balance) || 0;
  // Allow negative balance when customer does not have enough points left.
  const nextBalance = prevBalance - deduct;
  const totalEarned = Number(prev?.totalEarned) || 0;
  const totalDeducted = (Number(prev?.totalDeducted) || 0) + deduct;

  await accountRef.set({
    _openid: orderRow._openid,
    customerKey: key,
    balance: nextBalance,
    totalEarned,
    totalDeducted,
    updatedAt: now,
  });
  const trimmedReason = typeof reason === 'string' ? reason.trim() : '';
  await ledgerRef.set({
    _openid: orderRow._openid,
    customerKey: key,
    orderNo: String(orderRow.orderNo),
    returnId: String(returnId || ''),
    type: 'order_return_clawback',
    delta: -deduct,
    balanceAfter: nextBalance,
    note: trimmedReason ? `退货扣回原赠积分：${trimmedReason}` : '订单退货扣回原赠积分',
    operatorUid: String(operatorUid || ''),
    createdAt: now,
  });
  return { clawedBack: deduct, balanceAfter: nextBalance };
}

module.exports = {
  pointsCollection,
  ledgerCollection,
  normalizePoints,
  plannedOrderPoints,
  grantOrderPoints,
  clawbackReturnPoints,
};
