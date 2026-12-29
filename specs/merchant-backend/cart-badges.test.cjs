const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');

const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');
const url = (contents) => 'data:text/javascript;base64,' + Buffer.from(contents).toString('base64');

async function loadCartModule() {
  const source = read('services/cart/cart.js')
    .replace("'../_utils/request'", JSON.stringify(url('export async function request() { throw new Error("unexpected request"); } export async function requestSilent() { throw new Error("unexpected request"); }')))
    .replace("'../../config/index'", JSON.stringify(url('export const config = { useMock: false };')));
  return import(url(source));
}

async function loadTabBarComponent({ route = 'pages/home/home', fetchCartGroupData }) {
  const dataSource = read('custom-tab-bar/data.js');
  const cartMock = url(`
    export function cartCount(data) {
      if (!data || !Array.isArray(data.storeGoods)) return 0;
      return data.storeGoods
        .flatMap((store) => store.promotionGoodsList.flatMap((group) => group.goodsPromotionList))
        .reduce((sum, row) => sum + Math.max(0, Number(row.quantity) || 0), 0);
    }
    export function fetchCartGroupData(params) {
      return globalThis.__testFetchCartGroupData(params);
    }
  `);
  let definition;
  globalThis.__testFetchCartGroupData = fetchCartGroupData;
  globalThis.Component = (def) => { definition = def; };
  globalThis.getCurrentPages = () => [{ route }];
  globalThis.wx = { switchTab() {} };
  try {
    const source = `${read('custom-tab-bar/index.js')}\n// test-seq=${(loadTabBarComponent.seq = (loadTabBarComponent.seq || 0) + 1)}`
      .replace("'./data'", JSON.stringify(url(dataSource)))
      .replace("'../services/cart/cart'", JSON.stringify(cartMock));
    await import(url(source));
  } finally {
    delete globalThis.Component;
  }
  const instance = {
    data: structuredClone(definition.data),
    setData(patch) {
      Object.assign(this.data, patch);
    },
  };
  for (const [name, fn] of Object.entries(definition.methods)) {
    instance[name] = fn.bind(instance);
  }
  return instance;
}

test('buy-bar cart badge renders single-line without internal whitespace and caps at 99+', () => {
  const wxml = read('pages/goods/details/components/buy-bar/index.wxml');
  const match = wxml.match(/<view(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\sclass="tag-cart-num"(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>([\s\S]*?)<\/view>/);
  assert.ok(match, 'expected .tag-cart-num element in buy-bar/index.wxml');
  assert.equal(match[1], "{{shopCartNum > 99 ? '99+' : shopCartNum}}");
  assert.doesNotMatch(match[1], /\n/);

  const wxss = read('pages/goods/details/components/buy-bar/index.wxss');
  assert.match(wxss, /\.operate-icon-wrap\s*\{[\s\S]*position:\s*relative/);
  assert.match(wxss, /\.tag-cart-num\s*\{[\s\S]*height:\s*28rpx/);
  assert.match(wxss, /\.tag-cart-num\s*\{[\s\S]*box-sizing:\s*border-box/);
});

test('custom-tab-bar configures cart badge only on cart tab and caps at 99+', async () => {
  const { default: tabs } = await import(url(read('custom-tab-bar/data.js')));
  const badged = tabs.filter((item) => item.showCartBadge);
  assert.equal(badged.length, 1);
  assert.equal(badged[0].url, 'pages/cart/index');

  const wxml = read('custom-tab-bar/index.wxml');
  const match = wxml.match(/<view(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?\sclass="tab-cart-badge"(?:\s+(?:[^>"']|"[^"]*"|'[^']*')*)?>([\s\S]*?)<\/view>/);
  assert.ok(match, 'expected .tab-cart-badge element in custom-tab-bar/index.wxml');
  assert.equal(match[1], "{{cartCount > 99 ? '99+' : cartCount}}");
  assert.doesNotMatch(match[1], /\n/);
});

test('cartCount sums valid quantities across stores and ignores invalid input', async () => {
  const { cartCount } = await loadCartModule();
  assert.equal(cartCount(null), 0);
  assert.equal(cartCount({}), 0);
  assert.equal(cartCount({
    storeGoods: [
      {
        promotionGoodsList: [
          { goodsPromotionList: [{ quantity: 3 }, { quantity: '6' }, { quantity: -2 }] },
        ],
      },
      {
        promotionGoodsList: [
          { goodsPromotionList: [{ quantity: 4 }, { quantity: NaN }] },
        ],
      },
    ],
  }), 13);
});

test('custom-tab-bar init skips duplicate fetch on cart page and refreshes on other tabs', async () => {
  let calls = [];
  const onCart = await loadTabBarComponent({
    route: 'pages/cart/index',
    fetchCartGroupData(params) {
      calls.push(params);
      return Promise.resolve({ data: { storeGoods: [] } });
    },
  });
  onCart.init();
  assert.equal(onCart.data.active, 2);
  assert.equal(calls.length, 0);

  const onHome = await loadTabBarComponent({
    route: 'pages/home/home',
    fetchCartGroupData(params) {
      calls.push(params);
      return Promise.resolve({
        data: {
          storeGoods: [{ promotionGoodsList: [{ goodsPromotionList: [{ quantity: 9 }] }] }],
        },
      });
    },
  });
  onHome.init();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(onHome.data.active, 0);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { previewPrices: false });
  assert.equal(onHome.data.cartCount, 9);
  delete globalThis.__testFetchCartGroupData;
});

test('custom-tab-bar stale refreshCartCount does not overwrite newer setCartCount', async () => {
  let resolveFetch;
  const tabBar = await loadTabBarComponent({
    route: 'pages/home/home',
    fetchCartGroupData() {
      return new Promise((resolve) => { resolveFetch = resolve; });
    },
  });
  const refreshPromise = tabBar.refreshCartCount();
  tabBar.setCartCount(3);
  assert.equal(tabBar.data.cartCount, 3);

  resolveFetch({
    data: {
      storeGoods: [{ promotionGoodsList: [{ goodsPromotionList: [{ quantity: 9 }] }] }],
    },
  });
  await refreshPromise;
  assert.equal(tabBar.data.cartCount, 3);

  tabBar.setCartCount(-5);
  assert.equal(tabBar.data.cartCount, 0);
  delete globalThis.__testFetchCartGroupData;
});
