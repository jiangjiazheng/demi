const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { createRequire } = require('node:module');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');
const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');
const { createOrder } = require('../../cloudfunctions/wholesale_order/checkout');
const { cancelOrder } = require('../../cloudfunctions/wholesale_order/cancellation');
const { quoteTiers } = require('../../cloudfunctions/wholesale_order/pricing');
const { issuePricingReference } = require('../../cloudfunctions/wholesale_order/pricing-reference');
const { validRows, effectiveTiers, customerKey, referenceKey } = require('../../cloudfunctions/wholesale_order/pricing-rules');

const custom = 'role_' + 'a'.repeat(32);
const baseline = [25, 30, 40, 50, 60];
const reduced = [25, 25, 35, 45, 55];
const tier = (role, minimum, prices) => ({
  role, minimum, prices: prices.map((price, idx) => ({ id: String(baseline[idx]), price })),
});
const rows = [tier('retail', 1, baseline), tier('retail', 5, reduced), tier(custom, 1, reduced)];
const product = (id, spuId, title, prices) => ({
  _id: id, spuId, title, isPutOnSale: 1, minSalePrice: Math.min(...prices), maxSalePrice: Math.max(...prices),
  skuList: prices.map((price, idx) => ({
    skuId: String(baseline[idx]), priceInfo: [{ priceType: 1, price }], stockInfo: { stockQuantity: 20 },
  })),
});

function fixture({ failWrite = () => false } = {}) {
  let data = {
    wholesale_goods: {
      fixture: product('fixture', 'fixture-spu', '亮树20kg', baseline),
      other: product('other', 'other-spu', '原价商品', [27, 32, 42, 52, 62]),
    },
    wholesale_admins: { admin: { uid: 'admin', role: 'admin', enabled: true } },
    wholesale_addresses: { retail: { _openid: 'retail-user' }, large: { _openid: 'large-user' } },
    wholesale_orders: { previous: { orderNo: 'previous', _openid: 'large-user' } },
    wholesale_categories: { tree: { items: [] } },
    wholesale_settings: {},
    wholesale_pricing_rules: {},
    wholesale_pricing_roles: { catalog: { roles: [{ id: custom, name: '团购' }] } },
    wholesale_cart: {},
    wholesale_mail_outbox: {},
    wholesale_number_sequences: { goods: { last: 10000000 }, orders: { date: '00000000', last: 0 } },
  };

  const resolveDb = (getData, clientOpenid = 'retail-user') => ({
    serverDate: () => new Date(),
    command: {
      and: (clauses) => (doc) => clauses.every((clause) => match(doc, clause, clientOpenid)),
      or: (clauses) => (doc) => clauses.some((clause) => match(doc, clause, clientOpenid)),
      in: (values) => (value) => values.includes(value),
      exists: (exists) => (value) => (value !== undefined) === exists,
      nin: (values) => (value) => !values.includes(value),
      set: (value) => value,
    },
    collection(name) {
      const table = () => getData()[name];
      function query(filter = {}, skip = 0, count = Infinity) {
        return {
          where: (next) => query(next, skip, count),
          limit: (limit) => query(filter, skip, limit),
          skip: (offset) => query(filter, offset, count),
          field: () => query(filter, skip, count),
          orderBy: () => query(filter, skip, count),
          async get() {
            const docs = Object.entries(table()).map(([id, doc]) => ({ ...doc, _id: id }));
            return { data: structuredClone(docs.filter((doc) => match(doc, filter, clientOpenid)).slice(skip, skip + count)) };
          },
        };
      }
      return {
        ...query(),
        doc(id) {
          return {
            async get() { return { data: structuredClone(table()[id] ?? null) }; },
            async set(value) {
              if (failWrite(name, id)) throw new Error('fixture write failure');
              table()[id] = structuredClone(value);
            },
            async update(patch) {
              Object.assign(table()[id], structuredClone(patch.data ?? patch));
              return { updated: 1, stats: { updated: 1 } };
            },
            async remove() {
              delete table()[id];
              return { deleted: 1, stats: { removed: 1 } };
            },
          };
        },
      };
    },
  });

  function match(doc, filter, clientOpenid) {
    if (typeof filter === 'function') return filter(doc);
    return Object.entries(filter).every(([key, value]) => typeof value === 'function'
      ? value(doc[key]) : doc[key] === (value === '{openid}' ? clientOpenid : value));
  }

  const db = resolveDb(() => data);
  let revision = 0;
  let conflicts = 0;
  db.runTransaction = async (callback) => {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = revision;
      const snapshot = structuredClone(data);
      const result = await callback(resolveDb(() => snapshot));
      if (revision !== before) {
        conflicts += 1;
        continue;
      }
      data = snapshot;
      revision += 1;
      return result;
    }
    throw new Error('fixture transaction conflict');
  };
  db.transactionConflicts = () => conflicts;
  db.asClient = (openid) => resolveDb(() => data, openid);
  const manage = (action, payload = {}) => handleRequest(db, 'admin', { action, ...payload });
  async function configure(priceRows = rows) {
    const detail = (await manage('goods.detail', { id: 'fixture' })).data;
    return manage('goods.save', {
      id: detail.id, revision: detail.revision, value: { ...detail.value, pricingRows: priceRows },
    });
  }
  return { db, manage, configure, data: () => data };
}

const orderByNumber = (data, orderNo) => Object.values(data.wholesale_orders).find(order => order.orderNo === orderNo);

const line = (sku, quantity, spuId = 'fixture-spu') => ({ skuId: String(sku), quantity, spuId, price: 1 });
function payload(lines, totalAmount, address = 'retail') {
  return {
    requestId: 'offline-pricing-test', goodsRequestList: lines, totalAmount,
    userAddressReq: { addressId: address }, pricingRole: custom, openid: 'large-user',
  };
}

async function previewInput(request, lines, address = 'retail') {
  const input = payload(lines, 0, address);
  const { data } = await request('fetchSettleDetail', input);
  input.totalAmount = data.totalPayAmount;
  input.expectedLines = data.storeGoodsList.flatMap(({ skuDetailVos }) =>
    skuDetailVos.map(({ spuId, skuId, quantity, settlePrice }) => ({ spuId, skuId, quantity, price: settlePrice })));
  return input;
}

const fiveSkuDraft = {
  title: '批发清洁用品',
  primaryImage: 'https://example.com/goods.png',
  skus: [
    { name: '  20kg 桶  ', price: 6000, stock: 20 },
    { name: '5kg 桶', price: 2500, stock: 15 },
    { name: '10kg 桶', price: 4000, stock: 10 },
    { name: '15kg 桶', price: 5000, stock: 5 },
    { name: '25kg 桶', price: 7500, stock: 0 },
  ],
};

