const { customerPricing, listCustomerPricing, listCustomerDirectory, manageRoles } = require('./customer-pricing');
const { receiveOffline, refundOffline } = require('./payments');
const { fulfill } = require('./fulfillment');
const { normalizeEtaInput } = require('./eta');
const { adjustCustomerPoints } = require('./points');
const fulfillmentActions = ['orders.prepare', 'orders.dispatch', 'orders.deliver', 'orders.complete', 'orders.return', 'orders.rejectReturn', 'orders.cancel', 'orders.approveCancel', 'orders.rejectCancel', 'orders.updateEta'];
const { listGoods, detailGoods, saveGoods, createGoods, archiveGoods, removeGoodsBatch } = require('./goods');

const { first, listCategories, saveCategory } = require('./catalog');
const { getSettings, saveSettings } = require('./settings');
const { listPromotions, savePromotion } = require('./promotions');
const { manageStores } = require('./stores');
const { createGoodsImageUpload } = require('./tos');

const summaryFields = [
  'orderNo', 'createTime', 'orderStatus', 'orderStatusName', 'deliveryType', 'pickupAddress', 'estimatedDeliveryTime',
  'merchantConfirmedAt', 'merchantPreparedAt', 'merchantDispatchedAt', 'merchantDeliveredAt', 'merchantCompletedAt', 'customerCompletedAt', 'merchantReturnedAt', 'merchantPartialReturnedAt', 'cancelRequest', 'returnRequest', 'archivedByMerchant', 'storeName',
  'totalAmount', 'freightFee', 'paymentAmount', 'paidAmount', 'unpaidAmount', 'returnedAmount', 'payStatus', 'paymentMethod', 'payType',
  'originalPaymentAmount', 'refundedAmount', 'refundDueAmount',
  'plannedPoints', 'pointsGrantedAmount', 'pointsGrantedAt', 'pointsClawedBackAmount', 'pointsClawedBackAt',
];
const detailFields = [...summaryFields, 'orderItemVOs', 'logisticsVO', 'remark', 'returnRecords', 'refundRecords'];

function select(record, keys) {
  return Object.fromEntries(keys.map((key) => [
    key,
    key === 'orderStatusName' && record[key] === '待商家确认' ? '待确认' : record[key],
  ]));
}

function orderTime(row) {
  const value = Number(row?.createTime);
  return Number.isFinite(value) ? value : 0;
}

function compareOrdersByTimeDesc(a, b) {
  const diff = orderTime(b) - orderTime(a);
  if (diff !== 0) return diff;
  return String(b?._id || b?.orderNo || '').localeCompare(String(a?._id || a?.orderNo || ''));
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
    if (action === 'orders.refundOffline') return refundOffline(db, doc, row, event, uid);
    if (fulfillmentActions.includes(action)) return fulfill(db, transaction, doc, row, event, uid);
    if (action === 'orders.restore' && row.archivedByMerchant) await doc.update({ archivedByMerchant: false });
    if (action === 'orders.confirm' && !row.merchantConfirmedAt) {
      if (Number(row.orderStatus) !== 10 || !['待确认', '待商家确认'].includes(row.orderStatusName) || row.archivedByMerchant) {
        return { code: 'INVALID_REQUEST', message: '当前订单无法确认' };
      }
      const rawEta = event.estimatedDeliveryTime;
      if (rawEta !== undefined && typeof rawEta !== 'string') {
        return { code: 'INVALID_REQUEST', message: '预计送达时间格式无效' };
      }
      const eta = typeof rawEta === 'string' ? normalizeEtaInput(rawEta) : '';
      if (eta.length > 60) {
        return { code: 'INVALID_REQUEST', message: '预计送达时间最多 60 字' };
      }
      const now = Date.now();
      const patch = {
        orderStatus: 40,
        orderStatusName: '送货中',
        merchantConfirmedAt: now,
        merchantPreparedAt: now,
        merchantDispatchedAt: now,
        merchantDispatchedBy: uid,
        ...(eta ? { estimatedDeliveryTime: eta } : {}),
      };
      await doc.update(patch);
      return { code: 'OK', data: { order: select({ ...row, ...patch }, summaryFields) } };
    }
    if (action === 'orders.remove' && !row.archivedByMerchant) {
      if (row.returnRequest?.status === 'pending') {
        return { code: 'INVALID_REQUEST', message: '请先处理客户退货申请' };
      }
      if (row.refundDueAmount > 0 || (row.refundDueAmount != null && row.unpaidAmount > 0)) {
        return { code: 'INVALID_REQUEST', message: '请先结清待收或待退款金额' };
      }
      if (![50, 80, 90].includes(Number(row.orderStatus))) {
        return { code: 'INVALID_REQUEST', message: '只有已完成、已取消或已退货的订单可以归档' };
      }
      await doc.update({ archivedByMerchant: true });
    }
    return { code: 'OK', data: null };
  });
}

