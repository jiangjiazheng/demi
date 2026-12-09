const { listGoods, detailGoods, saveGoods } = require('./goods');

const { listCategories, saveCategory } = require('./catalog');
const { getSettings, saveSettings } = require('./settings');

const summaryFields = [
  'orderNo', 'createTime', 'orderStatus', 'orderStatusName', 'storeName',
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

async function handleRequest(db, uid, event) {
  const { data: grants } = await db.collection('wholesale_admins')
    .where({ uid }).field({ enabled: true, role: true }).limit(2).get();
  if (grants.length !== 1 || grants[0].enabled !== true || grants[0].role !== 'admin') {
    return { code: 'FORBIDDEN', message: '当前账号没有商家后台权限' };
  }

  const success = (data) => ({ code: 'OK', data });
  const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
  if (event?.action === 'session') return success({ features: ['goods.detail', 'goods.searchByTitle', 'categories.list', 'settings.get', 'settings.expanded'] });
  if (event?.action === 'goods.list') return listGoods(db, event);
  if (event?.action === 'goods.detail') return detailGoods(db, event);
  if (event?.action === 'categories.list') return listCategories(db);
  if (event?.action === 'categories.save') return saveCategory(db, event);
  if (event?.action === 'settings.get') return getSettings(db, event);
  if (event?.action === 'settings.save') return saveSettings(db, event);
  if (event?.action === 'goods.save') return saveGoods(db, event);
  if (!['orders.list', 'orders.detail'].includes(event?.action)) return invalid('不支持的操作');

  const { command } = db;
  const orderNo = event.orderNo ?? '';
  if (typeof orderNo !== 'string' || orderNo.length > 128) return invalid('订单号无效');
  const filter = {};
  if (orderNo.trim()) filter.orderNo = orderNumber(command, orderNo.trim());
  const orders = db.collection('wholesale_orders');

  if (event.action === 'orders.detail') {
    if (!filter.orderNo) return invalid('请输入订单号');
    const { data } = await orders.where(filter).field(projection(detailFields)).limit(2).get();
    if (data.length !== 1) return invalid('订单不存在或订单号重复');
    const row = data[0];
    return success({
      ...select(row, [...summaryFields, 'remark']),
      logistics: select(row.logisticsVO ?? {}, [
        'logisticsType', 'logisticsNo', 'receiverName', 'receiverPhone',
        'receiverProvince', 'receiverCity', 'receiverCountry', 'receiverAddress',
      ]),
      items: (Array.isArray(row.orderItemVOs) ? row.orderItemVOs : []).map((item) => ({
        ...select(item, ['goodsName', 'skuId', 'actualPrice', 'buyQuantity']),
        specifications: (Array.isArray(item.specifications) ? item.specifications : [])
          .map((spec) => select(spec, ['specTitle', 'specValue'])),
      })),
    });
  }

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
  const { data } = await orders.where(filter).field(projection(summaryFields))
    .orderBy('createTime', 'desc').orderBy('_id', 'desc').skip((page - 1) * pageSize).limit(pageSize + 1).get();
  return success({ rows: data.slice(0, pageSize).map((row) => select(row, summaryFields)), hasNext: data.length > pageSize });
}

module.exports = { handleRequest };
