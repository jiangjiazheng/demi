const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DEFAULT_SHIPPING, calculateShipping } = require('../../cloudfunctions/wholesale_order/shipping');
const { estimateDrivingRoute, clearAmapCache } = require('../../cloudfunctions/wholesale_order/amap');
const { getSettings, saveSettings } = require('../../cloudfunctions/wholesale_admin/settings');
const { createGoods, detailGoods, saveGoods } = require('../../cloudfunctions/wholesale_admin/goods');
const { createOrder } = require('../../cloudfunctions/wholesale_order/checkout');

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
    command: {
      or: (clauses) => (doc) => clauses.some((c) => Object.entries(c).every(([k, v]) => doc[k] === v)),
      set: (value) => value,
    },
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

function makeFullDb(store) {
  const match = (doc, filter = {}) => {
    if (typeof filter === 'function') return filter(doc);
    return Object.entries(filter).every(([key, expected]) => {
      const actual = key.split('.').reduce((value, part) => value?.[part], doc);
      return typeof expected === 'function' ? expected(actual) : actual === expected;
    });
  };
  const db = {
    serverDate: () => new Date(1700000000000),
    command: {
      and: (clauses) => (doc) => clauses.every((clause) => match(doc, clause)),
      or: (clauses) => (doc) => clauses.some((clause) => match(doc, clause)),
      in: (values) => (value) => values.includes(value),
      set: (value) => value,
      neq: (value) => (actual) => actual !== value,
      gt: (value) => (actual) => actual > value,
    },
    collection(name) {
      if (!store[name]) store[name] = {};
      const col = store[name];
      return {
        doc(id) {
          return {
            async get() {
              if (!(id in col)) {
                const err = new Error('not found');
                err.code = 'DOCUMENT_NOT_FOUND';
                throw err;
              }
              return { data: structuredClone({ _id: id, ...col[id] }) };
            },
            async set(data) {
              col[id] = structuredClone(data);
            },
            async update(patch) {
              if (!(id in col)) throw new Error('missing doc ' + id);
              col[id] = { ...col[id], ...structuredClone(patch) };
            },
            async remove() {
              delete col[id];
            },
          };
        },
        where(filter) {
          const rows = () => Object.entries(col)
            .map(([_id, doc]) => ({ _id, ...doc }))
            .filter((doc) => match(doc, filter));
          const query = {
            limit(n) {
              return {
                async get() {
                  return { data: structuredClone(rows().slice(0, n)) };
                },
              };
            },
            async get() {
              return { data: structuredClone(rows()) };
            },
          };
          return query;
        },
      };
    },
    async runTransaction(fn) {
      return fn(db);
    },
  };
  return db;
}

test('calculateShipping accumulates fractional freightUnits accurately across items', () => {
  const rule = {
    mode: 'rule',
    baseFee: 1500,
    freeAmountThreshold: 0,
    freeQtyThreshold: 5,
    freeQtySpuIds: [],
  };

  // 10 bottles (0.1 each = 1) + 4 cases (1 each = 4) = 5 -> free shipping
  const freeRes = calculateShipping(rule, [
    { spuId: 'bottle', quantity: 10, freightUnits: 0.1 },
    { spuId: 'case', quantity: 4, freightUnits: 1 },
  ], 5000);
  assert.equal(freeRes.freightFee, 0);
  assert.equal(freeRes.label, '满5件免运费');

  // 6 bottles (0.1 each = 0.6) + 4 cases (default 1 each = 4) = 4.6 -> need 0.4
  const shortRes = calculateShipping(rule, [
    { spuId: 'bottle', quantity: 6, freightUnits: 0.1 },
    { spuId: 'case', quantity: 4 },
  ], 5000);
  assert.equal(shortRes.freightFee, 1500);
  assert.equal(shortRes.hint, '再买0.4件即可免运费');

  // freightUnits: 0 contributes nothing
  const zeroRes = calculateShipping(rule, [
    { spuId: 'gift', quantity: 20, freightUnits: 0 },
    { spuId: 'case', quantity: 2, freightUnits: 1 },
  ], 5000);
  assert.equal(zeroRes.freightFee, 1500);
  assert.equal(zeroRes.hint, '再买3件即可免运费');
});

