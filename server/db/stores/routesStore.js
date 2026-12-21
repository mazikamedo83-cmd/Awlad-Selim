import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso } from '../../utils/errors.js';
import { isPgMode, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';

function mapPgRouteRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    description: r.description || '',
    status: r.status === 'inactive' ? 'inactive' : 'active',
    visibleOnRegistration: r.visible_on_registration !== false,
    representativeId: r.representative_id || undefined,
    representativeName: r.representative_name || '',
    createdByUserId: r.created_by_user_id || undefined,
    createdAt: isoTimestamp(r.created_at),
    updatedAt: isoTimestamp(r.updated_at || r.created_at),
  };
}

function mapPgRouteHistoryRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    customerId: r.customer_id,
    fromRouteId: r.from_route_id || undefined,
    fromRouteName: r.from_route_name || '',
    toRouteId: r.to_route_id || undefined,
    toRouteName: r.to_route_name || '',
    changedByUserId: r.changed_by_user_id || undefined,
    changedByName: r.changed_by_name || '',
    reason: r.reason || '',
    changedAt: isoTimestamp(r.changed_at),
  };
}

export async function listSalesRoutes(options = {}) {
  const { publicOnly = false, includeInactive = true } = options;
  if (await isPgMode()) {
    const pool = getPool();
    const clauses = [];
    if (publicOnly) {
      clauses.push(`status = 'active' AND visible_on_registration = TRUE`);
    } else if (!includeInactive) {
      clauses.push(`status = 'active'`);
    }
    const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const res = await pool.query(`SELECT * FROM sales_routes ${whereSql} ORDER BY name ASC, created_at ASC`);
    return res.rows.map(mapPgRouteRow);
  }
  const db = readJsonDatabase();
  const list = Array.isArray(db.salesRoutes) ? db.salesRoutes : [];
  return list
    .filter((r) => {
      if (!r) return false;
      if (publicOnly) return r.status === 'active' && r.visibleOnRegistration !== false;
      if (!includeInactive) return r.status === 'active';
      return true;
    })
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'));
}

export async function getSalesRouteById(routeId) {
  const cleanId = String(routeId || '').trim();
  if (!cleanId) return null;
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(`SELECT * FROM sales_routes WHERE id = $1 LIMIT 1`, [cleanId]);
    return mapPgRouteRow(res.rows[0]);
  }
  const db = readJsonDatabase();
  return (db.salesRoutes || []).find((r) => r && r.id === cleanId) || null;
}

export async function createSalesRoute(payload = {}, actor = null) {
  const name = String(payload.name || '').trim();
  if (name.length < 2) {
    throw new AppError(400, 'يرجى إدخال اسم خط السير (حرفين على الأقل)', 'ROUTE_NAME_REQUIRED');
  }
  const description = String(payload.description || '').trim().slice(0, 500);
  const status = payload.status === 'inactive' ? 'inactive' : 'active';
  const visibleOnRegistration = payload.visibleOnRegistration !== false;
  const representativeId = payload.representativeId ? String(payload.representativeId).trim() : null;
  const now = nowIso();
  const routeId = generateServerId('RTE');
  const actorName = String(actor?.fullName || actor?.username || 'النظام');

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const dup = await client.query(`SELECT id FROM sales_routes WHERE LOWER(name) = LOWER($1) LIMIT 1`, [name]);
      if (dup.rows[0]) {
        throw new AppError(409, 'يوجد خط سير مسجل بهذا الاسم بالفعل', 'DUPLICATE_ROUTE_NAME');
      }
      let repName = '';
      if (representativeId) {
        const repRes = await client.query(`SELECT id, name FROM representatives WHERE id = $1 LIMIT 1`, [representativeId]);
        if (!repRes.rows[0]) throw new AppError(404, 'المندوب المحدد غير موجود', 'REPRESENTATIVE_NOT_FOUND');
        repName = repRes.rows[0].name || '';
      }
      const res = await client.query(
        `INSERT INTO sales_routes (id, name, description, status, visible_on_registration, representative_id, representative_name, created_by_user_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)
         RETURNING *`,
        [routeId, name, description, status, visibleOnRegistration, representativeId, repName, actor?.id || null, now]
      );
      const created = mapPgRouteRow(res.rows[0]);
      await recordAuditLog({
        userId: actor?.id || null,
        userName: actorName,
        action: `إنشاء خط سير جديد (${name})`,
        module: 'خطوط السير',
        recordId: routeId,
        newValues: created,
        client,
      });
      return created;
    });
  }

  const created = await withJsonTransaction(async (db) => {
    db.salesRoutes = Array.isArray(db.salesRoutes) ? db.salesRoutes : [];
    const dup = db.salesRoutes.find((r) => r && String(r.name || '').trim().toLowerCase() === name.toLowerCase());
    if (dup) throw new AppError(409, 'يوجد خط سير مسجل بهذا الاسم بالفعل', 'DUPLICATE_ROUTE_NAME');
    let repName = '';
    if (representativeId) {
      const rep = (db.representatives || []).find((r) => r.id === representativeId);
      if (!rep) throw new AppError(404, 'المندوب المحدد غير موجود', 'REPRESENTATIVE_NOT_FOUND');
      repName = rep.name || '';
    }
    const route = {
      id: routeId,
      name,
      description,
      status,
      visibleOnRegistration,
      representativeId: representativeId || undefined,
      representativeName: repName,
      createdByUserId: actor?.id || undefined,
      createdAt: now,
      updatedAt: now,
    };
    db.salesRoutes.push(route);
    return route;
  });

  await recordAuditLog({
    userId: actor?.id || null,
    userName: actorName,
    action: `إنشاء خط سير جديد (${name})`,
    module: 'خطوط السير',
    recordId: routeId,
    newValues: created,
  });
  return created;
}

