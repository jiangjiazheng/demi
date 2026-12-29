const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { detailGoods, saveGoods } = require('../../cloudfunctions/wholesale_admin/goods');
const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');
const { createOrder } = require('../../cloudfunctions/wholesale_order/checkout');
const { applyReturnRequest, cancelReturnRequest } = require('../../cloudfunctions/wholesale_order/return-request');
const { notifyNewOrder } = require('../../cloudfunctions/wholesale_order/order-mail');

function loadReadOrders() {
  const exports = {};
  const module = { exports };
  const stubs = {
    'wx-server-sdk': { init() {}, DYNAMIC_CURRENT_ENV: 'test', getWXContext: () => ({ OPENID: 'cust-1' }) },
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
  return module.exports.readOrders;
}

const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');

function match(doc, filter = {}) {
  if (typeof filter === 'function') return filter(doc);
  return Object.entries(filter).every(([key, expected]) => {
    const actual = key.split('.').reduce((value, part) => value?.[part], doc);
    if (typeof expected === 'function') return expected(actual);
    return actual === expected;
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
          };
        },
        where(filter) {
          const rows = () => Object.entries(col)
            .map(([_id, doc]) => ({ _id, ...doc }))
            .filter((doc) => match(doc, filter));
          const query = {
            limit(n) {
              return { async get() { return { data: structuredClone(rows().slice(0, n)) }; } };
            },
            field() { return query; },
            orderBy() { return query; },
            skip() { return query; },
            async count() { return { total: rows().length }; },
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

test('goods.save updates SKU stocks and appends new SKUs while keeping per_sku pricing rules valid', async () => {
  const store = {
    wholesale_categories: { tree: { items: [{ categoryId: 'c1', name: '洗涤', children: [] }] } },
    wholesale_settings: {
      home: { key: 'home', value: { tabList: [{ key: 0, text: '洗涤用品' }] } },
      stores: { key: 'stores', value: [{ id: '1', name: '德米', enabled: true, isDefault: true }] },
    },
    wholesale_pricing_roles: { catalog: { roles: [] } },
    wholesale_goods: {
      g1: {
        spuId: '10001',
        title: '洗洁精',
        categoryId: 'c1',
        homeTabKey: 0,
        storeId: '1',
        storeName: '德米',
        paymentMethod: 'offline',
        isPutOnSale: 1,
        tierPricingMode: 'per_sku',
        pricingRevision: 'rev-1',
        specList: [{ specId: 'spec1', title: '规格', specValueList: [{ specValueId: 'v1', specValue: '1.1kg/瓶' }] }],
        skuList: [{ skuId: 'sku1', specInfo: [{ specId: 'spec1', specValueId: 'v1' }], price: 1000, stockQuantity: 9, lockedStockQuantity: 0 }],
        minSalePrice: 1000,
        maxSalePrice: 1000,
      },
    },
    wholesale_pricing_rules: {
      g1: {
        revision: 'rev-1',
        rows: [{ role: 'retail', minimum: 1, prices: [{ id: 'sku1', price: 1000 }] }],
      },
    },
  };
  const db = makeDb(store);
  const detail = await detailGoods(db, { id: 'g1' });
  assert.equal(detail.code, 'OK');
  assert.deepEqual(detail.data.value.skuStocks, [{ id: 'sku1', stock: 9 }]);

  const saved = await saveGoods(db, {
    id: 'g1',
    revision: detail.data.revision,
    value: {
      ...detail.data.value,
      skuStocks: [{ id: 'sku1', stock: 25 }],
      newSkus: [{ name: '整件（10瓶/箱）', price: 9500, stock: 12, pointsPerUnit: 5 }],
    },
  });
  assert.equal(saved.code, 'OK');
  assert.equal(store.wholesale_goods.g1.skuList.length, 2);
  assert.equal(store.wholesale_goods.g1.skuList[0].stockQuantity, 25);
  assert.equal(store.wholesale_goods.g1.skuList[1].stockQuantity, 12);
  assert.equal(store.wholesale_goods.g1.skuList[1].pointsPerUnit, 5);
  assert.equal(store.wholesale_goods.g1.maxSalePrice, 9500);
  const newSkuId = store.wholesale_goods.g1.skuList[1].skuId;
  const baseRow = store.wholesale_pricing_rules.g1.rows.find((r) => r.role === 'retail' && r.minimum === 1);
  assert.ok(baseRow.prices.some((p) => p.id === newSkuId && p.price === 9500));
});

test('checkout supports pickup orders without address, waives freight, and order-mail skips cleanly when unconfigured', async () => {
  const store = {
    wholesale_addresses: {},
    wholesale_pricing_roles: { catalog: { roles: [] } },
    wholesale_settings: {
      shipping: {
        key: 'shipping',
        value: {
          mode: 'rule',
          baseFee: 1500,
          freeAmountThreshold: 50000,
          deliveryRegions: ['花都区'],
          outOfRegionPolicy: 'block',
          pickupAddress: '广州市花都区雅瑶综合市场 A10栋13档',
        },
      },
    },
    wholesale_goods: {
      g1: {
        spuId: '20001',
        title: '测试商品',
        isPutOnSale: 1,
        paymentMethod: 'offline',
        storeId: '1',
        storeName: '德米',
        specList: [],
        skuList: [{ skuId: 's1', specInfo: [], price: 3000, stockQuantity: 20, lockedStockQuantity: 0 }],
        minSalePrice: 3000,
        maxSalePrice: 3000,
      },
    },
    wholesale_orders: {},
  };
  const db = makeDb(store);
  const res = await createOrder(db, 'u1', {
    requestId: 'req-pickup-order-0001',
    deliveryType: 'pickup',
    pickupContact: { name: '李四', phone: '13900001111' },
    totalAmount: 3000,
    goodsRequestList: [{ spuId: '20001', skuId: 's1', quantity: 1 }],
    expectedLines: [{ spuId: '20001', skuId: 's1', quantity: 1, price: 3000 }],
  });
  assert.equal(res.code, 'Success');
  const order = Object.values(store.wholesale_orders)[0];
  assert.equal(order.deliveryType, 'pickup');
  assert.equal(order.freightFee, 0);
  assert.equal(order.freightLabel, '到店自提免运费');
  assert.equal(order.logisticsVO.logisticsType, 2);
  assert.equal(order.logisticsVO.receiverName, '李四');

  const mailRes = await notifyNewOrder(order, {});
  assert.deepEqual(mailRes, { sent: false, reason: 'not_configured' });
});

test('checkout validates totalAmount against paymentAmount including freightFee', async () => {
  const store = {
    wholesale_settings: {
      shipping: {
        key: 'shipping',
        value: {
          mode: 'rule',
          baseFee: 1500,
          freeAmountThreshold: 50000,
          deliveryRegions: ['花都区'],
          outOfRegionPolicy: 'charge',
        },
      },
    },
    wholesale_addresses: {
      a1: {
        _openid: 'u1',
        name: '张三',
        phone: '13800001111',
        provinceName: '广东省',
        cityName: '广州市',
        districtName: '白云区',
        detailAddress: '测试路 1 号',
      },
    },
    wholesale_goods: {
      g1: {
        spuId: '20001',
        title: '洗洁精',
        isPutOnSale: 1,
        paymentMethod: 'offline',
        storeId: '1',
        storeName: '德米',
        specList: [],
        skuList: [{ skuId: 's1', specInfo: [], price: 20500, stockQuantity: 10, lockedStockQuantity: 0 }],
        minSalePrice: 20500,
        maxSalePrice: 20500,
      },
    },
    wholesale_orders: {},
  };
  const db = makeDb(store);

  const mismatch = await createOrder(db, 'u1', {
    requestId: 'req-freight-mismatch-0001',
    deliveryType: 'delivery',
    userAddressReq: { id: 'a1' },
    totalAmount: 20500,
    goodsRequestList: [{ spuId: '20001', skuId: 's1', quantity: 1 }],
    expectedLines: [{ spuId: '20001', skuId: 's1', quantity: 1, price: 20500 }],
  });
  assert.equal(mismatch.code, 'PRICE_CHANGED');

  const ok = await createOrder(db, 'u1', {
    requestId: 'req-freight-ok-0001',
    deliveryType: 'delivery',
    userAddressReq: { id: 'a1' },
    totalAmount: 22000,
    goodsRequestList: [{ spuId: '20001', skuId: 's1', quantity: 1 }],
    expectedLines: [{ spuId: '20001', skuId: 's1', quantity: 1, price: 20500 }],
  });
  assert.equal(ok.code, 'Success');
  const order = Object.values(store.wholesale_orders)[0];
  assert.equal(order.totalAmount, 20500);
  assert.equal(order.freightFee, 1500);
  assert.equal(order.paymentAmount, 22000);
});

test('order customer service uses native contact button and legacy leftovers are removed', () => {
  assert.match(read('pages/order/components/customer-service/index.wxml'), /open-type="contact"/);
  assert.doesNotMatch(read('pages/order/components/customer-service/index.js'), /你点击了在线客服/);
  assert.doesNotMatch(read('pages/goods/details/index.js'), /云mall标准版旗舰店/);
  assert.doesNotMatch(read('pages/cart/index.js'), /quixotic-lemming-d9e3ynpf934570b/);
});

test('offline orders follow streamlined 2-click flow: confirm with ETA -> 送货中 -> complete -> 订单完成', async () => {
  const store = {
    wholesale_admins: { a1: { uid: 'admin-1', role: 'admin', enabled: true } },
    wholesale_goods: {
      g1: {
        spuId: '20001',
        title: '洗洁精',
        skuList: [{ skuId: 's1', stockQuantity: 8, lockedStockQuantity: 2 }],
      },
    },
    wholesale_orders: {
      o1: {
        _openid: 'cust-1',
        orderNo: '900000000000000001',
        orderStatus: 10,
        orderStatusName: '待确认',
        paymentMethod: 'offline',
        payStatus: 0,
        paidAmount: 0,
        unpaidAmount: 6000,
        paymentAmount: 6000,
        totalAmount: 6000,
        plannedPoints: 10,
        pointsGrantedAmount: 0,
        pointsClawedBackAmount: 0,
        orderItemVOs: [{ id: '1', goodsDocumentId: 'g1', skuId: 's1', buyQuantity: 2, actualPrice: 3000, unitPoints: 5, earnedPoints: 10 }],
      },
    },
    wholesale_points_accounts: {},
    wholesale_points_ledger: {},
  };
  const db = makeDb(store);

  const { normalizeEtaInput } = require('../../cloudfunctions/wholesale_admin/eta');
  const confirmed = await handleRequest(db, 'admin-1', {
    action: 'orders.confirm',
    orderNo: '900000000000000001',
    estimatedDeliveryTime: '今天下午',
  });
  assert.equal(confirmed.code, 'OK');
  assert.equal(store.wholesale_orders.o1.orderStatus, 40);
  assert.equal(store.wholesale_orders.o1.orderStatusName, '送货中');
  assert.equal(store.wholesale_orders.o1.estimatedDeliveryTime, normalizeEtaInput('今天下午'));

  const etaUpdated = await handleRequest(db, 'admin-1', {
    action: 'orders.updateEta',
    orderNo: '900000000000000001',
    estimatedDeliveryTime: '今天晚上 19:00 前',
  });
  assert.equal(etaUpdated.code, 'OK');
  assert.equal(store.wholesale_orders.o1.estimatedDeliveryTime, normalizeEtaInput('今天晚上 19:00 前'));

  const completed = await handleRequest(db, 'admin-1', {
    action: 'orders.complete',
    orderNo: '900000000000000001',
    paidAmount: 5800,
  });
  assert.equal(completed.code, 'OK');
  assert.equal(store.wholesale_orders.o1.orderStatus, 50);
  assert.equal(store.wholesale_orders.o1.orderStatusName, '订单完成');
  assert.equal(store.wholesale_orders.o1.payStatus, 2);
  assert.equal(store.wholesale_orders.o1.paidAmount, 5800);
  assert.equal(store.wholesale_orders.o1.unpaidAmount, 0);
  assert.equal(store.wholesale_goods.g1.skuList[0].lockedStockQuantity, 0);
  assert.equal(store.wholesale_orders.o1.pointsGrantedAmount, 10);
});

test('customer return request supports status 40/50, cancel, reject, auto-approve on return, and afterServiceOnly filter', async () => {
  const store = {
    wholesale_admins: { a1: { uid: 'admin-1', role: 'admin', enabled: true } },
    wholesale_goods: {
      g1: {
        spuId: '20001',
        title: '洗洁精',
        skuList: [{ skuId: 's1', stockQuantity: 10, lockedStockQuantity: 2 }],
      },
    },
    wholesale_orders: {
      pendingConfirm: {
        _openid: 'cust-1',
        orderNo: '900000000000000010',
        orderStatus: 10,
        orderStatusName: '待确认',
        createTime: 1700000000100,
        paymentMethod: 'offline',
        payStatus: 0,
        paidAmount: 0,
        unpaidAmount: 3000,
        paymentAmount: 3000,
        totalAmount: 3000,
        hiddenByUser: false,
        orderItemVOs: [{ id: '1', goodsDocumentId: 'g1', skuId: 's1', goodsName: '洗洁精', buyQuantity: 1, returnedQuantity: 0, actualPrice: 3000 }],
      },
      delivering: {
        _openid: 'cust-1',
        orderNo: '900000000000000040',
        orderStatus: 40,
        orderStatusName: '送货中',
        createTime: 1700000000200,
        paymentMethod: 'offline',
        payStatus: 0,
        paidAmount: 0,
        unpaidAmount: 6000,
        paymentAmount: 6000,
        totalAmount: 6000,
        goodsAmountApp: 6000,
        hiddenByUser: false,
        orderItemVOs: [{ id: '1', goodsDocumentId: 'g1', skuId: 's1', goodsName: '洗洁精', buyQuantity: 2, returnedQuantity: 0, actualPrice: 3000, specifications: [{ specValue: '5L/桶' }] }],
      },
      completed: {
        _openid: 'cust-1',
        orderNo: '900000000000000050',
        orderStatus: 50,
        orderStatusName: '订单完成',
        createTime: 1700000000300,
        paymentMethod: 'offline',
        payStatus: 2,
        paidAmount: 6000,
        unpaidAmount: 0,
        paymentAmount: 6000,
        totalAmount: 6000,
        goodsAmountApp: 6000,
        hiddenByUser: false,
        merchantDeliveredAt: 1700000000250,
        merchantCompletedAt: 1700000000260,
        orderItemVOs: [{ id: '1', goodsDocumentId: 'g1', skuId: 's1', goodsName: '洗洁精', buyQuantity: 2, returnedQuantity: 0, actualPrice: 3000 }],
      },
      returnedOrder: {
        _openid: 'cust-1',
        orderNo: '900000000000000090',
        orderStatus: 90,
        orderStatusName: '已退货',
        createTime: 1700000000400,
        paymentMethod: 'offline',
        returnedAmount: 3000,
        hiddenByUser: false,
        orderItemVOs: [{ id: '1', goodsDocumentId: 'g1', skuId: 's1', goodsName: '洗洁精', buyQuantity: 1, returnedQuantity: 1, actualPrice: 3000 }],
      },
    },
    wholesale_points_accounts: {},
    wholesale_points_ledger: {},
  };
  const db = makeDb(store);

  await assert.rejects(
    applyReturnRequest(db, 'cust-1', { orderNo: '900000000000000010', items: [{ itemId: '1', skuId: 's1', quantity: 1 }], reason: '不要了' }),
    /当前订单状态不支持申请退货/,
  );

  await assert.rejects(
    applyReturnRequest(db, 'cust-1', { orderNo: '900000000000000040', items: [{ itemId: '1', skuId: 's1', quantity: 3 }], reason: '多了' }),
    /最多可退 2 件/,
  );

  // 送货中订单申请并撤销
  const applied40 = await applyReturnRequest(db, 'cust-1', {
    orderNo: '900000000000000040',
    items: [{ itemId: '1', skuId: 's1', quantity: 1 }],
    reason: '少要一桶',
  });
  assert.equal(applied40.pending, true);
  assert.equal(applied40.returnRequest.items[0].specs, '5L/桶');
  await assert.rejects(
    applyReturnRequest(db, 'cust-1', { orderNo: '900000000000000040', items: [{ itemId: '1', skuId: 's1', quantity: 1 }], reason: '重复' }),
    /已有待处理的退货申请/,
  );
  const cancelled = await cancelReturnRequest(db, 'cust-1', { orderNo: '900000000000000040' });
  assert.equal(cancelled.cancelled, true);
  assert.equal(store.wholesale_orders.delivering.returnRequest.status, 'cancelled');

  // 已完成订单归档后，售后申请可将其重新列入后台待办。
  assert.equal((await handleRequest(db, 'admin-1', {
    action: 'orders.remove', orderNo: '900000000000000050',
  })).code, 'OK');
  const applied50 = await applyReturnRequest(db, 'cust-1', {
    orderNo: '900000000000000050',
    items: [{ itemId: '1', skuId: 's1', quantity: 1 }],
    reason: '商品破损',
  });
  assert.equal(store.wholesale_orders.completed.archivedByMerchant, false);
  const pendingList = await handleRequest(db, 'admin-1', { action: 'orders.list', afterSales: 'pendingReturn' });
  assert.deepEqual(pendingList.data.rows.map((row) => row.orderNo), ['900000000000000050']);
  assert.equal((await handleRequest(db, 'admin-1', {
    action: 'orders.remove', orderNo: '900000000000000050',
  })).code, 'INVALID_REQUEST');
  const rejected = await handleRequest(db, 'admin-1', {
    action: 'orders.rejectReturn',
    orderNo: '900000000000000050',
    requestedAt: applied50.returnRequest.requestedAt,
    reason: '已拆封无法退回',
  });
  assert.equal(rejected.code, 'OK');
  assert.equal(store.wholesale_orders.completed.returnRequest.status, 'rejected');
  assert.equal(store.wholesale_orders.completed.returnRequest.reviewReason, '已拆封无法退回');

  // 再次申请 → 商家办理退货时自动核销为 approved
  const renewedRequest = await applyReturnRequest(db, 'cust-1', {
    orderNo: '900000000000000050',
    items: [{ itemId: '1', skuId: 's1', quantity: 1 }],
    reason: '包装漏液',
  });
  assert.ok(renewedRequest.returnRequest.requestedAt > applied50.returnRequest.requestedAt);
  await assert.rejects(cancelReturnRequest(db, 'cust-1', {
    orderNo: '900000000000000050', requestedAt: applied50.returnRequest.requestedAt,
  }), /退货申请已更新/);
  const excessive = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo: '900000000000000050',
    requestId: 'return-excessive-01',
    requestedAt: renewedRequest.returnRequest.requestedAt,
    items: [{ itemId: '1', skuId: 's1', quantity: 2 }],
    restock: true,
  });
  assert.equal(excessive.code, 'INVALID_REQUEST');
  assert.equal(store.wholesale_goods.g1.skuList[0].stockQuantity, 10);
  assert.equal(store.wholesale_orders.completed.paymentAmount, 6000);
  const approvedReturn = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo: '900000000000000050',
    requestId: 'ret-auto-approve-1',
    requestedAt: renewedRequest.returnRequest.requestedAt,
    items: [{ itemId: '1', skuId: 's1', quantity: 1 }],
    reason: '包装漏液',
    restock: false,
  });
  assert.equal(approvedReturn.code, 'OK');
  assert.equal(approvedReturn.data.refundDueAmount, 3000);
  assert.equal(store.wholesale_orders.completed.returnRequest.status, 'approved');
  assert.equal(store.wholesale_orders.completed.returnRequest.approvedQuantity, 1);
  assert.equal(store.wholesale_orders.completed.returnRecords[0].applicationRequestedAt, renewedRequest.returnRequest.requestedAt);
  assert.equal(store.wholesale_orders.completed.returnedAmount, 3000);
  const refundList = await handleRequest(db, 'admin-1', { action: 'orders.list', afterSales: 'refundDue' });
  assert.deepEqual(refundList.data.rows.map((row) => row.orderNo), ['900000000000000050']);

  // 已撤销的申请仍可在退货列表查看。
  const readOrders = loadReadOrders();
  const afterService = await readOrders(db, 'cust-1', 'list', { afterServiceOnly: true, pageNum: 1, pageSize: 10 });
  assert.equal(afterService.data.totalCount, 3);
  assert.deepEqual(
    Array.from(afterService.data.orders.map((o) => o.orderNo)),
    ['900000000000000090', '900000000000000050', '900000000000000040'],
  );

  const pendingDelivery = await applyReturnRequest(db, 'cust-1', {
    orderNo: '900000000000000040',
    items: [{ itemId: '1', skuId: 's1', quantity: 2 }],
    reason: '送货前少要两桶',
  });
  const blockedDelivery = await handleRequest(db, 'admin-1', {
    action: 'orders.deliver',
    orderNo: '900000000000000040',
  });
  assert.match(blockedDelivery.message, /请先处理客户退货申请/);
  const partialRequest = {
    action: 'orders.return',
    orderNo: '900000000000000040',
    requestId: 'return-subset-00001',
    requestedAt: pendingDelivery.returnRequest.requestedAt,
    items: [{ itemId: '1', skuId: 's1', quantity: 1 }],
  };
  const partial = await handleRequest(db, 'admin-1', partialRequest);
  assert.equal(partial.code, 'OK');
  assert.equal(partial.data.refundDueAmount, 0);
  assert.equal(store.wholesale_orders.delivering.orderStatus, 40);
  assert.equal(store.wholesale_orders.delivering.unpaidAmount, 3000);
  assert.equal(store.wholesale_orders.delivering.returnRequest.approvedQuantity, 1);
  assert.equal(store.wholesale_goods.g1.skuList[0].lockedStockQuantity, 1);
  assert.equal((await handleRequest(db, 'admin-1', partialRequest)).code, 'OK');
  assert.equal((await handleRequest(db, 'admin-1', {
    ...partialRequest,
    items: [{ itemId: '1', skuId: 's1', quantity: 2 }],
  })).code, 'INVALID_REQUEST');
  assert.equal(store.wholesale_orders.delivering.returnRecords.length, 1);
});

