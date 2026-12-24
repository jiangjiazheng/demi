export const modules = [
  { id: 'orders', name: '订单管理' },
  { id: 'goods', name: '商品管理' },
  { id: 'categories', name: '商品分类' },
  { id: 'stores', name: '店铺管理' },
  { id: 'customers', name: '客户管理' },
  { id: 'settings', name: '店铺设置' },
];

const storageKey = 'demi.admin.navigation.v1';

export function defaults() {
  return modules.map((module) => ({ ...module, visible: true }));
}

export function loadNavigation() {
  const fallback = defaults();
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) || '[]');
    if (!Array.isArray(stored)) return fallback;
    const configured = [];
    for (const row of stored) {
      const item = fallback.find(({ id }) => id === row?.id);
      if (!item || configured.some(({ id }) => id === item.id)) continue;
      configured.push({ id: item.id, name: typeof row.name === 'string' && row.name.trim()
        ? row.name.trim().slice(0, 24) : item.name, visible: row.visible !== false });
    }
    configured.push(...fallback.filter(({ id }) => !configured.some((row) => row.id === id)));
    return configured.some(({ visible }) => visible) ? configured : fallback;
  } catch {
    return fallback;
  }
}

export function saveNavigation(items) {
  localStorage.setItem(storageKey, JSON.stringify(items));
}
