const { receiveOffline } = require('./payments');
const { fulfill } = require('./fulfillment');
const fulfillmentActions = ['orders.prepare', 'orders.dispatch', 'orders.deliver', 'orders.cancel', 'orders.approveCancel', 'orders.rejectCancel'];
const { listGoods, detailGoods, saveGoods, createGoods, archiveGoods } = require('./goods');

const { first, listCategories, saveCategory } = require('./catalog');
const { getSettings, saveSettings } = require('./settings');

const summaryFields = [
  'orderNo', 'createTime', 'orderStatus', 'orderStatusName', 'merchantConfirmedAt', 'merchantPreparedAt', 'merchantDispatchedAt', 'merchantDeliveredAt', 'cancelRequest', 'archivedByMerchant', 'storeName',
  'totalAmount', 'paymentAmount', 'paidAmount', 'unpaidAmount', 'payStatus', 'paymentMethod', 'payType',
];
const detailFields = [...summaryFields, 'orderItemVOs', 'logisticsVO', 'remark'];

function select(record, keys) {
  return Object.fromEntries(keys.map((key) => [key, record[key]]));
}

function projection(keys) {
  return { _id: false, ...Object.fromEntries(keys.map((key) => [key, true])) };
}

function orderNumber(command, value) {
  const values = [value];
  if (/^(0|[1-9]\d*)$/.test(value) && Number.isSafeInteger(Number(value))) values.push(Number(value));
  return command.in(values);
}

async function updateOrder(db, orders, filter, event, uid) {
  const { action } = event;
  const { data } = await orders.where(filter).field({ _id: true }).limit(2).get();
  if (data.length !== 1) return { code: 'INVALID_REQUEST', message: '订单不存在或订单号重复' };
  return db.runTransaction(async (transaction) => {
    const doc = transaction.collection('wholesale_orders').doc(data[0]._id);
    const row = first(await doc.get());
    if (!row) return { code: 'NOT_FOUND', message: '订单不存在' };
    if (action === 'orders.receiveOffline') return receiveOffline(transaction, doc, row, event, uid);
    if (fulfillmentActions.includes(action)) return fulfill(db, transaction, doc, row, event, uid);
    if (action === 'orders.restore' && row.archivedByMerchant) await doc.update({ archivedByMerchant: false });
    if (action === 'orders.confirm' && !row.merchantConfirmedAt) {
      if (Number(row.orderStatus) !== 10 || row.orderStatusName !== '待商家确认' || row.archivedByMerchant) {
        return { code: 'INVALID_REQUEST', message: '当前订单无法确认' };
      }
      const patch = { merchantConfirmedAt: Date.now(), orderStatusName: '待发货' };
      await doc.update(patch);
      return { code: 'OK', data: { order: select({ ...row, ...patch }, summaryFields) } };
    }
    if (action === 'orders.remove' && !row.archivedByMerchant) {
      if (![50, 80].includes(Number(row.orderStatus))) {
        return { code: 'INVALID_REQUEST', message: '只有已完成或已取消的订单可以归档' };
      }
      await doc.update({ archivedByMerchant: true });
    }
    return { code: 'OK', data: null };
  });
}

