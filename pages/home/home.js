import { config } from '../../config/index';
import { fetchHome } from '../../services/home/home';
import { fetchGoodsList } from '../../services/good/fetchGoods';

Page({
  data: {
    imgSrcs: [],
    activityImg: '',
    tabList: [],
    activeTabKey: null,
    goodsList: [],
    goodsListLoadStatus: 0,
    pageLoading: false,
    current: 1,
    autoplay: true,
    duration: '500',
    interval: 5000,
    navigation: { type: 'dots' },
    swiperImageProps: { mode: 'scaleToFill' },
  },

  goodListPagination: {
    index: 0,
    num: 20,
  },

  onShow() {
    this.getTabBar().init();
    if (this.homeInitialized) {
      this.loadHomePage({ silent: true });
    }
  },

  onLoad() {
    this.init();
  },

  onReachBottom() {
    if (!this.data.pageLoading && this.data.goodsListLoadStatus === 0) {
      this.loadGoodsList();
    }
  },

  onPullDownRefresh() {
    this.init();
  },

  init() {
    this.loadHomePage();
  },

  loadHomePage({ silent = false } = {}) {
    const requestId = (this.homeRequestId || 0) + 1;
    this.homeRequestId = requestId;
    if (!silent) {
      this.goodsRequestId = (this.goodsRequestId || 0) + 1;
      this.setData({
        pageLoading: true,
      });
    }
    return fetchHome().then(({ swiper, tabList, activityImg, defaultTabKey }) => {
      if (requestId !== this.homeRequestId) return;
      this.homeConfigFailed = false;
      this.homeInitialized = true;
      const tabs = tabList || [];
      const resolvedActivity = !config.useMock && typeof activityImg === 'string' ? activityImg : '';
      const snapshot = JSON.stringify({ swiper, tabList: tabs, activityImg: resolvedActivity, defaultTabKey: defaultTabKey ?? null });
      if (silent && snapshot === this.homeSnapshot) return;
      this.homeSnapshot = snapshot;
      const previousKey = this.data.activeTabKey;
      const activeTab = tabs.find((tab) => tab.key === previousKey)
        || (!config.useMock && defaultTabKey != null && tabs.find((tab) => tab.key === defaultTabKey))
        || (!config.useMock && tabs.find((tab) => tab.text === '夏日防晒'))
        || tabs[0];
      const nextKey = activeTab?.key ?? null;
      this.setData({
        tabList: tabs,
        activeTabKey: nextKey,
        imgSrcs: swiper,
        activityImg: resolvedActivity,
        pageLoading: false,
      });
      if (!silent || previousKey !== nextKey || !this.data.goodsList.length) {
        return this.loadGoodsList(true);
      }
    }).catch((error) => {
      if (requestId !== this.homeRequestId || silent) return;
      this.homeConfigFailed = true;
      this.setData({ pageLoading: false, goodsListLoadStatus: 3 });
      wx.showToast({ title: error.message || '首页加载失败', icon: 'none' });
    }).finally(() => {
      if (requestId === this.homeRequestId && !silent) wx.stopPullDownRefresh();
    });
  },

  tabChangeHandle(e) {
    const { value } = e.detail;
    if (value === this.data.activeTabKey) return;
    this.setData({ activeTabKey: value });
    this.loadGoodsList(true);
  },

  onReTry() {
    if (this.homeConfigFailed) return this.loadHomePage();
    return this.loadGoodsList();
  },

  async loadGoodsList(fresh = false) {
    const requestId = (this.goodsRequestId || 0) + 1;
    this.goodsRequestId = requestId;
    if (fresh) {
      this.goodListPagination.index = 0;
      this.setData({ goodsList: [] });
      wx.pageScrollTo({
        scrollTop: 0,
      });
    }

    this.setData({ goodsListLoadStatus: 1 });

    const pageSize = this.goodListPagination.num;
    const pageIndex = this.goodListPagination.index + 1;
    const tabIndex = this.data.tabList.findIndex((tab) => tab.key === this.data.activeTabKey);
    const tab = this.data.tabList[tabIndex];
    const filter = tab && !tab.allProducts ? {
      key: tab.key,
      includeUnassigned: tab.includeUnassigned ?? (tab.text === '夏日防晒'),
    } : undefined;

    try {
      const nextList = config.useMock
        ? await fetchGoodsList((Math.max(0, tabIndex) + pageIndex - 1) * pageSize, pageSize)
        : await fetchGoodsList(pageIndex, pageSize, filter);
      if (this.goodsRequestId !== requestId) return;
      this.setData({
        goodsList: fresh ? nextList : this.data.goodsList.concat(nextList),
        goodsListLoadStatus: !config.useMock && nextList.length < pageSize ? 2 : 0,
      });

      this.goodListPagination.index = pageIndex;
      this.goodListPagination.num = pageSize;
    } catch (err) {
      if (this.goodsRequestId !== requestId) return;
      this.setData({ goodsListLoadStatus: 3 });
    }
  },

  goodListClickHandle(e) {
    const { index } = e.detail;
    const { spuId } = this.data.goodsList[index];
    wx.navigateTo({
      url: `/pages/goods/details/index?spuId=${spuId}`,
    });
  },

  goodListAddCartHandle(event) {
    const item = this.data.goodsList[event.detail.index];
    if (item) wx.navigateTo({ url: `/pages/goods/details/index?spuId=${encodeURIComponent(item.spuId)}&addCart=1` });
  },

  navToSearchPage() {
    wx.navigateTo({ url: '/pages/goods/search/index' });
  },

  navToActivityDetail({ detail }) {
    const { index: promotionID = 0 } = detail || {};
    wx.navigateTo({
      url: `/pages/promotion/promotion-detail/index?promotion_id=${promotionID}`,
    });
  },

  navToAllGoodsSpecial() {
    wx.navigateTo({
      url: '/pages/promotion/promotion-detail/index?promotion_id=0',
    });
  },

  onShareAppMessage() {
    const firstImg = Array.isArray(this.data.imgSrcs) ? this.data.imgSrcs[0] : '';
    const imageUrl = typeof firstImg === 'string' ? firstImg : (firstImg?.img || firstImg?.url || '');
    return {
      title: '德米优供 · 日用百货批发直供',
      path: '/pages/home/home',
      ...(imageUrl ? { imageUrl } : {}),
    };
  },

  onShareTimeline() {
    const firstImg = Array.isArray(this.data.imgSrcs) ? this.data.imgSrcs[0] : '';
    const imageUrl = typeof firstImg === 'string' ? firstImg : (firstImg?.img || firstImg?.url || '');
    return {
      title: '德米优供 · 日用百货批发直供',
      ...(imageUrl ? { imageUrl } : {}),
    };
  },
});
