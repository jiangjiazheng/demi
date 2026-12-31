import { request } from '../_utils/request';

/** 获取评价商品 */
export function getGoods(parameter) {
  return request('getGoods', parameter);
}
