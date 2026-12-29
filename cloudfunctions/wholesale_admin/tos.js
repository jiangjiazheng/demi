const { createHash, createHmac, randomUUID } = require('node:crypto');

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const DEFAULT_EXPIRES_SECONDS = 300;
const ALLOWED_CONTENT_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
const unavailable = (message) => ({ code: 'UNAVAILABLE', message });

function sha256Hex(value) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hmacSha256(key, value) {
  return createHmac('sha256', key).update(value, 'utf8').digest();
}

function encodeObjectKey(key) {
  return key.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

function formatTosDate(date) {
  const iso = date.toISOString();
  const dateStamp = iso.slice(0, 10).replace(/-/g, '');
  const amzDate = `${dateStamp}T${iso.slice(11, 19).replace(/:/g, '')}Z`;
  return { dateStamp, amzDate, year: iso.slice(0, 4), month: iso.slice(5, 7) };
}

function normalizePrefix(prefix) {
  const cleaned = String(prefix || 'goods/').trim().replace(/^\/+/, '');
  if (!cleaned) return '';
  return cleaned.endsWith('/') ? cleaned : `${cleaned}/`;
}

function presignTosPut({
  accessKeyId,
  secretAccessKey,
  bucket,
  region,
  endpoint,
  publicBaseUrl,
  objectKey,
  contentType,
  objectAcl,
  expiresIn = DEFAULT_EXPIRES_SECONDS,
  now = new Date(),
}) {
  const host = `${bucket}.${endpoint}`;
  const encodedKey = encodeObjectKey(objectKey);
  const { dateStamp, amzDate } = formatTosDate(now);
  const credentialScope = `${dateStamp}/${region}/tos/request`;

  const signedHeadersMap = {
    'content-type': contentType,
    host,
  };
  if (objectAcl) signedHeadersMap['x-tos-acl'] = objectAcl;

  const sortedHeaderNames = Object.keys(signedHeadersMap).sort();
  const signedHeaders = sortedHeaderNames.join(';');
  const canonicalHeaders = sortedHeaderNames.map((name) => `${name}:${signedHeadersMap[name]}\n`).join('');

  const queryParams = {
    'X-Tos-Algorithm': 'TOS4-HMAC-SHA256',
    'X-Tos-Credential': `${accessKeyId}/${credentialScope}`,
    'X-Tos-Date': amzDate,
    'X-Tos-Expires': String(expiresIn),
    'X-Tos-SignedHeaders': signedHeaders,
  };
  const canonicalQuery = Object.keys(queryParams)
    .sort()
    .map((key) => `${encodeURIComponent(key)}=${encodeURIComponent(queryParams[key])}`)
    .join('&');

  const canonicalRequest = [
    'PUT',
    `/${encodedKey}`,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'TOS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmacSha256(secretAccessKey, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 'tos');
  const kSigning = hmacSha256(kService, 'request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');

  const uploadUrl = `https://${host}/${encodedKey}?${canonicalQuery}&X-Tos-Signature=${signature}`;
  const base = (publicBaseUrl || `https://${host}`).replace(/\/+$/, '');
  const publicUrl = `${base}/${encodedKey}`;
  const headers = { 'Content-Type': contentType };
  if (objectAcl) headers['x-tos-acl'] = objectAcl;

  return { uploadUrl, publicUrl, key: objectKey, headers, expiresIn };
}

function createGoodsImageUpload(event, env = process.env, now = new Date()) {
  const contentType = typeof event?.contentType === 'string' ? event.contentType.trim().toLowerCase() : '';
  const ext = Object.hasOwn(ALLOWED_CONTENT_TYPES, contentType) ? ALLOWED_CONTENT_TYPES[contentType] : '';
  if (!ext) return invalid('仅支持 JPG、PNG、WebP 或 GIF 格式图片');

  const size = event?.size;
  if (!Number.isSafeInteger(size) || size < 1 || size > MAX_IMAGE_BYTES) {
    return invalid('图片大小须在 1 字节至 10 MB 之间');
  }

  const accessKeyId = (env.TOS_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (env.TOS_SECRET_ACCESS_KEY || '').trim();
  if (!accessKeyId || !secretAccessKey) {
    return unavailable('火山云对象存储尚未配置凭证');
  }

  const bucket = (env.TOS_BUCKET || 'demi-photo').trim();
  const region = (env.TOS_REGION || 'cn-guangzhou').trim();
  const endpoint = (env.TOS_ENDPOINT || `tos-${region}.volces.com`).trim().replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const publicBaseUrl = (env.TOS_PUBLIC_BASE_URL || '').trim();
  const objectAcl = (env.TOS_OBJECT_ACL || '').trim();
  const prefix = normalizePrefix(env.TOS_KEY_PREFIX);

  const { year, month } = formatTosDate(now);
  const objectKey = `${prefix}${year}/${month}/${randomUUID()}.${ext}`;

  return {
    code: 'OK',
    data: presignTosPut({
      accessKeyId,
      secretAccessKey,
      bucket,
      region,
      endpoint,
      publicBaseUrl,
      objectKey,
      contentType,
      objectAcl,
      now,
    }),
  };
}

module.exports = {
  MAX_IMAGE_BYTES,
  ALLOWED_CONTENT_TYPES,
  presignTosPut,
  createGoodsImageUpload,
};
