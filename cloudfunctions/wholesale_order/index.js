const { randomUUID } = require('node:crypto');
const cloud = require('wx-server-sdk');
const cloudbase = require('@cloudbase/node-sdk');
const { orderNumberValues } = require('./order-number');
const { cancelOrder } = require('./cancellation');
const { applyReturnRequest, cancelReturnRequest } = require('./return-request');
const { CheckoutError, createOrder } = require('./checkout');

const { issuePricingReference } = require('./pricing-reference');
const { PricingError, quoteTiers } = require('./pricing');
const { customerKey, readOptionalDocument } = require('./pricing-rules');
const { grantOrderPoints, pointsCollection, ledgerCollection } = require('./points');
const { presignTosPut } = require('./tos');
const { estimateDrivingRoute } = require('./amap');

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
const pendingActions = new Set(['changeAddress', 'requestInvoice']);

const stripOwner = ({ _openid, refundRecords, ...order }) => order;
const success = (data) => ({ success: true, code: 'Success', data });

function orderTime(row) {
  const value = Number(row?.createTime);
  return Number.isFinite(value) ? value : 0;
}

function compareOrdersByTimeDesc(a, b) {
  const diff = orderTime(b) - orderTime(a);
  if (diff !== 0) return diff;
  return String(b?._id || b?.orderNo || '').localeCompare(String(a?._id || a?.orderNo || ''));
}

async function readOrders(db, openid, action, parameter) {
  const { command } = db;
  const orders = db.collection('wholesale_orders');
  if (action === 'detail') {
    if (!(typeof parameter === 'string' || Number.isSafeInteger(parameter)) || !String(parameter).trim() || String(parameter).length > 128) {
      throw new CheckoutError('缺少有效订单号');
    }
    const ids = orderNumberValues(parameter);
    const { data } = await orders.where({ _openid: openid, orderNo: command.in(ids) }).limit(2).get();
    if (data.length !== 1) throw new CheckoutError('订单不存在或订单号异常');
    return success(stripOwner(data[0]));
  }
  const pageNum = Math.max(1, Math.min(10000, Math.floor(Number(parameter?.pageNum) || 1)));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(parameter?.pageSize) || 20)));
  const filter = { _openid: openid, hiddenByUser: command.neq(true) };
  const afterServiceOnly = parameter?.afterServiceOnly === true;
  if (!afterServiceOnly && parameter?.orderStatus != null) {
    const status = Number(parameter.orderStatus);
    if (!Number.isSafeInteger(status)) throw new CheckoutError('订单状态无效');
    filter.orderStatus = command.in([status, String(status)]);
  }
  const afterSales = afterServiceOnly ? command.or([
    { orderStatus: command.in([90, '90']) },
    { returnedAmount: command.gt(0) },
    { merchantPartialReturnedAt: command.gt(0) },
    { 'returnRequest.status': command.in(['pending', 'approved', 'rejected', 'cancelled']) },
  ]) : null;
  const query = orders.where(afterSales ? command.and([filter, afterSales]) : filter);
  const { total } = await query.count();
  let rows;
  if (total <= 200) {
    const all = [];
    for (let offset = 0; offset < total; offset += 100) {
      const { data } = await query.orderBy('createTime', 'desc').orderBy('_id', 'desc').skip(offset).limit(100).get();
      all.push(...data);
      if (data.length < 100) break;
    }
    rows = all.sort(compareOrdersByTimeDesc).slice((pageNum - 1) * pageSize, pageNum * pageSize);
  } else {
    const { data } = await query.orderBy('createTime', 'desc').orderBy('_id', 'desc')
      .skip((pageNum - 1) * pageSize).limit(pageSize).get();
    rows = data.sort(compareOrdersByTimeDesc);
  }
  return success({ orders: rows.map(stripOwner), totalCount: total, pageNum, pageSize });
}

const finishedStatuses = [50, '50', 80, '80', 90, '90'];

