const DEFAULT_SHIPPING = Object.freeze({
  mode: 'promo_free', // 'promo_free' | 'rule'
  promoLabel: '开业活动免运费',
  baseFee: 1500, // 基础运费（整数分）
  freeAmountThreshold: 15000, // 满额免运费门槛（整数分，0 表示关闭）
  freeQtyThreshold: 5, // 满件免运费门槛（整数件，0 表示关闭）
  freeQtySpuIds: [], // 指定计入满件免运的商品 spuId 列表；空数组表示全部商品计入
  deliveryRegions: [], // 允许配送/免运的省、市或区名称；空数组表示不限地区
  excludedRegions: [], // 排除在近郊免运范围外的地区关键词（优先于 deliveryRegions）
  outOfRegionPolicy: 'charge', // 'charge' (超区不直免；规则模式下仍可满额/满件免运) | 'block' (超区拦截下单)
  distanceEnabled: false, // 是否启用高德精准地址识别 / 车程计费
  amapMode: 'region', // 'region'（高德精确识别镇街匹配免运地区，推荐）| 'drive'（按驾车时长/公里数判定，预留）
  originAddress: '广州市花都区雅瑶综合市场 A10栋13档', // 档口起点地址
  freeDriveMinutes: 30, // 车程免运上限（分钟，0 表示关闭）
  freeDistanceKm: 0, // 距离免运上限（公里，0 表示关闭）
  maxDistanceKm: 0, // 最远配送距离（公里，0 表示不限）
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
  const excludedRegions = normalizeRegions(src.excludedRegions);
  const outOfRegionPolicy = src.outOfRegionPolicy === 'block' ? 'block' : 'charge';
  const distanceEnabled = src.distanceEnabled === true;
  const amapMode = src.amapMode === 'region'
    ? 'region'
    : (src.amapMode === 'drive' ? 'drive' : (
      (src.freeDriveMinutes !== undefined || src.freeDistanceKm !== undefined || src.maxDistanceKm !== undefined)
        ? 'drive' : DEFAULT_SHIPPING.amapMode
    ));
  const originAddress = typeof src.originAddress === 'string' && src.originAddress.trim()
    ? src.originAddress.trim().slice(0, 120)
    : DEFAULT_SHIPPING.originAddress;
  const rawMinutes = Number(src.freeDriveMinutes);
  const freeDriveMinutes = src.freeDriveMinutes !== undefined && src.freeDriveMinutes !== null &&
    src.freeDriveMinutes !== '' && Number.isSafeInteger(rawMinutes) && rawMinutes >= 0 && rawMinutes <= 300
    ? rawMinutes : DEFAULT_SHIPPING.freeDriveMinutes;
  const rawFreeKm = Number(src.freeDistanceKm);
  const freeDistanceKm = src.freeDistanceKm !== undefined && src.freeDistanceKm !== null &&
    src.freeDistanceKm !== '' && Number.isFinite(rawFreeKm) && rawFreeKm >= 0 && rawFreeKm <= 200
    ? Math.round(rawFreeKm * 10) / 10 : DEFAULT_SHIPPING.freeDistanceKm;
  const rawMaxKm = Number(src.maxDistanceKm);
  const maxDistanceKm = src.maxDistanceKm !== undefined && src.maxDistanceKm !== null &&
    src.maxDistanceKm !== '' && Number.isFinite(rawMaxKm) && rawMaxKm >= 0 && rawMaxKm <= 1000
    ? Math.round(rawMaxKm * 10) / 10 : DEFAULT_SHIPPING.maxDistanceKm;
  return {
    mode,
    promoLabel,
    baseFee,
    freeAmountThreshold,
    freeQtyThreshold,
    freeQtySpuIds,
    deliveryRegions,
    excludedRegions,
    outOfRegionPolicy,
    distanceEnabled,
    amapMode,
    originAddress,
    freeDriveMinutes,
    freeDistanceKm,
    maxDistanceKm,
  };
}

function normalizeFreightUnits(raw) {
  if (raw === undefined || raw === null || raw === '') return 1;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0 || n > 100) return 1;
  return Math.round(n * 100) / 100;
}