async function removeOrdersBatch(db, event, uid) {
  const { orderNos } = event;
  if (!Array.isArray(orderNos) || !orderNos.length || orderNos.length > 20 ||
      orderNos.some(value => typeof value !== 'string' || !value.trim() || value.length > 128)) {
    return { code: 'INVALID_REQUEST', message: '请选择 1 至 20 笔有效订单' };
  }
  const orders = db.collection('wholesale_orders');
  const failed = [];
  let archived = 0;
  for (const orderNo of new Set(orderNos.map(value => value.trim()))) {
    try {
      const result = await updateOrder(db, orders, { orderNo: orderNumber(db.command, orderNo) }, {
        action: 'orders.remove',
      }, uid);
      if (result.code === 'OK') archived += 1;
      else failed.push({ orderNo, message: result.message });
    } catch {
      failed.push({ orderNo, message: '归档结果未确认，请刷新后重试' });
    }
  }
  return { code: 'OK', data: { archived, failed } };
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
      'goods.pricing', 'goods.points', 'customers.pricing', 'customers.pricing.list', 'customers.directory.list', 'customers.points', 'pricing.roles', 'goods.detail', 'goods.searchByTitle', 'goods.searchAliases', 'goods.manage', 'goods.archive', 'goods.upload', 'orders.manage',
      'goods.removeBatch', 'orders.fulfillment', 'orders.complete', 'orders.updateEta', 'orders.return', 'orders.returnBeforeDelivery', 'orders.returnReview', 'orders.refundOffline', 'orders.cancelReview', 'orders.removeBatch', 'categories.list', 'categories.manage',
      'categories.deleteBatch', 'stores.list', 'stores.manage', 'settings.get', 'settings.expanded', 'settings.homeDefaultTab', 'promotions.manage',
    ];
    features.push('orders.afterSalesFilter');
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
  if (event?.action === 'customers.directory.list') return listCustomerDirectory(db, event);
  if (event?.action === 'customers.points.adjust') {
    return adjustCustomerPoints(db, {
      customerKey: event.customerKey,
      delta: event.delta,
      note: event.note,
      requestId: event.requestId,
      operatorUid: uid,
    });
  }
  if (event?.action === 'customers.pricing.list') return listCustomerPricing(db, event);
  if (['customers.pricing.get', 'customers.pricing.save'].includes(event?.action)) return customerPricing(db, event, uid, orderNumber);
  if (['pricing.roles.list', 'pricing.roles.save'].includes(event?.action)) return manageRoles(db, event);
  if (event?.action === 'goods.list') return listGoods(db, event);
  if (event?.action === 'goods.detail') return detailGoods(db, event);
  if (event?.action === 'categories.list') return listCategories(db);
  if (['categories.save', 'categories.create', 'categories.delete', 'categories.deleteBatch'].includes(event?.action)) return saveCategory(db, event);
  if (['stores.list', 'stores.create', 'stores.save', 'stores.delete'].includes(event?.action)) return manageStores(db, event);
  if (event?.action === 'settings.get') return getSettings(db, event);
  if (event?.action === 'settings.save') return saveSettings(db, event);
  if (event?.action === 'promotions.list') return listPromotions(db);
  if (event?.action === 'promotions.save') return savePromotion(db, event);
  if (event?.action === 'goods.save') return saveGoods(db, event);
  if (event?.action === 'goods.create') return createGoods(db, event);
  if (event?.action === 'goods.presignUpload') return createGoodsImageUpload(event);
  if (['goods.remove', 'goods.restore'].includes(event?.action)) return archiveGoods(db, event);
  if (event?.action === 'goods.removeBatch') return removeGoodsBatch(db, event);
  if (event?.action === 'orders.removeBatch') return removeOrdersBatch(db, event, uid);
  if (!['orders.list', 'orders.detail', 'orders.confirm', 'orders.remove', 'orders.restore', 'orders.receiveOffline', 'orders.refundOffline', ...fulfillmentActions].includes(event?.action)) return invalid('不支持的操作');

  const { command } = db;
  const orderNo = event.orderNo ?? '';
  if (typeof orderNo !== 'string' || orderNo.length > 128) return invalid('订单号无效');
  const filter = {};
  if (orderNo.trim()) filter.orderNo = orderNumber(command, orderNo.trim());
  const orders = db.collection('wholesale_orders');

  if (['orders.confirm', 'orders.remove', 'orders.restore', 'orders.receiveOffline', 'orders.refundOffline', ...fulfillmentActions].includes(event.action)) {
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
        ...select(item, ['id', 'spuId', 'goodsName', 'skuId', 'actualPrice', 'buyQuantity', 'unitPoints', 'earnedPoints', 'returnedQuantity', 'storeName']),
        specifications: (Array.isArray(item.specifications) ? item.specifications : [])
          .map((spec) => select(spec, ['specTitle', 'specValue'])),
      })),
      returnRecords: Array.isArray(row.returnRecords) ? row.returnRecords : [],
      refundRecords: Array.isArray(row.refundRecords) ? row.refundRecords : [],
    });
  }

  return listOrders(db, event, filter);
}

