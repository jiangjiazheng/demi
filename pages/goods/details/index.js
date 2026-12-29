import { skuTierPrice } from '../../../services/good/sku-pricing';
import { cartCount, fetchCartGroupData, getSkuCartItem, updateCart } from '../../../services/cart/cart';
import Toast from 'tdesign-miniprogram/toast/index';
import { fetchGood } from '../../../services/good/fetchGood';
import { fetchActivityList } from '../../../services/activity/fetchActivityList';
import {
  getGoodsDetailsCommentList,
  getGoodsDetailsCommentsCount,
} from '../../../services/good/fetchGoodsDetailsComments';

import { cdnBase } from '../../../config/index';

const imgPrefix = `${cdnBase}/`;

const recLeftImg = `${imgPrefix}common/rec-left.png`;
const recRightImg = `${imgPrefix}common/rec-right.png`;
const obj2Params = (obj = {}, encode = false) => {
  const result = [];
  Object.keys(obj).forEach((key) => result.push(`${key}=${encode ? encodeURIComponent(obj[key]) : obj[key]}`));

  return result.join('&');
};

function formatYuanText(cents) {
  const value = Number(cents);
  if (!Number.isSafeInteger(value)) return '0';
  const yuan = value / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

function inferUnitLabel(specText) {
  const text = String(specText || '');
  if (text.includes('箱') || text.includes('整件')) return '箱';
  if (text.includes('桶')) return '桶';
  if (text.includes('瓶')) return '瓶';
  if (text.includes('包')) return '包';
  if (text.includes('卷')) return '卷';
  return '件';
}

function getSkuSpecLabel(sku, specList) {
  if (!sku || !Array.isArray(sku.specInfo) || !sku.specInfo.length) return '';
  return sku.specInfo
    .map((spec) => {
      const group = (specList || []).find((entry) => String(entry.specId) === String(spec.specId));
      const val = group?.specValueList?.find((entry) => String(entry.specValueId) === String(spec.specValueId));
      return spec.specValue || val?.specValue || '';
    })
    .filter(Boolean)
    .join(' ');
}

function buildDisplayTiers(pricingTiers, skuId, buyNum, unit = '件') {
  if (!Array.isArray(pricingTiers) || pricingTiers.length < 2 || skuId == null) return [];
  const count = Math.max(1, Number(buyNum) || 1);
  const rawAscending = [...pricingTiers]
    .sort((a, b) => a.minimum - b.minimum)
    .map((tier) => ({
      minimum: Number(tier.minimum),
      price: tier.prices?.find((p) => String(p.id) === String(skuId))?.price,
    }))
    .filter((tier) => Number.isSafeInteger(tier.minimum) && tier.minimum >= 1 && Number.isSafeInteger(tier.price));
  // 折叠相邻同价档位，避免出现 "1-4件 ¥10 | 5件起批 ¥10/件"
  const ascending = [];
  rawAscending.forEach((tier) => {
    const prev = ascending[ascending.length - 1];
    if (!prev || prev.price !== tier.price) ascending.push(tier);
  });
  if (ascending.length < 2) return [];
  let activeIndex = 0;
  ascending.forEach((tier, index) => {
    if (tier.minimum <= count) activeIndex = index;
  });
  return ascending.map((tier, index) => {
    const next = ascending[index + 1];
    const rangeText = next
      ? (next.minimum - 1 > tier.minimum ? `${tier.minimum}-${next.minimum - 1}${unit}` : `${tier.minimum}${unit}`)
      : `${tier.minimum}${unit}起批`;
    return {
      minimum: tier.minimum,
      rangeText,
      price: tier.price,
      priceText: formatYuanText(tier.price),
      active: index === activeIndex,
    };
  });
}

function buildSkuTierRows(pricingTiers, skuArray, specList, selectedSkuId, buyNum, tierPricingMode) {
  if (!Array.isArray(skuArray) || skuArray.length < 2 || skuArray.length > 3) return [];
  if (!Array.isArray(pricingTiers) || !pricingTiers.length) return [];
  const rows = skuArray.map((sku) => {
    const specLabel = getSkuSpecLabel(sku, specList) || '默认规格';
    const unit = inferUnitLabel(specLabel);
    const tiers = buildDisplayTiers(pricingTiers, sku.skuId, buyNum, unit);
    const basePrice = skuTierPrice(pricingTiers, sku.skuId, 1) ?? sku.price;
    return {
      skuId: sku.skuId,
      specLabel,
      unit,
      active: selectedSkuId != null && String(selectedSkuId) === String(sku.skuId),
      basePriceText: formatYuanText(basePrice),
      tiers,
    };
  });
  const isPerSku = tierPricingMode === 'per_sku';
  const hasAnyTier = rows.some((row) => row.tiers.length > 1);
  const hasDistinctBase = new Set(rows.map((row) => row.basePriceText)).size > 1;
  if (!isPerSku && !(hasAnyTier && hasDistinctBase)) return [];
  return rows;
}

function formatPointsHint(skuArray, selectedSkuId) {
  if (selectedSkuId != null) {
    const matched = skuArray.find((sku) => String(sku.skuId) === String(selectedSkuId));
    const pts = matched ? Math.max(0, Math.floor(Number(matched.pointsPerUnit) || 0)) : 0;
    return pts > 0 ? `买 1 件赠 ${pts} 积分（完成后发放）` : '';
  }
  const skuPts = skuArray.map((sku) => sku.pointsPerUnit).filter((v) => v > 0);
  const minPts = skuPts.length ? Math.min(...skuPts) : 0;
  const maxPts = skuPts.length ? Math.max(...skuPts) : 0;
  if (maxPts <= 0) return '';
  return minPts === maxPts
    ? `买 1 件赠 ${maxPts} 积分（完成后发放）`
    : `买 1 件赠 ${minPts}~${maxPts} 积分（按规格，完成后发放）`;
}

Page({
  data: {
    commentsList: [],
    commentsStatistics: {
      badCount: 0,
      commentCount: 0,
      goodCount: 0,
      goodRate: 0,
      hasImageCount: 0,
      middleCount: 0,
    },
    isShowPromotionPop: false,
    activityList: [],
    recLeftImg,
    recRightImg,
    details: {},
    goodsTabArray: [
      {
        name: '商品',
        value: '', // 空字符串代表置顶
      },
      {
        name: '详情',
        value: 'goods-page',
      },
    ],
    storeLogo: `${imgPrefix}common/store-logo.png`,
    storeName: '德米优供',
    jumpArray: [
      {
        title: '首页',
        url: '/pages/home/home',
        iconName: 'home',
      },
      {
        title: '购物车',
        url: '/pages/cart/index',
        iconName: 'cart',
        showCartNum: true,
      },
    ],
    isStock: true,
    cartNum: 0,
    soldout: false,
    buttonType: 1,
    buyNum: 1,
    selectedAttrStr: '',
    skuArray: [],
    primaryImage: '',
    specImg: '',
    isSpuSelectPopupShow: false,
    isAllSelectedSku: false,
    buyType: 0,
    outOperateStatus: false, // 是否外层加入购物车
    operateType: 0,
    selectSkuSellsPrice: 0,
    maxLinePrice: 0,
    minSalePrice: 0,
    maxSalePrice: 0,
    list: [],
    spuId: '',
    navigation: { type: 'fraction' },
    current: 0,
    autoplay: true,
    duration: 500,
    interval: 5000,
    soldNum: 0, // 已售数量
    pointsHintText: '',
    displayTiers: [],
    loadErrorMessage: '',
  },

  handlePopupHide() {
    this.setData({
      isSpuSelectPopupShow: false,
    });
  },

  showSkuSelectPopup(type) {
    this.setData({
      buyType: type || 0,
      outOperateStatus: type >= 1,
      isSpuSelectPopupShow: true,
    });
  },

  buyItNow() {
    this.showSkuSelectPopup(1);
  },

  toAddCart() {
    this.showSkuSelectPopup(2);
  },

  toNav(e) {
    const { url } = e.detail;
    wx.switchTab({
      url: url,
    });
  },

  showCurImg(e) {
    const { index } = e.detail;
    const { images } = this.data.details;
    wx.previewImage({
      current: images[index],
      urls: images, // 需要预览的图片http链接列表
    });
  },

  onPageScroll({ scrollTop }) {
    const goodsTab = this.selectComponent('#goodsTab');
    goodsTab && goodsTab.onScroll(scrollTop);
  },

  chooseSpecItem(e) {
    const { specList } = this.data.details;
    const { selectedSku, isAllSelectedSku } = e.detail;
    if (!isAllSelectedSku) {
      this.setData({
        selectSkuSellsPrice: 0,
      });
    }
    this.setData({
      isAllSelectedSku,
    });
    this.getSkuItem(specList, selectedSku);
  },

  getSkuItem(specList, selectedSku) {
    const { skuArray, primaryImage } = this.data;
    const selectedSkuValues = this.getSelectedSkuValues(specList, selectedSku);
    let selectedAttrStr = ` 件  `;
    selectedSkuValues.forEach((item) => {
      selectedAttrStr += `，${item.specValue}  `;
    });
    const skuItem = skuArray.find((item) =>
      (item.specInfo || []).every((spec) => selectedSku[spec.specId] != null
        && String(selectedSku[spec.specId]) === String(spec.specValueId)),
    );
    this.selectSpecsName(selectedSkuValues.length ? selectedAttrStr : '');
    const activeSkuId = skuItem?.skuId ?? this.data.skuArray[0]?.skuId;
    const activeSku = skuItem || this.data.skuArray[0];
    const activeUnit = inferUnitLabel(getSkuSpecLabel(activeSku, this.data.details.specList));
    const activePrice = skuTierPrice(this.pricingTiers, activeSkuId, this.data.buyNum) ?? activeSku?.price ?? 0;
    this.setData({
      selectItem: skuItem || null,
      selectSkuSellsPrice: skuTierPrice(this.pricingTiers, skuItem?.skuId, this.data.buyNum) ?? skuItem?.price ?? 0,
      activePriceText: formatYuanText(activePrice),
      activeUnit,
      specImg: skuItem?.skuImage || primaryImage,
      displayTiers: buildDisplayTiers(this.pricingTiers, activeSkuId, this.data.buyNum, activeUnit),
      skuTierRows: buildSkuTierRows(
        this.pricingTiers,
        this.data.skuArray,
        this.data.details.specList,
        skuItem?.skuId,
        this.data.buyNum,
        this.data.details.tierPricingMode,
      ),
      pointsHintText: formatPointsHint(this.data.skuArray, skuItem?.skuId),
    });
  },

  // 获取已选择的sku名称
  getSelectedSkuValues(skuTree, selectedSku) {
    const normalizedTree = this.normalizeSkuTree(skuTree);
    return Object.keys(selectedSku).reduce((selectedValues, skuKeyStr) => {
      const skuValues = normalizedTree[skuKeyStr];
      const skuValueId = selectedSku[skuKeyStr];
      if (skuValueId !== '' && skuValues) {
        const skuValue = skuValues.filter((value) => {
          return String(value.specValueId) === String(skuValueId);
        })[0];
        skuValue && selectedValues.push(skuValue);
      }
      return selectedValues;
    }, []);
  },

  normalizeSkuTree(skuTree) {
    const normalizedTree = {};
    skuTree.forEach((treeItem) => {
      normalizedTree[treeItem.specId] = treeItem.specValueList;
    });
    return normalizedTree;
  },

  selectSpecsName(selectSpecsName) {
    if (selectSpecsName) {
      this.setData({
        selectedAttrStr: selectSpecsName,
      });
    } else {
      this.setData({
        selectedAttrStr: '',
      });
    }
  },

  getSelectedCartItem() {
    if (this.data.pricingPending || this.data.pricingUnavailable) throw new Error('商品报价不可用，请重试');
    const { details, selectItem, isAllSelectedSku, buyNum } = this.data;
    const specs = details.specList || [];
    const sku = specs.length
      ? isAllSelectedSku && details.skuList.find((row) => String(row.skuId) === String(selectItem?.skuId))
      : details.skuList?.find((row) => Number(row.stockInfo?.stockQuantity ?? row.stockQuantity) > 0);
    if (!sku) throw new Error(specs.length ? '请选择有效规格' : '当前商品无库存');
    if (this.data.soldout) throw new Error('商品已下架');
    const item = getSkuCartItem(details, sku);
    const quantity = Number(buyNum);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > item.stockQuantity) {
      throw new Error('当前商品库存不足或数量无效');
    }
    return { ...item, price: skuTierPrice(this.pricingTiers, sku.skuId, quantity) ?? item.price, quantity };
  },

  async addCart() {
    if (this.addingToCart) return;
    this.addingToCart = true;
    try {
      const { count } = await updateCart('addCartItem', this.getSelectedCartItem()) || {};
      if (Number.isFinite(count)) this.setData({ cartNum: count });
      this.handlePopupHide();
      wx.showToast({ title: '已加入购物车', icon: 'success' });
    } catch (error) {
      wx.showToast({ title: error.message || '加入购物车失败', icon: 'none' });
    } finally {
      this.addingToCart = false;
    }
  },

  gotoBuy() {
    try {
      const goods = this.getSelectedCartItem();
      wx.navigateTo({
        url: '/pages/order/order-confirm/index?' + obj2Params({ goodsRequestList: JSON.stringify([goods]) }, true),
      });
      this.handlePopupHide();
    } catch (error) {
      wx.showToast({ title: error.message, icon: 'none' });
    }
  },

  specsConfirm() {
    const { buyType } = this.data;
    if (buyType === 1) {
      this.gotoBuy();
    } else {
      this.addCart();
    }
    // this.handlePopupHide();
  },

  changeNum(e) {
    const { buyNum } = e.detail;
    this.setData({ buyNum });
    if (this.pricingTiers) {
      const { details, isAllSelectedSku, selectItem, skuArray } = this.data;
      const sku = details.specList?.length ? isAllSelectedSku && selectItem : skuArray.find((row) => row.quantity > 0);
      if (sku) {
        const unit = inferUnitLabel(getSkuSpecLabel(sku, details.specList));
        const activePrice = skuTierPrice(this.pricingTiers, sku.skuId, buyNum) ?? sku.price;
        this.setData({
          selectSkuSellsPrice: activePrice,
          activePriceText: formatYuanText(activePrice),
          activeUnit: unit,
          displayTiers: buildDisplayTiers(this.pricingTiers, sku.skuId, buyNum, unit),
          skuTierRows: buildSkuTierRows(
            this.pricingTiers,
            skuArray,
            details.specList,
            selectItem?.skuId,
            buyNum,
            details.tierPricingMode,
          ),
        });
      }
    }
  },

  closePromotionPopup() {
    this.setData({
      isShowPromotionPop: false,
    });
  },

  promotionChange(e) {
    const { index } = e.detail;
    wx.navigateTo({
      url: `/pages/promotion/promotion-detail/index?promotion_id=${index}`,
    });
  },

  showPromotionPopup() {
    this.setData({
      isShowPromotionPop: true,
    });
  },

  retryPrice() {
    if (!this.data.pricingPending) this.getDetail(this.data.spuId);
  },

  goHome() {
    wx.switchTab({ url: '/pages/home/home' });
  },

  getDetail(spuId) {
    this.setData({ pricingPending: true, loadErrorMessage: '' });
    return Promise.all([fetchGood(spuId), fetchActivityList().catch(() => [])]).then((res) => {
      const [{ pricingTiers, ...details }, activityList] = res;
      this.pricingTiers = pricingTiers;
      const skuArray = [];
      const { skuList, primaryImage, isPutOnSale, minSalePrice, maxSalePrice, maxLinePrice, soldNum } = details;
      skuList.forEach((item) => {
        skuArray.push({
          skuId: item.skuId,
          quantity: Number(item.stockInfo?.stockQuantity ?? item.stockQuantity) || 0,
          price: skuTierPrice(pricingTiers, item.skuId, 1) ?? Number(item.priceInfo?.find((price) => Number(price.priceType) === 1)?.price ?? item.price ?? minSalePrice),
          pointsPerUnit: Math.max(0, Math.floor(Number(item.pointsPerUnit) || 0)),
          skuImage: item.skuImage || item.image || primaryImage,
          specInfo: item.specInfo,
        });
      });
      const promotionArray = [];
      activityList.forEach((item) => {
        promotionArray.push({
          tag: item.promotionSubCode === 'MYJ' ? '满减' : '满折',
          label: item.activityLadder?.[0]?.label || item.title || '',
        });
      });
      const selected = details.specList?.length
        ? skuArray.find((row) => String(row.skuId) === String(this.data.selectItem?.skuId))
        : skuArray.find((row) => row.quantity > 0);
      const previewSkuId = selected?.skuId ?? skuArray[0]?.skuId;
      const previewSku = selected || skuArray[0];
      const activeUnit = inferUnitLabel(getSkuSpecLabel(previewSku, details.specList));
      const activePrice = skuTierPrice(pricingTiers, previewSkuId, this.data.buyNum) ?? previewSku?.price ?? minSalePrice;
      const pointsHintText = formatPointsHint(skuArray, selected?.skuId);
      const displayTiers = buildDisplayTiers(pricingTiers, previewSkuId, this.data.buyNum, activeUnit);
      const skuTierRows = buildSkuTierRows(
        pricingTiers,
        skuArray,
        details.specList,
        selected?.skuId,
        this.data.buyNum,
        details.tierPricingMode,
      );
      this.setData({
        details,
        hasPricingTiers: Boolean(pricingTiers),
        pricingPending: false,
        pricingUnavailable: false,
        ...(selected ? {
          selectItem: selected,
          selectSkuSellsPrice: skuTierPrice(pricingTiers, selected.skuId, this.data.buyNum) ?? selected.price,
        } : {}),
        activePriceText: formatYuanText(activePrice),
        activeUnit,
        activityList,
        isStock: skuArray.some((sku) => sku.quantity > 0),
        maxSalePrice: maxSalePrice ? parseInt(maxSalePrice) : 0,
        maxLinePrice: maxLinePrice ? parseInt(maxLinePrice) : 0,
        minSalePrice: minSalePrice ? parseInt(minSalePrice) : 0,
        list: promotionArray,
        skuArray: skuArray,
        primaryImage,
        soldout: isPutOnSale === 0,
        pointsHintText,
        displayTiers,
        skuTierRows,
        soldNum: Number(soldNum) || 0,
      });
    }).catch((error) => {
      this.pricingTiers = undefined;
      this.setData({
        pricingPending: false,
        pricingUnavailable: true,
        loadErrorMessage: error?.message || '商品加载失败，请稍后重试',
      });
      wx.showToast({ title: error?.message || '商品加载失败', icon: 'none' });
    });
  },

  async getCommentsList(spuId) {
    try {
      const code = 'Success';
      const data = await getGoodsDetailsCommentList(spuId);
      const { homePageComments } = data;
      if (code.toUpperCase() === 'SUCCESS') {
        const nextState = {
          commentsList: homePageComments.map((item) => {
            return {
              goodsSpu: item.spuId,
              userName: item.userName || '',
              commentScore: item.commentScore,
              commentContent: item.commentContent || '用户未填写评价',
              userHeadUrl: item.isAnonymity ? this.anonymityAvatar : item.userHeadUrl || this.anonymityAvatar,
            };
          }),
        };
        this.setData(nextState);
      }
    } catch (error) {
      console.error('comments error:', error);
    }
  },

  onShareAppMessage() {
    // 自定义的返回信息
    const { selectedAttrStr } = this.data;
    let shareSubTitle = '';
    if (selectedAttrStr.indexOf('件') > -1) {
      const count = selectedAttrStr.indexOf('件');
      shareSubTitle = selectedAttrStr.slice(count + 1, selectedAttrStr.length);
    }
    const customInfo = {
      imageUrl: this.data.details.primaryImage,
      title: this.data.details.title + shareSubTitle,
      path: `/pages/goods/details/index?spuId=${this.data.spuId}`,
    };
    return customInfo;
  },

  onShareTimeline() {
    const title = this.data.details?.title || '德米优供';
    const imageUrl = this.data.details?.primaryImage || '';
    return {
      title,
      query: `spuId=${this.data.spuId || ''}`,
      ...(imageUrl ? { imageUrl } : {}),
    };
  },

  /** 获取评价统计 */
  async getCommentsStatistics(spuId) {
    try {
      const code = 'Success';
      const data = await getGoodsDetailsCommentsCount(spuId);
      if (code.toUpperCase() === 'SUCCESS') {
        const { badCount, commentCount, goodCount, goodRate, hasImageCount, middleCount } = data;
        const nextState = {
          commentsStatistics: {
            badCount: parseInt(`${badCount}`),
            commentCount: parseInt(`${commentCount}`),
            goodCount: parseInt(`${goodCount}`),
            /** 后端返回百分比后数据但没有限制位数 */
            goodRate: Math.floor(goodRate * 10) / 10,
            hasImageCount: parseInt(`${hasImageCount}`),
            middleCount: parseInt(`${middleCount}`),
          },
        };
        this.setData(nextState);
      }
    } catch (error) {
      console.error('comments statiistics error:', error);
    }
  },

  /** 跳转到评价列表 */
  navToCommentsListPage() {
    wx.navigateTo({
      url: `/pages/goods/comments/index?spuId=${this.data.spuId}`,
    });
  },

  onShow() {
    if (this.detailShown && !this.data.pricingPending && (this.data.hasPricingTiers || this.data.pricingUnavailable)) {
      this.getDetail(this.data.spuId);
    }
    this.detailShown = true;
    fetchCartGroupData({ previewPrices: false }, { silent: true }).then(({ data }) => {
      this.setData({ cartNum: cartCount(data) });
    }).catch(() => {});
  },

  onLoad(query) {
    const { spuId } = query;
    this.setData({
      spuId: spuId,
    });
    this.getDetail(spuId).then(() => {
      if (query.addCart === '1' && this.data.details.spuId) this.toAddCart();
    });
    this.getCommentsList(spuId);
    this.getCommentsStatistics(spuId);
  },
});
