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

const accessKey = import.meta.env.VITE_PUBLISHABLE_KEY;
const app = accessKey ? cloudbase.init({
  env: import.meta.env.VITE_CLOUDBASE_ENV || 'content-caterpillar-d0bmec1b4989', region: 'ap-shanghai', accessKey,
  auth: { detectSessionInUrl: false },
}) : null;
const statusOptions = [
  { value: 5, label: '待付款', type: 'warning' },
  { value: 10, label: '待确认／待发货', type: 'primary' },
  { value: 40, label: '送货中／待结算', type: 'primary' },
  { value: 50, label: '已完成', type: 'success' },
  { value: 80, label: '已取消', type: 'info' },
  { value: 90, label: '已退货', type: 'danger' },
];
const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const dates = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' });
const paymentStatuses = ['未付款', '部分付款', '已付清', '部分退款', '全额退款'];

function paymentStatus(order) {
  return order.payStatus == null ? '—' : paymentStatuses[order.payStatus] ?? '—';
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
    from: values.from ? midnight(values.from) : undefined,
    until: values.until ? midnight(values.until) + 86400000 : undefined,
  };
}

const credentials = reactive({ username: '', password: '' });
const filters = reactive({ orderNo: '', status: undefined, from: '', until: '' });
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
const returnDialog = reactive({
  open: false,
  reason: '',
  restock: false,
  requestId: '',
  lines: [],
});
const canReturnOrder = computed(() => {
  const order = detail.value;
  if (!order || !features.value.includes('orders.return') || order.archivedByMerchant || order.paymentMethod !== 'offline') return false;
  const status = Number(order.orderStatus);
  if (!(status === 50 || (status === 40 && order.merchantDeliveredAt))) return false;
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
function openReturnDialog() {
  const order = detail.value;
  if (!order) return;
  returnDialog.reason = '';
  returnDialog.restock = false;
  returnDialog.requestId = globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `ret-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  returnDialog.lines = (order.items || [])
    .map((item) => {
      const bought = Number(item.buyQuantity) || 0;
      const returned = Number(item.returnedQuantity) || 0;
      const maxQty = Math.max(0, bought - returned);
      return {
        itemId: String(item.id ?? item.skuId),
        spuId: String(item.spuId ?? ''),
        skuId: String(item.skuId ?? ''),
        goodsName: item.goodsName || item.skuId || '—',
        specs: specifications(item),
        actualPrice: Number(item.actualPrice) || 0,
        unitPoints: Number(item.unitPoints) || 0,
        bought,
        returned,
        maxQty,
        quantity: 0,
      };
    })
    .filter((line) => line.maxQty > 0);
  returnDialog.open = true;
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
  const msg = `确认退货 ${preview.count} 件（退货金额 ${money(preview.amount)}）？` +
    (preview.points > 0 ? `将从客户账户扣回 ${preview.points} 积分（不足时按负数计）。` : '本单尚未发放积分，本次扣回 0 积分。');
  const accepted = await ElMessageBox.confirm(msg, '确认直接退货', {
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
    });
    returnDialog.open = false;
    detailOpen.value = false;
    showSuccess(res?.allReturned ? '订单已全部退货' : '部分退货已生效');
    await loadPage(pageData.value.page, pageData.value.query);
  });
}
const detailOpen = ref(false);
const archivedOrders = ref(false);
const receipt = reactive({ amount: '', method: 'transfer', note: '', requestId: '' });
const canReceiveOffline = computed(() => features.value.includes('orders.receiveOffline') &&
  detail.value?.paymentMethod === 'offline' && detail.value.merchantDeliveredAt &&
  !detail.value.archivedByMerchant && Number(detail.value.orderStatus) === 40 && detail.value.unpaidAmount > 0);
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
    ['订单号', order.orderNo], ['订单状态', order.orderStatusName || statusFor(order)?.label || order.orderStatus],
    ['付款方式', paymentMethod(order)], ['付款状态', paymentStatus(order)],
    ['应付', money(order.paymentAmount ?? order.totalAmount)], ['已付', money(order.paidAmount)],
    ['待付', money(order.unpaidAmount)],
    ...(order.returnedAmount ? [['累计退货金额', money(order.returnedAmount)]] : []),
    ['订单积分', pointsSummary],
    ['收货信息', contact], ['配送方式／物流公司', address.logisticsCompanyName || address.logisticsCompany], ['物流单号', address.logisticsNo], ['备注', order.remark],
  ];
});

function statusFor(order) {
  return statusOptions.find(({ value }) => value === Number(order.orderStatus));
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
  Object.assign(filters, { orderNo: '', status: undefined, from: '', until: '' });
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
    detailOpen.value = true;
  });
}

function canConfirm(order) {
  return order?.orderNo != null && !order.archivedByMerchant && Number(order.orderStatus) === 10 &&
    order.orderStatusName === '待商家确认' && !order.merchantConfirmedAt;
}

function canArchive(order) {
  return order?.orderNo != null && !order.archivedByMerchant && [50, 80, 90].includes(Number(order.orderStatus));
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
            <el-table-column label="订单状态" min-width="110">
              <template #default="{ row }">
                <el-tag :type="statusFor(row)?.type || 'info'">
                  {{ row.orderStatusName || statusFor(row)?.label || row.orderStatus || '—' }}
                </el-tag>
              </template>
            </el-table-column>
            <el-table-column label="应付" min-width="90" align="right">
              <template #default="{ row }">{{ money(row.paymentAmount ?? row.totalAmount) }}</template>
            </el-table-column>
            <el-table-column label="付款状态" min-width="94">
              <template #default="{ row }">{{ paymentStatus(row) }}</template>
            </el-table-column>
            <el-table-column label="已付" min-width="90" align="right">
              <template #default="{ row }">{{ money(row.paidAmount) }}</template>
            </el-table-column>
            <el-table-column label="待付" min-width="90" align="right">
              <template #default="{ row }">{{ money(row.unpaidAmount) }}</template>
            </el-table-column>
            <el-table-column label="操作" :width="orderManagementAvailable ? 200 : 80" fixed="right" align="center">
              <template #default="{ row }">
                <el-button link type="primary" :disabled="busy || row.orderNo == null" @click="showDetail(row)">查看</el-button>
                <el-button v-if="features.includes('orders.cancelReview') && row.cancelRequest?.status === 'pending'"
                  link type="warning" :disabled="busy" @click="showDetail(row)">处理取消申请</el-button>
                <el-button v-else-if="features.includes('orders.cancelReview') && Number(row.orderStatus) === 10 && row.merchantConfirmedAt"
                  link type="primary" :disabled="busy" @click="showDetail(row)">{{ row.merchantPreparedAt ? '开始送货' : '完成配货' }}</el-button>
                <el-button v-else-if="features.includes('orders.complete') && Number(row.orderStatus) === 40 && row.merchantDeliveredAt && row.paymentMethod === 'offline'"
                  link type="success" :disabled="busy" @click="showDetail(row)">确认完成</el-button>
                <el-button v-if="orderManagementAvailable && canConfirm(row)" link type="primary"
                  :disabled="busy" @click="changeOrder('orders.confirm', row)">确认接单</el-button>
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
              <el-descriptions-item v-for="[label, value] in detailFields" :key="label" :label="label">
                {{ value == null || value === '' ? '—' : value }}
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
                <el-table-column label="扣回积分" width="85" align="right">
                  <template #default="{ row }">{{ row.clawbackPoints ? `-${row.clawbackPoints}` : '0' }}</template>
                </el-table-column>
                <el-table-column label="回补库存" width="80" align="center">
                  <template #default="{ row }">{{ row.restock ? '是' : '否' }}</template>
                </el-table-column>
                <el-table-column label="原因" prop="reason" min-width="120" />
              </el-table>
            </div>
            <CustomerPricing v-if="detail?.orderNo != null && features.includes('customers.pricing')"
              :key="String(detail.orderNo)" :order-no="String(detail.orderNo)" :call="call" :busy="busy" />
            <el-alert v-if="detail?.cancelRequest?.status === 'pending'" class="notice" type="warning" :closable="false"
              title="客户申请取消订单" :description="detail.cancelRequest.reason" />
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
              <el-button v-if="canFulfill && features.includes('orders.cancelReview') && Number(detail.orderStatus) === 10 && detail.merchantPreparedAt && detail.cancelRequest?.status !== 'pending'"
                type="primary" :disabled="busy" @click="submitFulfillment('orders.dispatch', '开始送货')">开始送货</el-button>
              <el-button v-if="canFulfill && Number(detail.orderStatus) === 10 && detail.merchantConfirmedAt && !detail.merchantPreparedAt && detail.cancelRequest?.status !== 'pending'"
                :disabled="busy" @click="submitFulfillment('orders.prepare', '完成配货')">完成配货</el-button>
              <el-button v-if="canFulfill && Number(detail.orderStatus) === 10 && detail.payStatus === 0 && detail.paidAmount === 0 && detail.cancelRequest?.status !== 'pending'"
                type="danger" plain :disabled="busy" @click="submitFulfillment('orders.cancel', '取消订单')">取消订单</el-button>
              <el-button v-if="canFulfill && Number(detail.orderStatus) === 40 && detail.merchantDispatchedAt && !detail.merchantDeliveredAt"
                type="primary" :disabled="busy" @click="submitFulfillment('orders.deliver', '确认交货')">确认交货</el-button>
              <el-button v-if="canFulfill && features.includes('orders.complete') && Number(detail.orderStatus) === 40 && detail.merchantDeliveredAt"
                type="success" :disabled="busy" @click="submitFulfillment('orders.complete', '确认完成')">确认完成</el-button>
              <el-button v-if="canReturnOrder" type="warning" :disabled="busy" @click="openReturnDialog">直接退货</el-button>
              <el-button v-if="canConfirm(detail)" type="primary" :disabled="busy"
                @click="changeOrder('orders.confirm', detail)">确认接单</el-button>
              <el-button v-if="canArchive(detail)" type="danger" plain :disabled="busy"
                @click="changeOrder('orders.remove', detail)">删除（归档）</el-button>
            </template>
          </el-dialog>
          <el-dialog v-model="returnDialog.open" title="订单退货（无需客户同意，立即生效）" width="min(700px, 94vw)">
            <div class="pricing-section-head">
              <span>选择各商品本次退货数量（可分次部分退货）</span>
              <el-button size="small" @click="fillAllReturnQty">一键全退剩余商品</el-button>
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
                <el-checkbox v-model="returnDialog.restock">退货商品回补库存（完好可二次销售时勾选）</el-checkbox>
              </el-form-item>
            </el-form>
            <p class="pricing-hint">
              本次预计退货 {{ returnPreview.count }} 件，退货金额 {{ money(returnPreview.amount) }}，扣回积分 {{ returnPreview.points }} 分。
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
