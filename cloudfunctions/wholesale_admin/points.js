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

async function adjustCustomerPoints(db, { customerKey: targetKey, delta, note = '', requestId, operatorUid = '', now = Date.now() }) {
  if (typeof targetKey !== 'string' || !/^[a-f0-9]{64}$/.test(targetKey)) {
    return { code: 'INVALID_REQUEST', message: '客户标识无效' };
  }
  if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 1000000) {
    return { code: 'INVALID_REQUEST', message: '调整积分须为非零整数（绝对值不超过 1000000）' };
  }
  if (typeof note !== 'string' || !note.trim() || note.trim().length > 200) {
    return { code: 'INVALID_REQUEST', message: '请填写 1 至 200 字的调整说明' };
  }
  if (typeof requestId !== 'string' || !/^[\w-]{16,100}$/.test(requestId)) {
    return { code: 'INVALID_REQUEST', message: '缺少有效操作编号' };
  }
  return db.runTransaction(async (transaction) => {
    const ledgerRef = transaction.collection(ledgerCollection).doc(ledgerDocId(`${targetKey}:${requestId}`, 'admin_adjust'));
    const existing = await readOptionalDocument(ledgerRef);
    if (existing) {
      if (existing.delta !== delta || existing.note !== note.trim()) {
        return { code: 'INVALID_REQUEST', message: '操作编号已用于其他积分调整，请勿重复使用' };
      }
      return { code: 'OK', data: { balance: existing.balanceAfter, delta: existing.delta } };
    }
    const accountRef = transaction.collection(pointsCollection).doc(targetKey);
    const prev = await readOptionalDocument(accountRef);
    const prevBalance = Number(prev?.balance) || 0;
    const nextBalance = prevBalance + delta;
    const totalEarned = (Number(prev?.totalEarned) || 0) + (delta > 0 ? delta : 0);
    const totalDeducted = (Number(prev?.totalDeducted) || 0) + (delta < 0 ? -delta : 0);
    await accountRef.set({
      ...(prev?._openid ? { _openid: prev._openid } : {}),
      customerKey: targetKey,
      balance: nextBalance,
      totalEarned,
      totalDeducted,
      updatedAt: now,
    });
    await ledgerRef.set({
      ...(prev?._openid ? { _openid: prev._openid } : {}),
      customerKey: targetKey,
      orderNo: '',
      type: 'admin_adjust',
      delta,
      balanceAfter: nextBalance,
      note: note.trim(),
      operatorUid: String(operatorUid || ''),
      createdAt: now,
    });
    return { code: 'OK', data: { balance: nextBalance, delta } };
  });
}

module.exports = {
  pointsCollection,
  ledgerCollection,
  normalizePoints,
  plannedOrderPoints,
  grantOrderPoints,
  clawbackReturnPoints,
  adjustCustomerPoints,
};
