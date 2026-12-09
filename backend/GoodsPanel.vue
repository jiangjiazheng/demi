<script setup>
import { reactive, ref, watch } from 'vue';
import GoodsEditor from './GoodsEditor.vue';

const props = defineProps({
  call: { type: Function, required: true },
  run: { type: Function, required: true },
  busy: Boolean,
  detailAvailable: Boolean,
  nameSearchAvailable: Boolean,
  money: { type: Function, required: true },
});

const filters = reactive({ productId: '', keyword: '', sale: null });
const table = ref({ rows: [], page: 1, hasNext: false, query: {} });
const loaded = ref(false);
const editing = ref(null);
const status = ref('');

async function loadPage(page, query) {
  const data = await props.call('goods.list', { ...query, page });
  table.value = { ...data, page, query };
  loaded.value = true;
}

function search() {
  status.value = '';
  return props.run(() => loadPage(1, { ...filters }));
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
  <GoodsEditor v-if="editing" :detail="editing" :busy="busy" @back="editing = null" @save="save" />
  <section v-else>
    <h1>商品管理</h1>
    <el-alert v-if="!detailAvailable" class="notice" title="当前云端版本仅支持商品查询" type="warning"
      :closable="false" description="详情编辑需要更新管理云函数。更新后刷新网页即可。" />
    <el-card class="filter-card" shadow="never">
      <el-form label-position="top" class="filters" :disabled="busy" @submit.prevent="search">
        <el-form-item label="商品编号"><el-input v-model="filters.productId" :maxlength="128" clearable /></el-form-item>
        <el-form-item label="商品名称">
          <el-input v-model="filters.keyword" :maxlength="80" clearable :disabled="!nameSearchAvailable"
            :placeholder="nameSearchAvailable ? '输入名称中的任意一段' : '云端更新后可用'" />
        </el-form-item>
        <el-form-item label="上下架状态">
          <el-select v-model="filters.sale" clearable :value-on-clear="null" placeholder="全部">
            <el-option label="上架" :value="true" />
            <el-option label="下架" :value="false" />
          </el-select>
        </el-form-item>
        <el-button type="primary" native-type="submit">查询</el-button>
      </el-form>
    </el-card>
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
      <el-table-column label="操作" width="96" align="center">
        <template #default="{ row }">
          <el-button link type="primary" :disabled="busy || !detailAvailable" @click="edit(row)">详情编辑</el-button>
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
