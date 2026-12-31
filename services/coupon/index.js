import { request } from '../_utils/request';

/** 获取优惠券列表 */
export function fetchCouponList(status = 'default') {
  return request('fetchCouponList', status);
}

/** 获取优惠券详情 */
export function fetchCouponDetail(id, status = 'default') {
  return request('fetchCouponDetail', id, status);
}
