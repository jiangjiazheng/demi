import { request } from '../_utils/request';

/** 获取商品评论数 */
export function fetchCommentsCount(ID = 0) {
  return request('fetchCommentsCount', ID);
}
