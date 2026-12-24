import { fetchGoodsList } from '../../../services/good/fetchGoodsList';
import { parsePriceRange } from '../../../services/good/price-filter';
import Toast from 'tdesign-miniprogram/toast/index';

Page({
  data: {
    goodsList: [],
    layout: 0,
    sorts: '',
    overall: 1,
    show: false,
    minVal: '',
    maxVal: '',
    hasLoaded: false,
    loadMoreStatus: 0,
    appliedMin: null,
    appliedMax: null,
  },

  pageNum: 1,
  pageSize: 30,

  handleFilterChange(e) {
    const { layout, overall, sorts } = e.detail;
    const changed = overall !== this.data.overall || sorts !== this.data.sorts;
    this.setData({ layout, sorts, overall });
    if (changed) this.init(true);
  },

  async init(reset = true) {
    if (!reset && this.data.loadMoreStatus !== 0) return;
    const requestId = (this.listRequestId || 0) + 1;
    this.listRequestId = requestId;
    this.retryReset = reset;
    const { overall, sorts, appliedMin, appliedMax } = this.data;
    const pageNum = reset ? 1 : this.pageNum + 1;
    this.setData({
      loadMoreStatus: 1,
      ...(reset ? { goodsList: [], hasLoaded: false } : {}),
    });
    try {
      const { spuList, totalCount } = await fetchGoodsList({
        sort: overall ? 0 : 1,
        sortType: sorts === 'desc' ? 1 : 0,
        pageNum,
        pageSize: this.pageSize,
        categoryId: this.categoryId,
        ...(this.unclassified ? { unclassified: true } : {}),
        minPrice: appliedMin ?? undefined,
        maxPrice: appliedMax ?? undefined,
      });
      if (requestId !== this.listRequestId) return;
      const goodsList = reset ? spuList : this.data.goodsList.concat(spuList);
      this.pageNum = pageNum;
      this.setData({
        goodsList,
        loadMoreStatus: !spuList.length || goodsList.length >= totalCount ? 2 : 0,
        hasLoaded: true,
      });
    } catch (error) {
      if (requestId !== this.listRequestId) return;
      this.setData({ loadMoreStatus: 3 });
      wx.showToast({ title: error.message || '商品加载失败', icon: 'none' });
    }
  },

  onRetry() {
    this.setData({ loadMoreStatus: 0 });
    this.init(this.retryReset);
  },

  onLoad({ categoryId, unclassified } = {}) {
    this.categoryId = categoryId;
    this.unclassified = unclassified === '1';
    if (this.unclassified) wx.setNavigationBarTitle({ title: '未分类商品' });
    this.init(true);
  },

  onReachBottom() {
    this.init(false);
  },

  handleAddCart(event) {
    const item = this.data.goodsList[event.detail.index];
    if (item) wx.navigateTo({ url: `/pages/goods/details/index?spuId=${encodeURIComponent(item.spuId)}&addCart=1` });
  },

  tagClickHandle() {
    Toast({
      context: this,
      selector: '#t-toast',
      message: '点击标签',
    });
  },

  gotoGoodsDetail(e) {
    const { index } = e.detail;
    const { spuId } = this.data.goodsList[index];
    wx.navigateTo({
      url: `/pages/goods/details/index?spuId=${spuId}`,
    });
  },

  showFilterPopup() {
    this.setData({
      show: true,
      minVal: this.data.appliedMin === null ? '' : String(this.data.appliedMin / 100),
      maxVal: this.data.appliedMax === null ? '' : String(this.data.appliedMax / 100),
    });
  },

  showFilterPopupClose() {
    this.setData({
      show: false,
    });
  },

  onMinValAction(e) {
    const { value } = e.detail;
    this.setData({ minVal: value });
  },

  onMaxValAction(e) {
    const { value } = e.detail;
    this.setData({ maxVal: value });
  },

  reset() {
    this.setData({ minVal: '', maxVal: '' });
  },

  confirm() {
    const { minVal, maxVal } = this.data;
    const range = parsePriceRange(minVal, maxVal);
    if (!range) {
      Toast({ context: this, selector: '#t-toast', message: '请输入正确的价格范围' });
      return;
    }
    this.setData({ show: false, appliedMin: range.min, appliedMax: range.max });
    this.init(true);
  },
});
