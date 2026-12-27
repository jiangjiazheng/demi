const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');
const url = (contents) => 'data:text/javascript;base64,' + Buffer.from(contents).toString('base64');

const loadCloudDatabase = () => import(url(read('services/_utils/cloud-database.js')
  .replace("'../../common/product-image'", JSON.stringify(url(read('common/product-image.js'))))
  .replace("'../good/sku-pricing'", JSON.stringify(url(read('services/good/sku-pricing.js'))))));

test('brand name is unified as 德米优供 across storefront config and UI', () => {
  const appJson = JSON.parse(read('app.json'));
  assert.equal(appJson.window.navigationBarTitleText, '德米优供');
  assert.equal(appJson.tabBar.selectedColor, '#134E7A');

  const homeJson = JSON.parse(read('pages/home/home.json'));
  assert.equal(homeJson.navigationBarTitleText, '德米优供');
  assert.equal(homeJson.navigationBarBackgroundColor, '#134E7A');
  assert.equal(homeJson.navigationBarTextStyle, 'white');

  assert.match(read('pages/home/home.wxml'), /德米优供/);
  assert.match(read('pages/order/store-groups.js'), /德米优供/);
  assert.match(read('pages/usercenter/components/user-center-card/index.wxml'), /德米优供/);
  assert.doesNotMatch(read('pages/goods/details/components/buy-bar/index.wxml'), /立即购买/);
  assert.match(read('pages/goods/details/components/buy-bar/index.wxml'), /立即订货/);
});

test('details buildDisplayTiers formats ranges and highlights active tier by buyNum', () => {
  const source = read('pages/goods/details/index.js')
    .replace(/^import[\s\S]*?;$/gm, '')
    .replace('Page({', 'globalThis.__page = ({');
  const ctx = {
    cdnBase: 'https://example.com',
    skuTierPrice: () => undefined,
    console,
  };
  runInNewContext(`${source}\nglobalThis.__buildDisplayTiers = buildDisplayTiers; globalThis.__formatPointsHint = formatPointsHint;`, ctx);

  const tiers = [
    { minimum: 10, prices: [{ id: 's1', price: 2800 }] },
    { minimum: 5, prices: [{ id: 's1', price: 3000 }] },
    { minimum: 1, prices: [{ id: 's1', price: 3500 }] },
  ];
  const at5 = ctx.__buildDisplayTiers(tiers, 's1', 5);
  assert.deepEqual(
    JSON.parse(JSON.stringify(at5.map(({ rangeText, priceText, active }) => ({ rangeText, priceText, active })))),
    [
      { rangeText: '1-4件', priceText: '35', active: false },
      { rangeText: '5-9件', priceText: '30', active: true },
      { rangeText: '10件起批', priceText: '28', active: false },
    ],
  );
  assert.equal(ctx.__buildDisplayTiers([{ minimum: 1, prices: [{ id: 's1', price: 3500 }] }], 's1', 1).length, 0);
  assert.equal(ctx.__formatPointsHint([{ skuId: 's1', pointsPerUnit: 10 }, { skuId: 's2', pointsPerUnit: 30 }], 's2'), '买 1 件赠 30 积分（完成后发放）');
  assert.equal(ctx.__formatPointsHint([{ skuId: 's1', pointsPerUnit: 10 }, { skuId: 's2', pointsPerUnit: 30 }], undefined), '买 1 件赠 10~30 积分（按规格，完成后发放）');
});

test('cloud-database card() emits specTag and pointsHint while preserving existing fields', async () => {
  const { createCloudDatabaseRequest } = await loadCloudDatabase();

  const rows = [
    {
      _id: 'g1',
      spuId: '101',
      title: '亮树柠檬洗洁精',
      primaryImage: 'https://example.com/1.png',
      minSalePrice: 3500,
      maxLinePrice: 4000,
      specList: [{ specValueList: [{ specValue: '20kg/桶' }] }],
      skuList: [{ skuId: 's1', pointsPerUnit: 10 }, { skuId: 's2', pointsPerUnit: 30 }],
      spuTagList: [],
    },
    {
      _id: 'g2',
      spuId: '102',
      title: '无规格零积分商品',
      primaryImage: 'https://example.com/2.png',
      minSalePrice: 1200,
      skuList: [{ skuId: 's3' }],
    },
  ];
  const queryObj = {
    orderBy: () => queryObj,
    skip: () => ({
      limit: () => ({
        async get() { return { data: rows }; },
      }),
    }),
  };
  const db = {
    command: {
      nin: () => ({}),
      and: () => ({}),
      or: () => ({}),
      in: () => ({}),
      exists: () => ({}),
    },
    collection: () => ({
      where: () => queryObj,
    }),
  };
  const req = createCloudDatabaseRequest(db, async () => ({ data: [] }));
  const list = await req('fetchGoodsList', 1, 20);
  assert.equal(list[0].specTag, '20kg/桶');
  assert.equal(list[0].pointsHint, '赠30积分');
  assert.equal(list[0].spuId, '101');
  assert.equal(list[0].price, 3500);
  assert.equal(list[1].specTag, '');
  assert.equal(list[1].pointsHint, '');
});

test('order detail and list separate fulfillment from partial returns, including historical labels', async () => {
  const { createCloudDatabaseRequest } = await loadCloudDatabase();
  const orders = [
    { orderNo: '1', orderStatus: '50', orderStatusName: '部分退货' },
    { orderNo: '2', orderStatus: 50, orderStatusName: '订单完成', merchantPartialReturnedAt: 123 },
    { orderNo: '3', orderStatus: 40, orderStatusName: '部分退货', merchantDeliveredAt: 100 },
    { orderNo: '4', orderStatus: 90, orderStatusName: '已退货', merchantPartialReturnedAt: 123 },
    { orderNo: '5', orderStatus: 50, orderStatusName: '订单完成', returnRequest: { status: 'pending' } },
  ];
  const request = createCloudDatabaseRequest({}, async (action, [orderNo]) => ({
    data: action === 'list' ? { orders } : orders.find((order) => order.orderNo === orderNo),
  }));
  const labels = (order) => [order.orderStatusName, order.returnStatusName];
  const expected = [
    ['订单完成', ''], ['订单完成', ''], ['已交货·待结算', ''],
    ['已退货', ''], ['订单完成', '退货审核中'],
  ];
  const { data } = await request('fetchOrders', {});
  assert.deepEqual(data.orders.map(labels), expected);
  const detail = await request('fetchOrderDetail', { parameter: '1' });
  assert.deepEqual(labels(detail.data), expected[0]);
});
