const { constants } = require('node:fs');
const { access, mkdir, mkdtemp, realpath, rename, rm, stat } = require('node:fs/promises');
const path = require('node:path');
const { appid } = require('../project.config.json');
const { version: packageVersion } = require('../package.json');

async function getProjectCredentials(projectPath) {
  const privateKey = process.env.WECHAT_CI_PRIVATE_KEY;
  if (privateKey?.trim()) return { privateKey };

  const keyFile = process.env.WECHAT_CI_PRIVATE_KEY_PATH;
  if (!keyFile || !path.isAbsolute(keyFile)) {
    throw new Error('请配置密钥 WECHAT_CI_PRIVATE_KEY，或将 WECHAT_CI_PRIVATE_KEY_PATH 设为密钥文件的绝对路径。');
  }

  let privateKeyPath;
  try {
    privateKeyPath = await realpath(keyFile);
    await access(privateKeyPath, constants.R_OK);
    if (!(await stat(privateKeyPath)).isFile()) throw new Error();
  } catch {
    throw new Error('微信代码上传密钥文件不存在或无法读取。');
  }
  const relativeKeyPath = path.relative(projectPath, privateKeyPath);
  if (relativeKeyPath !== '..' && !relativeKeyPath.startsWith(`..${path.sep}`) && !path.isAbsolute(relativeKeyPath)) {
    throw new Error('请将微信代码上传密钥文件放在项目目录之外。');
  }
  return { privateKeyPath };
}

async function preview(ci, projectPath, options) {
  const outputDirectory = path.join(projectPath, 'dist');
  await mkdir(outputDirectory, { recursive: true });
  const stagingDirectory = await mkdtemp(path.join(outputDirectory, 'wechat-preview-'));
  const temporaryCode = path.join(stagingDirectory, 'preview.png');
  const outputFile = path.join(outputDirectory, 'wechat-preview.png');
  try {
    await ci.preview({
      ...options,
      qrcodeFormat: 'image',
      qrcodeOutputDest: temporaryCode,
    });
    await rename(temporaryCode, outputFile);
    console.log(`微信预览码已生成：${outputFile}`);
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true });
  }
}

const [action, uploadVersion, ...extraArgs] = process.argv.slice(2);

async function main() {
  if (action !== 'preview' && action !== 'upload') throw new Error('请选择 preview 或 upload。');
  if (action === 'upload' && (!/^\d+\.\d+\.\d+$/.test(uploadVersion || '') || extraArgs.length > 0)) {
    throw new Error('请指定开发版版本号，例如 npm run upload:wechat -- 0.2.1。');
  }
  if (action === 'preview' && uploadVersion !== undefined) throw new Error('预览命令不接受额外参数。');

  const projectPath = await realpath(path.resolve(__dirname, '..'));
  const credentials = await getProjectCredentials(projectPath);
  const ci = require('miniprogram-ci');
  const project = new ci.Project({
    appid,
    type: 'miniProgram',
    projectPath,
    ...credentials,
    ignores: ['node_modules/**/*', 'scripts/**/*', 'dist/**/*', '.git/**/*', '**/.env', '**/.env.*'],
  });
  const options = { project, version: uploadVersion || packageVersion, setting: { useProjectConfig: true } };
  if (action === 'preview') {
    await preview(ci, projectPath, options);
    return;
  }

  await ci.upload({ ...options, desc: `开发版 ${uploadVersion}` });
  console.log(`微信开发版 ${uploadVersion} 已上传，请到微信公众平台的「版本管理」查看。`);
}

main().catch((error) => {
  console.error(`微信${action === 'upload' ? '开发版上传' : '预览'}失败：${error.message || String(error)}`);
  process.exitCode = 1;
});
