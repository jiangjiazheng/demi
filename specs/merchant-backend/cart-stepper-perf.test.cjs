const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { runInNewContext } = require('node:vm');

const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');

async function createCartPage({ cartPayload, updateCartImpl, fetchImpl }) {
  const pricing = await import('../../services/good/sku-pricing.js');
  const calls = [];
  const fetchCalls = [];
  const toasts = [];
  const navigated = [];
  const badgeCounts = [];
  const loadingTitles = [];
  let page;

  runInNewContext(read('pages/cart/index.js').replace(/^import .*;$/gm, ''), {
    Page(options) { page = options; },
    Dialog: { confirm: () => Promise.resolve() },
    config: { useMock: false },
    dataSource: { mode: 'cloud', cloudEnv: 'test' },
    withRequestLoading: (fn, title) => { loadingTitles.push(title); return fn(); },
    cartItems: (data) => data.storeGoods.flatMap((s) => s.promotionGoodsList.flatMap((g) => g.goodsPromotionList)),
    cartCount: (data) => data.storeGoods.flatMap((s) => s.promotionGoodsList.flatMap((g) => g.goodsPromotionList))
      .reduce((sum, item) => sum + Number(item.quantity || 0), 0),
    fetchCartGroupData: async (params, options) => {
      fetchCalls.push({ params, options });
      if (fetchImpl) return fetchImpl(params, options);
      return { data: structuredClone(cartPayload) };
    },
    updateCart: async (op, params, options) => {
      calls.push({ op, params, options });
      if (updateCartImpl) return updateCartImpl(op, params, options);
    },
    skuTierPrice: pricing.skuTierPrice,
    skuTierProgress: pricing.skuTierProgress,
    formatTierHintText: pricing.formatTierHintText,
    setTimeout,
    clearTimeout,
    wx: {
      showToast: (t) => toasts.push(t),
      setStorageSync() {},
      navigateTo: ({ url }) => navigated.push(url),
      switchTab() {},
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.getTabBar = () => ({ setCartCount: (n) => badgeCounts.push(n), init() {} });
  return { page, calls, fetchCalls, toasts, navigated, badgeCounts, loadingTitles };
}

test('cart stepper updates optimistically, debounces rapid taps into one silent write, and skips post-save refresh', async () => {
  const tiers = [
    { minimum: 5, prices: [{ id: 's1', price: 8200 }] },
    { minimum: 1, prices: [{ id: 's1', price: 8800 }] },
  ];
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [{
          spuId: '101', skuId: 's1', productKey: 'g1', price: 8800, baseSkuPrice: 8800,
          pricingTiers: tiers, quantity: 2, stockQuantity: 20, isSelected: true,
        }],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  const { page, calls, fetchCalls, badgeCounts } = await createCartPage({ cartPayload });
  await page.refreshData();
  assert.equal(fetchCalls.length, 1);

  const item = () => page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];
  page.onQuantityChange({ detail: { goods: item(), quantity: 3 } });
  page.onQuantityChange({ detail: { goods: item(), quantity: 4 } });
  page.onQuantityChange({ detail: { goods: item(), quantity: 5 } });

  // Immediately updated locally with tier pricing unlocked at 5 units
  assert.equal(item().quantity, 5);
  assert.equal(item().price, 8200);
  assert.equal(page.data.cartGroupData.totalAmount, 41000);
  assert.equal(page.data.cartGroupData.selectedGoodsCount, 5);
  assert.equal(item().tierHintText, '已享批发价（每件省¥6）');
  assert.equal(badgeCounts.at(-1), 5);
  assert.equal(calls.length, 0);

  await new Promise((r) => setTimeout(r, 360));
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'changeCartQuantity');
  assert.equal(calls[0].params.quantity, 5);
  assert.equal(calls[0].options?.silent, true);
  // No redundant refreshData after successful save
  assert.equal(fetchCalls.length, 1);
});

test('onToSettle flushes pending debounced quantity write before navigating', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [{
          spuId: '101', skuId: 's1', price: 8800, quantity: 2, stockQuantity: 20, isSelected: true,
        }],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  const { page, calls, navigated, loadingTitles } = await createCartPage({ cartPayload });
  await page.refreshData();
  const goods = page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];
  page.onQuantityChange({ detail: { goods, quantity: 4 } });
  assert.equal(calls.length, 0);

  await page.onToSettle();
  assert.deepEqual(loadingTitles, ['结算中…']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].params.quantity, 4);
  assert.equal(navigated.length, 1);
});

