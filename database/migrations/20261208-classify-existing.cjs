const env = process.env.WHOLESALE_DATABASE_ENV_ID;
const apply = process.argv.includes('--apply');

const groups = [
  { id: 'retail-apparel', name: '服饰', children: [
    { id: 'retail-t-shirts', name: '短袖', title: '纯色纯棉休闲圆领短袖T恤纯白亲肤厚柔软细腻面料纯白短袖套头T恤' },
    { id: 'retail-dresses', name: '连衣裙', title: '白色短袖连衣裙荷叶边裙摆宽松韩版休闲纯白清爽优雅连衣裙' },
    { id: 'retail-hoodies', name: '卫衣', title: '运动连帽拉链卫衣休闲开衫长袖多色运动细绒面料运动上衣' },
  ] },
  { id: 'retail-kitchen', name: '餐厨用品', children: [
    { id: 'retail-tableware', name: '餐具', titles: [
      '简约餐盘耐热家用盘子菜盘套装多颜色简约餐盘耐热家用盘子',
      '不锈钢刀叉勺套装家用西餐餐具ins简约耐用不锈钢金色银色可选',
    ] },
  ] },
  { id: 'retail-home', name: '家居用品', children: [
    { id: 'retail-blankets', name: '午休毯', title: '带帽午休毯虎年款多功能加厚加大加绒简约多功能午休毯连帽披肩' },
  ] },
  { id: 'retail-electronics', name: '数码电器', children: [
    { id: 'retail-tv-boxes', name: '电视盒子', title: '腾讯极光盒子4智能网络电视机顶盒6K千兆网络机顶盒4K高分辨率' },
    { id: 'retail-headphones', name: '耳机', title: '迷你便携高颜值蓝牙无线耳机立体声只能触控式操作简约立体声耳机' },
  ] },
];

async function main() {
  if (!env || !process.env.CLOUDBASE_APIKEY) throw new Error('缺少目标环境 ID 或服务端凭证');
  const sdk = require('@cloudbase/node-sdk');
  const db = sdk.init({ env, accessKey: process.env.CLOUDBASE_APIKEY }).database();
  const { command } = db;
  const goods = db.collection('wholesale_goods');
  const categories = db.collection('wholesale_categories');
  const isUnclassified = command.or([{ categoryId: command.exists(false) }, { categoryId: command.in([null, '']) }]);
  const { data: trees } = await categories.where({ key: 'tree' }).limit(2).get();
  if (trees.length !== 1 || !Array.isArray(trees[0].items)) throw new Error('找不到唯一的现有分类树');
  const tree = trees[0];

  const plans = [];
  const roots = await Promise.all(groups.map(async ({ id, name, children }) => {
    const leaves = await Promise.all(children.map(async (leaf) => {
      const titles = leaf.titles || [leaf.title];
      const { data } = await goods.where(command.and([{ title: command.in(titles) }, isUnclassified]))
        .field({ _id: true, primaryImage: true }).limit(100).get();
      if (data.length >= 100) throw new Error('商品超出本次迁移范围');
      if (!data.length) return null;
      plans.push({ name: leaf.name, categoryId: leaf.id, ids: data.map((row) => row._id), titles });
      return {
        categoryId: leaf.id,
        name: leaf.name,
        thumbnail: data.find((row) => row.primaryImage)?.primaryImage || '',
      };
    }));
    return { categoryId: id, name, children: leaves.filter(Boolean) };
  }));
  plans.sort((a, b) => a.categoryId.localeCompare(b.categoryId));
  const size = plans.reduce((count, plan) => count + plan.ids.length, 0);
  console.log(JSON.stringify({ env, mode: apply ? 'apply' : 'dry-run', planned: size,
    categories: plans.map(({ name, categoryId, ids }) => ({ name, categoryId, count: ids.length })),
  }));
  if (!apply || !size) return;
  if (size > 27) throw new Error('超过本次授权的 27 件商品');

  await db.runTransaction(async (transaction) => {
    const reference = transaction.collection('wholesale_categories').doc(tree._id);
    const { data: current } = await reference.get();
    if (!Array.isArray(current?.items)) throw new Error('分类树结构已变化');
    const items = [...current.items];
    const newRoots = [];
    for (const root of roots.filter((entry) => entry.children.length)) {
      const index = items.findIndex((entry) => entry.categoryId === root.categoryId);
      if (index === -1) {
        newRoots.push(root);
      } else {
        const entry = items[index];
        const children = entry.children || [];
        const additions = root.children.filter((leaf) => !children.some((child) => child.categoryId === leaf.categoryId));
        items[index] = { ...entry, children: [...children, ...additions] };
      }
    }
    await reference.update({ items: command.set([...newRoots, ...items]) });
  });

  for (const { name, categoryId, ids, titles } of plans) {
    const { updated } = await goods.where(command.and([
      { _id: command.in(ids), title: command.in(titles) },
      isUnclassified,
    ])).update({ categoryId });
    if (updated !== ids.length) throw new Error(`「${name}」有记录已变更，请重新预览剩余商品`);
    const { total } = await goods.where({ _id: command.in(ids), categoryId }).count();
    if (total !== ids.length) throw new Error(`「${name}」回读数量不一致`);
    console.log(JSON.stringify({ verified: name, count: total }));
  }
}

main().then(() => process.exit(), (error) => {
  console.error(JSON.stringify({ error: error.code || error.name, detail: error.code ? undefined : error.message }));
  process.exit(1);
});