test('post-delivery full return can refund freight and unpaid full return keeps payStatus 0', async () => {
  const store = {
    wholesale_admins: { a1: { uid: 'admin-1', role: 'admin', enabled: true } },
    wholesale_goods: {
      g1: {
        spuId: '20001',
        title: '洗洁精',
        skuList: [{ skuId: 's1', stockQuantity: 10, lockedStockQuantity: 0 }],
      },
    },
    wholesale_orders: {
      paidOrder: {
        _openid: 'cust-1',
        orderNo: '900000000000000101',
        orderStatus: 50,
        orderStatusName: '订单完成',
        paymentMethod: 'offline',
        payStatus: 2,
        totalAmount: 20500,
        goodsAmountApp: 20500,
        freightFee: 1500,
        freightLabel: '基础运费',
        paymentAmount: 22000,
        paidAmount: 22000,
        unpaidAmount: 0,
        refundedAmount: 0,
        merchantDeliveredAt: 1700000000100,
        merchantCompletedAt: 1700000000200,
        orderItemVOs: [{ id: '1', goodsDocumentId: 'g1', skuId: 's1', goodsName: '洗洁精', buyQuantity: 2, returnedQuantity: 0, actualPrice: 10250 }],
      },
      unpaidDelivered: {
        _openid: 'cust-1',
        orderNo: '900000000000000102',
        orderStatus: 40,
        orderStatusName: '已交货·待结算',
        paymentMethod: 'offline',
        payStatus: 0,
        totalAmount: 6000,
        goodsAmountApp: 6000,
        freightFee: 0,
        paymentAmount: 6000,
        paidAmount: 0,
        unpaidAmount: 6000,
        refundedAmount: 0,
        merchantDeliveredAt: 1700000000100,
        orderItemVOs: [{ id: '1', goodsDocumentId: 'g1', skuId: 's1', goodsName: '洗洁精', buyQuantity: 2, returnedQuantity: 0, actualPrice: 3000 }],
      },
    },
    wholesale_points_accounts: {},
    wholesale_points_ledger: {},
  };
  const db = makeDb(store);

  // 部分退货不允许勾选退运费
  const rejectPartialFreight = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo: '900000000000000101',
    requestId: 'ret-freight-part-0001',
    items: [{ itemId: '1', skuId: 's1', quantity: 1 }],
    refundFreight: true,
    restock: false,
  });
  assert.equal(rejectPartialFreight.code, 'INVALID_REQUEST');
  assert.equal(store.wholesale_orders.paidOrder.freightFee, 1500);

  // 全部退货勾选同时退还运费 → 运费归零并计入待退款，再退清变为全额退款(4)
  const fullWithFreight = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo: '900000000000000101',
    requestId: 'ret-freight-full-0001',
    items: [{ itemId: '1', skuId: 's1', quantity: 2 }],
    refundFreight: true,
    reason: '整单退货退运费',
    restock: true,
  });
  assert.equal(fullWithFreight.code, 'OK');
  assert.equal(store.wholesale_orders.paidOrder.orderStatus, 90);
  assert.equal(store.wholesale_orders.paidOrder.freightFee, 0);
  assert.equal(store.wholesale_orders.paidOrder.paymentAmount, 0);
  assert.equal(store.wholesale_orders.paidOrder.refundDueAmount, 22000);
  assert.equal(store.wholesale_orders.paidOrder.returnRecords[0].refundFreight, true);
  assert.equal(store.wholesale_orders.paidOrder.returnRecords[0].refundedFreightFee, 1500);

  // 幂等校验：同一 requestId 篡改 refundFreight 应被拦截
  const tamperedRetry = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo: '900000000000000101',
    requestId: 'ret-freight-full-0001',
    items: [{ itemId: '1', skuId: 's1', quantity: 2 }],
    refundFreight: false,
    reason: '整单退货退运费',
    restock: true,
  });
  assert.equal(tamperedRetry.code, 'INVALID_REQUEST');

  const refundDone = await handleRequest(db, 'admin-1', {
    action: 'orders.refundOffline',
    orderNo: '900000000000000101',
    requestId: 'refund-freight-full-01',
    amount: 22000,
    method: 'transfer',
    note: '全退含运费',
  });
  assert.equal(refundDone.code, 'OK');
  assert.equal(store.wholesale_orders.paidOrder.payStatus, 4);
  assert.equal(store.wholesale_orders.paidOrder.refundDueAmount, 0);

  // 未付款已交货单全退后，payStatus 应保持 0（未付款），不可错标为 2（已付清）
  const unpaidFull = await handleRequest(db, 'admin-1', {
    action: 'orders.return',
    orderNo: '900000000000000102',
    requestId: 'ret-unpaid-full-0001',
    items: [{ itemId: '1', skuId: 's1', quantity: 2 }],
    restock: true,
  });
  assert.equal(unpaidFull.code, 'OK');
  assert.equal(store.wholesale_orders.unpaidDelivered.orderStatus, 90);
  assert.equal(store.wholesale_orders.unpaidDelivered.paymentAmount, 0);
  assert.equal(store.wholesale_orders.unpaidDelivered.unpaidAmount, 0);
  assert.equal(store.wholesale_orders.unpaidDelivered.payStatus, 0);
});