test('failed silent quantity write shows toast and rolls back via silent refresh', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [{
          spuId: '101', skuId: 's1', price: 8800, quantity: 2, stockQuantity: 20, isSelected: true,
        }],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  const { page, fetchCalls, toasts } = await createCartPage({
    cartPayload,
    updateCartImpl: async () => { throw new Error('网络异常'); },
  });
  await page.refreshData();
  const goods = page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];
  page.onQuantityChange({ detail: { goods, quantity: 4 } });
  assert.equal(page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0].quantity, 4);

  await page.flushPendingQuantityWrites();
  assert.equal(toasts[0]?.title, '网络异常');
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[1].options?.silent, true);
  assert.equal(page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0].quantity, 2);
});

test('cart item, store, and all selection update optimistically with one silent write and no post-save refresh', async () => {
  const tiers = [
    { minimum: 5, prices: [{ id: 's1', price: 8200 }, { id: 's2', price: 8200 }] },
    { minimum: 1, prices: [{ id: 's1', price: 8800 }, { id: 's2', price: 8800 }] },
  ];
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', productKey: 'g1', price: 8200, baseSkuPrice: 8800, pricingTiers: tiers, quantity: 3, stockQuantity: 10, isSelected: true },
          { spuId: '101', skuId: 's2', productKey: 'g1', price: 8200, baseSkuPrice: 8800, pricingTiers: tiers, quantity: 2, stockQuantity: 10, isSelected: true },
          { spuId: '102', skuId: 's3', productKey: 'g2', price: 5000, quantity: 5, stockQuantity: 2, isSelected: false },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  const { page, calls, fetchCalls } = await createCartPage({ cartPayload });
  await page.refreshData();
  assert.equal(fetchCalls.length, 1);

  const items = () => page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList;
  const store = () => page.data.cartGroupData.storeGoods[0];

  // Unchecking s2 drops combined qty from 5 -> 3, reverting s1 price to ¥88 immediately
  const toggleOne = page.onGoodsSelect({ detail: { goods: items()[1], isSelected: false } });
  assert.equal(items()[1].isSelected, false);
  assert.equal(items()[0].price, 8800);
  assert.equal(page.data.cartGroupData.totalAmount, 26400);
  assert.equal(page.data.cartGroupData.isAllSelected, false);
  await toggleOne;
  assert.equal(calls.length, 1);
  assert.equal(calls[0].op, 'selectCartItem');
  assert.equal(calls[0].options?.silent, true);
  assert.equal(fetchCalls.length, 1);

  // Select all selects only valid in-stock items (skips s3 shortageStock)
  const toggleAll = page.onSelectAll({ detail: { isAllSelected: false } });
  assert.equal(items()[0].isSelected, true);
  assert.equal(items()[1].isSelected, true);
  assert.equal(items()[2].isSelected, false);
  assert.equal(items()[0].price, 8200);
  assert.equal(page.data.cartGroupData.totalAmount, 41000);
  await toggleAll;
  assert.equal(calls.length, 2);
  assert.equal(calls[1].op, 'selectCartAll');
  assert.equal(calls[1].options?.silent, true);
  assert.equal(fetchCalls.length, 1);

  // Store uncheck clears selection silently with no refresh
  const toggleStore = page.onStoreSelect({ detail: { store: store(), isSelected: false } });
  assert.equal(store().isSelected, false);
  assert.equal(page.data.cartGroupData.totalAmount, 0);
  await toggleStore;
  assert.equal(calls.length, 3);
  assert.equal(calls[2].op, 'selectCartStore');
  assert.equal(calls[2].options?.silent, true);
  assert.equal(fetchCalls.length, 1);
});

