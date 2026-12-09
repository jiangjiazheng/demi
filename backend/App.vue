<script setup>
import { computed, onMounted, reactive, ref } from 'vue';
import cloudbase from '@cloudbase/js-sdk';
import zhCn from 'element-plus/es/locale/lang/zh-cn';
import GoodsPanel from './GoodsPanel.vue';
import CategoriesPanel from './CategoriesPanel.vue';
import SettingsPanel from './SettingsPanel.vue';
import AdminSidebar from './AdminSidebar.vue';
import { loadNavigation } from './navigation';

const accessKey = import.meta.env.VITE_PUBLISHABLE_KEY;
const app = accessKey ? cloudbase.init({
  env: 'quixotic-lemming-d9e3ynpf934570b', region: 'ap-shanghai', accessKey,
  auth: { detectSessionInUrl: false },
}) : null;
const statusOptions = [
  { value: 5, label: '待付款', type: 'warning' },
  { value: 10, label: '待商家确认', type: 'primary' },
  { value: 40, label: '待收货', type: 'primary' },
  { value: 50, label: '已完成', type: 'success' },
  { value: 80, label: '已取消', type: 'info' },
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
const error = ref('');
const pageData = ref(emptyPage());
const detail = ref(null);
const detailOpen = ref(false);
const navigation = ref(loadNavigation());
const activeModule = ref(navigation.value.find(({ visible }) => visible).id);
const moduleRequires = { categories: 'categories.list', settings: 'settings.get' };
const moduleUnavailable = computed(() => {
  const required = moduleRequires[activeModule.value];
  return required && !features.value.includes(required);
});

function selectModule(id) {
  error.value = '';
  activeModule.value = id;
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
  return [
    ['订单号', order.orderNo], ['订单状态', order.orderStatusName || statusFor(order)?.label || order.orderStatus],
    ['付款方式', paymentMethod(order)], ['付款状态', paymentStatus(order)],
    ['应付', money(order.paymentAmount ?? order.totalAmount)], ['已付', money(order.paidAmount)],
    ['待付', money(order.unpaidAmount)], ['收货信息', contact], ['物流单号', address.logisticsNo], ['备注', order.remark],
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
  authorized.value = false;
  features.value = [];
  activeModule.value = navigation.value.find(({ visible }) => visible).id;
  detailOpen.value = false;
  detail.value = null;
  pageData.value = emptyPage();
  resetFilters();
}

function resetFilters() {
  Object.assign(filters, { orderNo: '', status: undefined, from: '', until: '' });
}

async function run(task) {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    await task();
  } catch (failure) {
    if (['UNAUTHENTICATED', 'FORBIDDEN'].includes(failure.code)) clearOrders();
    error.value = failure.message || '请求失败，请重试';
  } finally {
    busy.value = false;
  }
}

async function loadPage(page, query) {
  const result = await call('orders.list', { ...query, page });
  pageData.value = { ...result, query, page };
}

async function openOrders() {
  const session = await call('session');
  features.value = Array.isArray(session?.features) ? session.features : [];
  authorized.value = true;
  await loadPage(1, {});
}

onMounted(async () => {
  if (!app) return;
  await run(async () => {
    if (await getSession()) await openOrders();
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
    await openOrders();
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
    detailOpen.value = true;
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
        <el-alert v-if="error" :title="error" type="error" show-icon :closable="false" class="notice" />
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
        <GoodsPanel v-else-if="activeModule === 'goods'" :call="call" :run="run" :busy="busy" :money="money"
          :detail-available="features.includes('goods.detail')" :name-search-available="features.includes('goods.searchByTitle')" />
        <CategoriesPanel v-else-if="activeModule === 'categories'" :call="call" :run="run" :busy="busy" />
        <SettingsPanel v-else-if="activeModule === 'settings'" :call="call" :run="run" :busy="busy"
          :expanded="features.includes('settings.expanded')" />
        <section v-else>
          <h1>订单管理</h1>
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
          <el-table v-loading="busy" :data="pageData.rows" empty-text="没有符合条件的订单" stripe>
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
            <el-table-column label="操作" width="80" align="center">
              <template #default="{ row }">
                <el-button link type="primary" :disabled="busy || row.orderNo == null" @click="showDetail(row)">查看</el-button>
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
            </el-table>
          </el-dialog>
        </section>
      </el-main>
      </el-container>
    </el-container>
  </el-config-provider>
</template>
