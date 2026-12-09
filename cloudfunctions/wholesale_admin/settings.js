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

function homeFields(raw) {
  return {
    swiper: array(raw.swiper),
    tabList: array(raw.tabList).map(({ key, text }) => ({ key, text })),
    activityImg: typeof raw.activityImg === 'string' ? raw.activityImg : '',
    defaultTabKey: raw.defaultTabKey ?? null,
  };
}

function mergeHome(value, raw) {
  const before = raw.tabList ?? [];
  const activityImg = value.activityImg === undefined ? undefined : value.activityImg;
  if ((activityImg !== undefined && activityImg !== '' && activityImg !== raw.activityImg && !url(activityImg)) ||
      !list(value.swiper, 20, url) || !list(value.tabList, 40, (node) =>
        node && text(node.text, 40) && node.text.trim() && ['number', 'string'].includes(typeof node.key)) ||
      !Array.isArray(before) || before.length !== value.tabList.length ||
      new Set(value.tabList.map(({ key }) => key)).size !== before.length ||
      before.some(({ key }) => !value.tabList.some((node) => node.key === key))) return null;
  const { defaultTabKey } = value;
  if (defaultTabKey !== undefined && defaultTabKey !== null &&
      !before.some(tab => tab.key === defaultTabKey)) return null;
  return {
    ...raw, swiper: value.swiper,
    ...(activityImg === undefined ? {} : { activityImg }),
    ...(defaultTabKey === undefined ? {} : { defaultTabKey }),
    tabList: value.tabList.map((node) => ({ ...before.find(({ key }) => key === node.key), text: node.text.trim() })),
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
    if (token(source.raw) !== token(next)) await doc.update({ value: db.command.set(next) });
    return ok(saved);
  });
}

module.exports = { getSettings, saveSettings };
