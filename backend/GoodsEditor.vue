<script setup>
import { computed, onDeactivated, reactive, ref } from 'vue';
import { ElMessageBox } from 'element-plus';
import { centsToYuan, yuanToCents } from './money.mjs';
import { uploadProductImage } from './tosUpload.js';
import { showError, showSuccess } from './toast';

const props = defineProps({
  detail: { type: Object, required: true },
  busy: Boolean,
  call: { type: Function, required: true },
  run: { type: Function, required: true },
  searchAliasesAvailable: Boolean,
});
const emit = defineEmits(['back', 'save']);
const initial = props.detail.value;
const hasLegacyRole = initial.pricingRows?.some(({ role }) => role === 'largeCustomer');
const value = reactive({
  ...initial,
  showSoldNum: Boolean(initial.showSoldNum),
  tierPricingMode: initial.tierPricingMode === 'per_sku' ? 'per_sku' : 'combined',
  storeId: initial.storeId || '1',
  searchAliases: initial.searchAliases ?? '',
  images: initial.images.join('\n'),
  desc: initial.desc.join('\n'),
  prices: initial.prices.map(({ id, price }) => ({ id, original: price, amount: centsToYuan(price) })),
  skuPoints: (initial.skuPoints || initial.prices.map(({ id }) => ({ id, points: 0 }))).map(({ id, points }) => ({
    id, points: String(points ?? 0),
  })),
  skuFreightUnits: (initial.skuFreightUnits || initial.prices.map(({ id }) => ({ id, freightUnits: 1 }))).map(({ id, freightUnits }) => ({
    id, freightUnits: String(freightUnits ?? 1),
  })),
  skuStocks: (initial.skuStocks || initial.prices.map(({ id }, i) => ({ id, stock: props.detail.skus[i]?.stock ?? 0 }))).map(({ id, stock }) => ({
    id, stock: String(stock ?? 0),
  })),
});
const newSkus = ref([]);
function addNewSkuRow() {
  if (value.prices.length + newSkus.value.length >= 10) {
    showError('单个商品最多支持 10 个规格');
    return;
  }
  newSkus.value.push({ name: '', amount: '', stock: '0', points: '0', freightUnits: '1' });
}
function removeNewSkuRow(index) {
  newSkus.value.splice(index, 1);
}
const uniformPoints = ref('');
function applyUniformPoints() {
  const text = uniformPoints.value.trim();
  if (!/^\d+$/.test(text) || Number(text) > 1000000) {
    showError('统一积分须为 0 至 1000000 的整数');
    return;
  }
  value.skuPoints.forEach((entry) => { entry.points = text; });
  showSuccess(`已将全部规格设为每件赠送 ${text} 积分`);
}
const uploadingField = ref('');
const primaryInput = ref(null);
const imagesInput = ref(null);
const descInput = ref(null);

async function uploadToField(field, event, multiple = false) {
  const files = Array.from(event.target.files || []);
  event.target.value = '';
  if (!files.length) return;
  uploadingField.value = field;
  try {
    for (const file of files) {
      if (multiple && lines(value[field]).length >= 40) throw new Error('每组最多 40 张图片');
      const url = await uploadProductImage(props.call, file);
      if (!multiple) {
        value[field] = url;
        break;
      }
      const existing = lines(value[field]);
      value[field] = [...existing, url].join('\n');
    }
    showSuccess('图片上传成功');
  } catch (err) {
    showError(err?.message || '图片上传失败，请稍后重试');
  } finally {
    uploadingField.value = '';
  }
}
const skuLabelById = (id) => props.detail.skus.find((sku) => sku.id === id)?.specs || id || '—';
const pricingRows = ref((initial.pricingRows || []).map(({ role, minimum, prices }) => {
  const existingIds = prices.map((entry) => entry.id).filter((id) => initial.prices.some((p) => p.id === id));
  return {
    role,
    minimum: String(minimum),
    skuIds: existingIds.length ? existingIds : initial.prices.map(({ id }) => id),
    prices: initial.prices.map(({ id }) => {
      const price = prices.find((entry) => entry.id === id)?.price;
      return { id, amount: centsToYuan(price) };
    }),
  };
}));
const selectedTiers = ref(new Set());
const canRemoveSelectedTiers = computed(() => selectedTiers.value.size > 0 &&
  (!initial.pricingRows.length || selectedTiers.value.size < pricingRows.value.length));
