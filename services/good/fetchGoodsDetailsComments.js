import { request } from '../_utils/request';

/** 获取商品详情页评论数 */
export function getGoodsDetailsCommentsCount(spuId = 0) {
  return request('getGoodsDetailsCommentsCount', spuId);
}

/** 获取商品详情页评论 */
export function getGoodsDetailsCommentList(spuId = 0) {
  return request('getGoodsDetailsCommentList', spuId);
}
