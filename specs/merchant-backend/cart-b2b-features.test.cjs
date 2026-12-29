const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');
const url = (contents) => 'data:text/javascript;base64,' + Buffer.from(contents).toString('base64');

async function loadPricing() {
  return import(url(read('services/good/sku-pricing.js')));
}

async function loadCloudDb(db, quoteFn = async () => ({ data: [] })) {
  const tiers = url(read('services/good/sku-pricing.js'));
  const { createCloudDatabaseRequest } = await import(url(read('services/_utils/cloud-database.js')
    .replace("'../../common/product-image'", JSON.stringify(url(read('common/product-image.js'))))
    .replace("'../good/sku-pricing'", JSON.stringify(tiers))));
  return createCloudDatabaseRequest(db, quoteFn);
}

function createCartDb({ goods, cartDocs } = {}) {
  const store = {
    wholesale_goods: structuredClone(goods || {}),
    wholesale_cart: structuredClone(cartDocs || {}),
  };

  function listDocs(col) {
    return Object.entries(store[col] || {}).map(([id, doc]) => ({ _id: id, ...structuredClone(doc) }));
  }

  function makeQuery(docs) {
    return {
      orderBy() { return makeQuery(docs); },
      skip(n) { return { limit(m) { return { async get() { return { data: docs.slice(n, n + m) }; } }; } }; },
      limit(m) { return { async get() { return { data: docs.slice(0, m) }; } }; },
    };
  }

  const db = {
    serverDate: () => new Date(1700000000000),
    command: {
      in: (inValues) => ({ inValues }),
      nin: (ninValues) => ({ ninValues }),
      or: (clauses) => ({ or: clauses }),
      and: (clauses) => ({ and: clauses }),
      set: (value) => ({ $set: value }),
    },
    collection(name) {
      store[name] ??= {};
      return {
        where(filter) {
          const all = listDocs(name);
          const str = JSON.stringify(filter || {});
          const matched = name === 'wholesale_goods'
            ? all.filter((doc) => str.includes(doc._id) || str.includes(String(doc.spuId)))
            : all;
          return makeQuery(matched);
        },
        doc(id) {
          return {
            async update({ data }) {
              const current = store[name][id];
              if (!current) return { stats: { updated: 0 } };
              for (const [k, v] of Object.entries(data)) {
                current[k] = v && typeof v === 'object' && '$set' in v ? structuredClone(v.$set) : structuredClone(v);
              }
              return { stats: { updated: 1 } };
            },
          };
        },
      };
    },
  };
  return { db, store };
}

test('skuTierProgress computes next tier gap, max tier reached, and non-discounted SKU', async () => {
  const { skuTierProgress } = await loadPricing();
  const tiers = [
    { minimum: 10, prices: [{ id: 's60', price: 5000 }, { id: 's25', price: 2500 }] },
    { minimum: 5, prices: [{ id: 's60', price: 5500 }, { id: 's25', price: 2500 }] },
    { minimum: 1, prices: [{ id: 's60', price: 6000 }, { id: 's25', price: 2500 }] },
  ];

  assert.deepEqual(skuTierProgress(tiers, 's60', 0), {
    status: 'next', currentQuantity: 0, nextMinimum: 5, needMore: 5, nextPrice: 5500, savePerUnit: 500,
  });
  assert.deepEqual(skuTierProgress(tiers, 's60', 3), {
    status: 'next', currentQuantity: 3, nextMinimum: 5, needMore: 2, nextPrice: 5500, savePerUnit: 500,
  });
  assert.deepEqual(skuTierProgress(tiers, 's60', 6), {
    status: 'next', currentQuantity: 6, nextMinimum: 10, needMore: 4, nextPrice: 5000, savePerUnit: 500,
  });
  assert.deepEqual(skuTierProgress(tiers, 's60', 10), {
    status: 'max', currentQuantity: 10, savePerUnit: 1000,
  });
  assert.equal(skuTierProgress(tiers, 's25', 3), null);
});

