<script setup>
import { computed, onDeactivated, reactive, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import GoodsEditor from './GoodsEditor.vue';
import { displayProductImage } from '../common/product-image.js';
import localPackaging from '../assets/products/liangshu-lemon-20kg.jpg';
import { yuanToCents } from './money.mjs';
import { uploadProductImage } from './tosUpload.js';
import { showError, showSuccess } from './toast';

const props = defineProps({
  call: { type: Function, required: true },
  run: { type: Function, required: true },
  busy: Boolean,
  readPublic: Function,
  detailAvailable: Boolean,
  manage: Boolean,
  batchRemovalAvailable: Boolean,
  storesAvailable: Boolean,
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
const goodsTable = ref(null);
const selectedIds = ref([]);
const canRemoveBatch = computed(() => props.manage && props.batchRemovalAvailable && !table.value.query.archived);
const creating = ref(false);
const stores = ref([{ id: '1', name: '德米', enabled: true }]);
const uploading = ref(false);
const primaryFileInput = ref(null);
let nextSkuKey = 0;
const newSku = () => ({ key: nextSkuKey++, name: '', amount: '', stock: '', points: '', freightUnits: '' });
const draft = reactive({ title: '', storeId: '1', primaryImage: '', skus: [newSku()] });

async function loadStores() {
  if (!props.storesAvailable) {
    stores.value = [{ id: '1', name: '德米', enabled: true }];
    return;
  }
  try {
    const data = await props.call('stores.list');
    if (Array.isArray(data?.stores) && data.stores.length) stores.value = data.stores;
  } catch {
    stores.value = [{ id: '1', name: '德米', enabled: true }];
  }
}

function openCreateDialog() {
  void loadStores();
  draft.storeId = draft.storeId || '1';
  creating.value = true;
}
const selectedSkuKeys = ref([]);

function removeSku(index) {
  const [sku] = draft.skus.splice(index, 1);
  selectedSkuKeys.value = selectedSkuKeys.value.filter(key => key !== sku.key);
}

function removeSelectedSkus() {
  const keys = new Set(selectedSkuKeys.value);
  const remaining = draft.skus.filter(sku => !keys.has(sku.key));
  if (props.busy || uploading.value || !keys.size || !remaining.length) return;
  return props.run(async () => {
    const confirmed = await ElMessageBox.confirm(
      `确定从新增商品草稿移除选中的 ${keys.size} 款规格？`, '批量移除规格',
      { type: 'warning', confirmButtonText: '移除', cancelButtonText: '取消' },
    ).then(() => true, () => false);
    if (!confirmed) return;
    draft.skus = remaining;
    selectedSkuKeys.value = [];
  });
}

async function onPrimaryFileChange(event) {
  const file = event.target.files?.[0];
  event.target.value = '';
  if (!file) return;
  uploading.value = true;
  try {
    draft.primaryImage = await uploadProductImage(props.call, file);
    showSuccess('图片上传成功');
  } catch (err) {
    showError(err?.message || '图片上传失败，请稍后重试');
  } finally {
    uploading.value = false;
  }
}

function create() {
  return props.run(async () => {
    const legacy = draft.skus.length === 1 && !draft.skus[0].name.trim();
    const skus = draft.skus.map(({ name, amount, stock, points, freightUnits }, index) => {
      const label = `第 ${index + 1} 款`;
      const stockText = stock.trim() || '1000';
      const pointsText = (points ?? '').trim() || '0';
      const freightText = (freightUnits ?? '').trim() || '1';
      if (!legacy && !name.trim()) throw new Error(`${label}请填写规格名称`);
      const price = yuanToCents(amount);
      if (!Number.isSafeInteger(price)) throw new Error(`${label}请填写有效的售价，最多两位小数`);
      if (!/^\d+$/.test(stockText) || !Number.isSafeInteger(Number(stockText))) {
        throw new Error(`${label}的库存须为非负整数`);
      }
      if (!/^\d+$/.test(pointsText) || !Number.isSafeInteger(Number(pointsText)) || Number(pointsText) > 1000000) {
        throw new Error(`${label}的每件积分须为 0 至 1000000 的整数`);
      }
      if (!/^\d+(?:\.\d{1,2})?$/.test(freightText) || Number(freightText) < 0 || Number(freightText) > 100) {
        throw new Error(`${label}的运费折算件数须为 0 至 100 的数字（最多两位小数）`);
      }
      return { name: name.trim(), price, stock: Number(stockText), pointsPerUnit: Number(pointsText), freightUnits: Number(freightText) };
    });
    const [{ price, stock, pointsPerUnit, freightUnits }] = skus;
    const { id, spuId } = await props.call('goods.create', {
      title: draft.title, storeId: draft.storeId || '1', primaryImage: draft.primaryImage.trim(), ...(legacy ? { price, stock, pointsPerUnit, freightUnits } : { skus }),
    });
    creating.value = false;
    Object.assign(draft, { title: '', storeId: '1', primaryImage: '', skus: [newSku()] });
    showSuccess('商品已创建，默认下架');
    Object.assign(filters, { productId: spuId || id, keyword: '', sale: false, archived: false });
    await loadPage(1, { ...filters });
  });
}

async function remove(row) {
  const accepted = await ElMessageBox.confirm('删除后商品会下架并移出管理列表，历史订单仍保留。', '删除商品', {
    type: 'warning', confirmButtonText: '删除', cancelButtonText: '取消',
  }).then(() => true, () => false);
  if (!accepted) return;
  return props.run(async () => {
    await props.call('goods.remove', { id: row.id });
    showSuccess('商品已删除');
    await loadPage(1, table.value.query);
  });
}

function onSelectionChange(rows) {
  selectedIds.value = rows.map((row) => row.id);
}

function clearSelection() {
  selectedIds.value = [];
  goodsTable.value?.clearSelection?.();
}

watch(filters, clearSelection);
onDeactivated(() => {
  clearSelection();
  selectedSkuKeys.value = [];
});
watch(creating, (open) => {
  if (!open) selectedSkuKeys.value = [];
});

async function removeSelected() {
  if (props.busy || !canRemoveBatch.value) return;
  const ids = [...new Set(selectedIds.value)];
  if (!ids.length || ids.length > 50) return;
  return props.run(async () => {
    const accepted = await ElMessageBox.confirm(
      `确定删除已选中的 ${ids.length} 件商品吗？删除后会下架并移出管理列表，历史订单仍保留。${props.archiveAvailable ? '可在「查看已归档」中恢复。' : ''}`,
      '批量删除商品',
      { type: 'warning', confirmButtonText: '确认删除', cancelButtonText: '取消' },
    ).then(() => true, () => false);
    if (!accepted) return;
    clearSelection();
    const { removed, total } = await props.call('goods.removeBatch', { ids });
    if (removed < total) showError(`已归档 ${removed} 件商品，另有 ${total - removed} 件已归档或不存在。`);
    else showSuccess(`已归档 ${removed} 件商品`);
    await loadPage(table.value.page, table.value.query);
    if (!table.value.rows.length && table.value.page > 1) {
      await loadPage(table.value.page - 1, table.value.query);
    }
  });
}

function restore(row) {
  return props.run(async () => {
    await props.call('goods.restore', { id: row.id });
    showSuccess('商品已恢复为下架');
    await loadPage(1, table.value.query);
  });
}

function toggleArchived() {
  clearSelection();
  filters.archived = !filters.archived;
  filters.sale = filters.archived ? null : true;
  table.value = { rows: [], page: 1, hasNext: false, query: { ...filters } };
  return search();
}

async function loadPage(page, query) {
  clearSelection();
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
  return props.run(() => loadPage(1, { ...filters, keyword: !props.nameSearchAvailable && (filters.sale !== true || filters.archived) ? '' : filters.keyword }));
}

function resetSearch() {
  Object.assign(filters, { productId: '', keyword: '', sale: filters.archived ? null : true });
  return search();
}

function edit(row) {
  return props.run(async () => {
    clearSelection();
    editing.value = await props.call('goods.detail', { id: row.id });
  });
}

function save(value) {
  return props.run(async () => {
    await props.call('goods.save', { id: editing.value.id, revision: editing.value.revision, value });
    editing.value = null;
    showSuccess('商品已保存');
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
  <GoodsEditor v-if="editing" :detail="editing" :busy="busy" :call="call" :run="run" :search-aliases-available="searchAliasesAvailable" @back="editing = null" @save="save" />
  <section v-else>
    <div class="page-heading">
      <h1>商品管理</h1>
      <el-button v-if="manage && !filters.archived" type="primary" :disabled="busy" @click="openCreateDialog">新增商品</el-button>
      <el-button v-if="canRemoveBatch" type="danger" plain :disabled="busy || !selectedIds.length" @click="removeSelected">
        批量删除{{ selectedIds.length ? `（${selectedIds.length}）` : '' }}
      </el-button>
      <el-button v-if="archiveAvailable" :disabled="busy" @click="toggleArchived">
        {{ filters.archived ? '返回正常商品' : '查看已归档' }}
      </el-button>
    </div>
    <el-dialog v-model="creating" title="新增商品" width="min(680px, 94vw)" :close-on-click-modal="!busy && !uploading" :close-on-press-escape="!busy && !uploading" :show-close="!busy && !uploading">
      <el-form label-position="top" :disabled="busy" @submit.prevent="create">
        <el-form-item label="商品名称"><el-input v-model="draft.title" maxlength="240" /></el-form-item>
        <el-form-item label="所属店铺">
          <el-select v-model="draft.storeId" placeholder="默认德米">
            <el-option v-for="store in stores.filter((item) => item.enabled !== false)" :key="store.id" :value="store.id" :label="store.name" />
          </el-select>
        </el-form-item>
        <el-form-item label="主图地址">
          <div class="upload-row">
            <el-input v-model="draft.primaryImage" placeholder="https:// 或 cloud://，也可点击右侧上传" />
            <input ref="primaryFileInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden @change="onPrimaryFileChange" />
            <el-button :loading="uploading" :disabled="busy || uploading" @click="primaryFileInput?.click()">上传图片</el-button>
          </div>
          <img v-if="/^https:\/\//.test(draft.primaryImage.trim())" :src="draft.primaryImage.trim()" class="upload-preview" alt="主图预览" />
        </el-form-item>
        <el-checkbox-group v-model="selectedSkuKeys" aria-label="选择要移除的规格">
          <el-row v-for="(sku, index) in draft.skus" :key="sku.key" :gutter="12">
            <el-col :xs="24" :sm="draft.skus.length > 1 ? 6 : 7">
              <el-form-item :label="`规格 ${index + 1} 名称`">
                <el-input v-model="sku.name" maxlength="80" :placeholder="draft.skus.length === 1 ? '单规格可留空' : ''" />
              </el-form-item>
            </el-col>
            <el-col :xs="6" :sm="4">
              <el-form-item label="售价（元）"><el-input v-model="sku.amount" inputmode="decimal" /></el-form-item>
            </el-col>
            <el-col :xs="6" :sm="4">
              <el-form-item label="初始库存"><el-input v-model="sku.stock" inputmode="numeric" placeholder="默认 1000" /></el-form-item>
            </el-col>
            <el-col :xs="6" :sm="3">
              <el-form-item label="每件积分"><el-input v-model="sku.points" inputmode="numeric" placeholder="默认 0" /></el-form-item>
            </el-col>
            <el-col :xs="6" :sm="draft.skus.length > 1 ? 3 : 6">
              <el-form-item label="运费折算(件)"><el-input v-model="sku.freightUnits" inputmode="decimal" placeholder="默认 1" /></el-form-item>
            </el-col>
            <el-col v-if="draft.skus.length > 1" :xs="24" :sm="4">
              <el-form-item label="操作">
                <el-checkbox :value="sku.key" :aria-label="'选择规格 ' + (index + 1)" />
                <el-button link type="danger" @click="removeSku(index)">移除</el-button>
              </el-form-item>
            </el-col>
          </el-row>
        </el-checkbox-group>
        <el-button :disabled="draft.skus.length >= 5" @click="draft.skus.push(newSku())">添加规格（最多 5 款）</el-button>
        <el-button v-if="draft.skus.length > 1" type="danger" plain
          :disabled="uploading || !selectedSkuKeys.length || selectedSkuKeys.length >= draft.skus.length"
          @click="removeSelectedSkus">批量移除规格</el-button>
        <el-button type="primary" native-type="submit" :loading="busy" :disabled="uploading">创建商品</el-button>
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
        <el-button native-type="button" @click="resetSearch">清空筛选</el-button>
      </el-form>
    </el-card>
    <el-alert v-if="source === 'fallback'" class="notice" type="info" :closable="false"
      title="在售商品暂无法直读，当前通过管理服务读取。" />
    <el-table ref="goodsTable" v-loading="busy" :data="table.rows" row-key="id" :empty-text="loaded ? '没有符合条件的商品' : '暂无可显示的商品'" stripe @selection-change="onSelectionChange">
      <el-table-column v-if="canRemoveBatch" type="selection" width="48" />
      <el-table-column label="商品" min-width="280">
        <template #default="{ row }">
          <div class="product-name">
            <img v-if="/^https:\/\//.test(row.primaryImage)" :src="displayProductImage(row.primaryImage, localPackaging)" loading="lazy" alt="" />
            <span>{{ row.title || '未命名商品' }}</span>
          </div>
        </template>
      </el-table-column>
      <el-table-column label="商品编号" prop="spuId" min-width="130" />
      <el-table-column label="所属店铺" min-width="110">
        <template #default="{ row }">{{ row.storeName || '德米' }}</template>
      </el-table-column>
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
