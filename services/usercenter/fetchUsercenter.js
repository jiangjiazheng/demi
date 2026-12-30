import { request, requestSilent } from '../_utils/request';
import { config } from '../../config/index';

/** 获取个人中心信息 */
function mockFetchUserCenter() {
  const { delay } = require('../_utils/delay');
  const { genUsercenter } = require('../../model/usercenter');
  return delay(200).then(() => genUsercenter());
}

/** 获取个人中心信息 */
export function fetchUserCenter(options = {}) {
  if (config.useMock) {
    return mockFetchUserCenter();
  }
  return options?.silent ? requestSilent('fetchUserCenter') : request('fetchUserCenter');
}
