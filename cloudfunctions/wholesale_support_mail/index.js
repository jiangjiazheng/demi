const cloud = require('wx-server-sdk');
const nodemailer = require('nodemailer');
const { handleWechatHttp } = require('./wechat-http');

const customerMessageTypes = new Set(['text', 'image', 'miniprogrampage']);

exports.main = async (event) => {
  if (event?.httpMethod) return handleWechatHttp(event, sendAlert);
  const { SOURCE, OPENID } = cloud.getWXContext();
  const { SUPPORT_WECHAT_CALLBACK_SOURCE, SUPPORT_WECHAT_ORIGINAL_ID } = process.env;

  if (OPENID || /(?:wx_client|wx_devtools|wx_localdebug)/.test(SOURCE || '') ||
      !customerMessageTypes.has(event?.MsgType) ||
      typeof event.ToUserName !== 'string' || !/^[\w-]{1,128}$/.test(event.ToUserName) ||
      typeof event.FromUserName !== 'string' || !/^[\w-]{1,128}$/.test(event.FromUserName)) {
    return 'success';
  }

  const transfer = {
    MsgType: 'transfer_customer_service',
    ToUserName: event.FromUserName,
    FromUserName: event.ToUserName,
    CreateTime: Math.floor(Date.now() / 1000),
  };

  // During routing verification, keep returning the transfer reply without sending email.
  if (!SUPPORT_WECHAT_CALLBACK_SOURCE || SOURCE !== SUPPORT_WECHAT_CALLBACK_SOURCE ||
      !SUPPORT_WECHAT_ORIGINAL_ID || event.ToUserName !== SUPPORT_WECHAT_ORIGINAL_ID) {
    const source = /^[\w,-]{1,80}$/.test(SOURCE || '') ? SOURCE : 'unavailable';
    console.info('Customer service route verification', source, event.ToUserName);
    return transfer;
  }

  await sendAlert();
  return transfer;
};

async function sendAlert() {
  try {
    const { SUPPORT_SMTP_USER, SUPPORT_SMTP_AUTH_CODE, SUPPORT_MAIL_TO } = process.env;
    if (!SUPPORT_SMTP_USER || !SUPPORT_SMTP_AUTH_CODE || !SUPPORT_MAIL_TO) {
      throw new Error('Missing mail configuration');
    }

    const transport = nodemailer.createTransport({
      host: 'smtp.qq.com',
      port: 465,
      secure: true,
      auth: { user: SUPPORT_SMTP_USER, pass: SUPPORT_SMTP_AUTH_CODE },
      connectionTimeout: 900,
      greetingTimeout: 900,
      socketTimeout: 900,
    });
    await transport.sendMail({
      from: SUPPORT_SMTP_USER,
      to: SUPPORT_MAIL_TO,
      subject: '德米优供有新客服咨询',
      text: '请打开微信客服小助手查看并回复。',
    });
  } catch {
    // Do not log SMTP errors, chat payloads, or identifiers.
    console.warn('Customer service alert email was not sent');
  }

}