onDeactivated(() => selectedTiers.value.clear());

function toggleTier(tier, checked) {
  if (checked) selectedTiers.value.add(tier);
  else selectedTiers.value.delete(tier);
}

function removeTier(index) {
  const [tier] = pricingRows.value.splice(index, 1);
  selectedTiers.value.delete(tier);
}

function removeSelectedTiers() {
  if (props.busy || uploadingField.value || !canRemoveSelectedTiers.value) return;
  const remaining = pricingRows.value.filter(tier => !selectedTiers.value.has(tier));
  return props.run(async () => {
    const confirmed = await ElMessageBox.confirm(
      `确定从草稿移除选中的 ${selectedTiers.value.size} 个价格档？保存商品后生效。`, '批量移除阶梯价',
      { type: 'warning', confirmButtonText: '移除', cancelButtonText: '取消' },
    ).then(() => true, () => false);
    if (!confirmed) return;
    pricingRows.value = remaining;
    selectedTiers.value.clear();
  });
}
const integer = (input) => /^\d+$/.test(input) ? Number(input) : NaN;

function addPricingRow() {
  const baseline = !pricingRows.value.length;
  const isPerSku = value.tierPricingMode === 'per_sku';
  pricingRows.value.push({
    role: 'retail',
    minimum: baseline ? '1' : '',
    skuIds: !baseline && isPerSku && value.prices.length
      ? [value.prices[0].id]
      : value.prices.map(({ id }) => id),
    prices: value.prices.map(({ id, amount }) => ({
      id, amount: baseline ? amount : '',
    })),
  });
}
const lines = (input) => input.split('\n').map((line) => line.trim()).filter(Boolean);

