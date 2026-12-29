const { groupOrderItems, remainingLockedItems, releaseOrConsume, restockOrderItems } = require('./order-stock');
const { grantOrderPoints, clawbackReturnPoints, plannedOrderPoints, normalizePoints } = require('./points');
const { offlineBalance } = require('./payments');
const { normalizeEtaInput } = require('./eta');

const invalid = message => ({ code: 'INVALID_REQUEST', message });
const success = { code: 'OK', data: null };

function matchesReturnLine(requested, item) {
  if (requested?.itemId != null) return String(requested.itemId) === String(item.id ?? item.itemId ?? item.skuId);
  return requested?.skuId != null && String(item.skuId) === String(requested.skuId) &&
    (requested.spuId == null || String(item.spuId) === String(requested.spuId));
}

async function processPartialReturn(db, transaction, doc, row, event, uid, now) {
  const status = Number(row.orderStatus);
  const requestId = typeof event.requestId === 'string' && /^[\w-]{16,100}$/.test(event.requestId)
    ? event.requestId : '';
  if (!requestId) return invalid('退货请求编号无效');
  const reason = typeof event.reason === 'string' ? event.reason.trim() : '';
  const requestedItems = Array.isArray(event.items) ? event.items : [];
  const existingRecords = Array.isArray(row.returnRecords) ? row.returnRecords : [];
  const existing = existingRecords.find((record) => record.requestId === requestId);
  if (existing) {
    const lines = existing.items || [];
    const sameItems = requestedItems.length === lines.length && lines.every((line) =>
      requestedItems.some((req) => matchesReturnLine(req, line) && Number(req.quantity) === line.quantity));
    if (!sameItems || reason !== existing.reason || (existing.beforeDelivery || event.restock === true) !== existing.restock ||
        (event.refundFreight === true) !== Boolean(existing.refundFreight) ||
        (existing.applicationRequestedAt !== undefined && event.requestedAt !== existing.applicationRequestedAt)) {
      return invalid('该退货编号已使用，请重新打开订单核对退货记录');
    }
    return { code: 'OK', data: { allReturned: status === 90, refundDueAmount: row.refundDueAmount ?? 0 } };
  }
  const pendingRequest = row.returnRequest?.status === 'pending' ? row.returnRequest : null;
  if (pendingRequest ? event.requestedAt !== pendingRequest.requestedAt : event.requestedAt !== undefined) {
    return invalid('退货申请已变更，请重新打开订单');
  }
  const beforeDelivery = [10, 40].includes(status) && !row.merchantDeliveredAt;
  if (!beforeDelivery && status !== 50 && !(status === 40 && row.merchantDeliveredAt)) {
    return invalid('当前订单状态不能退货');
  }
  if (beforeDelivery && (row.payStatus !== 0 || row.paidAmount !== 0 || row.cancelRequest?.status === 'pending')) {
    return invalid('已收款或有待处理取消申请的订单不能在交货前退货');
  }
  if (reason.length > 200) return invalid('退货原因最多 200 字');
  const restock = beforeDelivery || event.restock === true;

  if (!requestedItems.length) return invalid('请选择需要退货的商品及数量');

  const items = structuredClone(Array.isArray(row.orderItemVOs) ? row.orderItemVOs : []);
  const returnLines = [];
  const restockLines = [];
  let returnAmount = 0;
  let clawbackPoints = 0;
  const seenKeys = new Set();

  for (const req of requestedItems) {
    const qty = Number(req?.quantity);
    if (!Number.isSafeInteger(qty) || qty <= 0) return invalid('退货数量须为正整数');
    const targetIndex = items.findIndex((item) => matchesReturnLine(req, item));
    if (targetIndex < 0) return invalid('退货商品不在该订单中');
    if (seenKeys.has(targetIndex)) return invalid('退货商品存在重复行');
    seenKeys.add(targetIndex);

    const item = items[targetIndex];
    if (pendingRequest) {
      const applied = (pendingRequest.items || []).find((line) =>
        line.itemId != null
          ? String(line.itemId) === String(item.id ?? item.skuId)
          : String(line.skuId) === String(item.skuId) && String(line.spuId ?? '') === String(item.spuId ?? ''));
      if (!Number.isSafeInteger(applied?.quantity) || qty > applied.quantity) {
        return invalid('办理数量不能超过客户申请，仅可办理本次申请的商品');
      }
    }
    const bought = Math.max(0, Math.floor(Number(item.buyQuantity) || 0));
    const prevReturned = Math.max(0, Math.floor(Number(item.returnedQuantity) || 0));
    const remaining = bought - prevReturned;
    if (qty > remaining) return invalid(`商品「${item.goodsName || item.skuId}」可退数量不足（剩余 ${remaining}）`);

    item.returnedQuantity = prevReturned + qty;
    const unitPrice = Number(item.actualPrice);
    if (!Number.isSafeInteger(unitPrice) || unitPrice < 0) return invalid('订单商品单价异常');
    const earnedPts = Number(item.earnedPoints);
    const hasLegacyEarned = item.unitPoints == null && Number.isSafeInteger(earnedPts) && earnedPts > 0 && bought > 0;
    const unitPoints = hasLegacyEarned ? Math.floor(earnedPts / bought) : normalizePoints(item.unitPoints);
    const lineAmount = unitPrice * qty;
    const linePoints = hasLegacyEarned
      ? (prevReturned + qty >= bought
        ? Math.max(0, earnedPts - unitPoints * prevReturned)
        : unitPoints * qty)
      : unitPoints * qty;
    returnAmount += lineAmount;
    if (!Number.isSafeInteger(returnAmount)) return invalid('退货金额异常');
    clawbackPoints += linePoints;
    returnLines.push({
      itemId: String(item.id ?? item.skuId),
      spuId: String(item.spuId ?? ''),
      skuId: String(item.skuId ?? ''),
      goodsName: item.goodsName || '',
      quantity: qty,
      actualPrice: unitPrice,
      unitPoints,
      returnAmount: lineAmount,
      clawbackPoints: linePoints,
    });
    if (restock && item.goodsDocumentId) {
      restockLines.push({
        goodsDocumentId: item.goodsDocumentId,
        skuId: String(item.skuId),
        buyQuantity: qty,
      });
    }
    if (beforeDelivery) item.preDeliveryReturnedQuantity = (item.preDeliveryReturnedQuantity ?? 0) + qty;
  }

  const allReturned = items.every((item) => item.returnedQuantity >= item.buyQuantity);
  let amountPatch = {};
  let refundFreight = false;
  let freightRefund = 0;
  if (beforeDelivery) {
    const { paymentAmount, unpaidAmount } = row;
    const goodsAmount = row.goodsAmountApp ?? row.totalAmount;
    if (![paymentAmount, unpaidAmount, goodsAmount].every(Number.isSafeInteger) ||
        unpaidAmount !== paymentAmount || returnAmount > goodsAmount || returnAmount > paymentAmount ||
        !remainingLockedItems(items)) return invalid('订单金额或锁库存记录异常');
    const remainingDue = allReturned ? 0 : paymentAmount - returnAmount;
    amountPatch = {
      originalPaymentAmount: row.originalPaymentAmount ?? paymentAmount,
      paymentAmount: remainingDue,
      unpaidAmount: remainingDue,
      goodsAmountApp: goodsAmount - returnAmount,
      ...(allReturned ? { freightFee: 0, freightLabel: '' } : {}),
    };
    if (!(await releaseOrConsume(db, transaction, restockLines, true))) {
      return invalid('库存锁定记录异常，请核对后再操作');
    }
  } else {
    const { paymentAmount, paidAmount } = row;
    const refundedAmount = row.refundedAmount ?? 0;
    const goodsAmount = row.goodsAmountApp ?? row.totalAmount ?? paymentAmount;
    const legacyReturned = row.originalPaymentAmount == null && row.refundDueAmount == null &&
      Number.isSafeInteger(Number(row.returnedAmount)) && Number(row.returnedAmount) > 0
      ? Number(row.returnedAmount) : 0;
    if (![paymentAmount, paidAmount, refundedAmount, goodsAmount].every(Number.isSafeInteger) ||
        paymentAmount < 0 || refundedAmount < 0 || refundedAmount > paidAmount ||
        returnAmount > Math.max(0, goodsAmount - legacyReturned) ||
        ([3, 4].includes(Number(row.payStatus)) && row.refundedAmount == null)) {
      return invalid('订单金额或历史退款记录异常，请先核对');
    }
    const rawFreightFee = Number(row.freightFee);
    const orderFreightFee = Number.isSafeInteger(rawFreightFee) && rawFreightFee > 0 ? rawFreightFee : 0;
    if (event.refundFreight === true && (!allReturned || orderFreightFee <= 0)) {
      return invalid('仅全部退货且订单含运费时可退还运费');
    }
    refundFreight = allReturned && event.refundFreight === true && orderFreightFee > 0;
    freightRefund = refundFreight ? orderFreightFee : 0;
    // Older completed orders allowed a manually negotiated final receipt below the listed amount,
    // and pre-ledger partial returns did not deduct returnedAmount from paymentAmount/goodsAmountApp.
    const settlement = status === 50 && row.refundDueAmount == null
      ? Math.max(0, Math.min(paymentAmount, paidAmount) - legacyReturned) : paymentAmount;
    const remainingDue = Math.max(0, settlement - returnAmount - freightRefund);
    amountPatch = {
      originalPaymentAmount: row.originalPaymentAmount ?? paymentAmount,
      paymentAmount: remainingDue,
      goodsAmountApp: Math.max(0, goodsAmount - legacyReturned - returnAmount),
      ...(refundFreight ? { freightFee: 0, freightLabel: '' } : {}),
      ...offlineBalance(remainingDue, paidAmount, refundedAmount),
    };
    if (restock && restockLines.length && !(await restockOrderItems(db, transaction, restockLines))) {
      return invalid('商品库存回补失败，请核对商品规格后重试');
    }
  }

  let actualClawback = 0;
  if (row.pointsGrantedAt) {
    const prevGranted = Math.max(0, Math.floor(Number(row.pointsGrantedAmount) || 0));
    const prevClawed = Math.max(0, Math.floor(Number(row.pointsClawedBackAmount) || 0));
    const maxClawback = Math.max(0, prevGranted - prevClawed);
    const toDeduct = Math.min(clawbackPoints, maxClawback);
    if (toDeduct > 0) {
      const res = await clawbackReturnPoints(transaction, row, {
        returnId: requestId,
        amount: toDeduct,
        operatorUid: uid,
        now,
        reason,
      });
      actualClawback = res.clawedBack || 0;
    }
  }

  const nextReturnedAmount = (Number(row.returnedAmount) || 0) + returnAmount;
  const nextClawedBackAmount = (Number(row.pointsClawedBackAmount) || 0) + actualClawback;
  const nextPlannedPoints = plannedOrderPoints({ ...row, orderItemVOs: items });
  const record = {
    requestId,
    returnedAt: now,
    operatorUid: String(uid || ''),
    reason,
    restock,
    ...(pendingRequest ? { applicationRequestedAt: pendingRequest.requestedAt } : {}),
    ...(beforeDelivery ? { beforeDelivery: true } : {}),
    ...(refundFreight ? { refundFreight: true, refundedFreightFee: freightRefund } : {}),
    returnAmount,
    clawbackPoints: actualClawback,
    items: returnLines,
  };

  await doc.update({
    ...amountPatch,
    orderItemVOs: db.command.set(items),
    returnedAmount: nextReturnedAmount,
    plannedPoints: nextPlannedPoints,
    pointsClawedBackAmount: nextClawedBackAmount,
    ...(actualClawback > 0 ? { pointsClawedBackAt: now } : {}),
    returnRecords: db.command.set([...existingRecords, record]),
    ...(pendingRequest
      ? { returnRequest: db.command.set({
        ...pendingRequest,
        status: 'approved',
        reviewedAt: now,
        reviewedBy: String(uid || ''),
        approvedQuantity: returnLines.reduce((sum, line) => sum + line.quantity, 0),
        approvedAmount: returnAmount,
      }) }
      : {}),
    ...(allReturned
      ? { orderStatus: 90, orderStatusName: '已退货', merchantReturnedAt: now, merchantReturnedBy: uid }
      : { merchantPartialReturnedAt: now }),
  });

  return {
    code: 'OK',
    data: {
      returnedAmount: nextReturnedAmount,
      clawbackPoints: actualClawback,
      allReturned,
      refundDueAmount: amountPatch.refundDueAmount ?? 0,
    },
  };
}