async function listOrders(db, event, filter = {}) {
  const { command } = db;
  const orders = db.collection('wholesale_orders');
  const success = (data) => ({ code: 'OK', data });
  const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
  const { status, afterSales, from, until, page = 1 } = event;
  if (!Number.isSafeInteger(page) || page < 1 || page > 10000) return invalid('页码无效');
  if (status != null) {
    if (![5, 10, 40, 50, 80, 90].includes(status)) return invalid('订单状态无效');
    filter.orderStatus = command.in([status, String(status)]);
  }
  if (afterSales != null) {
    if (afterSales === 'pendingReturn') filter['returnRequest.status'] = 'pending';
    else if (afterSales === 'refundDue') filter.refundDueAmount = command.gt(0);
    else return invalid('售后状态无效');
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
  const query = orders.where(Object.keys(filter).length ? command.and([filter, visible]) : visible).field(projection(summaryFields));
  const { total } = await query.count();
  let rows;
  if (total <= 200) {
    const all = [];
    for (let offset = 0; offset < total; offset += 100) {
      const { data } = await query.orderBy('createTime', 'desc').orderBy('_id', 'desc').skip(offset).limit(100).get();
      all.push(...data);
      if (data.length < 100) break;
    }
    rows = all.sort(compareOrdersByTimeDesc).slice((page - 1) * pageSize, (page - 1) * pageSize + pageSize + 1);
  } else {
    const { data } = await query.orderBy('createTime', 'desc').orderBy('_id', 'desc')
      .skip((page - 1) * pageSize).limit(pageSize + 1).get();
    rows = data.sort(compareOrdersByTimeDesc);
  }
  return success({ rows: rows.slice(0, pageSize).map((row) => select(row, summaryFields)), hasNext: rows.length > pageSize });
}

module.exports = { handleRequest };
