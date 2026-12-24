const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { test } = require('node:test');

const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');

const hash = (value) => createHash('sha256').update(value).digest('hex');

function createMockDb(initial = {}) {
  const store = {
    wholesale_admins: { admin1: { uid: 'admin1', enabled: true, role: 'admin' } },
    wholesale_pricing_roles: {},
    wholesale_orders: {},
    ...structuredClone(initial),
  };

  function makeCollection(name) {
    store[name] ??= {};
    const makeQuery = (docs) => ({
      field() {
        return makeQuery(docs);
      },
      orderBy() {
        return makeQuery(docs);
      },
      limit(n) {
        return {
          async get() {
            return { data: docs.slice(0, n) };
          },
        };
      },
    });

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
          async set(value) {
            store[name][id] = structuredClone(value);
          },
          async update(patch) {
            store[name][id] = { ...(store[name][id] || {}), ...structuredClone(patch) };
          },
        };
      },
      field() {
        const docs = Object.entries(store[name]).map(([id, doc]) => ({ _id: id, ...structuredClone(doc) }));
        return makeQuery(docs);
      },
      where(filter) {
        const docs = Object.entries(store[name])
          .map(([id, doc]) => ({ _id: id, ...structuredClone(doc) }))
          .filter((doc) => {
            if (filter.uid !== undefined) return doc.uid === filter.uid;
            if (filter.orderNo?.values) return filter.orderNo.values.includes(doc.orderNo);
            if (filter.role?.exists !== undefined) return (doc.role !== undefined) === filter.role.exists;
            return true;
          });
        return makeQuery(docs);
      },
      limit(n) {
        return {
          async get() {
            const rows = Object.entries(store[name])
              .map(([id, doc]) => ({ _id: id, ...structuredClone(doc) }))
              .slice(0, n);
            return { data: rows };
          },
        };
      },
    };
  }

  const db = {
    command: {
      in: (values) => ({ values }),
      exists: (exists) => ({ exists }),
    },
    collection: makeCollection,
    async runTransaction(fn) {
      return fn({ collection: makeCollection });
    },
  };

  return { db, store };
}

test('customers.pricing.save supports label, orderNo lastOrderNo tracking, and customerKey updates', async () => {
  const { db, store } = createMockDb({
    wholesale_orders: {
      o1: { orderNo: '202612180001', _openid: 'wx-user-1' },
    },
  });

  const { data: roleA } = await handleRequest(db, 'admin1', { action: 'pricing.roles.save', name: '餐饮大户' });
  const { data: roleB } = await handleRequest(db, 'admin1', { action: 'pricing.roles.save', name: '月结客户' });

  const saveByOrder = await handleRequest(db, 'admin1', {
    action: 'customers.pricing.save',
    orderNo: '202612180001',
    role: roleA.id,
    label: '  阿强烧烤档  ',
  });
  assert.equal(saveByOrder.code, 'OK');
  assert.equal(saveByOrder.data.role, roleA.id);
  assert.equal(saveByOrder.data.label, '阿强烧烤档');
  assert.equal(saveByOrder.data.lastOrderNo, '202612180001');
  assert.equal(saveByOrder.data.customerKey, hash('wx-user-1'));

  const fetched = await handleRequest(db, 'admin1', { action: 'customers.pricing.get', orderNo: '202612180001' });
  assert.equal(fetched.code, 'OK');
  assert.equal(fetched.data.label, '阿强烧烤档');
  assert.equal(fetched.data.lastOrderNo, '202612180001');

  // Update role via customerKey without resending label; existing label and lastOrderNo stay intact
  const saveByKey = await handleRequest(db, 'admin1', {
    action: 'customers.pricing.save',
    customerKey: saveByOrder.data.customerKey,
    role: roleB.id,
  });
  assert.equal(saveByKey.code, 'OK');
  assert.equal(saveByKey.data.role, roleB.id);
  assert.equal(saveByKey.data.label, '阿强烧烤档');
  assert.equal(saveByKey.data.lastOrderNo, '202612180001');

  // Explicit empty label clears label; revert to retail
  const revert = await handleRequest(db, 'admin1', {
    action: 'customers.pricing.save',
    customerKey: saveByOrder.data.customerKey,
    role: 'retail',
    label: '',
  });
  assert.equal(revert.code, 'OK');
  assert.equal(revert.data.role, 'retail');
  assert.equal(revert.data.label, '');
  assert.equal(store.wholesale_pricing_roles[saveByOrder.data.customerKey].label, undefined);
});