test('goods.create persists five SKUs in one product and exposes them to the editor', async () => {
  const { manage, data } = fixture();
  const before = Object.keys(data().wholesale_goods);
  const created = await manage('goods.create', { ...fiveSkuDraft, isPutOnSale: 1, paymentMethod: 'wechat' });
  assert.equal(created.code, 'OK');
  const { id } = created.data;
  assert.deepEqual(Object.keys(data().wholesale_goods), [...before, id]);
  const goods = data().wholesale_goods[id];
  assert.equal(goods.spuId, '10000001');
  assert.equal(created.data.spuId, goods.spuId);
  assert.notEqual(goods.spuId, id);
  const found = (await manage('goods.list', { productId: goods.spuId })).data;
  assert.deepEqual(found.rows.map(row => row.id), [id]);
  assert.equal(goods.isPutOnSale, 0);
  assert.equal(goods.paymentMethod, 'offline');
  assert.deepEqual(goods.images, [fiveSkuDraft.primaryImage]);
  assert.deepEqual([goods.minSalePrice, goods.maxSalePrice], [2500, 7500]);
  assert.equal(goods.specList.length, 1);
  const [{ specId, specValueList }] = goods.specList;
  const ids = goods.skuList.map(({ skuId }) => skuId);
  const valueIds = specValueList.map(({ specValueId }) => specValueId);
  assert.equal(ids.length, 5);
  assert.equal(valueIds.length, 5);
  assert.equal(new Set([id, specId, ...ids, ...valueIds]).size, 12);
  const detail = (await manage('goods.detail', { id })).data;
  fiveSkuDraft.skus.forEach(({ name, price, stock }, index) => {
    assert.equal(specValueList[index].specValue, name.trim());
    assert.deepEqual(goods.skuList[index].specInfo, [{ specId, specValueId: valueIds[index] }]);
    assert.equal(goods.skuList[index].price, price);
    assert.equal(goods.skuList[index].stockQuantity, stock);
    assert.deepEqual(detail.skus[index], { id: ids[index], stock, specs: `规格 ${name.trim()}` });
    assert.deepEqual(detail.value.prices[index], { id: ids[index], price });
  });
});

test('goods.create validates the whole request before writing and rejects non-admins', async () => {
  const { db, manage, data } = fixture();
  const before = structuredClone(data());
  const { skus } = fiveSkuDraft;
  const withLastSku = (patch) => ({ skus: [...skus.slice(0, 4), { ...skus[4], ...patch }] });
  for (const invalid of [
    { title: ' ' }, { primaryImage: 'http://example.com/bad.png' },
    { skus: null }, { skus: {} }, { skus: [] }, { skus: [...skus, skus[0]] },
    { skus: [...skus.slice(0, 4), null] }, { skus: Array(5) },
    withLastSku({ name: ' ' }), withLastSku({ name: ' 5kg 桶  ' }), withLastSku({ name: 'a'.repeat(81) }),
    withLastSku({ price: 99.5 }), withLastSku({ price: '7500' }), withLastSku({ price: -1 }),
    withLastSku({ stock: -1 }), withLastSku({ stock: 0.5 }), withLastSku({ stock: Number.MAX_SAFE_INTEGER + 1 }),
  ]) {
    assert.equal((await manage('goods.create', { ...fiveSkuDraft, ...invalid })).code, 'INVALID_REQUEST');
    assert.deepEqual(data(), before);
  }
  assert.equal((await handleRequest(db, 'retail-user', { ...fiveSkuDraft, action: 'goods.create', uid: 'admin' })).code, 'FORBIDDEN');
  assert.deepEqual(data(), before);
});

test('goods.create keeps the original single-SKU request and document shape', async () => {
  const { manage, data } = fixture();
  const created = await manage('goods.create', { title: ' 单款商品 ', price: 1250, stock: 0 });
  assert.equal(created.code, 'OK');
  const { id } = created.data;
  assert.deepEqual(data().wholesale_goods[id], {
    spuId: '10000001', title: '单款商品', primaryImage: '', images: [], desc: [], specList: [],
    skuList: [{ skuId: id, specInfo: [], price: 1250, stockQuantity: 0 }],
    storeId: '1', storeName: '德米',
    minSalePrice: 1250, maxSalePrice: 1250, isPutOnSale: 0, paymentMethod: 'offline',
  });
});

test('goods.create defaults only omitted stock and preserves explicit zero', async () => {
  const { manage, data } = fixture();
  const single = await manage('goods.create', { title: '默认库存', price: 100 });
  assert.equal(data().wholesale_goods[single.data.id].skuList[0].stockQuantity, 1000);
  const multi = await manage('goods.create', { title: '组合库存', skus: [
    { name: '默认', price: 100 }, { name: '明确为零', price: 100, stock: 0 },
  ] });
  assert.deepEqual(data().wholesale_goods[multi.data.id].skuList.map(sku => sku.stockQuantity), [1000, 0]);
  assert.equal((await manage('goods.create', { title: '非法库存', price: 100, stock: null })).code, 'INVALID_REQUEST');
});

test('goods numbers increment while public order references hide volume and keep retries idempotent', async () => {
  const { manage, db, data } = fixture();
  const first = await manage('goods.create', { title: '第一款', price: 100 });
  const second = await manage('goods.create', { title: '第二款', price: 100 });
  assert.deepEqual([first.data.spuId, second.data.spuId], ['10000001', '10000002']);
  const input = payload([line(60, 1, 'other-spu')], 62);
  assert.equal((await createOrder(db, 'retail-user', { ...input, totalAmount: 1 })).code, 'PRICE_CHANGED');
  assert.equal(data().wholesale_number_sequences.orders.last, 0);
  const order = await createOrder(db, 'retail-user', input);
  assert.match(order.data.orderNo, /^9\d{17}$/);
  const next = await createOrder(db, 'retail-user', { ...input, requestId: input.requestId + '-second' });
  assert.match(next.data.orderNo, /^9\d{17}$/);
  assert.notEqual(next.data.orderNo, order.data.orderNo);
  assert.deepEqual(await createOrder(db, 'retail-user', { requestId: input.requestId }), order);
  assert.equal(data().wholesale_number_sequences.orders.last, 0);
  assert.equal(data().wholesale_goods.other.skuList[4].lockedStockQuantity, 2);
  const detail = await manage('orders.detail', { orderNo: order.data.orderNo });
  assert.equal(detail.code, 'OK');
});

