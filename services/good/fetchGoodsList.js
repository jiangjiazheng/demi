import { request } from '../_utils/request';

/** 获取商品列表 */
export function fetchGoodsList(params) {
  return request('searchGoodsList', params);
}
