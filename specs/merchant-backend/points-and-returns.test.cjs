const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { createOrder } = require('../../cloudfunctions/wholesale_order/checkout');
const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');
const { customerKey } = require('../../cloudfunctions/wholesale_admin/pricing-rules');

function loadOrderIndex() {
  const exports = {};
  const module = { exports };
  const stubs = {
    'wx-server-sdk': { init() {}, DYNAMIC_CURRENT_ENV: 'test', getWXContext: () => ({ OPENID: 'user-1' }) },
    '@cloudbase/node-sdk': { init() { throw new Error('unexpected init'); } },
    './order-number': require('../../cloudfunctions/wholesale_order/order-number'),
    './cancellation': require('../../cloudfunctions/wholesale_order/cancellation'),
    './checkout': require('../../cloudfunctions/wholesale_order/checkout'),
    './pricing-reference': require('../../cloudfunctions/wholesale_order/pricing-reference'),
    './pricing': require('../../cloudfunctions/wholesale_order/pricing'),
    './pricing-rules': require('../../cloudfunctions/wholesale_order/pricing-rules'),
    './points': require('../../cloudfunctions/wholesale_order/points'),
    './tos': require('../../cloudfunctions/wholesale_order/tos'),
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

function createFixture() {
  const store = {
    wholesale_admins: { a1: { uid: 'admin-1', role: 'admin', enabled: true } },
    wholesale_goods: {
      g1: {
        spuId: '10000001',
        title: '亮树洗洁精',
        storeId: '1',
        storeName: '德米',
        isPutOnSale: 1,
        paymentMethod: 'offline',
        minSalePrice: 3000,
        maxSalePrice: 5000,
        specList: [{ specId: 'sp1', title: '规格', specValueList: [{ specValueId: 'v1', specValue: '5kg' }, { specValueId: 'v2', specValue: '20kg' }] }],
        skuList: [
          { skuId: 'sku-5kg', specInfo: [{ specId: 'sp1', specValueId: 'v1' }], price: 3000, stockQuantity: 20, pointsPerUnit: 10 },
          { skuId: 'sku-20kg', specInfo: [{ specId: 'sp1', specValueId: 'v2' }], price: 5000, stockQuantity: 20, pointsPerUnit: 30 },
        ],
      },
    },
    wholesale_addresses: {
      addr1: { _openid: 'user-1', name: '李老板', phone: '13800138000', provinceName: '广东', cityName: '广州', districtName: '花都', detailAddress: '测试路 1 号' },
    },
    wholesale_orders: {},
    wholesale_cart: {},
    wholesale_categories: { tree: { items: [] } },
    wholesale_settings: { stores: { key: 'stores', stores: [{ id: '1', name: '德米', enabled: true }] } },
    wholesale_pricing_rules: {},
    wholesale_pricing_roles: { catalog: { roles: [] } },
    wholesale_profiles: {},
    wholesale_number_sequences: { goods: { last: 10000001 }, orders: { date: '00000000', last: 0 } },
    wholesale_user_points: {},
    wholesale_points_ledger: {},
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
        data[name] ??= {};
        const table = () => data[name];
        const query = (filter = {}, skip = 0, limit = Infinity) => ({
          where: (next) => query(next, skip, limit),
          limit: (n) => query(filter, skip, n),
          skip: (n) => query(filter, n, limit),
          field: () => query(filter, skip, limit),
          orderBy: () => query(filter, skip, limit),
          async count() {
            const rows = Object.entries(table()).map(([id, doc]) => ({ ...structuredClone(doc), _id: id }));
            return { total: rows.filter((doc) => match(doc, filter)).length };
          },
          async get() {
            const rows = Object.entries(table()).map(([id, doc]) => ({ ...structuredClone(doc), _id: id }));
            return { data: rows.filter((doc) => match(doc, filter)).slice(skip, skip + limit) };
          },
        });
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

test('SKU points snapshot, offline complete grant, partial return clawback into negative balance, and restock', async () => {
  const { store, db } = createFixture();
  const { readUserPoints } = loadOrderIndex();

  // 1. Checkout snapshots SKU points: 2x 5kg (10pts) + 3x 20kg (30pts) = 110 pts
  const created = await createOrder(db, 'user-1', {
    requestId: 'req-points-order-0001',
    userAddressReq: { addressId: 'addr1' },
    goodsRequestList: [
      { spuId: '10000001', skuId: 'sku-5kg', quantity: 2 },
      { spuId: '10000001', skuId: 'sku-20kg', quantity: 3 },
    ],
    expectedLines: [
      { spuId: '10000001', skuId: 'sku-5kg', quantity: 2, price: 3000 },
      { spuId: '10000001', skuId: 'sku-20kg', quantity: 3, price: 5000 },
    ],
    totalAmount: 21000,
  });
  assert.equal(created.code, 'Success');
  const orderNo = created.data.orderNo;
  const orderDoc = Object.values(store.wholesale_orders)[0];
  assert.equal(orderDoc.plannedPoints, 110);
  assert.equal(orderDoc.orderItemVOs[0].unitPoints, 10);
  assert.equal(orderDoc.orderItemVOs[1].unitPoints, 30);

  // 2. Merchant modifies SKU points AFTER checkout (5kg -> 999, 20kg -> 1); historical order must ignore this!
  const detailRes = await handleRequest(db, 'admin-1', { action: 'goods.detail', id: 'g1' });
  assert.equal(detailRes.code, 'OK');
  const saveRes = await handleRequest(db, 'admin-1', {
    action: 'goods.save',
    id: 'g1',
    revision: detailRes.data.revision,
    value: {
      ...detailRes.data.value,
      skuPoints: [{ id: 'sku-5kg', points: 999 }, { id: 'sku-20kg', points: 1 }],
    },
  });
  assert.equal(saveRes.code, 'OK');
  assert.equal(store.wholesale_goods.g1.skuList[0].pointsPerUnit, 999);
  assert.equal(store.wholesale_goods.g1.skuList[1].pointsPerUnit, 1);

  // 3. Fulfill offline order: confirm -> prepare -> dispatch -> deliver -> complete
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.confirm', orderNo })).code, 'OK');
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.prepare', orderNo })).code, 'OK');
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.dispatch', orderNo })).code, 'OK');
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.deliver', orderNo })).code, 'OK');
  assert.equal(Object.keys(store.wholesale_user_points).length, 0); // Not granted before complete

  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.complete', orderNo })).code, 'OK');
  // Repeat complete must be idempotent (no double points)
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.complete', orderNo })).code, 'OK');

  const key = customerKey('user-1');
  assert.equal(store.wholesale_user_points[key].balance, 110);
  assert.equal(Object.values(store.wholesale_orders)[0].pointsGrantedAmount, 110);

  // 4. Customer redeems 100 points via admin adjust -> balance becomes 10
  const adj = await handleRequest(db, 'admin-1', {
    action: 'customers.points.adjust',
    customerKey: key,
    delta: -100,
    note: '兑换赠品核销',
    requestId: 'adj-redeem-00000001',
  });
  assert.equal(adj.code, 'OK');
  assert.equal(store.wholesale_user_points[key].balance, 10);

  // 5. Partial return #1: return 1x 20kg (snapshot 30pts, ¥50) WITH restock=true -> balance goes NEGATIVE (-20)
  const ret1 = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo,
    requestId: 'ret-partial-0000001',
    items: [{ itemId: '2', skuId: 'sku-20kg', quantity: 1 }],
    reason: '漏液退1桶',
    restock: true,
  });
  assert.equal(ret1.code, 'OK');
  assert.equal(ret1.data.allReturned, false);
  assert.equal(ret1.data.clawbackPoints, 30);
  assert.equal(store.wholesale_user_points[key].balance, -20);
  assert.equal(store.wholesale_goods.g1.skuList[1].stockQuantity, 18); // 20 - 3 + 1 restocked
  const afterRet1 = Object.values(store.wholesale_orders)[0];
  assert.equal(afterRet1.orderStatus, 50);
  assert.equal(afterRet1.orderStatusName, '部分退货');
  assert.equal(afterRet1.returnedAmount, 5000);
  assert.equal(afterRet1.pointsClawedBackAmount, 30);

  // 6. Partial return #2: return remaining 2x 5kg + 2x 20kg (snapshot 2*10 + 2*30 = 80pts) WITHOUT restock
  const ret2 = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo,
    requestId: 'ret-partial-0000002',
    items: [
      { itemId: '1', skuId: 'sku-5kg', quantity: 2 },
      { itemId: '2', skuId: 'sku-20kg', quantity: 2 },
    ],
    reason: '剩余全部退回',
    restock: false,
  });
  assert.equal(ret2.code, 'OK');
  assert.equal(ret2.data.allReturned, true);
  assert.equal(ret2.data.clawbackPoints, 80);
  assert.equal(store.wholesale_user_points[key].balance, -100);
  assert.equal(store.wholesale_goods.g1.skuList[1].stockQuantity, 18); // NOT restocked
  const afterRet2 = Object.values(store.wholesale_orders)[0];
  assert.equal(afterRet2.orderStatus, 90);
  assert.equal(afterRet2.orderStatusName, '已退货');
  assert.equal(afterRet2.returnedAmount, 21000);
  assert.equal(afterRet2.pointsClawedBackAmount, 110);

  // 7. Customer points summary exposes negative balance and ledger without _openid
  const summary = await readUserPoints(db, 'user-1');
  assert.equal(summary.code, 'Success');
  assert.equal(summary.data.balance, -100);
  assert.equal(summary.data.records.length, 4);
  assert.ok(summary.data.records.every((r) => r._openid === undefined));

  // 8. Admin customer directory includes negative pointsBalance
  const dir = await handleRequest(db, 'admin-1', { action: 'customers.directory.list' });
  assert.equal(dir.code, 'OK');
  assert.equal(dir.data.rows[0].pointsBalance, -100);
});

