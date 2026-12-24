const cloudbase = require('@cloudbase/node-sdk');
const { handleRequest } = require('./orders');

const authApp = cloudbase.init({ env: process.env.TCB_ENV });
let database;

exports.main = async (event) => {
  let stage = 'identity';
  try {
    const { uid, isAnonymous } = authApp.auth().getUserInfo() ?? {};
    if (typeof uid !== 'string' || !uid || isAnonymous) {
      return { code: 'UNAUTHENTICATED', message: '请重新登录' };
    }

    stage = 'database_config';
    const { TCB_ENV, CLOUDBASE_APIKEY } = process.env;
    if (!TCB_ENV || !CLOUDBASE_APIKEY) throw new Error('Missing service configuration');
    database ??= cloudbase.init({ env: TCB_ENV, accessKey: CLOUDBASE_APIKEY }).database();
    stage = 'database_request';
    return await handleRequest(database, uid, event);
  } catch (error) {
    console.error('wholesale_admin request failed', {
      stage,
      action: event?.action,
      errorCode: error?.code,
      errorMessage: typeof error?.message === 'string' ? error.message.slice(0, 200) : undefined,
    });
    return { code: 'UNAVAILABLE', message: '管理服务暂不可用，请稍后重试' };
  }
};
