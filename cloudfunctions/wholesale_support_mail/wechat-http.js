const { createHash, createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } = require('node:crypto');
const { XMLParser } = require('fast-xml-parser');

const parser = new XMLParser({ parseTagValue: false, processEntities: false });
const validAccount = /^[\w-]{1,128}$/;
const customerTypes = new Set(['text', 'image', 'miniprogrampage', 'voice', 'video']);

function signature(...parts) {
  return createHash('sha1').update(parts.sort().join('')).digest('hex');
}

function matchesSignature(expected, given) {
  return typeof given === 'string' && /^[a-f0-9]{40}$/.test(given) &&
    timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(given, 'hex'));
}

function parseXml(body) {
  if (typeof body !== 'string' || body.length > 131072 || /<!DOCTYPE|<!ENTITY/i.test(body)) {
    throw new Error('Invalid message format');
  }
  return parser.parse(body).xml;
}

function decrypt(ciphertext, key, appId) {
  const cipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const plain = Buffer.concat([cipher.update(Buffer.from(ciphertext, 'base64')), cipher.final()]);
  const padding = plain.at(-1);
  if (!padding || padding > 32 || plain.subarray(-padding).some((byte) => byte !== padding)) {
    throw new Error('Invalid message padding');
  }
  const end = 20 + plain.readUInt32BE(16);
  if (end >= plain.length - padding || plain.subarray(end, -padding).toString() !== appId) {
    throw new Error('Invalid message recipient');
  }
  return plain.subarray(20, end).toString();
}

function encodeReply(xml, key, appId, token, timestamp, nonce) {
  const body = Buffer.from(xml);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const plain = Buffer.concat([randomBytes(16), length, body, Buffer.from(appId)]);
  const padding = 32 - plain.length % 32;
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16));
  cipher.setAutoPadding(false);
  const encrypted = Buffer.concat([cipher.update(Buffer.concat([plain, Buffer.alloc(padding, padding)])), cipher.final()])
    .toString('base64');
  const digest = signature(token, timestamp, nonce, encrypted);
  return '<xml>' + `<Encrypt>${encrypted}</Encrypt><MsgSignature>${digest}</MsgSignature>` +
    `<TimeStamp>${timestamp}</TimeStamp><Nonce>${nonce}</Nonce></xml>`;
}

function reply(statusCode, body, type = 'text/plain') {
  return { statusCode, headers: { 'Content-Type': type + '; charset=utf-8' }, isBase64Encoded: false, body };
}

async function handleWechatHttp(event, sendAlert) {
  const { SUPPORT_WECHAT_TOKEN: token, SUPPORT_WECHAT_AES_KEY: encodingKey,
    SUPPORT_WECHAT_APP_ID: appId } = process.env;
  if (!token || !/^[A-Za-z0-9]{43}$/.test(encodingKey || '') || !/^wx[a-f0-9]{16}$/.test(appId || '')) {
    return reply(503, 'Unavailable');
  }

  const { timestamp, nonce, signature: providedSignature, msg_signature: messageSignature, echostr } =
    event.queryStringParameters || {};
  if (!/^\d{1,12}$/.test(timestamp || '') || !/^[A-Za-z0-9]{1,64}$/.test(nonce || '') ||
      Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) {
    return reply(403, 'Forbidden');
  }
  if (event.httpMethod === 'GET') {
    return matchesSignature(signature(token, timestamp, nonce), providedSignature) && typeof echostr === 'string'
      ? reply(200, echostr) : reply(403, 'Forbidden');
  }
  if (event.httpMethod !== 'POST') return reply(405, 'Method not allowed');

  const key = Buffer.from(encodingKey + '=', 'base64');
  let message;
  try {
    const body = event.isBase64Encoded ? Buffer.from(event.body, 'base64').toString() : event.body;
    const encrypted = parseXml(body)?.Encrypt;
    if (typeof encrypted !== 'string' || !matchesSignature(signature(token, timestamp, nonce, encrypted), messageSignature)) {
      return reply(403, 'Forbidden');
    }
    message = parseXml(decrypt(encrypted, key, appId));
  } catch {
    return reply(400, 'Invalid message');
  }
  if (!customerTypes.has(message?.MsgType) || typeof message.FromUserName !== 'string' ||
      typeof message.ToUserName !== 'string' || !validAccount.test(message.FromUserName) ||
      !validAccount.test(message.ToUserName)) {
    return reply(200, 'success');
  }

  const replyTime = String(Math.floor(Date.now() / 1000));
  const xml = '<xml>' + `<ToUserName>${message.FromUserName}</ToUserName>` +
    `<FromUserName>${message.ToUserName}</FromUserName><CreateTime>${replyTime}</CreateTime>` +
    '<MsgType>transfer_customer_service</MsgType></xml>';
  const response = reply(200, encodeReply(xml, key, appId, token, replyTime, nonce), 'application/xml');
  let timer;
  try {
    await Promise.race([sendAlert(), new Promise((resolve) => {
      timer = setTimeout(() => {
        console.warn('Customer service alert email exceeded callback budget');
        resolve();
      }, 2400);
    })]);
  } finally {
    clearTimeout(timer);
  }
  return response;
}

module.exports = { handleWechatHttp };
