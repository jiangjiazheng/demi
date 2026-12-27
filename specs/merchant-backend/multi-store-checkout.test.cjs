const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { createOrder, CheckoutError } = require('../../cloudfunctions/wholesale_order/checkout');
const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');

function loadOrderIndex() {
  const exports = {};
  const module = { exports };
  const stubs = {
    'wx-server-sdk': { init() {}, DYNAMIC_CURRENT_ENV: 'test', getWXContext: () => ({ OPENID: 'u1' }) },
    '@cloudbase/node-sdk': { init() { throw new Error('unexpected init'); } },
    './order-number': require('../../cloudfunctions/wholesale_order/order-number'),
    './cancellation': require('../../cloudfunctions/wholesale_order/cancellation'),
    './return-request': require('../../cloudfunctions/wholesale_order/return-request'),
    './checkout': require('../../cloudfunctions/wholesale_order/checkout'),
    './pricing-reference': require('../../cloudfunctions/wholesale_order/pricing-reference'),
    './pricing': require('../../cloudfunctions/wholesale_order/pricing'),
    './pricing-rules': require('../../cloudfunctions/wholesale_order/pricing-rules'),
    './points': require('../../cloudfunctions/wholesale_order/points'),
    './tos': require('../../cloudfunctions/wholesale_order/tos'),
    './amap': require('../../cloudfunctions/wholesale_order/amap'),
  };
  runInNewContext(readFileSync(resolve(__dirname, '../../cloudfunctions/wholesale_order/index.js'), 'utf8'), {
    exports,
    module,
    require: (id) => stubs[id] || require(id),
    console,
    process,
  });
  return module.exports;
}

function match(doc, filter = {}) {
  if (typeof filter === 'function') return filter(doc);
  return Object.entries(filter).every(([key, expected]) => {
    if (typeof expected === 'function') return expected(doc[key]);
    return doc[key] === expected;
  });
}

function createFixture({ goods, cartDocs = {} }) {
  const store = {
    wholesale_goods: structuredClone(goods),
    wholesale_addresses: {
      addr1: { _openid: 'user-1', name: '张三', phone: '13800000000', provinceName: '广东', cityName: '广州', districtName: '花都', detailAddress: '测试路1号' },
    },
    wholesale_orders: {},
    wholesale_cart: structuredClone(cartDocs),
    wholesale_pricing_rules: {},
    wholesale_pricing_roles: { catalog: { roles: [] } },
    wholesale_number_sequences: { orders: { date: '00000000', last: 0 } },
  };

  function makeDb(data) {
    return {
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
        const table = () => data[name] || {};
        function query(filter = {}, skip = 0, limit = Infinity) {
          return {
            where: (next) => query(next, skip, limit),
            limit: (n) => query(filter, skip, n),
            skip: (n) => query(filter, n, limit),
            field: () => query(filter, skip, limit),
            orderBy: () => query(filter, skip, limit),
            async get() {
              const rows = Object.entries(table()).map(([id, doc]) => ({ ...structuredClone(doc), _id: id }));
              return { data: rows.filter((doc) => match(doc, filter)).slice(skip, skip + limit) };
            },
          };
        }
        return {
          ...query(),
          doc(id) {
            return {
              async get() { return { data: structuredClone(table()[id] ?? null) }; },
              async set(value) { table()[id] = structuredClone(value); },
              async update(patch) {
                Object.assign(table()[id], structuredClone(patch.data ?? patch));
                return { updated: 1, stats: { updated: 1 } };
              },
            };
          },
        };
      },
      async runTransaction(fn) {
        const draft = structuredClone(data);
        const result = await fn(makeDb(draft));
        for (const key of Object.keys(draft)) data[key] = draft[key];
        return result;
      },
    };
  }

  return { store, db: makeDb(store) };
}

