<script setup>
import { computed, onDeactivated, ref, watch } from 'vue';
import { ElMessageBox } from 'element-plus';
import { showSuccess } from './toast';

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
  { key: 'shipping', label: '运费配置' },
  { key: 'promotions', label: '商品专场' },
];
const tabs = computed(() => props.expanded ? [...basicTabs, ...extraTabs] : basicTabs);
const reasonGroups = [
  { key: '1', label: '已收到货' }, { key: '2', label: '未收到货' }, { key: 'default', label: '通用原因' },
];
const selected = ref('home');
const form = ref(null);
const revision = ref('');
const selectedRows = ref(new Set());
const promoList = ref([]);
const promoAllGoods = ref([]);
const activePromoId = ref('0');
const addPromoSpuId = ref('');
const currentPromo = computed(() => promoList.value.find((p) => p.id === activePromoId.value) || null);
const currentPromoGoods = computed(() => {
  if (!currentPromo.value) return [];
  const map = new Map(promoAllGoods.value.map((g) => [g.spuId, g]));
  return currentPromo.value.spuIds.map((spuId) => map.get(spuId) || { spuId, title: `已下架商品 (${spuId})`, minSalePrice: 0 });
});
const availablePromoGoods = computed(() => {
  const used = new Set(currentPromo.value?.spuIds || []);
  return promoAllGoods.value.filter((g) => !used.has(g.spuId));
});
onDeactivated(() => selectedRows.value.clear());
const toLines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean);
let nextTabUid = 0;
const withTabUid = (tab) => ({ key: tab.key ?? '', text: tab.text ?? '', _uid: nextTabUid++ });

async function read(key) {
  form.value = null;
  selectedRows.value.clear();
  if (key === 'promotions') {
    const data = await props.call('promotions.list');
    applyPromotions(data);
    return;
  }
  if (key === 'shipping') {
    const [settingsData, promoData] = await Promise.all([
      props.call('settings.get', { key }),
      props.call('promotions.list').catch(() => ({ allGoods: [] })),
    ]);
    promoAllGoods.value = Array.isArray(promoData?.allGoods) ? promoData.allGoods : [];
    applySettings(settingsData);
    return;
  }
  // Public records can be read through PGDoc. Use the admin endpoint for other forms
  // and when permissions, missing records or conflicts prevent a direct read.
  const publicData = await props.readPublic(key).catch(() => null);
  applySettings(publicData ?? await props.call('settings.get', { key }));
}

function applyPromotions(data) {
  promoList.value = Array.isArray(data?.promotions) ? data.promotions.map((p) => ({ ...p, spuIds: [...(p.spuIds || [])] })) : [];
  promoAllGoods.value = Array.isArray(data?.allGoods) ? data.allGoods : [];
  if (!promoList.value.some((p) => p.id === activePromoId.value)) {
    activePromoId.value = promoList.value[0]?.id || '';
  }
  addPromoSpuId.value = '';
  form.value = { _isPromotions: true };
}

function movePromoGoods(index, offset) {
  const promo = currentPromo.value;
  if (!promo) return;
  const target = index + offset;
  if (target < 0 || target >= promo.spuIds.length) return;
  const next = [...promo.spuIds];
  [next[index], next[target]] = [next[target], next[index]];
  promo.spuIds = next;
}

function removePromoGoods(spuId) {
  const promo = currentPromo.value;
  if (!promo || promo.spuIds.length <= 1) return;
  promo.spuIds = promo.spuIds.filter((id) => id !== spuId);
}

function addPromoGoods() {
  const promo = currentPromo.value;
  if (!promo || !addPromoSpuId.value) return;
  if (!promo.spuIds.includes(addPromoSpuId.value)) {
    promo.spuIds = [...promo.spuIds, addPromoSpuId.value];
  }
  addPromoSpuId.value = '';
}

