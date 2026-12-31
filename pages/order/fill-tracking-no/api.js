import { request } from '../../../services/_utils/request';

export function create(params) {
  return request('saveTracking', params);
}

export function update(params) {
  return request('saveTracking', params);
}

export function getDeliverCompanyList() {
  return request('getDeliverCompanyList');
}