test('goods.create and goods.save validate and persist SKU freightUnits', async () => {
  const store = {
    wholesale_number_sequences: { goods: { last: 10000001 } },
    wholesale_categories: { tree: { items: [] } },
    wholesale_settings: {
      stores: { items: [{ id: '1', name: '德米', enabled: true, isDefault: true }] },
      home: { tabList: [] },
    },
  };
  const db = makeFullDb(store);

  // Reject invalid freightUnits in createGoods
  for (const bad of [-0.1, 100.01, 0.123, '0.1']) {
    const res = await createGoods(db, {
      title: '洗洁精',
      skus: [{ name: '单瓶', price: 1000, stock: 10, freightUnits: bad }],
    });
    assert.equal(res.code, 'INVALID_REQUEST');
  }

  // Create valid multi-SKU product with decimal and default freightUnits
  const created = await createGoods(db, {
    title: '洗洁精',
    skus: [
      { name: '单瓶', price: 1000, stock: 20, freightUnits: 0.1 },
      { name: '整箱', price: 9000, stock: 20, freightUnits: 1 },
    ],
  });
  assert.equal(created.code, 'OK');
  const detail = await detailGoods(db, { id: created.data.id });
  assert.equal(detail.code, 'OK');
  assert.deepEqual(
    detail.data.value.skuFreightUnits.map((e) => e.freightUnits),
    [0.1, 1],
  );
  // Default 1 should be omitted on stored SKU doc while 0.1 is persisted
  const storedSkus = store.wholesale_goods[created.data.id].skuList;
  assert.equal(storedSkus[0].freightUnits, 0.1);
  assert.equal(storedSkus[1].freightUnits, undefined);

  // Reject invalid freightUnits in saveGoods
  const badSave = await saveGoods(db, {
    id: created.data.id,
    revision: detail.data.revision,
    value: {
      ...detail.data.value,
      skuFreightUnits: [
        { id: storedSkus[0].skuId, freightUnits: 0.125 },
        { id: storedSkus[1].skuId, freightUnits: 1 },
      ],
    },
  });
  assert.equal(badSave.code, 'INVALID_REQUEST');

  // Update freightUnits and append new SKU with freightUnits: 0.25
  const goodSave = await saveGoods(db, {
    id: created.data.id,
    revision: detail.data.revision,
    value: {
      ...detail.data.value,
      skuFreightUnits: [
        { id: storedSkus[0].skuId, freightUnits: 0.2 },
        { id: storedSkus[1].skuId, freightUnits: 1.5 },
      ],
      newSkus: [{ name: '体验装', price: 500, stock: 10, freightUnits: 0.25 }],
    },
  });
  assert.equal(goodSave.code, 'OK');
  const updatedDetail = await detailGoods(db, { id: created.data.id });
  assert.deepEqual(
    updatedDetail.data.value.skuFreightUnits.map((e) => e.freightUnits),
    [0.2, 1.5, 0.25],
  );
});

