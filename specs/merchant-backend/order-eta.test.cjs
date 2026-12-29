const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeEtaInput } = require('../../cloudfunctions/wholesale_admin/eta');

async function loadEtaModules() {
  const mini = await import('../../pages/order/eta.js');
  const backend = await import('../../backend/orderEta.mjs');
  return [mini, backend];
}

test('ETA normalization converts 今天/明天/后天 using Beijing time', async () => {
  const modules = await loadEtaModules();
  // 2026-12-29T23:30:00+08:00 (UTC is still 15:30, Beijing is 23:30)
  const now = new Date('2026-12-29T15:30:00.000Z');
  assert.equal(normalizeEtaInput('今天下午', now), '2026年12月29日 下午');
  assert.equal(normalizeEtaInput('明天上午 10:00', now), '2026年12月30日 上午 10:00');
  assert.equal(normalizeEtaInput('后天下午', now), '2026年12月31日 下午');
  assert.equal(normalizeEtaInput('2027-01-02 上午', now), '2027年1月2日 上午');
  assert.equal(normalizeEtaInput('尽快送达', now), '尽快送达');
  for (const mod of modules) {
    assert.equal(mod.normalizeEtaInput('今天下午', now), '2026年12月29日 下午');
    assert.equal(mod.normalizeEtaInput('明天上午', now), '2026年12月30日 上午');
    assert.equal(mod.normalizeEtaInput('后天晚上', now), '2026年12月31日 晚上');
    assert.equal(mod.normalizeEtaInput('尽快送达', now), '尽快送达');
  }
});

test('ETA display transitions 后天 → 明天 → 今天 → concrete date', async () => {
  const modules = await loadEtaModules();
  const saved = '2026年12月31日 下午';
  for (const mod of modules) {
    assert.equal(mod.formatEtaDisplay(saved, new Date('2026-12-29T04:00:00.000Z')), '后天下午');
    assert.equal(mod.formatEtaDisplay(saved, new Date('2026-12-30T04:00:00.000Z')), '明天下午');
    assert.equal(mod.formatEtaDisplay(saved, new Date('2026-12-31T04:00:00.000Z')), '今天下午');
    assert.equal(mod.formatEtaDisplay(saved, new Date('2027-01-01T04:00:00.000Z')), '2026年12月31日 下午');
    assert.equal(mod.formatEtaDisplay('2026年12月27日 下午', new Date('2026-12-29T04:00:00.000Z')), '12月27日 下午');
    assert.equal(mod.formatEtaDisplay('2026年12月31日 下午', new Date('2026-12-27T04:00:00.000Z')), '12月31日 下午');
    assert.equal(mod.formatEtaDisplay('今天下午', new Date('2026-12-29T04:00:00.000Z')), '今天下午');
    assert.equal(mod.formatEtaDisplay('2026年2月31日 下午', new Date('2026-12-29T04:00:00.000Z')), '2026年2月31日 下午');
  }
});

test('isEtaOverdue only flags in-delivery orders past their Beijing calendar date', async () => {
  const modules = await loadEtaModules();
  const now = new Date('2026-12-29T16:30:00.000Z'); // 2026-12-30 00:30 Beijing
  for (const mod of modules) {
    assert.equal(mod.isEtaOverdue('2026年12月29日 下午', 40, now), true);
    assert.equal(mod.isEtaOverdue('2026年12月30日 下午', 40, now), false);
    assert.equal(mod.isEtaOverdue('2026年12月29日 下午', 50, now), false);
    assert.equal(mod.isEtaOverdue('2026年12月29日 下午', 10, now), false);
    assert.equal(mod.isEtaOverdue('今天下午', 40, now), false);
  }
});
