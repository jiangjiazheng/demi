<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({ call: Function, run: Function, busy: Boolean, expanded: Boolean, homeDefaultTab: Boolean, readPublic: Function });
const basicTabs = [
  { key: 'home', label: '首页设置' },
  { key: 'searchPopular', label: '热门搜索' },
  { key: 'customerService', label: '客服设置' },
];
const extraTabs = [
  { key: 'rightsReasons', label: '售后原因' },
  { key: 'deliveryCompanies', label: '退货物流' },
  { key: 'payment_config', label: '支付配置' },
];
const tabs = computed(() => props.expanded ? [...basicTabs, ...extraTabs] : basicTabs);
const reasonGroups = [
  { key: '1', label: '已收到货' }, { key: '2', label: '未收到货' }, { key: 'default', label: '通用原因' },
];
const selected = ref('home');
const form = ref(null);
const revision = ref('');
const message = ref('');
const toLines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean);

async function read(key) {
  form.value = null;
  // Public records can be read through PGDoc. Use the admin endpoint for other forms
  // and when permissions, missing records or conflicts prevent a direct read.
  const publicData = await props.readPublic(key).catch(() => null);
  applySettings(publicData ?? await props.call('settings.get', { key }));
}

function applySettings(data) {
  revision.value = data.revision;
  form.value = {
    ...data.settings,
    defaultTabKey: data.settings.tabList?.some(tab => tab.key === data.settings.defaultTabKey)
      ? data.settings.defaultTabKey : null,
    swiper: Array.isArray(data.settings.swiper) ? data.settings.swiper.join('\n') : '',
    popularWords: Array.isArray(data.settings.popularWords) ? data.settings.popularWords.join('\n') : '',
    depositYuan: (data.settings.depositAmount ?? 0) / 100,
  };
}

function load(key) {
  selected.value = key;
  message.value = '';
  return props.run(() => read(key));
}

function move(index, offset) {
  const list = form.value.tabList;
  const other = index + offset;
  [list[index], list[other]] = [list[other], list[index]];
}

function settingsPayload(key, draft) {
  switch (key) {
    case 'home': return { swiper: toLines(draft.swiper), tabList: draft.tabList,
      ...(props.expanded ? { activityImg: draft.activityImg.trim() } : {}),
      ...(props.homeDefaultTab ? { defaultTabKey: draft.defaultTabKey } : {}) };
    case 'searchPopular': return { popularWords: toLines(draft.popularWords) };
    case 'customerService': return { servicePhone: draft.servicePhone, serviceTimeDuration: draft.serviceTimeDuration };
    case 'rightsReasons': return Object.fromEntries(reasonGroups.map(({ key }) => [key, draft[key]]));
    case 'deliveryCompanies': return { companies: draft.companies.map(({ code, name }) => ({ code, name })) };
    case 'payment_config':
      if (!Number.isFinite(draft.depositYuan) || !Number.isSafeInteger(draft.depositRate)) {
        throw new Error('请填写有效的定金金额和比例');
      }
      return { depositType: draft.depositType, depositRate: draft.depositRate,
        depositAmount: Math.round(draft.depositYuan * 100) };
    default: throw new Error('未知的设置项');
  }
}

function save() {
  return props.run(async () => {
    const key = selected.value;
    const value = settingsPayload(key, form.value);
    const saved = await props.call('settings.save', { key, value, revision: revision.value });
    message.value = '设置已保存';
    if (saved?.revision) applySettings(saved);
    else await read(key);
  });
}

const stop = watch(() => props.busy, (busy) => {
  if (!busy) {
    stop();
    void load(selected.value);
  }
});
if (!props.busy) {
  stop();
  void load(selected.value);
}
</script>

