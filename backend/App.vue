<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import cloudbase from '@cloudbase/js-sdk';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import { readPublicGoods } from './publicGoods';
import GoodsPanel from './GoodsPanel.vue';
import CustomerPricing from './CustomerPricing.vue';
import PricingRoles from './PricingRoles.vue';
import { readPublicCategories } from './publicCategories';
import CategoriesPanel from './CategoriesPanel.vue';
import StoresPanel from './StoresPanel.vue';
import { readPublicSettings } from './publicSettings';
import SettingsPanel from './SettingsPanel.vue';
import AdminSidebar from './AdminSidebar.vue';
import { loadNavigation } from './navigation';
import { showError, showSuccess } from './toast';
import { centsToYuan, yuanToCents } from './money.mjs';
import { buildOrderAmountFields } from './orderAmountFields.mjs';
import { formatEtaDisplay, isEtaOverdue, normalizeEtaInput } from './orderEta.mjs';

const accessKey = import.meta.env.VITE_PUBLISHABLE_KEY;
const app = accessKey ? cloudbase.init({
  env: import.meta.env.VITE_CLOUDBASE_ENV || 'content-caterpillar-d0bmec1b4989', region: 'ap-shanghai', accessKey,
  auth: { detectSessionInUrl: false },
}) : null;
const statusOptions = [
  { value: 5, label: '待付款', type: 'warning' },
  { value: 10, label: '待确认', type: 'primary' },
  { value: 40, label: '送货中', type: 'primary' },
  { value: 50, label: '订单完成', type: 'success' },
  { value: 80, label: '已取消', type: 'info' },
  { value: 90, label: '已退货', type: 'danger' },
];
const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const dates = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });
const paymentStatuses = ['未付款', '部分付款', '已付清', '部分退款', '全额退款'];
const paymentStatusColors = ['#db2777', '#2563eb', '#16a34a', '#d97706', '#7c3aed'];

function paymentStatus(order) {
  return order.payStatus == null ? '—' : paymentStatuses[order.payStatus] ?? '—';
}

function paymentStatusColor(order) {
  return order.payStatus == null ? '#909399' : (paymentStatusColors[order.payStatus] ?? '#606266');
}

function paymentMethod(order) {
  if (Number(order.payType) === 3) return '微信定金 + 线下尾款';
  if (order.paymentMethod === 'offline' || Number(order.payType) === 1) return '线下付款';
  if (order.paymentMethod === 'wechat' || Number(order.payType) === 2) return '微信支付';
  return '—';
}

function money(value) {
  return value != null && value !== '' && Number.isSafeInteger(Number(value))
    ? currency.format(Number(value) / 100) : '—';
}

function displayDate(value) {
  const date = new Date(Number(value ?? NaN));
  return Number.isNaN(date.getTime()) ? '—' : dates.format(date);
}

async function getSession() {
  const { data, error } = await app.auth.getSession();
  if (error) throw new Error('无法读取登录会话，请重新登录');
  return data?.session;
}

async function call(action, params) {
  if (!(await getSession())) {
    throw Object.assign(new Error('请重新登录'), { code: 'UNAUTHENTICATED' });
  }
  const { result } = await app.callFunction({ name: 'wholesale_admin', data: { action, ...params } });
  if (result?.code !== 'OK') {
    throw Object.assign(new Error(result?.message || '管理服务暂不可用'), { code: result?.code });
  }
  return result.data;
}

function filtersFrom(values) {
  const midnight = (value) => Date.parse(`${value}T00:00:00+08:00`);
  if (values.from && values.until && values.from > values.until) throw new Error('起始日期不能晚于结束日期');
  return {
    orderNo: values.orderNo?.trim(),
    status: values.status ?? undefined,
    afterSales: values.afterSales || undefined,
    from: values.from ? midnight(values.from) : undefined,
    until: values.until ? midnight(values.until) + 86400000 : undefined,
  };
}

const credentials = reactive({ username: '', password: '' });
const filters = reactive({ orderNo: '', status: undefined, afterSales: '', from: '', until: '' });
const authorized = ref(false);
const features = ref([]);
const restoring = ref(Boolean(app));
const busy = ref(false);
const pageData = ref(emptyPage());
const ordersLoaded = ref(false);
const orderManagementAvailable = computed(() => features.value.includes('orders.manage'));
const batchOrderRemovalAvailable = computed(() => orderManagementAvailable.value && features.value.includes('orders.removeBatch'));
const selectedOrders = ref([]);
const ordersTable = ref(null);
const detail = ref(null);
const confirmDialog = reactive({
  open: false,
  order: null,
  eta: '',
});
const etaPresets = ['今天下午', '今天晚上', '明天上午', '明天下午', '后天上午', '后天下午'];
function applyEtaPreset(preset) {
  confirmDialog.eta = normalizeEtaInput(preset);
}
function openConfirmDialog(order) {
  if (!orderManagementAvailable.value || !canConfirm(order)) return;
  confirmDialog.order = order;
  confirmDialog.eta = order.estimatedDeliveryTime ? formatEtaDisplay(order.estimatedDeliveryTime) : '';
  confirmDialog.open = true;
}
async function submitConfirmOrder() {
  const order = confirmDialog.order;
  if (!order) return;
  const eta = normalizeEtaInput(confirmDialog.eta);
  if (eta.length > 60) {
    showError('预计送达时间最多 60 字');
    return;
  }
  return run(async () => {
    const result = await call('orders.confirm', {
      orderNo: String(order.orderNo),
      estimatedDeliveryTime: eta,
    });
    confirmDialog.open = false;
    detailOpen.value = false;
    showSuccess('已确认接单，订单进入「送货中」');
    if (!applyOrderUpdate(result)) await loadPage(pageData.value.page, pageData.value.query);
  });
}

const completeDialog = reactive({
  open: false,
  order: null,
  amount: '',
});
function openCompleteDialog(order) {
  if (!order || order.paymentMethod !== 'offline') return;
  const due = Number(order.paymentAmount ?? order.totalAmount ?? 0);
  completeDialog.order = order;
  completeDialog.amount = (due / 100).toFixed(2);
  completeDialog.open = true;
}
async function submitCompleteOrder() {
  const order = completeDialog.order;
  if (!order) return;
  const input = String(completeDialog.amount ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(input)) {
    showError('请输入有效的实收金额（元，最多两位小数）');
    return;
  }
  const [whole, fraction = ''] = input.split('.');
  const paidAmount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(paidAmount) || paidAmount < 0) {
    showError('请输入有效的实收金额');
    return;
  }
  return run(async () => {
    await call('orders.complete', {
      orderNo: String(order.orderNo),
      paidAmount,
      expectedPaymentAmount: Number(order.paymentAmount ?? order.totalAmount ?? 0),
    });
    completeDialog.open = false;
    detailOpen.value = false;
    showSuccess('已确认收款交货，订单完成');
    await loadPage(pageData.value.page, pageData.value.query);
  });
}

