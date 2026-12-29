// The server returns qualifying tiers in descending order for the signed-in customer.
export function skuTierPrice(tiers, skuId, quantity) {
  if (!Array.isArray(tiers) || !tiers.length) return undefined;
  const targetId = String(skuId);
  const count = Number(quantity);
  for (const tier of tiers) {
    if (tier.minimum > count) continue;
    const hit = tier.prices?.find(({ id }) => String(id) === targetId);
    if (hit !== undefined) return hit.price;
  }
  return undefined;
}

export function skuTierProgress(tiers, skuId, quantity) {
  if (!Array.isArray(tiers) || !tiers.length) return null;
  const count = Math.max(0, Number(quantity) || 0);
  const basePrice = skuTierPrice(tiers, skuId, 1);
  const currentPrice = skuTierPrice(tiers, skuId, Math.max(1, count));
  if (!Number.isSafeInteger(basePrice) || !Number.isSafeInteger(currentPrice)) return null;

  const ascending = [...tiers].sort((left, right) => left.minimum - right.minimum);
  const nextTier = ascending.find((tier) => {
    if (tier.minimum <= count) return false;
    const price = tier.prices.find(({ id }) => String(id) === String(skuId))?.price;
    return Number.isSafeInteger(price) && price < currentPrice;
  });
  if (nextTier) {
    const nextPrice = nextTier.prices.find(({ id }) => String(id) === String(skuId)).price;
    return {
      status: 'next',
      currentQuantity: count,
      nextMinimum: nextTier.minimum,
      needMore: nextTier.minimum - count,
      nextPrice,
      savePerUnit: currentPrice - nextPrice,
    };
  }
  if (currentPrice < basePrice) {
    return {
      status: 'max',
      currentQuantity: count,
      savePerUnit: basePrice - currentPrice,
    };
  }
  return null;
}

function formatYuan(cents) {
  const num = Number(cents);
  if (!Number.isFinite(num)) return '0';
  return (num / 100).toFixed(2).replace(/\.?0+$/, '');
}

export function formatTierHintText(hint) {
  if (!hint) return '';
  if (hint.status === 'next') {
    if (hint.currentQuantity > 0) {
      return `已选${hint.currentQuantity}件，再买${hint.needMore}件享¥${formatYuan(hint.nextPrice)}/件（省¥${formatYuan(hint.savePerUnit)}）`;
    }
    return `满${hint.nextMinimum}件享¥${formatYuan(hint.nextPrice)}/件`;
  }
  if (hint.status === 'max') {
    return `已享批发价（每件省¥${formatYuan(hint.savePerUnit)}）`;
  }
  return '';
}