<template>
  <section>
    <h1>店铺设置</h1>
    <el-alert v-if="!expanded" class="notice" type="info" :closable="false"
      title="活动图、售后、退货物流和支付配置需要更新云函数后使用" />
    <div class="settings-buttons">
      <el-button v-for="tab in tabs" :key="tab.key" :type="selected === tab.key ? 'primary' : 'default'"
        :disabled="busy" @click="load(tab.key)">{{ tab.label }}</el-button>
    </div>
    <el-alert v-if="message" :title="message" type="success" class="notice" :closable="false" />
    <el-card v-if="form" shadow="never">
      <el-form label-position="top" :disabled="busy" @submit.prevent="save">
        <template v-if="selected === 'home'">
          <el-form-item label="首页轮播图片（每行一个地址）"><el-input v-model="form.swiper" type="textarea" :rows="5" /></el-form-item>
          <el-form-item v-if="expanded" label="首页活动图地址"><el-input v-model="form.activityImg" clearable placeholder="留空则隐藏活动图" /></el-form-item>
          <h2>首页栏目</h2>
          <el-form-item label="默认展示栏目">
            <el-select v-model="form.defaultTabKey" clearable :value-on-clear="null" :disabled="!homeDefaultTab"
              :placeholder="homeDefaultTab ? '沿用原首页默认规则' : '更新管理云函数后可配置'">
              <el-option v-for="tab in form.tabList" :key="tab.key" :value="tab.key" :label="tab.text" />
            </el-select>
          </el-form-item>
          <div v-for="(tab, index) in form.tabList" :key="tab.key" class="setting-row">
            <el-input v-model="tab.text" :maxlength="40" :aria-label="'栏目名称 ' + (index + 1)" />
            <el-button :disabled="index === 0" @click="move(index, -1)">上移</el-button>
            <el-button :disabled="index === form.tabList.length - 1" @click="move(index, 1)">下移</el-button>
          </div>
        </template>
        <el-form-item v-else-if="selected === 'searchPopular'" label="热门搜索词（每行一个）">
          <el-input v-model="form.popularWords" type="textarea" :rows="6" />
        </el-form-item>
        <template v-else-if="selected === 'customerService'">
          <el-form-item label="客服电话"><el-input v-model="form.servicePhone" type="tel" :maxlength="32" /></el-form-item>
          <el-form-item label="客服服务时间"><el-input v-model="form.serviceTimeDuration" :maxlength="120" /></el-form-item>
        </template>
        <template v-else-if="selected === 'rightsReasons'">
          <el-form-item v-for="group in reasonGroups" :key="group.key" :label="group.label">
            <div class="setting-list">
              <div v-for="(item, index) in form[group.key]" :key="item.id || index" class="setting-row">
                <el-input v-model="item.desc" :maxlength="100" :aria-label="group.label + '原因 ' + (index + 1)" />
                <el-button @click="form[group.key].splice(index, 1)">移除</el-button>
              </div>
              <el-button :disabled="form[group.key].length >= 40" @click="form[group.key].push({ desc: '' })">添加原因</el-button>
            </div>
          </el-form-item>
        </template>
        <template v-else-if="selected === 'deliveryCompanies'">
          <el-form-item label="退货物流公司">
            <div class="setting-list">
              <p v-if="!form.companies.length">暂无配置</p>
              <div v-for="(item, index) in form.companies" :key="index" class="setting-row">
                <el-input v-model="item.code" :disabled="!item.isNew" :maxlength="32" placeholder="公司代码" aria-label="公司代码" />
                <el-input v-model="item.name" :maxlength="60" placeholder="公司名称" aria-label="公司名称" />
                <el-button @click="form.companies.splice(index, 1)">移除</el-button>
              </div>
              <el-button :disabled="form.companies.length >= 80"
                @click="form.companies.push({ code: '', name: '', isNew: true })">添加物流公司</el-button>
            </div>
          </el-form-item>
        </template>
        <template v-else-if="selected === 'payment_config'">
          <el-alert class="notice" type="info" :closable="false" title="当前启用线下付款，微信支付与定金未接通。以下配置仅保存草稿。" />
          <el-form-item label="定金类型">
            <el-select v-model="form.depositType"><el-option :value="1" label="按比例" /><el-option :value="2" label="固定金额" /></el-select>
          </el-form-item>
          <el-form-item label="定金比例（%）"><el-input type="number" v-model.number="form.depositRate" min="1" max="100" step="1" /></el-form-item>
          <el-form-item label="固定定金（元）"><el-input type="number" v-model.number="form.depositYuan" min="0" max="1000000" step="0.01" /></el-form-item>
        </template>
        <el-button type="primary" native-type="submit" :loading="busy">保存设置</el-button>
      </el-form>
    </el-card>
  </section>
</template>