test('partial return on delivered-but-uncompleted order claws back 0 and only grants remaining items on complete', async () => {
  const { store, db } = createFixture();
  const created = await createOrder(db, 'user-1', {
    requestId: 'req-pre-complete-01',
    userAddressReq: { addressId: 'addr1' },
    goodsRequestList: [{ spuId: '10000001', skuId: 'sku-20kg', quantity: 4 }],
    expectedLines: [{ spuId: '10000001', skuId: 'sku-20kg', quantity: 4, price: 5000 }],
    totalAmount: 20000,
  });
  const orderNo = created.data.orderNo;
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.confirm', orderNo })).code, 'OK');
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.prepare', orderNo })).code, 'OK');
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.dispatch', orderNo })).code, 'OK');
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.deliver', orderNo })).code, 'OK');

  // Return 1 of 4 BEFORE completion -> 0 clawback, plannedPoints drops from 120 to 90
  const ret = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo,
    requestId: 'ret-before-comp-001',
    items: [{ itemId: '1', skuId: 'sku-20kg', quantity: 1 }],
    reason: '现场退1桶',
    restock: true,
  });
  assert.equal(ret.code, 'OK');
  assert.equal(ret.data.clawbackPoints, 0);
  assert.equal(Object.values(store.wholesale_orders)[0].plannedPoints, 90);

  // Now complete -> grants only 90 points (for the 3 non-returned units)
  assert.equal((await handleRequest(db, 'admin-1', { action: 'orders.complete', orderNo })).code, 'OK');
  const key = customerKey('user-1');
  assert.equal(store.wholesale_user_points[key].balance, 90);
});

test('reserved online wechat confirmReceived grants points idempotently', async () => {
  const { store, db } = createFixture();
  const { confirmReceivedOrder } = loadOrderIndex();
  store.wholesale_orders.on1 = {
    _openid: 'user-1',
    orderNo: 'WECHAT001',
    paymentMethod: 'wechat',
    orderStatus: 40,
    orderStatusName: '送货中',
    payStatus: 2,
    paymentAmount: 5000,
    paidAmount: 5000,
    unpaidAmount: 0,
    plannedPoints: 60,
    orderItemVOs: [{ id: '1', goodsDocumentId: 'g1', skuId: 'sku-20kg', buyQuantity: 2, unitPoints: 30, earnedPoints: 60, returnedQuantity: 0 }],
  };
  const res = await confirmReceivedOrder(db, 'user-1', { orderNo: 'WECHAT001' });
  assert.equal(res.code, 'Success');
  assert.equal(res.data.pointsGrantedAmount, 60);
  assert.equal(store.wholesale_user_points[customerKey('user-1')].balance, 60);
});