test('old order retries return the original number without allocating a new one', async () => {
  const { db, data } = fixture();
  const openid = 'retail-user';
  const requestId = 'existing-offline-order';
  const legacy = createHash('sha256').update(JSON.stringify([openid, requestId])).digest('hex').slice(0, 24);
  data().wholesale_orders[legacy] = { _openid: openid, orderNo: legacy };
  const result = await createOrder(db, openid, { requestId });
  assert.equal(result.data.orderNo, legacy);
  assert.equal(data().wholesale_number_sequences.orders.last, 0);
});

test('new SKUs combine at five buckets in the real preview and checkout pricing', async () => {
  const { db, manage, data } = fixture();
  const { data: { id } } = await manage('goods.create', fiveSkuDraft);
  const { value, revision } = (await manage('goods.detail', { id })).data;
  const [large, small] = value.prices;
  const pricingRows = [
    { role: 'retail', minimum: 1, prices: value.prices },
    { role: 'retail', minimum: 5, prices: [{ ...large, price: 5500 }, ...value.prices.slice(1)] },
  ];
  const saved = await manage('goods.save', { id, revision, value: { ...value, onSale: true, pricingRows } });
  assert.equal(saved.code, 'OK');
  const edited = (await manage('goods.detail', { id })).data;
  assert.deepEqual(edited.value.pricingRows, pricingRows);
  assert.deepEqual(edited.value.prices, value.prices);

  const request = await clientRequest(db, 'retail-user');
  const spuId = data().wholesale_goods[id].spuId;
  const four = [line(large.id, 4, spuId)];
  for (const { lines, total, prices } of [
    { lines: four, total: 24000, prices: [6000] },
    { lines: [...four, line(small.id, 1, spuId)], total: 24500, prices: [5500, 2500] },
  ]) {
    const input = await previewInput(request, lines);
    assert.equal(input.totalAmount, total);
    assert.deepEqual(input.expectedLines.map(({ price }) => price), prices);
    const created = await createOrder(db, 'retail-user', { ...input, requestId: `${input.requestId}-${lines.length}` });
    assert.equal(created.code, 'Success');
    const order = orderByNumber(data(), created.data.orderNo);
    assert.equal(order.totalAmount, total);
    assert.deepEqual(order.orderItemVOs.map(({ actualPrice }) => actualPrice), prices);
    assert.deepEqual(order.orderItemVOs.map(({ specifications }) => specifications[0].specValue),
      fiveSkuDraft.skus.slice(0, lines.length).map(({ name }) => name.trim()));
  }
  const [largeStock, smallStock] = data().wholesale_goods[id].skuList;
  assert.deepEqual([largeStock.stockQuantity, smallStock.stockQuantity], [12, 14]);
});

test('shared validation and effective tiers, including retail fallback and no stacking', () => {
  const copy = (fn) => readFileSync(resolve(__dirname, '../../cloudfunctions', fn, 'pricing-rules.js'), 'utf8');
  assert.equal(copy('wholesale_order'), copy('wholesale_admin'));
  const skus = product('fixture', 'fixture-spu', 'fixture', baseline).skuList;
  assert.equal(validRows(rows, skus), true);
  for (const invalid of [
    [rows[1]], [...rows, rows[0]], [tier('admin', 1, baseline), ...rows],
    [tier('retail', 1, [25, 30]), ...rows.slice(1)], [tier('retail', 1, [25, 30, 40, 50, 0.5])],
    [tier('retail', 1, [25, 30, 40, 50, -1])], [...rows, tier('retail', 0, reduced)],
    [{ ...rows[0], prices: [{ id: 'stale', price: 25 }, ...rows[0].prices.slice(1)] }],
    [{ ...rows[0], prices: [rows[0].prices[1], ...rows[0].prices.slice(1)] }],
  ]) assert.equal(validRows(invalid, skus), false);
  const largeAtTen = [...rows.slice(0, 2), tier(custom, 10, reduced), tier(custom, 20, baseline)];
  assert.deepEqual(effectiveTiers(largeAtTen, custom).map(({ minimum }) => minimum), [20, 10, 5, 1]);
  assert.deepEqual(effectiveTiers(rows, custom).map(({ minimum }) => minimum), [1]);
  assert.deepEqual(effectiveTiers(rows, 'unknown'), effectiveTiers(rows, 'retail'));
});

test('admin revision, protected storage and role assignment use verified order ownership', async () => {
  const { db, manage, configure, data } = fixture();
  assert.equal((await configure([rows[1]])).code, 'INVALID_REQUEST');
  assert.equal(data().wholesale_goods.fixture.pricingRevision, undefined);
  assert.equal((await configure()).code, 'OK');
  const goods = data().wholesale_goods.fixture;
  assert.deepEqual(goods.skuList.map((sku) => sku.priceInfo[0].price), baseline);
  assert.ok(goods.skuList.every((sku) => sku.stockInfo.stockQuantity === 20));
  assert.equal(goods.pricingRows, undefined);
  assert.equal(data().wholesale_pricing_rules.fixture.revision, goods.pricingRevision);
  assert.equal((await handleRequest(db, 'large-user', { action: 'goods.detail', id: 'fixture' })).code, 'FORBIDDEN');
  assert.equal((await handleRequest(db, 'large-user', {
    action: 'customers.pricing.save', orderNo: 'previous', role: custom,
  })).code, 'FORBIDDEN');
  assert.equal((await manage('customers.pricing.save', { orderNo: 'previous', role: 'admin' })).code, 'INVALID_REQUEST');
  assert.equal((await manage('customers.pricing.save', { orderNo: 'unknown', role: custom })).code, 'NOT_FOUND');
  assert.equal((await manage('customers.pricing.get', { orderNo: 'previous' })).data.role, 'retail');
  await manage('customers.pricing.save', { orderNo: 'previous', role: custom, openid: 'retail-user' });
  const [retail] = await quoteTiers(db, 'retail-user', ['fixture']);
  const [large] = await quoteTiers(db, 'large-user', ['fixture']);
  assert.deepEqual(retail.tiers.map(({ minimum }) => minimum), [5, 1]);
  assert.deepEqual(large.tiers, [{ minimum: 1, prices: rows[2].prices }]);
  assert.deepEqual(Object.keys(large).sort(), ['id', 'revision', 'tiers']);
  assert.equal(large.tiers[0].role, undefined);
  assert.deepEqual(Object.keys(data().wholesale_admins), ['admin']);
  await manage('customers.pricing.save', { orderNo: 'previous', role: 'retail' });
  assert.deepEqual((await quoteTiers(db, 'large-user', ['fixture']))[0].tiers, retail.tiers);
  const edit = (await manage('goods.detail', { id: 'fixture' })).data;
  assert.equal((await configure([tier('retail', 1, reduced), ...rows.slice(1)])).code, 'OK');
  assert.equal(data().wholesale_goods.fixture.maxSalePrice, 55);
  assert.equal((await manage('goods.save', { id: 'fixture', revision: edit.revision, value: edit.value })).code, 'CONFLICT');
  assert.equal(data().wholesale_goods.other.maxSalePrice, 62);
  data().wholesale_goods.fixture.skuList.pop();
  await assert.rejects(quoteTiers(db, 'retail-user', ['fixture']), /阶梯价格配置有误/);
});