test('checkout calculates shipping fee using authoritative SKU freightUnits', async () => {
  const store = {
    wholesale_goods: {
      'goods-1': {
        spuId: '10000010',
        title: '柠檬洗洁精',
        isPutOnSale: 1,
        paymentMethod: 'offline',
        storeId: '1',
        storeName: '德米',
        specList: [{ specId: 'sp1', title: '规格', specValueList: [{ specValueId: 'v1', specValue: '单瓶' }, { specValueId: 'v2', specValue: '整箱' }] }],
        skuList: [
          { skuId: 'sku-bottle', price: 1000, stockQuantity: 100, freightUnits: 0.1, specInfo: [{ specId: 'sp1', specValueId: 'v1' }] },
          { skuId: 'sku-case', price: 9000, stockQuantity: 100, freightUnits: 1, specInfo: [{ specId: 'sp1', specValueId: 'v2' }] },
        ],
      },
    },
    wholesale_addresses: {
      'addr-1': {
        _openid: 'user-1',
        name: '张三',
        phone: '13800138000',
        provinceName: '广东省',
        cityName: '广州市',
        districtName: '花都区',
        detailAddress: '测试路1号',
      },
    },
    wholesale_settings: {
      shipping: {
        mode: 'rule',
        baseFee: 1500,
        freeAmountThreshold: 0,
        freeQtyThreshold: 5,
        freeQtySpuIds: [],
        deliveryRegions: [],
      },
    },
  };
  const db = makeFullDb(store);

  // 5 bottles * 0.1 = 0.5 < 5 -> charged baseFee 1500
  const charged = await createOrder(db, 'user-1', {
    requestId: 'req-freight-test-0001',
    deliveryType: 'delivery',
    userAddressReq: { addressId: 'addr-1' },
    paymentMethod: 'offline',
    totalAmount: 5000 + 1500,
    goodsRequestList: [{ spuId: '10000010', skuId: 'sku-bottle', quantity: 5 }],
  });
  assert.equal(charged.success, true);
  const chargedOrder = Object.values(store.wholesale_orders).find((o) => o.orderNo === charged.data.orderNo);
  assert.equal(chargedOrder.freightFee, 1500);
  assert.equal(chargedOrder.paymentAmount, 6500);
  assert.equal(chargedOrder.orderItemVOs[0].freightUnits, 0.1);

  // 10 bottles * 0.1 (1) + 4 cases * 1 (4) = 5 -> free shipping (0)
  const waived = await createOrder(db, 'user-1', {
    requestId: 'req-freight-test-0002',
    deliveryType: 'delivery',
    userAddressReq: { addressId: 'addr-1' },
    paymentMethod: 'offline',
    totalAmount: 10000 + 36000,
    goodsRequestList: [
      { spuId: '10000010', skuId: 'sku-bottle', quantity: 10 },
      { spuId: '10000010', skuId: 'sku-case', quantity: 4 },
    ],
  });
  assert.equal(waived.success, true);
  const waivedOrder = Object.values(store.wholesale_orders).find((o) => o.orderNo === waived.data.orderNo);
  assert.equal(waivedOrder.freightFee, 0);
  assert.equal(waivedOrder.paymentAmount, 46000);
  assert.deepEqual(waivedOrder.orderItemVOs.map((i) => i.freightUnits), [0.1, 1]);
});

test('rule mode supports combo keywords, excludedRegions, near-area free shipping and far-area thresholds', async () => {
  const rule = {
    mode: 'rule',
    promoLabel: '近郊订单免运',
    baseFee: 1500,
    freeAmountThreshold: 30000,
    freeQtyThreshold: 5,
    freeQtySpuIds: [],
    deliveryRegions: ['花都区', '白云区 人和', '白云区 江高'],
    excludedRegions: ['梯面', '赤坭'],
    outOfRegionPolicy: 'charge',
  };

  // Huadu local address without street name -> near-area free shipping
  const huaduLocal = calculateShipping(
    rule,
    [{ spuId: 'bottle', quantity: 1, freightUnits: 0.1 }],
    1000,
    { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '时代天境(花都)' },
  );
  assert.equal(huaduLocal.freightFee, 0);
  assert.equal(huaduLocal.label, '近郊订单免运');

  // Baiyun Renhe -> near-area free shipping
  const baiyunRenhe = calculateShipping(
    rule,
    [{ spuId: 'bottle', quantity: 1, freightUnits: 0.1 }],
    1000,
    { provinceName: '广东省', cityName: '广州市', districtName: '白云区', detailAddress: '人和镇鹤亭村' },
  );
  assert.equal(baiyunRenhe.freightFee, 0);
  assert.equal(baiyunRenhe.label, '近郊订单免运');

  // Huadu Timian (excluded) under thresholds -> charged with prefix hint
  const timianShort = calculateShipping(
    rule,
    [{ spuId: 'bottle', quantity: 6, freightUnits: 0.1 }],
    6000,
    { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '梯面镇人民路' },
  );
  assert.equal(timianShort.freightFee, 1500);
  assert.equal(timianShort.hint, '超出近郊免运范围，再买¥240或再买4.4件即可免运费');

  // Huadu Timian meeting fractional qty threshold (4 cases + 10 * 0.1 = 5) -> free shipping
  const timianFreeQty = calculateShipping(
    rule,
    [
      { spuId: 'case', quantity: 4, freightUnits: 1 },
      { spuId: 'bottle', quantity: 10, freightUnits: 0.1 },
    ],
    10000,
    { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '梯面镇人民路' },
  );
  assert.equal(timianFreeQty.freightFee, 0);
  assert.equal(timianFreeQty.label, '满5件免运费');

  // Tianhe Huacheng Ave / Renhe Building must NOT collide with Huadu / Baiyun Renhe
  const tianheHuacheng = calculateShipping(
    rule,
    [{ spuId: 'bottle', quantity: 2, freightUnits: 0.1 }],
    2000,
    { provinceName: '广东省', cityName: '广州市', districtName: '天河区', detailAddress: '花城大道人和大厦' },
  );
  assert.equal(tianheHuacheng.freightFee, 1500);
  assert.match(tianheHuacheng.hint, /^超出近郊免运范围，/);

  // Tianhe meeting amount threshold -> free shipping
  const tianheFreeAmt = calculateShipping(
    rule,
    [{ spuId: 'case', quantity: 2, freightUnits: 1 }],
    30000,
    { provinceName: '广东省', cityName: '广州市', districtName: '天河区', detailAddress: '花城大道人和大厦' },
  );
  assert.equal(tianheFreeAmt.freightFee, 0);
  assert.equal(tianheFreeAmt.label, '满¥300免运费');

  // settings.save validates and persists excludedRegions
  const db = mockSettingsDb();
  const initial = await getSettings(db, { key: 'shipping' });
  const saved = await saveSettings(db, {
    key: 'shipping',
    revision: initial.data.revision,
    value: {
      mode: 'rule',
      promoLabel: '开业活动免运费',
      baseFee: 1500,
      freeAmountThreshold: 30000,
      freeQtyThreshold: 5,
      freeQtySpuIds: [],
      deliveryRegions: ['花都区', '白云区 人和'],
      excludedRegions: ['梯面', '赤坭'],
      outOfRegionPolicy: 'charge',
    },
  });
  assert.equal(saved.code, 'OK');
  assert.deepEqual(saved.data.settings.excludedRegions, ['梯面', '赤坭']);

  const badSaved = await saveSettings(db, {
    key: 'shipping',
    revision: saved.data.revision,
    value: {
      ...saved.data.settings,
      excludedRegions: [''],
    },
  });
  assert.equal(badSaved.code, 'INVALID_REQUEST');
});

