import { request } from '../_utils/request';

/** 获取活动列表 */
export function fetchActivityList(pageIndex = 1, pageSize = 20) {
  return request('fetchActivityList', pageIndex, pageSize);
}
