import Toast from 'tdesign-miniprogram/toast/index';
import { fetchPromotion } from '../../../services/promotion/detail';

Page({
  data: {
    list: [],
    banner: '',
    time: 0,
    showBannerDesc: false,
    statusTag: '',
  },

  onLoad(query) {
    const promotionID = parseInt(query.promotion_id);
    this.promotionId = Number.isFinite(promotionID) ? promotionID : 0;
    this.getGoodsList(promotionID);
  },

  onShareAppMessage() {
    const id = this.promotionId ?? 0;
    return {
      title: id === 0 ? '德米优供 · 全部商品' : '德米优供 · 精选专场',
      path: `/pages/promotion/promotion-detail/index?promotion_id=${id}`,
      ...(this.data.banner ? { imageUrl: this.data.banner } : {}),
    };
  },

  onShareTimeline() {
    const id = this.promotionId ?? 0;
    return {
      title: id === 0 ? '德米优供 · 全部商品' : '德米优供 · 精选专场',
      query: `promotion_id=${id}`,
      ...(this.data.banner ? { imageUrl: this.data.banner } : {}),
    };
  },

  getGoodsList(promotionID) {
    fetchPromotion(promotionID).then(({ list, banner, time, showBannerDesc, statusTag }) => {
      const goods = list.map((item) => ({
        ...item,
        tags: item.tags.map((v) => v.title),
      }));
      this.setData({
        list: goods,
        banner,
        time,
        showBannerDesc,
        statusTag,
      });
    });
  },

  goodClickHandle(e) {
    const { index } = e.detail;
    const { spuId } = this.data.list[index];
    wx.navigateTo({ url: `/pages/goods/details/index?spuId=${spuId}` });
  },

  cardClickHandle(event) {
    const item = this.data.list[event.detail.index];
    if (item) wx.navigateTo({ url: `/pages/goods/details/index?spuId=${encodeURIComponent(item.spuId)}&addCart=1` });
  },

  bannerClickHandle() {
    Toast({
      context: this,
      selector: '#t-toast',
      message: '点击规则详情',
    });
  },
});
