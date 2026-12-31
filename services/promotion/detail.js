import { request } from '../_utils/request';

/** 获取活动商品列表 */
export function fetchPromotion(ID = 0) {
  return request('fetchPromotion', ID);
}