async function fulfill(db, transaction, doc, row, event, uid) {
  if (row.archivedByMerchant || row.paymentMethod !== 'offline' || !groupOrderItems(row.orderItemVOs)) {
    return invalid('只有使用新版库存流程的线下订单可执行此操作');
  }
  const status = Number(row.orderStatus);
  const now = Date.now();
  if (event.action === 'orders.return') {
    return processPartialReturn(db, transaction, doc, row, event, uid, now);
  }
  if (event.action === 'orders.rejectReturn') {
    const pendingReturn = row.returnRequest?.status === 'pending';
    if (!pendingReturn) return invalid('没有待处理的退货申请');
    if (event.requestedAt !== row.returnRequest.requestedAt) {
      return invalid('退货申请已更新，请重新打开订单');
    }
    if (typeof event.reason !== 'string' || !event.reason.trim() || event.reason.length > 200) {
      return invalid('请输入 200 字以内的驳回原因');
    }
    await doc.update({
      returnRequest: db.command.set({
        ...row.returnRequest,
        status: 'rejected',
        reviewReason: event.reason.trim(),
        reviewedAt: now,
        reviewedBy: String(uid || ''),
      }),
    });
    return success;
  }
  if (event.action === 'orders.updateEta') {
    if (![10, 40].includes(status)) return invalid('当前订单状态不能修改预计送达时间');
    if (event.estimatedDeliveryTime !== undefined && typeof event.estimatedDeliveryTime !== 'string') {
      return invalid('预计送达时间格式无效');
    }
    const eta = typeof event.estimatedDeliveryTime === 'string' ? normalizeEtaInput(event.estimatedDeliveryTime) : '';
    if (eta.length > 60) return invalid('预计送达时间最多 60 字');
    await doc.update({ estimatedDeliveryTime: eta });
    return { code: 'OK', data: { order: { orderNo: row.orderNo, orderStatus: row.orderStatus, estimatedDeliveryTime: eta } } };
  }
  const pending = row.cancelRequest?.status === 'pending';
  if (row.returnRequest?.status === 'pending' && event.action === 'orders.deliver' && !row.merchantDeliveredAt) {
    return invalid('请先处理客户退货申请');
  }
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
  } else if (event.action === 'orders.complete') {
    if (status === 50 && row.merchantCompletedAt) return success;
    const returnedWithBalance = status === 90 && row.merchantDeliveredAt && row.unpaidAmount > 0;
    const canComplete = status === 40 || (status === 10 && Boolean(row.merchantConfirmedAt)) || returnedWithBalance;
    if (!canComplete) return invalid('请先确认接单后再确认收款交货');
    if (row.refundDueAmount > 0) return invalid('请先处理待退款金额');
    if (pending) return invalid('请先处理客户的取消申请');
    if (row.returnRequest?.status === 'pending') return invalid('请先处理客户退货申请');
    const dueAmount = Number(row.paymentAmount ?? row.totalAmount ?? 0);
    if (!Number.isSafeInteger(dueAmount) || dueAmount < 0) return invalid('订单金额异常，无法完成');
    if (event.expectedPaymentAmount !== undefined && event.expectedPaymentAmount !== dueAmount) {
      return invalid('订单应收金额已变更，请重新打开订单后确认');
    }
    const finalPaid = event.paidAmount !== undefined ? Number(event.paidAmount) : dueAmount;
    if (!Number.isSafeInteger(finalPaid) || finalPaid < 0) return invalid('实收金额须为非负整数分');
    if (finalPaid > dueAmount) return invalid('实收金额不能大于当前应收金额');
    const accounted = row.refundDueAmount != null;
    const prevPaid = Number(row.paidAmount) || 0;
    const refunded = row.refundedAmount ?? 0;
    const prevNetPaid = Math.max(0, prevPaid - refunded);
    if (accounted && (finalPaid + refunded < prevPaid || finalPaid !== dueAmount)) {
      return invalid('请按退货后应收金额结清订单');
    }
    if (!accounted && prevNetPaid > 0 && finalPaid < prevNetPaid) {
      return invalid('实收金额不能小于已收金额，请刷新订单后核对');
    }
    const deliveredPatch = {};
    if (!row.merchantDeliveredAt) {
      if (!(await releaseOrConsume(db, transaction, remainingLockedItems(row.orderItemVOs), false))) {
        return invalid('库存锁定记录异常，请核对后再操作');
      }
      deliveredPatch.merchantDeliveredAt = now;
      deliveredPatch.merchantDeliveredBy = uid;
    }
    const pointsPatch = returnedWithBalance ? {} : await grantOrderPoints(transaction, row, { operatorUid: uid, now });
    await doc.update({
      ...(returnedWithBalance ? {} : { orderStatus: 50, orderStatusName: '订单完成' }),
      ...(accounted ? offlineBalance(dueAmount, finalPaid + refunded, refunded) : { payStatus: 2, unpaidAmount: 0 }),
      paidAmount: accounted ? finalPaid + refunded : finalPaid,
      merchantCompletedAt: now,
      merchantCompletedBy: uid,
      ...deliveredPatch,
      ...pointsPatch,
    });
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
    if (!(await releaseOrConsume(db, transaction, remainingLockedItems(row.orderItemVOs), cancel))) {
      return invalid('库存锁定记录异常，请核对后再操作');
    }
    const zeroDue = row.paymentAmount === 0 && row.paidAmount === 0 && row.unpaidAmount === 0;
    const pointsPatch = !cancel && zeroDue
      ? await grantOrderPoints(transaction, row, { operatorUid: uid, now })
      : {};
    const delivered = zeroDue
      ? { orderStatus: 50, orderStatusName: '订单完成', payStatus: 2, merchantCompletedAt: now, ...pointsPatch }
      : { orderStatusName: '已交货·待结算' };
    await doc.update(cancel
      ? { orderStatus: 80, orderStatusName: '已取消', merchantCancelledAt: now, merchantCancelledBy: uid, merchantCancelReason: pending ? row.cancelRequest.reason : event.reason.trim(),
        ...(pending ? { cancelRequest: db.command.set({ ...row.cancelRequest, status: 'approved', reviewedAt: now }) } : {}) }
      : { ...delivered, merchantDeliveredAt: now, merchantDeliveredBy: uid });
  }
  return success;
}

module.exports = { fulfill };
