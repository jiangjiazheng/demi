const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
function money(value) {
  return value != null && value !== '' && Number.isSafeInteger(Number(value))
    ? currency.format(Number(value) / 100) : '—';
}

test('buildOrderAmountFields renders accurate payable, paid, rounding hint, and net received rows', async () => {
  const { buildOrderAmountFields } = await import('../../backend/orderAmountFields.mjs');

  // Unpaid order
  assert.deepEqual(
    buildOrderAmountFields({
      paymentAmount: 10050,
      paidAmount: 0,
      unpaidAmount: 10050,
      payStatus: 0,
    }, money),
    [
      ['应付', '¥100.50'],
      ['实际已收', '¥0.00'],
      ['待付', '¥100.50'],
    ],
  );

  // Paid in full (no rounding hint)
  assert.deepEqual(
    buildOrderAmountFields({
      paymentAmount: 10050,
      paidAmount: 10050,
      unpaidAmount: 0,
      payStatus: 2,
    }, money),
    [
      ['应付', '¥100.50'],
      ['实际已收', '¥100.50'],
      ['待付', '¥0.00'],
    ],
  );

  // Paid with rounding down (抹零)
  assert.deepEqual(
    buildOrderAmountFields({
      paymentAmount: 10050,
      paidAmount: 10000,
      unpaidAmount: 0,
      payStatus: 2,
    }, money),
    [
      ['应付', '¥100.50'],
      ['实际已收', '¥100.00', '（已抹零 ¥0.50）'],
      ['待付', '¥0.00'],
    ],
  );

  // Partial payment must NOT show rounding hint
  assert.deepEqual(
    buildOrderAmountFields({
      paymentAmount: 10050,
      paidAmount: 4000,
      unpaidAmount: 6050,
      payStatus: 1,
    }, money),
    [
      ['应付', '¥100.50'],
      ['实际已收', '¥40.00'],
      ['待付', '¥60.50'],
    ],
  );

  // Post-return with partial offline refund
  assert.deepEqual(
    buildOrderAmountFields({
      originalPaymentAmount: 10000,
      paymentAmount: 7000,
      paidAmount: 10000,
      unpaidAmount: 0,
      refundDueAmount: 1000,
      refundedAmount: 2000,
      returnedAmount: 3000,
      payStatus: 3,
    }, money),
    [
      ['原应付', '¥100.00'],
      ['退货后应收', '¥70.00'],
      ['实际已收', '¥100.00'],
      ['待付', '¥0.00'],
      ['待退款', '¥10.00'],
      ['已退款', '¥20.00'],
      ['净实收', '¥80.00'],
      ['累计退货金额', '¥30.00'],
    ],
  );

  // Full offline refund
  assert.deepEqual(
    buildOrderAmountFields({
      originalPaymentAmount: 10000,
      paymentAmount: 0,
      paidAmount: 10000,
      unpaidAmount: 0,
      refundDueAmount: 0,
      refundedAmount: 10000,
      returnedAmount: 10000,
      payStatus: 4,
    }, money),
    [
      ['原应付', '¥100.00'],
      ['退货后应收', '¥0.00'],
      ['实际已收', '¥100.00'],
      ['待付', '¥0.00'],
      ['待退款', '¥0.00'],
      ['已退款', '¥100.00'],
      ['净实收', '¥0.00'],
      ['累计退货金额', '¥100.00'],
    ],
  );

  // Verify App.vue wires buildOrderAmountFields, renders hint, and removes misleading label.
  const appSource = readFileSync(resolve(__dirname, '../../backend/App.vue'), 'utf8');
  assert.match(appSource, /import \{ buildOrderAmountFields \} from '\.\/orderAmountFields\.mjs'/);
  assert.match(appSource, /\.\.\.buildOrderAmountFields\(order, money\)/);
  assert.match(appSource, /v-for="\[label, value, hint\] in detailFields"/);
  assert.match(appSource, /v-if="hint"/);
  assert.doesNotMatch(appSource, /订单实收款/);
});
