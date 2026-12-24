const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');

function fixture() {
  const store = {
    wholesale_admins: { admin: { uid: 'admin', enabled: true, role: 'admin' } },
    wholesale_orders: {
      a: { orderNo: 123, orderStatus: 50, payStatus: 2 },
      b: { orderNo: 'cancelled', orderStatus: 80 },
      c: { orderNo: 'open', orderStatus: 10 },
      d: { orderNo: 'unavailable', orderStatus: 50 },
    },
    wholesale_categories: {
      tree: { items: [
        { name: 'First' },
        { name: 'Parent', children: [{ name: 'Linked', categoryId: '42' }] },
        { name: 'Last' },
      ] },
    },
    wholesale_goods: { g: { categoryIds: [42] } },
  };
  const matches = (row, filter) => Array.isArray(filter)
    ? filter.some(entry => matches(row, entry))
    : Object.entries(filter).every(([key, value]) => {
      if (value?.in) return value.in.includes(row[key]);
      return Array.isArray(row[key]) ? row[key].includes(value) : row[key] === value;
    });
  function collection(name, tables = store) {
    const rows = tables[name];
    return {
      doc(id) {
        return {
          async get() { return { data: structuredClone(rows[id]) }; },
          async update(patch) {
            if (id === 'd') throw new Error('database write failed');
            Object.assign(rows[id], structuredClone(patch));
            return { updated: 1 };
          },
        };
      },
      where(filter) {
        const query = {
          field: () => query,
          limit(limit) {
            return { async get() {
              return { data: Object.entries(rows).map(([_id, row]) => ({ _id, ...row }))
                .filter(row => matches(row, filter)).slice(0, limit) };
            } };
          },
        };
        return query;
      },
    };
  }
  const db = {
    command: { in: values => ({ in: values }), or: clauses => clauses, set: value => value },
    collection,
    async runTransaction(task) {
      const draft = structuredClone(store);
      const result = await task({ collection: name => collection(name, draft) });
      Object.assign(store, draft);
      return result;
    },
  };
  return { store, request: (action, params, uid = 'admin') => handleRequest(db, uid, { action, ...params }) };
}

test('admin session advertises batch operations alongside their single-operation capabilities', async () => {
  const { request } = fixture();
  const { data: { features } } = await request('session');
  for (const feature of ['goods.manage', 'goods.removeBatch', 'orders.manage', 'orders.removeBatch',
    'categories.manage', 'categories.deleteBatch']) {
    assert.ok(features.includes(feature), feature);
  }
});

test('order batch applies single archive rules and reports individual failures', async () => {
  const { store, request } = fixture();
  const orderNos = [' 123 ', '123', 'open', 'unavailable', 'absent', 'cancelled'];
  assert.equal((await request('orders.removeBatch', { orderNos }, 'customer')).code, 'FORBIDDEN');
  assert.equal((await request('orders.removeBatch', { orderNos: Array(21).fill('123') })).code, 'INVALID_REQUEST');
  assert.equal(store.wholesale_orders.a.archivedByMerchant, undefined);
  const { data } = await request('orders.removeBatch', { orderNos });
  assert.equal(data.archived, 2);
  assert.deepEqual(data.failed.map(({ orderNo }) => orderNo), ['open', 'unavailable', 'absent']);
  assert.match(data.failed[1].message, /未确认/);
  assert.deepEqual(store.wholesale_orders.a, {
    orderNo: 123, orderStatus: 50, payStatus: 2, archivedByMerchant: true,
  });
  assert.equal(store.wholesale_orders.b.archivedByMerchant, true);
  assert.equal(store.wholesale_orders.c.archivedByMerchant, undefined);
  assert.equal((await request('orders.removeBatch', { orderNos: ['123'] })).data.archived, 1);
});