test('failed silent selection rolls back via silent refresh and shows toast', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 8800, quantity: 2, stockQuantity: 10, isSelected: true },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  const { page, fetchCalls, toasts } = await createCartPage({
    cartPayload,
    updateCartImpl: async () => { throw new Error('保存失败'); },
  });
  await page.refreshData();
  const goods = page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];
  await page.onGoodsSelect({ detail: { goods, isSelected: false } });
  assert.equal(toasts[0]?.title, '保存失败');
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[1].options?.silent, true);
  assert.equal(page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0].isSelected, true);
});

test('onToSettle aborts navigation when flushed write fails and blocks concurrent double-taps', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 8800, quantity: 2, stockQuantity: 20, isSelected: true },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  let releaseWrite;
  const { page, navigated, toasts, calls } = await createCartPage({
    cartPayload,
    updateCartImpl: async () => new Promise((_, reject) => {
      releaseWrite = () => reject(new Error('库存不足'));
    }),
  });
  await page.refreshData();
  const goods = page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];
  page.onQuantityChange({ detail: { goods, quantity: 5 } });

  const first = page.onToSettle();
  const second = page.onToSettle();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.length, 1);
  releaseWrite();
  await Promise.all([first, second]);

  assert.equal(navigated.length, 0);
  assert.equal(toasts.at(-1)?.title, '库存不足');
  assert.equal(page.settling, false);
});

test('newer queued quantity tap survives an earlier failed in-flight write without rolling back UI', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 8800, quantity: 1, stockQuantity: 20, isSelected: true },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  let failFirst;
  let attempt = 0;
  const { page, fetchCalls, calls } = await createCartPage({
    cartPayload,
    updateCartImpl: async (op, params) => {
      attempt += 1;
      if (attempt === 1) {
        return new Promise((_, reject) => {
          failFirst = () => reject(new Error('临时超时'));
        });
      }
      return { ok: true, quantity: params.quantity };
    },
  });
  await page.refreshData();
  const item = () => page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];

  page.onQuantityChange({ detail: { goods: item(), quantity: 2 } });
  const current = item();
  const key = current.extKey || JSON.stringify([current.spuId, current.skuId]);
  const firstPayload = page.quantityPayloads().get(key);
  page.dispatchQuantityWrite(key, firstPayload);

  // User taps + again while qty=2 is in flight
  page.onQuantityChange({ detail: { goods: item(), quantity: 3 } });
  assert.equal(item().quantity, 3);
  await Promise.resolve();
  failFirst();
  await page.cartChange;
  // Earlier failure must NOT roll back UI over newer queued qty=3
  assert.equal(item().quantity, 3);
  assert.equal(fetchCalls.length, 1);

  await page.flushPendingQuantityWrites();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].params.quantity, 3);
  assert.equal(item().quantity, 3);
});

test('refreshData waits for in-flight cartChange write before calling fetchCartGroupData', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 8800, quantity: 2, stockQuantity: 20, isSelected: true },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  const events = [];
  let finishWrite;
  const { page } = await createCartPage({
    cartPayload,
    updateCartImpl: async () => new Promise((resolve) => {
      events.push('write:start');
      finishWrite = () => {
        events.push('write:end');
        resolve();
      };
    }),
    fetchImpl: async () => {
      events.push('fetch');
      return { data: structuredClone(cartPayload) };
    },
  });
  await page.refreshData();
  events.length = 0;

  const goods = page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];
  page.onQuantityChange({ detail: { goods, quantity: 4 } });
  page.flushPendingQuantityWrites();
  await new Promise((r) => setTimeout(r, 10));

  const refreshing = page.refreshData();
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(events, ['write:start']);

  finishWrite();
  await refreshing;
  assert.deepEqual(events, ['write:start', 'write:end', 'fetch']);
});

