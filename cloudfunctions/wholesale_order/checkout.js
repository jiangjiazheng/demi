const { createHash } = require('node:crypto');

const goodsCollection = 'wholesale_goods';
const ordersCollection = 'wholesale_orders';
const addressesCollection = 'wholesale_addresses';
const cartCollection = 'wholesale_cart';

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

async function lookup(db, collection, filter, message) {
  const { data } = await db.collection(collection).where(filter).limit(2).get();
  assertCheckout(data.length === 1, message);
  return data[0]._id;
}

function orderResult(order) {
  return { success: true, code: 'Success', data: { channel: 'offline', orderNo: order.orderNo } };
}

async function readOptionalDocument(reference) {
  try {
    const { data } = await reference.get();
    return Array.isArray(data) ? data[0] : data;
  } catch (error) {
    if (error.code !== 'DOCUMENT_NOT_FOUND') throw error;
    return null;
  }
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

async function createOrder(db, openid, input) {
  assertCheckout(typeof input?.requestId === 'string' && /^[\w-]{16,100}$/.test(input.requestId), '缺少有效提交编号');
  const orderNo = createHash('sha256').update(JSON.stringify([openid, input.requestId])).digest('hex').slice(0, 24);
  const orders = db.collection(ordersCollection);
  const existing = await readOptionalDocument(orders.doc(orderNo));
  if (existing?._openid === openid && existing.orderNo === orderNo) return orderResult(existing);

  const items = input.goodsRequestList;
  assertCheckout(Array.isArray(items) && items.length > 0 && items.length <= 100, '请选择要购买的商品');
  const addressId = businessId(input.userAddressReq?.addressId || input.userAddressReq?.id);
  const command = db.command;
  const productIds = [...new Set(items.map((item) => businessId(item?.spuId)))];
  const [addressDoc, productDocs, cartDocs] = await Promise.all([
    lookup(db, addressesCollection,
      command.and([{ _openid: openid }, command.or([{ _id: addressId }, { addressId: command.in(idValues(addressId)) }])]),
      '收货地址不存在，请重新选择'),
    Promise.all(productIds.map((id) => lookup(db, goodsCollection,
      command.or([{ _id: id }, { spuId: command.in(idValues(id)) }]), '商品不存在'))),
    input.fromCart === true ? findCartDocuments(db, openid) : [],
  ]);

  const lines = new Map();
  for (const item of items) {
    const docId = productDocs[productIds.indexOf(businessId(item.spuId))];
    const skuId = businessId(item.skuId);
    const quantity = Number(item.quantity);
    assertCheckout(['number', 'string'].includes(typeof item.quantity) &&
      Number.isSafeInteger(quantity) && quantity > 0 && quantity <= 9999, '购买数量无效');
    const key = JSON.stringify([docId, skuId]);
    const count = (lines.get(key)?.quantity || 0) + quantity;
    assertCheckout(count <= 9999, '购买数量无效');
    lines.set(key, { docId, skuId, quantity: count });
  }

  return db.runTransaction(async (transaction) => {
    const orderDoc = transaction.collection(ordersCollection).doc(orderNo);
    const previous = await readOptionalDocument(orderDoc);
    if (previous) {
      assertCheckout(previous._openid === openid && previous.orderNo === orderNo, '订单编号冲突');
      return orderResult(previous);
    }
    const address = (await transaction.collection(addressesCollection).doc(addressDoc).get()).data;
    assertCheckout(address?._openid === openid, '收货地址不存在，请重新选择');
    const products = new Map();
    for (const id of [...new Set(productDocs)].sort()) {
      const ref = transaction.collection(goodsCollection).doc(id);
      const { data } = await ref.get();
      assertCheckout(data && ![0, '0', false].includes(data.isPutOnSale), '商品已下架');
      products.set(id, { ref, data });
    }
    const methods = new Set([...products.values()].map(({ data }) => data.paymentMethod ?? 'offline'));
    assertCheckout([...methods].every((value) => value === 'offline' || value === 'wechat'), '商品付款方式配置有误');
    assertCheckout(methods.size === 1, '线下付款和微信支付商品请分开下单');
    assertCheckout(!methods.has('wechat'), '该商品需微信支付，商户支付服务尚未开通');

    const orderItemVOs = [];
    let totalAmount = 0;
    let storeId;
    let storeName;
    for (const { docId, skuId, quantity } of lines.values()) {
      const { data: product } = products.get(docId);
      const sku = product.skuList?.find((item) => String(item.skuId) === skuId);
      assertCheckout(sku, '商品规格不存在');
      const price = Number(sku.priceInfo?.find((item) => Number(item.priceType) === 1)?.price ?? sku.price ?? product.minSalePrice);
      assertCheckout(Number.isSafeInteger(price) && price >= 0, '商品价格配置错误');
      const stock = Number(sku.stockInfo?.stockQuantity ?? sku.stockQuantity);
      const locked = Number(sku.lockedStockQuantity ?? 0);
      assertCheckout(Number.isSafeInteger(stock) && stock >= quantity &&
        Number.isSafeInteger(locked) && locked >= 0 && Number.isSafeInteger(locked + quantity), '当前商品库存不足');
      if (sku.stockInfo?.stockQuantity != null) sku.stockInfo.stockQuantity = stock - quantity;
      else sku.stockQuantity = stock - quantity;
      sku.lockedStockQuantity = locked + quantity;

      const productStoreId = String(product.storeId || '1');
      assertCheckout(!storeId || storeId === productStoreId, '不同门店的商品请分开下单');
      storeId = productStoreId;
      storeName = product.storeName || '德米';
      totalAmount += price * quantity;
      assertCheckout(Number.isSafeInteger(totalAmount), '订单金额超出范围');
      const specifications = (sku.specInfo || []).map((spec) => {
        const type = product.specList?.find((entry) => String(entry.specId) === String(spec.specId));
        const value = type?.specValueList?.find((entry) => String(entry.specValueId) === String(spec.specValueId));
        return { specTitle: spec.specTitle || type?.title || '', specValue: spec.specValue || value?.specValue || '' };
      });
      orderItemVOs.push({
        id: String(orderItemVOs.length + 1), spuId: String(product.spuId ?? docId), skuId,
        goodsName: product.title || '', goodsPictureUrl: sku.skuImage || sku.image || product.primaryImage || '',
        actualPrice: price, buyQuantity: quantity, specifications, goodsDocumentId: docId,
      });
    }
    assertCheckout(totalAmount === input.totalAmount, '商品金额已变更，请返回结算页重新确认');
    assertCheckout(!input.invoiceRequest && !(input.couponList?.length), '线下订单暂不支持提交发票或核销优惠券');

    const remaining = new Map(orderItemVOs.map((line) =>
      [JSON.stringify([line.spuId, line.skuId]), line.buyQuantity]));
    const cartUpdates = [];
    for (const id of cartDocs) {
      if (![...remaining.values()].some(Boolean)) break;
      const ref = transaction.collection(cartCollection).doc(id);
      const cart = await readOptionalDocument(ref);
      if (cart?._openid !== openid || !Array.isArray(cart.items)) continue;
      const items = removePurchasedItems(cart.items, remaining);
      if (items.length !== cart.items.length || items.some((item, index) => item !== cart.items[index])) {
        cartUpdates.push({ ref, items });
      }
    }

    const order = {
      _openid: openid, orderNo, storeId, storeName, orderItemVOs, totalAmount,
      paymentMethod: 'offline', payType: 1, payStatus: 0, paidAmount: 0, unpaidAmount: totalAmount,
      paymentAmount: totalAmount, goodsAmountApp: totalAmount, freightFee: 0, paymentVO: {},
      orderStatus: 10, orderStatusName: '待商家确认', createTime: Date.now(), hiddenByUser: false,
      logisticsVO: {
        logisticsType: 1, logisticsNo: '', receiverAddressId: addressId,
        receiverName: address.name || '', receiverPhone: address.phone || '',
        receiverProvince: address.provinceName || '', receiverCity: address.cityName || '',
        receiverCountry: address.districtName || '', receiverAddress: address.detailAddress || '',
      },
      remark: String(input.storeInfoList?.find((store) => String(store.storeId) === storeId)?.remark || '').slice(0, 200),
    };
    for (const { ref, data } of products.values()) {
      await ref.update({ skuList: command.set(data.skuList) });
    }
    for (const { ref, items } of cartUpdates) {
      await ref.update({ items: command.set(items), updatedAt: db.serverDate() });
    }
    await orderDoc.set(order);
    return orderResult(order);
  });
}

module.exports = { CheckoutError, createOrder };
