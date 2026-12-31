import { request } from '../../_utils/request';

/** 获取评价详情 */
export function getCommentDetail(params) {
  return request('getCommentDetail', params);
}