async function promptUpdateEta() {
  const order = detail.value;
  if (!order) return;
  const res = await ElMessageBox.prompt('填写新的预计送达时间（自提单为预计可自提时间，留空可清除）', '修改送达时间', {
    inputValue: order.estimatedDeliveryTime ? formatEtaDisplay(order.estimatedDeliveryTime) : '',
    inputPlaceholder: '如：今天下午 16:00 前 / 后天上午',
    inputValidator: (v) => !v || normalizeEtaInput(v).length <= 60 || '最多 60 字',
    confirmButtonText: '保存',
    cancelButtonText: '取消',
  }).catch(() => null);
  if (!res) return;
  return run(async () => {
    const eta = normalizeEtaInput(res.value);
    const result = await call('orders.updateEta', { orderNo: String(order.orderNo), estimatedDeliveryTime: eta });
    detail.value.estimatedDeliveryTime = eta;
    applyOrderUpdate(result);
    showSuccess('预计送达时间已更新');
  });
}

const returnDialog = reactive({
  open: false,
  reason: '',
  restock: false,
  refundFreight: false,
  requestId: '',
  requestedAt: undefined,
  lines: [],
});
const returnBeforeDelivery = computed(() =>
  [10, 40].includes(Number(detail.value?.orderStatus)) && !detail.value?.merchantDeliveredAt);
const canReturnOrder = computed(() => {
  const order = detail.value;
  if (!order || !features.value.includes('orders.return') || order.archivedByMerchant || order.paymentMethod !== 'offline') return false;
  const status = Number(order.orderStatus);
  if (returnBeforeDelivery.value) {
    if (!features.value.includes('orders.returnBeforeDelivery') || Number(order.payStatus) !== 0 ||
        Number(order.paidAmount) !== 0 || order.cancelRequest?.status === 'pending') return false;
  } else if (status !== 50 && !(status === 40 && order.merchantDeliveredAt)) return false;
  return (order.items || []).some((item) => (Number(item.buyQuantity) || 0) > (Number(item.returnedQuantity) || 0));
});
const returnPreview = computed(() => {
  let amount = 0;
  let points = 0;
  let count = 0;
  for (const line of returnDialog.lines) {
    const qty = Math.max(0, Math.min(line.maxQty, Math.floor(Number(line.quantity) || 0)));
    if (qty > 0) {
      count += qty;
      amount += qty * line.actualPrice;
      points += qty * line.unitPoints;
    }
  }
  return { count, amount, points: detail.value?.pointsGrantedAt ? points : 0 };
});
const willReturnAll = computed(() => {
  const order = detail.value;
  if (!order || !Array.isArray(order.items) || !order.items.length) return false;
  const totalRemaining = order.items.reduce((sum, item) => {
    const bought = Math.max(0, Math.floor(Number(item.buyQuantity) || 0));
    const returned = Math.max(0, Math.floor(Number(item.returnedQuantity) || 0));
    return sum + Math.max(0, bought - returned);
  }, 0);
  return totalRemaining > 0 && returnPreview.value.count === totalRemaining;
});
const canRefundFreight = computed(() =>
  !returnBeforeDelivery.value && willReturnAll.value && Number(detail.value?.freightFee) > 0);
