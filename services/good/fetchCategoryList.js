import { request } from '../_utils/request';

/** 获取商品分类 */
export function getCategoryList() {
  return request('getCategoryList');
}
