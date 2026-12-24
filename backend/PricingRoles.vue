<script setup>
import { reactive, ref, watch } from 'vue';
import CustomerPricing from './CustomerPricing.vue';
import { showError, showSuccess } from './toast';

const props = defineProps({ call: { type: Function, required: true }, busy: Boolean });
const roles = ref([]);
const showFallbackAssign = ref(false);
const id = ref('');
const name = ref('');
const assignMode = ref('reference');
const reference = ref('');
const orderNo = ref('');
const assignmentKey = ref(0);
const pending = ref(false);

const directoryState = reactive({
  loading: false,
  directorySupported: true,
  roleFilter: '',
  keyword: '',
  rows: [],
});

const pointsDialog = reactive({
  open: false,
  saving: false,
  customerKey: '',
  customerName: '',
  currentBalance: 0,
  delta: '',
  note: '',
  requestId: '',
});

function openPointsDialog(row) {
  Object.assign(pointsDialog, {
    open: true,
    saving: false,
    customerKey: row.customerKey,
    customerName: row.name || row.nickName || row.label || '未留名客户',
    currentBalance: Number(row.pointsBalance) || 0,
    delta: '',
    note: '',
    requestId: globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `adj-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  });
}

async function submitPointsAdjust() {
  const raw = pointsDialog.delta.trim();
  if (!/^-?\d+$/.test(raw) || Number(raw) === 0 || Math.abs(Number(raw)) > 1000000) {
    showError('请输入非零整数（正数为补发，负数为核销扣减）');
    return;
  }
  if (!pointsDialog.note.trim()) {
    showError('请填写调整说明');
    return;
  }
  pointsDialog.saving = true;
  try {
    await props.call('customers.points.adjust', {
      customerKey: pointsDialog.customerKey,
      delta: Number(raw),
      note: pointsDialog.note.trim(),
      requestId: pointsDialog.requestId,
    });
    pointsDialog.open = false;
    showSuccess('客户积分已调整');
    await loadCustomers();
  } catch (reason) {
    showError(reason?.message || '客户积分调整失败');
  } finally {
    pointsDialog.saving = false;
  }
}

watch(id, (value) => { name.value = roles.value.find((role) => role.id === value)?.name || ''; });

function formatTime(timestamp) {
  if (!Number.isSafeInteger(timestamp)) return '—';
  return new Date(timestamp).toLocaleString('zh-CN', { hour12: false });
}

async function loadCustomers() {
  directoryState.loading = true;
  try {
    const params = {
      ...(directoryState.roleFilter ? { role: directoryState.roleFilter } : {}),
      ...(directoryState.keyword ? { keyword: directoryState.keyword } : {}),
    };
    let data;
    try {
      data = await props.call('customers.directory.list', params);
      directoryState.directorySupported = true;
    } catch (reason) {
      if (!(reason?.message || '').includes('不支持的操作')) throw reason;
      directoryState.directorySupported = false;
      data = await props.call('customers.pricing.list', {
        ...(directoryState.roleFilter && directoryState.roleFilter !== 'unassigned' ? { role: directoryState.roleFilter } : {}),
        ...(directoryState.keyword ? { keyword: directoryState.keyword } : {}),
      });
    }
    if (Array.isArray(data.roles)) roles.value = data.roles;
    directoryState.rows = (data.rows || []).map((row) => ({
      ...row,
      savedRole: row.role,
      savedLabel: row.label || '',
      label: row.label || '',
      saving: false,
    }));
  } catch (reason) {
    showError(reason?.message || '客户列表读取失败');
  } finally {
    directoryState.loading = false;
  }
}

async function update(save = false) {
  pending.value = true;
  try {
    if (save) {
      const role = await props.call('pricing.roles.save', { ...(id.value ? { id: id.value } : {}), name: name.value });
      roles.value = [...roles.value.filter((item) => item.id !== role.id), role];
      id.value = role.id;
      name.value = role.name;
      assignmentKey.value += 1;
      showSuccess('定价角色已保存');
      await loadCustomers();
    } else {
      roles.value = await props.call('pricing.roles.list');
      await loadCustomers();
    }
  } catch (reason) {
    showError(reason.message || '定价角色操作失败');
  } finally {
    pending.value = false;
  }
}

function assigned() {
  reference.value = '';
  orderNo.value = '';
  void loadCustomers();
}

async function saveCustomerRow(row, targetRole = row.role) {
  row.saving = true;
  try {
    await props.call('customers.pricing.save', {
      customerKey: row.customerKey,
      role: targetRole,
      label: row.label,
      expectedUpdatedAt: row.updatedAt ?? null,
    });
    showSuccess(targetRole === 'retail' ? '已将该客户恢复为散客' : '客户定价角色已保存');
    await loadCustomers();
  } catch (reason) {
    showError(reason?.message || '客户定价角色保存失败');
  } finally {
    row.saving = false;
  }
}

const stop = watch(() => props.busy, (busy) => {
  if (!busy) {
    stop();
    void update();
  }
}, { immediate: false });
if (!props.busy) {
  stop();
  void update();
}
</script>

<template>
  <section>
    <div class="page-heading">
      <h1>客户管理</h1>
      <el-button :loading="pending || directoryState.loading" :disabled="busy" @click="update()">刷新</el-button>
    </div>
    <el-card shadow="never">
      <div class="pricing-section">
        <div class="pricing-section-head">
          <strong>1. 定价角色管理</strong>
        </div>
        <div v-if="roles.length" class="role-tags">
          <el-tag v-for="role in roles" :key="role.id" :type="id === role.id ? 'primary' : 'info'"
            class="role-tag" @click="id = id === role.id ? '' : role.id">
            {{ role.name }}
          </el-tag>
        </div>
        <el-form label-position="top" class="filters" :disabled="busy || pending" @submit.prevent="update(true)">
          <el-form-item label="选择或新建角色">
            <el-select v-model="id" placeholder="新建角色">
              <el-option value="" label="新建角色" />
              <el-option v-for="role in roles" :key="role.id" :label="role.name" :value="role.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="角色名称">
            <el-input v-model.trim="name" maxlength="24" placeholder="如：餐饮老客、月结客户" />
          </el-form-item>
          <el-button native-type="submit" :loading="pending" :disabled="!name">保存名称</el-button>
        </el-form>
      </div>

      <div class="section-divider pricing-section">
        <div class="pricing-section-head">
          <strong>2. 客户列表与角色分配</strong>
          <el-button link type="primary" @click="showFallbackAssign = !showFallbackAssign">
            {{ showFallbackAssign ? '收起授权码/订单号兜底入口' : '没在列表里？用授权码或订单号分配' }}
          </el-button>
        </div>
        <el-alert v-if="!directoryState.directorySupported" class="notice"
          title="管理云函数更新后可汇总展示全部下单/留过地址的客户，当前暂只显示已分配客户。"
          type="info" :closable="false" />
        <el-form label-position="top" class="filters notice" :disabled="busy || directoryState.loading" @submit.prevent="loadCustomers">
          <el-form-item label="角色筛选">
            <el-select v-model="directoryState.roleFilter" clearable placeholder="全部客户" @change="loadCustomers">
              <el-option value="" label="全部客户" />
              <el-option value="unassigned" label="仅散客（未分配）" />
              <el-option v-for="role in roles" :key="role.id" :label="role.name" :value="role.id" />
            </el-select>
          </el-form-item>
          <el-form-item label="搜索姓名/手机号/备注/订单" class="filter-wide">
            <el-input v-model.trim="directoryState.keyword" maxlength="40" clearable placeholder="姓名 / 手机 / 备注 / 订单号" />
          </el-form-item>
          <el-button native-type="submit" :loading="directoryState.loading">查询</el-button>
        </el-form>
        <el-table v-loading="directoryState.loading" :data="directoryState.rows" empty-text="暂无匹配的客户记录" stripe>
          <el-table-column label="客户姓名 / 昵称" min-width="140">
            <template #default="{ row }">
              <div>{{ row.name || '未留名客户' }}</div>
              <div v-if="row.nickName && row.nickName !== row.name" class="pricing-hint">昵称：{{ row.nickName }}</div>
            </template>
          </el-table-column>
          <el-table-column label="手机号" min-width="125">
            <template #default="{ row }">{{ row.phone || '—' }}</template>
          </el-table-column>
          <el-table-column label="收货地址 / 最近订单" min-width="210">
            <template #default="{ row }">
              <div>{{ row.address || '—' }}</div>
              <div v-if="row.lastOrderNo || row.orderCount" class="pricing-hint">
                {{ row.lastOrderNo ? `最近订单：${row.lastOrderNo}` : '' }}{{ row.orderCount ? `（共 ${row.orderCount} 单）` : '' }}
              </div>
            </template>
          </el-table-column>
          <el-table-column label="客户备注" min-width="160">
            <template #default="{ row }">
              <el-input v-model.trim="row.label" maxlength="40" placeholder="店名 / 联系人" :disabled="busy || row.saving" />
            </template>
          </el-table-column>
          <el-table-column label="定价角色" min-width="165">
            <template #default="{ row }">
              <el-select v-model="row.role" :disabled="busy || row.saving">
                <el-option value="retail" label="散客" />
                <el-option v-if="row.savedRole === 'largeCustomer'" value="largeCustomer" label="旧版大客户" disabled />
                <el-option v-for="role in roles" :key="role.id" :label="role.name" :value="role.id" />
              </el-select>
            </template>
          </el-table-column>
          <el-table-column label="当前积分" width="110" align="right">
            <template #default="{ row }">
              <span :style="{ color: (row.pointsBalance || 0) < 0 ? '#d93025' : undefined, fontWeight: (row.pointsBalance || 0) !== 0 ? '600' : undefined }">
                {{ row.pointsBalance ?? 0 }}
              </span>
            </template>
          </el-table-column>
          <el-table-column label="最近活跃" min-width="150">
            <template #default="{ row }">{{ formatTime(row.lastOrderAt || row.updatedAt) }}</template>
          </el-table-column>
          <el-table-column label="操作" width="215" fixed="right" align="center">
            <template #default="{ row }">
              <el-button link type="primary" :loading="row.saving"
                :disabled="busy || row.saving || (row.role === row.savedRole && row.label === row.savedLabel)"
                @click="saveCustomerRow(row)">保存</el-button>
              <el-button link type="primary" :disabled="busy || row.saving"
                @click="openPointsDialog(row)">调积分</el-button>
              <el-button v-if="row.savedRole !== 'retail'" link type="danger" :disabled="busy || row.saving"
                @click="saveCustomerRow(row, 'retail')">恢复散客</el-button>
            </template>
          </el-table-column>
        </el-table>
      </div>

      <div v-if="showFallbackAssign" class="section-divider pricing-section">
        <div class="pricing-section-head">
          <strong>未留资料的新客户（兜底分配）</strong>
          <el-radio-group v-model="assignMode" size="small">
            <el-radio-button value="reference">按客户授权码</el-radio-button>
            <el-radio-button value="orderNo">按订单号</el-radio-button>
          </el-radio-group>
        </div>
        <template v-if="assignMode === 'reference'">
          <p class="pricing-hint">仅用于既没下过单、又没填过地址资料的纯新客户：请其在小程序「我的」生成 32 位授权码。</p>
          <el-input v-model.trim="reference" maxlength="32" clearable placeholder="输入 32 位客户授权码" aria-label="客户授权码" />
          <p v-if="reference && !/^[a-f0-9]{32}$/.test(reference)" class="pricing-warn">授权码须为 32 位十六进制字符。</p>
          <CustomerPricing v-if="/^[a-f0-9]{32}$/.test(reference)" :key="'ref-' + reference + assignmentKey"
            :reference="reference" :call="call" :busy="busy || pending" @saved="assigned" />
        </template>
        <template v-else>
          <p class="pricing-hint">输入客户历史订单号直接识别并分配定价角色。</p>
          <el-input v-model.trim="orderNo" maxlength="128" clearable placeholder="输入客户订单号" aria-label="客户订单号" />
          <CustomerPricing v-if="orderNo" :key="'ord-' + orderNo + assignmentKey"
            :order-no="orderNo" :call="call" :busy="busy || pending" @saved="assigned" />
        </template>
      </div>
    </el-card>
    <el-dialog v-model="pointsDialog.open" title="手动核销 / 调整客户积分" width="min(460px, 94vw)">
      <el-form label-position="top" :disabled="pointsDialog.saving" @submit.prevent="submitPointsAdjust">
        <p class="pricing-hint">客户：{{ pointsDialog.customerName }}（当前积分：{{ pointsDialog.currentBalance }}）</p>
        <el-form-item label="变动积分（正数为增加，负数为核销/扣减）">
          <el-input v-model.trim="pointsDialog.delta" placeholder="如：-100 或 50" />
        </el-form-item>
        <el-form-item label="调整说明（必填）">
          <el-input v-model.trim="pointsDialog.note" maxlength="200" placeholder="如：兑换赠品核销 100 积分" />
        </el-form-item>
        <el-button type="primary" native-type="submit" :loading="pointsDialog.saving">确认调整</el-button>
        <el-button :disabled="pointsDialog.saving" @click="pointsDialog.open = false">取消</el-button>
      </el-form>
    </el-dialog>
  </section>
</template>
