const { randomUUID } = require('node:crypto');
const { configValue } = require('./catalog');

const settingsCollection = 'wholesale_settings';
const storesKey = 'stores';
const DEFAULT_STORE = Object.freeze({
  id: '1',
  name: '德米',
  phone: '',
  address: '',
  remark: '',
  enabled: true,
  isDefault: true,
});

const ok = (data) => ({ code: 'OK', data });
const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
const notFound = (message) => ({ code: 'NOT_FOUND', message });

function cleanText(value, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > max || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  return trimmed;
}

function normalizeStoreList(rawList) {
  const list = Array.isArray(rawList) ? rawList : [];
  const normalized = list
    .filter((item) => item && typeof item.id === 'string' && item.id.trim() && typeof item.name === 'string' && item.name.trim())
    .map((item) => {
      const id = item.id.trim();
      const isDefault = id === DEFAULT_STORE.id;
      return {
        id,
        name: item.name.trim(),
        phone: typeof item.phone === 'string' ? item.phone : '',
        address: typeof item.address === 'string' ? item.address : '',
        remark: typeof item.remark === 'string' ? item.remark : '',
        enabled: isDefault ? true : item.enabled !== false,
        isDefault,
      };
    });
  if (!normalized.some((item) => item.id === DEFAULT_STORE.id)) {
    normalized.unshift({ ...DEFAULT_STORE });
  }
  return normalized;
}

async function findStoresConfig(client, command) {
  const { data } = await client.collection(settingsCollection)
    .where(command.or([{ _id: storesKey }, { key: storesKey }]))
    .limit(2)
    .get();
  if (data.length > 1) return { duplicate: true };
  return { row: data[0] };
}

async function listStores(db) {
  try {
    const found = await findStoresConfig(db, db.command);
    if (found?.duplicate || !found?.row) return [{ ...DEFAULT_STORE }];
    return normalizeStoreList(configValue(found.row)?.stores);
  } catch {
    return [{ ...DEFAULT_STORE }];
  }
}

function unarchivedStoreFilter(command, storeId) {
  return command.and([
    { storeId },
    command.or([{ archivedByMerchant: command.exists(false) }, { archivedByMerchant: false }]),
  ]);
}

async function manageStores(db, event = {}) {
  const { action } = event;
  if (action === 'stores.list') {
    return ok({ stores: await listStores(db) });
  }

  if (action === 'stores.create' || action === 'stores.save') {
    const isCreate = action === 'stores.create';
    const name = cleanText(event.name, 40);
    const phone = cleanText(event.phone, 32);
    const address = cleanText(event.address, 120);
    const remark = cleanText(event.remark, 120);
    if (!name) return invalid('请输入有效的店铺名称（1 至 40 字）');
    if (phone === null || address === null || remark === null) {
      return invalid('电话、地址或备注格式无效或超出长度限制');
    }

    return db.runTransaction(async (transaction) => {
      const found = await findStoresConfig(transaction, db.command);
      if (found.duplicate) return { code: 'CONFLICT', message: '店铺配置存在重复记录，请检查数据库' };
      const current = found.row ? normalizeStoreList(configValue(found.row)?.stores) : [{ ...DEFAULT_STORE }];
      let next;
      let resultStore;

      if (isCreate) {
        if (current.length >= 50) return invalid('最多可创建 50 个店铺');
        if (current.some((item) => item.name === name)) return invalid('店铺名称已存在');
        resultStore = {
          id: 'store_' + randomUUID().replace(/-/g, '').slice(0, 12),
          name,
          phone,
          address,
          remark,
          enabled: event.enabled !== false,
          isDefault: false,
        };
        next = [...current, resultStore];
      } else {
        const id = typeof event.id === 'string' ? event.id.trim() : '';
        const existing = current.find((item) => item.id === id);
        if (!existing) return notFound('店铺不存在');
        if (current.some((item) => item.name === name && item.id !== id)) return invalid('店铺名称已存在');
        if (existing.isDefault && event.enabled === false) return invalid('默认店铺不可停用');
        resultStore = {
          ...existing,
          name,
          phone,
          address,
          remark,
          enabled: existing.isDefault ? true : (event.enabled === undefined ? existing.enabled : event.enabled !== false),
        };
        next = current.map((item) => (item.id === id ? resultStore : item));
      }

      if (!found.row) {
        try {
          await transaction.collection(settingsCollection).add({
            _id: storesKey,
            key: storesKey,
            value: { stores: next },
          });
        } catch {
          return { code: 'CONFLICT', message: '店铺配置已变更，请刷新后重试' };
        }
      } else {
        await transaction.collection(settingsCollection).doc(found.row._id)
          .update({ value: db.command.set({ stores: next }) });
      }
      return ok({ store: resultStore, stores: next });
    });
  }

  if (action === 'stores.delete') {
    const id = typeof event.id === 'string' ? event.id.trim() : '';
    if (!id) return invalid('店铺编号无效');
    if (id === DEFAULT_STORE.id) return invalid('默认店铺「德米」不可删除');

    return db.runTransaction(async (transaction) => {
      const found = await findStoresConfig(transaction, db.command);
      if (found.duplicate) return { code: 'CONFLICT', message: '店铺配置存在重复记录，请检查数据库' };
      const current = found.row ? normalizeStoreList(configValue(found.row)?.stores) : [{ ...DEFAULT_STORE }];
      const existing = current.find((item) => item.id === id);
      if (!existing) return notFound('店铺不存在');

      const { data: linked } = await transaction.collection('wholesale_goods')
        .where(unarchivedStoreFilter(db.command, id))
        .field({ _id: true })
        .limit(1)
        .get();
      if (linked?.length) {
        return invalid('该店铺下仍有未归档商品，请先调整商品所属店铺后再删除');
      }
      const next = current.filter((item) => item.id !== id);
      if (found.row) {
        await transaction.collection(settingsCollection).doc(found.row._id)
          .update({ value: db.command.set({ stores: next }) });
      }
      return ok({ stores: next });
    });
  }

  return invalid('不支持的店铺操作');
}

module.exports = { DEFAULT_STORE, listStores, manageStores };
