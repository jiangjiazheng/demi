import { request } from '../_utils/request';

/** 获取结算数据 */
export function fetchSettleDetail(params) {
  return request('fetchSettleDetail', params);
}

/* 提交订单 */
export function dispatchCommitPay(params) {
  return request('dispatchCommitPay', params);
}

/** 开发票 */
export function dispatchSupplementInvoice(params) {
  return request('dispatchSupplementInvoice', params);
}
