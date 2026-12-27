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

test('mail retries three times, then marks failure; missing configuration does not use attempts', async () => {
  const { db, rows } = database();
  await queueMail(db, 'order', { orderNo: '123', orderItemVOs: [] });
  const row = Object.values(rows)[0];
  await worker.processPending(db, null);
  assert.equal(row.attempts, 0);
  let attempts = 0;
  await worker.processPending(db, {}, async () => { attempts++; throw Error('offline'); });
  assert.equal(attempts, 4);
  assert.equal(row.status, 'failed');
});

test('successful retry finishes and expired last attempt becomes failed', async () => {
  const { db, rows } = database();
  await queueMail(db, 'order', { orderNo: '123', orderItemVOs: [] });
  const row = Object.values(rows)[0];
  let calls = 0;
  await worker.processPending(db, {}, async () => {
    if (++calls === 1) throw Error('offline');
  });
  assert.equal(calls, 2);
  assert.equal(row.status, 'sent');
  row.status = 'pending'; row.attempts = 4; row.nextAttemptAt = 0;
  await worker.processPending(db, {}, async () => { throw Error('must not send'); });
  assert.equal(row.status, 'failed');
});