function formatReturnRequestItems(req) {
  const items = Array.isArray(req?.items) ? req.items : [];
  if (!items.length) return '';
  return items
    .map((item) => {
      const name = item.goodsName || item.skuId || '商品';
      const spec = item.specs ? `（${item.specs}）` : '';
      return `${name}${spec} × ${item.quantity}`;
    })
    .join('、');
}
const returnRequestAmounts = computed(() => {
  const order = detail.value;
  const requested = order?.returnRequest?.items;
  if (!Array.isArray(requested) || !requested.length || !Array.isArray(order.items)) return null;
  let amount = 0;
  for (const line of requested) {
    const matches = order.items.filter((item) => line.itemId != null
      ? String(item.id ?? item.skuId) === String(line.itemId)
      : String(item.skuId) === String(line.skuId) && String(item.spuId ?? '') === String(line.spuId ?? ''));
    const price = matches[0]?.actualPrice;
    if (matches.length !== 1 || !Number.isSafeInteger(price) || price < 0 ||
        !Number.isSafeInteger(line.quantity) || line.quantity <= 0) return null;
    amount += price * line.quantity;
    if (!Number.isSafeInteger(amount)) return null;
  }
  const { paymentAmount, paidAmount, refundedAmount = 0 } = order;
  if (![paymentAmount, paidAmount, refundedAmount].every(Number.isSafeInteger)) return { amount, refund: null };
  const settledAmount = Number(order.orderStatus) === 50 && order.refundDueAmount == null
    ? Math.min(paymentAmount, paidAmount) : paymentAmount;
  const refund = Math.max(0, paidAmount - refundedAmount - Math.max(0, settledAmount - amount));
  return { amount, refund };
});
function openReturnDialog(prefillRequest = null) {
  const order = detail.value;
  if (!order) return;
  const req = prefillRequest && Array.isArray(prefillRequest.items) ? prefillRequest : null;
  const reqItems = req ? req.items : [];
  returnDialog.reason = req?.reason ? String(req.reason).trim() : '';
  returnDialog.requestedAt = req?.requestedAt;
  returnDialog.restock = false;
  returnDialog.refundFreight = false;
  returnDialog.requestId = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `ret-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  returnDialog.lines = (order.items || [])
    .map((item) => {
      const bought = Number(item.buyQuantity) || 0;
      const returned = Number(item.returnedQuantity) || 0;
      const available = Math.max(0, bought - returned);
      const itemId = String(item.id ?? item.skuId);
      const skuId = String(item.skuId ?? '');
      const matched = reqItems.find((reqItem) => reqItem.itemId != null
        ? String(reqItem.itemId) === itemId
        : String(reqItem.skuId) === skuId && String(reqItem.spuId ?? '') === String(item.spuId ?? ''));
      const maxQty = req ? Math.max(0, Math.min(available, Math.floor(Number(matched?.quantity) || 0))) : available;
      return {
        itemId,
        spuId: String(item.spuId ?? ''),
        skuId,
        goodsName: item.goodsName || item.skuId || '—',
        specs: specifications(item),
        actualPrice: Number(item.actualPrice) || 0,
        unitPoints: Number(item.unitPoints) || 0,
        bought,
        returned,
        maxQty,
        quantity: req ? maxQty : 0,
      };
    })
    .filter((line) => line.maxQty > 0);
  returnDialog.open = true;
}
async function rejectReturnRequest() {
  const order = detail.value;
  const req = order?.returnRequest;
  if (!order || req?.status !== 'pending') return;
  const answer = await ElMessageBox.prompt('请输入驳回退货申请的原因（客户可见）', '驳回退货申请', {
    confirmButtonText: '确认驳回',
    cancelButtonText: '取消',
    inputPlaceholder: '如：商品已开封影响二次销售',
    inputValidator: (v) => (typeof v === 'string' && v.trim() && v.trim().length <= 200) || '请输入 1 至 200 字的原因',
  }).catch(() => null);
  if (!answer) return;
  return run(async () => {
    await call('orders.rejectReturn', {
      orderNo: String(order.orderNo),
      requestedAt: req.requestedAt,
      reason: answer.value.trim(),
    });
    detailOpen.value = false;
    showSuccess('已驳回退货申请');
    await loadPage(pageData.value.page, pageData.value.query);
  });
}
function fillAllReturnQty() {
  returnDialog.lines.forEach((line) => { line.quantity = line.maxQty; });
}
async function submitPartialReturn() {
  const items = returnDialog.lines
    .map((line) => ({
      itemId: line.itemId,
      spuId: line.spuId,
      skuId: line.skuId,
      quantity: Math.floor(Number(line.quantity) || 0),
    }))
    .filter((line) => line.quantity > 0);
  if (!items.length) {
    showError('请至少为一件商品填写大于 0 的退货数量');
    return;
  }
  const preview = returnPreview.value;
  const effect = returnBeforeDelivery.value
    ? '系统会减少待收金额，并释放这些商品锁定的库存。'
    : (preview.points > 0 ? `将从客户账户扣回 ${preview.points} 积分（不足时按负数计）。` : '本次不会扣回积分。');
  const reviewing = returnDialog.requestedAt !== undefined;
  const partialApproval = reviewing && returnDialog.lines.some((line) => line.quantity < line.maxQty);
  const remainder = partialApproval ? '本次申请将结案，其余数量可由客户重新申请。' : '';
  const includeFreight = canRefundFreight.value && returnDialog.refundFreight;
  const freightNote = includeFreight ? `（含退运费 ${money(detail.value.freightFee)}）` : '';
  const msg = `确认退货 ${preview.count} 件（商品金额 ${money(preview.amount)}${freightNote}）？${effect}${remainder}`;
  const accepted = await ElMessageBox.confirm(msg, reviewing ? '同意并办理退货' : '确认直接退货', {
    type: 'warning', confirmButtonText: '确认退货', cancelButtonText: '取消',
  }).then(() => true, () => false);
  if (!accepted) return;
  return run(async () => {
    const res = await call('orders.return', {
      orderNo: String(detail.value.orderNo),
      requestId: returnDialog.requestId,
      items,
      reason: returnDialog.reason.trim(),
      restock: returnDialog.restock,
      ...(includeFreight ? { refundFreight: true } : {}),
      ...(returnDialog.requestedAt !== undefined ? { requestedAt: returnDialog.requestedAt } : {}),
    });
    returnDialog.open = false;
    detailOpen.value = false;
    const result = res?.allReturned ? '订单已全部退货' : '退货处理已提交';
    showSuccess(res?.refundDueAmount > 0 ? `${result}，待线下退款 ${money(res.refundDueAmount)}` : result);
    await loadPage(pageData.value.page, pageData.value.query);
  });
}
const detailOpen = ref(false);
const archivedOrders = ref(false);
const receipt = reactive({ amount: '', method: 'transfer', note: '', requestId: '' });
const refund = reactive({ amount: '', method: 'transfer', note: '', requestId: '' });
const refundMethods = { transfer: '转账', cash: '现金', other: '其他' };
const canRefundOffline = computed(() => features.value.includes('orders.refundOffline') &&
  detail.value?.paymentMethod === 'offline' && !detail.value.archivedByMerchant && detail.value.refundDueAmount > 0);
const canReceiveOffline = computed(() => features.value.includes('orders.receiveOffline') &&
  detail.value?.paymentMethod === 'offline' && detail.value.merchantDeliveredAt &&
  !detail.value.archivedByMerchant && detail.value.returnRequest?.status !== 'pending' &&
  Number(detail.value.orderStatus) === 40 && detail.value.unpaidAmount > 0);
const canFulfill = computed(() => features.value.includes('orders.fulfillment') &&
  detail.value?.fulfillmentEligible && !detail.value.archivedByMerchant);
const navigation = ref(loadNavigation());
const activeModule = ref(navigation.value.find(({ visible }) => visible).id);
const moduleRequires = { settings: 'settings.get', customers: 'pricing.roles', stores: 'stores.list' };
const moduleUnavailable = computed(() => {
  const required = moduleRequires[activeModule.value];
  return required && !features.value.includes(required);
});

function selectModule(id) {
  if (id !== activeModule.value) clearOrderSelection();
  activeModule.value = id;
  if (authorized.value && id === 'orders' && !ordersLoaded.value) {
    void run(() => loadPage(1, {}));
  }
}

function configureNavigation(items) {
  navigation.value = items;
  if (!items.some(({ id, visible }) => id === activeModule.value && visible)) {
    selectModule(items.find(({ visible }) => visible).id);
  }
}

const detailFields = computed(() => {
  const order = detail.value;
  if (!order) return [];
  const address = order.logistics || {};
  const contact = [address.receiverName, address.receiverPhone, address.receiverProvince, address.receiverCity,
    address.receiverCountry, address.receiverAddress].filter(Boolean).join(' ');
  const pointsSummary = order.pointsGrantedAt
    ? `已发放 ${order.pointsGrantedAmount || 0} 分` + (order.pointsClawedBackAmount ? `（退货已扣回 ${order.pointsClawedBackAmount} 分）` : '')
    : (order.plannedPoints ? `预计发放 ${order.plannedPoints} 分（完成后发放）` : '0 分');
  return [
    ['订单号', order.orderNo], ['订单状态', fulfillmentStatusName(order)],
    ...(isPartiallyReturned(order) ? [['退货状态', '部分退货']] : []),
    ['付款方式', paymentMethod(order)], ['付款状态', paymentStatus(order)],
    ...buildOrderAmountFields(order, money),
    ['订单积分', pointsSummary],
    ['配送方式', order.deliveryType === 'pickup' ? '到店自提（免运费）' : '商家配送'],
    ['预计送达时间', order.estimatedDeliveryTime
      ? `${formatEtaDisplay(order.estimatedDeliveryTime)}${isEtaOverdue(order.estimatedDeliveryTime, order.orderStatus) ? '（已过预计时间）' : ''}`
      : '—'],
    ['收货信息', contact], ['物流单号', address.logisticsNo], ['备注', order.remark],
  ];
});

function statusFor(order) {
  return statusOptions.find(({ value }) => value === Number(order.orderStatus));
}

function fulfillmentStatusName(order) {
  if (Number(order.orderStatus) === 50) return '订单完成';
  if (Number(order.orderStatus) === 40 && order.orderStatusName === '部分退货') {
    return order.merchantDeliveredAt ? '已交货·待结算' : '送货中';
  }
  return order.orderStatusName || statusFor(order)?.label || order.orderStatus || '—';
}

function isPartiallyReturned(order) {
  return [10, 40, 50].includes(Number(order.orderStatus)) &&
    Boolean(order.merchantPartialReturnedAt || order.returnedAmount > 0 || order.orderStatusName === '部分退货');
}

function specifications(item) {
  return item.specifications.map(({ specTitle, specValue }) =>
    [specTitle, specValue].filter(Boolean).join(' ')).filter(Boolean).join(' / ') || '—';
}

function emptyPage() {
  return { rows: [], page: 1, hasNext: false, query: {} };
}

function clearOrders() {
  clearOrderSelection();
  authorized.value = false;
  features.value = [];
  activeModule.value = navigation.value.find(({ visible }) => visible).id;
  detailOpen.value = false;
  detail.value = null;
  pageData.value = emptyPage();
  ordersLoaded.value = false;
  archivedOrders.value = false;
  resetFilters();
}

function resetFilters() {
  Object.assign(filters, { orderNo: '', status: undefined, afterSales: '', from: '', until: '' });
}

async function run(task) {
  if (busy.value) return;
  busy.value = true;
  try {
    await task();
  } catch (failure) {
    if (['UNAUTHENTICATED', 'FORBIDDEN'].includes(failure.code)) clearOrders();
    showError(failure.message || '请求失败，请重试');
  } finally {
    busy.value = false;
  }
}

async function loadPage(page, query) {
  clearOrderSelection();
  const result = await call('orders.list', { ...query, page, ...(features.value.includes('orders.fulfillment') && { archived: archivedOrders.value }) });
  pageData.value = { ...result, query, page };
  ordersLoaded.value = true;
}

async function openAdmin() {
  const includeOrders = activeModule.value === 'orders';
  const session = await call('session', { includeOrders });
  features.value = Array.isArray(session?.features) ? session.features : [];
  authorized.value = true;
  if (!includeOrders) return;
  if (session?.initialOrders) {
    pageData.value = { ...session.initialOrders, query: {}, page: 1 };
    ordersLoaded.value = true;
  } else if (session?.initialOrdersError) {
    throw new Error(session.initialOrdersError);
  } else {
    await loadPage(1, {});
  }
}

onMounted(async () => {
  if (!app) return;
  await run(async () => {
    if (await getSession()) await openAdmin();
  });
  restoring.value = false;
});

function login() {
  return run(async () => {
    const username = credentials.username.trim();
    if (!username || !credentials.password) throw new Error('请输入账号和密码');
    try {
      const { error: loginError } = await app.auth.signInWithPassword({ username, password: credentials.password });
      if (loginError) throw new Error('登录失败，请检查账号和密码');
    } finally {
      credentials.password = '';
    }
    await openAdmin();
  });
}

function logout() {
  return run(async () => {
    clearOrders();
    const result = await app.auth.signOut();
    if (result?.error) throw new Error('退出请求失败，请重试');
  });
}

function showDetail(order) {
  return run(async () => {
    detail.value = await call('orders.detail', { orderNo: String(order.orderNo) });
    Object.assign(receipt, { amount: '', method: 'transfer', note: '', requestId: '' });
    Object.assign(refund, { amount: centsToYuan(detail.value.refundDueAmount), method: 'transfer', note: '', requestId: '' });
    detailOpen.value = true;
  });
}

function canConfirm(order) {
  return order?.orderNo != null && !order.archivedByMerchant && Number(order.orderStatus) === 10 &&
    ['待确认', '待商家确认'].includes(order.orderStatusName) && !order.merchantConfirmedAt;
}

function canArchive(order) {
  return order?.orderNo != null && !order.archivedByMerchant && [50, 80, 90].includes(Number(order.orderStatus)) &&
    order.returnRequest?.status !== 'pending' &&
    !(order.refundDueAmount > 0 || (order.refundDueAmount != null && order.unpaidAmount > 0));
}

function canCompleteOffline(order) {
  const status = Number(order?.orderStatus);
  return features.value.includes('orders.complete') && order?.paymentMethod === 'offline' &&
    !order.archivedByMerchant && !(order.refundDueAmount > 0) && order.returnRequest?.status !== 'pending' &&
    (status === 40 || (status === 10 && order.merchantConfirmedAt) ||
      (status === 90 && order.merchantDeliveredAt && order.unpaidAmount > 0));
}

function clearOrderSelection() {
  selectedOrders.value = [];
  ordersTable.value?.clearSelection();
}

watch(filters, clearOrderSelection);

async function removeSelectedOrders() {
  if (busy.value || archivedOrders.value || !batchOrderRemovalAvailable.value) return;
  const orderNos = [...new Set(selectedOrders.value.filter(canArchive).map(row => String(row.orderNo)))];
  if (!orderNos.length || orderNos.length > 20) return;
  return run(async () => {
    const accepted = await ElMessageBox.confirm(
      `确定批量删除（归档）${orderNos.length} 笔订单吗？客户仍可查询这些订单。`, '批量删除订单',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' },
    ).then(() => true, () => false);
    if (!accepted) return;
    clearOrderSelection();
    const { archived, failed } = await call('orders.removeBatch', { orderNos });
    if (failed.length) {
      const reasons = [...new Set(failed.map(({ message }) => message))].join('；');
      showError(`已归档 ${archived} 笔，${failed.length} 笔未归档或结果未确认。${reasons}`);
    } else {
      showSuccess(`已归档 ${archived} 笔订单`);
    }
    const { page, query } = pageData.value;
    await loadPage(page, query);
    if (!pageData.value.rows.length && page > 1) await loadPage(page - 1, query);
  });
}

function applyOrderUpdate(result) {
  const order = result?.order;
  if (!order || order.orderNo == null) return false;
  const row = pageData.value.rows.find(item => String(item.orderNo) === String(order.orderNo));
  if (!row || Number(row.orderStatus) !== Number(order.orderStatus)) return false;
  Object.assign(row, order);
  return true;
}

async function changeOrder(action, order) {
  const confirming = action === 'orders.confirm';
  if (!orderManagementAvailable.value || !(confirming ? canConfirm(order) : canArchive(order))) return;
  const orderNo = String(order.orderNo);
  const accepted = await ElMessageBox.confirm(
    confirming ? '确认后订单显示为待发货，付款状态保持原样。' : '归档后订单会移出商家列表，客户仍可查询。',
    confirming ? '确认接单' : '归档订单',
    { type: confirming ? 'info' : 'warning', confirmButtonText: '确认', cancelButtonText: '取消' },
  ).then(() => true, () => false);
  if (!accepted) return;
  return run(async () => {
    const result = await call(action, { orderNo });
    detailOpen.value = false;
    showSuccess(confirming ? '已确认接单，订单待发货' : '订单已归档');
    if (!applyOrderUpdate(result)) await loadPage(confirming ? pageData.value.page : 1, pageData.value.query);
  });
}

async function recordOfflineRefund() {
  if (busy.value || !canRefundOffline.value) return;
  const orderNo = String(detail.value.orderNo);
  const amount = yuanToCents(refund.amount);
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount > detail.value.refundDueAmount) {
    showError('请输入有效退款金额，且不能超过待退款金额');
    return;
  }
  const { method, note } = refund;
  const accepted = await ElMessageBox.confirm(`确认已在线下退给客户 ${money(amount)}？`, '登记线下退款', {
    type: 'warning', confirmButtonText: '确认登记', cancelButtonText: '返回',
  }).then(() => true, () => false);
  if (!accepted || busy.value || String(detail.value?.orderNo) !== orderNo) return;
  return run(async () => {
    refund.requestId ||= globalThis.crypto?.randomUUID?.() || `refund-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await call('orders.refundOffline', { orderNo, requestId: refund.requestId, amount, method, note });
    detail.value = await call('orders.detail', { orderNo });
    Object.assign(refund, { amount: centsToYuan(detail.value.refundDueAmount), method, note: '', requestId: '' });
    showSuccess('线下退款已登记');
    await loadPage(pageData.value.page, pageData.value.query);
  });
}