function applySettings(data) {
  selectedRows.value.clear();
  revision.value = data.revision;
  const tabList = Array.isArray(data.settings.tabList) ? data.settings.tabList.map(withTabUid) : [];
  form.value = {
    ...data.settings,
    pickupAddress: typeof data.settings.pickupAddress === 'string' && data.settings.pickupAddress.trim()
      ? data.settings.pickupAddress.trim() : '广州市花都区雅瑶综合市场 A10栋13档',
    tabList,
    defaultTabKey: tabList.some((tab) => tab.key !== '' && tab.key === data.settings.defaultTabKey)
      ? data.settings.defaultTabKey : null,
    swiper: Array.isArray(data.settings.swiper) ? data.settings.swiper.join('\n') : '',
    popularWords: Array.isArray(data.settings.popularWords) ? data.settings.popularWords.join('\n') : '',
    depositYuan: (data.settings.depositAmount ?? 0) / 100,
    baseFeeYuan: (data.settings.baseFee ?? 1500) / 100,
    freeAmountYuan: (data.settings.freeAmountThreshold ?? 15000) / 100,
    freeQtyThreshold: Number(data.settings.freeQtyThreshold ?? 5),
    freeQtySpuIds: Array.isArray(data.settings.freeQtySpuIds) ? [...data.settings.freeQtySpuIds] : [],
    deliveryRegionsText: Array.isArray(data.settings.deliveryRegions) ? data.settings.deliveryRegions.join('\n') : '',
    excludedRegionsText: Array.isArray(data.settings.excludedRegions) ? data.settings.excludedRegions.join('\n') : '',
    outOfRegionPolicy: data.settings.outOfRegionPolicy === 'block' ? 'block' : 'charge',
    distanceEnabled: data.settings.distanceEnabled === true,
    amapMode: data.settings.amapMode === 'drive' ? 'drive' : 'region',
    originAddress: typeof data.settings.originAddress === 'string' && data.settings.originAddress.trim()
      ? data.settings.originAddress.trim() : '广州市花都区雅瑶综合市场 A10栋13档',
    freeDriveMinutes: Number(data.settings.freeDriveMinutes ?? 30),
    freeDistanceKm: Number(data.settings.freeDistanceKm ?? 0),
    maxDistanceKm: Number(data.settings.maxDistanceKm ?? 0),
  };
}

function addHomeTab() {
  form.value.tabList.push(withTabUid({ key: '', text: '' }));
}

function toggleRow(row, checked) {
  if (checked) selectedRows.value.add(row);
  else selectedRows.value.delete(row);
}

function selectedCount(rows) {
  return rows.filter(row => selectedRows.value.has(row)).length;
}

function removeRows(key, targets) {
  const rows = form.value[key];
  const remaining = rows.filter(row => !targets.includes(row));
  if (key === 'tabList' && !remaining.length) return;
  form.value[key] = remaining;
  for (const row of targets) selectedRows.value.delete(row);
  if (key === 'tabList' && targets.some(row => row.key !== '' && row.key === form.value.defaultTabKey)) {
    form.value.defaultTabKey = null;
  }
}

function removeSelectedRows(key, label) {
  if (props.busy) return;
  const rows = form.value[key];
  const targets = rows.filter(row => selectedRows.value.has(row));
  if (!targets.length || (key === 'tabList' && targets.length === rows.length)) return;
  return props.run(async () => {
    const confirmed = await ElMessageBox.confirm(
      `确定从草稿移除选中的 ${targets.length} 项${label}？保存设置后生效。`, '批量移除',
      { type: 'warning', confirmButtonText: '移除', cancelButtonText: '取消' },
    ).then(() => true, () => false);
    if (confirmed) removeRows(key, targets);
  });
}

function load(key) {
  selected.value = key;
  return props.run(() => read(key));
}

function move(index, offset) {
  const list = form.value.tabList;
  const other = index + offset;
  [list[index], list[other]] = [list[other], list[index]];
}

