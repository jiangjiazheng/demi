const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DEFAULT_SHIPPING, calculateShipping } = require('../../cloudfunctions/wholesale_order/shipping');
const { getSettings, saveSettings } = require('../../cloudfunctions/wholesale_admin/settings');

function mockSettingsDb(initial = {}) {
  const docs = new Map(Object.entries(initial).map(([k, v]) => [k, structuredClone(v)]));
  const query = (name, key) => ({
    async get() {
      if (key != null) {
        const doc = docs.get(key);
        return { data: doc ? structuredClone(doc) : null };
      }
      return { data: [...docs.values()].map((d) => structuredClone(d)) };
    },
    async update(patch) {
      const current = docs.get(key);
      if (current) docs.set(key, { ...current, ...structuredClone(patch) });
      return { updated: 1 };
    },
  });
  const col = (name) => ({
    doc: (id) => query(name, id),
    where: (filter) => ({
      limit: () => ({
        async get() {
          const rows = [...docs.values()].filter((d) => {
            if (typeof filter === 'function') return filter(d);
            return Object.entries(filter).every(([k, v]) => d[k] === v);
          });
          return { data: rows.map((d) => structuredClone(d)) };
        },
      }),
    }),
    async add(doc) {
      const id = doc._id || doc.key;
      docs.set(id, structuredClone({ ...doc, _id: id }));
      return { id };
    },
  });
  return {
    docs,
    command: { or: (clauses) => (doc) => clauses.some((c) => Object.entries(c).every(([k, v]) => doc[k] === v)) },
    collection: col,
    async runTransaction(fn) {
      return fn({ collection: col });
    },
  };
}

test('shipping defaults to promo_free with customisable label', () => {
  const res = calculateShipping(null, [{ spuId: 'paper-1', quantity: 1 }], 2000);
  assert.equal(res.freightFee, 0);
  assert.equal(res.label, DEFAULT_SHIPPING.promoLabel);
  assert.equal(res.isPromoFree, true);
  assert.equal(res.hint, '');
});

test('rule mode waives freight when amount threshold or designated goods qty is met', () => {
  const rule = {
    mode: 'rule',
    promoLabel: '开业活动免运费',
    baseFee: 1500,
    freeAmountThreshold: 15000,
    freeQtyThreshold: 3,
    freeQtySpuIds: ['detergent-20kg'],
  };

  // Loose tissue only: 5 packs (< ¥150) should NOT trigger free qty
  const tissueOnly = calculateShipping(rule, [{ spuId: 'tissue-pack', quantity: 5 }], 5000);
  assert.equal(tissueOnly.freightFee, 1500);
  assert.match(tissueOnly.hint, /再买¥100/);
  assert.match(tissueOnly.hint, /再选3件指定商品/);

  // 3 buckets of detergent (¥90 < ¥150) SHOULD waive freight via designated goods qty
  const detergentOk = calculateShipping(rule, [{ spuId: 'detergent-20kg', quantity: 3 }], 9000);
  assert.equal(detergentOk.freightFee, 0);
  assert.equal(detergentOk.label, '指定商品满3件免运费');

  // ¥150 of mixed items SHOULD waive freight via amount threshold
  const amountOk = calculateShipping(rule, [{ spuId: 'tissue-pack', quantity: 10 }], 15000);
  assert.equal(amountOk.freightFee, 0);
  assert.equal(amountOk.label, '满¥150免运费');
});

test('settings.save creates and validates shipping config', async () => {
  const db = mockSettingsDb();
  const initial = await getSettings(db, { key: 'shipping' });
  assert.equal(initial.code, 'OK');
  assert.equal(initial.data.settings.mode, 'promo_free');

  const bad = await saveSettings(db, {
    key: 'shipping',
    revision: initial.data.revision,
    value: { mode: 'invalid', promoLabel: '', baseFee: -1, freeAmountThreshold: 0, freeQtyThreshold: 0, freeQtySpuIds: [] },
  });
  assert.equal(bad.code, 'INVALID_REQUEST');

  const saved = await saveSettings(db, {
    key: 'shipping',
    revision: initial.data.revision,
    value: {
      mode: 'rule',
      promoLabel: '试营业免运费',
      baseFee: 1200,
      freeAmountThreshold: 20000,
      freeQtyThreshold: 4,
      freeQtySpuIds: ['4ad1b65b-7109-43a3-9547-4a65146ca0f1'],
      deliveryRegions: ['花都区', '白云区'],
      outOfRegionPolicy: 'block',
    },
  });
  assert.equal(saved.code, 'OK');
  assert.equal(saved.data.settings.mode, 'rule');
  assert.equal(saved.data.settings.baseFee, 1200);
  assert.deepEqual(saved.data.settings.freeQtySpuIds, ['4ad1b65b-7109-43a3-9547-4a65146ca0f1']);
  assert.deepEqual(saved.data.settings.deliveryRegions, ['花都区', '白云区']);
  assert.equal(saved.data.settings.outOfRegionPolicy, 'block');
});

test('delivery regions charge or block out-of-region addresses', () => {
  const inAddr = { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '测试路1号' };
  const outAddr = { provinceName: '广东省', cityName: '深圳市', districtName: '南山区', detailAddress: '科技园' };

  const chargeRule = {
    mode: 'promo_free',
    promoLabel: '开业活动免运费',
    baseFee: 2000,
    deliveryRegions: ['花都区', '白云区'],
    outOfRegionPolicy: 'charge',
  };
  assert.equal(calculateShipping(chargeRule, [{ spuId: 'a', quantity: 1 }], 5000, inAddr).freightFee, 0);
  const outCharged = calculateShipping(chargeRule, [{ spuId: 'a', quantity: 1 }], 5000, outAddr);
  assert.equal(outCharged.freightFee, 2000);
  assert.equal(outCharged.blocked, false);
  assert.match(outCharged.hint, /超出免运地区/);

  const blockRule = { ...chargeRule, outOfRegionPolicy: 'block' };
  const outBlocked = calculateShipping(blockRule, [{ spuId: 'a', quantity: 1 }], 5000, outAddr);
  assert.equal(outBlocked.blocked, true);
  assert.equal(outBlocked.label, '超出配送范围');
});