test('amap estimateDrivingRoute caches results and fails open to null', async () => {
  clearAmapCache();
  let calls = 0;
  const mockFetch = async (url) => {
    calls += 1;
    if (url.includes('/geocode/geo')) {
      if (url.includes(encodeURIComponent('模糊地址'))) {
        return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.2,23.1', level: '省' }] }; } };
      }
      if (url.includes(encodeURIComponent('雅瑶综合市场'))) {
        return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.218123,23.367109', level: '兴趣点' }] }; } };
      }
      return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.30,23.40', district: '花都区', level: '门牌号' }] }; } };
    }
    return {
      ok: true,
      async json() {
        return { status: '1', route: { paths: [{ distance: '12340', duration: '1505' }] } };
      },
    };
  };

  const cfg = { distanceEnabled: true, originAddress: '广州市花都区雅瑶综合市场' };
  const addr = { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '建设路10号' };

  // Disabled or missing key returns null without fetching
  assert.equal(await estimateDrivingRoute({ distanceEnabled: false }, addr, { apiKey: 'test-key', fetchImpl: mockFetch }), null);
  assert.equal(await estimateDrivingRoute(cfg, addr, { apiKey: '', fetchImpl: mockFetch }), null);
  assert.equal(calls, 0);

  // Valid request geocodes origin + dest + drives once (3 calls), rounds km to 1 decimal and minutes up
  const first = await estimateDrivingRoute(cfg, addr, { apiKey: 'test-key', fetchImpl: mockFetch });
  assert.deepEqual(first, { distanceKm: 12.3, durationMinutes: 26 });
  assert.equal(calls, 3);

  // Cached repeat makes zero additional HTTP calls
  const second = await estimateDrivingRoute(cfg, addr, { apiKey: 'test-key', fetchImpl: mockFetch });
  assert.deepEqual(second, { distanceKm: 12.3, durationMinutes: 26 });
  assert.equal(calls, 3);

  // Coarse geocode level ('省') returns null
  const coarse = await estimateDrivingRoute(cfg, { provinceName: '广东省', detailAddress: '模糊地址' }, { apiKey: 'test-key', fetchImpl: mockFetch });
  assert.equal(coarse, null);

  // Fetch exception returns null cleanly
  const failing = await estimateDrivingRoute(cfg, { cityName: '佛山市', detailAddress: '某路1号' }, {
    apiKey: 'test-key',
    fetchImpl: async () => { throw new Error('timeout'); },
  });
  assert.equal(failing, null);

  // Cross-district protection: geocodes[0] in 黄埔区 must be skipped in favor of geocodes[1] in 花都区
  clearAmapCache();
  let pickedDest = '';
  const crossDistrictFetch = async (url) => {
    if (url.includes('/geocode/geo')) {
      if (url.includes(encodeURIComponent('雅瑶综合市场'))) {
        return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.218,23.366', district: '花都区', level: '门址' }] }; } };
      }
      if (url.includes(encodeURIComponent('无匹配小区'))) {
        return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.514,23.168', district: '黄埔区', level: '兴趣点' }] }; } };
      }
      return {
        ok: true,
        async json() {
          return {
            status: '1',
            geocodes: [
              { location: '113.514,23.168', district: '黄埔区', level: '兴趣点' },
              { location: '113.220,23.404', district: '花都区', level: '区县' },
            ],
          };
        },
      };
    }
    const parsed = new URL(url);
    pickedDest = parsed.searchParams.get('destination') || '';
    return { ok: true, async json() { return { status: '1', route: { paths: [{ distance: '6500', duration: '900' }] } }; } };
  };
  const matched = await estimateDrivingRoute(
    cfg,
    { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '时代天境(花都)' },
    { apiKey: 'test-key', fetchImpl: crossDistrictFetch },
  );
  assert.equal(pickedDest, '113.220,23.404');
  assert.deepEqual(matched, { distanceKm: 6.5, durationMinutes: 15 });

  // All candidates in wrong district -> returns null to trigger keyword fallback
  const mismatched = await estimateDrivingRoute(
    cfg,
    { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '无匹配小区' },
    { apiKey: 'test-key', fetchImpl: crossDistrictFetch },
  );
  assert.equal(mismatched, null);
  clearAmapCache();
});

