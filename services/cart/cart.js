import { request, requestSilent } from '../_utils/request';
import { config } from '../../config/index';

/** 获取购物车mock数据 */
function mockFetchCartGroupData(params) {
  const { delay } = require('../_utils/delay');
  const { genCartGroupData } = require('../../model/cart');

  return delay().then(() => genCartGroupData(params));
}

/** 获取购物车数据 */
export function fetchCartGroupData(params, options = {}) {
  if (config.useMock) {
    return mockFetchCartGroupData(params).then((response) => ({
      ...response,
      data: wx.getStorageSync(mockCartKey) || response.data,
    }));
  }

  return options?.silent ? requestSilent('fetchCartGroupData', params) : request('fetchCartGroupData', params);
}

const mockCartKey = 'wholesale.mock.cart';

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
  if (!config.useMock) {
    const { spuId, skuId, quantity, storeId, isSelected, items, oldSkuId, newSkuId } = params;
    const call = options?.silent ? requestSilent : request;
    return call(operation, { spuId, skuId, quantity, storeId, isSelected, items, oldSkuId, newSkuId });
  }

  const { genCartGroupData } = require('../../model/cart');
  const data = wx.getStorageSync(mockCartKey) || genCartGroupData().data;
  const matches = (item) => String(item.spuId) === String(params.spuId) && String(item.skuId) === String(params.skuId);
  const items = cartItems(data);
  const item = items.find(matches);
  if (operation === 'addCartItem') {
    const quantity = (item ? Number(item.quantity) : 0) + Number(params.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > params.stockQuantity) {
      throw new Error('当前商品库存不足或数量无效');
    }
    if (item) {
      item.quantity = quantity;
    } else {
      let store = data.storeGoods.find((row) => String(row.storeId) === params.storeId);
      if (!store) {
        store = { storeId: params.storeId, storeName: params.storeName, promotionGoodsList: [] };
        data.storeGoods.push(store);
      }
      let group = store.promotionGoodsList.find((row) => row.promotionCode === 'EMPTY_PROMOTION');
      if (!group) {
        group = { promotionCode: 'EMPTY_PROMOTION', goodsPromotionList: [] };
        store.promotionGoodsList.push(group);
      }
      group.goodsPromotionList.push({ ...params, quantity, isSelected: true });
    }
  } else if (operation === 'changeCartQuantity' && item) {
    const quantity = Number(params.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > item.stockQuantity) {
      throw new Error('当前商品库存不足或数量无效');
    }
    item.quantity = quantity;
  } else if (operation === 'selectCartItem' && item) {
    item.isSelected = params.isSelected;
  } else if (operation === 'selectCartAll' || operation === 'selectCartStore') {
    for (const row of items) {
      if (row.stockQuantity > 0 && (operation === 'selectCartAll' || String(row.storeId) === String(params.storeId))) {
        row.isSelected = params.isSelected;
      }
    }
  } else if (operation === 'deleteCartItem') {
    for (const store of data.storeGoods) {
      for (const group of store.promotionGoodsList) {
        group.goodsPromotionList = group.goodsPromotionList.filter((row) => !matches(row));
      }
      if (store.shortageGoodsList) store.shortageGoodsList = store.shortageGoodsList.filter((row) => !matches(row));
    }
    data.invalidGoodItems = data.invalidGoodItems.filter((row) => !matches(row));
  } else if (operation === 'deleteCartItems') {
    const keys = new Set((params.items || []).map((entry) => JSON.stringify([String(entry.spuId), String(entry.skuId)])));
    const keep = (row) => !keys.has(JSON.stringify([String(row.spuId), String(row.skuId)]));
    for (const store of data.storeGoods) {
      for (const group of store.promotionGoodsList) {
        group.goodsPromotionList = group.goodsPromotionList.filter(keep);
      }
      if (store.shortageGoodsList) store.shortageGoodsList = store.shortageGoodsList.filter(keep);
    }
    data.invalidGoodItems = data.invalidGoodItems.filter(keep);
  } else if (operation === 'switchCartSku') {
    const oldItem = items.find((row) => String(row.spuId) === String(params.spuId) && String(row.skuId) === String(params.oldSkuId));
    if (!oldItem) throw new Error('购物车商品不存在');
    oldItem.skuId = String(params.newSkuId);
  } else if (operation === 'clearInvalidCartItems') {
    data.invalidGoodItems = [];
  } else {
    throw new Error('购物车商品不存在');
  }
  wx.setStorageSync(mockCartKey, data);
  return { count: cartCount(data) };
}