test('multi-store checkout merges items into one order with per-item store info, combined remarks, stock lock and cart cleanup', async () => {
  const { store, db } = createFixture({
    goods: {
      demi_goods: {
        spuId: '101', title: '亮树柠檬洗洁精', storeId: '1', storeName: '德米', isPutOnSale: 1,
        minSalePrice: 5000, maxSalePrice: 5000,
        skuList: [{ skuId: 'sku-1', priceInfo: [{ priceType: 1, price: 5000 }], stockInfo: { stockQuantity: 20 } }],
      },
      other_goods: {
        spuId: '202', title: '店铺测试商品', storeId: 'store_2', storeName: '测试', isPutOnSale: 1,
        minSalePrice: 88800, maxSalePrice: 88800,
        skuList: [{ skuId: 'sku-2', priceInfo: [{ priceType: 1, price: 88800 }], stockInfo: { stockQuantity: 5 } }],
      },
    },
    cartDocs: {
      cart_1: {
        _openid: 'user-1',
        items: [
          { spuId: '101', skuId: 'sku-1', quantity: 2, isSelected: true },
          { spuId: '202', skuId: 'sku-2', quantity: 1, isSelected: true },
          { spuId: '999', skuId: 'sku-keep', quantity: 1, isSelected: false },
        ],
      },
    },
  });

  const result = await createOrder(db, 'user-1', {
    requestId: 'req-multi-store-0001',
    fromCart: true,
    userAddressReq: { addressId: 'addr1' },
    goodsRequestList: [
      { spuId: '101', skuId: 'sku-1', quantity: 2 },
      { spuId: '202', skuId: 'sku-2', quantity: 1 },
    ],
    expectedLines: [
      { spuId: '101', skuId: 'sku-1', quantity: 2, price: 5000 },
      { spuId: '202', skuId: 'sku-2', quantity: 1, price: 88800 },
    ],
    totalAmount: 98800,
    storeInfoList: [
      { storeId: '1', storeName: '德米', remark: '德米备注' },
      { storeId: 'store_2', storeName: '测试', remark: '测试备注' },
    ],
  });

  assert.equal(result.success, true);
  assert.equal(result.code, 'Success');
  assert.equal(result.data.channel, 'offline');
  assert.ok(result.data.orderNo);

  const orders = Object.values(store.wholesale_orders);
  assert.equal(orders.length, 1);
  const order = orders[0];
  assert.equal(order.storeId, 'multi');
  assert.equal(order.storeName, '德米 / 测试');
  assert.equal(order.totalAmount, 98800);
  assert.equal(order.remark, '德米备注；测试备注');
  assert.deepEqual(
    order.orderItemVOs.map(({ spuId, storeId, storeName, buyQuantity }) => ({ spuId, storeId, storeName, buyQuantity })),
    [
      { spuId: '101', storeId: '1', storeName: '德米', buyQuantity: 2 },
      { spuId: '202', storeId: 'store_2', storeName: '测试', buyQuantity: 1 },
    ],
  );
  assert.equal(store.wholesale_goods.demi_goods.skuList[0].stockInfo.stockQuantity, 18);
  assert.equal(store.wholesale_goods.demi_goods.skuList[0].lockedStockQuantity, 2);
  assert.equal(store.wholesale_goods.other_goods.skuList[0].stockInfo.stockQuantity, 4);
  assert.equal(store.wholesale_goods.other_goods.skuList[0].lockedStockQuantity, 1);
  assert.deepEqual(store.wholesale_cart.cart_1.items.map((item) => item.skuId), ['sku-keep']);
});

