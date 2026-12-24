import { config } from '../../../config/index';
import { request } from '../../../services/_utils/request';

const typeLabels = {
  order_earn: '订单完成赠送',
  order_return_clawback: '订单退货扣回',
  admin_adjust: '商家手动调整',
};

function formatTime(ts) {
  const value = Number(ts);
  if (!Number.isFinite(value) || value <= 0) return '';
  const date = new Date(value);
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

Page({
  data: {
    loading: true,
    error: '',
    balance: 0,
    totalEarned: 0,
    totalDeducted: 0,
    records: [],
  },

  onShow() {
    this.loadPoints();
  },

  onPullDownRefresh() {
    this.loadPoints().finally(() => wx.stopPullDownRefresh());
  },

  async loadPoints() {
    this.setData({ loading: true, error: '' });
    try {
      let data;
      if (config.useMock) {
        data = { balance: 0, totalEarned: 0, totalDeducted: 0, records: [] };
      } else {
        ({ data } = await request('fetchUserPoints'));
      }
      const records = (data?.records || []).map((item) => ({
        ...item,
        typeLabel: typeLabels[item.type] || '积分变动',
        timeText: formatTime(item.createdAt),
        deltaText: Number(item.delta) > 0 ? `+${item.delta}` : String(item.delta || 0),
        isPositive: Number(item.delta) > 0,
      }));
      this.setData({
        loading: false,
        balance: Number(data?.balance) || 0,
        totalEarned: Number(data?.totalEarned) || 0,
        totalDeducted: Number(data?.totalDeducted) || 0,
        records,
      });
    } catch (err) {
      this.setData({ loading: false, error: err?.message || '积分加载失败，请稍后重试' });
    }
  },
});
