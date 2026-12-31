import { request } from '../../../services/_utils/request';

export function getRightsList({ parameter }) {
  return request('getRightsList', { parameter });
}
