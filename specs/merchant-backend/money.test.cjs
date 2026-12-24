const test = require('node:test');
const assert = require('node:assert/strict');

test('yuan inputs preserve exact cents and reject malformed or unsafe amounts', async () => {
  const { centsToYuan, yuanToCents } = await import('../../backend/money.mjs');
  for (const [text, cents] of [['55', 5500], ['0.01', 1], [' 0.0 ', 0], ['90071992547409.91', Number.MAX_SAFE_INTEGER]]) {
    assert.equal(yuanToCents(text), cents);
    assert.equal(yuanToCents(centsToYuan(cents)), cents);
  }
  for (const text of ['', '1.005', '-1', '1e2', '90071992547409.92']) {
    assert.ok(Number.isNaN(yuanToCents(text)));
  }
});