function formatFreightUnits(hundredths) {
  return Number((Math.max(0, hundredths) / 100).toFixed(2)).toString();
}

function formatYuan(cents) {
  const value = Number(cents) || 0;
  const yuan = value / 100;
  return Number.isInteger(yuan) ? String(yuan) : yuan.toFixed(2);
}

function addressHaystack(address) {
  if (!address) return '';
  return [
    address.provinceName,
    address.cityName,
    address.districtName,
    address.township,
    address.detailAddress,
    address.address,
  ]
    .filter((v) => typeof v === 'string' && v.trim())
    .join(' ');
}

function matchesRegionPattern(haystack, pattern) {
  if (!haystack || typeof pattern !== 'string') return false;
  const tokens = pattern.split(/[\s/+]+/).filter(Boolean);
  if (!tokens.length) return false;
  return tokens.every((token) => haystack.includes(token));
}

function matchesRegionList(regionList, address) {
  if (!Array.isArray(regionList) || !regionList.length || !address) return false;
  const haystack = addressHaystack(address);
  if (!haystack) return false;
  return regionList.some((pattern) => matchesRegionPattern(haystack, pattern));
}

function matchesDeliveryRegion(deliveryRegions, address) {
  if (!deliveryRegions.length || !address) return true;
  return matchesRegionList(deliveryRegions, address);
}

/**
 * 计算运费（金额单位均为整数分）
 * items: [{ spuId, goodsDocumentId?, quantity / buyQuantity, freightUnits? }]
 * address: { provinceName, cityName, districtName, detailAddress } | null
 * driving: { distanceKm, durationMinutes } | null
 */
