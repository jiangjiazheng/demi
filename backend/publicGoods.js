const pageSize = 20;

export async function readPublicGoods(app, { productId, keyword }, page) {
  const db = app.database();
  const { command } = db;
  const filters = [{ isPutOnSale: command.nin([0, '0', false]) }];
  const id = productId.trim();
  if (id) {
    const ids = [id];
    if (/^(0|[1-9]\d*)$/.test(id) && Number.isSafeInteger(Number(id))) ids.push(Number(id));
    filters.push(command.or([{ _id: id }, { spuId: command.in(ids) }]));
  }
  const term = keyword.trim();
  if (term) {
    const literal = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filters.push({ title: db.RegExp({ regexp: literal, options: 'i' }) });
  }
  const filter = filters.length === 1 ? filters[0] : command.and(filters);
  const { data } = await db.collection('wholesale_goods').where(filter)
    .field({ _id: true, title: true, spuId: true, primaryImage: true, minSalePrice: true, paymentMethod: true, storeId: true, storeName: true })
    .orderBy('_id', 'desc').skip((page - 1) * pageSize).limit(pageSize + 1).get();
  if (!Array.isArray(data)) throw new Error('无法读取在售商品');
  return {
    rows: data.slice(0, pageSize).map(row => {
      const storeName = typeof row.storeName === 'string' && row.storeName.trim() ? row.storeName.trim() : '德米';
      const rawStoreId = row.storeId == null || String(row.storeId).trim() === '' ? '1' : String(row.storeId).trim();
      const storeId = storeName === '德米' && ['1', '1000'].includes(rawStoreId) ? '1' : rawStoreId;
      return {
        id: row._id,
        spuId: String(row.spuId ?? row._id),
        title: row.title,
        primaryImage: row.primaryImage,
        minSalePrice: row.minSalePrice,
        paymentMethod: row.paymentMethod ?? 'offline',
        onSale: true,
        storeId,
        storeName,
      };
    }),
    hasNext: data.length > pageSize,
  };
}
