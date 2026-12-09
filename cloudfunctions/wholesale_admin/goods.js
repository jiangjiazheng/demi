const { randomUUID } = require('node:crypto');
const { options, token, first, url, list } = require('./catalog');
const collection = 'wholesale_goods';
const fields = { _id: true, title: true, spuId: true, isPutOnSale: true,
  primaryImage: true, minSalePrice: true, paymentMethod: true };
const pageSize = 20;
const isOnSale = (value) => ![0, '0', false].includes(value);
const ok = (data) => ({ code: 'OK', data });
const invalid = (message) => ({ code: 'INVALID_REQUEST', message });

function summary(row) {
  return {
    id: row._id,
    spuId: String(row.spuId ?? row._id),
    title: typeof row.title === 'string' ? row.title : '',
    primaryImage: row.primaryImage,
    minSalePrice: row.minSalePrice,
    paymentMethod: row.paymentMethod ?? 'offline',
    onSale: isOnSale(row.isPutOnSale),
  };
}

async function listGoods(db, { productId = '', keyword = '', sale, archived = false, page = 1 }) {
  if (typeof productId !== 'string' || productId.length > 128 || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
    return invalid('商品编号或页码无效');
  }
  if (sale != null && typeof sale !== 'boolean') return invalid('上下架筛选无效');
  if (typeof keyword !== 'string' || keyword.length > 80) return invalid('商品名称关键词最多 80 个字符');
  const goods = db.collection(collection);
  const command = db.command;
  if (typeof archived !== 'boolean') return invalid('归档筛选无效');
  const filters = [archived ? { archivedByMerchant: true } :
    command.or([{ archivedByMerchant: command.exists(false) }, { archivedByMerchant: false }])];
  const id = productId.trim();
  if (id) {
    const ids = [id];
    if (/^(0|[1-9]\d*)$/.test(id) && Number.isSafeInteger(Number(id))) ids.push(Number(id));
    filters.push(command.or([{ _id: id }, { spuId: command.in(ids) }]));
  }
  if (sale != null) {
    filters.push({ isPutOnSale: sale ? command.nin([0, '0', false]) : command.in([0, '0', false]) });
  }
  const term = keyword.trim();
  if (term) {
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filters.push({ title: db.RegExp({ regexp: literal, options: 'i' }) });
  }
  const filter = filters.length > 1 ? command.and(filters) : filters[0] ?? {};
  const { data } = await goods.where(filter).field(fields).orderBy('_id', 'desc')
    .skip((page - 1) * pageSize).limit(pageSize + 1).get();
  return ok({ rows: data.slice(0, pageSize).map(summary), hasNext: data.length > pageSize });
}

const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 128;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const stringList = (value) => Array.isArray(value) ? value.filter((item) => typeof item === 'string') : [];

function skuPrice(sku, row) {
  const raw = (Array.isArray(sku.priceInfo) ? sku.priceInfo : []).find((entry) => Number(entry?.priceType) === 1)?.price
    ?? sku.price ?? row.minSalePrice;
  const price = Number(raw);
  return raw != null && raw !== '' && Number.isSafeInteger(price) && price >= 0 ? price : null;
}

function editable(row) {
  return {
    title: summary(row).title,
    searchAliases: typeof row.searchAliases === 'string' ? row.searchAliases : '',
    onSale: isOnSale(row.isPutOnSale),
    paymentMethod: row.paymentMethod ?? 'offline',
    categoryId: String(row.categoryId ?? ''),
    homeTabKey: row.homeTabKey ?? null,
    primaryImage: typeof row.primaryImage === 'string' ? row.primaryImage : '',
    images: stringList(row.images),
    desc: stringList(row.desc),
    prices: (Array.isArray(row.skuList) ? row.skuList : []).map((sku) => ({
      id: String(sku.skuId ?? ''), price: skuPrice(sku, row),
    })),
  };
}

async function detailGoods(db, { id }) {
  if (!validId(id)) return invalid('商品编号无效');
  const [row, choices] = await Promise.all([db.collection(collection).doc(id).get().then(first), options(db)]);
  if (!row || row.archivedByMerchant) return { code: 'NOT_FOUND', message: '商品不存在，请刷新列表' };
  const value = editable(row);
  const specGroups = Array.isArray(row.specList) ? row.specList : [];
  const skus = (Array.isArray(row.skuList) ? row.skuList : []).map((sku) => ({
    id: String(sku.skuId ?? ''),
    stock: sku.stockInfo?.stockQuantity ?? sku.stockQuantity ?? null,
    specs: (Array.isArray(sku.specInfo) ? sku.specInfo : []).map((spec) => {
      const group = specGroups.find((entry) => String(entry?.specId) === String(spec?.specId));
      const values = Array.isArray(group?.specValueList) ? group.specValueList : [];
      const item = values.find((entry) => String(entry?.specValueId) === String(spec?.specValueId));
      return [spec?.specTitle || group?.title, spec?.specValue || item?.specValue].filter(Boolean).join(' ');
    }).filter(Boolean).join(' / '),
  }));
  return ok({ ...summary(row), value, revision: token(value), choices, skus });
}

