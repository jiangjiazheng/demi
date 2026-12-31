import { request } from '../_utils/request';
import { dataSource } from '../../config/data-source';

/** 获取搜索结果 */
export function getSearchResult(params) {
  const query = dataSource.mode === 'cloud' ? { ...params, saveHistory: false } : params;
  return request('getSearchResult', query);
}