test('calculateShipping applies real driving duration/distance rules and falls back when driving is null', async () => {
  const cfg = {
    mode: 'rule',
    baseFee: 1500,
    freeAmountThreshold: 30000,
    freeQtyThreshold: 5,
    freeQtySpuIds: [],
    deliveryRegions: ['花都区'],
    excludedRegions: ['梯面'],
    outOfRegionPolicy: 'charge',
    distanceEnabled: true,
    originAddress: '广州市花都区雅瑶综合市场',
    freeDriveMinutes: 30,
    freeDistanceKm: 15,
    maxDistanceKm: 60,
  };
  const huaduAddr = { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '时代天境' };

  // Within 30 minutes -> near-area free shipping with distance hint
  const near = calculateShipping(cfg, [{ spuId: 'b', quantity: 1, freightUnits: 0.1 }], 1000, huaduAddr, { distanceKm: 18.2, durationMinutes: 28 });
  assert.equal(near.freightFee, 0);
  assert.equal(near.label, '开业活动免运费');
  assert.equal(near.hint, '距档口约18.2公里（车程约28分钟）');

  // Within 15 km even if > 30 min (traffic jam) -> near-area free shipping
  const nearKm = calculateShipping(cfg, [{ spuId: 'b', quantity: 1, freightUnits: 0.1 }], 1000, huaduAddr, { distanceKm: 14.5, durationMinutes: 35 });
  assert.equal(nearKm.freightFee, 0);
  assert.equal(nearKm.label, '开业活动免运费');

  // Over 30 min AND over 15 km, under thresholds -> charged with distance + remaining hint
  const farShort = calculateShipping(cfg, [{ spuId: 'b', quantity: 6, freightUnits: 0.1 }], 6000, huaduAddr, { distanceKm: 28.4, durationMinutes: 42 });
  assert.equal(farShort.freightFee, 1500);
  assert.equal(farShort.hint, '距档口约28.4公里（车程约42分钟），再买¥240或再买4.4件即可免运费');

  // Over 30 min, meeting fractional qty threshold -> free shipping
  const farFreeQty = calculateShipping(cfg, [
    { spuId: 'case', quantity: 4, freightUnits: 1 },
    { spuId: 'b', quantity: 10, freightUnits: 0.1 },
  ], 10000, huaduAddr, { distanceKm: 28.4, durationMinutes: 42 });
  assert.equal(farFreeQty.freightFee, 0);
  assert.equal(farFreeQty.label, '满5件免运费');

  // Over maxDistanceKm -> blocked
  const tooFar = calculateShipping(cfg, [{ spuId: 'case', quantity: 10 }], 50000, huaduAddr, { distanceKm: 65.5, durationMinutes: 90 });
  assert.equal(tooFar.blocked, true);
  assert.equal(tooFar.label, '超出配送范围');
  assert.match(tooFar.hint, /超出60公里配送范围/);

  // driving === null -> seamlessly falls back to keyword rules (方案 2)
  const fallback = calculateShipping(cfg, [{ spuId: 'b', quantity: 1, freightUnits: 0.1 }], 1000, huaduAddr, null);
  assert.equal(fallback.freightFee, 0);
  assert.equal(fallback.label, '开业活动免运费');
  assert.equal(fallback.hint, '');

  // settings.save validates and persists distance fields
  const db = mockSettingsDb();
  const initial = await getSettings(db, { key: 'shipping' });
  const saved = await saveSettings(db, {
    key: 'shipping',
    revision: initial.data.revision,
    value: {
      ...initial.data.settings,
      distanceEnabled: true,
      originAddress: '广州市花都区雅瑶综合市场 A10栋13档',
      freeDriveMinutes: 30,
      freeDistanceKm: 15.5,
      maxDistanceKm: 60,
    },
  });
  assert.equal(saved.code, 'OK');
  assert.equal(saved.data.settings.distanceEnabled, true);
  assert.equal(saved.data.settings.freeDistanceKm, 15.5);
  assert.equal(saved.data.settings.maxDistanceKm, 60);

  const badKm = await saveSettings(db, {
    key: 'shipping',
    revision: saved.data.revision,
    value: { ...saved.data.settings, freeDistanceKm: 15.55 },
  });
  assert.equal(badKm.code, 'INVALID_REQUEST');
});

