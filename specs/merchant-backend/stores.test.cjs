const assert = require('node:assert/strict');
const { test } = require('node:test');

const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');

function createMockDb(initial = {}) {
  const store = {
    wholesale_admins: { admin1: { uid: 'admin1', enabled: true, role: 'admin' } },
    wholesale_settings: {},
    wholesale_goods: {},
    wholesale_categories: { tree: { items: [] } },
    wholesale_pricing_roles: { catalog: { roles: [] } },
    wholesale_number_sequences: { goods: { last: 10000000 } },
    ...structuredClone(initial),
  };

  function matchesFilter(doc, filter) {
    if (!filter) return true;
    if (filter.and) return filter.and.every((clause) => matchesFilter(doc, clause));
    if (filter.or) return filter.or.some((clause) => matchesFilter(doc, clause));
    if (filter.uid !== undefined) return doc.uid === filter.uid;
    if (filter._id !== undefined) return doc._id === filter._id;
    if (filter.key !== undefined) return doc.key === filter.key;
    if (filter.storeId !== undefined) return doc.storeId === filter.storeId;
    if (filter.archivedByMerchant !== undefined) {
      if (filter.archivedByMerchant && typeof filter.archivedByMerchant === 'object' && 'exists' in filter.archivedByMerchant) {
        return (doc.archivedByMerchant !== undefined) === filter.archivedByMerchant.exists;
      }
      return doc.archivedByMerchant === filter.archivedByMerchant;
    }
    return true;
  }

  function makeCollection(name) {
    store[name] ??= {};
    const makeQuery = (docs) => ({
      field() { return makeQuery(docs); },
      limit(n) { return { async get() { return { data: docs.slice(0, n) }; } }; },
      async get() { return { data: docs }; },
    });

    return {
      doc(id) {
        return {
          async get() {
            const doc = store[name][id];
            return { data: doc ? structuredClone({ _id: id, ...doc }) : null };
          },
          async set(value) {
            store[name][id] = structuredClone(value);
          },
          async update(patch) {
            const current = store[name][id] || {};
            for (const [k, v] of Object.entries(patch)) {
              current[k] = v && typeof v === 'object' && '$set' in v ? structuredClone(v.$set) : structuredClone(v);
            }
            store[name][id] = current;
          },
        };
      },
      async add(doc) {
        const id = doc._id || `doc_${Object.keys(store[name]).length + 1}`;
        store[name][id] = structuredClone(doc);
        return { id };
      },
      where(filter) {
        const docs = Object.entries(store[name])
          .map(([id, doc]) => ({ _id: id, ...structuredClone(doc) }))
          .filter((doc) => matchesFilter(doc, filter));
        return makeQuery(docs);
      },
      limit(n) {
        const docs = Object.entries(store[name]).map(([id, doc]) => ({ _id: id, ...structuredClone(doc) }));
        return makeQuery(docs).limit(n);
      },
    };
  }

  const db = {
    command: {
      and: (clauses) => ({ and: clauses }),
      or: (clauses) => ({ or: clauses }),
      exists: (exists) => ({ exists }),
      set: (value) => ({ $set: value }),
    },
    collection: makeCollection,
    async runTransaction(fn) {
      return fn({ collection: makeCollection });
    },
  };

  return { db, store };
}

