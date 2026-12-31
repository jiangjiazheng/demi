import { request, requestSilent } from '../_utils/request';

/** 获取购物车数据 */
export function fetchCartGroupData(params, options = {}) {
  return options?.silent ? requestSilent('fetchCartGroupData', params) : request('fetchCartGroupData', params);
}

export function getSkuCartItem(goods, sku) {
  const thumb = sku.skuImage || sku.image || goods.primaryImage || '';
  return {
    spuId: String(goods.spuId), skuId: String(sku.skuId),
    extKey: JSON.stringify([String(goods.spuId), String(sku.skuId)]),
    storeId: String(goods.storeId || '1'), storeName: goods.storeName || '德米',
    title: goods.title, goodsName: goods.title, thumb, primaryImage: thumb,
    price: Number(sku.priceInfo?.find((price) => Number(price.priceType) === 1)?.price ?? sku.price ?? goods.minSalePrice),
    stockQuantity: Number(sku.stockInfo?.stockQuantity ?? sku.stockQuantity) || 0,
    specInfo: (sku.specInfo || []).map((spec) => {
      const type = (goods.specList || []).find((entry) => String(entry.specId) === String(spec.specId));
      const value = type?.specValueList?.find((entry) => String(entry.specValueId) === String(spec.specValueId));
      return { specTitle: spec.specTitle || type?.title || '', specValue: spec.specValue || value?.specValue || '' };
    }),
  };
}

export function cartItems(data) {
  return data.storeGoods.flatMap((store) => store.promotionGoodsList.flatMap((group) => group.goodsPromotionList));
}

export function cartCount(data) {
  if (!data || !Array.isArray(data.storeGoods)) return 0;
  return cartItems(data).reduce((sum, row) => sum + Math.max(0, Number(row.quantity) || 0), 0);
}

export async function updateCart(operation, params = {}, options = {}) {
  const { spuId, skuId, quantity, storeId, isSelected, items, oldSkuId, newSkuId } = params;
  const call = options?.silent ? requestSilent : request;
  return call(operation, { spuId, skuId, quantity, storeId, isSelected, items, oldSkuId, newSkuId });
}