test('amapMode region resolves precise township via POI + regeo and matches deliveryRegions cleanly', async () => {
  clearAmapCache();
  const mockFetch = async (url) => {
    if (url.includes('/geocode/geo')) {
      if (url.includes(encodeURIComponent('鹤亭村'))) {
        return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.320961,23.317237', district: '白云区', level: '村庄' }] }; } };
      }
      if (url.includes(encodeURIComponent('时代天境'))) {
        return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.220125,23.404326', district: '花都区', level: '区县' }] }; } };
      }
      if (url.includes(encodeURIComponent('梯面镇'))) {
        return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.285,23.51', district: '花都区', level: '乡镇' }] }; } };
      }
      return { ok: true, async json() { return { status: '1', geocodes: [{ location: '113.325,23.122', district: '天河区', level: '道路' }] }; } };
    }
    if (url.includes('/place/text')) {
      return {
        ok: true,
        async json() {
          return { status: '1', pois: [{ location: '113.224575,23.375775', adname: '花都区', name: '时代天境花都' }] };
        },
      };
    }
    if (url.includes('/geocode/regeo')) {
      if (url.includes('113.320961')) {
        return { ok: true, async json() { return { status: '1', regeocode: { addressComponent: { province: '广东省', city: '广州市', district: '白云区', township: '人和镇' }, formatted_address: '广东省广州市白云区人和镇马房路22号' } }; } };
      }
      if (url.includes('113.224575')) {
        return { ok: true, async json() { return { status: '1', regeocode: { addressComponent: { province: '广东省', city: '广州市', district: '花都区', township: '新华街道' }, formatted_address: '广东省广州市花都区新华街道天贵路' } }; } };
      }
      if (url.includes('113.285')) {
        return { ok: true, async json() { return { status: '1', regeocode: { addressComponent: { province: '广东省', city: '广州市', district: '花都区', township: '梯面镇' }, formatted_address: '广东省广州市花都区梯面镇' } }; } };
      }
      return { ok: true, async json() { return { status: '1', regeocode: { addressComponent: { province: '广东省', city: '广州市', district: '天河区', township: '冼村街道' }, formatted_address: '广东省广州市天河区冼村街道花城大道' } }; } };
    }
    throw new Error(`unexpected driving call: ${url}`);
  };

  const cfg = {
    mode: 'rule',
    promoLabel: '花都城区免运',
    baseFee: 1500,
    freeAmountThreshold: 30000,
    freeQtyThreshold: 5,
    freeQtySpuIds: [],
    deliveryRegions: ['花都区 新华', '白云区 人和'],
    excludedRegions: [],
    outOfRegionPolicy: 'charge',
    distanceEnabled: true,
    amapMode: 'region',
  };

  // Baiyun village without '人和' in text -> regeo resolves '人和镇' -> FREE
  const hetingAddr = { provinceName: '广东省', cityName: '广州市', districtName: '白云区', detailAddress: '鹤亭村' };
  const hetingEst = await estimateDrivingRoute(cfg, hetingAddr, { apiKey: 'k', fetchImpl: mockFetch });
  assert.equal(hetingEst.resolvedAddress.township, '人和镇');
  const hetingShip = calculateShipping(cfg, [{ spuId: 'b', quantity: 1, freightUnits: 0.1 }], 1000, hetingAddr, hetingEst);
  assert.equal(hetingShip.freightFee, 0);
  assert.equal(hetingShip.label, '花都城区免运');
  assert.equal(hetingShip.hint, '已识别：白云区人和镇');

  // Huadu complex without street name -> POI + regeo resolves '新华街道' -> FREE
  const shidaiAddr = { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '时代天境(花都)' };
  const shidaiEst = await estimateDrivingRoute(cfg, shidaiAddr, { apiKey: 'k', fetchImpl: mockFetch });
  assert.equal(shidaiEst.resolvedAddress.township, '新华街道');
  const shidaiShip = calculateShipping(cfg, [{ spuId: 'b', quantity: 1, freightUnits: 0.1 }], 1000, shidaiAddr, shidaiEst);
  assert.equal(shidaiShip.freightFee, 0);
  assert.equal(shidaiShip.label, '花都城区免运');
  assert.equal(shidaiShip.hint, '已识别：花都区新华街道');

  // Huadu Timian -> NOT in deliveryRegions -> under thresholds charged ¥15, meeting thresholds free
  const timianAddr = { provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '梯面镇人民路' };
  const timianEst = await estimateDrivingRoute(cfg, timianAddr, { apiKey: 'k', fetchImpl: mockFetch });
  const timianShort = calculateShipping(cfg, [{ spuId: 'b', quantity: 6, freightUnits: 0.1 }], 6000, timianAddr, timianEst);
  assert.equal(timianShort.freightFee, 1500);
  assert.equal(timianShort.hint, '已识别：花都区梯面镇，超出近郊免运范围，再买¥240或再买4.4件即可免运费');
  const timianFree = calculateShipping(cfg, [
    { spuId: 'case', quantity: 4, freightUnits: 1 },
    { spuId: 'b', quantity: 10, freightUnits: 0.1 },
  ], 10000, timianAddr, timianEst);
  assert.equal(timianFree.freightFee, 0);
  assert.equal(timianFree.label, '满5件免运费');

  // Tianhe Huacheng Ave -> regeo resolves '天河区冼村街道' -> charged
  const tianheAddr = { provinceName: '广东省', cityName: '广州市', districtName: '天河区', detailAddress: '花城大道' };
  const tianheEst = await estimateDrivingRoute(cfg, tianheAddr, { apiKey: 'k', fetchImpl: mockFetch });
  const tianheShip = calculateShipping(cfg, [{ spuId: 'b', quantity: 1, freightUnits: 0.1 }], 1000, tianheAddr, tianheEst);
  assert.equal(tianheShip.freightFee, 1500);
  assert.match(tianheShip.hint, /已识别：天河区冼村街道/);
  clearAmapCache();
});

