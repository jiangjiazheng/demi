import { config } from '../../config/index';
import { fetchBusinessTime } from '../order/orderDetail';

export async function getCustomerServicePhone() {
  if (config.useMock) return config.customerServicePhone;
  const { data, success, message } = await fetchBusinessTime();
  if (success === false || !data) throw new Error(message || '无法读取客服电话');
  const phone = String(data.telphone || '').trim().replace(/[ -]/g, '');
  if (!/^\+?\d{5,24}$/.test(phone)) throw new Error('客服电话尚未正确配置');
  return phone;
}
