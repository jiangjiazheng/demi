import Dialog from 'tdesign-miniprogram/dialog/index';
import { config } from '../../config/index';
import { dataSource } from '../../config/data-source';
import { withRequestLoading } from '../../services/_utils/request-loading';
import { cartCount, cartItems, fetchCartGroupData, updateCart } from '../../services/cart/cart';

function storeDisplayKey({ storeId, storeName }) {
  // 德米云库的模板商品保留 1000，后台新建商品未填店铺时读取为 1。
  if (!config.useMock && dataSource.mode === 'cloud' &&
      ['quixotic-lemming-d9e3ynpf934570b', 'content-caterpillar-d0bmec1b4989'].includes(dataSource.cloudEnv) &&
      storeName === '德米' && ['1', '1000'].includes(String(storeId))) {
    return 'demi';
  }
  return JSON.stringify([storeId]);
}

Page({
  data: { cartGroupData: null, cartLoadError: false, managing: false, manageCount: 0, manageAllSelected: false },

  manageKeys() {
    this.manageSelectedKeys ??= new Set();
    return this.manageSelectedKeys;
  },

  manageableItems(cartGroupData) {
    if (!cartGroupData?.storeGoods) return [];
    return cartGroupData.storeGoods.flatMap((store) => [
      ...cartItems({ storeGoods: [store] }),
      ...(store.shortageGoodsList || []),
    ]);
  },

  applyManageState(cartGroupData, managing = this.data.managing) {
    const keys = this.manageKeys();
    const allItems = this.manageableItems(cartGroupData);
    const validKeys = new Set(allItems.map((item) => item.extKey));
    for (const key of [...keys]) {
      if (!validKeys.has(key)) keys.delete(key);
    }
    const nextManaging = allItems.length > 0 ? managing : false;
    if (!nextManaging) keys.clear();
    const storeGoods = (cartGroupData?.storeGoods || []).map((store) => {
      const promotionGoodsList = store.promotionGoodsList.map((group) => ({
        ...group,
        goodsPromotionList: group.goodsPromotionList.map((item) => ({
          ...item,
          manageSelected: keys.has(item.extKey),
        })),
      }));
      const shortageGoodsList = (store.shortageGoodsList || []).map((item) => ({
        ...item,
        manageSelected: keys.has(item.extKey),
      }));
      const storeItems = [
        ...promotionGoodsList.flatMap((group) => group.goodsPromotionList),
        ...shortageGoodsList,
      ];
      return {
        ...store,
        promotionGoodsList,
        shortageGoodsList,
        manageSelected: storeItems.length > 0 && storeItems.every((item) => item.manageSelected),
      };
    });
    const manageCount = allItems.filter((item) => keys.has(item.extKey)).length;
    const manageAllSelected = allItems.length > 0 && manageCount === allItems.length;
    return {
      cartGroupData: cartGroupData ? { ...cartGroupData, storeGoods } : cartGroupData,
      managing: nextManaging,
      manageCount,
      manageAllSelected,
    };
  },

  onShow() {
    this.getTabBar()?.init();
    this.retryLoad();
  },

  retryLoad() {
    return this.refreshData().catch((error) => this.showError(error));
  },

  async refreshData() {
    const refresh = (this.cartRefresh || 0) + 1;
    this.cartRefresh = refresh;
    this.setData({ cartLoadError: false });
    let data;
    try {
      ({ data } = await fetchCartGroupData());
    } catch (error) {
      if (this.cartRefresh === refresh) this.setData({ cartGroupData: null, cartLoadError: true });
      throw error;
    }
    if (this.cartRefresh !== refresh) return;
    this.getTabBar?.()?.setCartCount?.(cartCount(data));
    const displayStores = new Map();
    const withKey = (item) => ({
      ...item,
      extKey: item.extKey || JSON.stringify([item.spuId, item.skuId]),
      shortageStock: Number(item.quantity) > Number(item.stockQuantity),
    });
    for (const store of data.storeGoods) {
      const shortage = (store.shortageGoodsList || []).map(withKey);
      const groups = store.promotionGoodsList.map((group, index) => ({
        ...group, storeId: store.storeId,
        groupKey: JSON.stringify([store.storeId, group.promotionId ?? group.extKey ?? index, index]),
        goodsPromotionList: group.goodsPromotionList.map(withKey).filter((item) => {
          if (Number(item.stockQuantity) > 0) return true;
          shortage.push(item);
          return false;
        }),
      }));
      if (!shortage.length && !groups.some((group) => group.goodsPromotionList.length)) continue;
      const displayKey = storeDisplayKey(store);
      const displayStore = displayStores.get(displayKey);
      if (displayStore) {
        displayStore.promotionGoodsList.push(...groups);
        displayStore.shortageGoodsList.push(...shortage);
        displayStore.isMerged = true;
      } else {
        displayStores.set(displayKey, { ...store, displayKey, promotionGoodsList: groups, shortageGoodsList: shortage });
      }
    }
    const storeGoods = [...displayStores.values()];
    for (const store of storeGoods) {
      const items = cartItems({ storeGoods: [store] });
      const storeSelectable = items.filter((item) => Number(item.quantity) <= Number(item.stockQuantity));
      store.isSelected = storeSelectable.length > 0 && storeSelectable.every((item) => item.isSelected);
      store.storeStockShortage = items.some((item) => Number(item.quantity) > Number(item.stockQuantity));
    }
    const items = cartItems({ storeGoods });
    const selectable = items.filter((item) => Number(item.quantity) <= Number(item.stockQuantity));
    const selected = selectable.filter((item) => item.isSelected);
    const nextCartGroupData = {
      ...data, storeGoods, invalidGoodItems: data.invalidGoodItems.map(withKey),
      isNotEmpty: storeGoods.length > 0 || data.invalidGoodItems.length > 0,
      isAllSelected: selectable.length > 0 && selected.length === selectable.length,
      totalAmount: selected.filter((item) => !item.priceUnavailable).reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity), 0),
      selectedGoodsCount: selected.reduce((sum, item) => sum + Number(item.quantity), 0),
      selectedPoints: selected.reduce((sum, item) => sum + Math.max(0, Math.floor(Number(item.pointsPerUnit) || 0)) * Number(item.quantity), 0),
    };
    this.setData(this.applyManageState(nextCartGroupData));
  },

  showError(error) {
    wx.showToast({ title: error.message || '购物车操作失败', icon: 'none' });
  },

  queueCartChange(save) {
    const previous = this.cartChange || Promise.resolve();
    this.cartChange = previous.then(async () => {
      try {
        await save();
      } finally {
        await this.refreshData();
      }
    }).catch((error) => this.showError(error));
    return this.cartChange;
  },

  changeCart(operation, params) {
    return this.queueCartChange(() => updateCart(operation, params));
  },

  onToggleManage() {
    this.manageKeys().clear();
    this.setData(this.applyManageState(this.data.cartGroupData, !this.data.managing));
  },

  onGoodsSelect({ detail: { goods, isSelected } }) {
    if (this.data.managing) {
      const keys = this.manageKeys();
      if (isSelected) keys.add(goods.extKey);
      else keys.delete(goods.extKey);
      this.setData(this.applyManageState(this.data.cartGroupData, true));
      return;
    }
    if (isSelected && Number(goods.quantity) > Number(goods.stockQuantity)) {
      this.showError(new Error('该商品库存不足，请先调小数量'));
      return;
    }
    this.changeCart('selectCartItem', { ...goods, isSelected });
  },

  onStoreSelect({ detail: { store, isSelected } }) {
    if (this.data.managing) {
      const keys = this.manageKeys();
      for (const item of [...cartItems({ storeGoods: [store] }), ...(store.shortageGoodsList || [])]) {
        if (isSelected) keys.add(item.extKey);
        else keys.delete(item.extKey);
      }
      this.setData(this.applyManageState(this.data.cartGroupData, true));
      return;
    }
    if (!store.isMerged) {
      return this.changeCart('selectCartStore', { storeId: store.storeId, isSelected });
    }
    return withRequestLoading(() => this.queueCartChange(async () => {
      // 购物车快照中的店铺 ID 可能落后于当前商品，按 SPU / SKU 勾选展示中的可选行。
      for (const item of cartItems({ storeGoods: [store] })) {
        if (isSelected && Number(item.quantity) > Number(item.stockQuantity)) continue;
        await updateCart('selectCartItem', { spuId: item.spuId, skuId: item.skuId, isSelected });
      }
    }));
  },

  onQuantityChange({ detail: { goods, quantity } }) {
    if (Number(quantity) === Number(goods.quantity)) return;
    this.changeCart('changeCartQuantity', { ...goods, quantity });
  },

  onSwitchSku({ detail: { spuId, oldSkuId, newSkuId } }) {
    if (!spuId || !oldSkuId || !newSkuId || oldSkuId === newSkuId) return;
    return this.changeCart('switchCartSku', { spuId, oldSkuId, newSkuId });
  },

  goCollect({ detail }) {
    const promotionID = detail?.promotion?.promotionId;
    if (!promotionID) return;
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

  onBatchDelete() {
    const keys = this.manageKeys();
    const items = this.manageableItems(this.data.cartGroupData).filter((item) => keys.has(item.extKey));
    if (!items.length) return;
    return Dialog.confirm({ content: `确认删除选中的 ${items.length} 件商品吗?`, confirmBtn: '确定', cancelBtn: '取消' })
      .then(() => {
        keys.clear();
        this.setData({ managing: false, manageCount: 0, manageAllSelected: false });
        return this.changeCart('deleteCartItems', {
          items: items.map(({ spuId, skuId }) => ({ spuId, skuId })),
        });
      })
      .catch(() => {});
  },

  onSelectAll({ detail: { isAllSelected } }) {
    if (this.data.managing) {
      const keys = this.manageKeys();
      const next = !this.data.manageAllSelected;
      keys.clear();
      if (next) {
        for (const item of this.manageableItems(this.data.cartGroupData)) {
          keys.add(item.extKey);
        }
      }
      this.setData(this.applyManageState(this.data.cartGroupData, true));
      return;
    }
    this.changeCart('selectCartAll', { isSelected: !isAllSelected });
  },

  async onToSettle() {
    await this.cartChange;
    const goods = cartItems(this.data.cartGroupData || { storeGoods: [] })
      .filter((item) => item.isSelected);
    if (!goods.length) {
      this.showError(new Error('请先选择要结算的商品'));
      return;
    }
    if (goods.some((item) => Number(item.quantity) > Number(item.stockQuantity))) {
      this.showError(new Error('已选商品中存在库存不足项，请调整数量或取消勾选'));
      return;
    }
    if (goods.some((item) => item.priceUnavailable)) {
      this.showError(new Error('所选商品报价不可用，请刷新或取消勾选'));
      await this.refreshData().catch((error) => this.showError(error));
      return;
    }
    wx.setStorageSync('order.goodsRequestList', JSON.stringify(goods));
    wx.navigateTo({ url: '/pages/order/order-confirm/index?type=cart' });
  },

  onGotoHome() {
    wx.switchTab({ url: '/pages/home/home' });
  },
});
