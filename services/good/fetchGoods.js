import { request } from '../_utils/request';

/** 获取商品列表 */
export function fetchGoodsList(pageIndex = 1, pageSize = 20, tab) {
  return tab
    ? request('fetchGoodsList', pageIndex, pageSize, tab)
    : request('fetchGoodsList', pageIndex, pageSize);
}
