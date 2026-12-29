const { randomUUID } = require('node:crypto');
const { token, first, url, list, findConfig, configValue } = require('./catalog');

const settings = 'wholesale_settings';
const ok = (data) => ({ code: 'OK', data });
const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
const conflict = () => ({ code: 'CONFLICT', message: '设置已变更或存在重复记录，请重新加载后再保存' });
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.trim().length <= max;
const array = (value) => Array.isArray(value) ? value : [];
const legacyReasonKeys = { 1: 'returnReasons', 2: 'refundReasons' };
const reasonGroups = ['1', '2', 'default'];
const lockedPayment = { enableOfflinePay: true, enableWechatPay: false, enableDepositPay: false };
const depositDefaults = { depositType: 1, depositRate: 10, depositAmount: 0 };
const shippingDefaults = {
  mode: 'promo_free',
  promoLabel: '开业活动免运费',
  pickupAddress: '广州市花都区雅瑶综合市场 A10栋13档',
  baseFee: 1500,
  freeAmountThreshold: 15000,
  freeQtyThreshold: 5,
  freeQtySpuIds: [],
  deliveryRegions: [],
  excludedRegions: [],
  outOfRegionPolicy: 'charge',
  distanceEnabled: false,
  amapMode: 'region',
  originAddress: '广州市花都区雅瑶综合市场 A10栋13档',
  freeDriveMinutes: 30,
  freeDistanceKm: 0,
  maxDistanceKm: 0,
};

