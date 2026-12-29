const assert = require('node:assert/strict');
const { createHash, createHmac } = require('node:crypto');
const { test } = require('node:test');

const { createGoodsImageUpload, MAX_IMAGE_BYTES } = require('../../cloudfunctions/wholesale_admin/tos');
const { handleRequest } = require('../../cloudfunctions/wholesale_admin/orders');

function makeDb(grants) {
  return {
    collection(name) {
      assert.equal(name, 'wholesale_admins');
      return {
        where() {
          return {
            field() {
              return {
                limit() {
                  return {
                    async get() {
                      return { data: grants };
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
}

test('createGoodsImageUpload validates mime type, size, and credentials', () => {
  const env = { TOS_ACCESS_KEY_ID: 'ak-test', TOS_SECRET_ACCESS_KEY: 'sk-test' };

  assert.equal(createGoodsImageUpload({ contentType: 'text/html', size: 100 }, env).code, 'INVALID_REQUEST');
  assert.equal(createGoodsImageUpload({ contentType: 'image/png', size: 0 }, env).code, 'INVALID_REQUEST');
  assert.equal(createGoodsImageUpload({ contentType: 'image/png', size: MAX_IMAGE_BYTES + 1 }, env).code, 'INVALID_REQUEST');
  assert.equal(createGoodsImageUpload({ contentType: 'image/jpeg', size: 1024 }, {}).code, 'UNAVAILABLE');
});

test('createGoodsImageUpload generates deterministic TOS4 presigned PUT URL', () => {
  const fixedDate = new Date('2026-12-18T12:00:00.000Z');
  const env = {
    TOS_ACCESS_KEY_ID: 'AKLT_TEST_KEY',
    TOS_SECRET_ACCESS_KEY: 'SK_TEST_SECRET',
    TOS_BUCKET: 'demi-photo',
    TOS_REGION: 'cn-guangzhou',
  };
  const result = createGoodsImageUpload({ contentType: 'image/webp', size: 2048 }, env, fixedDate);
  assert.equal(result.code, 'OK');

  const { uploadUrl, publicUrl, key, headers, expiresIn } = result.data;
  assert.equal(expiresIn, 300);
  assert.deepEqual(headers, { 'Content-Type': 'image/webp' });
  assert.match(key, /^goods\/2026\/12\/[0-9a-f-]+\.webp$/);
  assert.equal(publicUrl, `https://demi-photo.tos-cn-guangzhou.volces.com/${key}`);

  const parsed = new URL(uploadUrl);
  assert.equal(parsed.origin, 'https://demi-photo.tos-cn-guangzhou.volces.com');
  assert.equal(parsed.pathname, `/${key}`);
  assert.equal(parsed.searchParams.get('X-Tos-Algorithm'), 'TOS4-HMAC-SHA256');
  assert.equal(parsed.searchParams.get('X-Tos-Credential'), 'AKLT_TEST_KEY/20261218/cn-guangzhou/tos/request');
  assert.equal(parsed.searchParams.get('X-Tos-Date'), '20261218T120000Z');
  assert.equal(parsed.searchParams.get('X-Tos-Expires'), '300');
  assert.equal(parsed.searchParams.get('X-Tos-SignedHeaders'), 'content-type;host');

  const sig = parsed.searchParams.get('X-Tos-Signature');
  assert.match(sig, /^[0-9a-f]{64}$/);

  // Independently verify canonical request and TOS4 signature
  const canonicalQuery = [
    ['X-Tos-Algorithm', 'TOS4-HMAC-SHA256'],
    ['X-Tos-Credential', 'AKLT_TEST_KEY/20261218/cn-guangzhou/tos/request'],
    ['X-Tos-Date', '20261218T120000Z'],
    ['X-Tos-Expires', '300'],
    ['X-Tos-SignedHeaders', 'content-type;host'],
  ].map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
  const canonicalRequest = [
    'PUT',
    `/${key}`,
    canonicalQuery,
    'content-type:image/webp\nhost:demi-photo.tos-cn-guangzhou.volces.com\n',
    'content-type;host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = [
    'TOS4-HMAC-SHA256',
    '20261218T120000Z',
    '20261218/cn-guangzhou/tos/request',
    createHash('sha256').update(canonicalRequest, 'utf8').digest('hex'),
  ].join('\n');
  const kDate = createHmac('sha256', 'SK_TEST_SECRET').update('20261218').digest();
  const kRegion = createHmac('sha256', kDate).update('cn-guangzhou').digest();
  const kService = createHmac('sha256', kRegion).update('tos').digest();
  const kSigning = createHmac('sha256', kService).update('request').digest();
  const expectedSig = createHmac('sha256', kSigning).update(stringToSign).digest('hex');
  assert.equal(sig, expectedSig);
});

test('createGoodsImageUpload supports custom public base URL and object ACL', () => {
  const result = createGoodsImageUpload(
    { contentType: 'image/png', size: 512 },
    {
      TOS_ACCESS_KEY_ID: 'ak',
      TOS_SECRET_ACCESS_KEY: 'sk',
      TOS_BUCKET: 'demi-photo',
      TOS_REGION: 'cn-guangzhou',
      TOS_PUBLIC_BASE_URL: 'https://img.example.com/',
      TOS_OBJECT_ACL: 'public-read',
    },
  );
  assert.equal(result.code, 'OK');
  assert.equal(result.data.publicUrl, `https://img.example.com/${result.data.key}`);
  assert.deepEqual(result.data.headers, { 'Content-Type': 'image/png', 'x-tos-acl': 'public-read' });
  assert.equal(new URL(result.data.uploadUrl).searchParams.get('X-Tos-SignedHeaders'), 'content-type;host;x-tos-acl');
});

test('handleRequest rejects non-admins for goods.presignUpload and advertises goods.upload', async () => {
  const forbidden = await handleRequest(makeDb([]), 'user-1', { action: 'goods.presignUpload', contentType: 'image/png', size: 100 });
  assert.equal(forbidden.code, 'FORBIDDEN');

  const session = await handleRequest(makeDb([{ enabled: true, role: 'admin' }]), 'admin-1', { action: 'session' });
  assert.equal(session.code, 'OK');
  assert.ok(session.data.features.includes('goods.upload'));
});

test('createGoodsImageUpload rejects prototype keys in contentType', () => {
  for (const contentType of ['constructor', '__proto__', 'toString']) {
    const res = createGoodsImageUpload(
      { contentType, size: 100 },
      { TOS_ACCESS_KEY_ID: 'ak', TOS_SECRET_ACCESS_KEY: 'sk' },
    );
    assert.equal(res.code, 'INVALID_REQUEST');
  }
});
