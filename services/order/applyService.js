import { request } from '../_utils/request';

/** 获取售后单数据 */
export function fetchRightsPreview(params) {
  return request('fetchRightsPreview', params);
}

/** 确认收货 */
export function dispatchConfirmReceived(params) {
  return request('dispatchConfirmReceived', params);
}

/** 获取可选的售后原因列表 */
export function fetchApplyReasonList(params) {
  return request('fetchApplyReasonList', params);
}

/** 发起售后申请 */
export function dispatchApplyService(params) {
  return request('dispatchApplyService', params);
}
