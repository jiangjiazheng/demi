import { request } from '../_utils/request';

/** 获取个人中心信息 */
export function fetchPerson() {
  return request('fetchPerson');
}
