export function groupOrderGoodsByStore(goodsList = [], fallbackStoreId = '1', fallbackStoreName = '德米') {
  const groups = [];
  const byStore = new Map();
  const safeFallbackId = String(fallbackStoreId || '1');
  const safeFallbackName = fallbackStoreName || '德米';

  goodsList.forEach((goods, index) => {
    const storeId = String(goods.storeId || (safeFallbackId === 'multi' ? '1' : safeFallbackId));
    const storeName = goods.storeName || (storeId === safeFallbackId && safeFallbackId !== 'multi' ? safeFallbackName : '德米');
    let group = byStore.get(storeId);
    if (!group) {
      group = { storeId, storeName, goodsList: [] };
      byStore.set(storeId, group);
      groups.push(group);
    }
    group.goodsList.push({ ...goods, originalIndex: goods.originalIndex ?? index });
  });

  const isMultiStore = groups.length > 1;
  const headerStoreName = isMultiStore
    ? `德米优供（共${groups.length}家店铺）`
    : (groups[0]?.storeName || safeFallbackName);

  return { isMultiStore, storeGroups: groups, headerStoreName };
}
