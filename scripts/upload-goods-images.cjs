const fs = require('node:fs');
const path = require('node:path');
const { createGoodsImageUpload } = require('../cloudfunctions/wholesale_admin/tos.js');

const ROOT_DIR = path.resolve(__dirname, '..');
const ENV_LOCAL_PATH = path.join(ROOT_DIR, '.env.local');

const EXT_TO_MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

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
        .filter((name) => {
          const ext = path.extname(name).toLowerCase();
          return Object.hasOwn(EXT_TO_MIME, ext);
        })
        .sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
      for (const name of entries) {
        files.push(path.join(resolved, name));
      }
    } else if (stat.isFile()) {
      const ext = path.extname(resolved).toLowerCase();
      if (!Object.hasOwn(EXT_TO_MIME, ext)) {
        throw new Error(`不支持的图片格式: ${rawInput}`);
      }
      files.push(resolved);
    }
  }
  return files;
}

function printUsage() {
  console.error(
    [
      '用法:',
      '  npm run upload:images -- <文件夹或图片路径...> [--dry-run]',
      '',
      '示例:',
      '  npm run upload:images -- "/Users/jiangjiazheng/Documents/德米商品库/劳工牌柠檬洗洁精1.1kg"',
      '  npm run upload:images -- ./detail-01.jpg ./detail-02.jpg --dry-run',
      '',
      '配置:',
      '  请在项目根目录创建 .env.local（已被 .gitignore 忽略），参考 .env.example 填入 TOS 密钥。',
    ].join('\n'),
  );
}

async function main() {
  loadEnvFile(ENV_LOCAL_PATH);

  const rawArgs = process.argv.slice(2);
  const dryRun = rawArgs.includes('--dry-run');
  const targets = rawArgs.filter((arg) => arg !== '--dry-run' && arg !== '--help' && arg !== '-h');

  if (rawArgs.includes('--help') || rawArgs.includes('-h') || targets.length === 0) {
    printUsage();
    process.exit(targets.length === 0 && !rawArgs.includes('--help') && !rawArgs.includes('-h') ? 1 : 0);
  }

  const files = collectImages(targets);
  if (files.length === 0) {
    throw new Error('未在指定路径下找到 JPG/PNG/WebP/GIF 图片');
  }

  const results = [];
  for (const filePath of files) {
    const ext = path.extname(filePath).toLowerCase();
    const contentType = EXT_TO_MIME[ext];
    const buffer = fs.readFileSync(filePath);

    const signed = createGoodsImageUpload(
      { contentType, size: buffer.length },
      process.env,
    );
    if (signed.code !== 'OK') {
      throw new Error(`${path.basename(filePath)}: ${signed.message}`);
    }

    const { uploadUrl, publicUrl, key, headers } = signed.data;
    if (dryRun) {
      console.error(`[dry-run] ${path.basename(filePath)} (${buffer.length} bytes) -> ${key}`);
      results.push(publicUrl);
      continue;
    }

    const res = await fetch(uploadUrl, {
      method: 'PUT',
      headers,
      body: buffer,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new Error(`上传失败 ${path.basename(filePath)} (HTTP ${res.status}): ${detail.slice(0, 200)}`);
    }

    console.error(`[ok] ${path.basename(filePath)} -> ${publicUrl}`);
    results.push(publicUrl);
  }

  for (const url of results) {
    console.log(url);
  }
  console.error(`\n共${dryRun ? '预览' : '上传'} ${results.length} 张图片（上方 URL 可直接复制粘贴到后台详情图框）。`);
}

main().catch((err) => {
  console.error(`错误: ${err.message || err}`);
  process.exit(1);
});
