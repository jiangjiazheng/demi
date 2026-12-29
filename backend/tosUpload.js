const ALLOWED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_BYTES = 10 * 1024 * 1024;

export async function uploadProductImage(call, file) {
  if (!file) throw new Error('请选择要上传的图片');
  const contentType = (file.type || '').toLowerCase();
  if (!ALLOWED_TYPES.has(contentType)) {
    throw new Error('仅支持 JPG、PNG、WebP 或 GIF 格式图片');
  }
  if (!Number.isSafeInteger(file.size) || file.size < 1) {
    throw new Error('图片文件为空，请重新选择');
  }
  if (file.size > MAX_BYTES) {
    throw new Error('图片大小不能超过 10 MB');
  }
  const { uploadUrl, publicUrl, headers } = await call('goods.presignUpload', {
    contentType,
    size: file.size,
  });
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 60000) : null;
  let response;
  try {
    response = await fetch(uploadUrl, {
      method: 'PUT',
      headers,
      body: file,
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error('图片上传超时，请检查网络后重试');
    }
    throw new Error('连接火山云对象存储失败，请检查网络或桶 CORS 跨域配置');
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!response.ok) {
    throw new Error(`上传火山云对象存储失败（HTTP ${response.status}），请检查桶 CORS 或权限配置`);
  }
  return publicUrl;
}
