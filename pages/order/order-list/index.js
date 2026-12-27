import { OrderStatus } from '../config';
import { fetchOrders, fetchOrdersCount } from '../../../services/order/orderList';
import { cosThumb } from '../../../utils/util';
import { groupOrderGoodsByStore } from '../store-groups';

Page({
  page: {
    size: 5,
    num: 1,
  },

  data: {
    tabs: [
      { key: -1, text: '全部' },
      { key: OrderStatus.PENDING_PAYMENT, text: '待付款', info: '' },
      { key: OrderStatus.PENDING_DELIVERY, text: '待发货', info: '' },
      { key: OrderStatus.PENDING_RECEIPT, text: '待收货', info: '' },
      { key: OrderStatus.COMPLETE, text: '已完成', info: '' },
    ],
    curTab: -1,
    orderList: [],
    listLoading: 0,
    pullDownRefreshing: false,
    emptyImg: 'https://tdesign.gtimg.com/miniprogram/template/retail/order/empty-order-list.png',
    backRefresh: false,
    status: -1,
  },

  onLoad(query) {
    let status = parseInt(query.status);
    status = this.data.tabs.map((t) => t.key).includes(status) ? status : -1;
    this.init(status);
    this.pullDownRefresh = this.selectComponent('#wr-pull-down-refresh');
  },

  onShow() {
    if (!this.data.backRefresh) return;
    this.onRefresh();
    this.setData({ backRefresh: false });
  },

  onReachBottom() {
    if (this.data.listLoading === 0) {
      this.getOrderList(this.data.curTab);
    }
  },

  onPageScroll(e) {
    this.pullDownRefresh && this.pullDownRefresh.onPageScroll(e);
  },

  onPullDownRefresh_() {
    this.setData({ pullDownRefreshing: true });
    return this.refreshList(this.data.curTab).finally(() => {
      this.setData({ pullDownRefreshing: false });
    });
  },

  init(status) {
    status = status !== undefined ? status : this.data.curTab;
    this.setData({
      status,
    });
    this.refreshList(status);
  },

  async getOrderList(statusCode = -1) {
    const requestId = (this.orderListRequestId || 0) + 1;
    this.orderListRequestId = requestId;
    const pageNum = this.page.num;
    const parameter = { pageSize: this.page.size, pageNum };
    if (statusCode !== -1) parameter.orderStatus = statusCode;
    this.setData({ listLoading: 1 });
    try {
      const { data } = await fetchOrders({ parameter });
      if (requestId !== this.orderListRequestId) return;
      const orderList = data.orders.map((order) => {
        const goodsList = (order.orderItemVOs || []).map((goods, index) => ({
          id: goods.id ?? goods.skuId,
          originalIndex: index,
          thumb: goods.goodsPictureUrl ? cosThumb(goods.goodsPictureUrl, 70) : '',
          title: goods.goodsName,
          skuId: goods.skuId,
          spuId: goods.spuId,
          storeId: goods.storeId,
          storeName: goods.storeName,
          specs: (goods.specifications || []).map((spec) => spec.specValue),
          price: goods.tagPrice || goods.actualPrice,
          num: goods.buyQuantity,
          titlePrefixTags: goods.tagText ? [{ text: goods.tagText }] : [],
        }));
        const { isMultiStore, storeGroups, headerStoreName } = groupOrderGoodsByStore(
          goodsList,
          order.storeId,
          order.storeName,
        );
        return {
          id: order.orderId ?? order.orderNo,
          orderNo: order.orderNo,
          parentOrderNo: order.parentOrderNo,
          storeId: order.storeId,
          storeName: headerStoreName,
          isMultiStore,
          storeGroups,
          status: order.orderStatus,
          statusDesc: order.orderStatusName,
          amount: Number(order.payStatus) === 2 ? (order.paidAmount ?? order.paymentAmount) : order.paymentAmount,
          amountLabel: order.paymentMethod === 'offline' && Number(order.payStatus) !== 2 ? '应付' : '实付',
          totalAmount: order.totalAmount,
          logisticsNo: order.logisticsVO?.logisticsNo,
          createTime: order.createTime,
          goodsList,
          buttons: order.buttonVOs || [],
          groupInfoVo: order.groupInfoVo,
          freightFee: order.freightFee,
        };
      });
      const next = this.data.orderList.concat(orderList);
      this.page.num = pageNum + 1;
      this.setData({
        orderList: next,
        listLoading: !orderList.length || next.length >= (data.totalCount ?? Infinity) ? 2 : 0,
      });
    } catch (error) {
      if (requestId !== this.orderListRequestId) return;
      this.setData({ listLoading: 3 });
    }
  },

  onReTryLoad() {
    if (this.data.listLoading === 3) this.getOrderList(this.data.curTab);
  },

  onTabChange(e) {
    const { value } = e.detail;
    this.setData({
      status: value,
    });
    this.refreshList(value);
  },

  getOrdersCount() {
    return fetchOrdersCount().then((res) => {
      const tabsCount = res.data || [];
      const { tabs } = this.data;
      tabs.forEach((tab) => {
        const tabCount = tabsCount.find((c) => c.tabType === tab.key);
        if (tabCount) {
          tab.info = tabCount.orderNum;
        }
      });
      this.setData({ tabs });
    });
  },

  refreshList(status = -1) {
    this.page = {
      size: this.page.size,
      num: 1,
    };
    this.setData({ curTab: status, orderList: [] });

    return Promise.all([this.getOrderList(status), this.getOrdersCount().catch(() => {})]);
  },

  onRefresh() {
    this.refreshList(this.data.curTab);
  },

  onOrderCardTap(e) {
    const { order } = e.currentTarget.dataset;
    this.setData({ backRefresh: true });
    wx.navigateTo({
      url: `/pages/order/order-detail/index?orderNo=${encodeURIComponent(order.orderNo)}`,
    });
  },
});
