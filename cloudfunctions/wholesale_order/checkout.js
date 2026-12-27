const { createHash } = require('node:crypto');
const { readOptionalDocument, normalizeTierPricingMode, resolveSkuTierPrice, maxLines, maxSkuQuantity } = require('./pricing-rules');
const { loadTiers } = require('./pricing');
const { normalizePoints } = require('./points');
const { calculateShipping, normalizeFreightUnits } = require('./shipping');
const { estimateDrivingRoute } = require('./amap');
const { dispatchMail } = require('./mail-dispatch');
const { queueMail } = require('./mail-outbox');

const DEFAULT_PICKUP_ADDRESS = '广州市花都区雅瑶综合市场 A10栋13档';

const goodsCollection = 'wholesale_goods';
const ordersCollection = 'wholesale_orders';
const addressesCollection = 'wholesale_addresses';
const cartCollection = 'wholesale_cart';
const settingsCollection = 'wholesale_settings';

class CheckoutError extends Error {}

function assertCheckout(condition, message) {
  if (!condition) throw new CheckoutError(message);
}

function businessId(value) {
  assertCheckout(typeof value === 'string' || Number.isSafeInteger(value), '订单资料不完整');
  const id = String(value);
  assertCheckout(id.trim() && id.length <= 128, '订单资料不完整');
  return id;
}

function idValues(id) {
  return /^\d{1,15}$/.test(id) ? [id, Number(id)] : [id];
}

function normalizeStoreId(rawId, rawName) {
  const value = String(rawId || '1');
  return rawName === '德米' && ['1', '1000'].includes(value) ? '1' : value;
}

async function lookup(db, collection, filter, message) {
  const { data } = await db.collection(collection).where(filter).limit(2).get();
  assertCheckout(data.length === 1, message);
  return data[0]._id;
}

function orderResult(order) {
  return { success: true, code: 'Success', data: { channel: 'offline', orderNo: order.orderNo } };
}

function priceChanged(needsUpdatedClient) {
  // The request adapter passes through successful RPCs. Only code 'Success' means an order exists.
  const msg = needsUpdatedClient ? '请更新小程序后重新结算' : '商品价格已变更或需重新确认，请刷新结算价格';
  return { success: true, code: 'PRICE_CHANGED', msg, data: {} };
}

function matchesExpectedLines(expected, orderItems, products) {
  if (!Array.isArray(expected) || !expected.length || expected.length > maxLines) return false;
  const remaining = new Map(orderItems.map((item) => [
    JSON.stringify([item.goodsDocumentId, item.skuId]), { quantity: item.buyQuantity, price: item.actualPrice },
  ]));
  const identities = [...products.values()].map(({ data }) => data);
  for (const row of expected) {
    const { spuId, skuId, quantity, price } = row || {};
    if (![spuId, skuId].every((id) => typeof id === 'string' || Number.isSafeInteger(id)) ||
        !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > maxSkuQuantity ||
        !Number.isSafeInteger(price) || price < 0) return false;
    const productId = String(spuId);
    const aliases = idValues(productId);
    const matches = identities.filter(({ _id, spuId }) => _id === productId || aliases.includes(spuId));
    if (matches.length !== 1) return false;
    const key = JSON.stringify([matches[0]._id, String(skuId)]);
    const item = remaining.get(key);
    if (!item || price !== item.price || quantity > item.quantity) return false;
    item.quantity -= quantity;
    if (!item.quantity) remaining.delete(key);
  }
  return remaining.size === 0;
}

async function findCartDocuments(db, openid) {
  const result = [];
  const query = db.collection(cartCollection).where({ _openid: openid }).field({ _id: true }).orderBy('_id', 'asc');
  for (let offset = 0; ; offset += 20) {
    const { data } = await query.skip(offset).limit(20).get();
    result.push(...data.map((row) => row._id));
    if (data.length < 20) return result;
  }
}

function removePurchasedItems(items, remaining) {
  return items.flatMap((item) => {
    const key = JSON.stringify([String(item.spuId), String(item.skuId)]);
    const purchased = remaining.get(key);
    const quantity = Number(item.quantity);
    if (!purchased || !Number.isSafeInteger(quantity) || quantity < 1) return [item];
    const removed = Math.min(quantity, purchased);
    remaining.set(key, purchased - removed);
    return quantity === removed ? [] : [{ ...item, quantity: quantity - removed }];
  });
}

function publicOrderNumber(orderKey) {
  // A separate domain keeps the public reference opaque and stable across transaction retries.
  const hash = createHash('sha256').update('public-order:numeric-v1:' + orderKey).digest('hex');
  return '9' + (BigInt('0x' + hash) % (10n ** 17n)).toString().padStart(17, '0');
}

