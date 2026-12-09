import Dialog from 'tdesign-miniprogram/dialog/index';
import { cartItems, fetchCartGroupData, updateCart } from '../../services/cart/cart';

Page({
  data: { cartGroupData: null },

  onShow() {
    this.getTabBar()?.init();
    this.refreshData().catch((error) => this.showError(error));
  },

  async refreshData() {
    const refresh = (this.cartRefresh || 0) + 1;
    this.cartRefresh = refresh;
    const { data } = await fetchCartGroupData();
    if (this.cartRefresh !== refresh) return;
    const storeGoods = [];
    const withKey = (item) => ({ ...item, extKey: item.extKey || JSON.stringify([item.spuId, item.skuId]) });
    for (const store of data.storeGoods) {
      const shortage = (store.shortageGoodsList || []).map(withKey);
      const groups = store.promotionGoodsList.map((group, index) => ({
        ...group, groupKey: String(group.promotionId ?? group.extKey ?? index),
        goodsPromotionList: group.goodsPromotionList.map(withKey).filter((item) => {
          if (Number(item.stockQuantity) > 0) return true;
          shortage.push(item);
          return false;
        }),
      }));
      const items = groups.flatMap((group) => group.goodsPromotionList);
      if (items.length || shortage.length) {
        storeGoods.push({
          ...store, promotionGoodsList: groups, shortageGoodsList: shortage,
          isSelected: items.length > 0 && items.every((item) => item.isSelected),
          storeStockShortage: items.some((item) => item.quantity > item.stockQuantity),
        });
      }
    }
    const items = cartItems({ storeGoods });
    const selected = items.filter((item) => item.isSelected && item.quantity <= item.stockQuantity);
    this.setData({
      cartGroupData: {
        ...data, storeGoods, invalidGoodItems: data.invalidGoodItems.map(withKey),
        isNotEmpty: storeGoods.length > 0 || data.invalidGoodItems.length > 0,
        isAllSelected: items.length > 0 && selected.length === items.length,
        totalAmount: selected.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity), 0),
        selectedGoodsCount: selected.reduce((sum, item) => sum + Number(item.quantity), 0),
      },
    });
  },

  showError(error) {
    wx.showToast({ title: error.message || '购物车操作失败', icon: 'none' });
  },

  changeCart(operation, params) {
    const previous = this.cartChange || Promise.resolve();
    this.cartChange = previous.then(async () => {
      try {
        await updateCart(operation, params);
      } finally {
        await this.refreshData();
      }
    }).catch((error) => this.showError(error));
    return this.cartChange;
  },

  onGoodsSelect({ detail: { goods, isSelected } }) {
    this.changeCart('selectCartItem', { ...goods, isSelected });
  },

  onStoreSelect({ detail: { store, isSelected } }) {
    this.changeCart('selectCartStore', { storeId: store.storeId, isSelected });
  },

  onQuantityChange({ detail: { goods, quantity } }) {
    if (Number(quantity) === Number(goods.quantity)) return;
    this.changeCart('changeCartQuantity', { ...goods, quantity });
  },

  goCollect({ detail }) {
    const promotionID = detail?.promotion?.promotionId || '123';
    wx.navigateTo({
      url: `/pages/promotion/promotion-detail/index?promotion_id=${encodeURIComponent(promotionID)}`,
    });
  },

  goGoodsDetail({ detail: { goods } }) {
    wx.navigateTo({ url: `/pages/goods/details/index?spuId=${encodeURIComponent(goods.spuId)}` });
  },

  clearInvalidGoods() {
    this.changeCart('clearInvalidCartItems');
  },

  onGoodsDelete({ detail: { goods } }) {
    Dialog.confirm({ content: '确认删除该商品吗?', confirmBtn: '确定', cancelBtn: '取消' })
      .then(() => this.changeCart('deleteCartItem', goods))
      .catch(() => {});
  },

  onSelectAll({ detail: { isAllSelected } }) {
    this.changeCart('selectCartAll', { isSelected: !isAllSelected });
  },

  async onToSettle() {
    await this.cartChange;
    const goods = cartItems(this.data.cartGroupData || { storeGoods: [] })
      .filter((item) => item.isSelected && item.quantity <= item.stockQuantity);
    if (!goods.length) return;
    wx.setStorageSync('order.goodsRequestList', JSON.stringify(goods));
    wx.navigateTo({ url: '/pages/order/order-confirm/index?type=cart' });
  },

  onGotoHome() {
    wx.switchTab({ url: '/pages/home/home' });
  },
});