async function handleRequest(db, uid, event) {
  const { data: grants } = await db.collection('wholesale_admins')
    .where({ uid }).field({ enabled: true, role: true }).limit(2).get();
  if (grants.length !== 1 || grants[0].enabled !== true || grants[0].role !== 'admin') {
    return { code: 'FORBIDDEN', message: '当前账号没有商家后台权限' };
  }

  const success = (data) => ({ code: 'OK', data });
  const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
  if (event?.action === 'session') {
    const features = [
      'goods.detail', 'goods.searchByTitle', 'goods.searchAliases', 'goods.manage', 'goods.archive', 'orders.manage',
      'orders.fulfillment', 'orders.cancelReview', 'categories.list', 'categories.manage', 'settings.get', 'settings.expanded', 'settings.homeDefaultTab',
    ];
    if (process.env.WHOLESALE_OFFLINE_RECEIPTS === 'true') features.push('orders.receiveOffline');
    const data = { features };
    if (event.includeOrders === true) {
      try {
        const result = await listOrders(db, {});
        if (result.code === 'OK') data.initialOrders = result.data;
      } catch {
        // A list error must not stop a valid administrator from opening other modules.
        data.initialOrdersError = '订单列表暂不可用，请重试查询';
      }
    }
    return success(data);
  }
  if (event?.action === 'goods.list') return listGoods(db, event);
  if (event?.action === 'goods.detail') return detailGoods(db, event);
  if (event?.action === 'categories.list') return listCategories(db);
  if (['categories.save', 'categories.create', 'categories.delete'].includes(event?.action)) return saveCategory(db, event);
  if (event?.action === 'settings.get') return getSettings(db, event);
  if (event?.action === 'settings.save') return saveSettings(db, event);
  if (event?.action === 'goods.save') return saveGoods(db, event);
  if (event?.action === 'goods.create') return createGoods(db, event);
  if (['goods.remove', 'goods.restore'].includes(event?.action)) return archiveGoods(db, event);
  if (!['orders.list', 'orders.detail', 'orders.confirm', 'orders.remove', 'orders.restore', 'orders.receiveOffline', ...fulfillmentActions].includes(event?.action)) return invalid('不支持的操作');

  const { command } = db;
  const orderNo = event.orderNo ?? '';
  if (typeof orderNo !== 'string' || orderNo.length > 128) return invalid('订单号无效');
  const filter = {};
  if (orderNo.trim()) filter.orderNo = orderNumber(command, orderNo.trim());
  const orders = db.collection('wholesale_orders');

  if (['orders.confirm', 'orders.remove', 'orders.restore', 'orders.receiveOffline', ...fulfillmentActions].includes(event.action)) {
    if (!filter.orderNo) return invalid('请输入订单号');
    return updateOrder(db, orders, filter, event, uid);
  }

  if (event.action === 'orders.detail') {
    if (!filter.orderNo) return invalid('请输入订单号');
    const { data } = await orders.where(filter).field(projection(detailFields)).limit(2).get();
    if (data.length !== 1) return invalid('订单不存在或订单号重复');
    const row = data[0];
    return success({
      ...select(row, [...summaryFields, 'remark']),
      fulfillmentEligible: row.paymentMethod === 'offline' && Array.isArray(row.orderItemVOs) &&
        row.orderItemVOs.length > 0 && row.orderItemVOs.every(item => Boolean(item.goodsDocumentId)),
      logistics: select(row.logisticsVO ?? {}, [
        'logisticsType', 'logisticsNo', 'logisticsCompanyName', 'logisticsCompany', 'receiverName', 'receiverPhone',
        'receiverProvince', 'receiverCity', 'receiverCountry', 'receiverAddress',
      ]),
      items: (Array.isArray(row.orderItemVOs) ? row.orderItemVOs : []).map((item) => ({
        ...select(item, ['goodsName', 'skuId', 'actualPrice', 'buyQuantity']),
        specifications: (Array.isArray(item.specifications) ? item.specifications : [])
          .map((spec) => select(spec, ['specTitle', 'specValue'])),
      })),
    });
  }

  return listOrders(db, event, filter);
}

async function listOrders(db, event, filter = {}) {
  const { command } = db;
  const orders = db.collection('wholesale_orders');
  const success = (data) => ({ code: 'OK', data });
  const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
  const { status, from, until, page = 1 } = event;
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) return invalid('页码无效');
  if (status != null) {
    if (![5, 10, 40, 50, 80].includes(status)) return invalid('订单状态无效');
    filter.orderStatus = command.in([status, String(status)]);
  }
  if (from != null || until != null) {
    if ((from != null && !Number.isSafeInteger(from)) || (until != null && !Number.isSafeInteger(until))
      || (from != null && until != null && from >= until)) return invalid('日期范围无效');
    const range = (start, end) => command.gte(start).and(command.lt(end));
    // Existing order snapshots may store epoch milliseconds as digit strings.
    const start = from ?? 1000000000000;
    const end = until ?? 9999999999999;
    if (start < 1000000000000 || end > 9999999999999) return invalid('日期超出支持范围');
    filter.createTime = range(start, end).or(range(String(start), String(end)));
  }

  const pageSize = 20;
  if (event.archived != null && typeof event.archived !== 'boolean') return invalid('归档筛选无效');
  const visible = event.archived ? { archivedByMerchant: true } : command.or([{ archivedByMerchant: command.exists(false) }, { archivedByMerchant: false }]);
  const { data } = await orders.where(Object.keys(filter).length ? command.and([filter, visible]) : visible).field(projection(summaryFields))
    .orderBy('createTime', 'desc').orderBy('_id', 'desc').skip((page - 1) * pageSize).limit(pageSize + 1).get();
  return success({ rows: data.slice(0, pageSize).map((row) => select(row, summaryFields)), hasNext: data.length > pageSize });
}

module.exports = { handleRequest };
