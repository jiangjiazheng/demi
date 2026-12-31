import { request, requestSilent } from '../_utils/request';

/** 获取个人中心信息 */
export function fetchUserCenter(options = {}) {
  return options?.silent ? requestSilent('fetchUserCenter') : request('fetchUserCenter');
}
