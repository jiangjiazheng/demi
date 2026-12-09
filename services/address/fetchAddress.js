import { request } from '../_utils/request';
import { config } from '../../config/index';

/** 获取收货地址 */
function mockFetchDeliveryAddress(id) {
  const { delay } = require('../_utils/delay');
  const { genAddress } = require('../../model/address');

  return delay().then(() => genAddress(id));
}

/** 获取收货地址 */
export function fetchDeliveryAddress(id = 0) {
  if (config.useMock) {
    return mockFetchDeliveryAddress(id);
  }

  return request('fetchDeliveryAddress', id);
}

/** 获取收货地址列表 */
function mockFetchDeliveryAddressList(len = 0) {
  const { delay } = require('../_utils/delay');
  const { genAddressList } = require('../../model/address');

  return delay().then(() =>
    genAddressList(len).map((address) => {
      return {
        ...address,
        phoneNumber: address.phone,
        address: `${address.provinceName}${address.cityName}${address.districtName}${address.detailAddress}`,
        tag: address.addressTag,
      };
    }),
  );
}

/** 获取收货地址列表 */
export function fetchDeliveryAddressList(len = config.useMock ? 10 : 20) {
  if (config.useMock) {
    return mockFetchDeliveryAddressList(len);
  }

  return request('fetchDeliveryAddressList', len);
}

export function saveDeliveryAddress(address) {
  return request('saveAddress', address);
}

export function deleteDeliveryAddress(id) {
  return request('deleteAddress', id);
}
