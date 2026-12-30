const fs = require('node:fs');
const path = require('node:path');
const cloudbase = require('../backend/node_modules/@cloudbase/js-sdk');

const ROOT_DIR = path.resolve(__dirname, '..');
const ROOT_ENV_LOCAL = path.join(ROOT_DIR, '.env.local');
const BACKEND_ENV_LOCAL = path.join(ROOT_DIR, 'backend', '.env.local');

const EXT_TO_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = value;
    }
  }
}

function collectImages(inputs) {
  const files = [];
  for (const rawInput of inputs) {
    const resolved = path.resolve(rawInput);
    if (!fs.existsSync(resolved)) {
      throw new Error(`路径不存在: ${rawInput}`);
    }
    const stat = fs.statSync(resolved);
    if (stat.isDirectory()) {
      const entries = fs
        .readdirSync(resolved)
        .filter((name) => Object.hasOwn(EXT_TO_MIME, path.extname(name).toLowerCase()))
        .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
      for (const name of entries) files.push(path.join(resolved, name));
    } else if (stat.isFile()) {
      if (!Object.hasOwn(EXT_TO_MIME, path.extname(resolved).toLowerCase())) {
        throw new Error(`不支持的图片格式: ${rawInput}`);
      }
      files.push(resolved);
    }
  }
  return files;
}

function parseFlags(args) {
  const flags = { dryRun: false, replace: false, append: false, help: false };
  const positional = [];
  for (const arg of args) {
    if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--replace') flags.replace = true;
    else if (arg === '--append') flags.append = true;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else positional.push(arg);
  }
  return { flags, positional };
}

function printUsage() {
  console.log(
    [
      '德米批发 · 商家后台本地 CLI（直连 wholesale_admin 云函数）',
      '',
      '用法:',
      '  npm run admin -- list [关键词]',
      '  npm run admin -- detail <商品ID>',
      '  npm run admin -- upload-detail-images <商品ID> <文件夹或图片...> [--replace|--append] [--dry-run]',
      '  npm run admin -- rename <商品ID> <新商品名> [--dry-run]',
      '  npm run admin -- call <action> [JSON参数]',
      '',
      '配置:',
      '  在项目根目录创建 .env.local（不进 Git），参考 .env.example 填入:',
      '    ADMIN_USERNAME=商家后台账号',
      '    ADMIN_PASSWORD=商家后台密码',
      '  CloudBase 环境与 Publishable Key 自动复用 backend/.env.local（无需本机配置 TOS 密钥）。',
    ].join('\n'),
  );
}

function ensureNodeGlobals() {
  if (typeof globalThis.window === 'undefined') {
    const store = new Map();
    const memoryStorage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
      clear: () => store.clear(),
      key: (index) => Array.from(store.keys())[index] ?? null,
      get length() {
        return store.size;
      },
    };
    globalThis.localStorage = memoryStorage;
    globalThis.sessionStorage = memoryStorage;
    globalThis.window = {
      location: { href: 'http://localhost/', origin: 'http://localhost', pathname: '/', search: '', hash: '' },
      history: { replaceState() {}, pushState() {} },
      addEventListener() {},
      removeEventListener() {},
      localStorage: memoryStorage,
      sessionStorage: memoryStorage,
      URL: globalThis.URL,
    };
  }
}

async function createClient() {
  ensureNodeGlobals();
  const env = process.env.VITE_CLOUDBASE_ENV || 'content-caterpillar-d0bmec1b4989';
  const accessKey = (process.env.VITE_PUBLISHABLE_KEY || '').trim();
  const username = (process.env.ADMIN_USERNAME || '').trim();
  const password = process.env.ADMIN_PASSWORD || '';

  if (!accessKey) {
    throw new Error('缺少 VITE_PUBLISHABLE_KEY（请在 backend/.env.local 或 .env.local 中配置）');
  }
  if (!username || !password) {
    throw new Error('缺少 ADMIN_USERNAME 或 ADMIN_PASSWORD（请在根目录 .env.local 中配置）');
  }

  const app = cloudbase.init({
    env,
    region: 'ap-shanghai',
    accessKey,
    auth: { detectSessionInUrl: false, persistence: 'none' },
  });

  const { error: loginError } = await app.auth.signInWithPassword({ username, password });
  if (loginError) {
    throw new Error(`商家后台登录失败: ${loginError.message || loginError}`);
  }

  return async function call(action, params = {}) {
    const { result } = await app.callFunction({
      name: 'wholesale_admin',
      data: { action, ...params },
    });
    if (result?.code !== 'OK') {
      throw new Error(`${action} 失败 [${result?.code || 'ERROR'}]: ${result?.message || '未知错误'}`);
    }
    return result.data;
  };
}