export async function updateSalesRoute(routeId, payload = {}, actor = null) {
  const cleanId = String(routeId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف خط السير غير صالح', 'INVALID_ROUTE_ID');
  const now = nowIso();
  const actorName = String(actor?.fullName || actor?.username || 'النظام');

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const curRes = await client.query(`SELECT * FROM sales_routes WHERE id = $1 FOR UPDATE`, [cleanId]);
      const cur = curRes.rows[0];
      if (!cur) throw new AppError(404, 'خط السير غير موجود', 'ROUTE_NOT_FOUND');

      const nextName = payload.name !== undefined ? String(payload.name || '').trim() : cur.name;
      if (nextName.length < 2) {
        throw new AppError(400, 'يرجى إدخال اسم خط السير (حرفين على الأقل)', 'ROUTE_NAME_REQUIRED');
      }
      if (nextName.toLowerCase() !== String(cur.name || '').trim().toLowerCase()) {
        const dup = await client.query(
          `SELECT id FROM sales_routes WHERE LOWER(name) = LOWER($1) AND id <> $2 LIMIT 1`,
          [nextName, cleanId]
        );
        if (dup.rows[0]) throw new AppError(409, 'يوجد خط سير آخر بهذا الاسم', 'DUPLICATE_ROUTE_NAME');
      }
      const nextDesc = payload.description !== undefined ? String(payload.description || '').trim().slice(0, 500) : cur.description;
      const nextStatus = payload.status !== undefined ? (payload.status === 'inactive' ? 'inactive' : 'active') : cur.status;
      const nextVis = payload.visibleOnRegistration !== undefined ? Boolean(payload.visibleOnRegistration) : Boolean(cur.visible_on_registration);
      let nextRepId = cur.representative_id || null;
      let nextRepName = cur.representative_name || '';
      if (payload.representativeId !== undefined) {
        nextRepId = payload.representativeId ? String(payload.representativeId).trim() : null;
        if (nextRepId) {
          const repRes = await client.query(`SELECT id, name FROM representatives WHERE id = $1 LIMIT 1`, [nextRepId]);
          if (!repRes.rows[0]) throw new AppError(404, 'المندوب المحدد غير موجود', 'REPRESENTATIVE_NOT_FOUND');
          nextRepName = repRes.rows[0].name || '';
        } else {
          nextRepName = '';
        }
      }

      const updRes = await client.query(
        `UPDATE sales_routes
         SET name = $1, description = $2, status = $3, visible_on_registration = $4, representative_id = $5, representative_name = $6, updated_at = $7
         WHERE id = $8
         RETURNING *`,
        [nextName, nextDesc, nextStatus, nextVis, nextRepId, nextRepName, now, cleanId]
      );
      const oldMapped = mapPgRouteRow(cur);
      const newMapped = mapPgRouteRow(updRes.rows[0]);
      await recordAuditLog({
        userId: actor?.id || null,
        userName: actorName,
        action: `تحديث خط السير (${nextName})`,
        module: 'خطوط السير',
        recordId: cleanId,
        oldValues: oldMapped,
        newValues: newMapped,
        client,
      });
      return newMapped;
    });
  }

  let oldSnap = null;
  const updated = await withJsonTransaction(async (db) => {
    db.salesRoutes = Array.isArray(db.salesRoutes) ? db.salesRoutes : [];
    const cur = db.salesRoutes.find((r) => r && r.id === cleanId);
    if (!cur) throw new AppError(404, 'خط السير غير موجود', 'ROUTE_NOT_FOUND');
    oldSnap = { ...cur };

    const nextName = payload.name !== undefined ? String(payload.name || '').trim() : cur.name;
    if (nextName.length < 2) {
      throw new AppError(400, 'يرجى إدخال اسم خط السير (حرفين على الأقل)', 'ROUTE_NAME_REQUIRED');
    }
    const dup = db.salesRoutes.find((r) => r && r.id !== cleanId && String(r.name || '').trim().toLowerCase() === nextName.toLowerCase());
    if (dup) throw new AppError(409, 'يوجد خط سير آخر بهذا الاسم', 'DUPLICATE_ROUTE_NAME');

    cur.name = nextName;
    if (payload.description !== undefined) cur.description = String(payload.description || '').trim().slice(0, 500);
    if (payload.status !== undefined) cur.status = payload.status === 'inactive' ? 'inactive' : 'active';
    if (payload.visibleOnRegistration !== undefined) cur.visibleOnRegistration = Boolean(payload.visibleOnRegistration);
    if (payload.representativeId !== undefined) {
      const rid = payload.representativeId ? String(payload.representativeId).trim() : '';
      if (rid) {
        const rep = (db.representatives || []).find((r) => r.id === rid);
        if (!rep) throw new AppError(404, 'المندوب المحدد غير موجود', 'REPRESENTATIVE_NOT_FOUND');
        cur.representativeId = rid;
        cur.representativeName = rep.name || '';
      } else {
        cur.representativeId = undefined;
        cur.representativeName = '';
      }
    }
    cur.updatedAt = now;
    return { ...cur };
  });

  await recordAuditLog({
    userId: actor?.id || null,
    userName: actorName,
    action: `تحديث خط السير (${updated.name})`,
    module: 'خطوط السير',
    recordId: cleanId,
    oldValues: oldSnap,
    newValues: updated,
  });
  return updated;
}