test('stores CRUD enforces default store protection, uniqueness, and goods references', async () => {
  const { db, store } = createMockDb();

  // Default fallback when stores doc does not exist yet
  const initial = await handleRequest(db, 'admin1', { action: 'stores.list' });
  assert.equal(initial.code, 'OK');
  assert.equal(initial.data.stores.length, 1);
  assert.equal(initial.data.stores[0].id, '1');
  assert.equal(initial.data.stores[0].name, '德米');
  assert.equal(initial.data.stores[0].isDefault, true);

  // Create a second store
  const created = await handleRequest(db, 'admin1', {
    action: 'stores.create',
    name: '花都分店',
    phone: '13800001111',
    address: '花都雅瑶市场',
    remark: '二档仓',
  });
  assert.equal(created.code, 'OK');
  const branchId = created.data.store.id;
  assert.match(branchId, /^store_[a-f0-9]{12}$/);

  // Reject duplicate name
  assert.equal((await handleRequest(db, 'admin1', { action: 'stores.create', name: '花都分店' })).code, 'INVALID_REQUEST');

  // Cannot disable or delete default store
  assert.equal((await handleRequest(db, 'admin1', { action: 'stores.save', id: '1', name: '德米', enabled: false })).code, 'INVALID_REQUEST');
  assert.equal((await handleRequest(db, 'admin1', { action: 'stores.delete', id: '1' })).code, 'INVALID_REQUEST');

  // Create a product without storeId -> defaults to 德米 ('1')
  const defaultGood = await handleRequest(db, 'admin1', {
    action: 'goods.create',
    title: '默认店铺洗洁精',
    price: 3000,
    stock: 100,
  });
  assert.equal(defaultGood.code, 'OK');
  assert.equal(store.wholesale_goods[defaultGood.data.id].storeId, '1');
  assert.equal(store.wholesale_goods[defaultGood.data.id].storeName, '德米');

  // Create a product bound to the new store
  const branchGood = await handleRequest(db, 'admin1', {
    action: 'goods.create',
    title: '分店餐盒',
    storeId: branchId,
    price: 2000,
    stock: 50,
  });
  assert.equal(branchGood.code, 'OK');
  assert.equal(store.wholesale_goods[branchGood.data.id].storeId, branchId);
  assert.equal(store.wholesale_goods[branchGood.data.id].storeName, '花都分店');

  // Deleting a store with linked non-archived goods is blocked
  const blockedDelete = await handleRequest(db, 'admin1', { action: 'stores.delete', id: branchId });
  assert.equal(blockedDelete.code, 'INVALID_REQUEST');
  assert.match(blockedDelete.message, /仍有未归档商品/);

  // Reassign the product to default store, then delete succeeds
  const detail = await handleRequest(db, 'admin1', { action: 'goods.detail', id: branchGood.data.id });
  assert.equal(detail.data.value.storeId, branchId);
  assert.equal(detail.data.choices.stores.length, 2);

  const savedGood = await handleRequest(db, 'admin1', {
    action: 'goods.save',
    id: branchGood.data.id,
    revision: detail.data.revision,
    value: { ...detail.data.value, storeId: '1' },
  });
  assert.equal(savedGood.code, 'OK');
  assert.equal(store.wholesale_goods[branchGood.data.id].storeId, '1');
  assert.equal(store.wholesale_goods[branchGood.data.id].storeName, '德米');

  const deleted = await handleRequest(db, 'admin1', { action: 'stores.delete', id: branchId });
  assert.equal(deleted.code, 'OK');
  assert.equal(deleted.data.stores.length, 1);

  // Non-admins are rejected
  assert.equal((await handleRequest(db, 'non-admin', { action: 'stores.list' })).code, 'FORBIDDEN');
});

test('stores.delete checks unarchived goods in DB even with 55 archived products', async () => {
  const goods = {};
  for (let i = 0; i < 55; i++) {
    goods[`arch_${i}`] = { storeId: 'store_x', archivedByMerchant: true };
  }
  goods.active_1 = { storeId: 'store_x', archivedByMerchant: false };
  const { db } = createMockDb({
    wholesale_settings: {
      stores: { _id: 'stores', key: 'stores', value: { stores: [
        { id: '1', name: '德米', enabled: true, isDefault: true },
        { id: 'store_x', name: '测试店', enabled: true, isDefault: false },
      ] } },
    },
    wholesale_goods: goods,
  });
  const blocked = await handleRequest(db, 'admin1', { action: 'stores.delete', id: 'store_x' });
  assert.equal(blocked.code, 'INVALID_REQUEST');
  assert.match(blocked.message, /仍有未归档商品/);
});