test('customers.pricing.list excludes catalog/tokens/retail by default and supports filtering', async () => {
  const key1 = hash('u1');
  const key2 = hash('u2');
  const keyRetail = hash('u3');
  const refDoc = 'ref_' + 'a'.repeat(64);
  const { db } = createMockDb({
    wholesale_pricing_roles: {
      catalog: { roles: [{ id: 'role_' + '1'.repeat(32), name: '餐饮老客' }, { id: 'role_' + '2'.repeat(32), name: '便利店' }] },
      [refDoc]: { customerKey: key1, expiresAt: Date.now() + 60000 },
      [key1]: { role: 'role_' + '1'.repeat(32), label: '花都沙县小吃', lastOrderNo: 'ORD-100', updatedAt: 2000 },
      [key2]: { role: 'role_' + '2'.repeat(32), label: '雅瑶便利店', lastOrderNo: 'ORD-200', updatedAt: 3000 },
      [keyRetail]: { role: 'retail', label: '已恢复散客', updatedAt: 4000 },
    },
  });

  const allAssigned = await handleRequest(db, 'admin1', { action: 'customers.pricing.list' });
  assert.equal(allAssigned.code, 'OK');
  assert.deepEqual(allAssigned.data.rows.map((r) => r.customerKey), [key2, key1]);
  assert.equal(allAssigned.data.roles.length, 2);

  const filteredByRole = await handleRequest(db, 'admin1', {
    action: 'customers.pricing.list',
    role: 'role_' + '1'.repeat(32),
  });
  assert.deepEqual(filteredByRole.data.rows.map((r) => r.customerKey), [key1]);

  const filteredByKeyword = await handleRequest(db, 'admin1', {
    action: 'customers.pricing.list',
    keyword: 'ord-200',
  });
  assert.deepEqual(filteredByKeyword.data.rows.map((r) => r.customerKey), [key2]);

  const withRetail = await handleRequest(db, 'admin1', {
    action: 'customers.pricing.list',
    includeRetail: true,
  });
  assert.deepEqual(withRetail.data.rows.map((r) => r.customerKey), [keyRetail, key2, key1]);
});

test('customers pricing endpoints enforce permissions and validate inputs', async () => {
  const { db } = createMockDb();

  const forbidden = await handleRequest(db, 'non-admin', { action: 'customers.pricing.list' });
  assert.equal(forbidden.code, 'FORBIDDEN');

  const session = await handleRequest(db, 'admin1', { action: 'session' });
  assert.equal(session.code, 'OK');
  assert.ok(session.data.features.includes('customers.pricing.list'));

  assert.equal((await handleRequest(db, 'admin1', {
    action: 'customers.pricing.save',
    customerKey: 'bad-key',
    role: 'retail',
  })).code, 'INVALID_REQUEST');

  assert.equal((await handleRequest(db, 'admin1', {
    action: 'customers.pricing.save',
    reference: 'a'.repeat(32),
    customerKey: hash('u1'),
    role: 'retail',
  })).code, 'INVALID_REQUEST');

  assert.equal((await handleRequest(db, 'admin1', {
    action: 'customers.pricing.save',
    customerKey: hash('u1'),
    role: 'retail',
    label: 'x'.repeat(41),
  })).code, 'INVALID_REQUEST');
});

test('customers.directory.list aggregates profiles, addresses, orders, and pricing roles without exposing openid', async () => {
  const vipRole = 'role_' + 'a'.repeat(32);
  const { db } = createMockDb({
    wholesale_pricing_roles: {
      catalog: { roles: [{ id: vipRole, name: '餐饮大户' }] },
      [hash('wx-old')]: { role: vipRole, label: '雅瑶老客户', updatedAt: 5000 },
    },
    wholesale_profiles: {
      p1: { _openid: 'wx-old', userInfo: { nickName: '阿明哥' } },
      p2: { _openid: 'wx-new', userInfo: { nickName: '小李', phoneNumber: '13900001111' } },
    },
    wholesale_addresses: {
      a1: {
        _openid: 'wx-old', name: '张明', phone: '13800002222',
        provinceName: '广东省', cityName: '广州市', districtName: '花都区', detailAddress: '雅瑶市场1号', isDefault: 1,
      },
    },
    wholesale_orders: {
      o1: { _openid: 'wx-old', orderNo: 'ORD-001', createTime: 6000, logisticsVO: { receiverName: '张明' } },
      o2: { _openid: 'wx-order-only', orderNo: 'ORD-002', createTime: 7000, logisticsVO: { receiverName: '王老板', receiverPhone: '13700003333', receiverAddress: '新华街88号' } },
    },
  });

  const forbidden = await handleRequest(db, 'non-admin', { action: 'customers.directory.list' });
  assert.equal(forbidden.code, 'FORBIDDEN');

  const all = await handleRequest(db, 'admin1', { action: 'customers.directory.list' });
  assert.equal(all.code, 'OK');
  assert.equal(all.data.rows.length, 3);
  assert.ok(!JSON.stringify(all.data).includes('wx-old'));
  assert.ok(!JSON.stringify(all.data).includes('wx-new'));
  assert.ok(!JSON.stringify(all.data).includes('wx-order-only'));

  // Sorted by latest activity (ORD-002 @ 7000, wx-old @ 6000, wx-new @ null)
  assert.equal(all.data.rows[0].name, '王老板');
  assert.equal(all.data.rows[0].role, 'retail');
  assert.equal(all.data.rows[1].name, '张明');
  assert.equal(all.data.rows[1].phone, '13800002222');
  assert.equal(all.data.rows[1].role, vipRole);
  assert.equal(all.data.rows[1].label, '雅瑶老客户');

  const byPhone = await handleRequest(db, 'admin1', { action: 'customers.directory.list', keyword: '13800002222' });
  assert.equal(byPhone.data.rows.length, 1);
  assert.equal(byPhone.data.rows[0].customerKey, hash('wx-old'));

  const onlyRetail = await handleRequest(db, 'admin1', { action: 'customers.directory.list', role: 'unassigned' });
  assert.equal(onlyRetail.data.rows.length, 2);

  // Optimistic lock rejects stale expectedUpdatedAt
  const staleSave = await handleRequest(db, 'admin1', {
    action: 'customers.pricing.save',
    customerKey: hash('wx-old'),
    role: 'retail',
    label: 'stale-label',
    expectedUpdatedAt: 1234,
  });
  assert.equal(staleSave.code, 'CONFLICT');
});
