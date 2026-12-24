const assert = require('node:assert/strict');
const { test } = require('node:test');
const { listCategories, saveCategory } = require('../../cloudfunctions/wholesale_admin/catalog');
const { detailGoods, saveGoods } = require('../../cloudfunctions/wholesale_admin/goods');

function pause() {
  let reached, release;
  const ready = new Promise(resolve => { reached = resolve; });
  const resume = new Promise(resolve => { release = resolve; });
  return { ready, release, async wait() { reached(); await resume; } };
}

// Detect only same-document write conflicts, not stale reads or query phantoms.
// An independent query sees committed data; transaction queries are unavailable.
function fixture({ before = async () => {}, lockUpdated = 1 } = {}) {
  const store = new Map([
    ['wholesale_categories/tree', { items: [{ categoryId: 'a', name: 'A' }, { categoryId: 'b', name: 'B' }] }],
    ['wholesale_goods/g', { _id: 'g', title: '商品', skuList: [{ skuId: 's', price: 100, stockQuantity: 20 }] }],
  ]);
  const versions = new Map();
  const state = { conflicts: 0 };
  const collection = (name, transaction) => ({
    doc(id) {
      const key = name + '/' + id;
      const data = transaction?.data ?? store;
      return {
        async get() { return { data: structuredClone(data.get(key)) }; },
        async set(row) {
          await before('set:' + key);
          data.set(key, structuredClone(row));
          transaction.writes.add(key);
        },
        async update(patch) {
          await before('update:' + key);
          if (patch.referenceWriteToken && lockUpdated !== 1) return { updated: lockUpdated };
          Object.assign(data.get(key), structuredClone(patch));
          transaction.writes.add(key);
          return { updated: 1 };
        },
      };
    },
    where(clauses) {
      assert.equal(transaction, undefined, 'where() must not depend on transaction support');
      return { limit: limit => ({ async get() {
        const data = [...store.entries()].filter(([key]) => key.startsWith(name + '/')).map(([, row]) => row)
          .filter(row => clauses.some(clause => Object.entries(clause).every(([field, value]) =>
            Array.isArray(row[field]) ? row[field].includes(value) : row[field] === value))).slice(0, limit);
        await before('query:' + name);
        return { data: structuredClone(data) };
      } }) };
    },
  });
  const db = {
    command: { or: clauses => clauses, set: value => value },
    collection: name => collection(name),
    async runTransaction(task) {
      for (let i = 0; i < 3; i += 1) {
        const snapshot = new Map(versions);
        const transaction = { data: structuredClone(store), writes: new Set() };
        const result = await task({ collection: name => collection(name, transaction) });
        if ([...transaction.writes].some(key => versions.get(key) !== snapshot.get(key))) {
          state.conflicts += 1;
          continue;
        }
        for (const key of transaction.writes) {
          store.set(key, transaction.data.get(key));
          versions.set(key, (versions.get(key) ?? 0) + 1);
        }
        return result;
      }
      throw new Error('transaction conflict');
    },
  };
  const tree = () => store.get('wholesale_categories/tree');
  const goods = () => store.get('wholesale_goods/g');
  const prices = [{ id: 's', price: 150 }];
  async function prepare(batch) {
    const { data: { revision } } = await listCategories(db);
    const { data: detail } = await detailGoods(db, { id: 'g' });
    const remove = () => saveCategory(db, batch ? { action: 'categories.deleteBatch', paths: [[0], [1]], revision }
      : { action: 'categories.delete', path: [0], revision });
    const save = (patch = {}) => saveGoods(db, { id: 'g', revision: detail.revision,
      value: { ...detail.value, categoryId: 'a', prices, ...patch } });
    return { remove, save };
  }
  return { prepare, tree, goods, state };
}

for (const batch of [false, true]) {
  const action = batch ? 'batch deletion' : 'single deletion';
  test(`${action}: assignment commits first and deletion retries against the committed reference`, { timeout: 2000 }, async () => {
    const gate = pause();
    const f = fixture({ before: key => key === 'query:wholesale_goods' ? gate.wait() : undefined });
    const { remove, save } = await f.prepare(batch);
    const pending = remove();
    await gate.ready;
    const saved = await save();
    const token = f.tree().referenceWriteToken;
    gate.release();
    assert.deepEqual(saved, { code: 'OK', data: null });
    assert.match((await pending).message, /仍有商品关联/);
    assert.equal(f.state.conflicts, 1);
    assert.deepEqual(f.tree().items.map(({ categoryId }) => categoryId), ['a', 'b']);
    assert.equal(f.tree().referenceWriteToken, token);
    assert.equal(f.goods().categoryId, 'a');
    assert.deepEqual(f.goods().skuList, [{ skuId: 's', price: 150, stockQuantity: 20 }]);
  });

  test(`${action}: deletion commits first and a stale assignment cannot write prices or category`, { timeout: 2000 }, async () => {
    const gate = pause();
    const f = fixture({ before: key => key === 'update:wholesale_goods/g' ? gate.wait() : undefined });
    const { remove, save } = await f.prepare(batch);
    const pending = save();
    await gate.ready;
    const removed = await remove();
    const token = f.tree().referenceWriteToken;
    gate.release();
    assert.deepEqual(removed, { code: 'OK', data: batch ? { removed: 2 } : null });
    assert.deepEqual(await pending, { code: 'INVALID_REQUEST', message: '分类已不存在' });
    assert.equal(f.state.conflicts, 1);
    assert.deepEqual(f.tree().items.map(({ categoryId }) => categoryId), batch ? [] : ['b']);
    assert.equal(f.tree().referenceWriteToken, token);
    assert.equal(f.goods().categoryId, undefined);
    assert.equal(f.goods().skuList[0].price, 100);
  });
}

test('a zero-row lock update fails closed; price-only saves do not need the category lock', async () => {
  const f = fixture({ lockUpdated: 0 });
  const { remove, save } = await f.prepare(false);
  await assert.rejects(save(), /Could not lock category tree/);
  await assert.rejects(remove(), /Could not lock category tree/);
  assert.equal(f.goods().categoryId, undefined);
  assert.equal(f.tree().items.length, 2);
  assert.deepEqual(await save({ categoryId: '' }), { code: 'OK', data: null });
  assert.equal(f.goods().skuList[0].price, 150);
});

test('a failed pricing write rolls back the reference lock and the whole assignment', async () => {
  const f = fixture({ before(key) {
    if (key === 'set:wholesale_pricing_rules/g') throw new Error('pricing write failed');
  } });
  const { save } = await f.prepare(false);
  await assert.rejects(save({
    pricingRows: [{ role: 'retail', minimum: 1, prices: [{ id: 's', price: 150 }] }],
  }), /pricing write failed/);
  assert.equal(f.tree().referenceWriteToken, undefined);
  assert.equal(f.goods().categoryId, undefined);
  assert.equal(f.goods().skuList[0].price, 100);
});