async function recordOfflineReceipt() {
  if (busy.value || !canReceiveOffline.value) return;
  const input = receipt.amount.trim();
  const [whole, fraction = ''] = input.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!/^\d+(\.\d{1,2})?$/.test(input) || !Number.isSafeInteger(amount) ||
      amount <= 0 || amount > detail.value.unpaidAmount) {
    return run(() => { throw new Error('请输入有效的实收金额，且不能超过待付金额'); });
  }
  const accepted = await ElMessageBox.confirm('确认登记实收 ' + money(amount) + '？', '线下收款', {
    type: 'warning', confirmButtonText: '登记', cancelButtonText: '返回',
  }).then(() => true, () => false);
  if (!accepted) return;
  return run(async () => {
    receipt.requestId ||= globalThis.crypto.randomUUID();
    await call('orders.receiveOffline', {
      orderNo: String(detail.value.orderNo), requestId: receipt.requestId,
      amount, method: receipt.method, note: receipt.note,
    });
    detailOpen.value = false;
    showSuccess('线下收款已登记');
    await loadPage(pageData.value.page, pageData.value.query);
  });
}

async function submitFulfillment(action, label, params = {}) {
  const orderNo = String(detail.value.orderNo);
  const options = { type: 'warning', confirmButtonText: '确认', cancelButtonText: '返回' };
  const accepted = await (['orders.cancel', 'orders.rejectCancel'].includes(action)
    ? ElMessageBox.prompt(action === 'orders.cancel' ? '取消后将释放这笔订单的锁定库存。' : '拒绝后订单继续履约。', label, {
      ...options, inputPlaceholder: '取消原因',
      inputValidator: value => Boolean(value?.trim()) && value.length <= 200 || '请输入 200 字以内的取消原因',
    }).then(({ value }) => ({ reason: value }))
    : ElMessageBox.confirm(
      action === 'orders.complete'
        ? '确认收款并完成此订单？完成后订单将变为最终状态「交易完成」。'
        : '确认执行「' + label + '」？',
      label,
      options,
    ).then(() => ({}))
  ).catch(reason => {
    if (['cancel', 'close'].includes(reason)) return null;
    throw reason;
  });
  if (!accepted) return;
  return run(async () => {
    const result = await call(action, { orderNo, ...params, ...accepted });
    detailOpen.value = false;
    showSuccess(action === 'orders.dispatch' ? '已开始送货，客户订单显示「送货中」' : label + '成功');
    if (!applyOrderUpdate(result)) await loadPage(pageData.value.page, pageData.value.query);
  });
}