for (const { name, lines, total, prices, large } of [
  { name: 'retail mixed SKUs', lines: [line(60, 3), line(50, 2)], total: 255, prices: [55, 45] },
  { name: 'unchanged 25 SKU counts', lines: [line(60, 4), line(25, 1)], total: 245, prices: [55, 25] },
  { name: 'four sale units retain baseline', lines: [line(60, 3), line(50, 1)], total: 230, prices: [60, 50] },
  { name: 'different products do not combine', lines: [line(60, 4), line(25, 1, 'other-spu')], total: 267, prices: [60, 27] },
  { name: 'document and SPU aliases combine once', lines: [line(60, 2), line(50, 2), line(60, 1, 'fixture')], total: 255, prices: [55, 45] },
  { name: 'assigned custom role qualifies at one', lines: [line(60, 1)], total: 55, prices: [55], large: true },
]) {
  test('checkout: ' + name, async () => {
    const { db, configure, manage, data } = fixture();
    await configure();
    if (large) await manage('customers.pricing.save', { orderNo: 'previous', role: custom });
    const openid = large ? 'large-user' : 'retail-user';
    const input = await previewInput(await clientRequest(db, openid), lines, large ? 'large' : 'retail');
    assert.equal(input.totalAmount, total);
    input.expectedLines.reverse();
    if (name === 'document and SPU aliases combine once') {
      input.expectedLines = [
        { ...line(50, 2, 'fixture'), price: 45 },
        { ...line(60, 3, 'fixture'), price: 55 },
      ];
    }
    const { data: result } = await createOrder(db, openid, input);
    const order = orderByNumber(data(), result.orderNo);
    assert.equal(order.totalAmount, total);
    assert.deepEqual(order.orderItemVOs.map(({ actualPrice }) => actualPrice), prices);
    for (const item of order.orderItemVOs) {
      const sku = data().wholesale_goods[item.goodsDocumentId].skuList.find(({ skuId }) => skuId === item.skuId);
      assert.equal(sku.stockInfo.stockQuantity, 20 - item.buyQuantity);
      assert.equal(sku.lockedStockQuantity, item.buyQuantity);
    }
    await configure([tier('retail', 1, reduced), ...rows.slice(1)]);
    assert.deepEqual((await createOrder(db, openid, payload(lines, total))).data, result);
    assert.deepEqual(orderByNumber(data(), result.orderNo).orderItemVOs.map(({ actualPrice }) => actualPrice), prices);
  });
}

test('orders reject tampered prices, stale SKU, invalid quantity and inconsistent private config', async () => {
  const { db, configure, data } = fixture();
  await configure();
  const order = (lines, total) => createOrder(db, 'retail-user', payload(lines, total));
  assert.equal((await order([line(60, 1)], 55)).code, 'PRICE_CHANGED');
  await assert.rejects(order([line(99, 1)], 1), /规格不存在/);
  for (const quantity of [0, -1, 1.2, true, 10000]) await assert.rejects(order([line(60, quantity)], 1), /数量无效/);
  delete data().wholesale_pricing_rules.fixture;
  await assert.rejects(quoteTiers(db, 'retail-user', ['fixture']), /阶梯价格配置有误/);
  await assert.rejects(order([line(60, 1)], 60), /阶梯价格配置有误/);
  assert.deepEqual(Object.keys(data().wholesale_orders), ['previous']);
  assert.equal(data().wholesale_goods.fixture.skuList[4].stockInfo.stockQuantity, 20);
});

test('mini program detail, cart selection, and checkout use authorized tiers; legacy skips the quote', async () => {
  const source = (path) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
  const moduleUrl = (contents) => 'data:text/javascript;base64,' + Buffer.from(contents).toString('base64');
  const tiersUrl = moduleUrl(source('services/good/sku-pricing.js'));
  const { createCloudDatabaseRequest } = await import(moduleUrl(source('services/_utils/cloud-database.js')
    .replace("'../../common/product-image'", JSON.stringify(moduleUrl(source('common/product-image.js'))))
    .replace("'../good/sku-pricing'", JSON.stringify(tiersUrl))));
  const { db, manage, configure, data } = fixture();
  let quoteCount = 0;
  const request = (openid) => createCloudDatabaseRequest(db, async (action, [ids, partial]) => {
    assert.equal(action, 'pricing.quote');
    quoteCount += 1;
    return { data: await quoteTiers(db, openid, ids, partial) };
  });
  const retail = request('retail-user');
  assert.equal((await retail('fetchGood', 'other-spu')).maxSalePrice, 62);
  assert.equal(quoteCount, 0);
  await configure();
  await manage('customers.pricing.save', { orderNo: 'previous', role: custom });
  assert.equal((await retail('fetchGood', 'fixture-spu')).maxSalePrice, 60);
  assert.equal((await request('large-user')('fetchGood', 'fixture-spu')).maxSalePrice, 55);
  const products = [line(60, 3), line(50, 2)];
  data().wholesale_cart.cart = { _openid: 'retail-user', items: products.map((item) => ({ ...item, isSelected: true })) };
  const readCart = async () => (await retail('fetchCartGroupData', {})).data
    .storeGoods[0].promotionGoodsList[0].goodsPromotionList.map(({ price }) => price);
  assert.deepEqual(await readCart(), [55, 45]);
  const before = quoteCount;
  data().wholesale_cart.cart.items[1].isSelected = false;
  assert.deepEqual(await readCart(), [60, 50]);
  assert.equal(quoteCount, before + 1);
  assert.equal((await retail('fetchSettleDetail', { goodsRequestList: products })).data.totalPayAmount, 255);
});

