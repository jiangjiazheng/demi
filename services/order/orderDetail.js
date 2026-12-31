import { request } from '../_utils/request';

/** 获取订单详情数据 */
export function fetchOrderDetail(params) {
  return request('fetchOrderDetail', params);
}

/** 获取客服数据 */
export function fetchBusinessTime(params) {
  return request('fetchBusinessTime', params);
}