async function hideOrder(db, openid, orderNo) {
  const { command } = db;
  if (!(typeof orderNo === 'string' || Number.isSafeInteger(orderNo)) ||
      !String(orderNo).trim() || String(orderNo).length > 128) {
    return { success: false, message: '缺少有效订单号' };
  }
  const orders = db.collection('wholesale_orders');
  const { data } = await orders.where({ _openid: openid, orderNo: command.in(orderNumberValues(orderNo)) })
    .field({ _id: true }).limit(2).get();
  if (data.length !== 1) return { success: false, message: '订单不存在或订单号异常' };
  return db.runTransaction(async (transaction) => {
    const doc = transaction.collection('wholesale_orders').doc(data[0]._id);
    const { data: result } = await doc.get();
    const order = Array.isArray(result) ? result[0] : result;
    if (!order || order._openid !== openid) throw new CheckoutError('订单不存在');
    if (!finishedStatuses.includes(order.orderStatus)) throw new CheckoutError('仅支持隐藏已完成、已取消或已退货的订单');
    if (order.returnRequest?.status === 'pending' || order.refundDueAmount > 0 ||
        (order.refundDueAmount != null && order.unpaidAmount > 0)) {
      throw new CheckoutError('退货或退款处理完成前不能隐藏订单');
    }
    if (!order.hiddenByUser) await doc.update({ hiddenByUser: true });
    return success(true);
  });
}

async function confirmReceivedOrder(db, openid, payload) {
  const orderNo = typeof payload === 'object' && payload !== null ? payload.orderNo : payload;
  if (!(typeof orderNo === 'string' || Number.isSafeInteger(orderNo)) ||
      !String(orderNo).trim() || String(orderNo).length > 128) {
    throw new CheckoutError('缺少有效订单号');
  }
  const { command } = db;
  const orders = db.collection('wholesale_orders');
  const { data } = await orders.where({ _openid: openid, orderNo: command.in(orderNumberValues(orderNo)) })
    .field({ _id: true }).limit(2).get();
  if (data.length !== 1) throw new CheckoutError('订单不存在或订单号异常');

  return db.runTransaction(async (transaction) => {
    const doc = transaction.collection('wholesale_orders').doc(data[0]._id);
    const result = await doc.get();
    const row = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!row || row._openid !== openid) throw new CheckoutError('订单不存在');
    if (Number(row.orderStatus) === 50 && row.customerCompletedAt) {
      return success({ completed: true });
    }
    if (row.paymentMethod !== 'wechat') {
      throw new CheckoutError('线下收款订单由商家确认完成');
    }
    if (Number(row.orderStatus) !== 40 || row.archivedByMerchant) {
      throw new CheckoutError('当前订单状态无法确认完成');
    }
    if (Number(row.payStatus) !== 2) {
      throw new CheckoutError('订单尚未完成线上支付');
    }
    const now = Date.now();
    const pointsPatch = await grantOrderPoints(transaction, row, { operatorUid: openid, now });
    await doc.update({
      orderStatus: 50,
      orderStatusName: '交易完成',
      customerCompletedAt: now,
      ...pointsPatch,
    });
    return success({ completed: true, pointsGrantedAmount: pointsPatch.pointsGrantedAmount || 0 });
  });
}

async function readUserPoints(db, openid) {
  const key = customerKey(openid);
  const [account, ledgerSnap] = await Promise.all([
    readOptionalDocument(db.collection(pointsCollection).doc(key)).catch(() => null),
    db.collection(ledgerCollection)
      .where({ customerKey: key })
      .orderBy('createdAt', 'desc')
      .limit(50)
      .get()
      .catch(() => ({ data: [] })),
  ]);
  const records = (ledgerSnap?.data || [])
    .map(({ _openid, ...item }) => item)
    .sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  return success({
    balance: Number.isSafeInteger(Number(account?.balance)) ? Number(account.balance) : 0,
    totalEarned: Number.isSafeInteger(Number(account?.totalEarned)) ? Number(account.totalEarned) : 0,
    totalDeducted: Number.isSafeInteger(Number(account?.totalDeducted)) ? Number(account.totalDeducted) : 0,
    records,
  });
}

const AVATAR_EXT = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};
const MAX_AVATAR_BYTES = 512 * 1024;

