import { request } from '../_utils/request';

/** 获取收货地址 */
export function fetchDeliveryAddress(id = 0) {
  return request('fetchDeliveryAddress', id);
}

/** 获取收货地址列表 */
export function fetchDeliveryAddressList(len = 20) {
  return request('fetchDeliveryAddressList', len);
}

export function saveDeliveryAddress(address) {
  return request('saveAddress', address);
}

export function deleteDeliveryAddress(id) {
  return request('deleteAddress', id);
}
