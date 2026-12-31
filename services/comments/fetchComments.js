import { request } from '../_utils/request';

/** 获取商品评论 */
export function fetchComments(params) {
  return request('fetchComments', params);
}