function shippingFields(raw) {
  return {
    mode: raw.mode === 'rule' ? 'rule' : shippingDefaults.mode,
    promoLabel: typeof raw.promoLabel === 'string' && raw.promoLabel.trim() ? raw.promoLabel.trim() : shippingDefaults.promoLabel,
    pickupAddress: typeof raw.pickupAddress === 'string' && raw.pickupAddress.trim()
      ? raw.pickupAddress.trim().slice(0, 120)
      : shippingDefaults.pickupAddress,
    baseFee: Number.isSafeInteger(Number(raw.baseFee)) && Number(raw.baseFee) >= 0 ? Number(raw.baseFee) : shippingDefaults.baseFee,
    freeAmountThreshold: Number.isSafeInteger(Number(raw.freeAmountThreshold)) && Number(raw.freeAmountThreshold) >= 0
      ? Number(raw.freeAmountThreshold) : shippingDefaults.freeAmountThreshold,
    freeQtyThreshold: Number.isSafeInteger(Number(raw.freeQtyThreshold)) && Number(raw.freeQtyThreshold) >= 0
      ? Number(raw.freeQtyThreshold) : shippingDefaults.freeQtyThreshold,
    freeQtySpuIds: Array.isArray(raw.freeQtySpuIds)
      ? [...new Set(raw.freeQtySpuIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 100)
      : [],
    deliveryRegions: Array.isArray(raw.deliveryRegions)
      ? [...new Set(raw.deliveryRegions.map((v) => String(v || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 50)
      : [],
    excludedRegions: Array.isArray(raw.excludedRegions)
      ? [...new Set(raw.excludedRegions.map((v) => String(v || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 50)
      : [],
    outOfRegionPolicy: raw.outOfRegionPolicy === 'block' ? 'block' : 'charge',
    distanceEnabled: raw.distanceEnabled === true,
    amapMode: raw.amapMode === 'drive' ? 'drive' : 'region',
    originAddress: typeof raw.originAddress === 'string' && raw.originAddress.trim()
      ? raw.originAddress.trim().slice(0, 120)
      : shippingDefaults.originAddress,
    freeDriveMinutes: Number.isSafeInteger(Number(raw.freeDriveMinutes)) && Number(raw.freeDriveMinutes) >= 0 && Number(raw.freeDriveMinutes) <= 300
      ? Number(raw.freeDriveMinutes) : shippingDefaults.freeDriveMinutes,
    freeDistanceKm: Number.isFinite(Number(raw.freeDistanceKm)) && Number(raw.freeDistanceKm) >= 0 && Number(raw.freeDistanceKm) <= 200
      ? Math.round(Number(raw.freeDistanceKm) * 10) / 10 : shippingDefaults.freeDistanceKm,
    maxDistanceKm: Number.isFinite(Number(raw.maxDistanceKm)) && Number(raw.maxDistanceKm) >= 0 && Number(raw.maxDistanceKm) <= 1000
      ? Math.round(Number(raw.maxDistanceKm) * 10) / 10 : shippingDefaults.maxDistanceKm,
  };
}

function mergeShipping(value, raw) {
  if (!['promo_free', 'rule'].includes(value.mode)) return null;
  if (typeof value.promoLabel !== 'string' || !value.promoLabel.trim() || value.promoLabel.trim().length > 24) return null;
  const pickupAddress = value.pickupAddress === undefined
    ? (typeof raw?.pickupAddress === 'string' && raw.pickupAddress.trim()
      ? raw.pickupAddress.trim().slice(0, 120)
      : shippingDefaults.pickupAddress)
    : value.pickupAddress;
  if (typeof pickupAddress !== 'string' || !pickupAddress.trim() || pickupAddress.trim().length > 120) return null;
  if (!Number.isSafeInteger(value.baseFee) || value.baseFee < 0 || value.baseFee > 1000000) return null;
  if (!Number.isSafeInteger(value.freeAmountThreshold) || value.freeAmountThreshold < 0 || value.freeAmountThreshold > 100000000) return null;
  if (!Number.isSafeInteger(value.freeQtyThreshold) || value.freeQtyThreshold < 0 || value.freeQtyThreshold > 10000) return null;
  if (!Array.isArray(value.freeQtySpuIds) || value.freeQtySpuIds.length > 100 ||
      value.freeQtySpuIds.some((id) => typeof id !== 'string' || !id.trim() || id.length > 128)) return null;
  const regions = value.deliveryRegions === undefined ? [] : value.deliveryRegions;
  if (!Array.isArray(regions) || regions.length > 50 ||
      regions.some((r) => typeof r !== 'string' || !r.trim() || r.trim().length > 32)) return null;
  const excluded = value.excludedRegions === undefined ? [] : value.excludedRegions;
  if (!Array.isArray(excluded) || excluded.length > 50 ||
      excluded.some((r) => typeof r !== 'string' || !r.trim() || r.trim().length > 32)) return null;
  const policy = value.outOfRegionPolicy === undefined ? 'charge' : value.outOfRegionPolicy;
  if (!['charge', 'block'].includes(policy)) return null;
  const distanceEnabled = value.distanceEnabled === undefined ? false : value.distanceEnabled;
  if (typeof distanceEnabled !== 'boolean') return null;
  const amapMode = value.amapMode === undefined ? 'region' : value.amapMode;
  if (!['region', 'drive'].includes(amapMode)) return null;
  const originAddress = value.originAddress === undefined ? shippingDefaults.originAddress : value.originAddress;
  if (typeof originAddress !== 'string' || !originAddress.trim() || originAddress.trim().length > 120) return null;
  const freeDriveMinutes = value.freeDriveMinutes === undefined ? shippingDefaults.freeDriveMinutes : value.freeDriveMinutes;
  if (!Number.isSafeInteger(freeDriveMinutes) || freeDriveMinutes < 0 || freeDriveMinutes > 300) return null;
  const validKm = (num, max) => typeof num === 'number' && Number.isFinite(num) && num >= 0 && num <= max &&
    Math.abs(Math.round(num * 10) - num * 10) < 1e-6;
  const freeDistanceKm = value.freeDistanceKm === undefined ? shippingDefaults.freeDistanceKm : value.freeDistanceKm;
  if (!validKm(freeDistanceKm, 200)) return null;
  const maxDistanceKm = value.maxDistanceKm === undefined ? shippingDefaults.maxDistanceKm : value.maxDistanceKm;
  if (!validKm(maxDistanceKm, 1000)) return null;
  return {
    ...(object(raw) ? raw : {}),
    mode: value.mode,
    promoLabel: value.promoLabel.trim(),
    pickupAddress: pickupAddress.trim(),
    baseFee: value.baseFee,
    freeAmountThreshold: value.freeAmountThreshold,
    freeQtyThreshold: value.freeQtyThreshold,
    freeQtySpuIds: [...new Set(value.freeQtySpuIds.map((id) => id.trim()))],
    deliveryRegions: [...new Set(regions.map((r) => r.trim()))],
    excludedRegions: [...new Set(excluded.map((r) => r.trim()))],
    outOfRegionPolicy: policy,
    distanceEnabled,
    amapMode,
    originAddress: originAddress.trim(),
    freeDriveMinutes,
    freeDistanceKm: Math.round(freeDistanceKm * 10) / 10,
    maxDistanceKm: Math.round(maxDistanceKm * 10) / 10,
  };
}

function homeFields(raw) {
  return {
    swiper: array(raw.swiper),
    tabList: array(raw.tabList).map(({ key, text }) => ({ key, text })),
    activityImg: typeof raw.activityImg === 'string' ? raw.activityImg : '',
    defaultTabKey: raw.defaultTabKey ?? null,
  };
}

function mergeHome(value, raw) {
  const before = array(raw.tabList);
  const activityImg = value.activityImg === undefined ? undefined : value.activityImg;
  if ((activityImg !== undefined && activityImg !== '' && activityImg !== raw.activityImg && !url(activityImg)) ||
      !list(value.swiper, 20, url) || !Array.isArray(value.tabList) || !value.tabList.length || value.tabList.length > 40) {
    return null;
  }
  const seenKeys = new Set();
  const nextTabList = [];
  for (const node of value.tabList) {
    if (!node || !text(node.text, 40) || !node.text.trim()) return null;
    const isNew = node.key == null || node.key === '';
    if (isNew) {
      let key;
      do {
        key = 'tab_' + randomUUID().replace(/-/g, '').slice(0, 12);
      } while (seenKeys.has(key) || before.some((entry) => entry.key === key));
      seenKeys.add(key);
      nextTabList.push({ key, text: node.text.trim() });
      continue;
    }
    if (!['number', 'string'].includes(typeof node.key) || seenKeys.has(node.key)) return null;
    const previous = before.find(({ key }) => key === node.key);
    if (!previous) return null;
    seenKeys.add(node.key);
    nextTabList.push({ ...previous, text: node.text.trim() });
  }
  const { defaultTabKey } = value;
  if (defaultTabKey !== undefined && defaultTabKey !== null &&
      !nextTabList.some((tab) => tab.key === defaultTabKey)) return null;
  return {
    ...raw, swiper: value.swiper,
    ...(activityImg === undefined ? {} : { activityImg }),
    ...(defaultTabKey === undefined ? {} : { defaultTabKey }),
    tabList: nextTabList,
  };
}

function mergeSearch(value, raw) {
  if (!list(value.popularWords, 30, (word) => text(word, 40) && word.trim())) return null;
  const words = [...new Set(value.popularWords.map((word) => word.trim()))];
  return Array.isArray(raw) ? words : { ...raw, popularWords: words };
}

function customerFields(raw) {
  const duration = raw.serviceTimeDuration ?? raw.businessTime ?? '';
  return { servicePhone: raw.servicePhone ?? raw.telphone ?? '',
    serviceTimeDuration: Array.isArray(duration) ? duration.join(' / ') : duration };
}

function mergeCustomer(value, raw) {
  if (!text(value.servicePhone, 32) || !/^\+?[\d -]{5,31}$/.test(value.servicePhone.trim()) ||
      !text(value.serviceTimeDuration, 120)) return null;
  return { ...raw, servicePhone: value.servicePhone.trim(), serviceTimeDuration: value.serviceTimeDuration.trim() };
}

function reasonFields(raw) {
  return Object.fromEntries(reasonGroups.map((group) => [group, array(raw[group]).map(({ id, desc }) => ({ id, desc }))]));
}

function mergeReasons(value, raw, baseline) {
  const next = { ...raw };
  for (const group of reasonGroups) {
    const previous = array(baseline[group]);
    if (!list(value[group], 40, (reason) => object(reason) && text(reason.desc, 100) && reason.desc.trim())) return null;
    const ids = new Set();
    const rows = [];
    for (const reason of value[group]) {
      if (reason.id == null || reason.id === '') {
        rows.push({ id: randomUUID(), desc: reason.desc.trim() });
        continue;
      }
      const source = previous.find(({ id }) => id === reason.id);
      if (!source || ids.has(reason.id)) return null;
      ids.add(reason.id);
      rows.push({ ...source, desc: reason.desc.trim() });
    }
    next[group] = rows;
  }
  return next;
}

function mergeCompanies(value, raw) {
  if (!list(value.companies, 80, (company) => object(company) && text(company.code, 32) &&
    /^[A-Za-z0-9_-]{1,32}$/.test(company.code.trim()) && text(company.name, 60) && company.name.trim())) return null;
  const codes = new Set();
  const next = [];
  for (const company of value.companies) {
    const code = company.code.trim();
    if (codes.has(code.toUpperCase())) return null;
    codes.add(code.toUpperCase());
    next.push({ ...array(raw).find((row) => row.code === code), code, name: company.name.trim() });
  }
  return next;
}

function paymentFields(raw) {
  const { depositType, depositRate, depositAmount } = { ...depositDefaults, ...raw };
  return { ...lockedPayment, depositType, depositRate, depositAmount };
}

function mergePayment(value, raw) {
  if (value.enableWechatPay === true || value.enableDepositPay === true || value.enableOfflinePay === false ||
      ![1, 2].includes(value.depositType) || !Number.isSafeInteger(value.depositRate) ||
      value.depositRate < 1 || value.depositRate > 100 || !Number.isSafeInteger(value.depositAmount) ||
      value.depositAmount < 0 || value.depositAmount > 100000000 ||
      (value.depositType === 2 && value.depositAmount === 0)) return null;
  return { ...raw, ...lockedPayment, depositType: value.depositType,
    depositRate: value.depositRate, depositAmount: value.depositAmount };
}

const forms = new Map([
  ['home', { read: homeFields, merge: mergeHome, error: '请检查轮播、活动图地址、栏目名称或默认栏目' }],
  ['searchPopular', { read: (raw) => ({ popularWords: Array.isArray(raw) ? raw : array(raw.popularWords) }),
    merge: mergeSearch, error: '热门搜索词最多 30 个，每个最多 40 个字符' }],
  ['customerService', { read: customerFields, merge: mergeCustomer, error: '请检查客服电话或服务时间' }],
  ['rightsReasons', { read: reasonFields, merge: mergeReasons, create: true, error: '请检查售后原因或重复编号' }],
  ['deliveryCompanies', { read: (raw) => ({ companies: array(raw).map(({ code, name }) => ({ code, name })) }),
    merge: mergeCompanies, create: true, error: '公司代码须唯一，且只能使用字母、数字、下划线或连字符' }],
  ['payment_config', { read: paymentFields, merge: mergePayment, create: true,
    error: '请检查定金草稿金额或比例。微信支付和定金目前须保持关闭' }],
  ['shipping', { read: shippingFields, merge: mergeShipping, create: true,
    error: '请检查运费模式、活动文案、自提地址、基础运费、免运门槛及配送地区（每条最多32字，最多50条）' }],
]);

async function reasonBaseline(db, raw) {
  const missing = Object.keys(legacyReasonKeys).filter((group) => !Array.isArray(raw[group]));
  const before = { ...raw };
  if (Array.isArray(raw.default)) {
    for (const group of missing) before[group] = raw.default;
    return before;
  }
  await Promise.all(missing.map(async (group) => {
    const source = await findConfig(db, legacyReasonKeys[group]);
    if (source.duplicate) throw new Error('Duplicate legacy reasons');
    before[group] = array(configValue(source.row).rightsReasonList);
  }));
  return before;
}

async function sourceFor(db, key, found) {
  const raw = configValue(found.row);
  const baseline = key === 'rightsReasons' ? await reasonBaseline(db, raw) : raw;
  return { raw, baseline, revision: token({ exists: Boolean(found.row), raw, baseline }) };
}

async function getSettings(db, { key }) {
  const form = forms.get(key);
  if (!form) return invalid('不支持的设置项');
  const found = await findConfig(db, key);
  if (found.duplicate) return conflict();
  const source = await sourceFor(db, key, found);
  return ok({ settings: form.read(source.baseline), revision: source.revision, exists: Boolean(found.row) });
}

async function saveSettings(db, { key, value, revision }) {
  const form = forms.get(key);
  if (!form || typeof revision !== 'string' || !object(value)) return invalid('不支持的设置项');
  const found = await findConfig(db, key);
  if (found.duplicate) return conflict();
  const source = await sourceFor(db, key, found);
  if (source.revision !== revision) return conflict();
  const next = form.merge(value, source.raw, source.baseline);
  if (next == null) return invalid(form.error);
  const savedSource = await sourceFor(db, key, { row: { value: next } });
  const saved = { settings: form.read(savedSource.baseline), revision: savedSource.revision, exists: true };
  if (!found.row) {
    if (!form.create) return invalid('找不到现有设置，请先核对集合中的记录');
    try {
      await db.collection(settings).add({ _id: key, key, value: next });
    } catch (error) {
      const latest = await findConfig(db, key);
      if (latest.row || latest.duplicate) return conflict();
      throw error;
    }
    return ok(saved);
  }
  return db.runTransaction(async (transaction) => {
    const doc = transaction.collection(settings).doc(found.row._id);
    const current = first(await doc.get());
    if (!current || token(configValue(current)) !== token(source.raw)) return conflict();
    if (key === 'home') {
      const removedKeys = array(source.raw.tabList)
        .map((tab) => tab.key)
        .filter((oldKey) => !array(next.tabList).some((tab) => tab.key === oldKey));
      if (removedKeys.length) {
        const variants = [...new Set(removedKeys.flatMap((tabKey) => {
          const str = String(tabKey);
          return /^(0|[1-9]\d*)$/.test(str) && Number.isSafeInteger(Number(str))
            ? [tabKey, str, Number(str)]
            : [tabKey, str];
        }))];
        const { data: linked } = await transaction.collection('wholesale_goods')
          .where(db.command.and([
            { homeTabKey: db.command.in(variants) },
            db.command.or([{ archivedByMerchant: db.command.exists(false) }, { archivedByMerchant: false }]),
          ]))
          .field({ _id: true })
          .limit(1)
          .get();
        if (linked?.length) {
          return invalid('所删首页栏目下仍有商品，请先调整商品所属栏目后再移除');
        }
      }
    }
    if (token(source.raw) !== token(next)) await doc.update({ value: db.command.set(next) });
    return ok(saved);
  });
}

module.exports = { getSettings, saveSettings };