test('settings.save preserves existing pickupAddress and extra shipping fields, validates pickupAddress, and SettingsPanel binds it', async () => {
  const { readFileSync } = require('node:fs');
  const { resolve } = require('node:path');
  const db = mockSettingsDb({
    shipping: {
      _id: 'shipping',
      key: 'shipping',
      value: {
        mode: 'rule',
        promoLabel: '近郊免运',
        pickupAddress: '广州市花都区新档口 B2 栋 8 号',
        customExtraFlag: 'keep-me',
        baseFee: 1500,
        freeAmountThreshold: 30000,
        freeQtyThreshold: 5,
        freeQtySpuIds: [],
        deliveryRegions: ['花都区'],
        excludedRegions: [],
        outOfRegionPolicy: 'charge',
      },
    },
  });

  const initial = await getSettings(db, { key: 'shipping' });
  assert.equal(initial.code, 'OK');
  assert.equal(initial.data.settings.pickupAddress, '广州市花都区新档口 B2 栋 8 号');

  // Omitting pickupAddress keeps the stored value and any unrecognized extra fields.
  const { pickupAddress: _omitted, ...withoutPickup } = initial.data.settings;
  const kept = await saveSettings(db, {
    key: 'shipping',
    revision: initial.data.revision,
    value: { ...withoutPickup, baseFee: 2000 },
  });
  assert.equal(kept.code, 'OK');
  assert.equal(kept.data.settings.pickupAddress, '广州市花都区新档口 B2 栋 8 号');
  const storedAfterKeep = (await db.collection('wholesale_settings').doc('shipping').get()).data.value;
  assert.equal(storedAfterKeep.pickupAddress, '广州市花都区新档口 B2 栋 8 号');
  assert.equal(storedAfterKeep.customExtraFlag, 'keep-me');
  assert.equal(storedAfterKeep.baseFee, 2000);

  // Updating pickupAddress persists cleanly.
  const updated = await saveSettings(db, {
    key: 'shipping',
    revision: kept.data.revision,
    value: { ...kept.data.settings, pickupAddress: '  广州市花都区新华路 88 号仓  ' },
  });
  assert.equal(updated.code, 'OK');
  assert.equal(updated.data.settings.pickupAddress, '广州市花都区新华路 88 号仓');
  assert.equal((await db.collection('wholesale_settings').doc('shipping').get()).data.value.customExtraFlag, 'keep-me');

  // Empty or over-length pickupAddress is rejected.
  const emptyPickup = await saveSettings(db, {
    key: 'shipping',
    revision: updated.data.revision,
    value: { ...updated.data.settings, pickupAddress: '   ' },
  });
  assert.equal(emptyPickup.code, 'INVALID_REQUEST');
  const longPickup = await saveSettings(db, {
    key: 'shipping',
    revision: updated.data.revision,
    value: { ...updated.data.settings, pickupAddress: '地'.repeat(121) },
  });
  assert.equal(longPickup.code, 'INVALID_REQUEST');

  // Verify backend/SettingsPanel.vue contains the pickupAddress form binding and payload field.
  const panelSource = readFileSync(resolve(__dirname, '../../backend/SettingsPanel.vue'), 'utf8');
  assert.match(panelSource, /v-model="form\.pickupAddress"/);
  assert.match(panelSource, /const pickupAddress = String\(draft\.pickupAddress \|\| ''\)\.trim\(\)/);
  assert.match(panelSource, /pickupAddress,/);
});

