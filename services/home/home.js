import { request, requestSilent } from '../_utils/request';

/** 获取首页数据 */
export function fetchHome(options = {}) {
  return options?.silent ? requestSilent('fetchHome') : request('fetchHome');
}
