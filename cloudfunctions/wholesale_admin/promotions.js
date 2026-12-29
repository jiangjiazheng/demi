const { readOptionalDocument } = require('./pricing-rules');
const collection = 'wholesale_promotions';
const goodsCollection = 'wholesale_goods';
const ok = (data) => ({ code: 'OK', data });
const invalid = (message) => ({ code: 'INVALID_REQUEST', message });

const promoLabels = {
  '0': '全站商品专场（立即订货 / 轮播图 1）',
  '1': '商用洗涤专场（轮播图 2）',
  '2': '餐饮耗材专场（轮播图 3）',
};

function toPromoCard(g) {
  return {
    spuId: String(g.spuId ?? g._id),
    thumb: typeof g.primaryImage === 'string' ? g.primaryImage : '',
    title: typeof g.title === 'string' ? g.title : '',
    price: g.minSalePrice ?? 0,
    specTag: String(g.specList?.[0]?.specValueList?.[0]?.specValue || '').trim(),
    tags: (Array.isArray(g.spuTagList) ? g.spuTagList : [])
      .map((t) => ({ title: typeof t === 'string' ? t : t?.title }))
      .filter((t) => t.title),
  };
}

function isOnSale(row) {
  return row && !row.archivedByMerchant && ![0, '0', false].includes(row.isPutOnSale);
}

async function listAllActiveGoods(db) {
  const all = [];
  for (let offset = 0; offset < 500; offset += 100) {
    const { data } = await db.collection(goodsCollection)
      .field({
        _id: true,
        spuId: true,
        title: true,
        primaryImage: true,
        minSalePrice: true,
        specList: true,
        spuTagList: true,
        isPutOnSale: true,
        archivedByMerchant: true,
      })
      .skip(offset)
      .limit(100)
      .get();
    const rows = Array.isArray(data) ? data : [];
    all.push(...rows);
    if (rows.length < 100) break;
  }
  return all.filter(isOnSale);
}

async function listPromotions(db) {
  const [{ data: rawPromos }, activeGoods] = await Promise.all([
    db.collection(collection).limit(20).get(),
    listAllActiveGoods(db),
  ]);
  const promotions = (Array.isArray(rawPromos) ? rawPromos : [])
    .map((p) => {
      const id = String(p.promotionId ?? p._id);
      const spuIds = Array.isArray(p.spuIds)
        ? p.spuIds.map(String)
        : (Array.isArray(p.list) ? p.list.map((x) => String(x.spuId)) : []);
      return {
        id,
        label: promoLabels[id] || `专场 ${id}`,
        banner: typeof p.banner === 'string' ? p.banner : '',
        spuIds,
        list: Array.isArray(p.list) ? p.list : [],
      };
    })
    .sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));

  const allGoods = activeGoods.map((g) => ({
    spuId: String(g.spuId ?? g._id),
    title: typeof g.title === 'string' ? g.title : '',
    primaryImage: typeof g.primaryImage === 'string' ? g.primaryImage : '',
    minSalePrice: g.minSalePrice ?? 0,
  }));

  return ok({ promotions, allGoods });
}

async function savePromotion(db, { id, spuIds }) {
  const promoId = typeof id === 'string' ? id.trim() : '';
  if (!promoId || promoId.length > 64) return invalid('专场编号无效');
  if (!Array.isArray(spuIds) || !spuIds.length || spuIds.length > 100) {
    return invalid('每个专场至少保留 1 款、最多 100 款商品');
  }
  const normalizedIds = [];
  const seen = new Set();
  for (const raw of spuIds) {
    const val = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : '';
    if (!val || val.length > 128) return invalid('商品编号无效');
    if (seen.has(val)) continue;
    seen.add(val);
    normalizedIds.push(val);
  }
  if (!normalizedIds.length) return invalid('每个专场至少保留 1 款商品');

  const activeGoods = await listAllActiveGoods(db);
  const bySpu = new Map();
  for (const g of activeGoods) {
    bySpu.set(String(g.spuId ?? g._id), g);
    bySpu.set(String(g._id), g);
  }

  const orderedGoods = [];
  for (const spuId of normalizedIds) {
    const match = bySpu.get(spuId);
    if (!match) return invalid(`商品 ${spuId} 不存在或已下架，请刷新后重试`);
    orderedGoods.push(match);
  }

  const existing = await readOptionalDocument(db.collection(collection).doc(promoId));
  if (!existing) return { code: 'NOT_FOUND', message: '专场不存在，请刷新重试' };

  const nextList = orderedGoods.map(toPromoCard);
  const nextSpuIds = orderedGoods.map((g) => String(g.spuId ?? g._id));

  await db.collection(collection).doc(promoId).update({
    spuIds: db.command.set(nextSpuIds),
    list: db.command.set(nextList),
  });

  return listPromotions(db);
}

module.exports = { listPromotions, savePromotion };