function calculateShipping(rawConfig, items, goodsAmount, address = null, driving = null) {
  const config = normalizeShipping(rawConfig);
  const amount = Math.max(0, Number(goodsAmount) || 0);
  const hasDriving = Boolean(
    config.distanceEnabled && config.amapMode === 'drive' && driving &&
    Number.isFinite(driving.durationMinutes) && Number.isFinite(driving.distanceKm),
  );
  const resolvedAddr = (config.distanceEnabled && config.amapMode === 'region' && driving?.resolvedAddress)
    ? driving.resolvedAddress : null;
  const regionCheckAddr = (() => {
    if (!resolvedAddr) return address;
    const expectedDistrict = typeof address?.districtName === 'string' ? address.districtName.trim() : '';
    if (expectedDistrict && resolvedAddr.districtName && resolvedAddr.districtName !== expectedDistrict) {
      return address;
    }
    return {
      ...address,
      provinceName: resolvedAddr.provinceName || address?.provinceName || '',
      cityName: resolvedAddr.cityName || address?.cityName || '',
      districtName: resolvedAddr.districtName || address?.districtName || '',
      township: resolvedAddr.township || '',
    };
  })();
  const regionLabel = resolvedAddr && resolvedAddr.districtName
    ? `已识别：${resolvedAddr.districtName}${resolvedAddr.township || ''}`
    : '';
  let distDesc = '';
  let isOutOfRegion = false;
  let hasRegionRule = false;

  if (hasDriving) {
    distDesc = `距档口约${driving.distanceKm}公里（车程约${driving.durationMinutes}分钟）`;
    if (config.maxDistanceKm > 0 && driving.distanceKm > config.maxDistanceKm) {
      const msg = `${distDesc}，超出${config.maxDistanceKm}公里配送范围，请联系客服`;
      return {
        freightFee: 0,
        label: '超出配送范围',
        hint: msg,
        isPromoFree: false,
        blocked: true,
        blockMessage: msg,
      };
    }
    const hasMinutes = config.freeDriveMinutes > 0;
    const hasKm = config.freeDistanceKm > 0;
    const isNearByDrive = (hasMinutes && hasKm)
      ? (driving.durationMinutes <= config.freeDriveMinutes || driving.distanceKm <= config.freeDistanceKm)
      : (hasMinutes ? driving.durationMinutes <= config.freeDriveMinutes : (hasKm ? driving.distanceKm <= config.freeDistanceKm : false));
    hasRegionRule = hasMinutes || hasKm;
    isOutOfRegion = hasRegionRule && !isNearByDrive;
  } else {
    hasRegionRule = config.deliveryRegions.length > 0 || config.excludedRegions.length > 0;
    const isExcluded = config.excludedRegions.length > 0 && Boolean(regionCheckAddr) && matchesRegionList(config.excludedRegions, regionCheckAddr);
    const matchedDelivery = config.deliveryRegions.length > 0 ? matchesRegionList(config.deliveryRegions, regionCheckAddr) : true;
    isOutOfRegion = Boolean(regionCheckAddr) && (isExcluded || (config.deliveryRegions.length > 0 && !matchedDelivery));
  }

  if (isOutOfRegion && config.outOfRegionPolicy === 'block') {
    const msg = hasDriving
      ? `${distDesc}，超出配送范围，请联系客服`
      : '当前收货地址不在配送范围内，请更换地址或联系客服';
    return {
      freightFee: 0,
      label: '超出配送范围',
      hint: msg,
      isPromoFree: false,
      blocked: true,
      blockMessage: msg,
    };
  }

  if (config.mode === 'promo_free') {
    if (isOutOfRegion) {
      return {
        freightFee: config.baseFee,
        label: '',
        hint: hasDriving
          ? `${distDesc}，超出免运范围，按基础运费收取`
          : '当前地址超出免运地区，按基础运费收取',
        isPromoFree: false,
        blocked: false,
        outOfRegion: true,
      };
    }
    return {
      freightFee: 0,
      label: config.promoLabel || DEFAULT_SHIPPING.promoLabel,
      hint: hasDriving ? distDesc : '',
      isPromoFree: true,
      blocked: false,
    };
  }
  if (config.baseFee <= 0) {
    return { freightFee: 0, label: '免运费', hint: hasDriving ? distDesc : '', isPromoFree: false, blocked: false };
  }
  if (hasDriving && hasRegionRule && !isOutOfRegion) {
    return {
      freightFee: 0,
      label: config.promoLabel || DEFAULT_SHIPPING.promoLabel,
      hint: distDesc,
      isPromoFree: false,
      blocked: false,
    };
  }
  if (!hasDriving && hasRegionRule && regionCheckAddr && !isOutOfRegion) {
    return {
      freightFee: 0,
      label: config.promoLabel || DEFAULT_SHIPPING.promoLabel,
      hint: regionLabel,
      isPromoFree: false,
      blocked: false,
    };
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
  const thresholdHundredths = config.freeQtyThreshold * 100;
  let eligibleHundredths = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const qty = Math.max(0, Number(item?.buyQuantity ?? item?.quantity) || 0);
    if (!qty) continue;
    const spuId = String(item?.spuId ?? '').trim();
    const docId = String(item?.goodsDocumentId ?? '').trim();
    if (!spuSet || spuSet.has(spuId) || (docId && spuSet.has(docId))) {
      const unitHundredths = Math.round(normalizeFreightUnits(item?.freightUnits) * 100);
      eligibleHundredths += qty * unitHundredths;
    }
  }
  if (config.freeQtyThreshold > 0 && eligibleHundredths >= thresholdHundredths) {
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
    const needHundredths = thresholdHundredths - eligibleHundredths;
    const needText = formatFreightUnits(needHundredths);
    hints.push(spuSet ? `再选${needText}件指定商品` : `再买${needText}件`);
  }
  const prefix = hasDriving
    ? `${distDesc}，`
    : (isOutOfRegion ? `${regionLabel ? `${regionLabel}，` : ''}超出近郊免运范围，` : '');
  return {
    freightFee: config.baseFee,
    label: '',
    hint: hints.length
      ? `${prefix}${hints.join('或')}即可免运费`
      : (hasDriving ? `${distDesc}，按基础运费收取` : (isOutOfRegion ? `${regionLabel ? `${regionLabel}，` : ''}超出近郊免运范围，按基础运费收取` : '')),
    isPromoFree: false,
    blocked: false,
    ...(isOutOfRegion ? { outOfRegion: true } : {}),
  };
}

module.exports = {
  DEFAULT_SHIPPING,
  normalizeShipping,
  normalizeFreightUnits,
  formatFreightUnits,
  matchesRegionPattern,
  matchesRegionList,
  matchesDeliveryRegion,
  calculateShipping,
};
