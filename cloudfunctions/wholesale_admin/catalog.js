const { createHash, randomUUID } = require('node:crypto');

const categories = 'wholesale_categories';
const categoryTreeDoc = (db) => db.collection(categories).doc('tree');
const settings = 'wholesale_settings';
const ok = (data) => ({ code: 'OK', data });
const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
const conflict = () => ({ code: 'CONFLICT', message: '数据已被修改，请重新加载后再保存' });
const token = (value) => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
const first = (result) => Array.isArray(result.data) ? result.data[0] : result.data;
const text = (value, max) => typeof value === 'string' && value.trim().length <= max;
const url = (value) => text(value, 2048) && /^(https:\/\/|cloud:\/\/)\S+$/.test(value);
const list = (value, max, test) => Array.isArray(value) && value.length <= max && value.every(test);

function normalizeCategories(nodes, prefix = [], parentName = '', collapse = true) {
  return nodes.flatMap((node, index) => {
    if (!node?.name) return [];
    const path = [...prefix, index];
    const children = normalizeCategories(Array.isArray(node.children) ? node.children : [], path, node.name, collapse);
    const legacyGroup = collapse && prefix.length === 1 && !node.categoryId && node.name === parentName && children.length;
    if (legacyGroup) return children;
    return [{
      path, name: node.name, id: String(node.categoryId ?? node.groupId ?? node.id ?? ''),
      thumbnail: typeof node.thumbnail === 'string' ? node.thumbnail : '', children,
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
  const row = first(await categoryTreeDoc(db).get());
  if (!Array.isArray(row?.items)) throw new Error('Missing category tree');
  return row.items;
}

// Both writers must acquire the same database write lock before checking
// references. A unique token ensures this is a real write, not a no-op.
async function lockCategoryTree(doc) {
  const { updated } = await doc.update({ referenceWriteToken: randomUUID() });
  if (updated !== 1) throw new Error('Could not lock category tree');
}

class CatalogRejection extends Error {
  constructor(result) {
    super(result.message);
    this.result = result;
  }
}

async function runCatalogTransaction(db, task) {
  try {
    return await db.runTransaction(async (transaction) => {
      const result = await task(transaction);
      // Rejecting an edit must also roll back the lock write.
      if (result.code !== 'OK') throw new CatalogRejection(result);
      return result;
    });
  } catch (error) {
    if (error instanceof CatalogRejection) return error.result;
    throw error;
  }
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

function categoryOptions(items) {
  const entries = flatten(normalizeCategories(items, [], '', false));
  const occurrences = new Map();
  for (const { id } of entries) occurrences.set(id, (occurrences.get(id) || 0) + 1);
  return entries.filter(({ id }) => id && occurrences.get(id) === 1);
}

async function homeTabOptions(db) {
  const config = await findConfig(db, 'home');
  if (config.duplicate) throw new Error('Duplicate home configuration');
  const tabs = configValue(config.row).tabList;
  return (Array.isArray(tabs) ? tabs : []).filter((tab) => tab?.key != null && typeof tab.text === 'string')
    .map(({ key, text: name }) => ({ key, name }));
}

async function options(db) {
  const [items, homeTabs] = await Promise.all([categoryTree(db), homeTabOptions(db)]);
  return { categories: categoryOptions(items), homeTabs };
}

async function listCategories(db) {
  const items = await categoryTree(db);
  return ok({ items: normalizeCategories(items), revision: token(items) });
}

const validPath = (path) => list(path, 12, (index) => Number.isSafeInteger(index) && index >= 0);

async function deleteCategories(db, items, paths) {
  const targets = [];
  for (const path of paths) {
    let siblings = items;
    for (const index of path.slice(0, -1)) {
      const parent = siblings[index];
      if (!parent?.name) return invalid('上级分类已不存在');
      siblings = parent.children ?? [];
      if (!Array.isArray(siblings)) return invalid('分类结构无效');
    }
    const index = path.at(-1);
    const node = siblings[index];
    if (!node?.name) return invalid('分类已不存在');
    if (node.children?.length) return invalid('请先删除或处理子分类：' + node.name);
    const ids = [node.categoryId, node.groupId, node.id, node._id].filter(value =>
      typeof value === 'string' && value || typeof value === 'number');
    const keys = [...new Set(ids.flatMap(value => {
      const number = Number(value);
      return Number.isSafeInteger(number) && String(number) === String(value)
        ? [String(value), number] : [String(value)];
    }))];
    if (keys.length) {
      const filter = db.command.or(keys.flatMap(key => [{ categoryId: key }, { categoryIds: key }]));
      // Transactional where() is not documented. Read committed goods after
      // acquiring the tree write lock, while assignments are blocked.
      const { data } = await db.collection('wholesale_goods').where(filter).limit(1).get();
      if (data.length) return invalid('该分类仍有商品关联，请先调整商品分类：' + node.name);
    }
    targets.push({ siblings, index });
  }
  // Paths refer to the original tree, so remove higher sibling indexes first.
  for (const { siblings, index } of targets.sort((a, b) => b.index - a.index)) siblings.splice(index, 1);
  return ok({ removed: targets.length });
}

async function saveCategory(db, event) {
  const { action, path, name, revision, thumbnail } = event;
  const create = action === 'categories.create';
  const batch = action === 'categories.deleteBatch';
  const remove = batch || action === 'categories.delete';
  const paths = batch ? event.paths : [path];
  if (typeof revision !== 'string' || (batch
    ? !list(paths, 50, value => validPath(value) && value.length) || !paths.length
    : !validPath(path) || (!create && !path.length))) return invalid('分类位置无效');
  if (!remove && (!text(name, 60) || !name.trim() ||
      (thumbnail !== undefined && thumbnail !== '' && !url(thumbnail)))) {
    return invalid('请输入分类名称和有效的图片地址');
  }
  return runCatalogTransaction(db, async (transaction) => {
    const doc = categoryTreeDoc(transaction);
    await lockCategoryTree(doc);
    const row = first(await doc.get());
    if (!Array.isArray(row?.items) || token(row.items) !== revision) return conflict();
    if (remove) {
      const uniquePaths = [...new Map(paths.map(value => [value.join('/'), value])).values()];
      const result = await deleteCategories(db, row.items, uniquePaths);
      if (result.code !== 'OK') return result;
      await doc.update({ items: db.command.set(row.items) });
      return batch ? result : ok(null);
    }
    const parentPath = create ? path : path.slice(0, -1);
    let siblings = row.items;
    let parent;
    for (const index of parentPath) {
      parent = siblings[index];
      if (!parent?.name) return invalid('上级分类已不存在');
      siblings = parent.children ?? [];
      if (!Array.isArray(siblings)) return invalid('分类结构无效');
    }
    const index = path.at(-1);
    const node = create ? null : siblings[index];
    if (!create && !node?.name) return invalid('分类已不存在');
      const nextName = name.trim();
      const visible = normalizeCategories(row.items);
      const visibleParent = visible.find(item => item.path[0] === path[0]);
      const peers = parentPath.length === 1 || (parentPath.length === 2 && parent?.name === visibleParent?.name)
        ? visibleParent?.children ?? [] : [];
      if (nextName !== node?.name && (nextName === parent?.name ||
          siblings.some(item => item !== node && item?.name === nextName) ||
          peers.some(item => item.name === nextName))) return invalid('该层级已有同名分类');
      if (create) {
        if (parentPath.length >= 3) return invalid('最多支持三级分类');
        if (parent && !parent.children) parent.children = siblings;
        siblings.push({ categoryId: randomUUID(), name: nextName, thumbnail: thumbnail || '', children: [] });
      } else {
        const oldName = node.name;
        node.name = nextName;
        const wrapper = path.length === 1 && node.children?.find(child =>
          !child.categoryId && child.name === oldName && child.children?.length);
        if (wrapper) wrapper.name = nextName;
        if (thumbnail !== undefined) node.thumbnail = thumbnail;
      }
    await doc.update({ items: db.command.set(row.items) });
    return ok(null);
  });
}

module.exports = { options, listCategories, saveCategory, token, first, url, list,
  findConfig, configValue, homeTabOptions, categoryTreeDoc, lockCategoryTree, categoryOptions, runCatalogTransaction };