async function uploadViaPresign(call, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = EXT_TO_MIME[ext];
  const buffer = fs.readFileSync(filePath);
  if (buffer.length < 1 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error(`${path.basename(filePath)} 大小须在 1 字节至 10 MB 之间`);
  }

  const { uploadUrl, publicUrl, headers } = await call('goods.presignUpload', {
    contentType,
    size: buffer.length,
  });

  const response = await fetch(uploadUrl, {
    method: 'PUT',
    headers,
    body: buffer,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`上传 ${path.basename(filePath)} 失败 (HTTP ${response.status}): ${detail.slice(0, 200)}`);
  }
  return publicUrl;
}

async function main() {
  loadEnvFile(ROOT_ENV_LOCAL);
  loadEnvFile(BACKEND_ENV_LOCAL);

  const { flags, positional } = parseFlags(process.argv.slice(2));
  const [command, ...rest] = positional;

  if (flags.help || !command) {
    printUsage();
    process.exit(flags.help ? 0 : 1);
  }

  const call = await createClient();

  if (command === 'list') {
    const keyword = rest.join(' ').trim();
    const data = await call('goods.list', { page: 1, ...(keyword ? { keyword } : {}) });
    for (const row of data.rows || []) {
      console.log(`${row.id}\t${row.spuId ?? ''}\t${row.onSale ? '上架' : '下架'}\t${row.title}`);
    }
    if (!data.rows?.length) console.log('（未找到匹配商品）');
    return;
  }

  if (command === 'detail') {
    const [id] = rest;
    if (!id) throw new Error('请提供商品 ID，例如: npm run admin -- detail 10000016');
    const detail = await call('goods.detail', { id });
    console.log(
      JSON.stringify(
        {
          id: detail.id,
          title: detail.value?.title,
          onSale: detail.value?.onSale,
          revision: detail.revision,
          primaryImage: detail.value?.primaryImage,
          imagesCount: detail.value?.images?.length ?? 0,
          descCount: detail.value?.desc?.length ?? 0,
          desc: detail.value?.desc ?? [],
        },
        null,
        2,
      ),
    );
    return;
  }

  if (command === 'upload-detail-images') {
    const [id, ...targets] = rest;
    if (!id || targets.length === 0) {
      throw new Error('用法: npm run admin -- upload-detail-images <商品ID> <文件夹或图片...> [--replace|--append] [--dry-run]');
    }
    if (flags.replace && flags.append) {
      throw new Error('--replace 和 --append 不能同时使用');
    }

    const files = collectImages(targets);
    if (files.length === 0) throw new Error('未找到 JPG/PNG/WebP/GIF 图片');

    const detail = await call('goods.detail', { id });
    const existingDesc = Array.isArray(detail.value?.desc) ? detail.value.desc : [];
    if (existingDesc.length > 0 && !flags.replace && !flags.append) {
      throw new Error(
        `商品「${detail.value?.title}」已有 ${existingDesc.length} 张详情图，为防误覆盖请显式加 --replace（替换）或 --append（追加）`,
      );
    }

    if (flags.dryRun) {
      console.log(`[dry-run] 目标商品: ${detail.value?.title} (${detail.id})`);
      console.log(`[dry-run] 现有详情图: ${existingDesc.length} 张，待上传: ${files.length} 张`);
      for (const filePath of files) {
        console.log(`  - ${path.basename(filePath)} (${fs.statSync(filePath).size} bytes)`);
      }
      return;
    }

    const uploadedUrls = [];
    for (const filePath of files) {
      const url = await uploadViaPresign(call, filePath);
      console.error(`[ok] ${path.basename(filePath)} -> ${url}`);
      uploadedUrls.push(url);
    }

    const nextDesc = flags.append ? [...existingDesc, ...uploadedUrls] : uploadedUrls;
    const nextValue = { ...detail.value, desc: nextDesc };
    await call('goods.save', { id: detail.id, revision: detail.revision, value: nextValue });

    console.log(`已保存「${detail.value?.title}」(${detail.id}) 详情图，共 ${nextDesc.length} 张:`);
    for (const url of nextDesc) console.log(url);
    return;
  }

  if (command === 'rename') {
    const [id, ...titleParts] = rest;
    const newTitle = titleParts.join(' ').trim();
    if (!id || !newTitle) {
      throw new Error('用法: npm run admin -- rename <商品ID> <新商品名> [--dry-run]');
    }
    const detail = await call('goods.detail', { id });
    if (flags.dryRun) {
      console.log(`[dry-run] ${detail.id}: 「${detail.value?.title}」 -> 「${newTitle}」`);
      return;
    }
    const nextValue = { ...detail.value, title: newTitle };
    await call('goods.save', { id: detail.id, revision: detail.revision, value: nextValue });
    console.log(`已改名 ${detail.id}: 「${detail.value?.title}」 -> 「${newTitle}」`);
    return;
  }

  if (command === 'call') {
    const [action, rawJson] = rest;
    if (!action) throw new Error('用法: npm run admin -- call <action> [JSON参数]');
    const params = rawJson ? JSON.parse(rawJson) : {};
    const data = await call(action, params);
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  throw new Error(`未知命令: ${command}（运行 --help 查看用法）`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`错误: ${err.message || err}`);
    process.exit(1);
  });
