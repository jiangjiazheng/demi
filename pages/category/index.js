import { getCategoryList } from '../../services/good/fetchCategoryList';
Page({
  data: {
    list: [],
    loading: true,
    loadFailed: false,
  },
  async init() {
    this.setData({ loading: true, loadFailed: false });
    try {
      const result = await getCategoryList();
      this.setData({
        list: result,
      });
    } catch (error) {
      this.setData({ loadFailed: true });
      wx.showToast({ title: error.message || '分类加载失败', icon: 'none' });
    } finally {
      this.setData({ loading: false });
    }
  },

  onShow() {
    this.getTabBar()?.init();
  },
  onChange({ detail: { item } }) {
    const categoryId = item.categoryId ?? item.groupId ?? item.id;
    if (!item.unclassified && categoryId == null) return;
    const query = item.unclassified ? '?unclassified=1' : `?categoryId=${encodeURIComponent(categoryId)}`;
    wx.navigateTo({
      url: '/pages/goods/list/index' + query,
    });
  },
  onLoad() {
    this.init();
  },

  onShareAppMessage() {
    return {
      title: '德米优供 · 全品类批发选品',
      path: '/pages/category/index',
      imageUrl: 'https://demi-photo.tos-cn-guangzhou.volces.com/goods/ui/share-cover-5x4.jpg',
    };
  },

  onShareTimeline() {
    return {
      title: '德米优供 · 全品类批发选品',
      imageUrl: 'https://demi-photo.tos-cn-guangzhou.volces.com/goods/ui/share-cover-5x4.jpg',
    };
  },
});
