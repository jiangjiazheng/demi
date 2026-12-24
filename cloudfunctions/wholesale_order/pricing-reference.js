const { randomBytes } = require('node:crypto');
const { customerKey, referenceKey, rolesCollection } = require('./pricing-rules');

async function issuePricingReference(db, openid) {
  const key = customerKey(openid);
  const collection = db.collection(rolesCollection);
  const { data: previous } = await collection.where({ customerKey: key }).limit(50).get();
  for (const row of previous || []) {
    if (row?._id && String(row._id).startsWith('ref_')) {
      await collection.doc(row._id).remove();
    }
  }
  const reference = randomBytes(16).toString('hex');
  const expiresAt = Date.now() + 15 * 60 * 1000;
  await collection.doc(referenceKey(reference)).set({
    customerKey: key, expiresAt,
  });
  return { reference, expiresAt };
}

module.exports = { issuePricingReference };