function submit() {
  const isPerSku = value.tierPricingMode === 'per_sku';
  const rows = pricingRows.value.map(({ role, minimum, skuIds, prices }) => {
    const selected = new Set(Array.isArray(skuIds) && skuIds.length ? skuIds : []);
    const filled = prices
      .filter(({ id }) => !isPerSku || selected.has(id))
      .map(({ id, amount }) => ({ id, price: yuanToCents(amount) }));
    return { role, minimum: integer(minimum), prices: filled };
  });
  if (rows.length) {
    if (isPerSku) {
      const seenSkuThresholds = new Set();
      const retailBaseSkus = new Set();
      let invalidPerSku = false;
      for (const row of rows) {
        if (!Number.isSafeInteger(row.minimum) || row.minimum < 1 || row.minimum > 999900 || !row.prices.length) {
          invalidPerSku = true;
          break;
        }
        for (const entry of row.prices) {
          if (!Number.isSafeInteger(entry.price) || entry.price < 0) {
            invalidPerSku = true;
            break;
          }
          const key = JSON.stringify([row.role, entry.id, row.minimum]);
          if (seenSkuThresholds.has(key)) {
            invalidPerSku = true;
            break;
          }
          seenSkuThresholds.add(key);
          if (row.role === 'retail' && row.minimum === 1) retailBaseSkus.add(entry.id);
        }
        if (invalidPerSku) break;
      }
      if (invalidPerSku || retailBaseSkus.size !== value.prices.length) {
        showError('按规格独立计算时，每个规格须有散客 1 件基础价，每档至少填 1 个规格，避免重复档位，单价须为非负金额（元，最多两位小数）');
        return;
      }
    } else {
      const keys = new Set(rows.map(({ role, minimum }) => JSON.stringify([role, minimum])));
      if (keys.size !== rows.length || !rows.some(({ role, minimum }) => role === 'retail' && minimum === 1) ||
          rows.some(({ minimum, prices }) => !Number.isSafeInteger(minimum) || minimum < 1 || minimum > 999900 ||
            prices.some(({ price }) => !Number.isSafeInteger(price) || price < 0))) {
        showError('请填写散客 1 件档，避免重复档位，并为每个规格填写有效的非负单价（元，最多两位小数）');
        return;
      }
    }
  } else if (initial.pricingRows?.length) {
    showError('已配置商品须保留散客 1 件档');
    return;
  }
  const prices = rows.length ? initial.prices : [];
  for (const { id, amount, original } of rows.length ? [] : value.prices) {
    const normalized = amount.trim();
    if (!normalized && original === null) {
      prices.push({ id, price: null });
      continue;
    }
    const price = yuanToCents(normalized);
    if (!Number.isSafeInteger(price)) {
      showError('规格售价须为有效的非负金额，最多两位小数');
      return;
    }
    prices.push({ id, price });
  }
  const skuPoints = [];
  for (const { id, points } of value.skuPoints) {
    const text = String(points ?? '').trim() || '0';
    if (!/^\d+$/.test(text) || Number(text) > 1000000) {
      showError('每件赠送积分须为 0 至 1000000 的整数');
      return;
    }
    skuPoints.push({ id, points: Number(text) });
  }
  const skuFreightUnits = [];
  for (const { id, freightUnits } of value.skuFreightUnits) {
    const text = String(freightUnits ?? '').trim() || '1';
    if (!/^\d+(?:\.\d{1,2})?$/.test(text) || Number(text) < 0 || Number(text) > 100) {
      showError('运费折算件数须为 0 至 100 的数字（最多两位小数）');
      return;
    }
    skuFreightUnits.push({ id, freightUnits: Number(text) });
  }
  const skuStocks = [];
  for (const { id, stock } of value.skuStocks) {
    const text = String(stock ?? '').trim();
    if (!/^\d+$/.test(text) || Number(text) > 999999) {
      showError('可售库存须为 0 至 999999 的整数');
      return;
    }
    skuStocks.push({ id, stock: Number(text) });
  }
  const appendedSkus = [];
  for (const entry of newSkus.value) {
    const name = String(entry.name || '').trim();
    const price = yuanToCents(entry.amount);
    const stockText = String(entry.stock ?? '').trim() || '0';
    const pointsText = String(entry.points ?? '').trim() || '0';
    const freightText = String(entry.freightUnits ?? '').trim() || '1';
    if (!name || name.length > 80) {
      showError('新增规格名称须为 1 至 80 个字符');
      return;
    }
    if (!Number.isSafeInteger(price) || price < 0) {
      showError('新增规格单价须为有效的非负金额（元，最多两位小数）');
      return;
    }
    if (!/^\d+$/.test(stockText) || Number(stockText) > 999999) {
      showError('新增规格库存须为 0 至 999999 的整数');
      return;
    }
    if (!/^\d+$/.test(pointsText) || Number(pointsText) > 1000000) {
      showError('新增规格赠送积分须为 0 至 1000000 的整数');
      return;
    }
    if (!/^\d+(?:\.\d{1,2})?$/.test(freightText) || Number(freightText) < 0 || Number(freightText) > 100) {
      showError('新增规格运费折算件数须为 0 至 100 的数字（最多两位小数）');
      return;
    }
    appendedSkus.push({ name, price, stock: Number(stockText), pointsPerUnit: Number(pointsText), freightUnits: Number(freightText) });
  }
  emit('save', {
    ...value,
    searchAliases: props.searchAliasesAvailable ? value.searchAliases : undefined,
    images: lines(value.images),
    desc: lines(value.desc),
    prices,
    skuPoints,
    skuFreightUnits,
    skuStocks,
    ...(appendedSkus.length ? { newSkus: appendedSkus } : {}),
    pricingRows: Array.isArray(initial.pricingRows) ? rows : undefined,
  });
}
</script>

