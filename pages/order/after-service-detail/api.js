import { request } from '../../../services/_utils/request';
import dayjs from 'dayjs';

export const formatTime = (date, template) => dayjs(date).format(template);

export function getRightsDetail({ rightsNo }) {
  return request('getRightsDetail', { rightsNo });
}

export function cancelRights(params) {
  return request('cancelRights', params);
}