async function uploadAvatar(openid, payload) {
  const contentType = typeof payload?.contentType === 'string' ? payload.contentType.trim().toLowerCase() : '';
  const ext = AVATAR_EXT[contentType];
  if (!ext) throw new CheckoutError('头像仅支持 JPG、PNG 或 WebP 格式');
  const rawBase64 = typeof payload?.base64 === 'string' ? payload.base64.trim() : '';
  if (!rawBase64 || rawBase64.length > Math.ceil((MAX_AVATAR_BYTES * 4) / 3) + 16) {
    throw new CheckoutError('头像图片过大，请换一张小一点的图片');
  }
  const buf = Buffer.from(rawBase64, 'base64');
  if (!buf.length || buf.length > MAX_AVATAR_BYTES) {
    throw new CheckoutError('头像图片大小须在 512 KB 以内');
  }
  const env = process.env;
  const accessKeyId = (env.TOS_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (env.TOS_SECRET_ACCESS_KEY || '').trim();
  if (!accessKeyId || !secretAccessKey) {
    throw new CheckoutError('对象存储尚未配置凭证，请联系商家');
  }
  const bucket = (env.TOS_BUCKET || 'demi-photo').trim();
  const region = (env.TOS_REGION || 'cn-guangzhou').trim();
  const endpoint = (env.TOS_ENDPOINT || `tos-${region}.volces.com`).trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const objectKey = `goods/avatars/${customerKey(openid).slice(0, 12)}/${Date.now()}-${randomUUID()}.${ext}`;
  const signed = presignTosPut({
    accessKeyId,
    secretAccessKey,
    bucket,
    region,
    endpoint,
    objectKey,
    contentType,
  });
  const res = await fetch(signed.uploadUrl, {
    method: 'PUT',
    headers: signed.headers,
    body: buf,
  });
  if (res.status !== 200) {
    throw new CheckoutError(`头像上传失败（HTTP ${res.status}）`);
  }
  return success({ avatarUrl: signed.publicUrl });
}

exports.main = async (event) => {
  const { OPENID } = cloud.getWXContext();
  if (!OPENID) return { success: false, message: '无法识别当前微信用户' };

  const action = event?.action;
  if (pendingActions.has(action)) {
    return { success: false, message: '此订单操作尚未开放' };
  }
  if (!['count', 'hide', 'avatar.upload', 'pricing.quote', 'pricing.reference', 'points.summary', 'shipping.estimate', 'create', 'detail', 'list', 'cancel', 'applyCancel', 'applyReturn', 'cancelReturn', 'confirmReceived'].includes(action)) return { success: false, message: '不支持的订单操作' };

  try {
    if (action === 'avatar.upload') return await uploadAvatar(OPENID, event.args?.[0]);
    const db = getDatabase();
    const { command } = db;
    if (action === 'shipping.estimate') {
      const shippingDoc = await readOptionalDocument(db.collection('wholesale_settings').doc('shipping'));
      const shippingCfg = shippingDoc?.value ?? shippingDoc;
      if (shippingCfg?.distanceEnabled !== true) return success(null);
      return success(await estimateDrivingRoute(shippingCfg, event.args?.[0]?.address));
    }
    if (['cancel', 'applyCancel'].includes(action)) return success(await cancelOrder(db, OPENID, event.args?.[0], action === 'applyCancel'));
    if (action === 'applyReturn') return success(await applyReturnRequest(db, OPENID, event.args?.[0]));
    if (action === 'cancelReturn') return success(await cancelReturnRequest(db, OPENID, event.args?.[0]));
    if (action === 'confirmReceived') return await confirmReceivedOrder(db, OPENID, event.args?.[0]);
    if (action === 'points.summary') return await readUserPoints(db, OPENID);
    if (action === 'pricing.reference') return success(await issuePricingReference(db, OPENID));
    if (action === 'pricing.quote') return success(await quoteTiers(db, OPENID, event.args?.[0], event.args?.[1] === true));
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
    const expected = error instanceof CheckoutError || error instanceof PricingError;
    if (!expected) console.error('Order operation failed', action, error?.errCode || error?.code || error?.name);
    return { success: false, message: expected ? error.message : '订单操作失败，请稍后重试' };
  }
};

exports.readOrders = readOrders;
exports.confirmReceivedOrder = confirmReceivedOrder;
exports.readUserPoints = readUserPoints;