test('custom role creation, rename and verified first purchase without any prior order', async () => {
  const { db, manage, configure, data } = fixture();
  const { data: role } = await manage('pricing.roles.save', { name: '  社区团购  ' });
  assert.match(role.id, /^role_[a-f0-9]{32}$/);
  assert.equal(role.name, '社区团购');
  assert.equal((await manage('pricing.roles.save', { name: '社区团购' })).code, 'INVALID_REQUEST');
  const fresh = 'first-time-wechat-user';
  data().wholesale_addresses.fresh = { _openid: fresh };
  assert.ok(!Object.values(data().wholesale_orders).some(({ _openid }) => _openid === fresh));
  const { reference } = await issuePricingReference(db, fresh);
  assert.match(reference, /^[a-f0-9]{32}$/);
  assert.ok(!JSON.stringify(data().wholesale_pricing_roles).includes(fresh));
  assert.equal((await handleRequest(db, fresh, { action: 'pricing.roles.list' })).code, 'FORBIDDEN');
  assert.equal((await handleRequest(db, fresh, {
    action: 'customers.pricing.save', reference, role: role.id,
  })).code, 'FORBIDDEN');
  assert.equal((await manage('customers.pricing.save', { openid: fresh, role: role.id })).code, 'INVALID_REQUEST');
  assert.equal((await manage('customers.pricing.get', { reference })).data.role, 'retail');
  const unknownRole = 'role_' + 'b'.repeat(32);
  assert.equal((await configure([...rows, tier(unknownRole, 1, reduced)])).code, 'INVALID_REQUEST');
  assert.equal((await manage('customers.pricing.save', { reference, role: unknownRole })).code, 'INVALID_REQUEST');
  assert.equal((await manage('customers.pricing.save', { reference, role: role.id, openid: 'retail-user' })).code, 'OK');
  assert.equal(data().wholesale_pricing_roles[customerKey(fresh)].role, role.id);
  assert.equal((await manage('customers.pricing.save', { reference, role: 'retail' })).code, 'NOT_FOUND');
  const expired = (await issuePricingReference(db, fresh)).reference;
  data().wholesale_pricing_roles[referenceKey(expired)].expiresAt = Date.now() - 1000;
  assert.equal((await manage('customers.pricing.save', { reference: expired, role: 'retail' })).code, 'NOT_FOUND');

  assert.equal((await configure([...rows, tier(role.id, 1, reduced)])).code, 'OK');
  const revision = data().wholesale_goods.fixture.pricingRevision;
  assert.deepEqual((await manage('pricing.roles.save', { id: role.id, name: '团购新名' })).data,
    { id: role.id, name: '团购新名' });
  assert.equal((await manage('goods.detail', { id: 'fixture' })).data.pricingRoles.find(({ id }) => id === role.id).name, '团购新名');
  assert.equal(data().wholesale_goods.fixture.pricingRevision, revision);
  const request = await clientRequest(db, fresh);
  assert.equal((await request('fetchGood', 'fixture-spu')).maxSalePrice, 55);
  data().wholesale_cart.first = { _openid: fresh, items: [{ ...line(60, 1), isSelected: true }] };
  const cart = (await request('fetchCartGroupData')).data;
  assert.equal(cart.storeGoods[0].promotionGoodsList[0].goodsPromotionList[0].price, 55);
  assert.equal((await request('fetchSettleDetail', { goodsRequestList: [line(60, 1)] })).data.totalPayAmount, 55);
  const { data: order } = await createOrder(db, fresh, await previewInput(request, [line(60, 1)], 'fresh'));
  assert.equal(orderByNumber(data(), order.orderNo).orderItemVOs[0].actualPrice, 55);
});

test('existing legacy largeCustomer pricing still works without offering it for new assignments', async () => {
  const { db, manage, configure, data } = fixture();
  const legacy = tier('largeCustomer', 1, reduced);
  assert.equal((await configure([...rows, legacy])).code, 'INVALID_REQUEST');
  assert.equal((await configure()).code, 'OK');
  data().wholesale_pricing_rules.fixture.rows.push(legacy);
  data().wholesale_pricing_roles[customerKey('large-user')] = { role: 'largeCustomer' };
  assert.equal((await manage('customers.pricing.get', { orderNo: 'previous' })).data.role, 'largeCustomer');
  assert.equal((await manage('customers.pricing.save', { orderNo: 'previous', role: 'largeCustomer' })).code, 'INVALID_REQUEST');
  assert.deepEqual((await quoteTiers(db, 'large-user', ['fixture']))[0].tiers, [{ minimum: 1, prices: legacy.prices }]);
  assert.equal((await configure([...rows, { ...legacy, minimum: 2 }])).code, 'OK');
});

async function clientRequest(db, openid, quote = quoteTiers) {
  const source = (path) => readFileSync(resolve(__dirname, '../..', path), 'utf8');
  const url = (contents) => 'data:text/javascript;base64,' + Buffer.from(contents).toString('base64');
  const tiers = url(source('services/good/sku-pricing.js'));
  const { createCloudDatabaseRequest } = await import(url(source('services/_utils/cloud-database.js')
    .replace("'../../common/product-image'", JSON.stringify(url(source('common/product-image.js'))))
    .replace("'../good/sku-pricing'", JSON.stringify(tiers))));
  return createCloudDatabaseRequest(db.asClient(openid), async (action, [ids, partial]) => {
    assert.equal(action, 'pricing.quote');
    return { data: await quote(db, openid, ids, partial) };
  });
}

for (const scenario of [
  { name: 'equal total, changed unit prices', lines: [line(60, 3), line(50, 3)],
    updated: tier('retail', 5, [25, 25, 35, 50, 50]), before: 300, after: 300, prices: [50, 50] },
  { name: 'five units after threshold moves from five to six', lines: [line(60, 3), line(50, 2)],
    updated: tier('retail', 6, reduced), before: 255, after: 280, prices: [60, 50] },
]) {
  test('checkout refresh: ' + scenario.name, async () => {
    const { db, configure, data } = fixture();
    await configure();
    data().wholesale_cart.cart = { _openid: 'retail-user', items: scenario.lines };
    const preview = await clientRequest(db, 'retail-user');
    const input = await previewInput(preview, scenario.lines);
    assert.deepEqual(input.expectedLines.map(({ price }) => price), [55, 45]);
    assert.equal(input.totalAmount, scenario.before);
    assert.equal((await configure([rows[0], scenario.updated, rows[2]])).code, 'OK');
    const before = structuredClone(data());
    const rejected = await createOrder(db, 'retail-user', { ...input, fromCart: true });
    assert.equal(rejected.code, 'PRICE_CHANGED');
    assert.deepEqual(rejected.data, {});
    assert.deepEqual(data(), before);

    const refreshed = await previewInput(preview, scenario.lines);
    assert.equal(refreshed.totalAmount, scenario.after);
    assert.deepEqual(refreshed.expectedLines.map(({ price }) => price), scenario.prices);
    const created = await createOrder(db, 'retail-user', { ...refreshed, fromCart: true });
    assert.equal(created.code, 'Success');
    assert.deepEqual(orderByNumber(data(), created.data.orderNo).orderItemVOs.map(({ actualPrice }) => actualPrice),
      scenario.prices);
    assert.deepEqual(data().wholesale_cart.cart.items, []);
  });
}