test('category batch validates every original path before applying one tree update', async () => {
  const { store, request } = fixture();
  const { data: { revision } } = await request('categories.list');
  const originalTree = structuredClone(store.wholesale_categories.tree);
  const original = originalTree.items;
  const remove = (paths, uid) => request('categories.deleteBatch', { paths, revision }, uid);
  assert.equal((await remove([[0]], 'customer')).code, 'FORBIDDEN');
  assert.equal((await remove(Array(51).fill([0]))).code, 'INVALID_REQUEST');
  assert.match((await remove([[0], [1]])).message, /子分类/);
  assert.match((await remove([[0], [1, 0]])).message, /商品关联/);
  assert.deepEqual(store.wholesale_categories.tree, originalTree);
  assert.deepEqual((await remove([[0], [2], [0]])).data, { removed: 2 });
  assert.deepEqual(store.wholesale_categories.tree.items, [original[1]]);
  assert.equal((await remove([[0]])).code, 'CONFLICT');
});

function loadPanel(name, exposed, props, confirm) {
  const source = readFileSync(join(__dirname, '../../backend', name), 'utf8')
    .match(/<script setup>([\s\S]*?)<\/script>/)[1]
    .replace(/^import .*$/gm, '');
  return runInNewContext(`${source}\n({ ${exposed.join(', ')} })`, {
    defineProps: () => props,
    ref: value => ({ value }),
    reactive: value => value,
    computed: get => ({ get value() { return get(); } }),
    watch: () => () => {},
    onDeactivated: () => {},
    ElMessageBox: { confirm },
    showError: () => {},
    showSuccess: () => {},
  });
}

test('goods batch requires its feature and holds the shared lock through confirmation', async () => {
  const calls = [];
  let finishConfirm;
  const props = {
    busy: true,
    manage: true,
    batchRemovalAvailable: false,
    async run(task) {
      if (this.busy) return;
      this.busy = true;
      try { await task(); } finally { this.busy = false; }
    },
    async call(action, params) {
      calls.push({ action, params });
      if (action === 'goods.removeBatch') return { removed: 1, total: 1 };
      return { rows: [], hasNext: false };
    },
  };
  const panel = loadPanel('GoodsPanel.vue', ['selectedIds', 'removeSelected'], props, () =>
    new Promise(resolve => { finishConfirm = resolve; }));
  props.busy = false;
  panel.selectedIds.value = ['g'];
  await panel.removeSelected();
  assert.equal(finishConfirm, undefined);
  props.batchRemovalAvailable = true;
  const removal = panel.removeSelected();
  assert.equal(props.busy, true);
  await panel.removeSelected();
  assert.equal(calls.length, 0);
  finishConfirm();
  await removal;
  assert.deepEqual(calls.map(({ action }) => action), ['goods.removeBatch', 'goods.list']);
  assert.equal(panel.selectedIds.value.length, 0);
  assert.equal(props.busy, false);
});

test('settings batch cancellation preserves the draft and removing all home tabs is blocked', async () => {
  const first = { key: 1, text: 'First' };
  const last = { key: 2, text: 'Last' };
  let confirmCount = 0;
  let cancel = true;
  const props = { busy: true, run: task => task() };
  const panel = loadPanel('SettingsPanel.vue', ['form', 'toggleRow', 'removeSelectedRows'], props, async () => {
    confirmCount += 1;
    if (cancel) throw new Error('cancel');
  });
  props.busy = false;
  panel.form.value = { tabList: [first, last], defaultTabKey: 1 };
  panel.toggleRow(first, true);
  panel.toggleRow(last, true);
  await panel.removeSelectedRows('tabList', '首页栏目');
  assert.equal(confirmCount, 0);
  panel.toggleRow(last, false);
  await panel.removeSelectedRows('tabList', '首页栏目');
  assert.equal(panel.form.value.tabList.length, 2);
  cancel = false;
  await panel.removeSelectedRows('tabList', '首页栏目');
  assert.equal(panel.form.value.tabList.length, 1);
  assert.equal(panel.form.value.tabList[0], last);
  assert.equal(panel.form.value.defaultTabKey, null);
});
