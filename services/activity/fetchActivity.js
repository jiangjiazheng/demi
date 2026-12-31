import { request } from '../_utils/request';

/** 获取活动详情 */
export function fetchActivity(ID = 0) {
  return request('fetchActivity', ID);
}
