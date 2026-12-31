import Dialog from 'tdesign-miniprogram/dialog/index';
import { config } from '../../config/index';
import { dataSource } from '../../config/data-source';
import { withRequestLoading } from '../../services/_utils/request-loading';
import { cartCount, cartItems, fetchCartGroupData, updateCart } from '../../services/cart/cart';
import { formatTierHintText, skuTierPrice, skuTierProgress } from '../../services/good/sku-pricing';

const QUANTITY_DEBOUNCE_MS = 300;

function storeDisplayKey({ storeId, storeName }) {
  // 德米云库的模板商品保留 1000，后台新建商品未填店铺时读取为 1。
  if (!config.useMock && dataSource.mode === 'cloud' &&
      dataSource.cloudEnv === 'content-caterpillar-d0bmec1b4989' &&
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

  onHide() {
    this.flushPendingQuantityWrites();
  },

  onUnload() {
    this.flushPendingQuantityWrites();
  },

  onShow() {
    this.getTabBar()?.init();
    const silent = Boolean(this.data.cartGroupData);
    this.refreshData({ silent }).catch((error) => this.showError(error));
  },

  retryLoad() {
    return this.refreshData().catch((error) => this.showError(error));
  },

  async refreshData(options = {}) {
    const { skipPendingWrites = false, ...fetchOptions } = options || {};
    if (!skipPendingWrites) {
      if (this.quantityTimers().size) {
        await this.flushPendingQuantityWrites();
      } else if (this.cartChange) {
        await this.cartChange;
      }
    }
    const refresh = (this.cartRefresh || 0) + 1;
    this.cartRefresh = refresh;
    this.setData({ cartLoadError: false });
    let data;
    try {
      ({ data } = await fetchCartGroupData(undefined, fetchOptions));
    } catch (error) {
      if (this.cartRefresh === refresh && !(fetchOptions.silent && this.data.cartGroupData)) {
        this.setData({ cartGroupData: null, cartLoadError: true });
      }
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
    this.cartSyncDirty = false;
    this.setData(this.applyManageState(nextCartGroupData));
  },

  showError(error) {
    wx.showToast({ title: error.message || '购物车操作失败', icon: 'none' });
  },

  quantityTimers() {
    this.pendingQuantityTimers ??= new Map();
    return this.pendingQuantityTimers;
  },

  quantityPayloads() {
    this.pendingQuantityPayloads ??= new Map();
    return this.pendingQuantityPayloads;
  },

  recomputeCartData(cartGroupData) {
    if (!cartGroupData?.storeGoods) return cartGroupData;
    const allItems = cartItems(cartGroupData);
    const combined = new Map();
    for (const item of allItems) {
      const selected = item.isSelected && Number(item.quantity) <= Number(item.stockQuantity);
      if (!selected) continue;
      const key = String(item.productKey || item.spuId);
      combined.set(key, (combined.get(key) || 0) + Number(item.quantity));
    }
    const updateItem = (item) => {
      const qty = Number(item.quantity);
      const stock = Number(item.stockQuantity);
      const shortageStock = qty > stock;
      const selected = item.isSelected && !shortageStock;
      const tiers = Array.isArray(item.pricingTiers) ? item.pricingTiers : null;
      if (!tiers) return { ...item, shortageStock };
      const isPerSku = item.tierPricingMode === 'per_sku';
      const productKey = String(item.productKey || item.spuId);
      const activeCount = selected ? (isPerSku ? qty : (combined.get(productKey) || qty)) : 0;
      const quoteQty = selected ? activeCount : 1;
      const tieredPrice = skuTierPrice(tiers, item.skuId, quoteQty);
      const price = tieredPrice !== undefined ? tieredPrice : (item.baseSkuPrice ?? item.price);
      const tierHint = skuTierProgress(tiers, item.skuId, activeCount);
      return {
        ...item,
        shortageStock,
        price,
        tierHint,
        tierHintText: formatTierHintText(tierHint),
      };
    };
    const storeGoods = cartGroupData.storeGoods.map((store) => {
      const promotionGoodsList = store.promotionGoodsList.map((group) => ({
        ...group,
        goodsPromotionList: group.goodsPromotionList.map(updateItem),
      }));
      const shortageGoodsList = (store.shortageGoodsList || []).map(updateItem);
      const items = promotionGoodsList.flatMap((group) => group.goodsPromotionList);
      const storeSelectable = items.filter((item) => Number(item.quantity) <= Number(item.stockQuantity));
      return {
        ...store,
        promotionGoodsList,
        shortageGoodsList,
        isSelected: storeSelectable.length > 0 && storeSelectable.every((item) => item.isSelected),
        storeStockShortage: items.some((item) => Number(item.quantity) > Number(item.stockQuantity)),
      };
    });
    const nextItems = cartItems({ storeGoods });
    const selectable = nextItems.filter((item) => Number(item.quantity) <= Number(item.stockQuantity));
    const selected = selectable.filter((item) => item.isSelected);
    return {
      ...cartGroupData,
      storeGoods,
      isNotEmpty: storeGoods.length > 0 || (cartGroupData.invalidGoodItems || []).length > 0,
      isAllSelected: selectable.length > 0 && selected.length === selectable.length,
      totalAmount: selected.filter((item) => !item.priceUnavailable).reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity), 0),
      selectedGoodsCount: selected.reduce((sum, item) => sum + Number(item.quantity), 0),
      selectedPoints: selected.reduce((sum, item) => sum + Math.max(0, Math.floor(Number(item.pointsPerUnit) || 0)) * Number(item.quantity), 0),
    };
  },

  applyOptimisticQuantity(targetKey, nextQty) {
    const current = this.data.cartGroupData;
    if (!current?.storeGoods) return;
    this.cartRefresh = (this.cartRefresh || 0) + 1;
    const replace = (item) => (item.extKey === targetKey ? { ...item, quantity: nextQty } : item);
    const updated = {
      ...current,
      storeGoods: current.storeGoods.map((store) => ({
        ...store,
        promotionGoodsList: store.promotionGoodsList.map((group) => ({
          ...group,
          goodsPromotionList: group.goodsPromotionList.map(replace),
        })),
        shortageGoodsList: (store.shortageGoodsList || []).map(replace),
      })),
    };
    const recomputed = this.recomputeCartData(updated);
    this.getTabBar?.()?.setCartCount?.(cartCount(recomputed));
    this.setData(this.applyManageState(recomputed));
  },

  dispatchQuantityWrite(key, payload) {
    const payloads = this.quantityPayloads();
    const timers = this.quantityTimers();
    const timer = timers.get(key);
    if (timer != null) {
      clearTimeout(timer);
      timers.delete(key);
    }
    const previous = this.cartChange || Promise.resolve();
    this.cartChange = previous.then(async () => {
      try {
        await updateCart('changeCartQuantity', payload, { silent: true });
        if (payloads.get(key) === payload) payloads.delete(key);
      } catch (error) {
        const isLatest = payloads.get(key) === payload;
        if (isLatest) {
          payloads.delete(key);
          this.lastCartWriteError = error;
          this.showError(error);
          try {
            await this.refreshData({ silent: true, skipPendingWrites: true });
          } catch {
            this.cartSyncDirty = true;
          }
        }
      }
    }).catch((error) => {
      this.lastCartWriteError = error;
      this.showError(error);
    });
    return this.cartChange;
  },

  flushPendingQuantityWrites() {
    const timers = this.quantityTimers();
    const payloads = this.quantityPayloads();
    for (const [key, timer] of [...timers.entries()]) {
      clearTimeout(timer);
      timers.delete(key);
      const payload = payloads.get(key);
      if (payload) this.dispatchQuantityWrite(key, payload);
    }
    return this.cartChange || Promise.resolve();
  },

  queueCartChange(save) {
    this.flushPendingQuantityWrites();
    const previous = this.cartChange || Promise.resolve();
    this.cartChange = previous.then(async () => {
      try {
        await save();
      } finally {
        await this.refreshData({ skipPendingWrites: true });
      }
    }).catch((error) => this.showError(error));
    return this.cartChange;
  },

  changeCart(operation, params) {
    return this.queueCartChange(() => updateCart(operation, params));
  },

  enqueueSilentCartWrite(save) {
    this.flushPendingQuantityWrites();
    const previous = this.cartChange || Promise.resolve();
    this.cartChange = previous.then(async () => {
      try {
        await save();
      } catch (error) {
        this.lastCartWriteError = error;
        this.showError(error);
        try {
          await this.refreshData({ silent: true, skipPendingWrites: true });
        } catch {
          this.cartSyncDirty = true;
        }
      }
    }).catch((error) => {
      this.lastCartWriteError = error;
      this.showError(error);
    });
    return this.cartChange;
  },

  applyOptimisticSelection(matcher, isSelected) {
    const current = this.data.cartGroupData;
    if (!current?.storeGoods) return;
    this.cartRefresh = (this.cartRefresh || 0) + 1;
    const toggle = (item, store) => {
      if (!matcher(item, store)) return item;
      const shortage = Number(item.quantity) > Number(item.stockQuantity);
      const nextSelected = isSelected ? !shortage : false;
      return item.isSelected === nextSelected ? item : { ...item, isSelected: nextSelected };
    };
    const updated = {
      ...current,
      storeGoods: current.storeGoods.map((store) => ({
        ...store,
        promotionGoodsList: store.promotionGoodsList.map((group) => ({
          ...group,
          goodsPromotionList: group.goodsPromotionList.map((item) => toggle(item, store)),
        })),
      })),
    };
    this.setData(this.applyManageState(this.recomputeCartData(updated)));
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
    const targetKey = goods.extKey || JSON.stringify([goods.spuId, goods.skuId]);
    this.applyOptimisticSelection((item) => (item.extKey || JSON.stringify([item.spuId, item.skuId])) === targetKey, !!isSelected);
    return this.enqueueSilentCartWrite(() => updateCart('selectCartItem', {
      spuId: goods.spuId,
      skuId: goods.skuId,
      isSelected: !!isSelected,
    }, { silent: true }));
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
    const targetKey = store.displayKey ?? String(store.storeId);
    this.applyOptimisticSelection(
      (_item, rowStore) => (rowStore.displayKey ?? String(rowStore.storeId)) === targetKey,
      !!isSelected,
    );
    if (!store.isMerged) {
      return this.enqueueSilentCartWrite(() => updateCart('selectCartStore', {
        storeId: store.storeId,
        isSelected: !!isSelected,
      }, { silent: true }));
    }
    return this.enqueueSilentCartWrite(async () => {
      // 购物车快照中的店铺 ID 可能落后于当前商品，按 SPU / SKU 勾选展示中的可选行。
      for (const item of cartItems({ storeGoods: [store] })) {
        if (isSelected && Number(item.quantity) > Number(item.stockQuantity)) continue;
        await updateCart('selectCartItem', { spuId: item.spuId, skuId: item.skuId, isSelected: !!isSelected }, { silent: true });
      }
    });
  },

  onQuantityChange({ detail: { goods, quantity } }) {
    const nextQty = Number(quantity);
    if (!Number.isSafeInteger(nextQty) || nextQty < 1 || nextQty === Number(goods.quantity)) return;
    const key = goods.extKey || JSON.stringify([goods.spuId, goods.skuId]);
    this.applyOptimisticQuantity(key, nextQty);
    const payload = { spuId: goods.spuId, skuId: goods.skuId, quantity: nextQty };
    const timers = this.quantityTimers();
    const payloads = this.quantityPayloads();
    const previousTimer = timers.get(key);
    if (previousTimer != null) clearTimeout(previousTimer);
    payloads.set(key, payload);
    timers.set(key, setTimeout(() => {
      timers.delete(key);
      const latest = payloads.get(key);
      if (latest) this.dispatchQuantityWrite(key, latest);
    }, QUANTITY_DEBOUNCE_MS));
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
    const nextSelected = !isAllSelected;
    this.applyOptimisticSelection(() => true, nextSelected);
    return this.enqueueSilentCartWrite(() => updateCart('selectCartAll', { isSelected: nextSelected }, { silent: true }));
  },

  async onToSettle() {
    if (this.settling) return;
    this.settling = true;
    try {
      const hadDirtyState = Boolean(this.cartSyncDirty);
      this.lastCartWriteError = null;
      await withRequestLoading(async () => {
        await this.flushPendingQuantityWrites();
        if (!this.lastCartWriteError && this.cartSyncDirty) {
          try {
            await this.refreshData({ silent: true, skipPendingWrites: true });
          } catch (error) {
            this.lastCartWriteError = error;
          }
        }
      }, '结算中…');
      if (this.lastCartWriteError) {
        const flushError = this.lastCartWriteError;
        this.lastCartWriteError = null;
        this.showError(flushError);
        return;
      }
      if (hadDirtyState) {
        this.showError(new Error('购物车数据已同步，请核对后重新结算'));
        return;
      }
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
    } finally {
      this.settling = false;
    }
  },

  onGotoHome() {
    wx.switchTab({ url: '/pages/home/home' });
  },
});
