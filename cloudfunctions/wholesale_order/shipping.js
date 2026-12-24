const DEFAULT_SHIPPING = Object.freeze({
  mode: 'promo_free', // 'promo_free' | 'rule'
  promoLabel: '开业活动免运费',
  baseFee: 1500, // 基础运费（整数分）
  freeAmountThreshold: 15000, // 满额免运费门槛（整数分，0 表示关闭）
  freeQtyThreshold: 5, // 满件免运费门槛（整数件，0 表示关闭）
  freeQtySpuIds: [], // 指定计入满件免运的商品 spuId 列表；空数组表示全部商品计入
  deliveryRegions: [], // 允许配送/免运的省、市或区名称；空数组表示不限地区
  outOfRegionPolicy: 'charge', // 'charge' (超区不免运按基础运费收) | 'block' (超区拦截下单)
});

function normalizeRegions(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((v) => String(v || '').trim().slice(0, 32)).filter(Boolean))].slice(0, 50);
}

function normalizeShipping(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const mode = src.mode === 'rule' ? 'rule' : 'promo_free';
  const promoLabel = typeof src.promoLabel === 'string' && src.promoLabel.trim()
    ? src.promoLabel.trim().slice(0, 24)
    : DEFAULT_SHIPPING.promoLabel;
  const baseFee = Number.isSafeInteger(Number(src.baseFee)) && Number(src.baseFee) >= 0
    ? Number(src.baseFee)
    : DEFAULT_SHIPPING.baseFee;
  const freeAmountThreshold = Number.isSafeInteger(Number(src.freeAmountThreshold)) && Number(src.freeAmountThreshold) >= 0
    ? Number(src.freeAmountThreshold)
    : DEFAULT_SHIPPING.freeAmountThreshold;
  const freeQtyThreshold = Number.isSafeInteger(Number(src.freeQtyThreshold)) && Number(src.freeQtyThreshold) >= 0
    ? Number(src.freeQtyThreshold)
    : DEFAULT_SHIPPING.freeQtyThreshold;
  const freeQtySpuIds = Array.isArray(src.freeQtySpuIds)
    ? [...new Set(src.freeQtySpuIds.map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 100)
    : [];
  const deliveryRegions = normalizeRegions(src.deliveryRegions);
  const outOfRegionPolicy = src.outOfRegionPolicy === 'block' ? 'block' : 'charge';
  return {
    mode,
    promoLabel,
    baseFee,
    freeAmountThreshold,
    freeQtyThreshold,
    freeQtySpuIds,
    deliveryRegions,
    outOfRegionPolicy,
  };
}

function formatYuan(cents) {
  const value = Number(cents) || 0;
  const yuan = value / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

function matchesDeliveryRegion(deliveryRegions, address) {
  if (!deliveryRegions.length || !address) return true;
  const haystack = [
    address.provinceName,
    address.cityName,
    address.districtName,
    address.detailAddress,
    address.address,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
  if (!haystack) return false;
  return deliveryRegions.some((region) => haystack.includes(region));
}

/**
 * 计算运费（金额单位均为整数分）
 * items: [{ spuId, goodsDocumentId?, quantity / buyQuantity }]
 * address: { provinceName, cityName, districtName, detailAddress } | null
 */
function calculateShipping(rawConfig, items, goodsAmount, address = null) {
  const config = normalizeShipping(rawConfig);
  const amount = Math.max(0, Number(goodsAmount) || 0);

  if (config.deliveryRegions.length > 0 && address && !matchesDeliveryRegion(config.deliveryRegions, address)) {
    if (config.outOfRegionPolicy === 'block') {
      return {
        freightFee: 0,
        label: '超出配送范围',
        hint: '当前收货地址不在配送范围内，请更换地址或联系客服',
        isPromoFree: false,
        blocked: true,
        blockMessage: '当前收货地址不在配送范围内，请更换地址或联系客服',
      };
    }
    return {
      freightFee: config.baseFee,
      label: '',
      hint: '当前地址超出免运地区，按基础运费收取',
      isPromoFree: false,
      blocked: false,
      outOfRegion: true,
    };
  }

  if (config.mode === 'promo_free') {
    return {
      freightFee: 0,
      label: config.promoLabel || DEFAULT_SHIPPING.promoLabel,
      hint: '',
      isPromoFree: true,
      blocked: false,
    };
  }
  if (config.baseFee <= 0) {
    return { freightFee: 0, label: '免运费', hint: '', isPromoFree: false, blocked: false };
  }
  if (config.freeAmountThreshold > 0 && amount >= config.freeAmountThreshold) {
    return {
      freightFee: 0,
      label: `满¥${formatYuan(config.freeAmountThreshold)}免运费`,
      hint: '',
      isPromoFree: false,
      blocked: false,
    };
  }

  const spuSet = config.freeQtySpuIds.length ? new Set(config.freeQtySpuIds) : null;
  let eligibleQty = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const qty = Math.max(0, Number(item?.buyQuantity ?? item?.quantity) || 0);
    if (!qty) continue;
    const spuId = String(item?.spuId ?? '').trim();
    const docId = String(item?.goodsDocumentId ?? '').trim();
    if (!spuSet || spuSet.has(spuId) || (docId && spuSet.has(docId))) {
      eligibleQty += qty;
    }
  }
  if (config.freeQtyThreshold > 0 && eligibleQty >= config.freeQtyThreshold) {
    return {
      freightFee: 0,
      label: spuSet
        ? `指定商品满${config.freeQtyThreshold}件免运费`
        : `满${config.freeQtyThreshold}件免运费`,
      hint: '',
      isPromoFree: false,
      blocked: false,
    };
  }

  const hints = [];
  if (config.freeAmountThreshold > 0) {
    hints.push(`再买¥${formatYuan(config.freeAmountThreshold - amount)}`);
  }
  if (config.freeQtyThreshold > 0) {
    const needQty = config.freeQtyThreshold - eligibleQty;
    hints.push(spuSet ? `再选${needQty}件指定商品` : `再买${needQty}件`);
  }
  return {
    freightFee: config.baseFee,
    label: '',
    hint: hints.length ? `${hints.join('或')}即可免运费` : '',
    isPromoFree: false,
    blocked: false,
  };
}

module.exports = { DEFAULT_SHIPPING, normalizeShipping, matchesDeliveryRegion, calculateShipping };
