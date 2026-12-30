import { request, requestSilent } from '../../services/_utils/request';
import { dataSource } from '../../config/data-source';
import { fetchUserCenter } from '../../services/usercenter/fetchUsercenter';
import { getCustomerServicePhone } from '../../services/usercenter/customerService';
import { config } from '../../config/index';
import Toast from 'tdesign-miniprogram/toast/index';

const menuData = [
  [
    {
      title: '收货地址',
      tit: '',
      url: '',
      type: 'address',
    },
    // 暂先隐藏优惠券菜单入口
    // {
    //   title: '优惠券',
    //   tit: '',
    //   url: '',
    //   type: 'coupon',
    // },
  ],
  [
    {
      title: '帮助中心',
      tit: '',
      url: '',
      type: 'help-center',
    },
    {
      title: '客服热线',
      tit: '',
      url: '',
      type: 'service',
      icon: 'service',
    },
  ],
];

const orderTagInfos = [
  {
    title: '待付款',
    iconName: 'wallet',
    orderNum: 0,
    tabType: 5,
    status: 1,
  },
  {
    title: '待确认',
    iconName: 'deliver',
    orderNum: 0,
    tabType: 10,
    status: 1,
  },
  {
    title: '送货中',
    iconName: 'package',
    orderNum: 0,
    tabType: 40,
    status: 1,
  },
  // 暂先隐藏未开放的待评价入口
  // {
  //   title: '待评价',
  //   iconName: 'comment',
  //   orderNum: 0,
  //   tabType: 60,
  //   status: 1,
  // },
  {
    title: '退款/售后',
    iconName: 'exchang',
    orderNum: 0,
    tabType: 0,
    status: 1,
  },
];

const getDefaultData = () => ({
  showMakePhone: false,
  canIssuePricingReference: !config.useMock && dataSource.mode === 'cloud',
  userInfo: {
    avatarUrl: '',
    nickName: '正在登录...',
    phoneNumber: '',
  },
  menuData,
  orderTagInfos,
  customerServiceInfo: {},
  customerServicePhone: config.customerServicePhone,
  currAuthStep: 1,
  showKefu: true,
  versionNo: '',
  pointsBalance: 0,
  pointsLoaded: false,
});

Page({
  async issuePricingReference() {
    if (!this.data.canIssuePricingReference || this.requestingPricingReference) return;
    this.requestingPricingReference = true;
    try {
      const { data } = await request('issuePricingReference');
      wx.showModal({
        title: '客户授权码',
        content: '15 分钟内有效，仅供可信商家分配定价角色。确认后复制授权码。',
        confirmText: '复制',
        success: ({ confirm }) => {
          if (confirm) wx.setClipboardData({ data: data.reference });
        },
      });
    } catch (error) {
      wx.showToast({ title: error.message || '授权码生成失败', icon: 'none' });
    } finally {
      this.requestingPricingReference = false;
    }
  },

  data: getDefaultData(),

  onLoad() {
    this.getVersionInfo();
  },

  onShow() {
    this.getTabBar().init();
    this.init({ silent: Boolean(this.usercenterLoaded) });
  },
  onPullDownRefresh() {
    this.init();
  },

  init({ silent = false } = {}) {
    this.fetUseriInfoHandle({ silent });
    if (!config.useMock && dataSource.mode === 'cloud') {
      const callPoints = silent ? requestSilent : request;
      callPoints('fetchUserPoints')
        .then(({ data }) => {
          this.setData({
            pointsBalance: Number(data?.balance) || 0,
            pointsLoaded: true,
          });
        })
        .catch(() => {});
    }
  },

  goPointsPage() {
    wx.navigateTo({ url: '/pages/user/points/index' });
  },

  fetUseriInfoHandle({ silent = false } = {}) {
    return fetchUserCenter({ silent }).then(({ userInfo, countsData, orderTagInfos: orderInfo, customerServiceInfo }) => {
      this.usercenterLoaded = true;
      // eslint-disable-next-line no-unused-expressions
      menuData?.[0].forEach((v) => {
        countsData.forEach((counts) => {
          if (counts.type === v.type) {
            // eslint-disable-next-line no-param-reassign
            v.tit = counts.num;
          }
        });
      });
      const orderInfoByTab = new Map(
        (Array.isArray(orderInfo) ? orderInfo : []).map((item) => [Number(item.tabType), item]),
      );
      const info = orderTagInfos.map((v) => {
        const matched = orderInfoByTab.get(Number(v.tabType));
        return { ...v, orderNum: Number(matched?.orderNum) || 0 };
      });
      this.setData({
        userInfo,
        menuData,
        orderTagInfos: info,
        customerServiceInfo,
        currAuthStep: 2,
      });
    }).catch((error) => {
      wx.showToast({ title: error.message || '个人中心加载失败', icon: 'none' });
    }).finally(() => wx.stopPullDownRefresh());
  },

  onClickCell({ currentTarget }) {
    const { type } = currentTarget.dataset;

    switch (type) {
      case 'address': {
        wx.navigateTo({ url: '/pages/user/address/list/index' });
        break;
      }
      case 'service': {
        this.openMakePhone();
        break;
      }
      case 'help-center': {
        wx.navigateTo({ url: '/pages/user/help/index' });
        break;
      }
      case 'point': {
        wx.navigateTo({ url: '/pages/user/points/index' });
        break;
      }
      case 'coupon': {
        wx.navigateTo({ url: '/pages/coupon/coupon-list/index' });
        break;
      }
      default: {
        Toast({
          context: this,
          selector: '#t-toast',
          message: '未知跳转',
          icon: '',
          duration: 1000,
        });
        break;
      }
    }
  },

  jumpNav(e) {
    const status = e.detail.tabType;

    if (status === 0) {
      if (!config.useMock && dataSource.mode === 'cloud') {
        wx.navigateTo({ url: '/pages/order/order-list/index?status=90' });
      } else {
        wx.navigateTo({ url: '/pages/order/after-service-list/index' });
      }
    } else {
      wx.navigateTo({ url: `/pages/order/order-list/index?status=${status}` });
    }
  },

  jumpAllOrder() {
    wx.navigateTo({ url: '/pages/order/order-list/index' });
  },

  async openMakePhone() {
    try {
      const customerServicePhone = await getCustomerServicePhone();
      this.setData({ showMakePhone: true, customerServicePhone });
    } catch (error) {
      wx.showToast({ title: error.message || '无法读取客服电话', icon: 'none' });
    }
  },

  closeMakePhone() {
    this.setData({ showMakePhone: false });
  },

  call() {
    wx.makePhoneCall({
      phoneNumber: this.data.customerServicePhone,
    });
  },

  gotoUserEditPage() {
    const { currAuthStep } = this.data;
    if (currAuthStep === 2) {
      wx.navigateTo({ url: '/pages/user/person-info/index' });
    } else {
      this.fetUseriInfoHandle();
    }
  },

  getVersionInfo() {
    const versionInfo = wx.getAccountInfoSync();
    const { version, envVersion = __wxConfig } = versionInfo.miniProgram;
    this.setData({
      versionNo: envVersion === 'release' ? version : envVersion,
    });
  },
});
