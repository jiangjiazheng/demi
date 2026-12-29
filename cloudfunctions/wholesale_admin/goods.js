const { listRoles } = require('./customer-pricing');
const { DEFAULT_STORE, listStores } = require('./stores');
const { normalizePoints } = require('./points');
const { customRole, largeCustomer, rulesCollection, validTierPricingMode, normalizeTierPricingMode, baselinePrices, validRows, readOptionalDocument } = require('./pricing-rules');
const { randomUUID } = require('node:crypto');
const { options, token, first, url, list, homeTabOptions, categoryTreeDoc,
  lockCategoryTree, categoryOptions, runCatalogTransaction } = require('./catalog');
const collection = 'wholesale_goods';
const fields = { _id: true, title: true, spuId: true, isPutOnSale: true,
  primaryImage: true, minSalePrice: true, paymentMethod: true, storeId: true, storeName: true };
const pageSize = 20;
const isOnSale = (value) => ![0, '0', false].includes(value);
const ok = (data) => ({ code: 'OK', data });
const invalid = (message) => ({ code: 'INVALID_REQUEST', message });

function normalizeFreightUnits(raw) {
  if (raw === undefined || raw === null || raw === '') return 1;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) return 1;
  return Math.round(n * 100) / 100;
}

function validFreightUnits(raw) {
  return typeof raw === 'number' && Number.isFinite(raw) && raw >= 0 && raw <= 100 &&
    Math.abs(Math.round(raw * 100) - raw * 100) < 1e-6;
}

function normalizeStoreId(row) {
  const rawId = row?.storeId == null || String(row.storeId).trim() === '' ? DEFAULT_STORE.id : String(row.storeId).trim();
  const rawName = typeof row?.storeName === 'string' && row.storeName.trim() ? row.storeName.trim() : DEFAULT_STORE.name;
  return rawName === DEFAULT_STORE.name && ['1', '1000'].includes(rawId) ? DEFAULT_STORE.id : rawId;
}

