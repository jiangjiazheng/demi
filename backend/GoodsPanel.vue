<script setup>
import { reactive, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import GoodsEditor from './GoodsEditor.vue';

const props = defineProps({
  call: { type: Function, required: true },
  run: { type: Function, required: true },
  busy: Boolean,
  readPublic: Function,
  detailAvailable: Boolean,
  manage: Boolean,
  archiveAvailable: Boolean,
  nameSearchAvailable: Boolean,
  searchAliasesAvailable: Boolean,
  money: { type: Function, required: true },
});

const filters = reactive({ productId: '', keyword: '', sale: true, archived: false });
const table = ref({ rows: [], page: 1, hasNext: false, query: {} });
const loaded = ref(false);
const source = ref('');
const editing = ref(null);
const status = ref('');
const creating = ref(false);
const draft = reactive({ title: '', amount: '', stock: 0, primaryImage: '' });

function create() {
  return props.run(async () => {
    const amount = draft.amount.trim();
    if (!/^\d+(\.\d{1,2})?$/.test(amount)) throw new Error('请输入有效的售价，最多两位小数');
    const [yuan, cents = ''] = amount.split('.');
    const price = Number(yuan) * 100 + Number(cents.padEnd(2, '0'));
    const { id } = await props.call('goods.create', {
      title: draft.title, price, stock: draft.stock, primaryImage: draft.primaryImage.trim(),
    });
    creating.value = false;
    Object.assign(draft, { title: '', amount: '', stock: 0, primaryImage: '' });
    status.value = '商品已创建，默认下架';
    editing.value = await props.call('goods.detail', { id });
    await loadPage(1, table.value.query);
  });
}

async function remove(row) {
  const accepted = await ElMessageBox.confirm('删除后商品会下架并移出管理列表，历史订单仍保留。', '删除商品', {
    type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消',
  }).then(() => true, () => false);
  if (!accepted) return;
  return props.run(async () => {
    await props.call('goods.remove', { id: row.id });
    status.value = '商品已删除';
    await loadPage(1, table.value.query);
  });
}

function restore(row) {
  return props.run(async () => {
    await props.call('goods.restore', { id: row.id });
    status.value = '商品已恢复为下架';
    await loadPage(1, table.value.query);
  });
}

function toggleArchived() {
  filters.archived = !filters.archived;
  filters.sale = filters.archived ? null : true;
  table.value = { rows: [], page: 1, hasNext: false, query: { ...filters } };
  return search();
}

async function loadPage(page, query) {
  let data;
  if (query.sale === true && !query.archived) {
    try {
      data = await props.readPublic(query, page);
      source.value = 'public';
    } catch (error) {
      if (query.keyword.trim() && !props.nameSearchAvailable) throw error;
      data = await props.call('goods.list', { ...query, page });
      source.value = 'fallback';
    }
  } else {
    data = await props.call('goods.list', { ...query, page });
    source.value = 'admin';
  }
  table.value = { ...data, page, query };
  loaded.value = true;
}

function search() {
  status.value = '';
  return props.run(() => loadPage(1, { ...filters, keyword: !props.nameSearchAvailable && (filters.sale !== true || filters.archived) ? '' : filters.keyword }));
}

function edit(row) {
  status.value = '';
  return props.run(async () => {
    editing.value = await props.call('goods.detail', { id: row.id });
  });
}

function save(value) {
  return props.run(async () => {
    await props.call('goods.save', { id: editing.value.id, revision: editing.value.revision, value });
    editing.value = null;
    status.value = '商品已保存';
    await loadPage(table.value.page, table.value.query);
    if (!table.value.rows.length && table.value.page > 1) {
      await loadPage(table.value.page - 1, table.value.query);
    }
  });
}

const stop = watch(() => props.busy, (busy) => {
  if (!busy) {
    stop();
    void search();
  }
}, { immediate: false });
if (!props.busy) {
  stop();
  void search();
}
</script>

<template>
  <GoodsEditor v-if="editing" :detail="editing" :busy="busy" :search-aliases-available="searchAliasesAvailable" @back="editing = null" @save="save" />
  <section v-else>
    <div class="page-heading">
      <h1>商品管理</h1>
      <el-button v-if="manage && !filters.archived" type="primary" :disabled="busy" @click="creating = true">新增商品</el-button>
      <el-button v-if="archiveAvailable" :disabled="busy" @click="toggleArchived">
        {{ filters.archived ? '返回正常商品' : '查看已归档' }}
      </el-button>
    </div>
    <el-dialog v-model="creating" title="新增商品" width="min(520px, 94vw)" :close-on-click-modal="!busy" :show-close="!busy">
      <el-form label-position="top" :disabled="busy" @submit.prevent="create">
        <el-form-item label="商品名称"><el-input v-model="draft.title" maxlength="240" /></el-form-item>
        <el-form-item label="售价（元）"><el-input v-model="draft.amount" inputmode="decimal" /></el-form-item>
        <el-form-item label="初始库存"><el-input-number v-model="draft.stock" :min="0" :precision="0" /></el-form-item>
        <el-form-item label="主图地址"><el-input v-model="draft.primaryImage" placeholder="https:// 或 cloud://" /></el-form-item>
        <el-button type="primary" native-type="submit" :loading="busy">创建商品</el-button>
      </el-form>
    </el-dialog>
    <el-alert v-if="!detailAvailable" class="notice" title="当前云端版本仅支持商品查询" type="warning"
      :closable="false" description="详情编辑需要更新管理云函数。更新后刷新网页即可。" />
    <el-alert v-else-if="!manage" class="notice" type="info" :closable="false"
      title="新增和删除商品将在管理云函数更新后开放。" />
    <el-card class="filter-card" shadow="never">
      <el-form label-position="top" class="filters" :disabled="busy" @submit.prevent="search">
        <el-form-item label="商品编号"><el-input v-model="filters.productId" :maxlength="128" clearable /></el-form-item>
        <el-form-item label="商品名称">
          <el-input v-model="filters.keyword" :maxlength="80" clearable :disabled="!nameSearchAvailable && (filters.sale !== true || filters.archived)"
            :placeholder="(nameSearchAvailable || (filters.sale === true && !filters.archived)) ? '输入名称中的任意一段' : '云端更新后可用'" />
        </el-form-item>
        <el-form-item label="上下架状态">
          <el-select v-model="filters.sale" clearable :value-on-clear="null" placeholder="全部">
            <el-option label="在售商品" :value="true" />
            <el-option label="下架" :value="false" />
          </el-select>
        </el-form-item>
        <el-button type="primary" native-type="submit">查询</el-button>
      </el-form>
    </el-card>
    <el-alert v-if="source === 'fallback'" class="notice" type="info" :closable="false"
      title="在售商品暂无法直读，当前通过管理服务读取。" />
    <el-alert v-if="status" class="notice" :title="status" type="success" :closable="false" />
    <el-table v-loading="busy" :data="table.rows" :empty-text="loaded ? '没有符合条件的商品' : '暂无可显示的商品'" stripe>
      <el-table-column label="商品" min-width="280">
        <template #default="{ row }">
          <div class="product-name">
            <img v-if="/^https:\/\//.test(row.primaryImage)" :src="row.primaryImage" loading="lazy" alt="" />
            <span>{{ row.title || '未命名商品' }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="商品编号" prop="spuId" min-width="130" />
      <el-table-column label="最低售价" min-width="100" align="right">
        <template #default="{ row }">{{ money(row.minSalePrice) }}</template>
      </el-table-column>
      <el-table-column label="付款方式" min-width="105">
        <template #default="{ row }">{{ ({ offline: '线下付款', wechat: '微信支付' })[row.paymentMethod] || '—' }}</template>
      </el-table-column>
      <el-table-column label="状态" width="90">
        <template #default="{ row }"><el-tag :type="row.onSale ? 'success' : 'info'">{{ row.onSale ? '上架' : '下架' }}</el-tag></template>
      </el-table-column>
      <el-table-column label="操作" width="150" fixed="right" align="center">
        <template #default="{ row }">
          <el-button v-if="!table.query.archived" link type="primary" :disabled="busy || !detailAvailable" @click="edit(row)">详情编辑</el-button>
          <el-button v-if="manage && !table.query.archived" link type="danger" :disabled="busy" @click="remove(row)">删除</el-button>
          <el-button v-if="table.query.archived" link type="primary" :disabled="busy" @click="restore(row)">恢复为下架</el-button>
        </template>
      </el-table-column>
    </el-table>
    <nav class="pages" aria-label="商品分页">
      <el-button :disabled="busy || table.page <= 1" @click="run(() => loadPage(table.page - 1, table.query))">上一页</el-button>
      <span>第 {{ table.page }} 页</span>
      <el-button :disabled="busy || !table.hasNext || table.page >= 10000" @click="run(() => loadPage(table.page + 1, table.query))">下一页</el-button>
    </nav>
  </section>
</template>
