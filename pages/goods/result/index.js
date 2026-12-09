/* eslint-disable no-param-reassign */
import { getSearchResult } from '../../../services/good/fetchSearchResult';
import { recordSearchHistory } from '../../../services/good/fetchSearchHistory';
import Toast from 'tdesign-miniprogram/toast/index';

const initFilters = {
  overall: 1,
  sorts: '',
};

Page({
  data: {
    goodsList: [],
    sorts: '',
    overall: 1,
    show: false,
    minVal: '',
    maxVal: '',
    minSalePriceFocus: false,
    maxSalePriceFocus: false,
    filter: initFilters,
    hasLoaded: false,
    keywords: '',
    searchValue: '',
    loadMoreStatus: 0,
    loading: true,
  },

  pageNum: 1,
  pageSize: 30,

  onLoad(options) {
    let keyword = options?.searchValue || '';
    try {
      keyword = decodeURIComponent(keyword);
    } catch {
      // Preserve a literal percent sign in the search term.
    }
    this.setData({ keywords: keyword, searchValue: keyword });
    this.init(true);
  },

  generalQueryData(reset = false) {
    const { filter, keywords, minVal, maxVal } = this.data;
    const { pageNum, pageSize } = this;
    const { sorts, overall } = filter;
    const params = {
      sort: 0, // 0 综合，1 价格
      pageNum: 1,
      pageSize: 30,
      keyword: keywords,
    };

    if (sorts) {
      params.sort = 1;
      params.sortType = sorts === 'desc' ? 1 : 0;
    }
    if (overall) {
      params.sort = 0;
    } else {
      params.sort = 1;
    }
    params.minPrice = minVal ? Math.round(minVal * 100) : undefined;
    params.maxPrice = maxVal ? Math.round(maxVal * 100) : undefined;
    if (reset) return params;
    return {
      ...params,
      pageNum: pageNum + 1,
      pageSize,
    };
  },

  async init(reset = true) {
    const { loadMoreStatus, goodsList } = this.data;
    if (!reset && loadMoreStatus !== 0) return;
    const requestId = (this.searchRequestId || 0) + 1;
    this.searchRequestId = requestId;
    const params = this.generalQueryData(reset);
    this.retryReset = reset;
    this.setData({
      loadMoreStatus: 1,
      loading: true,
      ...(reset ? { goodsList: [], hasLoaded: false } : {}),
    });
    try {
      const { spuList, totalCount = 0 } = await getSearchResult(params);
      if (requestId !== this.searchRequestId) return;
      const items = spuList.map((item) => ({
        ...item,
        tags: (item.spuTagList || []).map((tag) => tag.title),
        hideKey: { desc: true },
      }));
      const next = reset ? items : goodsList.concat(items);
      this.pageNum = params.pageNum;
      this.setData({
        goodsList: next,
        loadMoreStatus: next.length >= totalCount || !items.length ? 2 : 0,
        hasLoaded: true,
        loading: false,
      });
      if (reset) {
        recordSearchHistory(params.keyword).catch(() => {
          console.warn('本地搜索历史保存失败');
        });
      }
    } catch (error) {
      if (requestId !== this.searchRequestId) return;
      this.setData({ loading: false, loadMoreStatus: 3 });
      wx.showToast({ title: error.message || '查询失败，请稍候重试', icon: 'none' });
    }
  },

  handleCartTap() {
    wx.switchTab({
      url: '/pages/cart/index',
    });
  },

  handleInput({ detail: { value } }) {
    this.setData({ searchValue: value });
  },

  handleSubmit(e) {
    const keyword = String(e.detail?.value ?? this.data.searchValue).trim();
    if (!keyword) return;
    this.setData({ keywords: keyword, searchValue: keyword });
    this.init(true);
  },

  onRetry() {
    this.setData({ loadMoreStatus: 0 });
    this.init(this.retryReset);
  },

  onReachBottom() {
    this.init(false);
  },

  handleAddCart(event) {
    const item = this.data.goodsList[event.detail.index];
    if (item) wx.navigateTo({ url: `/pages/goods/details/index?spuId=${encodeURIComponent(item.spuId)}&addCart=1` });
  },

  gotoGoodsDetail(e) {
    const { index } = e.detail;
    const { spuId } = this.data.goodsList[index];
    wx.navigateTo({
      url: `/pages/goods/details/index?spuId=${spuId}`,
    });
  },

  handleFilterChange(e) {
    const { overall, sorts } = e.detail;
    this.setData({ filter: { overall, sorts }, overall, sorts });
    this.init(true);
  },

  showFilterPopup() {
    this.setData({
      show: true,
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
    if ((minVal && !Number.isFinite(Number(minVal))) || (maxVal && !Number.isFinite(Number(maxVal))) ||
        Number(minVal) < 0 || Number(maxVal) < 0 || (minVal && maxVal && Number(minVal) > Number(maxVal))) {
      Toast({ context: this, selector: '#t-toast', message: '请输入正确的价格范围' });
      return;
    }
    this.setData({ show: false });
    this.init(true);
  },
});
