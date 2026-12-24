const { randomUUID } = require('node:crypto');
const {
  customerKey, referenceKey, rolesCollection, roleCatalogId, retail, validRole,
  customRole, readOptionalDocument,
} = require('./pricing-rules');

const ok = (data) => ({ code: 'OK', data });
const invalid = (message) => ({ code: 'INVALID_REQUEST', message });
const notFound = (message) => ({ code: 'NOT_FOUND', message });
const validCustomerKey = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

function normalizeLabel(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (trimmed.length > 40 || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  return trimmed;
}

async function listRoles(db) {
  const catalog = await readOptionalDocument(db.collection(rolesCollection).doc(roleCatalogId));
  return catalog?.roles || [];
}

async function manageRoles(db, event) {
  if (event.action === 'pricing.roles.list') return ok(await listRoles(db));
  const name = typeof event.name === 'string' ? event.name.trim() : '';
  if (!name || name.length > 24 || /[\x00-\x1f\x7f]/.test(name) || name === '散客' ||
      (event.id !== undefined && !customRole(event.id))) return invalid('请输入有效的角色名称');
  return db.runTransaction(async (tx) => {
    const roles = await listRoles(tx);
    if (roles.some((role) => role.name === name && role.id !== event.id)) return invalid('角色名称已存在');
    if (event.id && !roles.some(({ id }) => id === event.id)) return notFound('角色不存在');
    if (!event.id && roles.length >= 100) return invalid('最多可设置 100 个定价角色');
    const role = { id: event.id || 'role_' + randomUUID().replace(/-/g, ''), name };
    const next = event.id ? roles.map((item) => item.id === role.id ? role : item) : [...roles, role];
    await tx.collection(rolesCollection).doc(roleCatalogId).set({ roles: next });
    return ok(role);
  });
}

async function listCustomerPricing(db, event = {}) {
  const roleFilter = event.role === undefined || event.role === '' ? '' : event.role;
  if (roleFilter && !validRole(roleFilter)) return invalid('定价角色筛选无效');
  if (event.keyword !== undefined && (typeof event.keyword !== 'string' || event.keyword.trim().length > 40)) {
    return invalid('搜索关键词最多 40 个字符');
  }
  const keyword = typeof event.keyword === 'string' ? event.keyword.trim().toLowerCase() : '';
  const includeRetail = event.includeRetail === true || roleFilter === retail;
  const [{ data }, roles] = await Promise.all([
    db.collection(rolesCollection).where({ role: db.command.exists(true) }).limit(500).get(),
    listRoles(db),
  ]);
  const rows = (data || [])
    .filter((doc) => doc && validCustomerKey(doc._id) && validRole(doc.role))
    .filter((doc) => includeRetail || doc.role !== retail)
    .filter((doc) => !roleFilter || doc.role === roleFilter)
    .map((doc) => ({
      customerKey: doc._id,
      role: doc.role,
      label: typeof doc.label === 'string' ? doc.label : '',
      lastOrderNo: typeof doc.lastOrderNo === 'string' ? doc.lastOrderNo : '',
      updatedAt: Number.isSafeInteger(doc.updatedAt) ? doc.updatedAt : null,
    }))
    .filter((row) => !keyword ||
      row.label.toLowerCase().includes(keyword) ||
      row.lastOrderNo.toLowerCase().includes(keyword) ||
      row.customerKey.toLowerCase().startsWith(keyword))
    .sort((left, right) => (right.updatedAt || 0) - (left.updatedAt || 0));
  return ok({ rows, roles });
}

function firstText(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function formatAddress(doc) {
  if (!doc) return '';
  return [doc.provinceName, doc.cityName, doc.districtName, doc.detailAddress]
    .map((part) => (typeof part === 'string' ? part.trim() : ''))
    .filter(Boolean)
    .join('');
}

async function listCustomerDirectory(db, event = {}) {
  const roleFilter = event.role === undefined || event.role === '' ? '' : event.role;
  if (roleFilter && roleFilter !== 'unassigned' && !validRole(roleFilter)) {
    return invalid('定价角色筛选无效');
  }
  if (event.keyword !== undefined && (typeof event.keyword !== 'string' || event.keyword.trim().length > 40)) {
    return invalid('搜索关键词最多 40 个字符');
  }
  const keyword = typeof event.keyword === 'string' ? event.keyword.trim().toLowerCase() : '';

  const [rolesSnap, roles, ordersSnap, addressesSnap, profilesSnap, pointsSnap] = await Promise.all([
    db.collection(rolesCollection).where({ role: db.command.exists(true) }).limit(500).get(),
    listRoles(db),
    db.collection('wholesale_orders')
      .field({ _openid: true, orderNo: true, createTime: true, logisticsVO: true })
      .orderBy('createTime', 'desc')
      .limit(500)
      .get(),
    db.collection('wholesale_addresses')
      .field({
        _openid: true, name: true, phone: true,
        provinceName: true, cityName: true, districtName: true, detailAddress: true, isDefault: true,
      })
      .limit(500)
      .get(),
    db.collection('wholesale_profiles')
      .field({ _openid: true, userInfo: true, nickName: true, phoneNumber: true })
      .limit(500)
      .get(),
    db.collection('wholesale_user_points')
      .field({ customerKey: true, balance: true, totalEarned: true, totalDeducted: true })
      .limit(500)
      .get()
      .catch(() => ({ data: [] })),
  ]);

  const customers = new Map();
  const ensureEntry = (key) => {
    let entry = customers.get(key);
    if (!entry) {
      entry = {
        customerKey: key,
        name: '',
        nickName: '',
        phone: '',
        address: '',
        lastOrderNo: '',
        orderCount: 0,
        lastOrderAt: 0,
        role: retail,
        hasGrant: false,
        label: '',
        updatedAt: null,
        hasDefaultAddress: false,
        pointsBalance: 0,
        pointsTotalEarned: 0,
        pointsTotalDeducted: 0,
      };
      customers.set(key, entry);
    }
    return entry;
  };

  for (const doc of rolesSnap?.data || []) {
    if (!doc || !validCustomerKey(doc._id) || !validRole(doc.role)) continue;
    const entry = ensureEntry(doc._id);
    entry.role = doc.role;
    entry.hasGrant = doc.role !== retail;
    entry.label = typeof doc.label === 'string' ? doc.label : '';
    entry.lastOrderNo = typeof doc.lastOrderNo === 'string' ? doc.lastOrderNo : '';
    entry.updatedAt = Number.isSafeInteger(doc.updatedAt) ? doc.updatedAt : null;
  }

  for (const doc of profilesSnap?.data || []) {
    const openid = typeof doc?._openid === 'string' ? doc._openid.trim() : '';
    if (!openid) continue;
    const entry = ensureEntry(customerKey(openid));
    const info = doc.userInfo || doc;
    entry.nickName = firstText(entry.nickName, info.nickName);
    entry.phone = firstText(entry.phone, info.phoneNumber);
  }

  for (const doc of pointsSnap?.data || []) {
    const key = validCustomerKey(doc?.customerKey) ? doc.customerKey : (validCustomerKey(doc?._id) ? doc._id : '');
    if (!key) continue;
    const entry = ensureEntry(key);
    entry.pointsBalance = Number.isSafeInteger(Number(doc.balance)) ? Number(doc.balance) : 0;
    entry.pointsTotalEarned = Number.isSafeInteger(Number(doc.totalEarned)) ? Number(doc.totalEarned) : 0;
    entry.pointsTotalDeducted = Number.isSafeInteger(Number(doc.totalDeducted)) ? Number(doc.totalDeducted) : 0;
  }

  for (const doc of addressesSnap?.data || []) {
    const openid = typeof doc?._openid === 'string' ? doc._openid.trim() : '';
    if (!openid) continue;
    const entry = ensureEntry(customerKey(openid));
    const isDefault = Number(doc.isDefault) === 1;
    if (!entry.address || (isDefault && !entry.hasDefaultAddress)) {
      entry.name = firstText(doc.name, entry.name);
      entry.phone = firstText(doc.phone, entry.phone);
      entry.address = firstText(formatAddress(doc), entry.address);
      if (isDefault) entry.hasDefaultAddress = true;
    } else {
      entry.name = firstText(entry.name, doc.name);
      entry.phone = firstText(entry.phone, doc.phone);
    }
  }

  for (const doc of ordersSnap?.data || []) {
    const openid = typeof doc?._openid === 'string' ? doc._openid.trim() : '';
    if (!openid) continue;
    const entry = ensureEntry(customerKey(openid));
    entry.orderCount += 1;
    const ts = Number(doc.createTime) || 0;
    const logistics = doc.logisticsVO || {};
    if (ts >= entry.lastOrderAt) {
      entry.lastOrderAt = ts;
      if (doc.orderNo != null && String(doc.orderNo).trim()) {
        entry.lastOrderNo = String(doc.orderNo).trim();
      }
      entry.name = firstText(entry.name, logistics.receiverName);
      entry.phone = firstText(entry.phone, logistics.receiverPhone);
      entry.address = firstText(entry.address, logistics.receiverAddress);
    }
  }

  const rows = [...customers.values()]
    .map(({ hasDefaultAddress, hasGrant, ...row }) => ({
      ...row,
      name: firstText(row.name, row.nickName, row.label),
      lastOrderAt: row.lastOrderAt || null,
      assigned: hasGrant,
    }))
    .filter((row) => {
      if (roleFilter === 'unassigned') return row.role === retail;
      if (roleFilter) return row.role === roleFilter;
      return true;
    })
    .filter((row) => !keyword ||
      row.name.toLowerCase().includes(keyword) ||
      row.nickName.toLowerCase().includes(keyword) ||
      row.phone.toLowerCase().includes(keyword) ||
      row.label.toLowerCase().includes(keyword) ||
      row.lastOrderNo.toLowerCase().includes(keyword) ||
      row.address.toLowerCase().includes(keyword) ||
      row.customerKey.toLowerCase().startsWith(keyword))
    .sort((left, right) => {
      const leftActivity = Math.max(left.lastOrderAt || 0, left.updatedAt || 0);
      const rightActivity = Math.max(right.lastOrderAt || 0, right.updatedAt || 0);
      return rightActivity - leftActivity;
    });

  return ok({ rows, roles });
}

async function customerPricing(db, event, uid, orderNumber) {
  const saving = event.action === 'customers.pricing.save';
  if (saving && !validRole(event.role)) return invalid('定价角色无效');
  if (saving && event.expectedUpdatedAt !== undefined && event.expectedUpdatedAt !== null &&
      !Number.isSafeInteger(event.expectedUpdatedAt)) return invalid('客户版本信息无效');
  const labelInput = saving ? normalizeLabel(event.label) : undefined;
  if (saving && labelInput === null) return invalid('客户备注最多 40 个字符');

  let key;
  let tokenId;
  let matchedOrderNo = '';
  if (event.reference !== undefined) {
    const code = typeof event.reference === 'string' ? event.reference.trim() : '';
    if (!/^[a-f0-9]{32}$/.test(code) || event.orderNo !== undefined || event.customerKey !== undefined) {
      return invalid('客户授权码无效');
    }
    tokenId = referenceKey(code);
  } else if (event.customerKey !== undefined) {
    if (!validCustomerKey(event.customerKey) || event.orderNo !== undefined) return invalid('客户标识无效');
    key = event.customerKey;
  } else {
    const orderNo = typeof event.orderNo === 'string' ? event.orderNo.trim() : '';
    if (!orderNo || orderNo.length > 128) return invalid('订单号无效');
    const { data } = await db.collection('wholesale_orders')
      .where({ orderNo: orderNumber(db.command, orderNo) }).field({ _openid: true }).limit(2).get();
    const openid = data[0]?._openid;
    if (data.length !== 1 || typeof openid !== 'string' || !openid.trim()) {
      return notFound('该订单无法确认微信客户身份');
    }
    key = customerKey(openid);
    matchedOrderNo = orderNo;
  }

  const apply = async (tx) => {
    const collection = tx.collection(rolesCollection);
    const tokenDoc = tokenId && collection.doc(tokenId);
    const token = tokenDoc && await readOptionalDocument(tokenDoc);
    if (tokenId && (!token || token.usedAt || !Number.isSafeInteger(token.expiresAt) || token.expiresAt <= Date.now() || !validCustomerKey(token.customerKey))) {
      return notFound('客户授权码已失效，请客户重新生成');
    }
    const targetKey = token ? token.customerKey : key;
    const ref = collection.doc(targetKey);
    const grant = await readOptionalDocument(ref);
    const existingLabel = typeof grant?.label === 'string' ? grant.label : '';
    const existingOrderNo = typeof grant?.lastOrderNo === 'string' ? grant.lastOrderNo : '';
    const existingUpdatedAt = Number.isSafeInteger(grant?.updatedAt) ? grant.updatedAt : null;
    if (saving) {
      if (event.expectedUpdatedAt !== undefined && event.expectedUpdatedAt !== existingUpdatedAt) {
        return { code: 'CONFLICT', message: '该客户定价信息已被其他页面修改，请刷新后重试' };
      }
      if (customRole(event.role) && !(await listRoles(tx)).some(({ id }) => id === event.role)) {
        return invalid('定价角色不存在');
      }
      // Keep legacy grants readable, but never issue new legacy assignments.
      if (event.role !== retail && !customRole(event.role)) return invalid('请选择自定义角色或散客');
      const now = Date.now();
      const nextLabel = labelInput !== undefined ? labelInput : existingLabel;
      const nextOrderNo = matchedOrderNo || existingOrderNo;
      const record = {
        role: event.role,
        updatedBy: uid,
        updatedAt: now,
        ...(nextLabel ? { label: nextLabel } : {}),
        ...(nextOrderNo ? { lastOrderNo: nextOrderNo } : {}),
      };
      await ref.set(record);
      if (tokenDoc) await tokenDoc.update({ usedAt: now });
      return ok({ role: event.role, label: nextLabel, lastOrderNo: nextOrderNo, customerKey: targetKey, updatedAt: now });
    }
    return ok({
      role: validRole(grant?.role) ? grant.role : retail,
      label: existingLabel,
      lastOrderNo: existingOrderNo,
      customerKey: targetKey,
      updatedAt: existingUpdatedAt,
      roles: await listRoles(tx),
    });
  };
  return saving ? db.runTransaction(apply) : apply(db);
}

module.exports = { customerPricing, listCustomerPricing, listCustomerDirectory, manageRoles, listRoles };
