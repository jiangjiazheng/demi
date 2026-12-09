const env = process.env.WHOLESALE_DATABASE_ENV_ID;
const apply = process.argv.includes('--apply');

const mapping = {
  'retail-t-shirts': { name: '短袖', women: 'women-t-shirts', men: 'men-t-shirts' },
  'retail-hoodies': { name: '卫衣', women: 'women-hoodies', men: 'men-hoodies' },
  'retail-dresses': { name: '连衣裙', women: 'women-dresses' },
};
const sourceIds = Object.keys(mapping);

function updateSection(tree, gender, source) {
  const name = gender === 'women' ? '女装' : '男装';
  const section = tree.find((root) => root.name === name);
  const group = section?.children?.find((child) => child.name === name);
  if (!group || !Array.isArray(group.children)) throw new Error(`找不到原有「${name}」分组`);

  for (const [sourceId, target] of Object.entries(mapping)) {
    const categoryId = target[gender];
    if (!categoryId) continue;
    const thumb = source.children.find((child) => child.categoryId === sourceId)?.thumbnail;
    const leaf = group.children.find((child) => child.name === target.name);
    if (leaf) {
      if (leaf.categoryId && leaf.categoryId !== categoryId) throw new Error(`「${name} / ${target.name}」已有其他分类编号`);
      leaf.categoryId = categoryId;
      if (!leaf.thumbnail && thumb) leaf.thumbnail = thumb;
    } else {
      group.children.push({ categoryId, name: target.name, thumbnail: thumb || '' });
    }
  }
}

async function main() {
  if (!env || !process.env.CLOUDBASE_APIKEY) throw new Error('缺少目标环境 ID 或服务端凭证');
  const sdk = require('@cloudbase/node-sdk');
  const db = sdk.init({ env, accessKey: process.env.CLOUDBASE_APIKEY }).database();
  const { command } = db;
  const [treeResult, productResult] = await Promise.all([
    db.collection('wholesale_categories').where({ key: 'tree' }).limit(2).get(),
    db.collection('wholesale_goods').where({ categoryId: command.in(sourceIds) }).field({ _id: true, categoryId: true }).limit(11).get(),
  ]);
  const products = productResult.data;
  const [tree] = treeResult.data;
  if (treeResult.data.length !== 1 || !Array.isArray(tree.items)) throw new Error('找不到唯一分类树');
  const source = tree.items.find((root) => root.categoryId === 'retail-apparel');
  const size = products.length;
  const stats = sourceIds.map((id) => ({
    category: mapping[id].name,
    count: products.filter((row) => row.categoryId === id).length,
    women: mapping[id].women,
    men: mapping[id].men,
  }));
  console.log(JSON.stringify({ env, mode: apply ? 'apply' : 'dry-run', planned: size, categories: stats }));
  if (!apply || (!source && !size)) return;
  if (!source || size !== 10 || stats.some((entry) => entry.count === 0)) throw new Error('待迁移服饰数据与预览范围不符');

  await db.runTransaction(async (transaction) => {
    const reference = transaction.collection('wholesale_categories').doc(tree._id);
    const { data: current } = await reference.get();
    const roots = current?.items;
    const apparel = roots?.find((root) => root.categoryId === 'retail-apparel');
    if (!Array.isArray(apparel?.children) || apparel.children.length !== sourceIds.length ||
        !apparel.children.every((child) => sourceIds.includes(child.categoryId) && !child.children?.length)) {
      throw new Error('服饰分组已有其他栏目，已停止合并');
    }
    const originalApparel = roots.filter((root) => root.name === '女装' || root.name === '男装');
    const items = [...originalApparel, ...roots.filter((root) =>
      root.categoryId !== 'retail-apparel' && !originalApparel.includes(root))];
    updateSection(items, 'women', apparel);
    updateSection(items, 'men', apparel);

    for (const product of products) {
      const ref = transaction.collection('wholesale_goods').doc(product._id);
      const { data } = await ref.get();
      if (data?.categoryId !== product.categoryId) throw new Error('商品归属已变更，请重新预览');
      const target = mapping[data.categoryId];
      const categoryIds = Array.isArray(data.categoryIds) ? data.categoryIds : [];
      const update = { categoryId: target.women };
      if (target.men) update.categoryIds = command.set([...new Set([...categoryIds, target.men])]);
      await ref.update(update);
    }
    await reference.update({ items: command.set(items) });
  });
  console.log(JSON.stringify({ merged: size }));
}

main().then(() => process.exit(), (error) => {
  console.error(JSON.stringify({ error: error.code || error.name, detail: error.code ? undefined : error.message }));
  process.exit(1);
});