export async function assignCustomerToRoute(customerId, routeId, actor = null, reason = '') {
  const cleanCustomerId = String(customerId || '').trim();
  const cleanRouteId = routeId ? String(routeId).trim() : null;
  if (!cleanCustomerId) throw new AppError(400, 'معرف العميل غير صالح', 'INVALID_CUSTOMER_ID');
  const now = nowIso();
  const actorName = String(actor?.fullName || actor?.username || 'النظام');
  const histId = generateServerId('CRH');
  const cleanReason = String(reason || '').trim().slice(0, 500) || (cleanRouteId ? 'اعتماد/نقل العميل إلى خط السير' : 'إيقاف إسناد خط السير');

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const custRes = await client.query(`SELECT * FROM customers WHERE id = $1 FOR UPDATE`, [cleanCustomerId]);
      const cust = custRes.rows[0];
      if (!cust) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');

      const fromRouteId = cust.sales_route_id || null;
      let fromRouteName = '';
      if (fromRouteId) {
        const fr = await client.query(`SELECT name FROM sales_routes WHERE id = $1 LIMIT 1`, [fromRouteId]);
        fromRouteName = fr.rows[0]?.name || '';
      }

      let toRouteName = '';
      let repIdForRoute = null;
      if (cleanRouteId) {
        const tr = await client.query(`SELECT id, name, status, representative_id FROM sales_routes WHERE id = $1 LIMIT 1`, [cleanRouteId]);
        if (!tr.rows[0]) throw new AppError(404, 'خط السير المحدد غير موجود', 'ROUTE_NOT_FOUND');
        toRouteName = tr.rows[0].name || '';
        repIdForRoute = tr.rows[0].representative_id || null;
      }

      await client.query(
        `UPDATE customers
         SET sales_route_id = $1,
             assigned_rep_id = COALESCE($2, assigned_rep_id),
             updated_at = $3
         WHERE id = $4`,
        [cleanRouteId, repIdForRoute, now, cleanCustomerId]
      );

      await client.query(
        `INSERT INTO customer_route_history (id, customer_id, from_route_id, from_route_name, to_route_id, to_route_name, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [histId, cleanCustomerId, fromRouteId, fromRouteName, cleanRouteId, toRouteName, actor?.id || null, actorName, cleanReason, now]
      );

      await recordAuditLog({
        userId: actor?.id || null,
        userName: actorName,
        action: `تغيير خط سير العميل (${cust.name}) إلى (${toRouteName || 'بدون خط'})`,
        module: 'خطوط السير',
        recordId: cleanCustomerId,
        oldValues: { salesRouteId: fromRouteId, salesRouteName: fromRouteName },
        newValues: { salesRouteId: cleanRouteId, salesRouteName: toRouteName },
        notes: cleanReason,
        client,
      });

      return {
        customerId: cleanCustomerId,
        salesRouteId: cleanRouteId || undefined,
        salesRouteName: toRouteName || undefined,
        historyId: histId,
        changedAt: now,
      };
    });
  }

  let result = null;
  await withJsonTransaction(async (db) => {
    db.salesRoutes = Array.isArray(db.salesRoutes) ? db.salesRoutes : [];
    db.customerRouteHistory = Array.isArray(db.customerRouteHistory) ? db.customerRouteHistory : [];
    const cust = (db.customers || []).find((c) => c && c.id === cleanCustomerId);
    if (!cust) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');

    const fromRouteId = cust.salesRouteId || null;
    const fromRoute = fromRouteId ? db.salesRoutes.find((r) => r && r.id === fromRouteId) : null;
    const toRoute = cleanRouteId ? db.salesRoutes.find((r) => r && r.id === cleanRouteId) : null;
    if (cleanRouteId && !toRoute) throw new AppError(404, 'خط السير المحدد غير موجود', 'ROUTE_NOT_FOUND');

    cust.salesRouteId = cleanRouteId || undefined;
    if (toRoute?.representativeId) {
      cust.assignedRepId = toRoute.representativeId;
    }
    cust.updatedAt = now;

    const histEntry = {
      id: histId,
      customerId: cleanCustomerId,
      fromRouteId: fromRouteId || undefined,
      fromRouteName: fromRoute?.name || '',
      toRouteId: cleanRouteId || undefined,
      toRouteName: toRoute?.name || '',
      changedByUserId: actor?.id || undefined,
      changedByName: actorName,
      reason: cleanReason,
      changedAt: now,
    };
    db.customerRouteHistory.push(histEntry);
    result = {
      customerId: cleanCustomerId,
      salesRouteId: cleanRouteId || undefined,
      salesRouteName: toRoute?.name || undefined,
      historyId: histId,
      changedAt: now,
      fromRouteId: fromRouteId || undefined,
      fromRouteName: fromRoute?.name || '',
    };
  });

  await recordAuditLog({
    userId: actor?.id || null,
    userName: actorName,
    action: `تغيير خط سير العميل (${cleanCustomerId}) إلى (${result.salesRouteName || 'بدون خط'})`,
    module: 'خطوط السير',
    recordId: cleanCustomerId,
    oldValues: { salesRouteId: result.fromRouteId || null, salesRouteName: result.fromRouteName || '' },
    newValues: { salesRouteId: result.salesRouteId || null, salesRouteName: result.salesRouteName || '' },
    notes: cleanReason,
  });

  return result;
}

export async function listCustomerRouteHistory(customerId) {
  const cleanId = String(customerId || '').trim();
  if (!cleanId) return [];
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT * FROM customer_route_history WHERE customer_id = $1 ORDER BY changed_at DESC`,
      [cleanId]
    );
    return res.rows.map(mapPgRouteHistoryRow);
  }
  const db = readJsonDatabase();
  return (db.customerRouteHistory || [])
    .filter((h) => h && h.customerId === cleanId)
    .sort((a, b) => String(b.changedAt || '').localeCompare(String(a.changedAt || '')));
}