test('drive mode with zero freeDriveMinutes and zero freeDistanceKm does not mark all addresses out of region', () => {
  const cfg = {
    mode: 'rule',
    baseFee: 1500,
    freeAmountThreshold: 15000,
    freeQtyThreshold: 0,
    freeQtySpuIds: [],
    distanceEnabled: true,
    amapMode: 'drive',
    freeDriveMinutes: 0,
    freeDistanceKm: 0,
    maxDistanceKm: 50,
    outOfRegionPolicy: 'block',
  };
  const res = calculateShipping(cfg, [{ spuId: 'paper-1', quantity: 1 }], 2000, null, {
    driving: { distanceKm: 12, durationMinutes: 25 },
  });
  assert.equal(res.blocked, false);
  assert.equal(res.freightFee, 1500);
});

test('checkout preview matches server freeQtySpuIds document _id and amapMode/empty-string coercion', () => {
  const { readFileSync } = require('node:fs');
  const { resolve } = require('node:path');
  const src = readFileSync(resolve(__dirname, '../../services/_utils/cloud-database.js'), 'utf8');
  assert.match(src, /goodsDocumentId:\s*String\(goods\._id \|\| ''\)/);
  assert.match(src, /item\.goodsDocumentId && spuSet\.has\(item\.goodsDocumentId\)/);
  assert.match(src, /shippingRaw\?\.freeDriveMinutes !== ''/);
  assert.match(src, /effectiveOutOfRegion = effectiveHasRegionRule && !isNearByDrive/);
});
