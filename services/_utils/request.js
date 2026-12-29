import { dataSource } from '../../config/data-source';

import { createCloudDatabaseRequest } from './cloud-database';
import { withRequestLoading } from './request-loading';

let cloudRequest;
let initialized = false;

const orderActions = new Map([
  ['fetchOrdersCount', 'count'],
  ['fetchUserPoints', 'points.summary'],
  ['uploadAvatar', 'avatar.upload'],
  ['issuePricingReference', 'pricing.reference'],
  ['dispatchCommitPay', 'create'],
  ['cancelOrder', 'cancel'],
  ['applyCancelOrder', 'applyCancel'],
  ['applyReturnOrder', 'applyReturn'],
  ['cancelReturnOrder', 'cancelReturn'],
  ['deleteOrder', 'hide'],
  ['changeOrderAddress', 'changeAddress'],
  ['dispatchConfirmReceived', 'confirmReceived'],
  ['dispatchSupplementInvoice', 'requestInvoice'],
]);

async function requestOrder(action, args) {
  let result;
  try {
    ({ result } = await wx.cloud.callFunction({
      name: 'wholesale_order',
      config: { env: dataSource.cloudEnv },
      data: { action, args },
    }));
  } catch {
    throw new Error('订单云函数调用失败，请检查部署、环境和调用权限');
  }
  if (result?.success !== true) throw new Error(result?.message || '订单云函数返回异常');
  return result;
}

export function request(operation, ...args) {
  const title = operation === 'dispatchCommitPay' ? '提交订单中…' : undefined;
  return withRequestLoading(() => performRequest(operation, ...args), title);
}

export function requestSilent(operation, ...args) {
  return performRequest(operation, ...args);
}

async function performRequest(operation, ...args) {
  if (dataSource.mode === 'cloud') {
    if (!wx.cloud) throw new Error('当前微信版本不支持云开发');
    if (!initialized) {
      wx.cloud.init({ env: dataSource.cloudEnv });
      initialized = true;
    }
    const action = orderActions.get(operation);
    if (action) return requestOrder(action, args);
    if (!cloudRequest) {
      cloudRequest = createCloudDatabaseRequest(wx.cloud.database({ env: dataSource.cloudEnv }), requestOrder);
    }
    try {
      return await cloudRequest(operation, ...args);
    } catch (error) {
      if (error.errCode || error.errMsg) {
        console.warn('云数据库请求失败', operation, error.errCode || error.errMsg);
        throw new Error('云数据库操作失败，请检查集合权限、环境和索引');
      }
      throw error;
    }
  }

  if (dataSource.mode !== 'backend' || !dataSource.backendUrl) {
    throw new Error('请配置数据源和后端请求地址');
  }
  return new Promise((resolve, reject) => {
    wx.request({
      url: dataSource.backendUrl,
      method: 'POST',
      header: dataSource.backendHeaders(),
      data: { operation, args },
      success({ statusCode, data }) {
        if (statusCode >= 200 && statusCode < 300 && data?.ok) resolve(data.value);
        else reject(new Error(data?.message || `后端请求失败（${statusCode}）`));
      },
      fail(error) {
        reject(new Error(error.errMsg || '后端连接失败'));
      },
    });
  });
}
