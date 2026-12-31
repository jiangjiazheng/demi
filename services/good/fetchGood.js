import { request } from '../_utils/request';

/** 获取商品详情 */
export function fetchGood(ID = 0) {
  return request('fetchGood', ID);
}
