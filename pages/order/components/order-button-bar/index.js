import { dataSource } from '../../../../config/data-source';
import { config } from '../../../../config/index';
import { request } from '../../../../services/_utils/request';
import { updateCart } from '../../../../services/cart/cart';
import { dispatchConfirmReceived } from '../../../../services/order/applyService';
import { getCustomerServicePhone } from '../../../../services/usercenter/customerService';
import Toast from 'tdesign-miniprogram/toast/index';
import Dialog from 'tdesign-miniprogram/dialog/index';
import { OrderButtonTypes } from '../../config';

const isCloud = !config.useMock && dataSource.mode === 'cloud';
const unavailable = new Set([OrderButtonTypes.PAY, OrderButtonTypes.COMMENT]);
const RETURN_REASON_PRESETS = ['商品破损', '发错商品/规格', '多订了/不需要', '质量问题'];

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
              right: isCloud ? [] : (goods.buttons || []).filter((b) => b.type == OrderButtonTypes.APPLY_REFUND),
            },
          });
          return;
        }
        // 订单的button bar 不显示申请售后按钮
        const buttonsRight = (order.buttons || [])
          .filter((b) => !isCloud || !unavailable.has(Number(b.type)))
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
        this.setData({
          buttons: {
            left: [],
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
    returnSheetVisible: false,
    returnLines: [],
    returnReason: '',
    returnReasonPresets: RETURN_REASON_PRESETS,
    returnSubmitting: false,
  },

  methods: {
    noop() {},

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
        case OrderButtonTypes.CANCEL_RETURN:
          this.onCancelReturn(this.data.order);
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
      Dialog.confirm({ content: '确认删除这条订单记录？', confirmBtn: '确定', cancelBtn: '取消' })
        .then(() => this.saveOrderAction('deleteOrder', '订单已删除'))
        .catch(() => {});
    },

    onCancel() {
      if (!config.useMock) {
        Dialog.confirm({ content: '取消这笔待确认的订单？', confirmBtn: '确认', cancelBtn: '取消' })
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

    async onBuyAgain(order) {
      if (!config.useMock && Array.isArray(order?.goodsList) && order.goodsList.length) {
        if (this.orderActionPending) return;
        this.orderActionPending = true;
        let added = 0;
        let failed = 0;
        try {
          for (const goods of order.goodsList) {
            if (!goods?.spuId || !goods?.skuId) {
              failed += 1;
              continue;
            }
            try {
              await updateCart('addCartItem', {
                spuId: String(goods.spuId),
                skuId: String(goods.skuId),
                quantity: Math.max(1, Math.floor(Number(goods.num || goods.quantity) || 1)),
                storeId: String(goods.storeId || order.storeId || '1'),
                storeName: goods.storeName || order.storeName || '德米',
              });
              added += 1;
            } catch {
              failed += 1;
            }
          }
          if (added > 0) {
            wx.showToast({
              title: failed > 0 ? `已加购 ${added} 件商品（${failed} 件失效）` : `已将 ${added} 件商品加入购物车`,
              icon: 'none',
            });
            wx.switchTab({ url: '/pages/cart/index' });
          } else {
            wx.showToast({ title: '原订单商品暂不可加购，请重新选购', icon: 'none' });
          }
        } finally {
          this.orderActionPending = false;
        }
        return;
      }
      Toast({
        context: this,
        selector: '#t-toast',
        message: '你点击了再次购买',
        icon: 'check-circle',
      });
    },

    onCancelReturn(order) {
      if (config.useMock) return;
      Dialog.confirm({ content: '确认撤销这笔退货申请？', confirmBtn: '确认撤销', cancelBtn: '再想想' })
        .then(() => this.saveOrderAction('cancelReturnOrder', '已撤销退货申请', { requestedAt: order.returnRequestedAt }))
        .catch(() => {});
    },

    onApplyRefund(order) {
      if (isCloud) {
        const goodsList = Array.isArray(order?.goodsList) ? order.goodsList : [];
        const returnLines = goodsList
          .map((goods) => {
            const bought = Math.max(0, Math.floor(Number(goods.num ?? goods.buyQuantity) || 0));
            const returned = Math.max(0, Math.floor(Number(goods.returnedQuantity) || 0));
            const maxQty = Math.max(0, bought - returned);
            return {
              itemId: String(goods.itemId ?? goods.id ?? goods.skuId ?? ''),
              spuId: String(goods.spuId ?? ''),
              skuId: String(goods.skuId ?? ''),
              title: goods.title || goods.goodsName || goods.skuId || '商品',
              specsText: Array.isArray(goods.specs) ? goods.specs.filter(Boolean).join(' / ') : '',
              thumb: goods.thumb || goods.goodsPictureUrl || '',
              maxQty,
              quantity: 0,
            };
          })
          .filter((line) => line.maxQty > 0);
        if (!returnLines.length) {
          wx.showToast({ title: '该订单暂无可退商品', icon: 'none' });
          return;
        }
        this.setData({
          returnSheetVisible: true,
          returnLines,
          returnReason: '',
          returnSubmitting: false,
        });
        return;
      }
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

    onReturnSheetVisibleChange(e) {
      if (!e.detail?.visible) {
        this.closeReturnSheet();
      }
    },

    closeReturnSheet() {
      if (this.data.returnSubmitting) return;
      this.setData({ returnSheetVisible: false });
    },

    onCopyOrderNoForReturn() {
      const orderNo = String(this.data.order?.orderNo || '');
      if (!orderNo) return;
      wx.setClipboardData({
        data: orderNo,
        success: () => {
          wx.showToast({ title: '已复制订单号，请发给客服', icon: 'none' });
        },
      });
    },

    async onCallMerchantForReturn() {
      const orderNo = String(this.data.order?.orderNo || '');
      if (orderNo) {
        wx.setClipboardData({ data: orderNo, fail: () => {} });
      }
      try {
        const phone = await getCustomerServicePhone();
        if (!phone) {
          wx.showToast({ title: '商家暂未配置联系电话，请使用在线客服', icon: 'none' });
          return;
        }
        wx.makePhoneCall({ phoneNumber: String(phone), fail: () => {} });
      } catch (error) {
        wx.showToast({ title: error.message || '无法读取商家电话', icon: 'none' });
      }
    },

    onReturnQtyChange(e) {
      const { index } = e.currentTarget.dataset;
      const value = Number(e.detail?.value);
      const line = this.data.returnLines[index];
      if (!line) return;
      const next = Number.isFinite(value) ? Math.max(0, Math.min(line.maxQty, Math.floor(value))) : 0;
      this.setData({ [`returnLines[${index}].quantity`]: next });
    },

    onFillAllReturnQty() {
      const returnLines = this.data.returnLines.map((line) => ({ ...line, quantity: line.maxQty }));
      this.setData({ returnLines });
    },

    onPickReturnReasonPreset(e) {
      const reason = String(e.currentTarget.dataset.reason || '');
      if (!reason) return;
      this.setData({ returnReason: reason });
    },

    onReturnReasonInput(e) {
      this.setData({ returnReason: e.detail?.value || '' });
    },

    async onSubmitReturnRequest() {
      if (this.data.returnSubmitting) return;
      const items = (this.data.returnLines || [])
        .map((line) => ({
          itemId: line.itemId,
          skuId: line.skuId,
          spuId: line.spuId,
          quantity: Math.floor(Number(line.quantity) || 0),
        }))
        .filter((line) => line.quantity > 0);
      if (!items.length) {
        wx.showToast({ title: '请至少选择一件商品的退货数量', icon: 'none' });
        return;
      }
      const reason = String(this.data.returnReason || '').trim();
      if (!reason) {
        wx.showToast({ title: '请选择或填写退货原因', icon: 'none' });
        return;
      }
      if (reason.length > 200) {
        wx.showToast({ title: '退货原因最多 200 字', icon: 'none' });
        return;
      }
      this.setData({ returnSubmitting: true });
      try {
        await request('applyReturnOrder', {
          orderNo: this.data.order.orderNo,
          items,
          reason,
        });
        this.setData({ returnSheetVisible: false, returnSubmitting: false });
        wx.showToast({ title: '退货申请已提交', icon: 'success' });
        this.triggerEvent('refresh');
      } catch (error) {
        this.setData({ returnSubmitting: false });
        wx.showToast({ title: error.message || '提交退货申请失败', icon: 'none' });
      }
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
