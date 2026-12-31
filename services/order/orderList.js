import { request } from '../_utils/request';

/** 获取订单列表数据 */
export function fetchOrders(params) {
  return request('fetchOrders', params);
}

/** 获取订单列表统计 */
export function fetchOrdersCount(params) {
  return request('fetchOrdersCount', params);
}