test('onShow loads normally on first open and refreshes silently when cartGroupData already exists', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 8800, quantity: 2, stockQuantity: 10, isSelected: true },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  const { page, fetchCalls } = await createCartPage({ cartPayload });
  page.onShow();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetchCalls.length, 1);
  assert.equal(fetchCalls[0].options?.silent, false);

  page.onShow();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(fetchCalls.length, 2);
  assert.equal(fetchCalls[1].options?.silent, true);
});

test('silent onShow refresh failure keeps existing cartGroupData and shows toast', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 8800, quantity: 2, stockQuantity: 10, isSelected: true },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  let shouldFail = false;
  const { page, toasts } = await createCartPage({
    cartPayload,
    fetchImpl: async () => {
      if (shouldFail) throw new Error('网络抖动');
      return { data: structuredClone(cartPayload) };
    },
  });
  await page.refreshData();
  shouldFail = true;
  page.onShow();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(toasts[0]?.title, '网络抖动');
  assert.equal(page.data.cartLoadError, false);
  assert.equal(page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0].quantity, 2);
});

test('in-flight silent onShow refresh does not overwrite optimistic quantity or selection edit', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 8800, quantity: 2, stockQuantity: 10, isSelected: true },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  let resolveSecond;
  let count = 0;
  const { page } = await createCartPage({
    cartPayload,
    fetchImpl: () => {
      count += 1;
      if (count === 1) return Promise.resolve({ data: structuredClone(cartPayload) });
      return new Promise((resolve) => { resolveSecond = resolve; });
    },
  });
  await page.refreshData();
  page.onShow();
  await new Promise((r) => setTimeout(r, 0));

  const goods = page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];
  page.onQuantityChange({ detail: { goods, quantity: 5 } });
  resolveSecond({ data: structuredClone(cartPayload) });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0].quantity, 5);
});

test('onToSettle blocks navigation after >300ms offline write+refresh failure and syncs once back online', async () => {
  const cartPayload = {
    storeGoods: [{
      storeId: '1',
      storeName: '德米',
      promotionGoodsList: [{
        promotionCode: 'EMPTY_PROMOTION',
        goodsPromotionList: [
          { spuId: '101', skuId: 's1', price: 8800, quantity: 1, stockQuantity: 10, isSelected: true },
        ],
      }],
      shortageGoodsList: [],
    }],
    invalidGoodItems: [],
  };
  let offline = false;
  const { page, navigated, toasts } = await createCartPage({
    cartPayload,
    fetchImpl: async () => {
      if (offline) throw new Error('network offline');
      return { data: structuredClone(cartPayload) };
    },
    updateCartImpl: async () => {
      if (offline) throw new Error('network offline');
    },
  });
  await page.refreshData();

  offline = true;
  const goods = page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0];
  page.onQuantityChange({ detail: { goods, quantity: 2 } });
  // Wait past the 300ms debounce so the write and rollback refresh both fail offline
  await new Promise((r) => setTimeout(r, 360));
  assert.equal(page.cartSyncDirty, true);
  assert.equal(page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0].quantity, 2);

  // Tapping settle while still offline must NOT navigate
  await page.onToSettle();
  assert.equal(navigated.length, 0);
  assert.equal(toasts.at(-1)?.title, 'network offline');
  assert.equal(page.cartSyncDirty, true);

  // Once back online, tapping settle syncs real server quantity (1) and asks user to confirm before navigating
  offline = false;
  await page.onToSettle();
  assert.equal(navigated.length, 0);
  assert.equal(page.cartSyncDirty, false);
  assert.equal(page.data.cartGroupData.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0].quantity, 1);
  assert.equal(toasts.at(-1)?.title, '购物车数据已同步，请核对后重新结算');

  // Next settle tap succeeds cleanly
  await page.onToSettle();
  assert.equal(navigated.length, 1);
});