test('receiveOffline after refund, complete amount guards, sorted stock locking, legacy returns, hide 90, and return request parity', async () => {
  const { releaseOrConsume, restockOrderItems } = require('../../cloudfunctions/wholesale_admin/order-stock');
  const { releaseOrConsume: orderReleaseOrConsume } = require('../../cloudfunctions/wholesale_order/order-stock');

  // 1. orders.receiveOffline 兼容部分退款后(payStatus=3)补收尾款并结单为「订单完成」
  const prevEnv = process.env.WHOLESALE_OFFLINE_RECEIPTS;
  process.env.WHOLESALE_OFFLINE_RECEIPTS = 'true';
  try {
    const store = {
      wholesale_admins: { a1: { uid: 'admin-1', role: 'admin', enabled: true } },
      wholesale_payment_records: {},
      wholesale_points_accounts: {},
      wholesale_points_ledger: {},
      wholesale_goods: {
        gA: { spuId: '1', title: 'A', skuList: [{ skuId: 'sa', stockQuantity: 10, lockedStockQuantity: 2 }] },
        gB: { spuId: '2', title: 'B', skuList: [{ skuId: 'sb', stockQuantity: 10, lockedStockQuantity: 2 }] },
      },
      wholesale_orders: {
        partialRefundDue: {
          _openid: 'cust-1',
          orderNo: '900000000000000201',
          orderStatus: 40,
          orderStatusName: '已交货·待结算',
          paymentMethod: 'offline',
          payStatus: 3,
          paymentAmount: 5000,
          paidAmount: 4000,
          refundedAmount: 2000,
          unpaidAmount: 3000,
          refundDueAmount: 0,
          merchantDeliveredAt: 1700000000100,
          orderItemVOs: [{ id: '1', goodsDocumentId: 'gA', skuId: 'sa', buyQuantity: 1, actualPrice: 5000 }],
        },
        unconfirmedPaid: {
          _openid: 'cust-1',
          orderNo: '900000000000000202',
          orderStatus: 40,
          orderStatusName: '送货中',
          paymentMethod: 'offline',
          payStatus: 1,
          paymentAmount: 5000,
          paidAmount: 2000,
          unpaidAmount: 3000,
          orderItemVOs: [{ id: '1', goodsDocumentId: 'gA', skuId: 'sa', buyQuantity: 1, actualPrice: 5000 }],
        },
        legacyPartial: {
          _openid: 'cust-1',
          orderNo: '900000000000000203',
          orderStatus: 50,
          orderStatusName: '订单完成',
          paymentMethod: 'offline',
          payStatus: 2,
          totalAmount: 10000,
          goodsAmountApp: 10000,
          paymentAmount: 10000,
          paidAmount: 10000,
          unpaidAmount: 0,
          returnedAmount: 3000,
          pointsGrantedAt: 1700000000100,
          pointsGrantedAmount: 10,
          pointsClawedBackAmount: 0,
          merchantDeliveredAt: 1700000000100,
          merchantCompletedAt: 1700000000150,
          orderItemVOs: [{ id: '1', goodsDocumentId: 'gA', skuId: 'sa', goodsName: 'A', buyQuantity: 3, returnedQuantity: 1, actualPrice: 3000, earnedPoints: 10 }],
        },
        returnedSettled: {
          _openid: 'cust-1',
          orderNo: '900000000000000204',
          orderStatus: 90,
          orderStatusName: '已退货',
          paymentMethod: 'offline',
          payStatus: 4,
          paymentAmount: 0,
          paidAmount: 3000,
          refundedAmount: 3000,
          unpaidAmount: 0,
          refundDueAmount: 0,
          hiddenByUser: false,
        },
        returnedUnsettled: {
          _openid: 'cust-1',
          orderNo: '900000000000000205',
          orderStatus: 90,
          orderStatusName: '已退货',
          paymentMethod: 'offline',
          payStatus: 3,
          paymentAmount: 1500,
          paidAmount: 4500,
          refundedAmount: 1000,
          unpaidAmount: 0,
          refundDueAmount: 2000,
          hiddenByUser: false,
        },
      },
    };
    const db = makeDb(store);

    const rec = await handleRequest(db, 'admin-1', {
      action: 'orders.receiveOffline',
      orderNo: '900000000000000201',
      requestId: '11111111-1111-1111-1111-111111111111',
      amount: 3000,
      method: 'transfer',
      note: '补收尾款',
    });
    assert.equal(rec.code, 'OK');
    assert.equal(store.wholesale_orders.partialRefundDue.orderStatus, 50);
    assert.equal(store.wholesale_orders.partialRefundDue.orderStatusName, '订单完成');
    assert.equal(store.wholesale_orders.partialRefundDue.unpaidAmount, 0);
    assert.equal(store.wholesale_orders.partialRefundDue.paidAmount, 7000);
    assert.equal(store.wholesale_orders.partialRefundDue.payStatus, 3);

    // 2. orders.complete 拦截超额实收与覆盖历史已收金额
    const overpaid = await handleRequest(db, 'admin-1', {
      action: 'orders.complete',
      orderNo: '900000000000000202',
      paidAmount: 6000,
    });
    assert.equal(overpaid.code, 'INVALID_REQUEST');
    const underpaid = await handleRequest(db, 'admin-1', {
      action: 'orders.complete',
      orderNo: '900000000000000202',
      paidAmount: 1000,
    });
    assert.equal(underpaid.code, 'INVALID_REQUEST');

    // 3. order-stock 多商品按文档 ID 升序加锁
    const accessOrder = [];
    const trackingDb = {
      command: db.command,
      collection(name) {
        const col = db.collection(name);
        return {
          doc(id) {
            const inner = col.doc(id);
            return {
              async get() { accessOrder.push(`get:${id}`); return inner.get(); },
              async update(patch) { accessOrder.push(`upd:${id}`); return inner.update(patch); },
            };
          },
        };
      },
    };
    const itemsBA = [
      { goodsDocumentId: 'gB', skuId: 'sb', buyQuantity: 1 },
      { goodsDocumentId: 'gA', skuId: 'sa', buyQuantity: 1 },
    ];
    assert.equal(await releaseOrConsume(trackingDb, trackingDb, itemsBA, false), true);
    assert.deepEqual(accessOrder, ['get:gA', 'get:gB', 'upd:gA', 'upd:gB']);
    accessOrder.length = 0;
    assert.equal(await restockOrderItems(trackingDb, trackingDb, itemsBA), true);
    assert.deepEqual(accessOrder, ['get:gA', 'get:gB', 'upd:gA', 'upd:gB']);
    accessOrder.length = 0;
    assert.equal(await orderReleaseOrConsume(trackingDb, trackingDb, itemsBA, true), true);
    assert.deepEqual(accessOrder, ['get:gA', 'get:gB', 'upd:gA', 'upd:gB']);

    // 4. 历史旧单（仅有 earnedPoints 无 unitPoints + 旧部分退货未扣减 paymentAmount）
    const legacyRet = await handleRequest(db, 'admin-1', {
      action: 'orders.return',
      orderNo: '900000000000000203',
      requestId: 'ret-legacy-cont-0001',
      items: [{ itemId: '1', skuId: 'sa', quantity: 2 }],
      reason: '退剩余',
      restock: false,
    });
    assert.equal(legacyRet.code, 'OK');
    assert.equal(store.wholesale_orders.legacyPartial.paymentAmount, 1000);
    assert.equal(store.wholesale_orders.legacyPartial.refundDueAmount, 9000);
    assert.equal(store.wholesale_orders.legacyPartial.goodsAmountApp, 1000);
    // 10 分 / 3 件 => unitPoints=3，已退 1 件 => 剩余 2 件补余数应扣回 10 - 3*1 = 7 分
    assert.equal(legacyRet.data.clawbackPoints, 7);

    // 5. hideOrder 允许已结清的 90 订单隐藏，拦截未结清的 90 订单
    const hideMod = { exports: {} };
    const stubs = {
      'wx-server-sdk': { init() {}, DYNAMIC_CURRENT_ENV: 'test', getWXContext: () => ({ OPENID: 'cust-1' }) },
      '@cloudbase/node-sdk': { init: () => ({ database: () => db }) },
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
      exports: hideMod.exports,
      module: hideMod,
      require: (id) => stubs[id] || require(id),
      console,
      process: { env: { TCB_ENV: 'test', CLOUDBASE_APIKEY: 'fixture' } },
    });
    const okHide = await hideMod.exports.main({ action: 'hide', args: [{ orderNo: '900000000000000204' }] });
    assert.equal(okHide.success, true);
    assert.equal(store.wholesale_orders.returnedSettled.hiddenByUser, true);
    const blockedHide = await hideMod.exports.main({ action: 'hide', args: [{ orderNo: '900000000000000205' }] });
    assert.equal(blockedHide.success, false);
    assert.equal(store.wholesale_orders.returnedUnsettled.hiddenByUser, false);

    // 6. applyReturnRequest 拦截未交货却已收款的 40 订单
    await assert.rejects(
      applyReturnRequest(db, 'cust-1', {
        orderNo: '900000000000000202',
        items: [{ itemId: '1', skuId: 'sa', quantity: 1 }],
        reason: '不想要了',
      }),
      /当前订单状态不支持申请退货/,
    );
  } finally {
    if (prevEnv === undefined) delete process.env.WHOLESALE_OFFLINE_RECEIPTS;
    else process.env.WHOLESALE_OFFLINE_RECEIPTS = prevEnv;
  }
});