test('legacy create requires expectations for configured goods and keeps total guard for unconfigured goods', async () => {
  const { db, configure, data } = fixture();
  await configure();
  const create = (input) => createOrder(db, 'retail-user', input);
  const before = structuredClone(data());
  assert.equal((await create(payload([line(60, 3), line(50, 3)], 300))).code, 'PRICE_CHANGED');
  assert.equal((await create(payload([line(60, 1, 'other-spu')], 60))).code, 'PRICE_CHANGED');
  assert.deepEqual(data(), before);
  assert.equal((await create(payload([line(60, 1, 'other-spu')], 62))).code, 'Success');
  // Legacy multi-line order for unconfigured goods succeeds when totalAmount matches.
  assert.equal((await create(payload([line(60, 1, 'other-spu'), line(50, 1, 'other-spu')], 114))).code, 'Success');
});

test('confirm page blocks stale submits, retries quote explicitly and waits for rendered quote', async () => {
  const source = (file) => readFileSync(resolve(__dirname, '../../pages/order/order-confirm', file), 'utf8')
    .replace(/^import .*;$/gm, '');
  const quotes = [];
  const submits = [];
  const renders = [];
  const queue = (calls, params) => new Promise((resolve, reject) => calls.push({ params, resolve, reject }));
  let page;
  runInNewContext(source('pay.js').replace(/^export /gm, '') + '\n' + source('index.js'), {
    Page: (options) => { page = options; },
    config: { useMock: false },
    dataSource: { mode: 'cloud' },
    fetchSettleDetail: (params) => queue(quotes, params),
    dispatchCommitPay: (params) => queue(submits, params),
    wx: { showToast() {}, redirectTo() {} },
    Toast() {},
  });
  page.setData = (patch, callback) => {
    Object.assign(page.data, patch);
    if (callback) renders.push(callback);
  };
  const address = { addressId: 'retail' };
  const goods = { ...line(60, 1), storeId: '1' };
  const quote = (price) => ({ data: {
    userAddress: address, settleType: 1, totalPayAmount: price,
    storeGoodsList: [{ storeId: '1', skuDetailVos: [{ ...goods, skuSpecLst: [], settlePrice: price }] }],
  } });
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  page.handleOptionsParams({ goodsRequestList: [goods], userAddressReq: address });
  quotes[0].resolve(quote(55));
  await tick();
  renders.shift()();
  page.submitOrder();
  page.submitOrder();
  assert.equal(submits.length, 1);
  assert.equal(submits[0].params.expectedLines[0].price, 55);

  page.handleOptionsParams({});
  submits[0].resolve({ code: 'PRICE_CHANGED', data: {} });
  await tick();
  assert.equal(quotes.length, 3);
  quotes[2].reject(new Error('报价失败'));
  quotes[1].resolve(quote(55));
  await tick();
  assert.equal(page.data.quoteStatus, 'failed');
  assert.equal(page.data.orderCardList.length, 0);
  page.submitOrder();
  assert.equal(quotes.length, 4);
  assert.equal(quotes[3].params.userAddressReq.addressId, 'retail');
  quotes[3].resolve(quote(50));
  await tick();
  assert.equal(page.data.quoteStatus, 'review');
  page.submitOrder();
  assert.equal(submits.length, 1);
  renders.shift()();
  assert.equal(submits.length, 1);
  page.submitOrder();
  assert.equal(submits.length, 2);
  assert.equal(submits[1].params.requestId, submits[0].params.requestId);
  assert.equal(submits[1].params.expectedLines[0].price, 50);
  assert.equal(submits[1].params.totalAmount, 50);
  submits[1].resolve({ code: 'Success', data: {} });
  await tick();
  assert.equal(page.submittedOrderNo, undefined);
  page.setData({ settleDetailData: { ...page.data.settleDetailData, paymentMethod: 'wechat' } });
  page.submitOrder();
  assert.equal(submits.length, 2);
});

test('checkout rejects missing, extra, ambiguous split and wrong-quantity line expectations', async () => {
  const { db, data } = fixture();
  const input = payload([line(60, 2), line(60, 1, 'other-spu')], 182);
  const first = { ...line(60, 2, 'fixture'), price: 60 };
  const second = { ...line(60, 1, 'other'), price: 62 };
  const before = structuredClone(data());
  for (const expectedLines of [null, [], [first], [first, second, second],
    [{ ...first, quantity: 1 }, { ...first, quantity: 1, price: 61 }, second],
    [{ ...first, quantity: 1 }, { ...second, quantity: 2 }], [{ ...first, price: '60' }, second]]) {
    assert.equal((await createOrder(db, 'retail-user', { ...input, expectedLines })).code, 'PRICE_CHANGED');
  }
  assert.deepEqual(data(), before);
  const split = { ...first, quantity: 1 };
  assert.equal((await createOrder(db, 'retail-user', {
    ...input, expectedLines: [second, split, { ...split, spuId: 'fixture-spu' }],
  })).code, 'Success');
});

test('cart rejects aggregate quantity overflow and clears invalid merged rows', async () => {
  const { db, data } = fixture();
  const request = await clientRequest(db, 'retail-user');
  data().wholesale_goods.fixture.skuList[4].stockInfo.stockQuantity = 20000;
  const cart = data().wholesale_cart;
  cart.a = { _openid: 'retail-user', items: [line(60, 9999), line(50, 1)] };
  await assert.rejects(request('addCartItem', line(60, 1)), /购买数量无效/);
  assert.equal(cart.a.items[0].quantity, 9999);
  cart.b = { _openid: 'retail-user', items: [line(60, 1)] };
  assert.equal((await request('fetchCartGroupData')).data.invalidGoodItems[0].quantity, 10000);
  await request('clearInvalidCartItems');
  assert.deepEqual(cart.a.items.map(({ skuId }) => skuId), ['50']);
  assert.deepEqual(cart.b.items, []);
});

