import { displayProductImage } from '../../common/product-image';
import { skuTierPrice, skuTierProgress, formatTierHintText } from '../good/sku-pricing';

export function createCloudDatabaseRequest(db, requestOrder) {
  const _ = db.command;
  const table = (name) => db.collection('wholesale_' + name);
  const success = (data) => ({ data, code: 'Success', success: true });
  const pageSize = (value) => Math.min(100, Math.max(1, Math.floor(Number(value) || 20)));
  const pageNumber = (value) => Math.max(1, Math.floor(Number(value) || 1));

  const fail = (message) => { throw new Error(message); };
  const clean = ({ _id, _openid, ...data }) => data;
  const id = (value) => {
    if (!['string', 'number'].includes(typeof value) || !String(value).trim() || String(value).length > 128) {
      fail('缺少有效的业务 ID');
    }
    return String(value);
  };
  const key = (value) => _.in(/^\d{1,15}$/.test(id(value)) ? [id(value), Number(value)] : [id(value)]);
  const userQuery = (name, where) => table(name).where(where
    ? _.and([{ _openid: '{openid}' }, where])
    : { _openid: '{openid}' });

  async function first(query) {
    return (await query.limit(1).get()).data[0];
  }

  async function required(query, label) {
    const row = await first(query);
    if (!row) fail(label + '不存在');
    return row;
  }

  async function setting(name, fallback) {
    const row = await first(table('settings').where(_.or([{ _id: name }, { key: name }])));
    return row ? (row.value ?? clean(row)) : fallback;
  }

  async function page(query, number, size, field = '_id', direction = 'asc') {
    const result = [];
    const ordered = field === '_id' ? query.orderBy(field, direction) : query.orderBy(field, direction).orderBy('_id', 'asc');
    for (let offset = 0; offset < size; offset += 20) {
      const limit = Math.min(20, size - offset);
      const { data } = await ordered.skip((number - 1) * size + offset).limit(limit).get();
      result.push(...data);
      if (data.length < limit) break;
    }
    return result;
  }

  function productQuery(where) {
    const active = { isPutOnSale: _.nin([0, '0', false]) };
    return table('goods').where(where ? _.and([active, where]) : active);
  }

  const unclassifiedGoods = () => _.or([
    { categoryId: _.exists(false) },
    { categoryId: _.in([null, '']) },
  ]);

  async function categoryList() {
    const [rows, unclassified] = await Promise.all([
      page(table('categories'), 1, 100),
      first(productQuery(unclassifiedGoods()).field({ _id: true })),
    ]);
    const roots = rows.flatMap((row) => Array.isArray(row.items) ? row.items : [row]);
    const ids = new Map();
    const nodeId = (node) => String(node.categoryId ?? node.groupId ?? node.id ?? node._id ?? '').trim();
    const collectIds = (nodes) => {
      for (const node of nodes) {
        if (!node?.name) continue;
        const value = nodeId(node);
        ids.set(value, (ids.get(value) || 0) + 1);
        if (Array.isArray(node.children)) collectIds(node.children);
      }
    };
    collectIds(roots);
    const normalize = (nodes, prefix = '') => nodes.flatMap((node, index) => {
      if (!node?.name) return [];
      const path = prefix ? `${prefix}.${index}` : String(index);
      const value = nodeId(node);
      return [{
        ...clean(node),
        categoryId: value && ids.get(value) === 1 ? value : `tree:${path}`,
        children: Array.isArray(node.children) ? normalize(node.children, path) : [],
      }];
    });
    const categories = normalize(roots);
    if (unclassified) {
      categories.unshift({ name: '未分类商品', unclassified: true, children: [] });
    }
    return categories;
  }

  async function product(spuId) {
    return required(productQuery(_.or([{ spuId: key(spuId) }, { _id: id(spuId) }])), '商品');
  }

  function card(row) {
    const specTag = String(row.specList?.[0]?.specValueList?.[0]?.specValue || '').trim();
    const maxPts = (Array.isArray(row.skuList) ? row.skuList : []).reduce((max, sku) => {
      const pts = Math.floor(Number(sku?.pointsPerUnit) || 0);
      return pts > max ? pts : max;
    }, 0);
    return {
      spuId: String(row.spuId ?? row._id),
      title: row.title,
      thumb: displayProductImage(row.primaryImage || row.thumb || ''),
      price: row.minSalePrice ?? row.price,
      originPrice: row.maxLinePrice ?? row.originPrice,
      spuTagList: row.spuTagList || [],
      tags: (row.spuTagList || []).map((tag) => tag.title),
      specTag,
      pointsHint: maxPts > 0 ? `赠${maxPts}积分` : '',
    };
  }

  async function search(params = {}, history = false) {
    const { keyword, minPrice, maxPrice, sort, sortType, categoryId, unclassified } = params;
    const where = {};
    const term = typeof keyword === 'string' ? keyword.trim().slice(0, 80) : '';
    // Normalize the everyday name before splitting; keep the original for search history.
    const titleTerm = term.replace(/裙子/g, ' 裙 ');
    const words = [...new Set(titleTerm.split(/\s+/).filter(Boolean))].slice(0, 8);
    const titleFilters = words.map((word) => {
      const literal = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = () => db.RegExp({ regexp: literal, options: 'i' });
      return _.or([{ title: match() }, { searchAliases: match() }]);
    });
    if (minPrice != null || maxPrice != null) {
      where.minSalePrice = _.gte(Number(minPrice) || 0);
      if (maxPrice != null) where.minSalePrice = where.minSalePrice.and(_.lte(Number(maxPrice)));
    }
    const filters = Object.keys(where).length ? [where, ...titleFilters] : titleFilters;
    if (categoryId != null) {
      const matchCategory = key(categoryId);
      filters.push(_.or([{ categoryId: matchCategory }, { categoryIds: matchCategory }]));
    }
    if (unclassified === true) filters.push(unclassifiedGoods());
    const query = productQuery(filters.length > 1 ? _.and(filters) : filters[0]);
    const n = pageNumber(params.pageNum);
    const size = pageSize(params.pageSize);
    const [rows, count] = await Promise.all([
      page(query, n, size, sort === 1 ? 'minSalePrice' : '_id', sort === 1 && sortType === 1 ? 'desc' : 'asc'),
      query.count(),
    ]);
    if (history && params.saveHistory !== false && term && n === 1) {
      try {
        const profile = await first(userQuery('profiles'));
        const previous = Array.isArray(profile?.historyWords) ? profile.historyWords : [];
        if (previous[0] !== term) {
          await writeProfile({ historyWords: [...new Set([term, ...previous])].slice(0, 20) }, profile);
        }
      } catch (error) {
        console.warn('搜索历史保存失败', error.errCode || error.code || error.name);
      }
    }
    return {
      pageNum: n,
      pageSize: size,
      totalCount: count.total,
      spuList: rows.map((row) => {
        const item = card(row);
        if (history) item.tags = item.tags.map((title) => ({ title }));
        return item;
      }),
    };
  }

  function commentQuery(spuId, extra = {}) {
    return table('comments').where({ spuId: key(spuId), ...extra });
  }

  function publicComment(row) {
    const comment = clean(row);
    delete comment.uid;
    delete comment.orderNo;
    if (comment.isAnonymity) {
      comment.userName = '匿名用户';
      comment.userHeadUrl = '';
    }
    return { ...comment, commentResources: comment.commentResources || [] };
  }

  async function countComments(spuId) {
    const scores = [{}, { commentScore: _.gte(4) }, { commentScore: 3 }, { commentScore: _.lte(2) }, { hasImage: true }];
    const [commentCount, goodCount, middleCount, badCount, hasImageCount] = await Promise.all(
      scores.map(async (query) => (await commentQuery(spuId, query).count()).total),
    );
    return { commentCount, goodCount, middleCount, badCount, hasImageCount,
      goodRate: commentCount ? goodCount * 100 / commentCount : 0, uidCount: 0 };
  }

  async function priceSchedules(products, partial = false) {
    const configured = [...new Map(products.filter(({ pricingRevision }) => pricingRevision != null)
      .map((goods) => [goods._id, goods])).values()];
    const schedules = new Map();
    for (let offset = 0; offset < configured.length; offset += 100) {
      const batch = configured.slice(offset, offset + 100);
      let quotes;
      try {
        const { data } = await requestOrder('pricing.quote', [batch.map(({ _id }) => _id), partial]);
        quotes = new Map(data.map((quote) => [quote.id, quote]));
      } catch (error) {
        if (!partial) throw error;
        quotes = new Map();
      }
      for (const { _id, pricingRevision } of batch) {
        const quote = quotes.get(_id);
        if (quote?.revision === pricingRevision && quote.tiers?.length) {
          schedules.set(_id, quote.tiers);
        } else if (partial) {
          schedules.set(_id, null);
        } else {
          fail('商品价格刚刚更新，请刷新重试');
        }
      }
    }
    return schedules;
  }

  function applyPrice(item, tiers, count) {
    if (!tiers) return item;
    const price = skuTierPrice(tiers, item.skuId, count);
    if (!Number.isSafeInteger(price) || price < 0) fail('商品阶梯价格配置有误');
    return { ...item, price };
  }

  function skuItem(goods, skuId) {
    const sku = (goods.skuList || []).find((item) => String(item.skuId) === id(skuId));
    if (!sku) fail('商品规格不存在');
    const price = Number(sku.priceInfo?.find((item) => Number(item.priceType) === 1)?.price ?? sku.price ?? goods.minSalePrice);
    if (!Number.isSafeInteger(price) || price < 0) fail('商品价格配置错误');
    const thumb = displayProductImage(sku.skuImage || sku.image || goods.primaryImage || '');
    const rawStoreId = String(goods.storeId || '1');
    const storeName = goods.storeName || '德米';
    const storeId = storeName === '德米' && ['1', '1000'].includes(rawStoreId) ? '1' : rawStoreId;
    return {
      spuId: String(goods.spuId ?? goods._id), skuId: String(sku.skuId),
      extKey: JSON.stringify([String(goods.spuId ?? goods._id), String(sku.skuId)]),
      title: goods.title, goodsName: goods.title, thumb, primaryImage: thumb,
      storeId, storeName,
      price, stockQuantity: Number(sku.stockInfo?.stockQuantity ?? sku.stockQuantity) || 0,
      pointsPerUnit: Math.max(0, Math.floor(Number(sku.pointsPerUnit) || 0)),
      freightUnits: normalizeFreightUnits(sku.freightUnits),
      specInfo: (sku.specInfo || []).map((spec) => {
        const type = (goods.specList || []).find((entry) => String(entry.specId) === String(spec.specId));
        const value = type?.specValueList?.find((entry) => String(entry.specValueId) === String(spec.specValueId));
        return { specTitle: spec.specTitle || type?.title || '', specValue: spec.specValue || value?.specValue || '' };
      }),
    };
  }

  function normalizeFreightUnits(raw) {
    if (raw === undefined || raw === null || raw === '') return 1;
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0 || n > 100) return 1;
    return Math.round(n * 100) / 100;
  }

  function formatFreightUnits(hundredths) {
    return Number((Math.max(0, hundredths) / 100).toFixed(2)).toString();
  }

  const validQuantity = (value) => Number.isSafeInteger(value) && value >= 1 && value <= 9999;

  function quantity(value) {
    const result = Number(value);
    if (!['number', 'string'].includes(typeof value) || !validQuantity(result)) fail('购买数量无效');
    return result;
  }

  const sameSku = (row, target) => String(row.spuId) === id(target.spuId) && String(row.skuId) === id(target.skuId);

  async function cartProducts(items) {
    const ids = [...new Set(items.map((item) => String(item.spuId)))];
    const products = new Map();
    for (let offset = 0; offset < ids.length; offset += 20) {
      const keys = ids.slice(offset, offset + 20);
      const numericIds = keys.filter((key) => /^(0|[1-9]\d{0,14})$/.test(key)).map(Number);
      const rows = await page(productQuery(_.or([{ spuId: _.in([...keys, ...numericIds]) }, { _id: _.in(keys) }])), 1, 100);
      rows.forEach((row) => products.set(row._id, row));
    }
    return [...products.values()];
  }

  const matchesProduct = (goods, spuId) => String(goods.spuId ?? goods._id) === String(spuId) || goods._id === String(spuId);

  let cartWrites = Promise.resolve();

  function mutateCart(action, params = {}) {
    const write = cartWrites.then(() => saveCart(action, params));
    cartWrites = write.catch(() => {});
    return write;
  }

  async function readCartRows() {
    const query = userQuery('cart').orderBy('_id', 'asc');
    const rows = [];
    for (let offset = 0; ; offset += 20) {
      const { data } = await query.skip(offset).limit(20).get();
      rows.push(...data.filter((row) => Array.isArray(row.items)));
      if (data.length < 20) return rows;
    }
  }

  const itemKey = (item) => JSON.stringify([String(item.spuId), String(item.skuId)]);

  function mergeCartRows(rows) {
    const items = new Map();
    for (const row of rows) {
      for (const item of row.items) {
        const key = itemKey(item);
        const previous = items.get(key);
        const count = Number(item.quantity) || 0;
        if (previous) {
          previous.quantity += count;
          previous.isSelected = previous.isSelected || item.isSelected;
        } else {
          items.set(key, { ...item, quantity: count });
        }
      }
    }
    return [...items.values()];
  }

  async function saveCart(action, params) {
    const rows = await readCartRows();
    const items = mergeCartRows(rows);
    const isQuantityChange = action === 'add' || action === 'quantity';
    if (!rows.length && !isQuantityChange) return { count: 0 };

    if (action === 'switchSku') {
      const spuId = id(params.spuId);
      const oldSkuId = id(params.oldSkuId);
      const newSkuId = id(params.newSkuId);
      if (oldSkuId === newSkuId) return { count: items.reduce((sum, item) => sum + item.quantity, 0) };
      const oldItem = items.find((item) => sameSku(item, { spuId, skuId: oldSkuId }));
      if (!oldItem) fail('购物车商品不存在');
      const newSku = { ...skuItem(await product(spuId), newSkuId), spuId };
      const existingNew = items.find((item) => sameSku(item, newSku));
      const nextQuantity = quantity((existingNew?.quantity || 0) + Number(oldItem.quantity));
      if (nextQuantity > newSku.stockQuantity) fail('目标规格库存不足');
      const next = { ...newSku, quantity: nextQuantity, isSelected: Boolean(existingNew?.isSelected || oldItem.isSelected) };
      const matchedRows = rows.filter((row) => row.items.some((item) => sameSku(item, oldItem) || sameSku(item, newSku)));
      const target = matchedRows[0] || rows[0];
      const updated = target.items.filter((item) => !sameSku(item, oldItem) && !sameSku(item, newSku));
      updated.push(next);
      // Write merged result to target first so a partial failure never drops the item.
      await writeCartItems(target, updated);
      for (const row of matchedRows.slice(1)) {
        await writeCartItems(row, row.items.filter((item) => !sameSku(item, oldItem) && !sameSku(item, newSku)));
      }
      return { count: mergeCartRows(rows).reduce((sum, item) => sum + item.quantity, 0) };
    }

    if (isQuantityChange) {
      const sku = { ...skuItem(await product(params.spuId), params.skuId), spuId: id(params.spuId) };
      const previous = items.find((item) => sameSku(item, sku));
      if (!previous && action === 'quantity') fail('购物车商品不存在');
      if (!previous && items.length >= 100) fail('购物车最多可放 100 种规格');
      const nextQuantity = quantity((action === 'add' ? previous?.quantity || 0 : 0) + quantity(params.quantity));
      if (nextQuantity > sku.stockQuantity) fail('当前商品库存不足');
      const next = { ...sku, quantity: nextQuantity, isSelected: previous?.isSelected ?? true };
      if (!rows.length) {
        await table('cart').add({ data: { items: [next], updatedAt: db.serverDate() } });
        return { count: nextQuantity };
      }

      // A cart can already have several documents from older sessions. Update the
      // existing SKU where possible and keep other SKUs in their original documents.
      const matchedRows = rows.filter((row) => row.items.some((item) => sameSku(item, sku)));
      const target = matchedRows[0] || rows[0];
      const updated = target.items.filter((item) => !sameSku(item, sku));
      updated.push(next);
      for (const row of matchedRows.slice(1)) {
        await writeCartItems(row, row.items.filter((item) => !sameSku(item, sku)));
      }
      await writeCartItems(target, updated);
    } else {
      const bulkSelect = (action === 'selectAll' || action === 'selectStore') && !!params.isSelected;
      const valid = (action === 'clearInvalid' || bulkSelect) ? await cartProducts(items) : [];
      const invalidKeys = new Set(action === 'clearInvalid' ? items.filter((item) =>
        !validQuantity(item.quantity) || !valid.some((goods) => matchesProduct(goods, item.spuId)
          && (goods.skuList || []).some((sku) => String(sku.skuId) === String(item.skuId)))).map(itemKey) : []);
      let deleteBatchKeys = null;
      if (action === 'deleteBatch') {
        if (!Array.isArray(params.items) || !params.items.length || params.items.length > 100) {
          fail('请选择要删除的商品');
        }
        deleteBatchKeys = new Set(params.items.map((entry) => itemKey({ spuId: id(entry.spuId), skuId: id(entry.skuId) })));
      }
      const selectableKeys = new Set(bulkSelect ? items.filter((item) => {
        const goods = valid.find((entry) => matchesProduct(entry, item.spuId));
        const skuRecord = goods && (goods.skuList || []).find((sku) => String(sku.skuId) === String(item.skuId));
        const stock = Number(skuRecord?.stockInfo?.stockQuantity ?? skuRecord?.stockQuantity) || 0;
        return validQuantity(item.quantity) && stock > 0 && Number(item.quantity) <= stock;
      }).map(itemKey) : []);
      for (const row of rows) {
        let updated;
        if (action === 'delete') {
          updated = row.items.filter((item) => !sameSku(item, params));
        } else if (action === 'deleteBatch') {
          updated = row.items.filter((item) => !deleteBatchKeys.has(itemKey(item)));
        } else if (action === 'clearInvalid') {
          updated = row.items.filter((item) => !invalidKeys.has(itemKey(item)));
        } else {
          updated = row.items.map((item) => {
            const rawStoreId = String(item.storeId || '1');
            const normalizedStoreId = item.storeName === '德米' && ['1', '1000'].includes(rawStoreId) ? '1' : rawStoreId;
            const matches = action === 'select'
              ? sameSku(item, params)
              : action === 'selectAll' || normalizedStoreId === String(params.storeId);
            if (!matches) return item;
            const nextSelected = bulkSelect ? selectableKeys.has(itemKey(item)) : !!params.isSelected;
            return item.isSelected === nextSelected ? item : { ...item, isSelected: nextSelected };
          });
        }
        if (updated.length !== row.items.length || updated.some((item, index) => item !== row.items[index])) {
          await writeCartItems(row, updated);
        }
      }
    }
    return { count: mergeCartRows(rows).reduce((sum, item) => sum + item.quantity, 0) };
  }

  async function writeCartItems(row, items) {
    const result = await table('cart').doc(row._id).update({ data: { items: _.set(items), updatedAt: db.serverDate() } });
    if (result.stats && !result.stats.updated) fail('购物车未保存，请刷新后重试');
    row.items = items;
  }

  function buildAvailableSkus(goods, tiers, count) {
    return (goods.skuList || []).map((entry) => {
      const base = skuItem(goods, entry.skuId);
      const priced = tiers ? applyPrice(base, tiers, count) : base;
      return {
        skuId: priced.skuId,
        specs: priced.specInfo.map((spec) => spec.specValue).filter(Boolean).join(' / ') || '默认规格',
        price: priced.price,
        stockQuantity: priced.stockQuantity,
        thumb: priced.thumb,
      };
    });
  }

  async function cart({ previewPrices = true } = {}) {
    await cartWrites;
    const items = mergeCartRows(await readCartRows());
    const stores = new Map();
    const invalidGoodItems = [];
    const products = await cartProducts(items);
    const lines = [];
    const combined = new Map();
    for (const row of items) {
      const goods = products.find((item) => matchesProduct(item, row.spuId));
      if (!goods || !(goods.skuList || []).some((sku) => String(sku.skuId) === String(row.skuId))) {
        invalidGoodItems.push(row);
        continue;
      }
      const item = { ...row, ...skuItem(goods, row.skuId), spuId: String(row.spuId) };
      if (!validQuantity(item.quantity)) {
        invalidGoodItems.push(item);
        continue;
      }
      const selected = item.isSelected && item.quantity <= item.stockQuantity;
      if (selected) combined.set(goods._id, (combined.get(goods._id) || 0) + item.quantity);
      lines.push({ goods, item, selected });
    }
    const schedules = previewPrices ? await priceSchedules(lines.map(({ goods }) => goods), true) : new Map();
    for (const { goods, item: line, selected } of lines) {
      const tiers = schedules.get(goods._id);
      const isPerSku = goods.tierPricingMode === 'per_sku';
      const activeCount = selected ? (isPerSku ? line.quantity : combined.get(goods._id)) : 0;
      const quoteQty = selected ? (isPerSku ? line.quantity : combined.get(goods._id)) : 1;
      const priced = tiers === null ? { ...line, priceUnavailable: true }
        : applyPrice(line, tiers, quoteQty);
      const tierHint = tiers && tiers !== null ? skuTierProgress(tiers, priced.skuId, activeCount) : null;
      const item = {
        ...priced,
        productKey: String(goods._id || line.spuId),
        tierPricingMode: goods.tierPricingMode || '',
        pricingTiers: Array.isArray(tiers) ? tiers : null,
        baseSkuPrice: Number(line.price) || 0,
        tierHint,
        tierHintText: formatTierHintText(tierHint),
        availableSkus: buildAvailableSkus(goods, tiers && tiers !== null ? tiers : null, quoteQty),
      };
      if (!stores.has(item.storeId)) {
        stores.set(item.storeId, { storeId: item.storeId, storeName: item.storeName,
          promotionGoodsList: [{ promotionCode: 'EMPTY_PROMOTION', goodsPromotionList: [] }] });
      }
      stores.get(item.storeId).promotionGoodsList[0].goodsPromotionList.push(item);
    }
    return success({ storeGoods: [...stores.values()], invalidGoodItems, pricingError: [...schedules.values()].includes(null), totalDiscountAmount: 0 });
  }

  function addressView(row) {
    const { phone, provinceName = '', cityName = '', districtName = '', detailAddress = '' } = row;
    const addressId = row.addressId || row._id;
    return { ...clean(row), id: String(addressId), addressId: String(addressId), phoneNumber: phone,
      address: provinceName + cityName + districtName + detailAddress, tag: row.addressTag || '',
      labelIndex: row.addressTag === '家' ? 0 : row.addressTag === '公司' ? 1 : null };
  }

  async function addressById(addressId) {
    const addresses = table('addresses');
    // The collection's PRIVATE ACL limits client reads to the creator.
    const documentId = id(addressId);
    const row = await first(addresses.where({ _id: documentId }));
    if (row) return row;
    return required(addresses.where({ addressId: key(documentId) }), '收货地址');
  }

  async function saveAddress(input) {
    const fields = ['name', 'phone', 'countryName', 'countryCode', 'provinceName', 'provinceCode',
      'cityName', 'cityCode', 'districtName', 'districtCode', 'detailAddress', 'addressTag'];
    const data = {};
    fields.forEach((field) => {
      data[field] = typeof input[field] === 'string' ? input[field].trim().slice(0, 100) : '';
    });
    if (!data.name || !/^1\d{10}$/.test(data.phone) || !data.detailAddress || !data.districtName) fail('请填写完整的收货地址');
    data.isDefault = input.isDefault ? 1 : 0;
    let rowId;
    if (input.addressId) {
      const existing = await addressById(input.addressId);
      rowId = existing._id;
      data.addressId = existing.addressId || existing._id;
      const result = await table('addresses').doc(rowId).update({ data });
      if (result.stats?.updated === 0) fail('地址未保存，请刷新后重试');
    } else {
      const added = await table('addresses').add({ data });
      rowId = added._id;
      if (!rowId) fail('数据库未返回收货地址编号');
    }
    if (data.isDefault) {
      const previous = await page(table('addresses').where({ _id: _.neq(rowId), isDefault: 1 }), 1, 100);
      await Promise.all(previous.map((row) =>
        table('addresses').doc(row._id).update({ data: { isDefault: 0 } }),
      ));
    }
    return addressView({ _id: rowId, ...data });
  }

  async function writeProfile(update, existing, initial = update) {
    if (existing) {
      await table('profiles').doc(existing._id).update({ data: update });
    } else {
      await table('profiles').add({ data: initial });
    }
  }

  async function orderByNo(orderNo) {
    return (await requestOrder('detail', [id(orderNo)])).data;
  }

  async function checkout(params) {
    const items = params?.goodsRequestList;
    if (!Array.isArray(items) || !items.length || items.length > 100) fail('请选择要结算的商品');
    const totals = new Map();
    const combined = new Map();
    const groups = new Map();
    const methods = new Set();
    const products = new Map();
    const lines = [];
    for (const row of items) {
      const spuId = id(row?.spuId);
      if (!products.has(spuId)) products.set(spuId, await product(spuId));
      const goods = products.get(spuId);
      const method = goods.paymentMethod ?? 'offline';
      if (!['offline', 'wechat'].includes(method)) fail('商品付款方式配置有误');
      methods.add(method);
      const sku = skuItem(goods, row.skuId);
      const count = quantity(row.quantity);
      const skuKey = JSON.stringify([goods._id, sku.skuId]);
      const total = (totals.get(skuKey) || 0) + count;
      if (total > sku.stockQuantity) fail('当前商品库存不足');
      if (total > 9999) fail('购买数量无效');
      totals.set(skuKey, total);
      combined.set(goods._id, (combined.get(goods._id) || 0) + count);
      lines.push({ goods, sku, count });
    }
    const schedules = await priceSchedules([...products.values()]);
    for (const { goods, sku: line, count } of lines) {
      const skuKey = JSON.stringify([goods._id, line.skuId]);
      const tierQty = goods.tierPricingMode === 'per_sku' ? totals.get(skuKey) : combined.get(goods._id);
      const sku = applyPrice(line, schedules.get(goods._id), tierQty);
      if (!groups.has(sku.storeId)) {
        groups.set(sku.storeId, { storeId: sku.storeId, storeName: sku.storeName, skuDetailVos: [],
          couponList: [], deliveryFee: '0', storeTotalAmount: 0, storeTotalPayAmount: 0, goodsCount: 0 });
      }
      const group = groups.get(sku.storeId);
      const subtotal = sku.price * count;
      group.goodsCount += count;
      group.storeTotalAmount += subtotal;
      group.storeTotalPayAmount += subtotal;
      group.skuDetailVos.push({ ...sku, goodsDocumentId: String(goods._id || ''), quantity: count, skuSpecLst: sku.specInfo, image: sku.thumb,
        payPrice: sku.price, settlePrice: sku.price, realSettlePrice: sku.price, totalSkuPrice: subtotal });
    }
    const paymentMethod = methods.size > 1 ? 'mixed' : [...methods][0];
    const storeGoodsList = [...groups.values()];
    const totalAmount = storeGoodsList.reduce((sum, group) => sum + group.storeTotalAmount, 0);
    const totalPlannedPoints = storeGoodsList.reduce(
      (sum, group) => sum + group.skuDetailVos.reduce((s, item) => s + (Number(item.pointsPerUnit) || 0) * (Number(item.quantity) || 0), 0),
      0,
    );
    if (!Number.isSafeInteger(totalAmount)) fail('订单金额超出范围');
    const addressId = params.userAddressReq?.addressId || params.userAddressReq?.id;
    const address = addressId ? await addressById(addressId) : await first(table('addresses').where({ isDefault: 1 }));
    const shippingRaw = await setting('shipping', {
      mode: 'promo_free',
      promoLabel: '开业活动免运费',
      baseFee: 1500,
      freeAmountThreshold: 15000,
      freeQtyThreshold: 5,
      freeQtySpuIds: [],
    });
    const shippingMode = shippingRaw?.mode === 'rule' ? 'rule' : 'promo_free';
    const shippingPromoLabel = typeof shippingRaw?.promoLabel === 'string' && shippingRaw.promoLabel.trim()
      ? shippingRaw.promoLabel.trim() : '开业活动免运费';
    const shippingBaseFee = Number.isSafeInteger(Number(shippingRaw?.baseFee)) && Number(shippingRaw?.baseFee) >= 0
      ? Number(shippingRaw.baseFee) : 1500;
    const freeAmt = Number.isSafeInteger(Number(shippingRaw?.freeAmountThreshold)) && Number(shippingRaw?.freeAmountThreshold) >= 0
      ? Number(shippingRaw.freeAmountThreshold) : 15000;
    const freeQty = Number.isSafeInteger(Number(shippingRaw?.freeQtyThreshold)) && Number(shippingRaw?.freeQtyThreshold) >= 0
      ? Number(shippingRaw.freeQtyThreshold) : 5;
    const spuList = Array.isArray(shippingRaw?.freeQtySpuIds)
      ? shippingRaw.freeQtySpuIds.map((v) => String(v || '').trim()).filter(Boolean) : [];
    const spuSet = spuList.length ? new Set(spuList) : null;
    const regionList = Array.isArray(shippingRaw?.deliveryRegions)
      ? shippingRaw.deliveryRegions.map((v) => String(v || '').trim()).filter(Boolean) : [];
    const excludedRegionList = Array.isArray(shippingRaw?.excludedRegions)
      ? shippingRaw.excludedRegions.map((v) => String(v || '').trim()).filter(Boolean) : [];
    const hasRegionRule = regionList.length > 0 || excludedRegionList.length > 0;
    const outOfRegionPolicy = shippingRaw?.outOfRegionPolicy === 'block' ? 'block' : 'charge';
    const addressText = address
      ? [address.provinceName, address.cityName, address.districtName, address.detailAddress]
        .filter((v) => typeof v === 'string' && v.trim()).join(' ')
      : '';
    const matchesRegionPattern = (haystack, pattern) => {
      if (!haystack || typeof pattern !== 'string') return false;
      const tokens = pattern.split(/[\s/+]+/).filter(Boolean);
      return tokens.length > 0 && tokens.every((token) => haystack.includes(token));
    };
    const isExcluded = excludedRegionList.length > 0 && Boolean(address) && excludedRegionList.some((p) => matchesRegionPattern(addressText, p));
    const matchedDelivery = regionList.length > 0 ? regionList.some((p) => matchesRegionPattern(addressText, p)) : true;
    const isOutOfRegion = Boolean(address) && (isExcluded || (regionList.length > 0 && !matchedDelivery));
    const formatYuan = (cents) => {
      const y = (Number(cents) || 0) / 100;
      return Number.isInteger(y) ? String(y) : y.toFixed(2);
    };
    const isPickup = params.deliveryType === 'pickup';
    const distanceEnabled = shippingRaw?.distanceEnabled === true;
    const amapMode = shippingRaw?.amapMode === 'region'
      ? 'region'
      : (shippingRaw?.amapMode === 'drive' ? 'drive' : (
        (shippingRaw?.freeDriveMinutes !== undefined || shippingRaw?.freeDistanceKm !== undefined || shippingRaw?.maxDistanceKm !== undefined)
          ? 'drive' : 'region'
      ));
    const rawDriveMinutes = Number(shippingRaw?.freeDriveMinutes);
    const freeDriveMinutes = shippingRaw?.freeDriveMinutes !== undefined && shippingRaw?.freeDriveMinutes !== null &&
      shippingRaw?.freeDriveMinutes !== '' && Number.isSafeInteger(rawDriveMinutes) && rawDriveMinutes >= 0 && rawDriveMinutes <= 300
      ? rawDriveMinutes : 30;
    const rawFreeKm = Number(shippingRaw?.freeDistanceKm);
    const freeDistanceKm = shippingRaw?.freeDistanceKm !== undefined && shippingRaw?.freeDistanceKm !== null &&
      shippingRaw?.freeDistanceKm !== '' && Number.isFinite(rawFreeKm) && rawFreeKm >= 0 && rawFreeKm <= 200
      ? Math.round(rawFreeKm * 10) / 10 : 0;
    const rawMaxKm = Number(shippingRaw?.maxDistanceKm);
    const maxDistanceKm = shippingRaw?.maxDistanceKm !== undefined && shippingRaw?.maxDistanceKm !== null &&
      shippingRaw?.maxDistanceKm !== '' && Number.isFinite(rawMaxKm) && rawMaxKm >= 0 && rawMaxKm <= 1000
      ? Math.round(rawMaxKm * 10) / 10 : 0;
    let estimate = null;
    if (!isPickup && distanceEnabled && address && typeof requestOrder === 'function') {
      try {
        const res = await requestOrder('shipping.estimate', [{ address }]);
        estimate = res?.data || null;
      } catch {
        estimate = null;
      }
    }
    const resolvedAddr = (distanceEnabled && amapMode === 'region' && estimate?.resolvedAddress)
      ? estimate.resolvedAddress : null;
    const regionLabel = resolvedAddr?.districtName
      ? `已识别：${resolvedAddr.districtName}${resolvedAddr.township || ''}`
      : '';
    const driving = (distanceEnabled && amapMode === 'drive' && estimate &&
      Number.isFinite(estimate.durationMinutes) && Number.isFinite(estimate.distanceKm))
      ? estimate : null;
    const hasDriving = Boolean(driving);
    let distDesc = '';
    let effectiveHasRegionRule = hasRegionRule;
    let effectiveOutOfRegion = isOutOfRegion;
    let overMaxDistance = false;
    if (hasDriving) {
      distDesc = `距档口约${driving.distanceKm}公里（车程约${driving.durationMinutes}分钟）`;
      if (maxDistanceKm > 0 && driving.distanceKm > maxDistanceKm) {
        overMaxDistance = true;
      } else {
        const hasMinutes = freeDriveMinutes > 0;
        const hasKm = freeDistanceKm > 0;
        const isNearByDrive = (hasMinutes && hasKm)
          ? (driving.durationMinutes <= freeDriveMinutes || driving.distanceKm <= freeDistanceKm)
          : (hasMinutes ? driving.durationMinutes <= freeDriveMinutes : (hasKm ? driving.distanceKm <= freeDistanceKm : false));
        effectiveHasRegionRule = hasMinutes || hasKm;
        effectiveOutOfRegion = effectiveHasRegionRule && !isNearByDrive;
      }
    } else if (resolvedAddr) {
      const expectedDistrict = typeof address?.districtName === 'string' ? address.districtName.trim() : '';
      if (!expectedDistrict || !resolvedAddr.districtName || resolvedAddr.districtName === expectedDistrict) {
        const mergedText = [
          resolvedAddr.provinceName || address?.provinceName,
          resolvedAddr.cityName || address?.cityName,
          resolvedAddr.districtName || address?.districtName,
          resolvedAddr.township,
          address?.detailAddress,
        ].filter((v) => typeof v === 'string' && v.trim()).join(' ');
        const matchedExcl = excludedRegionList.length > 0 && excludedRegionList.some((p) => matchesRegionPattern(mergedText, p));
        const matchedDeliv = regionList.length > 0 ? regionList.some((p) => matchesRegionPattern(mergedText, p)) : true;
        effectiveOutOfRegion = matchedExcl || (regionList.length > 0 && !matchedDeliv);
      }
    }
    const pickupAddress = typeof shippingRaw?.pickupAddress === 'string' && shippingRaw.pickupAddress.trim()
      ? shippingRaw.pickupAddress.trim() : '广州市花都区雅瑶综合市场 A10栋13档';
    let settleType = 1;
    let deliveryFee = 0;
    let deliveryFeeLabel = shippingPromoLabel;
    let deliveryFeeHint = '';
    if (isPickup) {
      settleType = 1;
      deliveryFee = 0;
      deliveryFeeLabel = '到店自提免运费';
      deliveryFeeHint = '';
    } else if (overMaxDistance) {
      settleType = 0;
      deliveryFee = 0;
      deliveryFeeLabel = '超出配送范围';
      deliveryFeeHint = `${distDesc}，超出${maxDistanceKm}公里配送范围，请联系客服`;
    } else if (effectiveOutOfRegion && outOfRegionPolicy === 'block') {
      settleType = 0;
      deliveryFee = 0;
      deliveryFeeLabel = '超出配送范围';
      deliveryFeeHint = hasDriving
        ? `${distDesc}，超出配送范围，请联系客服`
        : '当前收货地址不在配送范围内，请更换地址或联系客服';
    } else if (shippingMode === 'promo_free') {
      if (effectiveOutOfRegion) {
        deliveryFee = shippingBaseFee;
        deliveryFeeLabel = '';
        deliveryFeeHint = hasDriving
          ? `${distDesc}，超出免运范围，按基础运费收取`
          : '当前地址超出免运地区，按基础运费收取';
      } else if (hasDriving) {
        deliveryFeeHint = distDesc;
      } else if (regionLabel) {
        deliveryFeeHint = regionLabel;
      }
    } else if (shippingBaseFee <= 0) {
      deliveryFeeLabel = '免运费';
      if (hasDriving) deliveryFeeHint = distDesc;
    } else if (effectiveHasRegionRule && address && !effectiveOutOfRegion) {
      deliveryFee = 0;
      deliveryFeeLabel = shippingPromoLabel;
      deliveryFeeHint = hasDriving ? distDesc : regionLabel;
    } else {
      const freeQtyHundredths = freeQty * 100;
      let eligibleHundredths = 0;
      for (const group of storeGoodsList) {
        for (const item of group.skuDetailVos || []) {
          if (!spuSet || spuSet.has(String(item.spuId || '')) || (item.goodsDocumentId && spuSet.has(item.goodsDocumentId))) {
            const qty = Math.max(0, Number(item.quantity) || 0);
            const unitHundredths = Math.round(normalizeFreightUnits(item.freightUnits) * 100);
            eligibleHundredths += qty * unitHundredths;
          }
        }
      }
      if (freeAmt > 0 && totalAmount >= freeAmt) {
        deliveryFee = 0;
        deliveryFeeLabel = `满¥${formatYuan(freeAmt)}免运费`;
        if (hasDriving) deliveryFeeHint = distDesc;
      } else if (freeQty > 0 && eligibleHundredths >= freeQtyHundredths) {
        deliveryFee = 0;
        deliveryFeeLabel = spuSet ? `指定商品满${freeQty}件免运费` : `满${freeQty}件免运费`;
        if (hasDriving) deliveryFeeHint = distDesc;
      } else {
        deliveryFee = shippingBaseFee;
        deliveryFeeLabel = '';
        const hints = [];
        if (freeAmt > 0) hints.push(`再买¥${formatYuan(freeAmt - totalAmount)}`);
        if (freeQty > 0) {
          const needText = formatFreightUnits(freeQtyHundredths - eligibleHundredths);
          hints.push(spuSet ? `再选${needText}件指定商品` : `再买${needText}件`);
        }
        const prefix = hasDriving
          ? `${distDesc}，`
          : (effectiveOutOfRegion ? `${regionLabel ? `${regionLabel}，` : ''}超出近郊免运范围，` : '');
        deliveryFeeHint = hints.length
          ? (effectiveOutOfRegion && !hasDriving
            ? `${hints.join('或')}免运费`
            : `${prefix}${hints.join('或')}可免运费`)
          : (hasDriving ? `${distDesc}，按基础运费收取` : (effectiveOutOfRegion ? `${regionLabel ? `${regionLabel}，` : ''}超出近郊免运范围，按基础运费收取` : ''));
      }
    }
    return { settleType, paymentMethod, storeGoodsList, totalAmount,
      deliveryType: isPickup ? 'pickup' : 'delivery',
      pickupAddress,
      totalPayAmount: totalAmount + deliveryFee, totalDeliveryFee: deliveryFee,
      deliveryFeeLabel, deliveryFeeHint,
      totalPlannedPoints,
      totalGoodsCount: storeGoodsList.reduce((sum, group) => sum + group.goodsCount, 0),
      totalGoodsAmount: totalAmount, totalSalePrice: totalAmount, totalDiscountAmount: 0,
      totalCouponAmount: 0, totalPromotionAmount: 0, invoiceSupport: 0, userAddress: address ? addressView(address) : null };
  }

  function orderView(row) {
    const status = Number(row.orderStatus);
    let rawStatusName = row.orderStatusName;
    if (status === 50) rawStatusName = '订单完成';
    else if (status === 40 && rawStatusName === '部分退货') {
      rawStatusName = row.merchantDeliveredAt ? '已交货·待结算' : '送货中';
    } else if (rawStatusName === '待商家确认') rawStatusName = '待确认';
    const isPendingConfirm = Number(row.orderStatus) === 10 && !row.merchantConfirmedAt && rawStatusName === '待确认';
    const buttons = (row.buttonVOs || []).filter((button) => ![2, 3, 4, 7, 9, 13].includes(Number(button.type)));
    const canCancel = Number(row.orderStatus) === 10 && row.paymentMethod === 'offline' &&
      row.payStatus === 0 && row.paidAmount === 0 && !row.merchantDispatchedAt &&
      row.cancelRequest?.status !== 'pending' && Array.isArray(row.orderItemVOs) &&
      row.orderItemVOs.length > 0 && row.orderItemVOs.every(item => item.goodsDocumentId);
    if (canCancel) {
      if (row.merchantConfirmedAt) buttons.push({ type: 12, name: '申请取消' });
      else if (rawStatusName === '待确认') buttons.push({ type: 2, name: '取消订单' });
    }
    const hasReturnableItems = Array.isArray(row.orderItemVOs) &&
      row.orderItemVOs.some((item) => (Number(item.buyQuantity) || 0) > (Number(item.returnedQuantity) || 0));
    const canApplyReturn = [40, 50].includes(Number(row.orderStatus)) &&
      row.paymentMethod === 'offline' && !row.hiddenByUser &&
      (!row.archivedByMerchant || Number(row.orderStatus) === 50) &&
      row.cancelRequest?.status !== 'pending' &&
      !(Number(row.orderStatus) === 40 && !row.merchantDeliveredAt && (Number(row.payStatus) !== 0 || Number(row.paidAmount) !== 0)) &&
      hasReturnableItems &&
      row.orderItemVOs.every((item) => typeof item.goodsDocumentId === 'string' && item.goodsDocumentId &&
        typeof item.skuId === 'string' && item.skuId && Number.isSafeInteger(item.buyQuantity) && item.buyQuantity > 0);
    const returnPending = row.returnRequest?.status === 'pending';
    if (returnPending) {
      buttons.push({ type: 13, name: '撤销退货', primary: false });
    } else if (canApplyReturn) {
      buttons.push({ type: 4, name: '申请退货', primary: false });
    }
    // 线上支付订单预留由客户确认完成（线下收款订单由商家在后台确认完成）
    if (row.paymentMethod === 'wechat' && Number(row.orderStatus) === 40 && Number(row.payStatus) === 2 && !row.archivedByMerchant) {
      buttons.push({ type: 3, name: '确认收货', primary: true });
    }
    const baseStatusName = row.cancelRequest?.status === 'pending' ? '取消申请待审核' :
      row.cancelRequest?.status === 'rejected' && Number(row.orderStatus) === 10
        ? (rawStatusName || '待发货') + '（取消申请未通过）' : rawStatusName;
    const returnStatusName = returnPending ? '退货审核中' : '';
    if ([50, '50', 80, '80', 90, '90'].includes(row.orderStatus) && !row.hiddenByUser &&
        !returnPending && !(row.refundDueAmount > 0) &&
        !(row.refundDueAmount != null && row.unpaidAmount > 0)) {
      buttons.push({ type: 7, name: '删除订单', primary: false });
    }
    if (!isPendingConfirm && Array.isArray(row.orderItemVOs) && row.orderItemVOs.length > 0) {
      buttons.push({ type: 9, name: '再次购买', primary: !buttons.some((b) => b.primary) });
    }
    return { ...clean(row), logisticsVO: row.logisticsVO ?? {}, paymentVO: row.paymentVO ?? {},
      orderItemVOs: row.orderItemVOs ?? [], orderStatusName: baseStatusName, returnStatusName,
      buttonVOs: buttons, orderId: row.orderId || row._id };
  }

  function rightsView(row) {
    return { rightsRefund: {}, logisticsVO: {}, rightsItem: [], ...clean(row) };
  }

  const rightsByNo = (value) => required(userQuery('rights', { 'rights.rightsNo': key(value) }), '售后单');

  function requiresBackend() {
    fail('此操作需要由后端处理，请联系商家');
  }

  const routes = {
    fetchHome: () => setting('home', { swiper: [], tabList: [{ text: '全部商品', key: 0, allProducts: true }], activityImg: '' }),
    getCategoryList: categoryList,
    fetchGoodsList: async (n, size, tab) => {
      let filter;
      if (tab) {
        const assigned = { homeTabKey: key(tab.key) };
        filter = tab.includeUnassigned === true
          ? _.or([assigned, { homeTabKey: _.exists(false) }, { homeTabKey: _.in([null, '']) }])
          : assigned;
      }
      return (await page(productQuery(filter), pageNumber(n), pageSize(size))).map(card);
    },
    searchGoodsList: (params) => search(params),
    getSearchResult: (params) => search(params, true),
    getSearchHistory: async () => ({ historyWords: (await first(userQuery('profiles')))?.historyWords || [] }),
    clearSearchHistory: async (word) => {
      const profile = await first(userQuery('profiles'));
      if (profile) {
        const historyWords = word == null ? [] : (profile.historyWords || []).filter((item) => item !== word);
        await writeProfile({ historyWords }, profile);
      }
      return true;
    },
    getSearchPopular: async () => {
      const value = await setting('searchPopular', []);
      return Array.isArray(value) ? { popularWords: value } : value;
    },
    fetchGood: async (spuId) => {
      const goods = await product(spuId);
      const schedules = await priceSchedules([goods]);
      const pricingTiers = schedules.get(goods._id);
      const detail = { images: [], specList: [], skuList: [], ...clean(goods), spuId: String(goods.spuId ?? goods._id) };
      detail.primaryImage = displayProductImage(detail.primaryImage);
      detail.images = (Array.isArray(detail.images) && detail.images.length ? detail.images
        : detail.primaryImage ? [detail.primaryImage] : []).map((image) => typeof image === 'string'
        ? displayProductImage(image) : image?.value ? { ...image, value: displayProductImage(image.value) } : image);
      detail.skuList = detail.skuList.map((sku) => ({ ...sku,
        skuImage: displayProductImage(sku.skuImage), image: displayProductImage(sku.image),
      }));
      if (Array.isArray(detail.desc)) detail.desc = detail.desc.map((image) => displayProductImage(image));
      if (!pricingTiers) return detail;
      const prices = detail.skuList.map((sku) => applyPrice({ skuId: sku.skuId }, pricingTiers, 1).price);
      return { ...detail, pricingTiers, minSalePrice: Math.min(...prices), maxSalePrice: Math.max(...prices) };
    },
    fetchActivity: async (promotionId) => clean(await required(
      table('activities').where(_.or([{ promotionId: key(promotionId) }, { _id: id(promotionId) }])), '活动',
    )),
    fetchActivityList: async (n, size) => (await page(table('activities'), pageNumber(n), pageSize(size))).map(clean),
    fetchPromotion: async (promotionId) => clean(await required(
      table('promotions').where(_.or([{ promotionId: key(promotionId) }, { _id: id(promotionId) }])), '促销',
    )),
    fetchComments: async (params) => {
      const { spuId, commentLevel, hasImage } = params.queryParameter || {};
      const where = {};
      if (hasImage) where.hasImage = true;
      if (commentLevel === 3) where.commentScore = _.gte(4);
      if (commentLevel === 2) where.commentScore = 3;
      if (commentLevel === 1) where.commentScore = _.lte(2);
      const query = commentQuery(spuId, where);
      const n = pageNumber(params.pageNum);
      const size = pageSize(params.pageSize);
      const [rows, count] = await Promise.all([page(query, n, size, 'commentTime', 'desc'), query.count()]);
      return { pageNum: n, pageSize: size, totalCount: count.total, pageList: rows.map(publicComment) };
    },
    fetchCommentsCount: (value) => countComments(value?.spuId ?? value),
    getGoodsDetailsCommentsCount: countComments,
    getGoodsDetailsCommentList: async (spuId) => ({
      homePageComments: (await page(commentQuery(spuId), 1, 3, 'commentTime', 'desc')).map(publicComment),
    }),
    getCommentDetail: async (params) => {
      const commentId = id(params?.commentId ?? params?.id ?? params);
      return publicComment(await required(table('comments').where({ _id: commentId }), '评价'));
    },
    fetchCouponList: async (status) => (await page(userQuery('coupons', { status: status === 'default' ? _.in(['default', 0, '0']) : id(status) }), 1, 100)).map(clean),
    fetchCouponDetail: async (couponId) => {
      const row = await required(userQuery('coupons', _.or([{ id: key(couponId) }, { couponId: key(couponId) },
        { _id: id(couponId) }])), '优惠券');
      const { storeInfoList = [], ...detail } = clean(row);
      return { detail, storeInfoList };
    },
    fetchDeliveryAddress: async (addressId) => addressView(await addressById(addressId)),
    fetchDeliveryAddressList: async (size = 20) => (await page(table('addresses'), 1, pageSize(size), 'isDefault', 'desc')).map(addressView),
    saveAddress,
    deleteAddress: async (addressId) => {
      const row = await addressById(addressId);
      const removed = await table('addresses').doc(row._id).remove();
      if (removed.stats?.removed === 0) fail('地址未删除，请刷新后重试');
      return true;
    },
    fetchCartGroupData: cart,
    addCartItem: (params) => mutateCart('add', params),
    changeCartQuantity: (params) => mutateCart('quantity', params),
    selectCartItem: (params) => mutateCart('select', params),
    selectCartStore: (params) => mutateCart('selectStore', params),
    selectCartAll: (params) => mutateCart('selectAll', params),
    deleteCartItem: (params) => mutateCart('delete', params),
    deleteCartItems: (params) => mutateCart('deleteBatch', params),
    switchCartSku: (params) => mutateCart('switchSku', params),
    clearInvalidCartItems: () => mutateCart('clearInvalid'),
    updateProfile: async (params = {}) => {
      const current = await first(userQuery('profiles'));
      const userInfo = { ...(current?.userInfo || (current ? clean(current) : {})) };
      delete userInfo.historyWords;
      if (typeof params.nickName === 'string') {
        const name = params.nickName.trim();
        if (!name || [...name].length > 15) fail('请输入 1 至 15 个字的昵称');
        userInfo.nickName = name;
      }
      if (typeof params.avatarUrl === 'string') {
        const avatarUrl = params.avatarUrl.trim();
        if (!avatarUrl || avatarUrl.length > 512 || !/^(?:cloud|https):\/\//i.test(avatarUrl)) {
          fail('头像地址无效，请重新选择');
        }
        userInfo.avatarUrl = avatarUrl;
      }
      if (typeof params.phoneNumber === 'string') {
        const phone = params.phoneNumber.trim();
        if (phone && !/^1[3-9]\d{9}$/.test(phone)) fail('请输入正确的 11 位手机号');
        userInfo.phoneNumber = phone;
      }
      if ([0, 1, 2].includes(Number(params.gender))) userInfo.gender = Number(params.gender);
      await writeProfile({ userInfo: _.set(userInfo) }, current, { userInfo });
      return {
        avatarUrl: userInfo.avatarUrl || '',
        nickName: userInfo.nickName || '',
        gender: userInfo.gender || 0,
        phoneNumber: userInfo.phoneNumber || '',
      };
    },
    fetchPerson: async () => {
      const row = await first(userQuery('profiles'));
      return { avatarUrl: '', nickName: '', phoneNumber: '', gender: 0, address: {},
        ...(row?.userInfo || (row ? clean(row) : {})) };
    },
    fetchUserCenter: async () => ({
      userInfo: await routes.fetchPerson(), countsData: [], orderTagInfos: (await requestOrder('count', [])).data,
      customerServiceInfo: await setting('customerService', { servicePhone: '', serviceTimeDuration: '' }),
    }),
    fetchBusinessTime: async () => {
      const value = (await setting('customerService', null)) ?? (await setting('businessTime', {}));
      return success({ telphone: value.servicePhone || value.telphone || '',
        businessTime: value.serviceTimeDuration ? [value.serviceTimeDuration] : value.businessTime || [] });
    },
    fetchOrders: async ({ parameter = {} } = {}) => {
      const { data } = await requestOrder('list', [parameter]);
      return success({ ...data, orders: data.orders.map(orderView) });
    },
    fetchOrderDetail: async ({ parameter }) => success(orderView(await orderByNo(parameter))),
    getGoods: async (params) => {
      const row = await orderByNo(params?.orderNo ?? params?.parameter ?? params);
      return { goods: (row.orderItemVOs || []).map((item) => ({
        squid: item.skuId, detail: { image: item.goodsPictureUrl, title: item.goodsName },
        goodComment: { rate: 0, label: '', images: [] }, checkItems: [],
      })) };
    },
    submitComment: requiresBackend,
    fetchSettleDetail: async (params) => success(await checkout(params)),
    fetchRightsPreview: async ({ orderNo, skuId }) => {
      const order = await orderByNo(orderNo);
      const item = (order.orderItemVOs || []).find((row) => String(row.skuId) === id(skuId));
      if (!item) fail('订单商品不存在');
      return success({ orderNo, skuId, storeId: order.storeId, numOfSku: item.buyQuantity,
        numOfSkuAvailable: item.buyQuantity, boughtQuantity: item.buyQuantity,
        refundableAmount: Number(item.actualPrice) * Number(item.buyQuantity), shippingFeeIncluded: 0,
        paidAmountEach: item.actualPrice, goodsInfo: { goodsName: item.goodsName, skuImage: item.goodsPictureUrl, specInfo: item.specifications || [] } });
    },
    fetchApplyReasonList: async (params) => {
      const value = await setting('rightsReasons', {});
      const type = params?.rightsReasonType;
      const configured = value[type] ?? value.default;
      if (Array.isArray(configured)) return success({ rightsReasonList: configured });
      const legacyKey = type === 1 || type === '1' ? 'returnReasons' : type === 2 || type === '2' ? 'refundReasons' : '';
      const legacy = legacyKey ? await setting(legacyKey, {}) : {};
      return success({ rightsReasonList: Array.isArray(legacy.rightsReasonList) ? legacy.rightsReasonList : [] });
    },
    dispatchApplyService: requiresBackend,
    getRightsList: async ({ parameter = {} } = {}) => {
      const status = parameter.afterServiceStatus;
      const query = userQuery('rights', status != null ? { 'rights.rightsStatus': key(status) } : undefined);
      const n = pageNumber(parameter.pageNum);
      const size = pageSize(parameter.pageSize);
      const [rows, count, statistics] = await Promise.all([
        page(query, n, size, 'createTime', 'desc'), query.count(),
        Promise.all([10, 20, 50, 60].map(async (value) =>
          (await userQuery('rights', { 'rights.rightsStatus': key(value) }).count()).total)),
      ]);
      const [audit, approved, complete, closed] = statistics;
      return success({ dataList: rows.map(rightsView), totalCount: count.total, pageNum: n, pageSize: size,
        states: { audit, approved, complete, closed } });
    },
    cancelRights: requiresBackend,
    saveTracking: requiresBackend,
    getDeliverCompanyList: async () => success(await setting('deliveryCompanies', [])),
    getRightsDetail: async ({ rightsNo }) => success([
      rightsView(await rightsByNo(rightsNo)),
    ]),
  };

  return async (operation, ...args) => {
    if (!Object.prototype.hasOwnProperty.call(routes, operation)) fail('不支持的数据库操作');
    return routes[operation](...args);
  };
}