<template>
  <section>
    <div class="page-heading">
      <el-button :disabled="busy" @click="emit('back')">返回商品列表</el-button>
      <h1>商品详情编辑</h1>
      <span>{{ detail.spuId }}</span>
    </div>
    <el-card shadow="never">
      <el-form label-position="top" :disabled="busy" @submit.prevent="submit">
        <div class="edit-fields">
          <el-form-item label="商品名称" class="field-wide"><el-input v-model="value.title" :maxlength="240" /></el-form-item>
          <el-form-item label="搜索别名" class="field-wide">
            <el-input v-model="value.searchAliases" type="textarea" :rows="3" :maxlength="1000"
              :disabled="!searchAliasesAvailable"
              :placeholder="searchAliasesAvailable ? '每行一个，例如：电视盒子、机顶盒分别填两行' : '更新管理云函数后可编辑'" />
          </el-form-item>
          <el-form-item label="付款方式">
            <el-select v-model="value.paymentMethod">
              <el-option value="offline" label="线下付款" />
              <el-option value="wechat" label="微信支付（待接入）" />
            </el-select>
          </el-form-item>
          <el-form-item label="商品状态">
            <el-select v-model="value.onSale">
              <el-option :value="true" label="上架" />
              <el-option :value="false" label="下架" />
            </el-select>
          </el-form-item>
          <el-form-item label="展示已售数量">
            <el-switch v-model="value.showSoldNum" active-text="展示" inactive-text="隐藏" />
          </el-form-item>
          <el-alert v-if="value.paymentMethod === 'wechat'" class="field-wide notice" type="warning" :closable="false"
            title="微信支付尚未接通。此付款方式可以保存到下架商品。" />
          <el-form-item label="主分类">
            <el-select v-model="value.categoryId" filterable>
              <el-option value="" label="未分类" />
              <el-option v-if="value.categoryId && !detail.choices.categories.some(({ id }) => id === value.categoryId)"
                :value="value.categoryId" :label="value.categoryId + '（现有归属）'" />
              <el-option v-for="item in detail.choices.categories" :key="item.id" :value="item.id" :label="item.name" />
            </el-select>
          </el-form-item>
          <el-form-item label="所属店铺">
            <el-select v-model="value.storeId" filterable>
              <el-option v-if="value.storeId && !(detail.choices.stores || []).some(({ id }) => id === value.storeId)"
                :value="value.storeId" :label="value.storeId + '（现有归属）'" />
              <el-option v-for="store in (detail.choices.stores || [{ id: '1', name: '德米', enabled: true }])"
                :key="store.id" :value="store.id" :label="store.name + (store.enabled === false ? '（已停用）' : '')" />
            </el-select>
          </el-form-item>
          <el-form-item label="首页栏目">
            <el-select v-model="value.homeTabKey" clearable :value-on-clear="null" placeholder="未单独指定">
              <el-option v-if="value.homeTabKey != null && !detail.choices.homeTabs.some(({ key }) => key === value.homeTabKey)"
                :value="value.homeTabKey" :label="String(value.homeTabKey) + '（现有归属）'" />
              <el-option v-for="item in detail.choices.homeTabs" :key="item.key" :value="item.key" :label="item.name" />
            </el-select>
          </el-form-item>
          <el-form-item label="主图地址" class="field-wide">
            <div class="upload-row">
              <el-input v-model="value.primaryImage" />
              <input ref="primaryInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden @change="(e) => uploadToField('primaryImage', e, false)" />
              <el-button :loading="uploadingField === 'primaryImage'" :disabled="busy || Boolean(uploadingField)" @click="primaryInput?.click()">上传主图</el-button>
            </div>
            <img v-if="/^https:\/\//.test(value.primaryImage.trim())" :src="value.primaryImage.trim()" class="upload-preview" alt="主图预览" />
          </el-form-item>
          <el-form-item label="轮播图地址（每行一个）">
            <div class="upload-stack">
              <el-input v-model="value.images" type="textarea" :rows="4" />
              <div>
                <input ref="imagesInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden @change="(e) => uploadToField('images', e, true)" />
                <el-button size="small" :loading="uploadingField === 'images'" :disabled="busy || Boolean(uploadingField)" @click="imagesInput?.click()">上传并追加轮播图</el-button>
              </div>
            </div>
          </el-form-item>
          <el-form-item label="详情图地址（每行一个）">
            <div class="upload-stack">
              <el-input v-model="value.desc" type="textarea" :rows="4" />
              <div>
                <input ref="descInput" type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple hidden @change="(e) => uploadToField('desc', e, true)" />
                <el-button size="small" :loading="uploadingField === 'desc'" :disabled="busy || Boolean(uploadingField)" @click="descInput?.click()">上传并追加详情图</el-button>
              </div>
            </div>
          </el-form-item>
        </div>
        <div class="pricing-section-head">
          <h2>商品规格</h2>
          <div class="upload-row">
            <el-input v-model.trim="uniformPoints" inputmode="numeric" placeholder="统一积分值" style="width: 130px" />
            <el-button size="small" :disabled="busy || !uniformPoints.trim()" @click="applyUniformPoints">一键填入全部规格</el-button>
          </div>
        </div>
        <el-table :data="value.prices" empty-text="暂无规格" class="notice">
          <el-table-column prop="id" label="SKU 编号" min-width="110" />
          <el-table-column label="规格" min-width="130">
            <template #default="{ $index }">{{ detail.skus[$index]?.specs || '—' }}</template>
          </el-table-column>
          <el-table-column label="可售库存" min-width="115">
            <template #default="{ $index }">
              <el-input v-model.trim="value.skuStocks[$index].stock" inputmode="numeric" aria-label="可售库存" />
            </template>
          </el-table-column>
          <el-table-column label="每件赠送积分" min-width="135">
            <template #default="{ $index }">
              <el-input v-model.trim="value.skuPoints[$index].points" inputmode="numeric" aria-label="每件赠送积分" />
            </template>
          </el-table-column>
          <el-table-column label="运费折算(件)" min-width="125">
            <template #default="{ $index }">
              <el-input v-model.trim="value.skuFreightUnits[$index].freightUnits" inputmode="decimal" placeholder="默认 1" aria-label="运费折算(件)" />
            </template>
          </el-table-column>
          <el-table-column v-if="!pricingRows.length" label="售价（元）" min-width="140">
            <template #default="{ row }"><el-input v-model="row.amount" inputmode="decimal" aria-label="规格售价（元）" /></template>
          </el-table-column>
        </el-table>
        <div class="notice">
          <div class="pricing-section-head">
            <span style="font-size: 13px; color: #606266;">补录新规格（保存后自动加入商品规格列表）</span>
            <el-button size="small" :disabled="busy || value.prices.length + newSkus.length >= 10" @click="addNewSkuRow">+ 新增规格</el-button>
          </div>
          <el-table v-if="newSkus.length" :data="newSkus" class="notice">
            <el-table-column label="规格名称" min-width="160">
              <template #default="{ row }"><el-input v-model.trim="row.name" placeholder="如：整件（10瓶/箱）" /></template>
            </el-table-column>
            <el-table-column label="单价（元）" min-width="120">
              <template #default="{ row }"><el-input v-model.trim="row.amount" inputmode="decimal" placeholder="如：95.00" /></template>
            </el-table-column>
            <el-table-column label="初始库存" min-width="110">
              <template #default="{ row }"><el-input v-model.trim="row.stock" inputmode="numeric" /></template>
            </el-table-column>
            <el-table-column label="赠送积分" min-width="110">
              <template #default="{ row }"><el-input v-model.trim="row.points" inputmode="numeric" /></template>
            </el-table-column>
            <el-table-column label="运费折算(件)" min-width="120">
              <template #default="{ row }"><el-input v-model.trim="row.freightUnits" inputmode="decimal" placeholder="默认 1" /></template>
            </el-table-column>
            <el-table-column label="操作" width="80">
              <template #default="{ $index }"><el-button link type="danger" @click="removeNewSkuRow($index)">移除</el-button></template>
            </el-table-column>
          </el-table>
        </div>
        <section v-if="Array.isArray(initial.pricingRows)" class="notice">
          <div class="pricing-section-head">
            <h2>SKU 阶梯价</h2>
            <el-select v-model="value.tierPricingMode" style="width: 190px" aria-label="阶梯计算方式">
              <el-option value="combined" label="同款混批累计" />
              <el-option value="per_sku" label="按规格独立计算" />
            </el-select>
          </div>
          <p v-if="value.tierPricingMode === 'per_sku'">每个规格按自身购买数量独立匹配阶梯价（适合「散卖/包」与「整件/箱」同商品售卖）。每个价格档可单独勾选适用规格，每个规格须保留散客 1 件基础价。</p>
          <p v-else>同商品已选规格合计达到起批量后，按对应档位的规格单价计价。散客 1 件档作为公开售价。</p>
          <el-card v-for="(tier, index) in pricingRows" :key="index" shadow="never" class="notice">
            <el-checkbox :model-value="selectedTiers.has(tier)" :aria-label="'选择价格档 ' + (index + 1)"
              @change="toggleTier(tier, $event)" />
            <div class="edit-fields">
              <el-form-item label="客户定价角色">
                <el-select v-model="tier.role">
                  <el-option value="retail" label="散客" />
                  <el-option v-if="hasLegacyRole" value="largeCustomer" label="旧版大客户" />
                  <el-option v-for="role in detail.pricingRoles" :key="role.id" :value="role.id" :label="role.name" />
                </el-select>
              </el-form-item>
              <el-form-item label="起批量（销售单位合计）">
                <el-input v-model.trim="tier.minimum" inputmode="numeric" />
              </el-form-item>
              <el-form-item v-if="value.tierPricingMode === 'per_sku'" label="适用规格（可只选部分）" class="field-wide">
                <el-select v-model="tier.skuIds" multiple placeholder="请选择本档位适用的规格" style="width: 100%">
                  <el-option v-for="sku in value.prices" :key="sku.id" :value="sku.id" :label="skuLabelById(sku.id)" />
                </el-select>
              </el-form-item>
            </div>
            <el-table :data="value.tierPricingMode === 'per_sku' ? tier.prices.filter((p) => (tier.skuIds || []).includes(p.id)) : tier.prices" empty-text="请在上方勾选本档位适用的规格">
              <el-table-column prop="id" label="SKU 编号" min-width="110" />
              <el-table-column label="规格" min-width="130">
                <template #default="{ row }">{{ skuLabelById(row.id) }}</template>
              </el-table-column>
              <el-table-column label="单价（元）" min-width="145">
                <template #default="{ row }"><el-input v-model.trim="row.amount" inputmode="decimal" placeholder="填写此规格单价" aria-label="单价（元）" /></template>
              </el-table-column>
            </el-table>
            <el-button class="notice" :disabled="initial.pricingRows.length > 0 && pricingRows.length === 1"
              @click="removeTier(index)">移除此档</el-button>
          </el-card>
          <el-button :disabled="!value.prices.length || pricingRows.length >= 30" @click="addPricingRow">添加价格档</el-button>
          <el-button type="danger" plain :disabled="Boolean(uploadingField) || !canRemoveSelectedTiers"
            @click="removeSelectedTiers">批量移除阶梯价</el-button>
        </section>
        <el-button type="primary" native-type="submit" :loading="busy" :disabled="Boolean(uploadingField) || (value.onSale && value.paymentMethod === 'wechat')">保存商品</el-button>
      </el-form>
    </el-card>
  </section>
</template>
