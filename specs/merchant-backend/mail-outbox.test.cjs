const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const originalLoad = Module._load;
let worker;
try {
  Module._load = function(request, ...args) {
    if (request === '@cloudbase/node-sdk') return {};
    return originalLoad.call(this, request, ...args);
  };
  worker = require('../../cloudfunctions/wholesale_mail_worker');
} finally { Module._load = originalLoad; }
const { queueMail } = require('../../cloudfunctions/wholesale_order/mail-outbox');

function database() {
  const rows = {};
  const db = {
    command: { lte: value => value },
    collection() {
      return {
        doc(id) { return {
          async set(row) { rows[id] = structuredClone(row); },
          async get() { return { data: structuredClone(rows[id] || null) }; },
          async update(patch) { Object.assign(rows[id], structuredClone(patch)); },
        }; },
        where(filter) { return { orderBy() { return { limit() { return { async get() {
          return { data: Object.entries(rows).filter(([, row]) => row.status === filter.status && row.nextAttemptAt <= filter.nextAttemptAt).map(([id, row]) => ({ ...row, _id: id })).slice(0, 20) };
        } }; } }; } }; },
      };
    },
    async runTransaction(fn) { return fn(db); },
  };
  return { db, rows };
}

test('order and separate return requests create distinct durable tasks', async () => {
  const { db, rows } = database();
  const order = { orderNo: '123', logisticsVO: {}, orderItemVOs: [] };
  await queueMail(db, 'order', order);
  await queueMail(db, 'order', order);
  await queueMail(db, 'return', order, { requestedAt: 1, reason: '破损', items: [] });
  await queueMail(db, 'return', order, { requestedAt: 2, reason: '其他', items: [] });
  assert.equal(Object.keys(rows).length, 3);
  assert.match(worker.mailContent(Object.values(rows)[1]).text, /破损/);
});

test('mail retries three times with 2s/4s/8s backoff, then marks failure; missing configuration does not use attempts', async () => {
  const { db, rows } = database();
  await queueMail(db, 'order', { orderNo: '123', orderItemVOs: [] });
  const row = Object.values(rows)[0];
  row.nextAttemptAt = 1000;
  let now = 1000;
  const delays = [];
  let concurrentAttempts = 0;
  const clock = () => now;
  const sleep = async (ms) => {
    delays.push(ms);
    assert.equal(row.nextAttemptAt, now + ms);
    // Simulate a concurrent worker invocation before the backoff expires.
    await worker.processPending(db, {}, async () => {
      concurrentAttempts++;
      throw Error('must not claim during backoff');
    }, now, { clock, sleep: async () => {} });
    now += ms;
  };
  await worker.processPending(db, null, undefined, now, { clock, sleep });
  assert.equal(row.attempts, 0);
  assert.deepEqual(delays, []);
  let attempts = 0;
  await worker.processPending(db, {}, async () => { attempts++; throw Error('offline'); }, now, { clock, sleep });
  assert.equal(attempts, 4);
  assert.equal(concurrentAttempts, 0);
  assert.deepEqual(delays, [2000, 4000, 8000]);
  assert.deepEqual(worker.retryDelaysMs, [2000, 4000, 8000]);
  assert.equal(row.status, 'failed');
  assert.equal(row.nextAttemptAt, 0);
});

test('successful retry finishes after single 2s backoff and expired last attempt becomes failed', async () => {
  const { db, rows } = database();
  await queueMail(db, 'order', { orderNo: '123', orderItemVOs: [] });
  const row = Object.values(rows)[0];
  row.nextAttemptAt = 5000;
  let now = 5000;
  const delays = [];
  const clock = () => now;
  const sleep = async (ms) => {
    delays.push(ms);
    now += ms;
  };
  let calls = 0;
  await worker.processPending(db, {}, async () => {
    if (++calls === 1) throw Error('offline');
  }, now, { clock, sleep });
  assert.equal(calls, 2);
  assert.deepEqual(delays, [2000]);
  assert.equal(row.status, 'sent');
  assert.equal(row.nextAttemptAt, 0);

  row.status = 'pending'; row.attempts = 4; row.nextAttemptAt = 0;
  await worker.processPending(db, {}, async () => { throw Error('must not send'); }, now, { clock, sleep });
  assert.equal(row.status, 'failed');
  assert.deepEqual(delays, [2000]);
});

test('single-row claim conflict does not abort other rows in the same batch', async () => {
  const { db, rows } = database();
  await queueMail(db, 'order', { orderNo: 'ORD-1', orderItemVOs: [] });
  await queueMail(db, 'order', { orderNo: 'ORD-2', orderItemVOs: [] });
  const ids = Object.keys(rows);
  rows[ids[0]].nextAttemptAt = 100;
  rows[ids[1]].nextAttemptAt = 100;
  const originalRunTx = db.runTransaction;
  let conflictThrown = false;
  db.runTransaction = async (fn) => {
    if (!conflictThrown) {
      conflictThrown = true;
      throw new Error('PGDoc transaction conflict');
    }
    return originalRunTx(fn);
  };
  const sentOrders = [];
  await worker.processPending(db, {}, async (payload) => {
    sentOrders.push(payload.subject);
  }, 200, { clock: () => 200, sleep: async () => {} });
  assert.equal(sentOrders.length, 1);
  assert.equal(rows[ids[1]].status, 'sent');
  assert.equal(rows[ids[0]].status, 'pending');
});