test('single-store checkout preserves single storeId and storeName including legacy Demi 1000/1 normalization', async () => {
  const { store, db } = createFixture({
    goods: {
      demi_new: {
        spuId: '101', title: '德米新商品', storeId: '1', storeName: '德米', isPutOnSale: 1,
        minSalePrice: 1000, maxSalePrice: 1000,
        skuList: [{ skuId: 'sku-a', priceInfo: [{ priceType: 1, price: 1000 }], stockInfo: { stockQuantity: 10 } }],
      },
      demi_legacy: {
        spuId: '102', title: '德米旧商品', storeId: '1000', storeName: '德米', isPutOnSale: 1,
        minSalePrice: 2000, maxSalePrice: 2000,
        skuList: [{ skuId: 'sku-b', priceInfo: [{ priceType: 1, price: 2000 }], stockInfo: { stockQuantity: 10 } }],
      },
    },
  });

  const result = await createOrder(db, 'user-1', {
    requestId: 'req-single-demi-0001',
    userAddressReq: { addressId: 'addr1' },
    goodsRequestList: [
      { spuId: '101', skuId: 'sku-a', quantity: 1 },
      { spuId: '102', skuId: 'sku-b', quantity: 1 },
    ],
    expectedLines: [
      { spuId: '101', skuId: 'sku-a', quantity: 1, price: 1000 },
      { spuId: '102', skuId: 'sku-b', quantity: 1, price: 2000 },
    ],
    totalAmount: 3000,
    storeInfoList: [{ storeId: '1000', storeName: '德米', remark: '  送货前电联  ' }],
  });

  assert.equal(result.code, 'Success');
  const order = Object.values(store.wholesale_orders)[0];
  assert.equal(order.storeId, '1');
  assert.equal(order.storeName, '德米');
  assert.equal(order.remark, '送货前电联');
});

test('multi-store checkout still rejects mixing offline and wechat payment methods', async () => {
  const { db } = createFixture({
    goods: {
      offline_goods: {
        spuId: '101', title: '线下商品', storeId: '1', storeName: '德米', paymentMethod: 'offline', isPutOnSale: 1,
        minSalePrice: 1000, maxSalePrice: 1000,
        skuList: [{ skuId: 'sku-1', priceInfo: [{ priceType: 1, price: 1000 }], stockInfo: { stockQuantity: 10 } }],
      },
      wechat_goods: {
        spuId: '202', title: '微信商品', storeId: 'store_2', storeName: '测试', paymentMethod: 'wechat', isPutOnSale: 1,
        minSalePrice: 2000, maxSalePrice: 2000,
        skuList: [{ skuId: 'sku-2', priceInfo: [{ priceType: 1, price: 2000 }], stockInfo: { stockQuantity: 10 } }],
      },
    },
  });

  await assert.rejects(
    () => createOrder(db, 'user-1', {
      requestId: 'req-mixed-pay-00001',
      userAddressReq: { addressId: 'addr1' },
      goodsRequestList: [
        { spuId: '101', skuId: 'sku-1', quantity: 1 },
        { spuId: '202', skuId: 'sku-2', quantity: 1 },
      ],
      totalAmount: 3000,
    }),
    (error) => error instanceof CheckoutError && error.message === '线下付款和微信支付商品请分开下单',
  );
});

test('groupOrderGoodsByStore groups multi-store items while preserving originalIndex and legacy single-store header', async () => {
  const source = readFileSync(resolve(__dirname, '../../pages/order/store-groups.js'), 'utf8');
  const url = 'data:text/javascript;base64,' + Buffer.from(source).toString('base64');
  const { groupOrderGoodsByStore } = await import(url);

  const multi = groupOrderGoodsByStore([
    { id: '1', spuId: '101', storeId: '1', storeName: '德米' },
    { id: '2', spuId: '202', storeId: 'store_2', storeName: '测试' },
    { id: '3', spuId: '102', storeId: '1', storeName: '德米' },
  ], 'multi', '德米 / 测试');
  assert.equal(multi.isMultiStore, true);
  assert.equal(multi.headerStoreName, '德米优供（共2家店铺）');
  assert.deepEqual(
    multi.storeGroups.map((g) => ({
      storeId: g.storeId,
      storeName: g.storeName,
      indices: g.goodsList.map((item) => item.originalIndex),
    })),
    [
      { storeId: '1', storeName: '德米', indices: [0, 2] },
      { storeId: 'store_2', storeName: '测试', indices: [1] },
    ],
  );

  const single = groupOrderGoodsByStore([
    { id: '1', spuId: '101' },
    { id: '2', spuId: '102' },
  ], '1', '德米');
  assert.equal(single.isMultiStore, false);
  assert.equal(single.headerStoreName, '德米');
  assert.equal(single.storeGroups.length, 1);
});

