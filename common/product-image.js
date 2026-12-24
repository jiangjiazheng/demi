// Match only the original packaging image; other uploaded images remain unchanged.
const bundledPath = '/assets/products/liangshu-lemon-20kg.jpg';
const originalImage = /^https:\/\/(?:raw\.giteeusercontent\.com|gitee\.com)\/jiangjiazheng\/demi-mini-program\/raw\/master\/(?:洗洁精包装|%E6%B4%97%E6%B4%81%E7%B2%BE%E5%8C%85%E8%A3%85)\.png(?:[?#].*)?$/i;

export function displayProductImage(source, localAsset = bundledPath) {
  return typeof source === 'string' && originalImage.test(source) ? localAsset : source;
}
