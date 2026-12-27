function toSafeInt(value) {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isSafeInteger(num) ? num : null;
}

export function buildOrderAmountFields(order, money) {
  const dueRaw = order.paymentAmount ?? order.totalAmount;
  const dueCents = toSafeInt(dueRaw);
  const paidCents = toSafeInt(order.paidAmount);
  const refundedCents = toSafeInt(order.refundedAmount) ?? 0;
  const hasAdjustedDue = order.originalPaymentAmount != null;
  const isRoundedDown = Number(order.payStatus) === 2
    && !hasAdjustedDue
    && Number(order.unpaidAmount ?? 0) === 0
    && paidCents !== null
    && dueCents !== null
    && paidCents < dueCents;

  return [
    ...(hasAdjustedDue ? [['原应付', money(order.originalPaymentAmount)]] : []),
    [hasAdjustedDue ? '退货后应收' : '应付', money(dueRaw)],
    isRoundedDown
      ? ['实际已收', money(order.paidAmount), `（已抹零 ${money(dueCents - paidCents)}）`]
      : ['实际已收', money(order.paidAmount)],
    ['待付', money(order.unpaidAmount)],
    ...(order.refundDueAmount != null ? [
      ['待退款', money(order.refundDueAmount)],
      ['已退款', money(order.refundedAmount ?? 0)],
    ] : []),
    ...(refundedCents > 0 && paidCents !== null ? [['净实收', money(paidCents - refundedCents)]] : []),
    ...(order.returnedAmount ? [['累计退货金额', money(order.returnedAmount)]] : []),
  ];
}
