import { config } from '../../../../config/index';
import { request } from '../../../../services/_utils/request';
import { dispatchConfirmReceived } from '../../../../services/order/applyService';
import Toast from 'tdesign-miniprogram/toast/index';
import Dialog from 'tdesign-miniprogram/dialog/index';
import { OrderButtonTypes } from '../../config';

Component({
  options: {
    addGlobalClass: true,
  },
  properties: {
    order: {
      type: Object,
      observer(order) {
        // 判定有传goodsIndex ，则认为是商品button bar, 仅显示申请售后按钮
        if (this.properties?.goodsIndex !== null) {
          const goods = (order.goodsList || [])[Number(this.properties.goodsIndex)] || {};
          this.setData({
            buttons: {
              left: [],
              right: (goods.buttons || []).filter((b) => b.type == OrderButtonTypes.APPLY_REFUND),
            },
          });
          return;
        }
        // 订单的button bar 不显示申请售后按钮
        const buttonsRight = (order.buttons || [])
          // .filter((b) => b.type !== OrderButtonTypes.APPLY_REFUND)
          .map((button) => {
            //邀请好友拼团按钮
            if (button.type === OrderButtonTypes.INVITE_GROUPON && order.groupInfoVo) {
              const {
                groupInfoVo: { groupId, promotionId, remainMember, groupPrice },
                goodsList,
              } = order;
              const goodsImg = goodsList[0] && goodsList[0].imgUrl;
              const goodsName = goodsList[0] && goodsList[0].name;
              return {
                ...button,
                openType: 'share',
                dataShare: {
                  goodsImg,
                  goodsName,
                  groupId,
                  promotionId,
                  remainMember,
                  groupPrice,
                  storeId: order.storeId,
                },
              };
            }
            return button;
          });
        // 删除订单按钮单独挪到左侧
        const deleteBtnIndex = buttonsRight.findIndex((b) => b.type === OrderButtonTypes.DELETE);
        let buttonsLeft = [];
        if (deleteBtnIndex > -1) {
          buttonsLeft = buttonsRight.splice(deleteBtnIndex, 1);
        }
        this.setData({
          buttons: {
            left: buttonsLeft,
            right: buttonsRight,
          },
        });
      },
    },
    goodsIndex: {
      type: Number,
      value: null,
    },
    isBtnMax: {
      type: Boolean,
      value: false,
    },
  },

  data: {
    order: {},
    buttons: {
      left: [],
      right: [],
    },
  },

  methods: {
    // 点击【订单操作】按钮，根据按钮类型分发
    onOrderBtnTap(e) {
      const { type } = e.currentTarget.dataset;
      switch (type) {
        case OrderButtonTypes.DELETE:
          this.onDelete(this.data.order);
          break;
        case OrderButtonTypes.CANCEL:
          this.onCancel(this.data.order);
          break;
        case OrderButtonTypes.APPLY_CANCEL:
          this.onApplyCancel();
          break;
        case OrderButtonTypes.CONFIRM:
          this.onConfirm(this.data.order);
          break;
        case OrderButtonTypes.PAY:
          this.onPay(this.data.order);
          break;
        case OrderButtonTypes.APPLY_REFUND:
          this.onApplyRefund(this.data.order);
          break;
        case OrderButtonTypes.VIEW_REFUND:
          this.onViewRefund(this.data.order);
          break;
        case OrderButtonTypes.COMMENT:
          this.onAddComment(this.data.order);
          break;
        case OrderButtonTypes.INVITE_GROUPON:
          //分享邀请好友拼团
          break;
        case OrderButtonTypes.REBUY:
          this.onBuyAgain(this.data.order);
      }
    },

    async saveOrderAction(operation, title, params = {}) {
      if (this.orderActionPending) return;
      this.orderActionPending = true;
      try {
        await (operation === 'dispatchConfirmReceived'
          ? dispatchConfirmReceived({ orderNo: this.data.order.orderNo })
          : request(operation, { orderNo: this.data.order.orderNo, ...params }));
        wx.showToast({ title, icon: 'success' });
        if (operation === 'deleteOrder' && this.data.isBtnMax) wx.navigateBack();
        else this.triggerEvent('refresh');
      } catch (error) {
        wx.showToast({ title: error.message || '订单操作失败', icon: 'none' });
      } finally {
        this.orderActionPending = false;
      }
    },

    onDelete() {
      if (config.useMock) return;
      Dialog.confirm({ content: '从我的订单列表中移除这条记录？', confirmBtn: '确定', cancelBtn: '取消' })
        .then(() => this.saveOrderAction('deleteOrder', '订单已从列表移除'))
        .catch(() => {});
    },

    onCancel() {
      if (!config.useMock) {
        Dialog.confirm({ content: '取消这笔待商家确认的订单？', confirmBtn: '确认', cancelBtn: '取消' })
          .then(() => this.saveOrderAction('cancelOrder', '订单已取消'))
          .catch(() => {});
        return;
      }
      Toast({
        context: this,
        selector: '#t-toast',
        message: '你点击了取消订单',
        icon: 'check-circle',
      });
    },

    onApplyCancel() {
      wx.showModal({
        title: '申请取消订单',
        editable: true,
        placeholderText: '请输入取消原因',
        success: ({ confirm, content }) => {
          if (!confirm) return;
          const reason = (content || '').trim();
          if (!reason || reason.length > 200) {
            wx.showToast({ title: '请输入 1 至 200 字的原因', icon: 'none' });
            return;
          }
          this.saveOrderAction('applyCancelOrder', '申请已提交', { reason });
        },
      });
    },

    onConfirm() {
      Dialog.confirm({
        title: '确认是否已经收到货？',
        content: '',
        confirmBtn: '确认收货',
        cancelBtn: '取消',
      })
        .then(() => {
          if (!config.useMock) return this.saveOrderAction('dispatchConfirmReceived', '已确认收货');
          Toast({
            context: this,
            selector: '#t-toast',
            message: '你确认了确认收货',
            icon: 'check-circle',
          });
        })
        .catch(() => {
          Toast({
            context: this,
            selector: '#t-toast',
            message: '你取消了确认收货',
            icon: 'check-circle',
          });
        });
    },

    onPay() {
      if (!config.useMock) {
        wx.showToast({ title: '待付款订单需由商户支付接口处理', icon: 'none' });
        return;
      }
      Toast({
        context: this,
        selector: '#t-toast',
        message: '你点击了去支付',
        icon: 'check-circle',
      });
    },

    onBuyAgain(order) {
      if (!config.useMock && order.goodsList?.[0]) {
        wx.navigateTo({ url: `/pages/goods/details/index?spuId=${encodeURIComponent(order.goodsList[0].spuId)}&addCart=1` });
        return;
      }
      Toast({
        context: this,
        selector: '#t-toast',
        message: '你点击了再次购买',
        icon: 'check-circle',
      });
    },

    onApplyRefund(order) {
      const goods = order.goodsList[this.properties.goodsIndex];
      const params = {
        orderNo: order.orderNo,
        skuId: goods?.skuId ?? '19384938948343',
        spuId: goods?.spuId ?? '28373847384343',
        orderStatus: order.status,
        logisticsNo: order.logisticsNo,
        price: goods?.price ?? 89,
        num: goods?.num ?? 89,
        createTime: order.createTime,
        orderAmt: order.totalAmount,
        payAmt: order.amount,
        canApplyReturn: true,
      };
      const paramsStr = Object.keys(params)
        .map((k) => `${k}=${params[k]}`)
        .join('&');
      wx.navigateTo({ url: `/pages/order/apply-service/index?${paramsStr}` });
    },

    onViewRefund() {
      if (!config.useMock) {
        wx.navigateTo({ url: '/pages/order/after-service-list/index' });
        return;
      }
      Toast({
        context: this,
        selector: '#t-toast',
        message: '你点击了查看退款',
        icon: '',
      });
    },

    /** 添加订单评论 */
    onAddComment(order) {
      const item = order?.goodsList?.[0];
      if (!item) return;
      const query = { specs: (item.specs || []).join(' '), title: item.title, orderNo: order.orderNo,
        imgUrl: item.thumb, skuId: item.skuId };
      const search = Object.keys(query).map((key) => `${key}=${encodeURIComponent(query[key] || '')}`).join('&');
      wx.navigateTo({ url: '/pages/goods/comments/create/index?' + search });
    },
  },
});