function summary(row) {
  return {
    id: row._id,
    spuId: String(row.spuId ?? row._id),
    title: typeof row.title === 'string' ? row.title : '',
    primaryImage: row.primaryImage,
    minSalePrice: row.minSalePrice,
    paymentMethod: row.paymentMethod ?? 'offline',
    onSale: isOnSale(row.isPutOnSale),
    storeId: normalizeStoreId(row),
    storeName: typeof row.storeName === 'string' && row.storeName.trim() ? row.storeName.trim() : DEFAULT_STORE.name,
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

async function readPricingRows(db, row, id) {
  if (row.pricingRevision == null) return [];
  const rule = await readOptionalDocument(db.collection(rulesCollection).doc(id));
  if (rule?.revision !== row.pricingRevision) throw new Error('Pricing revision mismatch');
  return rule.rows;
}

function editable(row, pricingRows) {
  return {
    title: summary(row).title,
    searchAliases: typeof row.searchAliases === 'string' ? row.searchAliases : '',
    onSale: isOnSale(row.isPutOnSale),
    showSoldNum: Boolean(row.showSoldNum),
    paymentMethod: row.paymentMethod ?? 'offline',
    categoryId: String(row.categoryId ?? ''),
    storeId: normalizeStoreId(row),
    homeTabKey: row.homeTabKey ?? null,
    primaryImage: typeof row.primaryImage === 'string' ? row.primaryImage : '',
    images: stringList(row.images),
    desc: stringList(row.desc),
    pricingRows,
    tierPricingMode: normalizeTierPricingMode(row.tierPricingMode),
    prices: (Array.isArray(row.skuList) ? row.skuList : []).map((sku) => ({
      id: String(sku.skuId ?? ''), price: skuPrice(sku, row),
    })),
    skuPoints: (Array.isArray(row.skuList) ? row.skuList : []).map((sku) => ({
      id: String(sku.skuId ?? ''), points: normalizePoints(sku.pointsPerUnit),
    })),
    skuFreightUnits: (Array.isArray(row.skuList) ? row.skuList : []).map((sku) => ({
      id: String(sku.skuId ?? ''), freightUnits: normalizeFreightUnits(sku.freightUnits),
    })),
    skuStocks: (Array.isArray(row.skuList) ? row.skuList : []).map((sku) => {
      const raw = sku.stockInfo?.stockQuantity ?? sku.stockQuantity;
      const stock = Number(raw);
      return {
        id: String(sku.skuId ?? ''),
        stock: raw != null && raw !== '' && Number.isSafeInteger(stock) && stock >= 0 ? stock : 0,
      };
    }),
  };
}

async function detailGoods(db, { id }) {
  if (!validId(id)) return invalid('商品编号无效');
  const [row, choices, stores] = await Promise.all([
    readOptionalDocument(db.collection(collection).doc(id)),
    options(db),
    listStores(db),
  ]);
  if (!row || row.archivedByMerchant) return { code: 'NOT_FOUND', message: '商品不存在，请刷新列表' };
  const value = editable(row, await readPricingRows(db, row, id));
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
  return ok({
    ...summary(row),
    value,
    revision: token(value),
    choices: { ...choices, stores: stores.map(({ id: storeId, name, enabled }) => ({ id: storeId, name, enabled })) },
    skus,
    pricingRoles: await listRoles(db),
  });
}

function updatePrices(skuList, prices, patch) {
  if (prices.length === 0 || prices.length !== skuList?.length ||
      new Set(prices.map(({ id }) => id)).size !== prices.length) return null;
  const result = skuList.map((sku) => {
    const next = prices.find(({ id }) => id === String(sku.skuId));
    if (!next || !Number.isSafeInteger(next.price) || next.price < 0) return null;
    const salePrice = Array.isArray(sku.priceInfo) && sku.priceInfo.some((entry) => Number(entry?.priceType) === 1);
    if (!salePrice) return { ...sku, price: next.price };
    return { ...sku, priceInfo: sku.priceInfo.map((entry) =>
      Number(entry?.priceType) === 1 ? { ...entry, price: next.price } : entry) };
  });
  if (result.some((entry) => !entry)) return null;
  patch.minSalePrice = Math.min(...prices.map(({ price }) => price));
  patch.maxSalePrice = Math.max(...prices.map(({ price }) => price));
  return result;
}

function updateSkuPoints(skuList, skuPoints) {
  if (!Array.isArray(skuPoints) || skuPoints.length !== skuList?.length ||
      new Set(skuPoints.map((entry) => entry && String(entry.id))).size !== skuPoints.length) return null;
  const result = skuList.map((sku) => {
    const next = skuPoints.find((entry) => entry && String(entry.id) === String(sku.skuId));
    if (!next || !Number.isSafeInteger(next.points) || next.points < 0 || next.points > 1000000) return null;
    return { ...sku, pointsPerUnit: next.points };
  });
  return result.some((entry) => !entry) ? null : result;
}

function updateSkuFreightUnits(skuList, skuFreightUnits) {
  if (!Array.isArray(skuFreightUnits) || skuFreightUnits.length !== skuList?.length ||
      new Set(skuFreightUnits.map((entry) => entry && String(entry.id))).size !== skuFreightUnits.length) return null;
  const result = skuList.map((sku) => {
    const next = skuFreightUnits.find((entry) => entry && String(entry.id) === String(sku.skuId));
    if (!next || !validFreightUnits(next.freightUnits)) return null;
    return { ...sku, freightUnits: Math.round(next.freightUnits * 100) / 100 };
  });
  return result.some((entry) => !entry) ? null : result;
}

function updateSkuStocks(skuList, skuStocks) {
  if (!Array.isArray(skuStocks) || skuStocks.length !== skuList?.length ||
      new Set(skuStocks.map((entry) => entry && String(entry.id))).size !== skuStocks.length) return null;
  const result = skuList.map((sku) => {
    const next = skuStocks.find((entry) => entry && String(entry.id) === String(sku.skuId));
    if (!next || !Number.isSafeInteger(next.stock) || next.stock < 0 || next.stock > 999999) return null;
    if (sku.stockInfo && typeof sku.stockInfo === 'object') {
      return { ...sku, stockInfo: { ...sku.stockInfo, stockQuantity: next.stock } };
    }
    return { ...sku, stockQuantity: next.stock };
  });
  return result.some((entry) => !entry) ? null : result;
}

function appendNewSkus(row, baseSkuList, newSkus) {
  if (!Array.isArray(newSkus) || newSkus.length < 1 || newSkus.length > 5) {
    return { error: '单次最多新增 1 至 5 个规格' };
  }
  if (baseSkuList.length + newSkus.length > 10) {
    return { error: '单个商品最多支持 10 个规格' };
  }
  const existingSpecList = Array.isArray(row.specList) ? JSON.parse(JSON.stringify(row.specList)) : [];
  let specGroup = existingSpecList[0];
  if (!specGroup) {
    specGroup = { specId: `${row._id || 'goods'}-spec`, title: '规格', specValueList: [] };
    existingSpecList.push(specGroup);
  }
  if (!Array.isArray(specGroup.specValueList)) specGroup.specValueList = [];
  const existingNames = new Set(specGroup.specValueList.map((item) => String(item?.specValue || '').trim()));
  const addedSkus = [];
  for (const entry of newSkus) {
    const name = typeof entry?.name === 'string' ? entry.name.trim() : '';
    const price = entry?.price;
    const stock = entry?.stock === undefined ? 0 : entry.stock;
    const points = entry?.pointsPerUnit === undefined ? 0 : entry.pointsPerUnit;
    const freightUnits = entry?.freightUnits === undefined ? 1 : entry.freightUnits;
    if (!name || name.length > 80 || existingNames.has(name)) {
      return { error: '新增规格名称须为 1 至 80 个字符且不能与现有规格重复' };
    }
    if (!Number.isSafeInteger(price) || price < 0) {
      return { error: '新增规格单价须为非负整数分' };
    }
    if (!Number.isSafeInteger(stock) || stock < 0 || stock > 999999) {
      return { error: '新增规格库存须为 0 至 999999 的整数' };
    }
    if (!Number.isSafeInteger(points) || points < 0 || points > 1000000) {
      return { error: '新增规格赠送积分须为 0 至 1000000 的整数' };
    }
    if (!validFreightUnits(freightUnits)) {
      return { error: '新增规格运费折算件数须为 0 至 100 的数字（最多两位小数）' };
    }
    const normalizedFreightUnits = Math.round(freightUnits * 100) / 100;
    existingNames.add(name);
    const suffix = randomUUID().slice(0, 8);
    const specValueId = `${row._id || 'goods'}-val-${suffix}`;
    const skuId = `${row._id || 'goods'}-sku-${suffix}`;
    specGroup.specValueList.push({ specValueId, specValue: name });
    addedSkus.push({
      skuId,
      specInfo: [{ specId: specGroup.specId, specValueId }],
      price,
      stockQuantity: stock,
      lockedStockQuantity: 0,
      ...(points > 0 ? { pointsPerUnit: points } : {}),
      ...(normalizedFreightUnits !== 1 ? { freightUnits: normalizedFreightUnits } : {}),
    });
  }
  return { specList: existingSpecList, skuList: baseSkuList.concat(addedSkus), addedSkus };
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
  const [homeTabs, stores] = await Promise.all([homeTabOptions(db), listStores(db)]);
  return runCatalogTransaction(db, async (transaction) => {
    const doc = transaction.collection(collection).doc(id);
    const row = await readOptionalDocument(doc);
    if (!row || row.archivedByMerchant) return { code: 'NOT_FOUND', message: '商品不存在，请刷新列表' };
    const previous = editable(row, await readPricingRows(transaction, row, id));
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
    if (value.showSoldNum !== undefined) {
      if (typeof value.showSoldNum !== 'boolean') return invalid('已售数量展示开关无效');
      if (previous.showSoldNum !== value.showSoldNum) patch.showSoldNum = value.showSoldNum;
    }
    if (previous.paymentMethod !== value.paymentMethod) patch.paymentMethod = value.paymentMethod;
    if (previous.categoryId !== value.categoryId) {
      patch.categoryId = value.categoryId;
    }
    if (value.storeId !== undefined) {
      const nextStoreId = typeof value.storeId === 'string' && value.storeId.trim() ? value.storeId.trim() : DEFAULT_STORE.id;
      if (nextStoreId !== previous.storeId) {
        const store = stores.find((entry) => entry.id === nextStoreId);
        if (!store) return invalid('所选店铺不存在');
        patch.storeId = store.id;
        patch.storeName = store.name;
      }
    }
    if (previous.homeTabKey !== value.homeTabKey) {
      if (value.homeTabKey !== null && !homeTabs.some(({ key }) => key === value.homeTabKey)) {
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
    if (patch.categoryId) {
      const tree = categoryTreeDoc(transaction);
      await lockCategoryTree(tree);
      const current = first(await tree.get());
      if (!Array.isArray(current?.items)) throw new Error('Missing category tree');
      if (!categoryOptions(current.items).some(({ id }) => id === patch.categoryId)) return invalid('分类已不存在');
    }
    if (value.tierPricingMode !== undefined) {
      if (!validTierPricingMode(value.tierPricingMode)) return invalid('阶梯计算方式无效');
      const normalizedMode = normalizeTierPricingMode(value.tierPricingMode);
      if (previous.tierPricingMode !== normalizedMode) patch.tierPricingMode = normalizedMode;
    }
    const nextTierMode = normalizeTierPricingMode(value.tierPricingMode ?? previous.tierPricingMode);
    const rows = value.pricingRows === undefined ? previous.pricingRows : value.pricingRows;
    let nextSkuList = null;
    if (row.pricingRevision != null || !same(rows, [])) {
      if (!validRows(rows, row.skuList, nextTierMode)) {
        return invalid(nextTierMode === 'per_sku'
          ? '按规格独立计算时，每个规格须有散客 1 件基础价，每个角色/规格/起批量组合唯一，单价须为非负整数分'
          : '阶梯价须包含散客 1 件档，每个角色和起批量组合唯一，每档须为所有当前规格填写整数分单价');
      }
      if (!same(previous.pricingRows, rows) || previous.tierPricingMode !== nextTierMode) {
        const roles = new Set((await listRoles(transaction)).map(({ id }) => id));
        const hasLegacy = previous.pricingRows.some(({ role }) => role === largeCustomer);
        if (rows.some(({ role }) => (customRole(role) && !roles.has(role)) ||
            (role === largeCustomer && !hasLegacy))) return invalid('请选择已定义的定价角色');
        const normalized = rows.map(({ role, minimum, prices }) => ({
          role, minimum, prices: prices.map(({ id, price }) => ({ id, price })),
        }));
        nextSkuList = updatePrices(row.skuList, baselinePrices(normalized, row.skuList), patch);
        if (!nextSkuList) return invalid('规格价格无效');
        patch.pricingRevision = randomUUID();
        await transaction.collection(rulesCollection).doc(id).set({ revision: patch.pricingRevision, rows: normalized });
      }
    } else if (!same(previous.prices, value.prices)) {
      nextSkuList = updatePrices(row.skuList, value.prices, patch);
      if (!nextSkuList) return invalid('规格价格无效，请为每个规格填写非负的整数分金额');
    }
    if (value.skuPoints !== undefined && !same(previous.skuPoints, value.skuPoints)) {
      const updated = updateSkuPoints(nextSkuList || row.skuList, value.skuPoints);
      if (!updated) return invalid('规格积分须为 0 至 1000000 的整数');
      nextSkuList = updated;
    }
    if (value.skuStocks !== undefined && !same(previous.skuStocks, value.skuStocks)) {
      const updated = updateSkuStocks(nextSkuList || row.skuList, value.skuStocks);
      if (!updated) return invalid('规格库存须为 0 至 999999 的整数');
      nextSkuList = updated;
    }
    if (value.skuFreightUnits !== undefined && !same(previous.skuFreightUnits, value.skuFreightUnits)) {
      const updated = updateSkuFreightUnits(nextSkuList || row.skuList, value.skuFreightUnits);
      if (!updated) return invalid('规格运费折算件数须为 0 至 100 的数字（最多两位小数）');
      nextSkuList = updated;
    }
    if (Array.isArray(value.newSkus) && value.newSkus.length > 0) {
      const appended = appendNewSkus(row, nextSkuList || row.skuList, value.newSkus);
      if (appended.error) return invalid(appended.error);
      nextSkuList = appended.skuList;
      patch.specList = db.command.set(appended.specList);
      const allPrices = nextSkuList.map((sku) => Number(sku.priceInfo?.find((e) => Number(e?.priceType) === 1)?.price ?? sku.price ?? 0));
      patch.minSalePrice = Math.min(...allPrices);
      patch.maxSalePrice = Math.max(...allPrices);
      if (row.pricingRevision != null || !same(rows, [])) {
        const baseRows = (same(previous.pricingRows, rows) ? previous.pricingRows : rows)
          .map((r) => ({ role: r.role, minimum: r.minimum, prices: r.prices.map((p) => ({ id: p.id, price: p.price })) }));
        const hasRetailBase = baseRows.some((r) => r.role === 'retail' && r.minimum === 1);
        const addedEntries = appended.addedSkus.map((sku) => ({ id: sku.skuId, price: sku.price }));
        if (hasRetailBase) {
          let pushedRetailBase = false;
          for (const entryRow of baseRows) {
            if (entryRow.role === 'retail' && entryRow.minimum === 1) {
              if (nextTierMode !== 'per_sku' || !pushedRetailBase) {
                entryRow.prices.push(...addedEntries);
                pushedRetailBase = true;
              }
            } else if (nextTierMode !== 'per_sku') {
              entryRow.prices.push(...addedEntries);
            }
          }
        } else {
          baseRows.push({ role: 'retail', minimum: 1, prices: nextSkuList.map((s) => ({ id: String(s.skuId), price: Number(s.priceInfo?.find((e) => Number(e?.priceType) === 1)?.price ?? s.price ?? 0) })) });
        }
        patch.pricingRevision = randomUUID();
        await transaction.collection(rulesCollection).doc(id).set({ revision: patch.pricingRevision, rows: baseRows });
      }
    }
    if (nextSkuList) patch.skuList = db.command.set(nextSkuList);
    if (Object.keys(patch).length) await doc.update(patch);
    return ok(null);
  });
}

const nonnegativeInteger = (value) => Number.isSafeInteger(value) && value >= 0;

async function createGoods(db, { title, price, stock, pointsPerUnit, freightUnits, primaryImage = '', skus, storeId }) {
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 240 ||
      (primaryImage !== '' && !url(primaryImage))) return invalid('请检查商品名称和主图地址');
  const requestedStoreId = typeof storeId === 'string' && storeId.trim() ? storeId.trim() : DEFAULT_STORE.id;
  const stores = await listStores(db);
  const targetStore = stores.find((entry) => entry.id === requestedStoreId);
  if (!targetStore || targetStore.enabled === false) return invalid('所选店铺不存在或已停用');
  const legacy = skus === undefined;
  const entries = legacy ? [{ price, stock, pointsPerUnit, freightUnits }] : skus;
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > 5) return invalid('请填写 1 至 5 款规格');
  const names = new Set();
  for (const [index, entry] of entries.entries()) {
    if (!entry || !nonnegativeInteger(entry.price) || (entry.stock !== undefined && !nonnegativeInteger(entry.stock))) {
      return invalid(`第 ${index + 1} 款的售价须为非负整数分，库存须为非负整数`);
    }
    if (entry.pointsPerUnit !== undefined && (!nonnegativeInteger(entry.pointsPerUnit) || entry.pointsPerUnit > 1000000)) {
      return invalid(`第 ${index + 1} 款的赠送积分须为 0 至 1000000 的整数`);
    }
    if (entry.freightUnits !== undefined && !validFreightUnits(entry.freightUnits)) {
      return invalid(`第 ${index + 1} 款的运费折算件数须为 0 至 100 的数字（最多两位小数）`);
    }
    if (legacy) continue;
    const name = typeof entry.name === 'string' ? entry.name.trim() : '';
    if (!name || name.length > 80 || names.has(name)) return invalid('规格名称须为 1 至 80 个字符且不能重复');
    names.add(name);
  }

  const id = randomUUID();
  const specId = `${id}-spec`;
  const specValueList = [...names].map((specValue, index) => ({ specValueId: `${id}-value-${index + 1}`, specValue }));
  const specList = legacy ? [] : [{ specId, title: '规格', specValueList }];
  const skuList = entries.map(({ price, stock, pointsPerUnit: skuPts, freightUnits: skuFreight }, index) => {
    const normalizedFreight = skuFreight === undefined ? 1 : Math.round(skuFreight * 100) / 100;
    return {
      skuId: legacy ? id : `${id}-sku-${index + 1}`,
      specInfo: legacy ? [] : [{ specId, specValueId: specValueList[index].specValueId }],
      price,
      stockQuantity: stock === undefined ? 1000 : stock,
      ...(skuPts > 0 ? { pointsPerUnit: skuPts } : {}),
      ...(normalizedFreight !== 1 ? { freightUnits: normalizedFreight } : {}),
    };
  });
  const prices = skuList.map((sku) => sku.price);
  return db.runTransaction(async (transaction) => {
    const sequence = transaction.collection('wholesale_number_sequences').doc('goods');
    const current = (await readOptionalDocument(sequence))?.last;
    if (!Number.isSafeInteger(current) || current < 10000000 || current >= 99999999) {
      return { code: 'NUMBER_UNAVAILABLE', message: '商品编号流水未初始化或已用完' };
    }
    const next = current + 1;
    await sequence.update({ last: next });
    await transaction.collection(collection).doc(id).set({
      spuId: String(next), title: title.trim(), primaryImage, images: primaryImage ? [primaryImage] : [],
      desc: [], specList, skuList,
      storeId: targetStore.id, storeName: targetStore.name,
      minSalePrice: Math.min(...prices), maxSalePrice: Math.max(...prices), isPutOnSale: 0, paymentMethod: 'offline',
    });
    return ok({ id, spuId: String(next) });
  });
}

async function archiveGoods(db, { id, action }) {
  if (!validId(id)) return invalid('商品编号无效');
  return db.runTransaction(async (transaction) => {
    const doc = transaction.collection(collection).doc(id);
    const row = await readOptionalDocument(doc);
    if (!row) return invalid('商品不存在');
    const archivedByMerchant = action === 'goods.remove';
    if (Boolean(row.archivedByMerchant) !== archivedByMerchant) {
      await doc.update({ isPutOnSale: 0, archivedByMerchant });
    }
    return ok(null);
  });
}

async function removeGoodsBatch(db, { ids }) {
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 50 || ids.some((id) => !validId(id))) {
    return invalid('请选择 1 至 50 件有效商品');
  }
  const uniqueIds = [...new Set(ids)];
  return db.runTransaction(async (transaction) => {
    let found = 0;
    let removed = 0;
    for (const id of uniqueIds) {
      const doc = transaction.collection(collection).doc(id);
      const row = await readOptionalDocument(doc);
      if (!row) continue;
      found += 1;
      if (!row.archivedByMerchant) {
        await doc.update({ isPutOnSale: 0, archivedByMerchant: true });
        removed += 1;
      }
    }
    if (!found) return invalid('所选商品不存在');
    return ok({ removed, total: uniqueIds.length });
  });
}

module.exports = { listGoods, detailGoods, saveGoods, createGoods, archiveGoods, removeGoodsBatch };