test('cart re-reads role after revocation and retains rows on partial or total quote errors', async () => {
  const { db, manage, configure, data } = fixture();
  const reference = (await issuePricingReference(db, 'retail-user')).reference;
  await manage('customers.pricing.save', { reference, role: custom });
  await configure();
  const cartItems = [line(60, 1), line(25, 1, 'other-spu')].map((item) => ({ ...item, isSelected: true }));
  data().wholesale_cart.cart = { _openid: 'retail-user', items: cartItems };
  const cache = new Map();
  const request = await clientRequest(db, 'retail-user');
  const read = async (client = request) => {
    const { data: result } = await client('fetchCartGroupData', { pricingCache: cache });
    return [result.pricingError, result.storeGoods[0].promotionGoodsList[0].goodsPromotionList];
  };
  assert.deepEqual((await read())[1].map(({ price }) => price), [55, 27]);
  const revoke = (await issuePricingReference(db, 'retail-user')).reference;
  await manage('customers.pricing.save', { reference: revoke, role: 'retail' });
  assert.deepEqual((await read())[1].map(({ price }) => price), [60, 27]);
  const offline = await clientRequest(db, 'retail-user', async () => { throw new Error('unavailable'); });
  for (const client of [offline, request]) {
    delete data().wholesale_pricing_rules.fixture;
    const [pricingError, items] = await read(client);
    assert.equal(pricingError, true);
    assert.equal(items.length, 2);
    assert.equal(items[0].priceUnavailable, true);
    assert.equal(items[0].price, 60);
    assert.equal(items[1].priceUnavailable, undefined);
  }
  await assert.rejects(request('fetchSettleDetail', { goodsRequestList: [line(60, 1)] }), /阶梯价格配置有误/);
});

function orderEntry(db) {
  const entry = resolve(__dirname, '../../cloudfunctions/wholesale_order/index.js');
  const localRequire = createRequire(entry);
  let openid;
  const sandbox = {
    exports: {},
    process: { env: { TCB_ENV: 'offline', CLOUDBASE_APIKEY: 'fixture' } },
    console,
    require(name) {
      if (name === 'wx-server-sdk') return { init() {}, getWXContext: () => ({ OPENID: openid }) };
      if (name === '@cloudbase/node-sdk') return { init: () => ({ database: () => db }) };
      return localRequire(name);
    },
  };
  runInNewContext(readFileSync(entry, 'utf8'), sandbox, { filename: entry });
  return (event, owner) => {
    openid = owner;
    return sandbox.exports.main(event);
  };
}

test('authorization code cloud entry only uses authenticated WeChat context', async () => {
  const { db, data } = fixture();
  const order = orderEntry(db);
  const event = { action: 'pricing.reference', OPENID: 'spoofed', openid: 'spoofed', args: ['spoofed'] };
  assert.equal((await order(event)).success, false);
  const { success, data: issued } = await order(event, 'verified');
  assert.equal(success, true);
  const record = data().wholesale_pricing_roles[referenceKey(issued.reference)];
  assert.equal(record.customerKey, customerKey('verified'));
  assert.equal(record.expiresAt, issued.expiresAt);
  assert.notEqual(record.customerKey, customerKey('spoofed'));
});

test('conflicting transactions retry goods and order allocation without duplicate numbers or stock writes', async () => {
  const { manage, db, data } = fixture();
  const products = await Promise.all(['甲', '乙'].map(title => manage('goods.create', { title, price: 100 })));
  assert.deepEqual(products.map(({ data }) => data.spuId).sort(), ['10000001', '10000002']);
  const order1 = payload([line(60, 1, 'other-spu')], 62);
  const duplicate = await Promise.all([
    createOrder(db, 'retail-user', order1),
    createOrder(db, 'retail-user', order1),
  ]);
  assert.deepEqual(duplicate[0], duplicate[1]);
  assert.equal(data().wholesale_number_sequences.orders.last, 0);
  assert.equal(data().wholesale_goods.other.skuList[4].lockedStockQuantity, 1);
  const competing = ['another-order-id', 'third-order-number'].map(requestId =>
    createOrder(db, 'retail-user', { ...order1, requestId }));
  const saved = await Promise.all(competing);
  assert.equal(new Set([duplicate[0], ...saved].map(({ data }) => data.orderNo)).size, 3);
  assert.ok(saved.every(({ data }) => /^9\d{17}$/.test(data.orderNo)));
  assert.equal(data().wholesale_goods.other.skuList[4].lockedStockQuantity, 3);
  assert.ok(db.transactionConflicts() >= 3);
});

test('competing checkouts cannot both reserve the last unit in the transaction model', async () => {
  const { db, data } = fixture();
  data().wholesale_goods.other.skuList[4].stockInfo.stockQuantity = 1;
  const input = payload([line(60, 1, 'other-spu')], 62);
  const results = await Promise.allSettled([input.requestId, input.requestId + '-second'].map(requestId =>
    createOrder(db, 'retail-user', { ...input, requestId })));
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /库存不足/);
  assert.equal(data().wholesale_goods.other.skuList[4].lockedStockQuantity, 1);
  assert.equal(data().wholesale_number_sequences.orders.last, 0);
});

test('failed business writes roll back the number, stock and selected cart rows', async () => {
  const { db, manage, data } = fixture({
    failWrite: (name) => ['wholesale_goods', 'wholesale_orders'].includes(name),
  });
  data().wholesale_cart.cart = {
    _openid: 'retail-user', items: [{ ...line(60, 1, 'other-spu'), isSelected: true }],
  };
  const before = structuredClone(data());
  await assert.rejects(manage('goods.create', { title: '商品', price: 100 }), /fixture write failure/);
  assert.deepEqual(data(), before);
  await assert.rejects(createOrder(db, 'retail-user', {
    ...payload([line(60, 1, 'other-spu')], 62), fromCart: true,
  }), /fixture write failure/);
  assert.deepEqual(data(), before);
});

test('checkout no longer depends on the historical order counter', async () => {
  const { db, data, manage } = fixture();
  const input = payload([line(60, 1, 'other-spu')], 62);
  delete data().wholesale_number_sequences.goods;
  assert.equal((await manage('goods.create', { title: '商品', price: 100 })).code, 'NUMBER_UNAVAILABLE');
  for (const counter of [null, { date: 20260228, last: 1 }, { date: '20260230', last: 1 },
    { date: '99991231', last: 1 }, { date: '00000000', last: 1 }]) {
    data().wholesale_number_sequences.orders = counter;
    const result = await createOrder(db, 'retail-user', { ...input, requestId: input.requestId + String(counter?.date ?? 'missing') });
    assert.match(result.data.orderNo, /^9\d{17}$/);
    assert.deepEqual(data().wholesale_number_sequences.orders, counter);
  }
  data().wholesale_number_sequences.orders = { date: '20000101', last: 42 };
  const result = await createOrder(db, 'retail-user', input);
  assert.match(result.data.orderNo, /^9\d{17}$/);
  assert.deepEqual(data().wholesale_number_sequences.orders, { date: '20000101', last: 42 });
});

