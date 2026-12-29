const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const {
  retail,
  validRows,
  effectiveTiers,
  resolveSkuTierPrice,
  baselinePrices,
} = require('../../cloudfunctions/wholesale_order/pricing-rules');
const { createOrder } = require('../../cloudfunctions/wholesale_order/checkout');

const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');

function match(doc, filter = {}) {
  if (typeof filter === 'function') return filter(doc);
  return Object.entries(filter).every(([key, expected]) => {
    if (typeof expected === 'function') return expected(doc[key]);
    return doc[key] === expected;
  });
}

function makeDb(store) {
  const db = {
    serverDate: () => new Date(1700000000000),
    command: {
      and: (clauses) => (doc) => clauses.every((clause) => match(doc, clause)),
      or: (clauses) => (doc) => clauses.some((clause) => match(doc, clause)),
      in: (values) => (value) => values.includes(value),
      exists: (exists) => (value) => (value !== undefined) === exists,
      nin: (values) => (value) => !values.includes(value),
      set: (value) => value,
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
            field() { return query; },
            orderBy() { return query; },
            skip() { return query; },
            async get() { return { data: structuredClone(rows()) }; },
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

test('pricing-rules supports per_sku mode with independent thresholds and rejects invalid rules', () => {
  const skus = [{ skuId: 'pack' }, { skuId: 'box' }];
  const rows = [
    { role: retail, minimum: 1, prices: [{ id: 'pack', price: 200 }, { id: 'box', price: 4600 }] },
    { role: retail, minimum: 10, prices: [{ id: 'pack', price: 180 }, { id: 'box', price: 3800 }] },
    { role: retail, minimum: 20, prices: [{ id: 'pack', price: 160 }] },
    { role: retail, minimum: 5, prices: [{ id: 'box', price: 4200 }] },
  ];

  assert.equal(validRows(rows, skus, 'combined'), false);
  assert.equal(validRows(rows, skus, 'per_sku'), true);

  // Missing retail minimum=1 for box must fail in per_sku mode
  assert.equal(validRows(rows.map((r) => (r.minimum === 1 ? { ...r, prices: [{ id: 'pack', price: 200 }] } : r)), skus, 'per_sku'), false);

  // Duplicate (role, skuId, minimum) must fail
  assert.equal(validRows([
    ...rows,
    { role: retail, minimum: 5, prices: [{ id: 'box', price: 4100 }] },
  ], skus, 'per_sku'), false);

  assert.deepEqual(baselinePrices(rows, skus), [
    { id: 'pack', price: 200 },
    { id: 'box', price: 4600 },
  ]);

  const tiers = effectiveTiers(rows, retail, 'per_sku');
  assert.equal(resolveSkuTierPrice(tiers, 'pack', 4), 200);
  assert.equal(resolveSkuTierPrice(tiers, 'pack', 10), 180);
  assert.equal(resolveSkuTierPrice(tiers, 'pack', 20), 160);
  assert.equal(resolveSkuTierPrice(tiers, 'box', 1), 4600);
  assert.equal(resolveSkuTierPrice(tiers, 'box', 5), 4200);
  assert.equal(resolveSkuTierPrice(tiers, 'box', 10), 3800);
});

test('checkout in per_sku mode isolates tier quantities across SKUs (4 packs + 1 box does not trigger 5-box price)', async () => {
  const store = {
    wholesale_addresses: {
      addr1: { _openid: 'u1', name: '张三', phone: '13800000000', provinceName: '广东', cityName: '广州', districtName: '花都', detailAddress: '测试路1号' },
    },
    wholesale_pricing_roles: { catalog: { roles: [] } },
    wholesale_settings: { shipping: { key: 'shipping', value: { mode: 'promo_free', promoLabel: '开业活动免运费' } } },
    wholesale_goods: {
      'tissue-1': {
        spuId: '20001',
        title: '餐饮软抽纸',
        tierPricingMode: 'per_sku',
        pricingRevision: 'rev-1',
        isPutOnSale: 1,
        paymentMethod: 'offline',
        storeId: '1',
        storeName: '德米',
        specList: [{ specId: 's1', title: '规格', specValueList: [{ specValueId: 'v-pack', specValue: '散卖/包' }, { specValueId: 'v-box', specValue: '整件(30包/箱)' }] }],
        skuList: [
          { skuId: 'pack', specInfo: [{ specId: 's1', specValueId: 'v-pack' }], price: 200, stockQuantity: 100, lockedStockQuantity: 0 },
          { skuId: 'box', specInfo: [{ specId: 's1', specValueId: 'v-box' }], price: 4600, stockQuantity: 50, lockedStockQuantity: 0 },
        ],
        minSalePrice: 200,
        maxSalePrice: 4600,
      },
    },
    wholesale_pricing_rules: {
      'tissue-1': {
        revision: 'rev-1',
        rows: [
          { role: retail, minimum: 1, prices: [{ id: 'pack', price: 200 }, { id: 'box', price: 4600 }] },
          { role: retail, minimum: 10, prices: [{ id: 'pack', price: 180 }, { id: 'box', price: 3800 }] },
          { role: retail, minimum: 5, prices: [{ id: 'box', price: 4200 }] },
        ],
      },
    },
    wholesale_orders: {},
  };
  const db = makeDb(store);

  // 4 packs + 1 box => pack=200, box=4600 (NOT 4200!)
  const mixedRes = await createOrder(db, 'u1', {
    requestId: 'req-per-sku-mixed-0001',
    userAddressReq: { addressId: 'addr1' },
    totalAmount: 5400,
    goodsRequestList: [
      { spuId: '20001', skuId: 'pack', quantity: 4 },
      { spuId: '20001', skuId: 'box', quantity: 1 },
    ],
    expectedLines: [
      { spuId: '20001', skuId: 'pack', quantity: 4, price: 200 },
      { spuId: '20001', skuId: 'box', quantity: 1, price: 4600 },
    ],
  });
  assert.equal(mixedRes.code, 'Success');

  // 5 boxes => box=4200
  const box5Res = await createOrder(db, 'u1', {
    requestId: 'req-per-sku-box5-0002',
    userAddressReq: { addressId: 'addr1' },
    totalAmount: 21000,
    goodsRequestList: [{ spuId: '20001', skuId: 'box', quantity: 5 }],
    expectedLines: [{ spuId: '20001', skuId: 'box', quantity: 5, price: 4200 }],
  });
  assert.equal(box5Res.code, 'Success');
});

test('details buildDisplayTiers collapses identical adjacent prices and buildSkuTierRows renders two rows', () => {
  const source = read('pages/goods/details/index.js')
    .replace(/^import[\s\S]*?;$/gm, '')
    .replace('Page({', 'globalThis.__page = ({');
  const ctx = {
    cdnBase: 'https://example.com',
    skuTierPrice: (tiers, skuId, qty) => {
      for (const tier of tiers || []) {
        if (tier.minimum > qty) continue;
        const hit = tier.prices?.find((p) => String(p.id) === String(skuId));
        if (hit !== undefined) return hit.price;
      }
      return undefined;
    },
    console,
  };
  runInNewContext(
    `${source}\nglobalThis.__buildDisplayTiers = buildDisplayTiers;\nglobalThis.__buildSkuTierRows = buildSkuTierRows;`,
    ctx,
  );

  // Adjacent identical prices collapse to empty array (no "1-4件 ¥10 | 5件起批 ¥10/件")
  const flat = [
    { minimum: 5, prices: [{ id: 's1', price: 1000 }] },
    { minimum: 1, prices: [{ id: 's1', price: 1000 }] },
  ];
  assert.equal(ctx.__buildDisplayTiers(flat, 's1', 1, '瓶').length, 0);

  // Labour dishwash style dual SKU rows
  const tiers = [
    { minimum: 10, prices: [{ id: 'box', price: 3800 }, { id: 'pack', price: 180 }] },
    { minimum: 5, prices: [{ id: 'box', price: 4200 }] },
    { minimum: 1, prices: [{ id: 'pack', price: 200 }, { id: 'box', price: 4600 }] },
  ];
  const specList = [{ specId: 's1', specValueList: [{ specValueId: 'v1', specValue: '散卖/包' }, { specValueId: 'v2', specValue: '整件/箱' }] }];
  const skuArray = [
    { skuId: 'pack', price: 200, specInfo: [{ specId: 's1', specValueId: 'v1' }] },
    { skuId: 'box', price: 4600, specInfo: [{ specId: 's1', specValueId: 'v2' }] },
  ];
  const rows = JSON.parse(JSON.stringify(ctx.__buildSkuTierRows(tiers, skuArray, specList, 'pack', 1, 'per_sku')));
  assert.equal(rows.length, 2);
  assert.equal(rows[0].specLabel, '散卖/包');
  assert.equal(rows[0].active, true);
  assert.deepEqual(rows[0].tiers.map((t) => `${t.rangeText}:${t.priceText}`), ['1-9包:2', '10包起批:1.80']);
  assert.equal(rows[1].specLabel, '整件/箱');
  assert.equal(rows[1].active, false);
  assert.deepEqual(rows[1].tiers.map((t) => `${t.rangeText}:${t.priceText}`), ['1-4箱:46', '5-9箱:42', '10箱起批:38']);
});

test('saveGoods appending newSkus to per_sku product with multiple retail/minimum=1 rows keeps rules valid', async () => {
  const { saveGoods, detailGoods } = require('../../cloudfunctions/wholesale_admin/goods');
  const store = {
    wholesale_goods: {
      g1: {
        title: '双规格商品',
        spuId: '10000001',
        categoryIds: [],
        tierPricingMode: 'per_sku',
        pricingRevision: 'rev-1',
        minSalePrice: 200,
        maxSalePrice: 4600,
        isPutOnSale: 1,
        primaryImage: 'https://example.com/a.jpg',
        images: ['https://example.com/a.jpg'],
        desc: [],
        specList: [{ specId: 'spec-1', title: '规格', specValueList: [
          { specValueId: 'v-pack', specValue: '包' },
          { specValueId: 'v-box', specValue: '箱' },
        ] }],
        skuList: [
          { skuId: 'pack', price: 200, priceInfo: [{ priceType: 1, price: 200 }], stockInfo: { stockQuantity: 10 }, specInfo: [{ specId: 'spec-1', specValueId: 'v-pack', specValue: '包' }] },
          { skuId: 'box', price: 4600, priceInfo: [{ priceType: 1, price: 4600 }], stockInfo: { stockQuantity: 5 }, specInfo: [{ specId: 'spec-1', specValueId: 'v-box', specValue: '箱' }] },
        ],
      },
    },
    wholesale_pricing_rules: {
      g1: {
        revision: 'rev-1',
        rows: [
          { role: retail, minimum: 1, prices: [{ id: 'pack', price: 200 }] },
          { role: retail, minimum: 1, prices: [{ id: 'box', price: 4600 }] },
        ],
      },
    },
    wholesale_categories: { tree: { items: [] } },
    wholesale_pricing_roles: { catalog: { roles: [] } },
    wholesale_settings: {},
  };
  const db = makeDb(store);
  const d1 = await detailGoods(db, { id: 'g1' });
  assert.equal(d1.code, 'OK');

  const added = await saveGoods(db, {
    id: 'g1',
    revision: d1.data.revision,
    value: {
      ...d1.data.value,
      newSkus: [{ name: '提', price: 1800, stock: 20 }],
    },
  });
  assert.equal(added.code, 'OK');

  const savedRows = store.wholesale_pricing_rules.g1.rows;
  const savedSkus = store.wholesale_goods.g1.skuList;
  assert.equal(validRows(savedRows, savedSkus, 'per_sku'), true);

  const d2 = await detailGoods(db, { id: 'g1' });
  const resaved = await saveGoods(db, {
    id: 'g1',
    revision: d2.data.revision,
    value: { ...d2.data.value, title: '双规格商品-更新' },
  });
  assert.equal(resaved.code, 'OK');
});