function toggleArchived() {
  return run(async () => {
    archivedOrders.value = !archivedOrders.value;
    pageData.value = emptyPage();
    resetFilters();
    await loadPage(1, {});
  });
}

function changePage(offset) {
  return run(() => loadPage(pageData.value.page + offset, pageData.value.query));
}
</script>

<template>
  <el-config-provider :locale="zhCn">
    <el-container class="shell">
      <el-header class="masthead">
        <strong>德米批发 · 商家后台</strong>
        <el-button v-if="authorized" plain :disabled="busy" @click="logout">退出登录</el-button>
      </el-header>
      <el-container :class="{ 'admin-body': authorized }">
        <AdminSidebar v-if="authorized" :items="navigation" :active="activeModule" :busy="busy"
          @select="selectModule" @configure="configureNavigation" />
      <el-main class="content">
        <el-alert v-if="!app" title="请先配置 CloudBase Publishable Key" type="warning" show-icon :closable="false" />
        <p v-else-if="restoring" role="status">正在验证登录…</p>
        <el-card v-else-if="!authorized" class="login-card" shadow="never">
          <h1>商家登录</h1>
          <el-form label-position="top" :disabled="busy" @submit.prevent="login">
            <el-form-item label="账号">
              <el-input v-model="credentials.username" autocomplete="username" />
            </el-form-item>
            <el-form-item label="密码">
              <el-input v-model="credentials.password" type="password" show-password autocomplete="current-password" />
            </el-form-item>
            <el-button class="login-button" type="primary" native-type="submit" :loading="busy">登录</el-button>
          </el-form>
        </el-card>
        <el-alert v-else-if="moduleUnavailable" title="此页面需要更新云端管理服务" type="warning" show-icon
          :closable="false" description="当前仍可查询订单和商品。云函数更新后，刷新网页即可使用此页面。" />
        <KeepAlive v-else>
          <GoodsPanel v-if="activeModule === 'goods'" :call="call" :run="run" :busy="busy" :money="money"
            :read-public="(query, page) => readPublicGoods(app, query, page)"
            :batch-removal-available="features.includes('goods.removeBatch')"
            :stores-available="features.includes('stores.list')"
            :manage="features.includes('goods.manage')" :archive-available="features.includes('goods.archive')" :detail-available="features.includes('goods.detail')" :name-search-available="features.includes('goods.searchByTitle')" :search-aliases-available="features.includes('goods.searchAliases')" />
          <CategoriesPanel v-else-if="activeModule === 'categories'" :call="call" :run="run" :busy="busy" :manage="features.includes('categories.manage')"
            :batch-removal-available="features.includes('categories.deleteBatch')"
            :edit-available="features.includes('categories.list')" :read-public="() => readPublicCategories(app)" />
          <StoresPanel v-else-if="activeModule === 'stores'" :call="call" :run="run" :busy="busy" />
          <PricingRoles v-else-if="activeModule === 'customers'" :call="call" :busy="busy" />
          <SettingsPanel v-else-if="activeModule === 'settings'" :call="call" :run="run" :busy="busy"
            :expanded="features.includes('settings.expanded')" :home-default-tab="features.includes('settings.homeDefaultTab')" :read-public="key => readPublicSettings(app, key)" />
        </KeepAlive>
        <section v-if="authorized && !restoring && activeModule === 'orders'">
          <div class="page-heading">
            <h1>订单管理</h1>
            <el-button v-if="batchOrderRemovalAvailable && !archivedOrders" type="danger" plain
              :disabled="busy || !selectedOrders.length" @click="removeSelectedOrders">
              批量删除{{ selectedOrders.length ? `（${selectedOrders.length}）` : '' }}
            </el-button>
            <el-button v-if="features.includes('orders.fulfillment')" :disabled="busy" @click="toggleArchived">
              {{ archivedOrders ? '返回正常订单' : '查看已归档' }}
            </el-button>
          </div>
          <el-alert v-if="!orderManagementAvailable" class="notice" type="info" :closable="false"
            title="确认接单和归档将在管理云函数更新后开放。" />
          <el-card class="filter-card" shadow="never">
            <el-form label-position="top" class="filters" :disabled="busy"
              @submit.prevent="run(() => loadPage(1, filtersFrom(filters)))">
              <el-form-item label="订单号"><el-input v-model="filters.orderNo" :maxlength="128" clearable /></el-form-item>
              <el-form-item label="订单状态">
                <el-select v-model="filters.status" clearable :value-on-clear="null" placeholder="全部">
                  <el-option v-for="option in statusOptions" :key="option.value" :value="option.value" :label="option.label" />
                </el-select>
              </el-form-item>
              <el-form-item v-if="features.includes('orders.afterSalesFilter')" label="售后状态">
                <el-select v-model="filters.afterSales" clearable placeholder="全部">
                  <el-option value="pendingReturn" label="退货待审核" />
                  <el-option value="refundDue" label="待线下退款" />
                </el-select>
              </el-form-item>
              <el-form-item label="起始日期">
                <el-date-picker v-model="filters.from" type="date" value-format="YYYY-MM-DD" />
              </el-form-item>
              <el-form-item label="结束日期">
                <el-date-picker v-model="filters.until" type="date" value-format="YYYY-MM-DD" />
              </el-form-item>
              <el-button type="primary" native-type="submit">查询</el-button>
              <el-button :disabled="busy" @click="run(() => { resetFilters(); return loadPage(1, {}); })">重置</el-button>
            </el-form>
          </el-card>
          <el-table ref="ordersTable" v-loading="busy" :data="pageData.rows" empty-text="没有符合条件的订单" stripe
            @selection-change="selectedOrders = $event">
            <el-table-column v-if="batchOrderRemovalAvailable && !archivedOrders" type="selection" width="48" :selectable="canArchive" />
            <el-table-column label="订单号" prop="orderNo" min-width="155" />
            <el-table-column label="下单时间（北京时间）" min-width="178">
              <template #default="{ row }">{{ displayDate(row.createTime) }}</template>
            </el-table-column>
            <el-table-column label="订单状态" min-width="105">
              <template #default="{ row }">
                <div style="display: flex; flex-direction: column; gap: 4px; align-items: flex-start;">
                  <el-tag :type="statusFor(row)?.type || 'info'">
                    {{ fulfillmentStatusName(row) }}
                  </el-tag>
                  <el-tag v-if="isEtaOverdue(row.estimatedDeliveryTime, row.orderStatus)" type="warning" size="small">
                    已过预计时间
                  </el-tag>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="售后状态" min-width="135">
              <template #default="{ row }">
                <div style="display: flex; flex-wrap: wrap; gap: 4px; align-items: center;">
                  <el-tag v-if="isPartiallyReturned(row)" type="warning" size="small">部分退货</el-tag>
                  <el-tag v-else-if="Number(row.orderStatus) === 90" type="danger" size="small">已退货</el-tag>
                  <el-tag v-if="row.returnRequest?.status === 'pending'" type="warning" size="small">
                    退货申请待处理
                  </el-tag>
                  <el-tag v-if="row.refundDueAmount > 0" type="danger" size="small">
                    待线下退款 {{ money(row.refundDueAmount) }}
                  </el-tag>
                  <span
                    v-if="!isPartiallyReturned(row) && Number(row.orderStatus) !== 90 && row.returnRequest?.status !== 'pending' && !(row.refundDueAmount > 0)"
                    style="color: #909399;"
                  >—</span>
                </div>
              </template>
            </el-table-column>
            <el-table-column label="应付" min-width="90" align="right">
              <template #default="{ row }">{{ money(row.paymentAmount ?? row.totalAmount) }}</template>
            </el-table-column>
            <el-table-column label="付款状态" min-width="94">
              <template #default="{ row }">
                <span :style="{ color: paymentStatusColor(row), fontWeight: 500 }">
                  {{ paymentStatus(row) }}
                </span>
              </template>
            </el-table-column>
            <el-table-column label="已付" min-width="96" align="right">
              <template #default="{ row }">
                <div>{{ money(row.paidAmount) }}</div>
                <div v-if="Number(row.refundedAmount) > 0" style="font-size: 12px; color: #909399; line-height: 1.3;">
                  已退 {{ money(row.refundedAmount) }}
                </div>
              </template>
            </el-table-column>
            <el-table-column label="待付" min-width="90" align="right">
              <template #default="{ row }">{{ money(row.unpaidAmount) }}</template>
            </el-table-column>
            <el-table-column label="操作" :width="orderManagementAvailable ? 200 : 80" fixed="right" align="center">
              <template #default="{ row }">
                <el-button link type="primary" :disabled="busy || row.orderNo == null" @click="showDetail(row)">查看</el-button>
                <el-button v-if="features.includes('orders.cancelReview') && row.cancelRequest?.status === 'pending'"
                  link type="warning" :disabled="busy" @click="showDetail(row)">处理取消申请</el-button>
                <el-button v-else-if="features.includes('orders.returnReview') && row.returnRequest?.status === 'pending'"
                  link type="warning" :disabled="busy" @click="showDetail(row)">审核退货</el-button>
                <el-button v-else-if="canCompleteOffline(row)"
                  link type="success" :disabled="busy" @click="openCompleteDialog(row)">确认收款交货</el-button>
                <el-button v-if="orderManagementAvailable && canConfirm(row)" link type="primary"
                  :disabled="busy" @click="openConfirmDialog(row)">确认接单</el-button>
                <el-button v-if="orderManagementAvailable && canArchive(row)" link type="danger"
                  :disabled="busy" @click="changeOrder('orders.remove', row)">删除</el-button>
              </template>
            </el-table-column>
          </el-table>
          <nav class="pages" aria-label="订单分页">
            <el-button :disabled="busy || pageData.page <= 1" @click="changePage(-1)">上一页</el-button>
            <span>第 {{ pageData.page }} 页</span>
            <el-button :disabled="busy || !pageData.hasNext || pageData.page >= 10000" @click="changePage(1)">下一页</el-button>
          </nav>
          <el-dialog v-model="detailOpen" title="订单详情" width="min(720px, 94vw)" @closed="!detailOpen && (detail = null)">
            <el-descriptions :column="1" border class="order-fields">
              <el-descriptions-item v-for="[label, value, hint] in detailFields" :key="label" :label="label">
                {{ value == null || value === '' ? '—' : value }}
                <span v-if="hint" style="margin-left: 6px; font-size: 12px; color: #909399;">{{ hint }}</span>
              </el-descriptions-item>
            </el-descriptions>
            <el-table :data="detail?.items || []" size="small" empty-text="没有商品明细">
              <el-table-column label="商品" min-width="140">
                <template #default="{ row }">{{ row.goodsName || row.skuId || '—' }}</template>
              </el-table-column>
              <el-table-column label="规格" min-width="120">
                <template #default="{ row }">{{ specifications(row) }}</template>
              </el-table-column>
              <el-table-column label="成交单价" min-width="95" align="right">
                <template #default="{ row }">{{ money(row.actualPrice) }}</template>
              </el-table-column>
              <el-table-column label="数量" prop="buyQuantity" width="68" align="right" />
              <el-table-column label="已退" width="64" align="right">
                <template #default="{ row }">{{ row.returnedQuantity || 0 }}</template>
              </el-table-column>
              <el-table-column label="单件积分" width="84" align="right">
                <template #default="{ row }">{{ row.unitPoints || 0 }}</template>
              </el-table-column>
            </el-table>
            <div v-if="detail?.returnRecords?.length" class="notice">
              <strong>退货记录（共 {{ detail.returnRecords.length }} 次）</strong>
              <el-table :data="detail.returnRecords" size="small" class="notice">
                <el-table-column label="退货时间" min-width="145">
                  <template #default="{ row }">{{ displayDate(row.returnedAt) }}</template>
                </el-table-column>
                <el-table-column label="退货金额" width="95" align="right">
                  <template #default="{ row }">{{ money(row.returnAmount) }}</template>
                </el-table-column>
                <el-table-column label="商品及数量" min-width="140">
                  <template #default="{ row }">{{ formatReturnRequestItems(row) || '—' }}</template>
                </el-table-column>
                <el-table-column label="扣回积分" width="85" align="right">
                  <template #default="{ row }">{{ row.clawbackPoints ? `-${row.clawbackPoints}` : '0' }}</template>
                </el-table-column>
                <el-table-column label="库存处理" width="105" align="center">
                  <template #default="{ row }">{{ row.beforeDelivery ? '释放锁定' : (row.restock ? '已回补' : '未回补') }}</template>
                </el-table-column>
                <el-table-column label="原因" prop="reason" min-width="120" />
              </el-table>
            </div>
            <CustomerPricing v-if="detail?.orderNo != null && features.includes('customers.pricing')"
              :key="String(detail.orderNo)" :order-no="String(detail.orderNo)" :call="call" :busy="busy" />
            <el-alert v-if="detail?.cancelRequest?.status === 'pending'" class="notice" type="warning" :closable="false"
              title="客户申请取消订单" :description="detail.cancelRequest.reason" />
            <div v-if="detail?.returnRequest?.status === 'pending'" class="notice">
              <strong>退货申请</strong>
              <el-table :data="[detail.returnRequest]" size="small" class="notice">
                <el-table-column label="申请商品及数量" min-width="180">
                  <template #default="{ row }">{{ formatReturnRequestItems(row) || '—' }}</template>
                </el-table-column>
                <el-table-column label="申请商品金额" min-width="110">
                  <template #default>{{ returnRequestAmounts ? money(returnRequestAmounts.amount) : '待核对' }}</template>
                </el-table-column>
                <el-table-column label="预计待线下退款" min-width="125">
                  <template #default>{{ returnRequestAmounts?.refund != null ? money(returnRequestAmounts.refund) : '待核对' }}</template>
                </el-table-column>
                <el-table-column label="申请原因" prop="reason" min-width="120" />
                <el-table-column label="状态" width="90"><el-tag type="warning" size="small">待处理</el-tag></el-table-column>
                <el-table-column label="操作" width="180" fixed="right">
                  <template #default>
                    <template v-if="canFulfill && features.includes('orders.returnReview')">
                      <el-button link type="primary" :disabled="busy" @click="openReturnDialog(detail.returnRequest)">同意退货</el-button>
                      <el-button link type="danger" :disabled="busy" @click="rejectReturnRequest">驳回</el-button>
                    </template>
                  </template>
                </el-table-column>
              </el-table>
              <p class="pricing-hint">预计按全部申请商品计算，实际退款以办理结果和线下收付款为准。</p>
            </div>
            <el-alert v-else-if="detail?.returnRequest?.status === 'rejected'" class="notice" type="info" :closable="false"
              title="上次退货申请已驳回"
              :description="detail.returnRequest.reviewReason || '—'" />
            <div v-if="detail?.refundRecords?.length" class="notice">
              <strong>线下退款记录</strong>
              <el-table :data="detail.refundRecords" size="small">
                <el-table-column label="登记时间" min-width="145">
                  <template #default="{ row }">{{ displayDate(row.refundedAt) }}</template>
                </el-table-column>
                <el-table-column label="退款金额" width="95" align="right">
                  <template #default="{ row }">{{ money(row.amount) }}</template>
                </el-table-column>
                <el-table-column label="方式" width="80">
                  <template #default="{ row }">{{ refundMethods[row.method] }}</template>
                </el-table-column>
                <el-table-column label="备注" prop="note" min-width="100" />
              </el-table>
            </div>
            <el-form v-if="canRefundOffline" label-position="top" class="filters" :disabled="busy"
              @submit.prevent="recordOfflineRefund">
              <el-form-item label="实际已退款金额（元）"><el-input v-model="refund.amount" inputmode="decimal" /></el-form-item>
              <el-form-item label="退款方式">
                <el-select v-model="refund.method">
                  <el-option v-for="(label, value) in refundMethods" :key="value" :value="value" :label="label" />
                </el-select>
              </el-form-item>
              <el-form-item label="退款备注"><el-input v-model="refund.note" maxlength="200" /></el-form-item>
              <el-button type="primary" native-type="submit" :loading="busy">登记线下退款</el-button>
            </el-form>
            <el-form v-if="canReceiveOffline" label-position="top" class="filters" :disabled="busy"
              @submit.prevent="recordOfflineReceipt">
              <el-form-item label="实收金额（元）"><el-input v-model="receipt.amount" inputmode="decimal" /></el-form-item>
              <el-form-item label="收款方式">
                <el-select v-model="receipt.method">
                  <el-option value="transfer" label="转账" />
                  <el-option value="cash" label="现金" />
                  <el-option value="other" label="其他线下方式" />
                </el-select>
              </el-form-item>
              <el-form-item label="凭证号或备注"><el-input v-model="receipt.note" maxlength="200" /></el-form-item>
              <el-button type="primary" native-type="submit" :loading="busy">登记线下收款</el-button>
            </el-form>
            <template v-if="detail && orderManagementAvailable" #footer>
              <el-button v-if="detail.archivedByMerchant && features.includes('orders.fulfillment')" :disabled="busy"
                @click="submitFulfillment('orders.restore', '恢复订单')">恢复订单</el-button>
              <template v-if="canFulfill && features.includes('orders.cancelReview') && detail.cancelRequest?.status === 'pending'">
                <el-button type="danger" :disabled="busy"
                  @click="submitFulfillment('orders.approveCancel', '同意取消', { requestedAt: detail.cancelRequest.requestedAt })">同意取消</el-button>
                <el-button :disabled="busy"
                  @click="submitFulfillment('orders.rejectCancel', '拒绝取消', { requestedAt: detail.cancelRequest.requestedAt })">拒绝取消</el-button>
              </template>
              <el-button v-if="canFulfill && features.includes('orders.updateEta') && [10, 40].includes(Number(detail.orderStatus)) && detail.cancelRequest?.status !== 'pending'"
                :disabled="busy" @click="promptUpdateEta">修改送达时间</el-button>
              <el-button v-if="canFulfill && Number(detail.orderStatus) === 10 && detail.payStatus === 0 && detail.paidAmount === 0 && detail.cancelRequest?.status !== 'pending'"
                type="danger" plain :disabled="busy" @click="submitFulfillment('orders.cancel', '取消订单')">取消订单</el-button>
              <el-button v-if="canFulfill && canCompleteOffline(detail)"
                type="success" :disabled="busy" @click="openCompleteDialog(detail)">确认收款交货</el-button>
              <el-button v-if="canReturnOrder && detail.returnRequest?.status !== 'pending'" type="warning" :disabled="busy" @click="openReturnDialog()">直接退货</el-button>
              <el-button v-if="canConfirm(detail)" type="primary" :disabled="busy"
                @click="openConfirmDialog(detail)">确认接单</el-button>
              <el-button v-if="canArchive(detail)" type="danger" plain :disabled="busy"
                @click="changeOrder('orders.remove', detail)">删除（归档）</el-button>
            </template>
          </el-dialog>
          <el-dialog v-model="confirmDialog.open" title="确认接单（接单后进入「送货中」）" width="min(460px, 92vw)">
            <el-form label-position="top">
              <el-form-item :label="confirmDialog.order?.deliveryType === 'pickup' ? '预计可自提时间（选填）' : '预计送达时间（选填）'">
                <el-input v-model="confirmDialog.eta" maxlength="60" placeholder="如：今天下午 16:00 前" />
              </el-form-item>
              <div style="display: flex; flex-wrap: wrap; gap: 8px; margin-top: -6px;">
                <el-button v-for="preset in etaPresets" :key="preset" size="small" @click="applyEtaPreset(preset)">{{ preset }}</el-button>
              </div>
            </el-form>
            <template #footer>
              <el-button :disabled="busy" @click="confirmDialog.open = false">取消</el-button>
              <el-button type="primary" :loading="busy" @click="submitConfirmOrder">确认接单并开始送货</el-button>
            </template>
          </el-dialog>
          <el-dialog v-model="completeDialog.open" title="确认收款交货" width="min(440px, 92vw)">
            <p v-if="Number(completeDialog.order?.orderStatus) === 90" class="pricing-hint" style="margin-bottom: 12px;">
              确认结清该已退货订单的剩余待付金额（如运费）。
            </p>
            <p v-else-if="completeDialog.order?.refundDueAmount != null" class="pricing-hint" style="margin-bottom: 12px;">
              退货后需按当前结余应收全额结清，不支持抹零；确认后将完成交货并结清订单。
            </p>
            <p v-else class="pricing-hint" style="margin-bottom: 12px;">确认后将一次性完成：扣减锁定库存、登记线下收款、订单变为「订单完成」并发放积分。</p>
            <el-form label-position="top">
              <el-form-item :label="completeDialog.order?.refundDueAmount != null ? '实收金额（元，按退货后应收全额结清）' : '实收金额（元，默认全额应收，支持抹零修改）'">
                <el-input v-model="completeDialog.amount" inputmode="decimal" :disabled="completeDialog.order?.refundDueAmount != null" />
              </el-form-item>
            </el-form>
            <template #footer>
              <el-button :disabled="busy" @click="completeDialog.open = false">返回</el-button>
              <el-button type="success" :loading="busy" @click="submitCompleteOrder">确认收款交货</el-button>
            </template>
          </el-dialog>
          <el-dialog v-model="returnDialog.open" :title="returnDialog.requestedAt !== undefined ? '审核退货申请' : '直接退货'" width="min(700px, 94vw)">
            <div class="pricing-section-head">
              <span>选择各商品本次退货数量（可分次部分退货）</span>
              <el-button size="small" @click="fillAllReturnQty">
                {{ returnDialog.requestedAt !== undefined ? '填满申请数量' : '填满可退数量' }}
              </el-button>
            </div>
            <el-table :data="returnDialog.lines" size="small" class="notice">
              <el-table-column label="商品" prop="goodsName" min-width="140" />
              <el-table-column label="规格" prop="specs" min-width="100" />
              <el-table-column label="已购/已退" width="90" align="center">
                <template #default="{ row }">{{ row.bought }} / {{ row.returned }}</template>
              </el-table-column>
              <el-table-column label="单件积分" width="80" align="right">
                <template #default="{ row }">{{ row.unitPoints }}</template>
              </el-table-column>
              <el-table-column label="本次退货数量" width="140" align="center">
                <template #default="{ row }">
                  <el-input-number v-model="row.quantity" :min="0" :max="row.maxQty" :step="1" size="small" />
                </template>
              </el-table-column>
            </el-table>
            <el-form label-position="top" class="notice">
              <el-form-item label="退货原因（选填）">
                <el-input v-model="returnDialog.reason" maxlength="200" placeholder="如：客户退回破损/多发货物" />
              </el-form-item>
              <el-form-item>
                <span v-if="returnBeforeDelivery">交货前退货会自动释放对应的锁定库存</span>
                <el-checkbox v-else v-model="returnDialog.restock">退货商品回补库存（完好可二次销售时勾选）</el-checkbox>
              </el-form-item>
              <el-form-item v-if="canRefundFreight">
                <el-checkbox v-model="returnDialog.refundFreight">
                  同时退还运费（{{ money(detail.freightFee) }}）
                </el-checkbox>
              </el-form-item>
            </el-form>
            <p class="pricing-hint">
              本次预计退货 {{ returnPreview.count }} 件，退货金额 {{ money(returnPreview.amount) }}<template v-if="canRefundFreight && returnDialog.refundFreight">（含退运费 {{ money(detail.freightFee) }}）</template>，扣回积分 {{ returnPreview.points }} 分。
            </p>
            <template #footer>
              <el-button :disabled="busy" @click="returnDialog.open = false">取消</el-button>
              <el-button type="danger" :loading="busy" :disabled="returnPreview.count <= 0" @click="submitPartialReturn">确认退货</el-button>
            </template>
          </el-dialog>
        </section>
      </el-main>
      </el-container>
    </el-container>
  </el-config-provider>
</template>
