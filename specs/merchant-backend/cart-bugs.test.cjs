const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');
const url = (contents) => 'data:text/javascript;base64,' + Buffer.from(contents).toString('base64');

async function loadCloudDb(db) {
  const tiers = url(read('services/good/sku-pricing.js'));
  const { createCloudDatabaseRequest } = await import(url(read('services/_utils/cloud-database.js')
    .replace("'../../common/product-image'", JSON.stringify(url(read('common/product-image.js'))))
    .replace("'../good/sku-pricing'", JSON.stringify(tiers))));
  return createCloudDatabaseRequest(db, async () => ({ data: [] }));
}

function createCartDb({ goods, cartDocs, failUpdateOnDocId } = {}) {
  const store = {
    wholesale_goods: structuredClone(goods || {}),
    wholesale_cart: structuredClone(cartDocs || {}),
  };

  function makeQuery(col, filter) {
    return {
      orderBy() { return makeQuery(col, filter); },
      skip(n) { return { limit(m) { return { async get() { return { data: listDocs(col, filter).slice(n, n + m) }; } }; } }; },
      limit(m) { return { async get() { return { data: listDocs(col, filter).slice(0, m) }; } }; },
    };
  }

  function listDocs(col, filter) {
    return Object.entries(store[col] || {})
      .map(([id, doc]) => ({ _id: id, ...structuredClone(doc) }))
      .filter((doc) => {
        if (!filter) return true;
        if (filter.spuId?.inValues) return filter.spuId.inValues.includes(doc.spuId);
        if (filter._id?.inValues) return filter._id.inValues.includes(doc._id);
        return true;
      });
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
          if (filter?.and || filter?.or) {
            // Simple matcher for cartProducts / product queries
            const all = listDocs(name);
            const matched = all.filter((doc) => {
              if (name !== 'wholesale_goods') return true;
              const str = JSON.stringify(filter);
              return str.includes(doc._id) || str.includes(String(doc.spuId));
            });
            return {
              orderBy() { return this; },
              skip(n) { return { limit(m) { return { async get() { return { data: matched.slice(n, n + m) }; } }; } }; },
              limit(m) { return { async get() { return { data: matched.slice(0, m) }; } }; },
            };
          }
          return makeQuery(name, filter);
        },
        doc(id) {
          return {
            async update({ data }) {
              if (failUpdateOnDocId && id === failUpdateOnDocId) {
                throw new Error('simulated write error');
              }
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

test('selectCartAll and selectCartStore skip over-stock and zero-stock items, while unselecting clears all', async () => {
  const { db, store } = createCartDb({
    goods: {
      g1: {
        _id: 'g1', spuId: '101', title: '洗洁精', storeId: '1', storeName: '德米', isPutOnSale: 1,
        skuList: [
          { skuId: 'ok', price: 3000, stockInfo: { stockQuantity: 10 } },
          { skuId: 'over', price: 3000, stockInfo: { stockQuantity: 2 } },
          { skuId: 'zero', price: 3000, stockInfo: { stockQuantity: 0 } },
        ],
      },
    },
    cartDocs: {
      c1: {
        _openid: '{openid}',
        items: [
          { spuId: '101', skuId: 'ok', storeId: '1', quantity: 2, isSelected: false },
          { spuId: '101', skuId: 'over', storeId: '1', quantity: 5, isSelected: true },
          { spuId: '101', skuId: 'zero', storeId: '1', quantity: 1, isSelected: true },
        ],
      },
    },
  });

  const api = await loadCloudDb(db);
  await api('selectCartAll', { isSelected: true });
  assert.deepEqual(store.wholesale_cart.c1.items.map((i) => i.isSelected), [true, false, false]);

  await api('selectCartStore', { storeId: '1', isSelected: false });
  assert.deepEqual(store.wholesale_cart.c1.items.map((i) => i.isSelected), [false, false, false]);

  await api('selectCartStore', { storeId: '1', isSelected: true });
  assert.deepEqual(store.wholesale_cart.c1.items.map((i) => i.isSelected), [true, false, false]);
});

test('multi-document cart merge cleans duplicate rows before updating target row', async () => {
  const { db, store } = createCartDb({
    goods: {
      g1: {
        _id: 'g1', spuId: '101', title: '洗洁精', storeId: '1', storeName: '德米', isPutOnSale: 1,
        skuList: [{ skuId: 's1', price: 3000, stockInfo: { stockQuantity: 20 } }],
      },
    },
    cartDocs: {
      c1: { _openid: '{openid}', items: [{ spuId: '101', skuId: 's1', storeId: '1', quantity: 2, isSelected: true }] },
      c2: { _openid: '{openid}', items: [{ spuId: '101', skuId: 's1', storeId: '1', quantity: 3, isSelected: true }] },
    },
    failUpdateOnDocId: 'c2',
  });

  const api = await loadCloudDb(db);
  await assert.rejects(api('addCartItem', { spuId: '101', skuId: 's1', quantity: 1 }), /simulated write error/);
  // c1 must NOT have been inflated to 6 when c2 cleanup failed
  assert.equal(store.wholesale_cart.c1.items[0].quantity, 2);
  assert.equal(store.wholesale_cart.c2.items[0].quantity, 3);
});

test('cart page marks shortageStock, blocks selecting over-stock, and blocks checkout on over-stock', async () => {
  const toasts = [];
  const navigated = [];
  const calls = [];
  let cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 3000, quantity: 2, stockQuantity: 10, isSelected: true },
          { spuId: '101', skuId: 's2', price: 4000, quantity: 5, stockQuantity: 3, isSelected: false },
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
      showToast: ({ title }) => toasts.push(title),
      setStorageSync() {},
      navigateTo: ({ url }) => navigated.push(url),
      switchTab() {},
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);

  await page.refreshData();
  const rows = page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList;
  assert.equal(rows[0].shortageStock, false);
  assert.equal(rows[1].shortageStock, true);
  // Selectable item s1 is selected, s2 is over-stock so not counted in selectable -> isAllSelected is true
  assert.equal(page.data.cartGroupData.isAllSelected, true);

  // Attempting to select over-stock item is blocked
  page.onGoodsSelect({ detail: { goods: rows[1], isSelected: true } });
  assert.equal(calls.length, 0);
  assert.match(toasts.at(-1), /库存不足/);

  // Attempting to settle when an over-stock item is selected blocks navigation with a clear message
  cartPayload.storeGoods[0].promotionGoodsList[0].goodsPromotionList[1].isSelected = true;
  await page.refreshData();
  await page.onToSettle();
  assert.equal(navigated.length, 0);
  assert.match(toasts.at(-1), /库存不足/);
});

test('cart-group changeStepper clamps to stockQuantity and shows toast', () => {
  const toasts = [];
  const events = [];
  let comp;
  runInNewContext(read('pages/cart/components/cart-group/index.js').replace(/^import .*;$/gm, ''), {
    Component(options) { comp = options; },
    Toast({ message }) { toasts.push(message); },
    wx: { navigateTo() {} },
  });
  const instance = {
    ...comp.methods,
    setData(patch) { Object.assign(this.data, patch); },
    triggerEvent(name, detail) { events.push({ name, detail }); },
    data: {},
  };

  instance.changeStepper({
    detail: { value: 12 },
    currentTarget: { dataset: { goods: { spuId: '101', skuId: 's1', stockQuantity: 5, quantity: 2 } } },
  });
  assert.equal(events[0].name, 'changequantity');
  assert.equal(events[0].detail.quantity, 5);
  assert.match(toasts[0], /最多可购买5件/);

  instance.overlimit({ detail: { type: 'plus' } });
  assert.match(toasts[1], /9999件/);
});
