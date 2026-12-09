const { createHash } = require('node:crypto');

const categories = 'wholesale_categories';
const settings = 'wholesale_settings';
const ok = (data) => ({ code: 'OK', data });
const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
const conflict = () => ({ code: 'CONFLICT', message: '数据已被修改，请重新加载后再保存' });
const token = (value) => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
const first = (result) => Array.isArray(result.data) ? result.data[0] : result.data;
const text = (value, max) => typeof value === 'string' && value.trim().length <= max;
const url = (value) => text(value, 2048) && /^(https:\/\/|cloud:\/\/)\S+$/.test(value);
const list = (value, max, test) => Array.isArray(value) && value.length <= max && value.every(test);

function normalizeCategories(nodes, prefix = []) {
  return nodes.flatMap((node, index) => {
    if (!node?.name) return [];
    const path = [...prefix, index];
    return [{
      path, name: node.name, id: String(node.categoryId ?? node.groupId ?? node.id ?? ''),
      children: normalizeCategories(Array.isArray(node.children) ? node.children : [], path),
    }];
  });
}

function flatten(nodes, parents = []) {
  return nodes.flatMap((node) => {
    const path = [...parents, node.name];
    return [{ id: node.id, name: path.join(' / ') }, ...flatten(node.children, path)];
  });
}

async function categoryTree(db) {
  const row = first(await db.collection(categories).doc('tree').get());
  if (!Array.isArray(row?.items)) throw new Error('Missing category tree');
  return row.items;
}

async function findConfig(db, key) {
  const { data } = await db.collection(settings).where(db.command.or([{ _id: key }, { key }])).limit(2).get();
  if (data.length > 1) return { duplicate: true };
  return { row: data[0] };
}

function configValue(row) {
  if (!row) return {};
  if (row.value != null) return row.value;
  const { _id, _openid, key, ...legacy } = row;
  return legacy;
}

async function options(db) {
  const [items, config] = await Promise.all([categoryTree(db), findConfig(db, 'home')]);
  if (config.duplicate) throw new Error('Duplicate home configuration');
  const entries = flatten(normalizeCategories(items));
  const occurrences = new Map();
  for (const { id } of entries) occurrences.set(id, (occurrences.get(id) || 0) + 1);
  const tabs = configValue(config.row).tabList;
  return {
    categories: entries.filter(({ id }) => id && occurrences.get(id) === 1),
    homeTabs: (Array.isArray(tabs) ? tabs : []).filter((tab) => tab?.key != null && typeof tab.text === 'string')
      .map(({ key, text: name }) => ({ key, name })),
  };
}

async function listCategories(db) {
  const items = await categoryTree(db);
  return ok({ items: normalizeCategories(items), revision: token(items) });
}

async function saveCategory(db, { path, name, revision }) {
  if (!list(path, 12, (number) => Number.isSafeInteger(number) && number >= 0) || !path.length ||
      !text(name, 60) || !name.trim() || typeof revision !== 'string') return invalid('分类名称或位置无效');
  return db.runTransaction(async (transaction) => {
    const doc = transaction.collection(categories).doc('tree');
    const row = first(await doc.get());
    if (!Array.isArray(row?.items) || token(row.items) !== revision) return conflict();
    let node = row.items[path[0]];
    for (const index of path.slice(1)) node = node?.children?.[index];
    if (!node?.name) return invalid('分类已不存在');
    if (node.name !== name.trim()) {
      node.name = name.trim();
      await doc.update({ items: db.command.set(row.items) });
    }
    return ok(null);
  });
}

module.exports = { options, listCategories, saveCategory, token, first, url, list,
  findConfig, configValue };