test('cart exposes tierHintText and availableSkus, and supports deleteCartItems and switchCartSku', async () => {
  const { db, store } = createCartDb({
    goods: {
      g1: {
        _id: 'g1', spuId: '101', title: '亮树洗洁精', storeId: '1', storeName: '德米', isPutOnSale: 1,
        pricingRevision: 'rev1',
        specList: [{ specId: 'sp1', title: '配方', specValueList: [
          { specValueId: 'v60', specValue: '60元款' },
          { specValueId: 'v50', specValue: '50元款' },
          { specValueId: 'v25', specValue: '25元款' },
        ] }],
        skuList: [
          { skuId: 's60', price: 6000, stockInfo: { stockQuantity: 20 }, specInfo: [{ specId: 'sp1', specValueId: 'v60' }] },
          { skuId: 's50', price: 5000, stockInfo: { stockQuantity: 5 }, specInfo: [{ specId: 'sp1', specValueId: 'v50' }] },
          { skuId: 's25', price: 2500, stockInfo: { stockQuantity: 20 }, specInfo: [{ specId: 'sp1', specValueId: 'v25' }] },
        ],
      },
    },
    cartDocs: {
      c1: { _openid: '{openid}', items: [{ spuId: '101', skuId: 's60', storeId: '1', quantity: 3, isSelected: true }] },
      c2: { _openid: '{openid}', items: [{ spuId: '101', skuId: 's25', storeId: '1', quantity: 1, isSelected: true }] },
    },
  });

  const api = await loadCloudDb(db, async () => ({
    data: [{
      id: 'g1',
      revision: 'rev1',
      tiers: [
        { minimum: 5, prices: [{ id: 's60', price: 5500 }, { id: 's50', price: 4500 }, { id: 's25', price: 2500 }] },
        { minimum: 1, prices: [{ id: 's60', price: 6000 }, { id: 's50', price: 5000 }, { id: 's25', price: 2500 }] },
      ],
    }],
  }));

  const cartData = (await api('fetchCartGroupData')).data;
  const rows = cartData.storeGoods[0].promotionGoodsList[0].goodsPromotionList;
  assert.equal(rows[0].tierHintText, '已选4件，再买1件享¥55/件（省¥5）');
  assert.equal(rows[1].tierHintText, '');
  assert.equal(rows[0].availableSkus.length, 3);
  assert.equal(rows[0].availableSkus[1].specs, '50元款');

  // Switch s60 (qty 3) to s50 (stock 5) succeeds
  await api('switchCartSku', { spuId: '101', oldSkuId: 's60', newSkuId: 's50' });
  assert.equal(store.wholesale_cart.c1.items[0].skuId, 's50');
  assert.equal(store.wholesale_cart.c1.items[0].quantity, 3);

  // Add s60 (qty 3) and try switching s60 -> s50 (merged qty 6 > stock 5) rejects
  await api('addCartItem', { spuId: '101', skuId: 's60', quantity: 3 });
  await assert.rejects(api('switchCartSku', { spuId: '101', oldSkuId: 's60', newSkuId: 's50' }), /目标规格库存不足/);

  // Batch delete across multiple docs
  await api('deleteCartItems', { items: [{ spuId: '101', skuId: 's50' }, { spuId: '101', skuId: 's25' }] });
  const remaining = [...store.wholesale_cart.c1.items, ...store.wholesale_cart.c2.items];
  assert.deepEqual(remaining.map((i) => i.skuId), ['s60']);
});

test('cart page manage mode isolates manage selection from checkout selection and dispatches batch delete & SKU switch', async () => {
  const calls = [];
  const navigated = [];
  let cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 3000, quantity: 2, stockQuantity: 10, isSelected: true },
          { spuId: '101', skuId: 's2', price: 4000, quantity: 1, stockQuantity: 0, isSelected: false },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };

  let page;
  runInNewContext(read('pages/cart/index.js').replace(/^import .*;$/gm, ''), {
    Page(options) { page = options; },
    Dialog: { confirm: () => Promise.resolve() },
    config: { useMock: false },
    dataSource: { mode: 'cloud', cloudEnv: 'test' },
    withRequestLoading: (fn) => fn(),
    cartItems: (data) => data.storeGoods.flatMap((s) => s.promotionGoodsList.flatMap((g) => g.goodsPromotionList)),
    fetchCartGroupData: async () => ({ data: structuredClone(cartPayload) }),
    updateCart: async (op, params) => { calls.push({ op, params }); },
    wx: {
      showToast() {},
      setStorageSync() {},
      navigateTo: ({ url }) => navigated.push(url),
      switchTab() {},
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);

  await page.refreshData();
  page.onToggleManage();
  assert.equal(page.data.managing, true);

  // Selecting in manage mode must NOT call updateCart
  page.onSelectAll({ detail: { isAllSelected: false } });
  assert.equal(calls.length, 0);
  assert.equal(page.data.manageCount, 2);
  assert.equal(page.data.manageAllSelected, true);

  await page.onBatchDelete();
  assert.equal(calls[0].op, 'deleteCartItems');
  assert.equal(calls[0].params.items.length, 2);
  assert.equal(page.data.managing, false);

  await page.onSwitchSku({ detail: { spuId: '101', oldSkuId: 's1', newSkuId: 's3' } });
  assert.equal(calls[1].op, 'switchCartSku');
  assert.deepEqual(structuredClone(calls[1].params), { spuId: '101', oldSkuId: 's1', newSkuId: 's3' });

  // goCollect without promotionId does not navigate to hardcoded '123'
  page.goCollect({ detail: {} });
  assert.equal(navigated.length, 0);
});

test('skuTierProgress coerces numeric tier ids when comparing against string skuId', async () => {
  const { skuTierProgress } = await loadPricing();
  const tiers = [
    { minimum: 5, prices: [{ id: 101, price: 800 }] },
    { minimum: 1, prices: [{ id: 101, price: 1000 }] },
  ];
  assert.deepEqual(skuTierProgress(tiers, '101', 2), {
    status: 'next', currentQuantity: 2, nextMinimum: 5, needMore: 3, nextPrice: 800, savePerUnit: 200,
  });
});
