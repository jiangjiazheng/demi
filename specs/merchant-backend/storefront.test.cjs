const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');

function loadPage(file, dependencies) {
  let page;
  runInNewContext(read(file).replace(/^import .*;$/gm, ''), {
    Page(options) { page = options; },
    wx: { showToast() {} },
    ...dependencies,
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  return page;
}

test('category filters use applied cents, ignore stale requests and retry a failed page', async () => {
  const requests = [];
  const parsePriceRange = runInNewContext(read('services/good/price-filter.js').replace('export ', '') + '\nparsePriceRange;');
  const page = loadPage('pages/goods/list/index.js', {
    parsePriceRange,
    Toast() {},
    fetchGoodsList(params) {
      return new Promise((resolve, reject) => requests.push({ params, resolve, reject }));
    },
  });
  page.onLoad({ categoryId: 'tableware' });
  page.setData({ minVal: '0.29', maxVal: '2.70' });
  page.confirm();
  page.handleFilterChange({ detail: { layout: 0, overall: 0, sorts: 'desc' } });
  assert.equal(requests[2].params.categoryId, 'tableware');
  assert.equal(requests[2].params.sort, 1);
  assert.equal(requests[2].params.sortType, 1);
  assert.equal(requests[2].params.minPrice, 29);
  assert.equal(requests[2].params.maxPrice, 270);
  requests[2].resolve({ spuList: ['current'], totalCount: 2 });
  requests[1].resolve({ spuList: ['stale filter'], totalCount: 1 });
  requests[0].resolve({ spuList: ['stale initial'], totalCount: 1 });
  await new Promise(setImmediate);
  assert.deepEqual(page.data.goodsList, ['current']);

  page.onReachBottom();
  requests[3].reject(new Error('offline'));
  await new Promise(setImmediate);
  assert.equal(page.data.loadMoreStatus, 3);
  assert.equal(page.pageNum, 1);
  page.onRetry();
  assert.equal(requests[4].params.pageNum, 2);
  requests[4].resolve({ spuList: ['second'], totalCount: 2 });
  await new Promise(setImmediate);
  assert.deepEqual(page.data.goodsList, ['current', 'second']);
  assert.equal(page.data.loadMoreStatus, 2);
});

test('order tab switch preserves the current result and displays unpaid offline orders as payable', async () => {
  const requests = [];
  const groupOrderGoodsByStore = runInNewContext(read('pages/order/store-groups.js').replace('export ', '') + '\ngroupOrderGoodsByStore;');
  const formatEtaDisplay = (v) => String(v || '').trim();
  const page = loadPage('pages/order/order-list/index.js', {
    groupOrderGoodsByStore,
    formatEtaDisplay,
    OrderStatus: { PENDING_PAYMENT: 5, PENDING_DELIVERY: 10, PENDING_RECEIPT: 40, COMPLETE: 50 },
    fetchOrdersCount: async () => ({ data: [] }),
    fetchOrders({ parameter }) {
      return new Promise((resolve) => requests.push({ parameter, resolve }));
    },
  });
  const old = page.refreshList(50);
  const current = page.refreshList(10);
  requests[1].resolve({ data: { totalCount: 1, orders: [
    { orderNo: '2026121200000001', paymentMethod: 'offline', payStatus: 0, paymentAmount: 1299 },
  ] } });
  await current;
  requests[0].resolve({ data: { totalCount: 1, orders: [{ orderNo: 'old' }] } });
  await old;
  assert.equal(page.data.curTab, 10);
  assert.equal(page.data.orderList[0].orderNo, '2026121200000001');
  assert.equal(page.data.orderList[0].amountLabel, '应付');
  assert.equal(page.data.orderList[0].amount, 1299);
  assert.equal(page.data.listLoading, 2);
});

test('only Liangshu packaging uses the bundled image, with the same mapping in merchant Web', () => {
  const map = runInNewContext(read('common/product-image.js').replace('export ', '') + '\ndisplayProductImage;');
  const path = '/assets/products/liangshu-lemon-20kg.jpg';
  const original = 'https://raw.giteeusercontent.com/jiangjiazheng/demi-mini-program/raw/master/洗洁精包装.png';
  assert.equal(map(encodeURI(original) + '?signature=sample'), path);
  assert.equal(map(original, './assets/packaging.hash.jpg'), './assets/packaging.hash.jpg');
  assert.equal(map(original.replace('master/', 'other/')), original.replace('master/', 'other/'));
  assert.ok(readFileSync(resolve(__dirname, '../..', '.' + path)).length < 200 * 1024);
});

test('foreground requests share a masking spinner and clear it on success or failure', async () => {
  const events = [];
  const withLoading = runInNewContext(
    read('services/_utils/request-loading.js').replace('export ', '') + '\nwithRequestLoading;',
    { wx: { showLoading: (options) => events.push(options.mask), hideLoading: () => events.push('hide') } },
  );
  let finish;
  const first = withLoading(() => new Promise((resolve) => { finish = resolve; }));
  await assert.rejects(withLoading(() => { throw new Error('offline'); }), /offline/);
  assert.deepEqual(events, [true]);
  finish('ok');
  assert.equal(await first, 'ok');
  assert.deepEqual(events, [true, 'hide']);
  await assert.rejects(withLoading(async () => { throw new Error('retry failed'); }), /retry failed/);
  assert.deepEqual(events, [true, 'hide', true, 'hide']);
});