test('orders list sorts mixed string and numeric createTime newest-first across pages in admin and mini program', async () => {
  // Simulate PGDoc JSONB behavior where string timestamps sort above numeric timestamps in DB orderBy desc.
  const rows = [
    { _id: 'old-str', _openid: 'u1', orderNo: 'OLD_STR', createTime: '1700000000000', orderStatus: 50 },
    { _id: 'mid-num', _openid: 'u1', orderNo: 'MID_NUM', createTime: 1750000000000, orderStatus: 10 },
    { _id: 'new-num', _openid: 'u1', orderNo: 'NEW_NUM', createTime: 1790000000000, orderStatus: 10 },
  ];
  const pgJsonbCompareDesc = (a, b) => {
    const ta = typeof a.createTime === 'string' ? 1 : 0;
    const tb = typeof b.createTime === 'string' ? 1 : 0;
    if (ta !== tb) return tb - ta;
    return String(b.createTime).localeCompare(String(a.createTime));
  };
  const makeDb = () => ({
    command: {
      and: (c) => c,
      or: (c) => c,
      in: (v) => v,
      neq: (v) => v,
      exists: (v) => v,
    },
    collection(name) {
      if (name === 'wholesale_admins') {
        return {
          where: () => ({ field: () => ({ limit: () => ({ async get() { return { data: [{ enabled: true, role: 'admin' }] }; } }) }) }),
        };
      }
      const query = (skip = 0, limit = Infinity) => ({
        where: () => query(skip, limit),
        field: () => query(skip, limit),
        orderBy: () => query(skip, limit),
        skip: (n) => query(n, limit),
        limit: (n) => query(skip, n),
        async count() { return { total: rows.length }; },
        async get() {
          return { data: structuredClone([...rows].sort(pgJsonbCompareDesc).slice(skip, skip + limit)) };
        },
      });
      return query();
    },
  });

  const adminRes = await handleRequest(makeDb(), 'admin-1', { action: 'orders.list', page: 1 });
  assert.equal(adminRes.code, 'OK');
  assert.deepEqual(adminRes.data.rows.map((r) => r.orderNo), ['NEW_NUM', 'MID_NUM', 'OLD_STR']);

  const { readOrders } = loadOrderIndex();
  const userPage1 = await readOrders(makeDb(), 'u1', 'list', { pageNum: 1, pageSize: 2 });
  const userPage2 = await readOrders(makeDb(), 'u1', 'list', { pageNum: 2, pageSize: 2 });
  assert.deepEqual([...userPage1.data.orders.map((r) => r.orderNo)], ['NEW_NUM', 'MID_NUM']);
  assert.deepEqual([...userPage2.data.orders.map((r) => r.orderNo)], ['OLD_STR']);
});

