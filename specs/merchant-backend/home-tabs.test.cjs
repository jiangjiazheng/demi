const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');

const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');
const read = (file) => readFileSync(resolve(__dirname, '../..', file), 'utf8');

function createSettingsDb(homeValue, goodsMap = {}) {
  const store = {
    wholesale_admins: { admin1: { uid: 'admin1', enabled: true, role: 'admin' } },
    wholesale_settings: {
      home: { _id: 'home', key: 'home', value: structuredClone(homeValue) },
    },
    wholesale_goods: structuredClone(goodsMap),
  };

  function matchesFilter(doc, filter) {
    if (filter.and) return filter.and.every((clause) => matchesFilter(doc, clause));
    if (filter.or) return filter.or.some((clause) => matchesFilter(doc, clause));
    if (filter.uid !== undefined) return doc.uid === filter.uid;
    if (filter.homeTabKey?.inValues) return filter.homeTabKey.inValues.includes(doc.homeTabKey);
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
    return {
      doc(id) {
        return {
          async get() {
            const doc = store[name][id];
            return { data: doc ? structuredClone(doc) : null };
          },
          async update(patch) {
            const nextVal = patch.value?.$set !== undefined ? patch.value.$set : patch.value;
            store[name][id].value = structuredClone(nextVal);
          },
        };
      },
      where(filter) {
        return {
          limit(n) {
            return {
              async get() {
                const rows = Object.values(store[name])
                  .map((doc) => structuredClone(doc))
                  .filter((doc) => matchesFilter(doc, filter))
                  .slice(0, n);
                return { data: rows };
              },
            };
          },
          field() {
            return this;
          },
        };
      },
    };
  }

  const db = {
    command: {
      and: (clauses) => ({ and: clauses }),
      or: (clauses) => ({ or: clauses }),
      exists: (exists) => ({ exists }),
      in: (inValues) => ({ inValues }),
      set: (value) => ({ $set: value }),
    },
    collection: makeCollection,
    async runTransaction(fn) {
      return fn({ collection: makeCollection });
    },
  };
  return { db, store };
}

test('settings.save supports adding, deleting, and reordering home tabs while preserving legacy fields', async () => {
  const { db, store } = createSettingsDb({
    swiper: [],
    activityImg: '',
    bannerStyle: 'full',
    defaultTabKey: 1,
    tabList: [
      { key: 0, text: '精选推荐', allProducts: true },
      { key: 1, text: '洗洁精', includeUnassigned: true },
      { key: 2, text: '纸巾' },
    ],
  });

  const initial = await handleRequest(db, 'admin1', { action: 'settings.get', key: 'home' });
  assert.equal(initial.code, 'OK');

  // Cannot delete all tabs
  const emptyReject = await handleRequest(db, 'admin1', {
    action: 'settings.save',
    key: 'home',
    revision: initial.data.revision,
    value: { swiper: [], tabList: [], defaultTabKey: null },
  });
  assert.equal(emptyReject.code, 'INVALID_REQUEST');

  // Cannot keep defaultTabKey pointing to a removed tab
  const badDefault = await handleRequest(db, 'admin1', {
    action: 'settings.save',
    key: 'home',
    revision: initial.data.revision,
    value: { swiper: [], tabList: [{ key: 0, text: '精选推荐' }], defaultTabKey: 1 },
  });
  assert.equal(badDefault.code, 'INVALID_REQUEST');

  // Delete key 2, reorder [key 1, new tab, key 0], update text
  const saved = await handleRequest(db, 'admin1', {
    action: 'settings.save',
    key: 'home',
    revision: initial.data.revision,
    value: {
      swiper: [],
      defaultTabKey: 1,
      tabList: [
        { key: 1, text: '洗洁精批发' },
        { key: '', text: '餐厨耗材' },
        { key: 0, text: '全部商品' },
      ],
    },
  });
  assert.equal(saved.code, 'OK');
  const nextTabs = store.wholesale_settings.home.value.tabList;
  assert.equal(nextTabs.length, 3);
  assert.equal(nextTabs[0].key, 1);
  assert.equal(nextTabs[0].text, '洗洁精批发');
  assert.equal(nextTabs[0].includeUnassigned, true);
  assert.match(nextTabs[1].key, /^tab_[a-f0-9]{12}$/);
  assert.equal(nextTabs[1].text, '餐厨耗材');
  assert.equal(nextTabs[2].key, 0);
  assert.equal(nextTabs[2].allProducts, true);
  assert.equal(store.wholesale_settings.home.value.bannerStyle, 'full');
});

