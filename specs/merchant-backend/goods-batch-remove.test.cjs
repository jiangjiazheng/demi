const assert = require('node:assert/strict');
const { test } = require('node:test');

const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');

function createMockDb(goodsMap = {}) {
  const store = {
    wholesale_admins: { admin1: { uid: 'admin1', enabled: true, role: 'admin' } },
    wholesale_goods: structuredClone(goodsMap),
  };

  function makeCollection(name) {
    store[name] ??= {};
    return {
      doc(id) {
        return {
          async get() {
            const doc = store[name][id];
            if (!doc) {
              const err = new Error('not found');
              err.code = 'DOCUMENT_NOT_FOUND';
              throw err;
            }
            return { data: structuredClone({ _id: id, ...doc }) };
          },
          async update(patch) {
            store[name][id] = { ...(store[name][id] || {}), ...structuredClone(patch) };
          },
        };
      },
      where(filter) {
        return {
          field() {
            return {
              limit(n) {
                return {
                  async get() {
                    const rows = Object.entries(store[name])
                      .map(([id, doc]) => ({ _id: id, ...structuredClone(doc) }))
                      .filter((doc) => filter.uid === undefined || doc.uid === filter.uid)
                      .slice(0, n);
                    return { data: rows };
                  },
                };
              },
            };
          },
        };
      },
    };
  }

  const db = {
    collection: makeCollection,
    async runTransaction(fn) {
      return fn({ collection: makeCollection });
    },
  };
  return { db, store };
}

test('goods.removeBatch archives multiple products, deduplicates IDs, and stays idempotent', async () => {
  const { db, store } = createMockDb({
    g1: { isPutOnSale: 1, archivedByMerchant: false },
    g2: { isPutOnSale: 1 },
    g3: { isPutOnSale: 0, archivedByMerchant: true },
  });

  const result = await handleRequest(db, 'admin1', {
    action: 'goods.removeBatch',
    ids: ['g1', 'g2', 'g1', 'g3', 'missing-id'],
  });
  assert.equal(result.code, 'OK');
  assert.deepEqual(result.data, { removed: 2, total: 4 });
  assert.deepEqual(store.wholesale_goods.g1, { isPutOnSale: 0, archivedByMerchant: true });
  assert.deepEqual(store.wholesale_goods.g2, { isPutOnSale: 0, archivedByMerchant: true });
  assert.deepEqual(store.wholesale_goods.g3, { isPutOnSale: 0, archivedByMerchant: true });

  // Repeat call is idempotent
  const repeat = await handleRequest(db, 'admin1', {
    action: 'goods.removeBatch',
    ids: ['g1', 'g2'],
  });
  assert.equal(repeat.code, 'OK');
  assert.deepEqual(repeat.data, { removed: 0, total: 2 });
});

test('goods.removeBatch validates inputs and rejects non-admins', async () => {
  const { db } = createMockDb({ g1: { isPutOnSale: 1 } });

  assert.equal((await handleRequest(db, 'other-user', { action: 'goods.removeBatch', ids: ['g1'] })).code, 'FORBIDDEN');
  assert.equal((await handleRequest(db, 'admin1', { action: 'goods.removeBatch', ids: [] })).code, 'INVALID_REQUEST');
  assert.equal((await handleRequest(db, 'admin1', { action: 'goods.removeBatch', ids: [''] })).code, 'INVALID_REQUEST');
  assert.equal((await handleRequest(db, 'admin1', {
    action: 'goods.removeBatch',
    ids: Array.from({ length: 51 }, (_, i) => `g${i}`),
  })).code, 'INVALID_REQUEST');
  assert.equal((await handleRequest(db, 'admin1', {
    action: 'goods.removeBatch',
    ids: ['nonexistent-1', 'nonexistent-2'],
  })).code, 'INVALID_REQUEST');
});
