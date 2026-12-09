const cloud = require('wx-server-sdk');
const cloudbase = require('@cloudbase/node-sdk');
const { cancelOrder } = require('./cancellation');
const { CheckoutError, createOrder } = require('./checkout');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
let database;

function getDatabase() {
  const { TCB_ENV, CLOUDBASE_APIKEY } = process.env;
  if (!TCB_ENV || !CLOUDBASE_APIKEY) throw new CheckoutError('订单服务尚未配置数据库访问权限，请联系商家');
  if (!database) {
    database = cloudbase.init({ env: TCB_ENV, accessKey: CLOUDBASE_APIKEY }).database();
  }
  return database;
}
const orderStatuses = [5, 10, 40, 50];
const pendingActions = new Set(['changeAddress', 'confirmReceived', 'requestInvoice']);

const stripOwner = ({ _openid, ...order }) => order;
const success = (data) => ({ success: true, code: 'Success', data });

async function readOrders(db, openid, action, parameter) {
  const { command } = db;
  const orders = db.collection('wholesale_orders');
  if (action === 'detail') {
    if (!['string', 'number'].includes(typeof parameter) || !String(parameter).trim() || String(parameter).length > 128) {
      throw new CheckoutError('缺少有效订单号');
    }
    const value = String(parameter);
    const ids = /^\d{1,15}$/.test(value) ? [value, Number(value)] : [value];
    const { data } = await orders.where({ _openid: openid, orderNo: command.in(ids) }).limit(1).get();
    if (!data[0]) throw new CheckoutError('订单不存在');
    return success(stripOwner(data[0]));
  }
  const pageNum = Math.max(1, Math.min(10000, Math.floor(Number(parameter?.pageNum) || 1)));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(parameter?.pageSize) || 20)));
  const filter = { _openid: openid, hiddenByUser: command.neq(true) };
  if (parameter?.orderStatus != null) {
    const status = Number(parameter.orderStatus);
    if (!Number.isSafeInteger(status)) throw new CheckoutError('订单状态无效');
    filter.orderStatus = command.in([status, String(status)]);
  }
  const query = orders.where(filter);
  const [result, count] = await Promise.all([
    query.orderBy('createTime', 'desc').skip((pageNum - 1) * pageSize).limit(pageSize).get(),
    query.count(),
  ]);
  return success({ orders: result.data.map(stripOwner), totalCount: count.total, pageNum, pageSize });
}

const finishedStatuses = [50, '50', 80, '80'];

async function hideOrder(db, openid, orderNo) {
  const { command } = db;
  if (!(typeof orderNo === 'string' || Number.isSafeInteger(orderNo)) ||
      !String(orderNo).trim() || String(orderNo).length > 128) {
    return { success: false, message: '缺少有效订单号' };
  }
  const value = String(orderNo);
  const numbers = [value];
  if (Number.isSafeInteger(Number(value)) && String(Number(value)) === value) numbers.push(Number(value));
  const orders = db.collection('wholesale_orders');
  const { data } = await orders.where({ _openid: openid, orderNo: command.in(numbers) })
    .field({ _id: true, orderStatus: true, hiddenByUser: true }).limit(2).get();
  if (data.length !== 1) return { success: false, message: '订单不存在或订单号异常' };
  const order = data[0];
  if (!finishedStatuses.includes(order.orderStatus)) return { success: false, message: '仅支持隐藏已完成或已取消的订单' };
  if (!order.hiddenByUser) {
    const target = { _id: order._id, _openid: openid, orderStatus: command.in(finishedStatuses) };
    const result = await orders.where(target).update({ hiddenByUser: true });
    if (!result.updated) {
      const current = await orders.where({ ...target, hiddenByUser: true }).count();
      if (!current.total) return { success: false, message: '订单已变更，请刷新重试' };
    }
  }
  return { success: true, code: 'Success', data: true };
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { success: false, message: '无法识别当前微信用户' };

  const action = event?.action;
  if (pendingActions.has(action)) {
    return { success: false, message: '此订单操作尚未开放' };
  }
  if (!['count', 'hide', 'create', 'detail', 'list', 'cancel', 'applyCancel'].includes(action)) return { success: false, message: '不支持的订单操作' };

  try {
    const db = getDatabase();
    const { command } = db;
    if (['cancel', 'applyCancel'].includes(action)) return success(await cancelOrder(db, OPENID, event.args?.[0], action === 'applyCancel'));
    if (action === 'create') return await createOrder(db, OPENID, event.args?.[0]);
    if (action === 'detail' || action === 'list') return await readOrders(db, OPENID, action, event.args?.[0]);
    if (action === 'hide') return await hideOrder(db, OPENID, event.args?.[0]?.orderNo);
    const data = await Promise.all(orderStatuses.map(async (tabType) => {
      const { total } = await db.collection('wholesale_orders').where({
        _openid: OPENID,
        hiddenByUser: command.neq(true),
        orderStatus: command.in([tabType, String(tabType)]),
      }).count();
      return { tabType, orderNum: total };
    }));
    return { success: true, code: 'Success', data };
  } catch (error) {
    if (!(error instanceof CheckoutError)) console.error('Order operation failed', action, error?.errCode || error?.code || error?.name);
    return { success: false, message: error instanceof CheckoutError ? error.message : '订单操作失败，请稍后重试' };
  }
};
