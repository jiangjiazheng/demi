const tls = require('node:tls');

function getMailConfig(env = process.env) {
  const user = String(env.ORDER_SMTP_USER || env.SUPPORT_SMTP_USER || '').trim();
  const pass = String(env.ORDER_SMTP_AUTH_CODE || env.SUPPORT_SMTP_AUTH_CODE || '').trim();
  const to = String(env.ORDER_MAIL_TO || env.SUPPORT_MAIL_TO || '').trim();
  const host = String(env.ORDER_SMTP_HOST || 'smtp.qq.com').trim();
  const port = Number(env.ORDER_SMTP_PORT || 465);
  if (!user || !pass || !to || !Number.isSafeInteger(port) || port <= 0) return null;
  return { user, pass, to, host, port };
}

function encodeMimeHeader(text) {
  return `=?UTF-8?B?${Buffer.from(String(text), 'utf8').toString('base64')}?=`;
}

function formatYuan(cents) {
  const value = Number(cents) || 0;
  return `¥${(value / 100).toFixed(2)}`;
}

function buildOrderSummary(order) {
  const mode = order.deliveryType === 'pickup' ? '到店自提' : '商家配送';
  const contact = order.logisticsVO?.receiverName || '未填';
  const phone = order.logisticsVO?.receiverPhone || '未填';
  const items = Array.isArray(order.orderItemVOs)
    ? order.orderItemVOs.map((item) => {
      const specs = Array.isArray(item.specifications)
        ? item.specifications.map((s) => s.specValue).filter(Boolean).join('/')
        : '';
      return `- ${item.goodsName || '商品'}${specs ? `（${specs}）` : ''} × ${item.buyQuantity}`;
    }).join('\r\n')
    : '';
  return [
    `德米优供收到新订单`,
    ``,
    `订单号：${order.orderNo}`,
    `配送方式：${mode}`,
    `联系人：${contact}（${phone}）`,
    `应付总额：${formatYuan(order.paymentAmount)}（商品 ${formatYuan(order.totalAmount)}，运费 ${formatYuan(order.freightFee)}）`,
    order.remark ? `客户备注：${order.remark}` : '',
    ``,
    `商品清单：`,
    items,
    ``,
    `请登录商家后台查看并配货。`,
  ].filter((line, index, arr) => line !== '' || (index > 0 && arr[index - 1] !== '')).join('\r\n');
}

function sendSmtpMail({ host, port, user, pass, to, subject, text }, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, servername: host });
    let buffer = '';
    let step = 0;
    let settled = false;
    const finish = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { socket.end(); socket.destroy(); } catch {}
      if (err) reject(err);
      else resolve(true);
    };
    const timer = setTimeout(() => finish(new Error('SMTP timeout')), timeoutMs);
    const send = (line) => socket.write(`${line}\r\n`);
    const bodyBase64 = Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
    const message = [
      `From: ${user}`,
      `To: ${to}`,
      `Subject: ${encodeMimeHeader(subject)}`,
      `MIME-Version: 1.0`,
      `Content-Type: text/plain; charset=UTF-8`,
      `Content-Transfer-Encoding: base64`,
      ``,
      bodyBase64,
      `.`,
    ].join('\r\n');

    const commands = [
      `EHLO demi-wholesale`,
      `AUTH LOGIN`,
      Buffer.from(user, 'utf8').toString('base64'),
      Buffer.from(pass, 'utf8').toString('base64'),
      `MAIL FROM:<${user}>`,
      `RCPT TO:<${to}>`,
      `DATA`,
      message,
      `QUIT`,
    ];

    socket.setEncoding('utf8');
    socket.on('error', finish);
    socket.on('close', () => finish(new Error('SMTP connection closed')));
    socket.on('data', (chunk) => {
      buffer += chunk;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line || /^\d{3}-/.test(line)) continue;
        const code = Number(line.slice(0, 3));
        if (!Number.isFinite(code) || code >= 400) {
          finish(new Error(`SMTP error ${code}`));
          return;
        }
        if (step === commands.length) { finish(null); return; }
        if (step < commands.length) {
          const next = commands[step];
          step += 1;
          send(next);
          if (step === commands.length && next === 'QUIT') {
            finish(null);
            return;
          }
        }
      }
    });
  });
}

async function notifyNewOrder(order, env = process.env) {
  const cfg = getMailConfig(env);
  if (!cfg) return { sent: false, reason: 'not_configured' };
  try {
    await sendSmtpMail({
      ...cfg,
      subject: `德米优供新订单提醒 ${order.orderNo}`,
      text: buildOrderSummary(order),
    });
    return { sent: true };
  } catch {
    // Do not log credentials, addresses, or customer contact details.
    console.warn('New order alert email was not sent');
    return { sent: false, reason: 'send_failed' };
  }
}

module.exports = { getMailConfig, buildOrderSummary, sendSmtpMail };
