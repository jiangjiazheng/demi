const { randomUUID } = require('node:crypto');
const cloudbase = require('@cloudbase/node-sdk');
const { getMailConfig, buildOrderSummary, sendSmtpMail } = require('./order-mail');

const collection = 'wholesale_mail_outbox';
const leaseMs = 60000;
const retryDelaysMs = [2000, 4000, 8000];
const maxAttempts = 4; // initial attempt plus three retries

function defaultSleep(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return Promise.resolve();
  const target = Date.now() + ms;
  return new Promise((resolve) => {
    const wait = () => {
      const remaining = target - Date.now();
      if (remaining <= 0) resolve();
      else setTimeout(wait, remaining);
    };
    setTimeout(wait, ms);
  });
}

function mailContent(job) {
  if (job.type === 'order') return { subject: `德米优供新订单提醒 ${job.orderNo}`, text: buildOrderSummary(job.order) };
  if (job.type !== 'return') throw new Error('Unsupported notification');
  const request = job.request || {};
  const lines = (request.items || []).map(item => `- ${item.goodsName || '商品'}${item.specs ? `（${item.specs}）` : ''} × ${item.quantity}`);
  return { subject: `德米优供退货申请 ${job.orderNo}`, text: [
    '德米优供收到退货申请', `订单号：${job.orderNo}`,
    `联系人：${job.order?.logisticsVO?.receiverName || '未填'}（${job.order?.logisticsVO?.receiverPhone || '未填'}）`,
    `退货原因：${request.reason || '未填'}`, '退货商品：', ...lines, '请登录商家后台查看并处理。',
  ].join('\r\n') };
}

async function claim(db, id, now) {
  return db.runTransaction(async tx => {
    const ref = tx.collection(collection).doc(id);
    const result = await ref.get();
    const job = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!job || job.status !== 'pending' || job.nextAttemptAt > now) return null;
    if (job.attempts >= maxAttempts) {
      await ref.update({ status: 'failed', token: '', updatedAt: now });
      return null;
    }
    const token = randomUUID();
    await ref.update({ token, nextAttemptAt: now + leaseMs, attempts: job.attempts + 1 });
    return { ...job, token, attempts: job.attempts + 1 };
  });
}

async function finish(db, id, job, sent, now, retryDelayMs = 0) {
  return db.runTransaction(async tx => {
    const ref = tx.collection(collection).doc(id);
    const result = await ref.get();
    const current = Array.isArray(result.data) ? result.data[0] : result.data;
    if (!current || current.token !== job.token || current.status !== 'pending') return;
    const status = sent ? 'sent' : job.attempts >= maxAttempts ? 'failed' : 'pending';
    const nextAttemptAt = status === 'pending' ? now + retryDelayMs : 0;
    await ref.update({ status, nextAttemptAt, updatedAt: now, token: '' });
    return status;
  });
}

async function processPending(db, config, send = sendSmtpMail, now, options = {}) {
  if (!config) { console.warn('Mail configuration missing'); return { configured: false }; }
  const clock = typeof options.clock === 'function' ? options.clock : Date.now;
  const sleep = typeof options.sleep === 'function' ? options.sleep : defaultSleep;
  const queryNow = now ?? clock();
  const { data } = await db.collection(collection).where({ status: 'pending', nextAttemptAt: db.command.lte(queryNow) }).orderBy('nextAttemptAt', 'asc').limit(20).get();
  // Each invocation handles the current batch, including previously interrupted jobs.
  for (let offset = 0; offset < data.length; offset += 4) {
    await Promise.all(data.slice(offset, offset + 4).map(async row => {
      try {
        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          const job = await claim(db, row._id, clock());
          if (!job) return;
          let sent = false;
          try {
            await send({ ...config, ...mailContent(job) });
            sent = true;
          } catch {
            console.warn('Order notification send failed', job.attempts);
          }
          const retryDelayMs = sent || job.attempts >= maxAttempts
            ? 0
            : (retryDelaysMs[job.attempts - 1] ?? retryDelaysMs[retryDelaysMs.length - 1]);
          const status = await finish(db, row._id, job, sent, clock(), retryDelayMs);
          if (status !== 'pending') return;
          await sleep(retryDelayMs);
        }
      } catch (error) {
        console.warn('Mail outbox row failed', row._id, error?.message || error);
      }
    }));
  }
  return { configured: true, processed: data.length };
}

exports.main = async () => {
  const { TCB_ENV, CLOUDBASE_APIKEY } = process.env;
  if (!TCB_ENV || !CLOUDBASE_APIKEY) throw new Error('Database access is not configured');
  const db = cloudbase.init({
    env: TCB_ENV,
    accessKey: CLOUDBASE_APIKEY,
    serviceUrl: `https://${TCB_ENV}.api.tcloudbasegateway.com`,
  }).database();
  return processPending(db, getMailConfig());
};
exports.processPending = processPending;
exports.mailContent = mailContent;
exports.retryDelaysMs = retryDelaysMs;
