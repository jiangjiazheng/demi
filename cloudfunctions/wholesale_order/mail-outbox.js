const { createHash } = require('node:crypto');

// Written in the same transaction as the business event; never store credentials here.
async function queueMail(transaction, type, order, request) {
  const key = createHash('sha256').update(JSON.stringify([type, String(order.orderNo), request?.requestedAt || 0])).digest('hex');
  await transaction.collection('wholesale_mail_outbox').doc(key).set({
    type, orderNo: String(order.orderNo), order, ...(request ? { request } : {}),
    status: 'pending', attempts: 0, nextAttemptAt: Date.now(), createdAt: Date.now(),
  });
}
module.exports = { queueMail };
