<script setup>
import { reactive, ref } from 'vue';

const props = defineProps({ detail: { type: Object, required: true }, busy: Boolean, searchAliasesAvailable: Boolean });
const emit = defineEmits(['back', 'save']);
const initial = props.detail.value;
const value = reactive({
  ...initial,
  searchAliases: initial.searchAliases ?? '',
  images: initial.images.join('\n'),
  desc: initial.desc.join('\n'),
  prices: initial.prices.map(({ id, price }) => ({ id, original: price, amount: price == null ? '' :
    `${Math.trunc(price / 100)}.${String(price % 100).padStart(2, '0')}` })),
});
const error = ref('');
const lines = (input) => input.split('\n').map((line) => line.trim()).filter(Boolean);

function submit() {
  error.value = '';
  const prices = [];
  for (const { id, amount, original } of value.prices) {
    const normalized = amount.trim();
    if (!normalized && original === null) {
      prices.push({ id, price: null });
      continue;
    }
    if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
      error.value = '规格售价须为非负金额，最多两位小数';
      return;
    }
    const [whole, decimal = ''] = normalized.split('.');
    const price = Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
    if (!Number.isSafeInteger(price)) {
      error.value = '规格售价超出支持范围';
      return;
    }
    prices.push({ id, price });
  }
  emit('save', {
    ...value,
    searchAliases: props.searchAliasesAvailable ? value.searchAliases : undefined,
    images: lines(value.images),
    desc: lines(value.desc),
    prices,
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
      <el-alert v-if="error" class="notice" :title="error" type="error" :closable="false" />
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
          <el-form-item label="首页栏目">
            <el-select v-model="value.homeTabKey" clearable :value-on-clear="null" placeholder="未单独指定">
              <el-option v-if="value.homeTabKey != null && !detail.choices.homeTabs.some(({ key }) => key === value.homeTabKey)"
                :value="value.homeTabKey" :label="String(value.homeTabKey) + '（现有归属）'" />
              <el-option v-for="item in detail.choices.homeTabs" :key="item.key" :value="item.key" :label="item.name" />
            </el-select>
          </el-form-item>
          <el-form-item label="主图地址" class="field-wide"><el-input v-model="value.primaryImage" /></el-form-item>
          <el-form-item label="轮播图地址（每行一个）"><el-input v-model="value.images" type="textarea" :rows="4" /></el-form-item>
          <el-form-item label="详情图地址（每行一个）"><el-input v-model="value.desc" type="textarea" :rows="4" /></el-form-item>
        </div>
        <h2>商品规格</h2>
        <el-table :data="value.prices" empty-text="暂无规格" class="notice">
          <el-table-column prop="id" label="SKU 编号" min-width="110" />
          <el-table-column label="规格" min-width="130">
            <template #default="{ $index }">{{ detail.skus[$index]?.specs || '—' }}</template>
          </el-table-column>
          <el-table-column label="可售库存" width="100">
            <template #default="{ $index }">{{ detail.skus[$index]?.stock ?? '—' }}</template>
          </el-table-column>
          <el-table-column label="售价（元）" min-width="140">
            <template #default="{ row }"><el-input v-model="row.amount" inputmode="decimal" aria-label="规格售价（元）" /></template>
          </el-table-column>
        </el-table>
        <el-button type="primary" native-type="submit" :loading="busy" :disabled="value.onSale && value.paymentMethod === 'wechat'">保存商品</el-button>
      </el-form>
    </el-card>
  </section>
</template>