/**
 * Returns route isolation context for a representative.
 * - `active`: true whenever ANY sales route exists in the system (fail-closed!).
 * - `allowedRouteIds`: Set of active sales route IDs assigned to this representative.
 */
export async function getRepRouteScope(repProfile) {
  const allRoutes = await listSalesRoutes({ includeInactive: true });
  if (allRoutes.length === 0) {
    return { active: false, allowedRouteIds: new Set() };
  }
  const repId = repProfile?.id ? String(repProfile.id) : '';
  const allowedRouteIds = new Set(
    allRoutes
      .filter((r) => r.status === 'active' && repId && r.representativeId === repId)
      .map((r) => r.id)
  );
  return { active: true, allowedRouteIds };
}

export function canRepAccessCustomerByRoute(customer, scope) {
  if (!customer) return false;
  if (!scope || !scope.active) {
    // If customer explicitly belongs to a route even with empty scope list, deny
    return !customer.salesRouteId;
  }
  if (customer.accountStatus && customer.accountStatus !== 'active') return false;
  return Boolean(customer.salesRouteId && scope.allowedRouteIds.has(customer.salesRouteId));
}

export async function assertRepCanAccessCustomer(customer, actor, repProfile = null) {
  if (!actor || actor.role !== 'representative') return true;
  const scope = await getRepRouteScope(repProfile);
  if (!canRepAccessCustomerByRoute(customer, scope)) {
    throw new AppError(
      403,
      'غير مصرح لك بالوصول إلى بيانات عميل خارج خط السير المسند إليك',
      'FORBIDDEN_CUSTOMER_ROUTE'
    );
  }
  return true;
}
