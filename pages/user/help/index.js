import { config } from '../../../config/index';
import { fetchBusinessTime } from '../../../services/order/orderDetail';

const FAQ_SECTIONS = [
  {
    id: 'pricing',
    title: '订货与阶梯批发价',
    items: [
      '部分商品支持按件阶梯价，下单数量达到对应门槛后自动享受更低单价；同一商品的不同规格会合并计算总件数。',
      '长期合作或大客户请在「个人中心 → 客户授权码」生成授权码并发给商家，绑定专属定价角色后即可按专属价格下单。',
      '页面金额仅作预览，最终成交价格以提交订单时服务端核算为准；已提交订单的价格快照不受后续调价影响。',
    ],
  },
  {
    id: 'payment',
    title: '付款方式与配送自提',
    items: [
      '默认支持「交货后线下付款」（微信/现金/转账结清），下单成功不代表已付款。',
      '支持配送上门或到店自提；如有送货时间、卸货点、包装等特殊要求，请在下单确认页填写「订单备注」。',
      '如需加急配货或确认配送范围，可随时联系下方客服热线沟通。',
    ],
  },
  {
    id: 'aftersale',
    title: '退货与售后处理',
    items: [
      '收到货后如发现破损、漏发、少件或规格不符，请先拍照留存并联系商家客服核对处理。',
      '送货中或已完成的订单，您可在「我的订单」中直接点击「申请退货」提交申请，商家审核办理后同步登记退货金额与库存返还。',
    ],
  },
  {
    id: 'points',
    title: '积分获取与扣回规则',
    items: [
      '部分规格商品购买后可获赠积分，线下付款订单由商家确认收款并点击「完成订单」后自动入账。',
      '发生退货时，系统会严格按原订单成交时实际赠送的积分扣回（不受后续积分规则调整影响）；若当前可用积分不足，账户积分将记为负数，后续完成订单会自动补足。',
      '可在「个人中心 → 我的积分」随时查看当前余额与每笔明细。',
    ],
  },
];

Page({
  data: {
    sections: FAQ_SECTIONS,
    expandedId: 'pricing',
    servicePhone: config.customerServicePhone || '',
    serviceTime: '',
  },

  onLoad() {
    if (typeof fetchBusinessTime === 'function') {
      fetchBusinessTime()
        .then((res) => {
          const info = res?.data || res || {};
          const phone = String(info.telphone || info.servicePhone || config.customerServicePhone || '').trim();
          const times = Array.isArray(info.businessTime) ? info.businessTime.filter(Boolean) : [];
          this.setData({
            servicePhone: phone,
            serviceTime: times.join('、'),
          });
        })
        .catch(() => {});
    }
  },

  toggleSection(e) {
    const { id } = e.currentTarget.dataset;
    this.setData({
      expandedId: this.data.expandedId === id ? '' : id,
    });
  },

  callService() {
    const phone = String(this.data.servicePhone || '').trim();
    if (!phone) {
      wx.showToast({ title: '暂未配置客服电话', icon: 'none' });
      return;
    }
    wx.makePhoneCall({ phoneNumber: phone });
  },
});