test('offline orders are completed by merchant via orders.complete while online orders reserve customer confirmReceived', async () => {
  const { confirmReceivedOrder } = loadOrderIndex();
  const store = {
    wholesale_admins: { a1: { uid: 'admin-1', enabled: true, role: 'admin' } },
    wholesale_orders: {
      off1: {
        _openid: 'u1',
        orderNo: 'OFF001',
        paymentMethod: 'offline',
        orderStatus: 40,
        orderStatusName: '送货中',
        payStatus: 0,
        paymentAmount: 5000,
        paidAmount: 0,
        unpaidAmount: 5000,
        merchantDispatchedAt: 1700000000000,
        orderItemVOs: [{ goodsDocumentId: 'g1', skuId: 's1', buyQuantity: 1 }],
      },
      on1: {
        _openid: 'u1',
        orderNo: 'ON001',
        paymentMethod: 'wechat',
        orderStatus: 40,
        orderStatusName: '送货中',
        payStatus: 2,
        paymentAmount: 8000,
        paidAmount: 8000,
        unpaidAmount: 0,
        orderItemVOs: [{ goodsDocumentId: 'g1', skuId: 's1', buyQuantity: 1 }],
      },
    },
  };

  function makeDb(data) {
    return {
      command: {
        in: (values) => (value) => values.includes(value),
        set: (value) => value,
      },
      collection(name) {
        const table = () => data[name] || {};
        const query = (filter = {}) => ({
          where: (next) => query(next),
          field: () => query(filter),
          limit: () => query(filter),
          async get() {
            const rows = Object.entries(table())
              .map(([id, doc]) => ({ ...structuredClone(doc), _id: id }))
              .filter((doc) => Object.entries(filter).every(([k, expected]) =>
                typeof expected === 'function' ? expected(doc[k]) : doc[k] === expected));
            return { data: rows };
          },
        });
        return {
          ...query(),
          doc(id) {
            return {
              async get() { return { data: structuredClone(table()[id] ?? null) }; },
              async update(patch) {
                Object.assign(table()[id], structuredClone(patch.data ?? patch));
                return { updated: 1 };
              },
            };
          },
        };
      },
      async runTransaction(fn) {
        const draft = structuredClone(data);
        const result = await fn(makeDb(draft));
        for (const key of Object.keys(draft)) data[key] = draft[key];
        return result;
      },
    };
  }

  const db = makeDb(store);

  // Offline order cannot be completed before merchant confirms
  store.wholesale_orders.off1.orderStatus = 10;
  const beforeConfirm = await handleRequest(db, 'admin-1', { action: 'orders.complete', orderNo: 'OFF001' });
  assert.equal(beforeConfirm.code, 'INVALID_REQUEST');
  assert.match(beforeConfirm.message, /先确认接单/);
  store.wholesale_orders.off1.orderStatus = 40;

  // Customer cannot confirmReceived on offline order
  await assert.rejects(
    () => confirmReceivedOrder(db, 'u1', { orderNo: 'OFF001' }),
    (error) => error.message === '线下收款订单由商家确认完成',
  );

  // After delivery, merchant completes offline order -> final status 50
  store.wholesale_orders.off1.merchantDeliveredAt = 1700000100000;
  const completed = await handleRequest(db, 'admin-1', { action: 'orders.complete', orderNo: 'OFF001' });
  assert.equal(completed.code, 'OK');
  assert.equal(store.wholesale_orders.off1.orderStatus, 50);
  assert.equal(store.wholesale_orders.off1.orderStatusName, '订单完成');
  assert.equal(store.wholesale_orders.off1.payStatus, 2);
  assert.equal(store.wholesale_orders.off1.paidAmount, 5000);
  assert.equal(store.wholesale_orders.off1.unpaidAmount, 0);
  assert.ok(store.wholesale_orders.off1.merchantCompletedAt);
  // Idempotent repeat
  const completedAgain = await handleRequest(db, 'admin-1', { action: 'orders.complete', orderNo: 'OFF001' });
  assert.equal(completedAgain.code, 'OK');

  // Merchant cannot use offline complete on wechat order
  const merchantOnWechat = await handleRequest(db, 'admin-1', { action: 'orders.complete', orderNo: 'ON001' });
  assert.equal(merchantOnWechat.code, 'INVALID_REQUEST');

  // Customer completes online wechat order -> final status 50
  const customerDone = await confirmReceivedOrder(db, 'u1', { orderNo: 'ON001' });
  assert.equal(customerDone.code, 'Success');
  assert.equal(store.wholesale_orders.on1.orderStatus, 50);
  assert.equal(store.wholesale_orders.on1.orderStatusName, '交易完成');
  assert.ok(store.wholesale_orders.on1.customerCompletedAt);
  // Idempotent repeat
  const customerDoneAgain = await confirmReceivedOrder(db, 'u1', { orderNo: 'ON001' });
  assert.equal(customerDoneAgain.code, 'Success');
});