test('historical order lookup preserves exact string and numeric identifiers and rejects conflicts', async () => {
  const { db, data, manage } = fixture();
  const read = orderEntry(db);
  const owner = 'retail-user';
  const orders = data().wholesale_orders;
  const fixtures = ['00123', 123, 2020022000000001, '2026121200000001', '123456789012345678', 'DM1234567890ABCDEF12345678', 'old-hash'];
  for (const [index, orderNo] of fixtures.entries()) {
    orders[index] = { orderNo, _openid: owner, orderStatus: 10, orderStatusName: '待商家确认',
      paymentMethod: 'offline', payStatus: 0, paidAmount: 0,
      orderItemVOs: [{ goodsDocumentId: 'other', skuId: '60', buyQuantity: 1 }] };
  }
  for (const orderNo of fixtures) {
    const event = { action: 'detail', args: [String(orderNo)] };
    assert.equal((await read(event, owner)).data.orderNo, orderNo);
    assert.equal((await read(event, 'another-user')).success, false);
    assert.equal((await manage('orders.detail', { orderNo: String(orderNo) })).data.orderNo, orderNo);
  }
  orders.alias = { orderNo: '123', _openid: owner };
  assert.equal((await read({ action: 'detail', args: ['123'] }, owner)).success, false);
  assert.equal((await manage('orders.detail', { orderNo: '123' })).code, 'INVALID_REQUEST');
  data().wholesale_goods.other.skuList[4].lockedStockQuantity = 1;
  assert.deepEqual(await cancelOrder(db, owner, { orderNo: '2020022000000001' }, false), { cancelled: true });
  assert.equal(data().wholesale_orders[2].orderStatus, 80);
});

test('cart checkout consumes the purchased legacy document-ID line only', async () => {
  const { db, data } = fixture();
  data().wholesale_cart.cart = {
    _openid: 'retail-user',
    items: ['other-spu', 'other'].map(spuId => ({ ...line(60, 1, spuId), isSelected: true })),
  };
  const request = await clientRequest(db, 'retail-user');
  const cart = (await request('fetchCartGroupData')).data;
  const items = cart.storeGoods[0].promotionGoodsList[0].goodsPromotionList;
  assert.deepEqual(items.map(item => item.spuId), ['other-spu', 'other']);
  const input = await previewInput(request, [items[1]]);
  const result = await createOrder(db, 'retail-user', { ...input, fromCart: true });
  assert.equal(orderByNumber(data(), result.data.orderNo).orderItemVOs[0].spuId, 'other-spu');
  assert.deepEqual(data().wholesale_cart.cart.items.map(item => item.spuId), ['other-spu']);
});

test('category edits keep existing references and reject deletion of a linked category', async () => {
  const { manage, data } = fixture();
  const initial = await manage('categories.list');
  assert.equal((await manage('categories.create', { path: [], name: '洗护', revision: initial.data.revision })).code, 'OK');
  const { items, revision } = (await manage('categories.list')).data;
  const [category] = items;
  data().wholesale_goods.fixture.categoryId = category.id;
  assert.equal((await manage('categories.delete', { path: category.path, revision })).code, 'INVALID_REQUEST');
  assert.equal((await manage('categories.save', {
    path: category.path, name: '清洁用品', thumbnail: 'https://example.com/class.png', revision,
  })).code, 'OK');
  const updated = (await manage('categories.list')).data.items[0];
  assert.equal(updated.id, category.id);
  assert.equal(updated.thumbnail, 'https://example.com/class.png');
  assert.equal(data().wholesale_goods.fixture.categoryId, updated.id);
});

test('site settings preserve legacy home fields, reject stale saves and keep online payment disabled', async () => {
  const { manage, data } = fixture();
  data().wholesale_settings.historical = {
    key: 'home', swiper: [], activityImg: '', tabList: [{ key: 1, text: '原栏目', includeUnassigned: true }], bannerStyle: 'full',
  };
  data().wholesale_settings.payment_config = { key: 'payment_config', value: {} };
  const home = (await manage('settings.get', { key: 'home' })).data;
  const changes = { key: 'home', revision: home.revision,
    value: { swiper: [], tabList: [{ key: 1, text: '新栏目' }], defaultTabKey: 1 } };
  assert.equal((await manage('settings.save', changes)).code, 'OK');
  assert.equal((await manage('settings.save', changes)).code, 'CONFLICT');
  assert.deepEqual(Object.keys(data().wholesale_settings), ['historical', 'payment_config']);
  assert.deepEqual(data().wholesale_settings.historical.value.tabList,
    [{ key: 1, text: '新栏目', includeUnassigned: true }]);
  assert.equal(data().wholesale_settings.historical.value.bannerStyle, 'full');
  const payment = (await manage('settings.get', { key: 'payment_config' })).data;
  const savePayment = (value) => manage('settings.save', { key: 'payment_config', revision: payment.revision, value });
  assert.equal((await savePayment({ ...payment.settings, enableWechatPay: true })).code, 'INVALID_REQUEST');
  assert.equal((await savePayment({ ...payment.settings, depositRate: 20 })).code, 'OK');
  assert.equal(data().wholesale_settings.payment_config.value.enableDepositPay, false);
});

test('public order references do not reveal the order date and retries preserve the original number', async (t) => {
  const { db, data } = fixture();
  const input = payload([line(60, 1, 'other-spu')], 62);
  const clock = t.mock.method(Date, 'now', () => Date.parse('2026-12-12T15:59:59.999Z'));
  const beforeMidnight = await createOrder(db, 'retail-user', input);
  assert.match(beforeMidnight.data.orderNo, /^9\d{17}$/);
  clock.mock.mockImplementation(() => Date.parse('2026-12-12T16:00:00.000Z'));
  const afterMidnight = await createOrder(db, 'retail-user', { ...input, requestId: input.requestId + '-tomorrow' });
  assert.match(afterMidnight.data.orderNo, /^9\d{17}$/);
  assert.notEqual(afterMidnight.data.orderNo, beforeMidnight.data.orderNo);
  assert.deepEqual(await createOrder(db, 'retail-user', { requestId: input.requestId }), beforeMidnight);
  assert.deepEqual(data().wholesale_number_sequences.orders, { date: '00000000', last: 0 });
});