function settingsPayload(key, draft) {
  switch (key) {
    case 'home': return { swiper: toLines(draft.swiper), tabList: draft.tabList.map(({ key, text }) => ({ key, text })),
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
    case 'shipping':
      if (!Number.isFinite(draft.baseFeeYuan) || !Number.isFinite(draft.freeAmountYuan) ||
          !Number.isSafeInteger(Number(draft.freeQtyThreshold))) {
        throw new Error('请填写有效的运费金额和件数门槛');
      }
      const pickupAddress = String(draft.pickupAddress || '').trim();
      if (!pickupAddress || pickupAddress.length > 120) {
        throw new Error('请填写到店自提地址（最多 120 字）');
      }
      return {
        mode: draft.mode,
        promoLabel: String(draft.promoLabel || '').trim(),
        pickupAddress,
        baseFee: Math.round(draft.baseFeeYuan * 100),
        freeAmountThreshold: Math.round(draft.freeAmountYuan * 100),
        freeQtyThreshold: Number(draft.freeQtyThreshold),
        freeQtySpuIds: Array.isArray(draft.freeQtySpuIds) ? [...draft.freeQtySpuIds] : [],
        deliveryRegions: toLines(draft.deliveryRegionsText || ''),
        excludedRegions: toLines(draft.excludedRegionsText || ''),
        outOfRegionPolicy: draft.outOfRegionPolicy === 'block' ? 'block' : 'charge',
        distanceEnabled: Boolean(draft.distanceEnabled),
        amapMode: draft.amapMode === 'drive' ? 'drive' : 'region',
        originAddress: String(draft.originAddress || '').trim() || '广州市花都区雅瑶综合市场 A10栋13档',
        freeDriveMinutes: Number(draft.freeDriveMinutes ?? 30),
        freeDistanceKm: Math.round(Number(draft.freeDistanceKm ?? 0) * 10) / 10,
        maxDistanceKm: Math.round(Number(draft.maxDistanceKm ?? 0) * 10) / 10,
      };
    default: throw new Error('未知的设置项');
  }
}

function save() {
  return props.run(async () => {
    const key = selected.value;
    if (key === 'promotions') {
      const promo = currentPromo.value;
      if (!promo) return;
      const saved = await props.call('promotions.save', { id: promo.id, spuIds: promo.spuIds });
      showSuccess('专场排序已保存');
      applyPromotions(saved);
      return;
    }
    const value = settingsPayload(key, form.value);
    const saved = await props.call('settings.save', { key, value, revision: revision.value });
    showSuccess('设置已保存');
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
    <el-button v-if="!form && !busy" @click="load(selected)">重新加载设置</el-button>
    <el-card v-if="form" shadow="never">
      <el-form label-position="top" :disabled="busy" @submit.prevent="save">
        <template v-if="selected === 'home'">
          <el-form-item label="首页轮播图片（每行一个地址）"><el-input v-model="form.swiper" type="textarea" :rows="5" /></el-form-item>
          <el-form-item v-if="expanded" label="首页活动图地址"><el-input v-model="form.activityImg" clearable placeholder="留空则隐藏活动图" /></el-form-item>
          <h2>首页栏目</h2>
          <el-form-item label="默认展示栏目">
            <el-select v-model="form.defaultTabKey" clearable :value-on-clear="null" :disabled="!homeDefaultTab"
              :placeholder="homeDefaultTab ? '沿用原首页默认规则' : '更新管理云函数后可配置'">
              <el-option v-for="tab in form.tabList.filter((item) => item.key !== '')" :key="tab.key" :value="tab.key" :label="tab.text || String(tab.key)" />
            </el-select>
          </el-form-item>
          <div v-for="(tab, index) in form.tabList" :key="tab._uid" class="setting-row home-tab-row">
            <el-checkbox :model-value="selectedRows.has(tab)" :aria-label="'选择栏目 ' + (index + 1)"
              @change="toggleRow(tab, $event)" />
            <el-input v-model="tab.text" :maxlength="40" placeholder="输入栏目名称" :aria-label="'栏目名称 ' + (index + 1)" />
            <el-button :disabled="index === 0" @click="move(index, -1)">上移</el-button>
            <el-button :disabled="index === form.tabList.length - 1" @click="move(index, 1)">下移</el-button>
            <el-button type="danger" plain :disabled="form.tabList.length <= 1" @click="removeRows('tabList', [tab])">移除</el-button>
          </div>
          <div class="notice">
            <el-button :disabled="form.tabList.length >= 40" @click="addHomeTab">添加栏目</el-button>
            <el-button type="danger" plain
              :disabled="!selectedCount(form.tabList) || selectedCount(form.tabList) === form.tabList.length"
              @click="removeSelectedRows('tabList', '首页栏目')">批量移除栏目</el-button>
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
                <el-checkbox :model-value="selectedRows.has(item)" :aria-label="group.label + '选择原因 ' + (index + 1)"
                  @change="toggleRow(item, $event)" />
                <el-input v-model="item.desc" :maxlength="100" :aria-label="group.label + '原因 ' + (index + 1)" />
                <el-button @click="removeRows(group.key, [item])">移除</el-button>
              </div>
              <el-button :disabled="form[group.key].length >= 40" @click="form[group.key].push({ desc: '' })">添加原因</el-button>
              <el-button type="danger" plain :disabled="!selectedCount(form[group.key])"
                @click="removeSelectedRows(group.key, '售后原因')">批量移除原因</el-button>
            </div>
          </el-form-item>
        </template>
        <template v-else-if="selected === 'deliveryCompanies'">
          <el-form-item label="退货物流公司">
            <div class="setting-list">
              <p v-if="!form.companies.length">暂无配置</p>
              <div v-for="(item, index) in form.companies" :key="index" class="setting-row">
                <el-checkbox :model-value="selectedRows.has(item)" :aria-label="'选择物流公司 ' + (index + 1)"
                  @change="toggleRow(item, $event)" />
                <el-input v-model="item.code" :disabled="!item.isNew" :maxlength="32" placeholder="公司代码" aria-label="公司代码" />
                <el-input v-model="item.name" :maxlength="60" placeholder="公司名称" aria-label="公司名称" />
                <el-button @click="removeRows('companies', [item])">移除</el-button>
              </div>
              <el-button :disabled="form.companies.length >= 80"
                @click="form.companies.push({ code: '', name: '', isNew: true })">添加物流公司</el-button>
              <el-button type="danger" plain :disabled="!selectedCount(form.companies)"
                @click="removeSelectedRows('companies', '退货物流公司')">批量移除物流公司</el-button>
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
        <template v-else-if="selected === 'shipping'">
          <el-alert class="notice" type="info" :closable="false"
            title="开业期间建议选「开业活动免运费」，下单页与订单详情会显示活动文案；后续随时切换为「按规则收运费」。" />
          <el-form-item label="运费模式">
            <el-radio-group v-model="form.mode">
              <el-radio-button value="promo_free">开业活动免运费</el-radio-button>
              <el-radio-button value="rule">按规则收运费</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-form-item label="免运费展示文案（活动/近郊免运）">
            <el-input v-model="form.promoLabel" :maxlength="24" placeholder="开业活动免运费" style="width: 320px;" />
          </el-form-item>
          <el-form-item label="到店自提地址（客户选到店自提时展示）">
            <el-input v-model="form.pickupAddress" :maxlength="120" placeholder="广州市花都区雅瑶综合市场 A10栋13档" style="max-width: 420px;" />
          </el-form-item>
          <el-form-item label="基础运费（元）">
            <el-input-number v-model="form.baseFeeYuan" :min="0" :max="10000" :precision="2" :step="1" />
          </el-form-item>
          <el-form-item label="满额免运费门槛（元，填 0 关闭）">
            <el-input-number v-model="form.freeAmountYuan" :min="0" :max="1000000" :precision="2" :step="10" />
          </el-form-item>
          <el-form-item label="满件免运费门槛（件，填 0 关闭）">
            <el-input-number v-model="form.freeQtyThreshold" :min="0" :max="10000" :step="1" />
          </el-form-item>
          <el-form-item label="计入「满件免运费」的商品（不勾选则全店商品都计入）">
            <el-checkbox-group v-model="form.freeQtySpuIds" style="display:flex;flex-direction:column;gap:6px;">
              <el-checkbox v-for="g in promoAllGoods" :key="g.spuId" :label="g.spuId">
                {{ g.title }}
              </el-checkbox>
            </el-checkbox-group>
            <p v-if="!promoAllGoods.length" style="color:#8c99a8;font-size:12px;">暂无可选在售商品</p>
          </el-form-item>
          <el-form-item label="配送 / 免运地区范围（每行一个，支持用空格组合防撞词，如：花都区、白云区 人和；留空表示不限地区）">
            <el-input v-model="form.deliveryRegionsText" type="textarea" :rows="4"
              placeholder="例如：&#10;花都区&#10;白云区 人和&#10;白云区 江高" style="max-width: 420px;" />
          </el-form-item>
          <el-form-item label="排除地区（不享受近郊免运，每行一个，优先于上方范围）">
            <el-input v-model="form.excludedRegionsText" type="textarea" :rows="3"
              placeholder="例如：&#10;梯面&#10;赤坭" style="max-width: 420px;" />
          </el-form-item>
          <el-form-item label="超出地区范围处理方式">
            <el-radio-group v-model="form.outOfRegionPolicy">
              <el-radio-button value="charge">按运费规则收费（规则模式下满额/满件仍可免运）</el-radio-button>
              <el-radio-button value="block">暂不支持配送（拦截下单）</el-radio-button>
            </el-radio-group>
          </el-form-item>
          <el-divider content-position="left">高德精准地址识别（可选按车程计费）</el-divider>
          <el-alert class="notice" type="info" :closable="false"
            title="默认推荐「精确识别镇街并匹配上方免运地区」：客户没写镇名（如只填小区/村名），系统也会用高德查出真实街道/镇后再匹配上方免运列表；识别失败自动回退原地址关键词。按驾车车程/公里数功能保留为高级选项。" />
          <el-form-item label="启用高德精准地址识别">
            <el-switch v-model="form.distanceEnabled" />
          </el-form-item>
          <template v-if="form.distanceEnabled">
            <el-form-item label="高德校验方式">
              <el-radio-group v-model="form.amapMode">
                <el-radio-button value="region">精确识别镇街匹配上方免运地区（推荐）</el-radio-button>
                <el-radio-button value="drive">按驾车时长 / 公里数判定（高级预留）</el-radio-button>
              </el-radio-group>
            </el-form-item>
            <template v-if="form.amapMode === 'drive'">
              <el-form-item label="档口起点地址">
                <el-input v-model="form.originAddress" :maxlength="120" placeholder="广州市花都区雅瑶综合市场 A10栋13档" style="max-width: 420px;" />
              </el-form-item>
              <el-form-item label="车程免运上限（分钟，填 0 关闭）">
                <el-input-number v-model="form.freeDriveMinutes" :min="0" :max="300" :step="5" />
              </el-form-item>
              <el-form-item label="距离免运上限（公里，填 0 关闭；与车程满足其一即免运）">
                <el-input-number v-model="form.freeDistanceKm" :min="0" :max="200" :precision="1" :step="1" />
              </el-form-item>
              <el-form-item label="最远配送距离（公里，填 0 不拦截）">
                <el-input-number v-model="form.maxDistanceKm" :min="0" :max="1000" :precision="1" :step="5" />
              </el-form-item>
            </template>
          </template>
        </template>
        <template v-else-if="selected === 'promotions'">
          <el-alert class="notice" type="info" :closable="false" title="调整专场商品的展示顺序，保存后小程序首页「立即订货」与轮播图专场立即生效。" />
          <el-form-item label="选择专场">
            <el-select v-model="activePromoId" style="width: 340px;">
              <el-option v-for="p in promoList" :key="p.id" :value="p.id" :label="p.label" />
            </el-select>
          </el-form-item>
          <template v-if="currentPromo">
            <div v-for="(item, index) in currentPromoGoods" :key="item.spuId" class="setting-row" style="display:flex;align-items:center;gap:12px;margin-bottom:10px;">
              <span style="width:28px;color:#667085;">{{ index + 1 }}.</span>
              <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                {{ item.title }}
                <small style="color:#8c99a8;margin-left:8px;">¥{{ ((Number(item.minSalePrice) || 0) / 100).toFixed(2) }}</small>
              </span>
              <el-button :disabled="index === 0" @click="movePromoGoods(index, -1)">上移</el-button>
              <el-button :disabled="index === currentPromoGoods.length - 1" @click="movePromoGoods(index, 1)">下移</el-button>
              <el-button type="danger" plain :disabled="currentPromoGoods.length <= 1" @click="removePromoGoods(item.spuId)">移除</el-button>
            </div>
            <div v-if="availablePromoGoods.length" style="display:flex;align-items:center;gap:10px;margin:14px 0 18px;">
              <el-select v-model="addPromoSpuId" placeholder="选择要添加的在售商品" style="width: 320px;" clearable>
                <el-option v-for="g in availablePromoGoods" :key="g.spuId" :value="g.spuId" :label="g.title" />
              </el-select>
              <el-button :disabled="!addPromoSpuId" @click="addPromoGoods">添加到专场</el-button>
            </div>
          </template>
        </template>
        <el-button type="primary" native-type="submit" :loading="busy">{{ selected === 'promotions' ? '保存排序' : '保存设置' }}</el-button>
      </el-form>
    </el-card>
  </section>
</template>