function updatePrices(row, prices, command, patch) {
  if (prices.length === 0 || prices.length !== row.skuList?.length ||
      new Set(prices.map(({ id }) => id)).size !== prices.length) return false;
  const result = row.skuList.map((sku) => {
    const next = prices.find(({ id }) => id === String(sku.skuId));
    if (!next || !Number.isSafeInteger(next.price) || next.price < 0) return null;
    const salePrice = Array.isArray(sku.priceInfo) && sku.priceInfo.some((entry) => Number(entry?.priceType) === 1);
    if (!salePrice) return { ...sku, price: next.price };
    return { ...sku, priceInfo: sku.priceInfo.map((entry) =>
      Number(entry?.priceType) === 1 ? { ...entry, price: next.price } : entry) };
  });
  if (result.some((row) => !row)) return false;
  patch.skuList = command.set(result);
  patch.minSalePrice = Math.min(...prices.map(({ price }) => price));
  patch.maxSalePrice = Math.max(...prices.map(({ price }) => price));
  return true;
}

async function saveGoods(db, { id, value, revision }) {
  if (!validId(id) || !value || typeof revision !== 'string' || typeof value.title !== 'string' ||
      !value.title.trim() || value.title.trim().length > 240 || typeof value.onSale !== 'boolean' ||
      !['offline', 'wechat'].includes(value.paymentMethod) || typeof value.categoryId !== 'string' ||
      typeof value.primaryImage !== 'string' || !Array.isArray(value.images) || !Array.isArray(value.desc) ||
      !Array.isArray(value.prices) || value.prices.some((entry) => !entry || typeof entry.id !== 'string')) {
    return invalid('商品信息不完整或格式不正确');
  }
  if (value.onSale && value.paymentMethod === 'wechat') return invalid('微信支付尚未接通。请选择线下付款，或先下架再保存微信付款配置');
  const choices = await options(db);
  const result = await db.runTransaction(async (transaction) => {
    const doc = transaction.collection(collection).doc(id);
    const row = first(await doc.get());
    if (!row || row.archivedByMerchant) return { code: 'NOT_FOUND', message: '商品不存在，请刷新列表' };
    const previous = editable(row);
    if (token(previous) !== revision) return { code: 'CONFLICT', message: '商品已被修改，请重新打开详情' };
    const patch = {};
    if (previous.title !== value.title) patch.title = value.title.trim();
    if (value.searchAliases !== undefined) {
      if (typeof value.searchAliases !== 'string' || value.searchAliases.length > 1000) {
        return invalid('搜索别名格式无效');
      }
      const aliases = [...new Set(value.searchAliases.split(/\r?\n/).map(alias => alias.trim()).filter(Boolean))];
      if (aliases.length > 20 || aliases.some(alias => [...alias].length > 40)) {
        return invalid('最多填写 20 个搜索别名，每个不超过 40 字');
      }
      const searchAliases = aliases.join('\n');
      if (previous.searchAliases !== searchAliases) patch.searchAliases = searchAliases;
    }
    if (previous.onSale !== value.onSale) patch.isPutOnSale = value.onSale ? 1 : 0;
    if (previous.paymentMethod !== value.paymentMethod) patch.paymentMethod = value.paymentMethod;
    if (previous.categoryId !== value.categoryId) {
      if (value.categoryId && !choices.categories.some(({ id }) => id === value.categoryId)) return invalid('分类已不存在');
      patch.categoryId = value.categoryId;
    }
    if (previous.homeTabKey !== value.homeTabKey) {
      if (value.homeTabKey !== null && !choices.homeTabs.some(({ key }) => key === value.homeTabKey)) {
        return invalid('首页栏目已不存在');
      }
      patch.homeTabKey = value.homeTabKey;
    }
    if (previous.primaryImage !== value.primaryImage) {
      if (value.primaryImage && !url(value.primaryImage)) return invalid('主图地址须为 HTTPS 或云存储地址');
      patch.primaryImage = value.primaryImage;
    }
    for (const field of ['images', 'desc']) {
      if (same(previous[field], value[field])) continue;
      if (!list(value[field], 40, url)) return invalid('图片须使用 HTTPS 或云存储地址，每组最多 40 张');
      patch[field] = db.command.set(value[field]);
    }
    if (!same(previous.prices, value.prices) && !updatePrices(row, value.prices, db.command, patch)) {
      return invalid('规格价格无效，请为每个规格填写非负的整数分金额');
    }
    if (Object.keys(patch).length) await doc.update(patch);
    return ok(null);
  });
  return result;
}

async function createGoods(db, { title, price, stock, primaryImage = '' }) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 240 ||
      !Number.isSafeInteger(price) || price < 0 || !Number.isSafeInteger(stock) || stock < 0 ||
      (primaryImage !== '' && !url(primaryImage))) return invalid('请检查名称、售价、库存和主图地址');
  const id = randomUUID();
  await db.collection(collection).doc(id).set({
    spuId: id, title: title.trim(), primaryImage, images: primaryImage ? [primaryImage] : [],
    desc: [], specList: [], skuList: [{ skuId: id, specInfo: [], price, stockQuantity: stock }],
    minSalePrice: price, maxSalePrice: price, isPutOnSale: 0, paymentMethod: 'offline',
  });
  return ok({ id });
}

async function archiveGoods(db, { id, action }) {
  if (!validId(id)) return invalid('商品编号无效');
  return db.runTransaction(async (transaction) => {
    const doc = transaction.collection(collection).doc(id);
    const row = first(await doc.get());
    if (!row) return invalid('商品不存在');
    const archivedByMerchant = action === 'goods.remove';
    if (Boolean(row.archivedByMerchant) !== archivedByMerchant) {
      await doc.update({ isPutOnSale: 0, archivedByMerchant });
    }
    return ok(null);
  });
}

module.exports = { listGoods, detailGoods, saveGoods, createGoods, archiveGoods };
