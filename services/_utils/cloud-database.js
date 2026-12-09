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
    const ordered = query.orderBy(field, direction);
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
    return {
      spuId: String(row.spuId ?? row._id),
      title: row.title,
      thumb: row.primaryImage || row.thumb || '',
      price: row.minSalePrice ?? row.price,
      originPrice: row.maxLinePrice ?? row.originPrice,
      spuTagList: row.spuTagList || [],
      tags: (row.spuTagList || []).map((tag) => tag.title),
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

  function skuItem(goods, skuId) {
    const sku = (goods.skuList || []).find((item) => String(item.skuId) === id(skuId));
    if (!sku) fail('商品规格不存在');
    const price = Number(sku.priceInfo?.find((item) => Number(item.priceType) === 1)?.price ?? sku.price ?? goods.minSalePrice);
    if (!Number.isSafeInteger(price) || price < 0) fail('商品价格配置错误');
    const thumb = sku.skuImage || sku.image || goods.primaryImage || '';
    return {
      spuId: String(goods.spuId ?? goods._id), skuId: String(sku.skuId),
      extKey: JSON.stringify([String(goods.spuId ?? goods._id), String(sku.skuId)]),
      title: goods.title, goodsName: goods.title, thumb, primaryImage: thumb,
      storeId: String(goods.storeId || '1'), storeName: goods.storeName || '德米',
      price, stockQuantity: Number(sku.stockInfo?.stockQuantity ?? sku.stockQuantity) || 0,
      specInfo: (sku.specInfo || []).map((spec) => {
        const type = (goods.specList || []).find((entry) => String(entry.specId) === String(spec.specId));
        const value = type?.specValueList?.find((entry) => String(entry.specValueId) === String(spec.specValueId));
        return { specTitle: spec.specTitle || type?.title || '', specValue: spec.specValue || value?.specValue || '' };
      }),
    };
  }

  function quantity(value) {
    const result = Number(value);
    if (!Number.isSafeInteger(result) || result < 1 || result > 9999) fail('购买数量无效');
    return result;
  }

  const sameSku = (row, target) => String(row.spuId) === id(target.spuId) && String(row.skuId) === id(target.skuId);

  async function cartProducts(items) {
    const ids = [...new Set(items.map((item) => String(item.spuId)))];
    if (!ids.length) return [];
    const numericIds = ids.filter((item) => /^\d{1,15}$/.test(item)).map(Number);
    return page(productQuery(_.or([{ spuId: _.in([...ids, ...numericIds]) }, { _id: _.in(ids) }])), 1, 100);
  }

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

    if (isQuantityChange) {
      const sku = skuItem(await product(params.spuId), params.skuId);
      const previous = items.find((item) => sameSku(item, sku));
      if (!previous && action === 'quantity') fail('购物车商品不存在');
      if (!previous && items.length >= 100) fail('购物车最多可放 100 种规格');
      const nextQuantity = (action === 'add' ? previous?.quantity || 0 : 0) + quantity(params.quantity);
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
      await writeCartItems(target, updated);
      for (const row of matchedRows.slice(1)) {
        await writeCartItems(row, row.items.filter((item) => !sameSku(item, sku)));
      }
    } else {
      const valid = action === 'clearInvalid' ? await cartProducts(items) : [];
      for (const row of rows) {
        let updated;
        if (action === 'delete') {
          updated = row.items.filter((item) => !sameSku(item, params));
        } else if (action === 'clearInvalid') {
          updated = row.items.filter((item) => valid.some((goods) => String(goods.spuId ?? goods._id) === String(item.spuId)
            && (goods.skuList || []).some((sku) => String(sku.skuId) === String(item.skuId))));
        } else {
          updated = row.items.map((item) => {
            const matches = action === 'select'
              ? sameSku(item, params)
              : action === 'selectAll' || String(item.storeId) === String(params.storeId);
            return matches ? { ...item, isSelected: !!params.isSelected } : item;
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

  async function cart() {
    await cartWrites;
    const items = mergeCartRows(await readCartRows());
    const stores = new Map();
    const invalidGoodItems = [];
    const products = await cartProducts(items);
    for (const row of items) {
      const goods = products.find((item) => String(item.spuId ?? item._id) === String(row.spuId));
      if (!goods || !(goods.skuList || []).some((sku) => String(sku.skuId) === String(row.skuId))) {
        invalidGoodItems.push(row);
        continue;
      }
      const item = { ...row, ...skuItem(goods, row.skuId) };
      if (!stores.has(item.storeId)) {
        stores.set(item.storeId, { storeId: item.storeId, storeName: item.storeName,
          promotionGoodsList: [{ promotionCode: 'EMPTY_PROMOTION', goodsPromotionList: [] }] });
      }
      stores.get(item.storeId).promotionGoodsList[0].goodsPromotionList.push(item);
    }
    return success({ storeGoods: [...stores.values()], invalidGoodItems, totalDiscountAmount: 0 });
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
    const groups = new Map();
    const methods = new Set();
    for (const row of items) {
      const goods = await product(row.spuId);
      const method = goods.paymentMethod ?? 'offline';
      if (!['offline', 'wechat'].includes(method)) fail('商品付款方式配置有误');
      methods.add(method);
      const sku = skuItem(goods, row.skuId);
      const count = quantity(row.quantity);
      const skuKey = JSON.stringify([sku.spuId, sku.skuId]);
      const total = (totals.get(skuKey) || 0) + count;
      if (total > sku.stockQuantity) fail('当前商品库存不足');
      totals.set(skuKey, total);
      if (!groups.has(sku.storeId)) {
        groups.set(sku.storeId, { storeId: sku.storeId, storeName: sku.storeName, skuDetailVos: [],
          couponList: [], deliveryFee: '0', storeTotalAmount: 0, storeTotalPayAmount: 0, goodsCount: 0 });
      }
      const group = groups.get(sku.storeId);
      const subtotal = sku.price * count;
      group.goodsCount += count;
      group.storeTotalAmount += subtotal;
      group.storeTotalPayAmount += subtotal;
      group.skuDetailVos.push({ ...sku, quantity: count, skuSpecLst: sku.specInfo, image: sku.thumb,
        payPrice: sku.price, settlePrice: sku.price, realSettlePrice: sku.price, totalSkuPrice: subtotal });
    }
    const paymentMethod = methods.size > 1 ? 'mixed' : [...methods][0];
    const storeGoodsList = [...groups.values()];
    const totalAmount = storeGoodsList.reduce((sum, group) => sum + group.storeTotalAmount, 0);
    const addressId = params.userAddressReq?.addressId || params.userAddressReq?.id;
    const address = addressId ? await addressById(addressId) : await first(table('addresses').where({ isDefault: 1 }));
    return { settleType: 1, paymentMethod, storeGoodsList, totalAmount, totalPayAmount: totalAmount, totalDeliveryFee: 0,
      totalGoodsCount: storeGoodsList.reduce((sum, group) => sum + group.goodsCount, 0),
      totalGoodsAmount: totalAmount, totalSalePrice: totalAmount, totalDiscountAmount: 0,
      totalCouponAmount: 0, totalPromotionAmount: 0, invoiceSupport: 0, userAddress: address ? addressView(address) : null };
  }

  function orderView(row) {
    const buttons = (row.buttonVOs || []).filter((button) => ![2, 7].includes(Number(button.type)));
    const canCancel = Number(row.orderStatus) === 10 && row.paymentMethod === 'offline' &&
      row.payStatus === 0 && row.paidAmount === 0 && !row.merchantDispatchedAt &&
      row.cancelRequest?.status !== 'pending' && Array.isArray(row.orderItemVOs) &&
      row.orderItemVOs.length > 0 && row.orderItemVOs.every(item => item.goodsDocumentId);
    if (canCancel) {
      if (row.merchantConfirmedAt) buttons.push({ type: 12, name: '申请取消' });
      else if (row.orderStatusName === '待商家确认') buttons.push({ type: 2, name: '取消订单' });
    }
    const orderStatusName = row.cancelRequest?.status === 'pending' ? '取消申请待审核' :
      row.cancelRequest?.status === 'rejected' && Number(row.orderStatus) === 10
        ? (row.orderStatusName || '待发货') + '（取消申请未通过）' : row.orderStatusName;
    if ([50, '50', 80, '80'].includes(row.orderStatus) && !row.hiddenByUser) {
      buttons.push({ type: 7, name: '隐藏订单', primary: false });
    }
    return { logisticsVO: {}, paymentVO: {}, orderItemVOs: [], ...clean(row), orderStatusName, buttonVOs: buttons, orderId: row.orderId || row._id };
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
      return { images: [], specList: [], skuList: [], ...clean(goods), spuId: String(goods.spuId ?? goods._id) };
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
      await table('addresses').doc(row._id).remove();
      return true;
    },
    fetchCartGroupData: cart,
    addCartItem: (params) => mutateCart('add', params),
    changeCartQuantity: (params) => mutateCart('quantity', params),
    selectCartItem: (params) => mutateCart('select', params),
    selectCartStore: (params) => mutateCart('selectStore', params),
    selectCartAll: (params) => mutateCart('selectAll', params),
    deleteCartItem: (params) => mutateCart('delete', params),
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
      if ([0, 1, 2].includes(Number(params.gender))) userInfo.gender = Number(params.gender);
      await writeProfile({ userInfo: _.set(userInfo) }, current, { userInfo });
      return { nickName: userInfo.nickName || '', gender: userInfo.gender || 0 };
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