test('home page refreshes tab order silently on onShow and recovers when active tab is deleted', async () => {
  let homePayload = {
    swiper: [],
    activityImg: '',
    defaultTabKey: 1,
    tabList: [{ key: 0, text: '全部' }, { key: 1, text: '洗洁精' }],
  };
  let goodsCalls = 0;

  let page;
  runInNewContext(read('pages/home/home.js').replace(/^import .*;$/gm, ''), {
    Page(options) { page = options; },
    config: { useMock: false },
    fetchHome: async () => structuredClone(homePayload),
    fetchGoodsList: async () => {
      goodsCalls += 1;
      return [{ spuId: String(goodsCalls) }];
    },
    wx: {
      pageScrollTo() {},
      showToast() {},
      stopPullDownRefresh() {},
    },
  });
  page.setData = (patch) => Object.assign(page.data, patch);
  page.getTabBar = () => ({ init() {} });

  await page.loadHomePage();
  assert.deepEqual(page.data.tabList.map((t) => t.key), [0, 1]);
  assert.equal(page.data.activeTabKey, 1);
  assert.equal(goodsCalls, 1);

  // Returning to home when nothing changed does not reload goods
  await page.onShow();
  assert.equal(goodsCalls, 1);

  // Reorder tabs while active tab still exists -> updates tabList order, keeps active tab
  homePayload = {
    ...homePayload,
    tabList: [{ key: 1, text: '洗洁精' }, { key: 0, text: '全部' }],
  };
  await page.onShow();
  assert.deepEqual(page.data.tabList.map((t) => t.key), [1, 0]);
  assert.equal(page.data.activeTabKey, 1);
  assert.equal(goodsCalls, 1);

  // Remove currently active tab 1 -> switches to new default/first tab and reloads goods
  homePayload = {
    ...homePayload,
    defaultTabKey: 0,
    tabList: [{ key: 0, text: '全部' }],
  };
  await page.onShow();
  assert.deepEqual(page.data.tabList.map((t) => t.key), [0]);
  assert.equal(page.data.activeTabKey, 0);
  assert.equal(goodsCalls, 2);
});

test('settings.save rejects deleting a home tab that still has non-archived goods', async () => {
  const { db } = createSettingsDb(
    {
      swiper: [],
      activityImg: '',
      defaultTabKey: 0,
      tabList: [{ key: 0, text: '全部' }, { key: 2, text: '纸巾' }],
    },
    {
      g1: { _id: 'g1', homeTabKey: 2, archivedByMerchant: false },
    },
  );
  const initial = await handleRequest(db, 'admin1', { action: 'settings.get', key: 'home' });
  const blocked = await handleRequest(db, 'admin1', {
    action: 'settings.save',
    key: 'home',
    revision: initial.data.revision,
    value: { swiper: [], tabList: [{ key: 0, text: '全部' }], defaultTabKey: 0 },
  });
  assert.equal(blocked.code, 'INVALID_REQUEST');
  assert.match(blocked.message, /仍有商品/);
});

test('settings.save still blocks deleting a home tab with 55 archived goods plus 1 active good', async () => {
  const goods = {};
  for (let i = 0; i < 55; i++) {
    goods[`arch_${i}`] = { _id: `arch_${i}`, homeTabKey: 2, archivedByMerchant: true };
  }
  goods.active_1 = { _id: 'active_1', homeTabKey: 2, archivedByMerchant: false };
  const { db } = createSettingsDb(
    {
      swiper: [],
      activityImg: '',
      defaultTabKey: 0,
      tabList: [{ key: 0, text: '全部' }, { key: 2, text: '纸巾' }],
    },
    goods,
  );
  const initial = await handleRequest(db, 'admin1', { action: 'settings.get', key: 'home' });
  const blocked = await handleRequest(db, 'admin1', {
    action: 'settings.save',
    key: 'home',
    revision: initial.data.revision,
    value: { swiper: [], tabList: [{ key: 0, text: '全部' }], defaultTabKey: 0 },
  });
  assert.equal(blocked.code, 'INVALID_REQUEST');
  assert.match(blocked.message, /仍有商品/);
});