async function createOrder(db, openid, input) {
  assertCheckout(typeof input?.requestId === 'string' && /^[\w-]{16,100}$/.test(input.requestId), '缺少有效提交编号');
  const orderKey = createHash('sha256').update(JSON.stringify([openid, input.requestId])).digest('hex').slice(0, 24);
  const orders = db.collection(ordersCollection);
  const existing = await readOptionalDocument(orders.doc(orderKey));
  if (existing?._openid === openid && typeof existing.orderNo === 'string' && existing.orderNo) return orderResult(existing);

  const items = input.goodsRequestList;
  assertCheckout(Array.isArray(items) && items.length > 0 && items.length <= maxLines, '请选择要购买的商品');
  const deliveryType = input.deliveryType === 'pickup' ? 'pickup' : 'delivery';
  const rawAddressId = input.userAddressReq?.addressId || input.userAddressReq?.id;
  const addressId = rawAddressId ? businessId(rawAddressId) : '';
  let pickupContact = null;
  if (deliveryType === 'pickup') {
    const pName = String(input.pickupContact?.name || input.userAddressReq?.name || '').trim();
    const pPhone = String(input.pickupContact?.phone || input.userAddressReq?.phone || '').trim();
    if (!addressId) {
      assertCheckout(pName.length >= 1 && pName.length <= 40, '请填写提货人姓名');
      assertCheckout(/^[\d+\-\s]{6,20}$/.test(pPhone), '请填写有效的提货人联系电话');
    }
    pickupContact = { name: pName, phone: pPhone };
  } else {
    assertCheckout(Boolean(addressId), '请选择收货地址');
  }
  const command = db.command;
  const productIds = [...new Set(items.map((item) => businessId(item?.spuId)))];
  const [addressDoc, productDocs, cartDocs] = await Promise.all([
    addressId
      ? lookup(db, addressesCollection,
        command.and([{ _openid: openid }, command.or([{ _id: addressId }, { addressId: command.in(idValues(addressId)) }])]),
        '收货地址不存在，请重新选择')
      : Promise.resolve(null),
    Promise.all(productIds.map((id) => lookup(db, goodsCollection,
      command.or([{ _id: id }, { spuId: command.in(idValues(id)) }]), '商品不存在'))),
    input.fromCart === true ? findCartDocuments(db, openid) : [],
  ]);

  const lines = new Map();
  const remaining = new Map();
  for (const item of items) {
    const id = businessId(item.spuId);
    const docId = productDocs[productIds.indexOf(id)];
    const skuId = businessId(item.skuId);
    const quantity = Number(item.quantity);
    assertCheckout(['number', 'string'].includes(typeof item.quantity) &&
      Number.isSafeInteger(quantity) && quantity > 0 && quantity <= maxSkuQuantity, '购买数量无效');
    const key = JSON.stringify([docId, skuId]);
    const count = (lines.get(key)?.quantity || 0) + quantity;
    assertCheckout(count <= maxSkuQuantity, '购买数量无效');
    lines.set(key, { docId, skuId, quantity: count });
    if (input.fromCart === true) {
      const cartKey = JSON.stringify([id, skuId]);
      remaining.set(cartKey, (remaining.get(cartKey) || 0) + quantity);
    }
  }

  // Estimate driving route outside the DB transaction so external HTTP latency never holds transaction locks.
  let drivingMetrics = null;
  if (deliveryType !== 'pickup' && addressDoc) {
    const preShippingDoc = await readOptionalDocument(db.collection(settingsCollection).doc('shipping'));
    const preShippingCfg = preShippingDoc?.value ?? preShippingDoc;
    if (preShippingCfg?.distanceEnabled === true) {
      const preAddress = await readOptionalDocument(db.collection(addressesCollection).doc(addressDoc));
      if (preAddress) {
        drivingMetrics = await estimateDrivingRoute(preShippingCfg, preAddress);
      }
    }
  }

  const createdOrder = await db.runTransaction(async (transaction) => {
    const orderDoc = transaction.collection(ordersCollection).doc(orderKey);
    const previous = await readOptionalDocument(orderDoc);
    if (previous) {
      assertCheckout(previous._openid === openid && typeof previous.orderNo === 'string' && previous.orderNo, '订单编号冲突');
      return { existed: true, result: orderResult(previous) };
    }
    let address = null;
    if (addressDoc) {
      address = await readOptionalDocument(transaction.collection(addressesCollection).doc(addressDoc));
      assertCheckout(address?._openid === openid, '收货地址不存在，请重新选择');
    } else {
      assertCheckout(deliveryType === 'pickup', '收货地址不存在，请重新选择');
    }
    const products = new Map();
    for (const id of [...new Set(productDocs)].sort()) {
      const ref = transaction.collection(goodsCollection).doc(id);
      const data = await readOptionalDocument(ref);
      assertCheckout(data && !data.archivedByMerchant && ![0, '0', false].includes(data.isPutOnSale), '商品已下架');
      products.set(id, { ref, data: { ...data, _id: id } });
    }
    const methods = new Set([...products.values()].map(({ data }) => data.paymentMethod ?? 'offline'));
    assertCheckout([...methods].every((value) => value === 'offline' || value === 'wechat'), '商品付款方式配置有误');
    assertCheckout(methods.size === 1, '线下付款和微信支付商品请分开下单');
    assertCheckout(!methods.has('wechat'), '该商品需微信支付，商户支付服务尚未开通');

    const schedules = await loadTiers(transaction, openid, [...products.values()].map(({ data }) => data));
    const combined = new Map();
    for (const { docId, quantity } of lines.values()) {
      combined.set(docId, (combined.get(docId) || 0) + quantity);
    }
    const pricesByProduct = new Map();
    for (const [id, tiers] of schedules) {
      const product = products.get(id)?.data;
      if (normalizeTierPricingMode(product?.tierPricingMode) === 'per_sku') continue;
      const tier = tiers.find(({ minimum }) => minimum <= combined.get(id));
      pricesByProduct.set(id, new Map(tier.prices.map(({ id: skuId, price }) => [skuId, price])));
    }

    const orderItemVOs = [];
    const stockLines = [];
    let totalAmount = 0;
    let plannedPoints = 0;
    const stores = new Map();
    for (const { docId, skuId, quantity } of lines.values()) {
      const { data: product } = products.get(docId);
      const sku = product.skuList?.find((item) => String(item.skuId) === skuId);
      assertCheckout(sku, '商品规格不存在');
      const isPerSku = normalizeTierPricingMode(product.tierPricingMode) === 'per_sku';
      const tierPrice = isPerSku
        ? resolveSkuTierPrice(schedules.get(docId), skuId, quantity)
        : pricesByProduct.get(docId)?.get(skuId);
      const price = tierPrice ?? Number(sku.priceInfo?.find((item) => Number(item.priceType) === 1)?.price ?? sku.price ?? product.minSalePrice);
      assertCheckout(Number.isSafeInteger(price) && price >= 0, '商品价格配置错误');
      stockLines.push({ sku, quantity });

      const rawStoreId = String(product.storeId || '1');
      const rawStoreName = product.storeName || '德米';
      const productStoreId = normalizeStoreId(rawStoreId, rawStoreName);
      if (!stores.has(productStoreId)) stores.set(productStoreId, rawStoreName);
      totalAmount += price * quantity;
      assertCheckout(Number.isSafeInteger(totalAmount), '订单金额超出范围');
      const unitPoints = normalizePoints(sku.pointsPerUnit);
      const earnedPoints = unitPoints * quantity;
      plannedPoints += earnedPoints;
      const specifications = (sku.specInfo || []).map((spec) => {
        const type = product.specList?.find((entry) => String(entry.specId) === String(spec.specId));
        const value = type?.specValueList?.find((entry) => String(entry.specValueId) === String(spec.specValueId));
        return { specTitle: spec.specTitle || type?.title || '', specValue: spec.specValue || value?.specValue || '' };
      });
      orderItemVOs.push({
        id: String(orderItemVOs.length + 1), spuId: String(product.spuId ?? docId), skuId,
        storeId: productStoreId, storeName: rawStoreName,
        goodsName: product.title || '', goodsPictureUrl: sku.skuImage || sku.image || product.primaryImage || '',
        actualPrice: price, buyQuantity: quantity, specifications, goodsDocumentId: docId,
        unitPoints, earnedPoints, returnedQuantity: 0,
        freightUnits: normalizeFreightUnits(sku.freightUnits),
      });
    }
    const shippingDoc = await readOptionalDocument(transaction.collection(settingsCollection).doc('shipping'));
    const shippingCfg = shippingDoc?.value ?? shippingDoc;
    const pickupAddress = typeof shippingCfg?.pickupAddress === 'string' && shippingCfg.pickupAddress.trim()
      ? shippingCfg.pickupAddress.trim() : DEFAULT_PICKUP_ADDRESS;
    const shipping = deliveryType === 'pickup'
      ? { freightFee: 0, label: '到店自提免运费', blocked: false, blockMessage: '' }
      : calculateShipping(shippingCfg, orderItemVOs, totalAmount, address, drivingMetrics);
    assertCheckout(!shipping.blocked, shipping.blockMessage);
    const freightFee = shipping.freightFee;
    const paymentAmount = totalAmount + freightFee;
    assertCheckout(Number.isSafeInteger(paymentAmount), '订单金额超出范围');

    const storeId = stores.size === 1 ? [...stores.keys()][0] : 'multi';
    const storeName = [...stores.values()].join(' / ');
    const hasExpectations = Object.prototype.hasOwnProperty.call(input, 'expectedLines');
    // Require expectedLines whenever any product uses dynamic tier pricing.
    const needsUpdatedClient = !hasExpectations && schedules.size > 0;
    const matchesQuote = hasExpectations
      ? matchesExpectedLines(input.expectedLines, orderItemVOs, products)
      : !needsUpdatedClient;
    if (!matchesQuote || paymentAmount !== input.totalAmount) {
      return { existed: true, result: priceChanged(needsUpdatedClient) };
    }
    assertCheckout(!input.invoiceRequest && !(input.couponList?.length), '线下订单暂不支持提交发票或核销优惠券');

    for (const { sku, quantity } of stockLines) {
      const stock = Number(sku.stockInfo?.stockQuantity ?? sku.stockQuantity);
      const locked = Number(sku.lockedStockQuantity ?? 0);
      assertCheckout(Number.isSafeInteger(stock) && stock >= quantity &&
        Number.isSafeInteger(locked) && locked >= 0 && Number.isSafeInteger(locked + quantity), '当前商品库存不足');
      if (sku.stockInfo?.stockQuantity != null) sku.stockInfo.stockQuantity = stock - quantity;
      else sku.stockQuantity = stock - quantity;
      sku.lockedStockQuantity = locked + quantity;
    }

    const cartQuantities = new Map(remaining);
    const cartUpdates = [];
    for (const id of cartDocs) {
      if (![...cartQuantities.values()].some(Boolean)) break;
      const ref = transaction.collection(cartCollection).doc(id);
      const cart = await readOptionalDocument(ref);
      if (cart?._openid !== openid || !Array.isArray(cart.items)) continue;
      const items = removePurchasedItems(cart.items, cartQuantities);
      if (items.length !== cart.items.length || items.some((item, index) => item !== cart.items[index])) {
        cartUpdates.push({ ref, items });
      }
    }

    const now = Date.now();
    const orderNo = publicOrderNumber(orderKey);
    const receiverName = deliveryType === 'pickup'
      ? (pickupContact?.name || address?.name || '')
      : (address?.name || '');
    const receiverPhone = deliveryType === 'pickup'
      ? (pickupContact?.phone || address?.phone || '')
      : (address?.phone || '');
    const order = {
      _openid: openid, orderNo, storeId, storeName, orderItemVOs, totalAmount,
      deliveryType,
      ...(deliveryType === 'pickup' ? { pickupAddress } : {}),
      paymentMethod: 'offline', payType: 1, payStatus: 0, paidAmount: 0, unpaidAmount: paymentAmount,
      paymentAmount, goodsAmountApp: totalAmount, freightFee, freightLabel: shipping.label || '', paymentVO: {},
      returnedAmount: 0, returnRecords: [],
      plannedPoints, pointsGrantedAmount: 0, pointsClawedBackAmount: 0,
      orderStatus: 10, orderStatusName: '待确认', createTime: now, hiddenByUser: false,
      logisticsVO: deliveryType === 'pickup'
        ? {
          logisticsType: 2, logisticsNo: '', receiverAddressId: addressId || '',
          receiverName, receiverPhone,
          receiverProvince: '', receiverCity: '', receiverCountry: '',
          receiverAddress: pickupAddress,
        }
        : {
          logisticsType: 1, logisticsNo: '', receiverAddressId: addressId,
          receiverName, receiverPhone,
          receiverProvince: address.provinceName || '', receiverCity: address.cityName || '',
          receiverCountry: address.districtName || '', receiverAddress: address.detailAddress || '',
        },
      remark: (Array.isArray(input.storeInfoList) ? input.storeInfoList : [])
        .filter((entry) => {
          const rawId = String(entry?.storeId || '');
          return stores.has(normalizeStoreId(rawId, entry?.storeName)) || stores.has(rawId);
        })
        .map((entry) => String(entry?.remark || '').trim())
        .filter(Boolean)
        .join('；')
        .slice(0, 200),
    };
    for (const { ref, data } of products.values()) {
      await ref.update({ skuList: command.set(data.skuList) });
    }
    for (const { ref, items } of cartUpdates) {
      await ref.update({ items: command.set(items), updatedAt: db.serverDate() });
    }
    await orderDoc.set(order);
    await queueMail(transaction, 'order', order);
    return { existed: false, order, result: orderResult(order) };
  });
  if (!createdOrder.existed) await dispatchMail();
  return createdOrder.result;
}

module.exports = { CheckoutError, createOrder };
