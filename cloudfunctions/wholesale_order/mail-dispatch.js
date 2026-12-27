const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');
const https = require('node:https');

if (!isMainThread && workerData?.dispatchMail) {
  const { TCB_ENV, CLOUDBASE_APIKEY } = process.env;
  const req = https.request({
    hostname: TCB_ENV + '.api.tcloudbasegateway.com',
    path: '/v1/functions/wholesale_mail_worker',
    method: 'POST',
    headers: { Authorization: 'Bearer ' + CLOUDBASE_APIKEY, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(75000),
  }, res => {
    res.resume();
    if (res.statusCode !== 200) console.warn('Mail worker HTTP status', res.statusCode);
  });
  req.on('error', () => parentPort.postMessage('failed'));
  req.on('finish', () => parentPort.postMessage('flushed'));
  req.end('{}');
}

// Give the thread time to write the request before CloudBase can freeze this instance.
async function dispatchMail() {
  if (!process.env.TCB_ENV || !process.env.CLOUDBASE_APIKEY) return;
  try {
    const thread = new Worker(__filename, { workerData: { dispatchMail: true } });
    await new Promise(resolve => {
      const timer = setTimeout(() => finish('timeout'), 1500);
      function finish(state) {
        clearTimeout(timer);
        if (state !== 'flushed') console.warn('Mail dispatch incomplete', state);
        resolve();
      }
      thread.on('error', () => finish('failed'));
      thread.on('message', finish);
    });
    thread.unref();
  } catch {
    console.warn('Unable to start mail dispatch');
  }
}
module.exports = { dispatchMail };
