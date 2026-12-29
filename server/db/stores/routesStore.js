import { getPool, withTransaction } from '../postgres.js';
import { readJsonDatabase, withJsonTransaction } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import { AppError, nowIso } from '../../utils/errors.js';
import { isPgMode, isoTimestamp } from './mode.js';
import { recordAuditLog } from './authStore.js';
import {
  GEO_GOVERNORATES,
  GEO_CITIES,
  GEO_NEIGHBORHOODS,
  findStaticGovernorate,
  findStaticCity,
  findStaticNeighborhood,
  makeCustomNeighborhoodId,
} from '../../utils/egyptLocations.js';

function normalizeIdList(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const val = typeof item === 'string' ? item.trim() : (typeof item?.id === 'string' ? item.id.trim() : '');
    if (!val || val.length > 64 || seen.has(val)) continue;
    seen.add(val);
    out.push(val);
  }
  return out;
}

function mapPgRouteRow(r, neighborhoods = [], customerCount = 0) {
  if (!r) return null;
  const nbs = Array.isArray(neighborhoods) ? neighborhoods : [];
  return {
    id: r.id,
    name: r.name,
    description: r.description || '',
    status: r.status === 'inactive' ? 'inactive' : 'active',
    visibleOnRegistration: r.visible_on_registration !== false,
    representativeId: r.representative_id || undefined,
    representativeName: r.representative_name || '',
    governorateId: r.governorate_id || undefined,
    governorateName: r.governorate_name || '',
    cityId: r.city_id || undefined,
    cityName: r.city_name || '',
    neighborhoods: nbs,
    neighborhoodIds: nbs.map((n) => n.id),
    neighborhoodCount: nbs.length,
    customerCount: Number(customerCount || 0),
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

function ensureJsonGeoCollections(db) {
  if (!Array.isArray(db.salesRoutes)) db.salesRoutes = [];
  if (!Array.isArray(db.salesRouteNeighborhoods)) db.salesRouteNeighborhoods = [];
  if (!Array.isArray(db.customNeighborhoods)) db.customNeighborhoods = [];
  if (!Array.isArray(db.customerRouteHistory)) db.customerRouteHistory = [];
}

function enrichJsonRoute(route, db) {
  const bindings = (db.salesRouteNeighborhoods || []).filter((b) => b && b.routeId === route.id);
  const custCount = (db.customers || []).filter((c) => c && c.salesRouteId === route.id).length;
  const nbs = bindings.map((b) => ({
    id: b.neighborhoodId,
    name: b.neighborhoodName || findStaticNeighborhood(b.neighborhoodId, b.cityId)?.name || b.neighborhoodId,
    cityId: b.cityId,
    governorateId: b.governorateId,
    isActiveBinding: b.isActiveBinding !== false,
  }));
  return {
    ...route,
    governorateId: route.governorateId || undefined,
    governorateName: route.governorateName || '',
    cityId: route.cityId || undefined,
    cityName: route.cityName || '',
    neighborhoods: nbs,
    neighborhoodIds: nbs.map((n) => n.id),
    neighborhoodCount: nbs.length,
    customerCount: custCount,
  };
}

// =============================================================================
// Geographic Hierarchy (Governorate -> City -> Neighborhood)
// =============================================================================

export async function listGeoGovernorates() {
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT id, code, name, sort_order FROM geo_governorates WHERE is_active = TRUE ORDER BY sort_order ASC, name ASC`
    );
    if (res.rows.length > 0) {
      return res.rows.map((r) => ({ id: r.id, code: r.code || r.id, name: r.name, sortOrder: Number(r.sort_order || 0) }));
    }
  }
  return GEO_GOVERNORATES.map((g) => ({ id: g.id, code: g.code, name: g.name, sortOrder: g.sortOrder }));
}

export async function listGeoCities(governorateIdOrName) {
  const cleanGov = String(governorateIdOrName || '').trim();
  if (!cleanGov) return [];
  if (await isPgMode()) {
    const pool = getPool();
    const gRes = await pool.query(
      `SELECT id, name FROM geo_governorates WHERE id = $1 OR code = $2 OR name = $1 LIMIT 1`,
      [cleanGov, cleanGov.toLowerCase()]
    );
    const govId = gRes.rows[0]?.id || findStaticGovernorate(cleanGov)?.id;
    if (!govId) return [];
    const res = await pool.query(
      `SELECT id, governorate_id, name FROM geo_cities WHERE governorate_id = $1 AND is_active = TRUE ORDER BY name ASC`,
      [govId]
    );
    return res.rows.map((r) => {
      const catalogCity = findStaticCity(r.id);
      return {
        id: r.id,
        governorateId: r.governorate_id,
        name: r.name,
        ...(catalogCity?.displayName ? { displayName: catalogCity.displayName } : {}),
      };
    });
  }
  const gov = findStaticGovernorate(cleanGov);
  if (!gov) return [];
  return GEO_CITIES.filter((c) => c.governorateId === gov.id);
}

export async function listGeoNeighborhoods(cityIdOrName, governorateIdOrName = '', options = {}) {
  const { includeRouteInfo = false } = options;
  const cleanCity = String(cityIdOrName || '').trim();
  if (!cleanCity) return [];

  if (await isPgMode()) {
    const pool = getPool();
    let govId = '';
    if (governorateIdOrName) {
      const cleanGov = String(governorateIdOrName).trim();
      const gRes = await pool.query(
        `SELECT id FROM geo_governorates WHERE id = $1 OR code = $2 OR name = $1`,
        [cleanGov, cleanGov.toLowerCase()]
      );
      const staticGov = findStaticGovernorate(cleanGov);
      govId = gRes.rows.length === 1
        ? gRes.rows[0].id
        : (gRes.rows.length === 0 ? staticGov?.id || '' : '');
      if (!govId) return [];
    }
    const cRes = govId
      ? await pool.query(
          `SELECT id, governorate_id FROM geo_cities WHERE (id = $1 OR name = $1) AND governorate_id = $2`,
          [cleanCity, govId]
        )
      : await pool.query(`SELECT id, governorate_id FROM geo_cities WHERE id = $1 OR name = $1`, [cleanCity]);
    // Names are labels, not identifiers. Never choose an arbitrary city when
    // legacy/source catalog entries share the same display name.
    const resolvedCity = cRes.rows.length === 1 ? cRes.rows[0] : null;
    if (!resolvedCity) return [];

    const nRes = await pool.query(
      `SELECT id, city_id, governorate_id, name, is_custom, latitude, longitude
       FROM geo_neighborhoods
       WHERE city_id = $1 AND is_active = TRUE
       ORDER BY name ASC`,
      [resolvedCity.id]
    );

    const bRes = await pool.query(
      `SELECT srn.neighborhood_id, srn.route_id, sr.name AS route_name, sr.status AS route_status
       FROM sales_route_neighborhoods srn
       JOIN sales_routes sr ON sr.id = srn.route_id
       WHERE srn.city_id = $1 AND srn.is_active_binding = TRUE AND sr.status = 'active'`,
      [resolvedCity.id]
    );
    const bindingMap = new Map();
    for (const b of bRes.rows) {
      bindingMap.set(b.neighborhood_id, { routeId: b.route_id, routeName: b.route_name });
    }

    return nRes.rows.map((r) => {
      const b = bindingMap.get(r.id);
      return {
        id: r.id,
        cityId: r.city_id,
        governorateId: r.governorate_id,
        name: r.name,
        isCustom: Boolean(r.is_custom),
        latitude: r.latitude == null ? undefined : Number(r.latitude),
        longitude: r.longitude == null ? undefined : Number(r.longitude),
        hasAssignedRoute: Boolean(b),
        ...(includeRouteInfo
          ? { boundRouteId: b?.routeId || null, boundRouteName: b?.routeName || null }
          : {}),
      };
    });
  }

  const db = readJsonDatabase();
  const gov = governorateIdOrName ? findStaticGovernorate(governorateIdOrName) : null;
  const city = findStaticCity(cleanCity, gov?.id || '');
  if (!city) return [];
  const base = GEO_NEIGHBORHOODS.filter((n) => n.cityId === city.id);
  const custom = (db.customNeighborhoods || []).filter((n) => n && n.cityId === city.id && n.isActive !== false);
  const merged = [...base, ...custom.filter((cn) => !base.some((bn) => bn.id === cn.id))];
  const activeRouteIds = new Set((db.salesRoutes || []).filter((r) => r && r.status === 'active').map((r) => r.id));
  const routeNameById = new Map((db.salesRoutes || []).map((r) => [r.id, r.name]));
  const bindingMap = new Map();
  for (const b of db.salesRouteNeighborhoods || []) {
    if (b && b.cityId === city.id && b.isActiveBinding !== false && activeRouteIds.has(b.routeId)) {
      bindingMap.set(b.neighborhoodId, { routeId: b.routeId, routeName: routeNameById.get(b.routeId) || '' });
    }
  }
  return merged
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'ar'))
    .map((n) => {
      const b = bindingMap.get(n.id);
      return {
        id: n.id,
        cityId: n.cityId,
        governorateId: n.governorateId,
        name: n.name,
        isCustom: Boolean(n.isCustom),
        latitude: n.latitude == null ? undefined : Number(n.latitude),
        longitude: n.longitude == null ? undefined : Number(n.longitude),
        hasAssignedRoute: Boolean(b),
        ...(includeRouteInfo
          ? { boundRouteId: b?.routeId || null, boundRouteName: b?.routeName || null }
          : {}),
      };
    });
}


export async function updateCustomNeighborhoodCoordinates(neighborhoodId, payload = {}, actor = null) {
  const cleanId = String(neighborhoodId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف الحي غير صالح', 'INVALID_NEIGHBORHOOD_ID');
  const latitude = payload.latitude == null || payload.latitude === '' ? null : Number(payload.latitude);
  const longitude = payload.longitude == null || payload.longitude === '' ? null : Number(payload.longitude);
  if ((latitude == null) !== (longitude == null) ||
      (latitude != null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) ||
      (longitude != null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) ||
      (latitude != null && Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001)) {
    throw new AppError(400, 'إحداثيات الحي غير صحيحة؛ أدخل خط العرض والطول معًا', 'INVALID_NEIGHBORHOOD_COORDINATES');
  }

  let updated;
  if (await isPgMode()) {
    updated = await withTransaction(async (client) => {
      const result = await client.query(
        `UPDATE geo_neighborhoods
         SET latitude = $2, longitude = $3
         WHERE id = $1 AND is_custom = TRUE AND is_active = TRUE
         RETURNING id, city_id, governorate_id, name, is_custom, latitude, longitude`,
        [cleanId, latitude, longitude]
      );
      if (!result.rows[0]) {
        const exists = await client.query('SELECT id FROM geo_neighborhoods WHERE id = $1 LIMIT 1', [cleanId]);
        if (exists.rows[0]) throw new AppError(400, 'يمكن تعديل إحداثيات الأحياء المضافة يدويًا فقط', 'NEIGHBORHOOD_NOT_CUSTOM');
        throw new AppError(404, 'الحي غير موجود', 'NEIGHBORHOOD_NOT_FOUND');
      }
      const row = result.rows[0];
      return {
        id: row.id, cityId: row.city_id, governorateId: row.governorate_id,
        name: row.name, isCustom: Boolean(row.is_custom),
        latitude: row.latitude == null ? undefined : Number(row.latitude),
        longitude: row.longitude == null ? undefined : Number(row.longitude),
      };
    });
  } else {
    updated = await withJsonTransaction(async (db) => {
      ensureJsonGeoCollections(db);
      const row = db.customNeighborhoods.find((item) => item && item.id === cleanId && item.isActive !== false);
      if (!row) {
        const exists = GEO_NEIGHBORHOODS.some((item) => item.id === cleanId);
        if (exists) throw new AppError(400, 'يمكن تعديل إحداثيات الأحياء المضافة يدويًا فقط', 'NEIGHBORHOOD_NOT_CUSTOM');
        throw new AppError(404, 'الحي غير موجود', 'NEIGHBORHOOD_NOT_FOUND');
      }
      row.latitude = latitude === null ? undefined : latitude;
      row.longitude = longitude === null ? undefined : longitude;
      return { ...row };
    });
  }

  await recordAuditLog({
    userId: actor?.id || null,
    userName: String(actor?.fullName || actor?.username || 'النظام'),
    action: `تحديث إحداثيات الحي اليدوي (${updated.name})`,
    module: 'خطوط السير',
    recordId: cleanId,
  }).catch(() => {});
  return updated;
}

export async function createCustomNeighborhood(payload = {}, actor = null) {
  const name = String(payload.name || '').trim().slice(0, 120);
  const cityId = String(payload.cityId || '').trim();
  const governorateId = String(payload.governorateId || '').trim();
  if (name.length < 2) {
    throw new AppError(400, 'يرجى إدخال اسم الحي أو المنطقة (حرفين على الأقل)', 'NEIGHBORHOOD_NAME_REQUIRED');
  }
  if (!cityId) {
    throw new AppError(400, 'يرجى اختيار المدينة أو المركز أولًا', 'CITY_REQUIRED');
  }

  if (await isPgMode()) {
    const pool = getPool();
    const cRes = await pool.query(`SELECT id, governorate_id, name FROM geo_cities WHERE id = $1 LIMIT 1`, [cityId]);
    const cityRow = cRes.rows[0];
    if (!cityRow) throw new AppError(404, 'المدينة المحددة غير موجودة', 'CITY_NOT_FOUND');
    if (governorateId && governorateId !== cityRow.governorate_id) {
      throw new AppError(400, 'المحافظة المحددة لا تتبع المدينة المختارة', 'CITY_GOVERNORATE_MISMATCH');
    }
    const resolvedGovId = cityRow.governorate_id;
    const dupRes = await pool.query(
      `SELECT id, name FROM geo_neighborhoods WHERE city_id = $1 AND LOWER(name) = LOWER($2) LIMIT 1`,
      [cityRow.id, name]
    );
    if (dupRes.rows[0]) {
      const existing = await pool.query(
        `SELECT is_custom, latitude, longitude FROM geo_neighborhoods WHERE id = $1 LIMIT 1`,
        [dupRes.rows[0].id]
      );
      const row = existing.rows[0] || {};
      return {
        id: dupRes.rows[0].id,
        cityId: cityRow.id,
        governorateId: resolvedGovId,
        name: dupRes.rows[0].name,
        isCustom: Boolean(row.is_custom),
        latitude: row.latitude == null ? undefined : Number(row.latitude),
        longitude: row.longitude == null ? undefined : Number(row.longitude),
        alreadyExists: true,
      };
    }
    const latitude = payload.latitude == null || payload.latitude === '' ? null : Number(payload.latitude);
    const longitude = payload.longitude == null || payload.longitude === '' ? null : Number(payload.longitude);
    if ((latitude == null) !== (longitude == null) ||
        (latitude != null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) ||
        (longitude != null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) ||
        (latitude != null && Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001)) {
      throw new AppError(400, 'إحداثيات الحي غير صحيحة؛ أدخل خط العرض والطول معًا', 'INVALID_NEIGHBORHOOD_COORDINATES');
    }
    const nbId = makeCustomNeighborhoodId(cityRow.id, name);
    const now = nowIso();
    await pool.query(
      `INSERT INTO geo_neighborhoods (id, city_id, governorate_id, name, is_custom, is_active, created_at, latitude, longitude)
       VALUES ($1,$2,$3,$4,TRUE,TRUE,$5,$6,$7)
       ON CONFLICT (id) DO NOTHING`,
      [nbId, cityRow.id, resolvedGovId, name, now, latitude, longitude]
    );
    await recordAuditLog({
      userId: actor?.id || null,
      userName: String(actor?.fullName || actor?.username || 'النظام'),
      action: `إضافة حي/منطقة جديدة (${name}) في (${cityRow.name})`,
      module: 'خطوط السير',
      recordId: nbId,
    }).catch(() => {});
    return { id: nbId, cityId: cityRow.id, governorateId: resolvedGovId, name, isCustom: true, latitude: latitude ?? undefined, longitude: longitude ?? undefined, hasAssignedRoute: false };
  }

  return withJsonTransaction(async (db) => {
    ensureJsonGeoCollections(db);
    const city = findStaticCity(cityId, governorateId || '');
    if (!city) throw new AppError(404, 'المدينة المحددة غير موجودة', 'CITY_NOT_FOUND');
    const existingStatic = GEO_NEIGHBORHOODS.find(
      (n) => n.cityId === city.id && n.name.trim().toLowerCase() === name.toLowerCase()
    );
    if (existingStatic) return { ...existingStatic, alreadyExists: true };
    const existingCustom = db.customNeighborhoods.find(
      (n) => n && n.cityId === city.id && String(n.name || '').trim().toLowerCase() === name.toLowerCase()
    );
    if (existingCustom) return { ...existingCustom, alreadyExists: true };
    const nbId = makeCustomNeighborhoodId(city.id, name);
    const latitude = payload.latitude == null || payload.latitude === '' ? undefined : Number(payload.latitude);
    const longitude = payload.longitude == null || payload.longitude === '' ? undefined : Number(payload.longitude);
    if ((latitude == null) !== (longitude == null) ||
        (latitude != null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) ||
        (longitude != null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) ||
        (latitude != null && Math.abs(latitude) < 0.0001 && Math.abs(longitude) < 0.0001)) {
      throw new AppError(400, 'إحداثيات الحي غير صحيحة؛ أدخل خط العرض والطول معًا', 'INVALID_NEIGHBORHOOD_COORDINATES');
    }
    const nb = { id: nbId, cityId: city.id, governorateId: city.governorateId, name, latitude, longitude, isCustom: true, isActive: true, createdAt: nowIso() };
    db.customNeighborhoods.push(nb);
    return { ...nb, hasAssignedRoute: false };
  });
}

/**
 * Resolves governorate/city/neighborhood IDs & canonical names strictly from DB (or static catalog).
 */
export async function resolveGeoSelectionIds({
  governorateId = '',
  governorate = '',
  cityId = '',
  city = '',
  neighborhoodId = '',
  neighborhood = '',
  area = '',
} = {}, client = null, dbOverride = null) {
  const rawGovId = String(governorateId || '').trim();
  const rawGov = String(governorate || '').trim();
  const rawCityId = String(cityId || '').trim();
  const rawCity = String(city || '').trim();
  const rawNbId = String(neighborhoodId || '').trim();
  const rawNb = String(neighborhood || area || '').trim();

  if (client || (!dbOverride && (await isPgMode()))) {
    const q = client || getPool();
    let govRow = null;
    if (rawGovId) {
      govRow = (await q.query(`SELECT id, name FROM geo_governorates WHERE id = $1 OR code = $2 LIMIT 1`, [rawGovId, rawGovId.toLowerCase()])).rows[0] || null;
    }
    if (!govRow && rawGov) {
      govRow = (await q.query(`SELECT id, name FROM geo_governorates WHERE name = $1 OR id = $1 OR code = $2 LIMIT 1`, [rawGov, rawGov.toLowerCase()])).rows[0] || null;
    }

    let cityRow = null;
    if (rawCityId) {
      cityRow = (await q.query(`SELECT id, governorate_id, name FROM geo_cities WHERE id = $1 LIMIT 1`, [rawCityId])).rows[0] || null;
      if (cityRow && govRow && cityRow.governorate_id !== govRow.id) {
        cityRow = null;
      }
      if (cityRow && !govRow) {
        govRow = (await q.query(`SELECT id, name FROM geo_governorates WHERE id = $1 LIMIT 1`, [cityRow.governorate_id])).rows[0] || null;
      }
    }
    if (!cityRow && rawCity && govRow) {
      const cityMatches = (await q.query(
        `SELECT id, governorate_id, name FROM geo_cities WHERE governorate_id = $1 AND name = $2`,
        [govRow.id, rawCity]
      )).rows;
      cityRow = cityMatches.length === 1 ? cityMatches[0] : null;
    }

    let nbRow = null;
    if (rawNbId) {
      nbRow = (await q.query(`SELECT id, city_id, governorate_id, name FROM geo_neighborhoods WHERE id = $1 LIMIT 1`, [rawNbId])).rows[0] || null;
      if (nbRow && cityRow && nbRow.city_id !== cityRow.id) {
        nbRow = null;
      }
      if (nbRow && !cityRow) {
        cityRow = (await q.query(`SELECT id, governorate_id, name FROM geo_cities WHERE id = $1 LIMIT 1`, [nbRow.city_id])).rows[0] || null;
      }
      if (nbRow && !govRow) {
        govRow = (await q.query(`SELECT id, name FROM geo_governorates WHERE id = $1 LIMIT 1`, [nbRow.governorate_id])).rows[0] || null;
      }
    }
    if (!nbRow && rawNb && cityRow) {
      const neighborhoodMatches = (await q.query(
        `SELECT id, city_id, governorate_id, name FROM geo_neighborhoods WHERE city_id = $1 AND name = $2`,
        [cityRow.id, rawNb]
      )).rows;
      nbRow = neighborhoodMatches.length === 1 ? neighborhoodMatches[0] : null;
    }

    // Validate the complete parent chain even when the caller omitted one
    // of the IDs. A valid neighborhood ID must never override a conflicting
    // governorate or city selection.
    if (cityRow && govRow && cityRow.governorate_id !== govRow.id) {
      cityRow = null;
      nbRow = null;
    }
    if (nbRow && cityRow && nbRow.city_id !== cityRow.id) nbRow = null;
    if (nbRow && cityRow && nbRow.governorate_id !== cityRow.governorate_id) nbRow = null;
    if (nbRow && govRow && nbRow.governorate_id !== govRow.id) nbRow = null;

    return {
      governorateId: govRow?.id || null,
      governorateName: govRow?.name || rawGov || '',
      cityId: cityRow?.id || null,
      cityName: cityRow?.name || rawCity || '',
      neighborhoodId: nbRow?.id || null,
      neighborhoodName: nbRow?.name || rawNb || '',
    };
  }

  const db = dbOverride || readJsonDatabase();
  const gov = findStaticGovernorate(rawGovId || rawGov);
  let resolvedCity = findStaticCity(rawCityId || rawCity, gov?.id || '');
  const resolvedGov = gov || (resolvedCity ? findStaticGovernorate(resolvedCity.governorateId) : null);
  let resolvedNb = null;
  if (rawNbId) {
    resolvedNb =
      findStaticNeighborhood(rawNbId, resolvedCity?.id || '') ||
      (db.customNeighborhoods || []).find((n) => n && n.id === rawNbId && (!resolvedCity || n.cityId === resolvedCity.id)) ||
      null;
  } else if (rawNb && resolvedCity) {
    resolvedNb =
      findStaticNeighborhood(rawNb, resolvedCity.id) ||
      (db.customNeighborhoods || []).find((n) => n && n.cityId === resolvedCity.id && n.name === rawNb) ||
      null;
  }
  // Keep the JSON fallback's hierarchy checks equivalent to PostgreSQL.
  if (resolvedCity && resolvedGov && resolvedCity.governorateId !== resolvedGov.id) {
    resolvedCity = null;
    resolvedNb = null;
  }
  if (resolvedNb && resolvedCity && resolvedNb.cityId !== resolvedCity.id) resolvedNb = null;
  if (resolvedNb && resolvedGov && resolvedNb.governorateId !== resolvedGov.id) resolvedNb = null;

  return {
    governorateId: resolvedGov?.id || null,
    governorateName: resolvedGov?.name || rawGov || '',
    cityId: resolvedCity?.id || null,
    cityName: resolvedCity?.name || rawCity || '',
    neighborhoodId: resolvedNb?.id || null,
    neighborhoodName: resolvedNb?.name || rawNb || '',
  };
}

/**
 * Resolves the active sales route bound to a specific (governorateId, cityId, neighborhoodId).
 * Strictly ID-based — never guesses or matches route names by text.
 */
export async function resolveRouteByGeoIds({ governorateId, cityId, neighborhoodId } = {}, client = null, dbOverride = null) {
  const cleanGov = String(governorateId || '').trim();
  const cleanCity = String(cityId || '').trim();
  const cleanNb = String(neighborhoodId || '').trim();
  if (!cleanNb) {
    return { assigned: false, route: null, message: 'لم يتم تحديد خط سير لهذه المنطقة حاليًا' };
  }

  if (client || (!dbOverride && (await isPgMode()))) {
    const q = client || getPool();
    const params = [cleanNb];
    const extraClauses = [];
    if (cleanGov) {
      params.push(cleanGov);
      extraClauses.push(`srn.governorate_id = $${params.length}`);
    }
    if (cleanCity) {
      params.push(cleanCity);
      extraClauses.push(`srn.city_id = $${params.length}`);
    }
    const res = await q.query(
      `SELECT sr.id, sr.name, sr.description, sr.status, sr.representative_id, sr.representative_name,
              srn.governorate_id, srn.city_id, srn.neighborhood_id, srn.neighborhood_name
       FROM sales_route_neighborhoods srn
       JOIN sales_routes sr ON sr.id = srn.route_id
       WHERE srn.neighborhood_id = $1
         AND srn.is_active_binding = TRUE
         AND sr.status = 'active'
         ${extraClauses.length ? `AND ${extraClauses.join(' AND ')}` : ''}
       LIMIT 1`,
      params
    );
    const row = res.rows[0];
    if (!row) {
      return { assigned: false, route: null, message: 'لم يتم تحديد خط سير لهذه المنطقة حاليًا' };
    }
    return {
      assigned: true,
      route: {
        id: row.id,
        name: row.name,
        description: row.description || '',
        representativeId: row.representative_id || undefined,
        representativeName: row.representative_name || '',
        governorateId: row.governorate_id,
        cityId: row.city_id,
        neighborhoodId: row.neighborhood_id,
        neighborhoodName: row.neighborhood_name || '',
      },
      message: `خط السير: ${row.name}`,
    };
  }

  const db = dbOverride || readJsonDatabase();
  const binding = (db.salesRouteNeighborhoods || []).find(
    (b) =>
      b &&
      b.isActiveBinding !== false &&
      b.neighborhoodId === cleanNb &&
      (!cleanGov || b.governorateId === cleanGov) &&
      (!cleanCity || b.cityId === cleanCity)
  );
  if (!binding) {
    return { assigned: false, route: null, message: 'لم يتم تحديد خط سير لهذه المنطقة حاليًا' };
  }
  const route = (db.salesRoutes || []).find((r) => r && r.id === binding.routeId && r.status === 'active');
  if (!route) {
    return { assigned: false, route: null, message: 'لم يتم تحديد خط سير لهذه المنطقة حاليًا' };
  }
  return {
    assigned: true,
    route: {
      id: route.id,
      name: route.name,
      description: route.description || '',
      representativeId: route.representativeId || undefined,
      representativeName: route.representativeName || '',
      governorateId: binding.governorateId,
      cityId: binding.cityId,
      neighborhoodId: binding.neighborhoodId,
      neighborhoodName: binding.neighborhoodName || '',
    },
    message: `خط السير: ${route.name}`,
  };
}

// =============================================================================
// Unmapped Areas Summary (Admin Alert)
// =============================================================================

export async function listUnmappedCustomerAreas() {
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(
      `SELECT c.governorate_id, c.governorate, c.city_id, c.city, c.neighborhood_id, c.neighborhood_name, c.area,
              COUNT(*)::int AS customer_count
       FROM customers c
       WHERE (c.sales_route_id IS NULL OR c.sales_route_id = '')
         AND (
           COALESCE(c.neighborhood_id, '') <> ''
           OR COALESCE(c.area, '') <> ''
           OR COALESCE(c.city, '') <> ''
           OR COALESCE(c.governorate, '') <> ''
         )
       GROUP BY c.governorate_id, c.governorate, c.city_id, c.city, c.neighborhood_id, c.neighborhood_name, c.area
       ORDER BY customer_count DESC
       LIMIT 200`
    );
    return res.rows.map((r) => ({
      governorateId: r.governorate_id || null,
      governorateName: r.governorate || '',
      cityId: r.city_id || null,
      cityName: r.city || '',
      neighborhoodId: r.neighborhood_id || null,
      neighborhoodName: r.neighborhood_name || r.area || '',
      customerCount: Number(r.customer_count || 0),
    }));
  }

  const db = readJsonDatabase();
  const map = new Map();
  for (const c of db.customers || []) {
    if (!c || c.salesRouteId) continue;
    if (!c.neighborhoodId && !c.area && !c.city && !c.governorate) continue;
    const key = `${c.governorateId || c.governorate || ''}::${c.cityId || c.city || ''}::${c.neighborhoodId || c.neighborhoodName || c.area || ''}`;
    const prev = map.get(key) || {
      governorateId: c.governorateId || null,
      governorateName: c.governorate || '',
      cityId: c.cityId || null,
      cityName: c.city || '',
      neighborhoodId: c.neighborhoodId || null,
      neighborhoodName: c.neighborhoodName || c.area || '',
      customerCount: 0,
    };
    prev.customerCount += 1;
    map.set(key, prev);
  }
  return Array.from(map.values()).sort((a, b) => b.customerCount - a.customerCount);
}

// =============================================================================
// Sales Routes CRUD + Geo Bindings
// =============================================================================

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
    if (res.rows.length === 0) return [];

    const routeIds = res.rows.map((r) => r.id);
    const routeInSql = routeIds.map((_, i) => `$${i + 1}`).join(', ');
    const nbRes = await pool.query(
      `SELECT route_id, governorate_id, city_id, neighborhood_id, neighborhood_name, is_active_binding
       FROM sales_route_neighborhoods
       WHERE route_id IN (${routeInSql})`,
      routeIds
    );
    const cntRes = await pool.query(
      `SELECT sales_route_id, COUNT(*)::int AS c FROM customers WHERE sales_route_id IN (${routeInSql}) GROUP BY sales_route_id`,
      routeIds
    );
    const nbByRoute = new Map();
    for (const row of nbRes.rows) {
      if (!nbByRoute.has(row.route_id)) nbByRoute.set(row.route_id, []);
      nbByRoute.get(row.route_id).push({
        id: row.neighborhood_id,
        name: row.neighborhood_name || '',
        cityId: row.city_id,
        governorateId: row.governorate_id,
        isActiveBinding: Boolean(row.is_active_binding),
      });
    }
    const countByRoute = new Map(cntRes.rows.map((r) => [r.sales_route_id, Number(r.c || 0)]));
    return res.rows.map((r) => mapPgRouteRow(r, nbByRoute.get(r.id) || [], countByRoute.get(r.id) || 0));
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
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'))
    .map((r) => enrichJsonRoute(r, db));
}

export async function getSalesRouteById(routeId) {
  const cleanId = String(routeId || '').trim();
  if (!cleanId) return null;
  if (await isPgMode()) {
    const pool = getPool();
    const res = await pool.query(`SELECT * FROM sales_routes WHERE id = $1 LIMIT 1`, [cleanId]);
    if (!res.rows[0]) return null;
    const nbRes = await pool.query(
      `SELECT governorate_id, city_id, neighborhood_id, neighborhood_name, is_active_binding FROM sales_route_neighborhoods WHERE route_id = $1`,
      [cleanId]
    );
    const cntRes = await pool.query(`SELECT COUNT(*)::int AS c FROM customers WHERE sales_route_id = $1`, [cleanId]);
    const nbs = nbRes.rows.map((row) => ({
      id: row.neighborhood_id,
      name: row.neighborhood_name || '',
      cityId: row.city_id,
      governorateId: row.governorate_id,
      isActiveBinding: Boolean(row.is_active_binding),
    }));
    return mapPgRouteRow(res.rows[0], nbs, Number(cntRes.rows[0]?.c || 0));
  }
  const db = readJsonDatabase();
  const route = (db.salesRoutes || []).find((r) => r && r.id === cleanId) || null;
  return route ? enrichJsonRoute(route, db) : null;
}

async function syncNeighborhoodsToRoutePgTx(client, { routeId, routeName, routeStatus, representativeId, governorateId, cityId, neighborhoodIds, syncExistingCustomers, actor, actorName, now }) {
  const resolvedNbs = [];
  if (neighborhoodIds.length > 0) {
    if (!governorateId || !cityId) {
      throw new AppError(400, 'يجب اختيار المحافظة والمدينة قبل ربط الأحياء بخط السير', 'GEO_SCOPE_REQUIRED');
    }
    const nbInSql = neighborhoodIds.map((_, i) => `$${i + 1}`).join(', ');
    const nbRowsRes = await client.query(
      `SELECT id, name, city_id, governorate_id FROM geo_neighborhoods WHERE id IN (${nbInSql})`,
      neighborhoodIds
    );
    const nbMap = new Map(nbRowsRes.rows.map((r) => [r.id, r]));
    for (const nbId of neighborhoodIds) {
      const nbRow = nbMap.get(nbId);
      if (!nbRow) {
        throw new AppError(400, `الحي المحدد غير موجود (${nbId})`, 'NEIGHBORHOOD_NOT_FOUND');
      }
      if (nbRow.city_id !== cityId || nbRow.governorate_id !== governorateId) {
        throw new AppError(400, `الحي (${nbRow.name}) لا يتبع المدينة أو المحافظة المختارة`, 'NEIGHBORHOOD_CITY_MISMATCH');
      }
      resolvedNbs.push(nbRow);
    }

    // Strict conflict check against other ACTIVE routes
    if (routeStatus === 'active') {
      const confInSql = neighborhoodIds.map((_, i) => `$${i + 4}`).join(', ');
      const confRes = await client.query(
        `SELECT srn.neighborhood_id, srn.neighborhood_name, sr.id AS route_id, sr.name AS route_name
         FROM sales_route_neighborhoods srn
         JOIN sales_routes sr ON sr.id = srn.route_id
         WHERE srn.governorate_id = $1
           AND srn.city_id = $2
           AND srn.neighborhood_id IN (${confInSql})
           AND srn.is_active_binding = TRUE
           AND sr.status = 'active'
           AND sr.id <> $3`,
        [governorateId, cityId, routeId, ...neighborhoodIds]
      );
      if (confRes.rows.length > 0) {
        const c = confRes.rows[0];
        throw new AppError(
          409,
          `الحي (${c.neighborhood_name || c.neighborhood_id}) مرتبط بالفعل بخط سير نشط آخر (${c.route_name}) — انقل الحي أولًا أو قم بإزالته من الخط الآخر`,
          'ROUTE_NEIGHBORHOOD_CONFLICT'
        );
      }
    }
  }

  // Replace bindings for this route cleanly
  await client.query(`DELETE FROM sales_route_neighborhoods WHERE route_id = $1`, [routeId]);
  const isActiveBinding = routeStatus === 'active';
  for (const nbRow of resolvedNbs) {
    await client.query(
      `INSERT INTO sales_route_neighborhoods (id, route_id, governorate_id, city_id, neighborhood_id, neighborhood_name, is_active_binding, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [generateServerId('SRN'), routeId, governorateId, cityId, nbRow.id, nbRow.name, isActiveBinding, now]
    );
  }

  let syncedCount = 0;
  if (syncExistingCustomers && isActiveBinding && resolvedNbs.length > 0) {
    const nbIds = resolvedNbs.map((n) => n.id);
    const syncInSql = nbIds.map((_, i) => `$${i + 3}`).join(', ');
    const custRes = await client.query(
      `SELECT id, name, sales_route_id FROM customers
       WHERE governorate_id = $1 AND city_id = $2 AND neighborhood_id IN (${syncInSql})
         AND COALESCE(sales_route_id, '') = ''`,
      [governorateId, cityId, ...nbIds]
    );
    for (const c of custRes.rows) {
      await client.query(
        `UPDATE customers
         SET sales_route_id = $1, route_assignment_status = 'auto_assigned', assigned_rep_id = COALESCE($2, assigned_rep_id), updated_at = $3
         WHERE id = $4`,
        [routeId, representativeId || null, now, c.id]
      );
      await client.query(
        `INSERT INTO customer_route_history (id, customer_id, from_route_id, from_route_name, to_route_id, to_route_name, changed_by_user_id, changed_by_name, reason, changed_at)
         VALUES ($1,$2,NULL,'',$3,$4,$5,$6,$7,$8)`,
        [generateServerId('CRH'), c.id, routeId, routeName, actor?.id || null, actorName, 'ربط تلقائي حسب الحي الجغرافي', now]
      );
      syncedCount++;
    }
  }

  return {
    neighborhoods: resolvedNbs.map((r) => ({
      id: r.id,
      name: r.name,
      cityId: r.city_id,
      governorateId: r.governorate_id,
      isActiveBinding,
    })),
    syncedCount,
  };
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
  const neighborhoodIds = normalizeIdList(payload.neighborhoodIds);
  const syncExistingCustomers = payload.syncExistingCustomers === true;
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

      const geo = (payload.governorateId || payload.cityId || neighborhoodIds.length > 0)
        ? await resolveGeoSelectionIds({
            governorateId: payload.governorateId,
            governorate: payload.governorateName || payload.governorate,
            cityId: payload.cityId,
            city: payload.cityName || payload.city,
          }, client)
        : { governorateId: null, governorateName: '', cityId: null, cityName: '' };

      const res = await client.query(
        `INSERT INTO sales_routes (id, name, description, status, visible_on_registration, representative_id, representative_name, governorate_id, governorate_name, city_id, city_name, created_by_user_id, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)
         RETURNING *`,
        [routeId, name, description, status, visibleOnRegistration, representativeId, repName, geo.governorateId, geo.governorateName, geo.cityId, geo.cityName, actor?.id || null, now]
      );

      let neighborhoods = [];
      let syncedCount = 0;
      if (neighborhoodIds.length > 0) {
        const synced = await syncNeighborhoodsToRoutePgTx(client, {
          routeId,
          routeName: name,
          routeStatus: status,
          representativeId,
          governorateId: geo.governorateId,
          cityId: geo.cityId,
          neighborhoodIds,
          syncExistingCustomers,
          actor,
          actorName,
          now,
        });
        neighborhoods = synced.neighborhoods;
        syncedCount = synced.syncedCount;
      }

      const created = mapPgRouteRow(res.rows[0], neighborhoods, syncedCount);
      await recordAuditLog({
        userId: actor?.id || null,
        userName: actorName,
        action: `إنشاء خط سير جديد (${name})${neighborhoods.length ? ` مع ${neighborhoods.length} أحياء` : ''}`,
        module: 'خطوط السير',
        recordId: routeId,
        newValues: created,
        client,
      });
      return created;
    });
  }

  let created;
  await withJsonTransaction(async (db) => {
    ensureJsonGeoCollections(db);
    const dup = db.salesRoutes.find((r) => r && String(r.name || '').trim().toLowerCase() === name.toLowerCase());
    if (dup) throw new AppError(409, 'يوجد خط سير مسجل بهذا الاسم بالفعل', 'DUPLICATE_ROUTE_NAME');
    let repName = '';
    if (representativeId) {
      const rep = (db.representatives || []).find((r) => r.id === representativeId);
      if (!rep) throw new AppError(404, 'المندوب المحدد غير موجود', 'REPRESENTATIVE_NOT_FOUND');
      repName = rep.name || '';
    }
    const geo = (payload.governorateId || payload.cityId || neighborhoodIds.length > 0)
      ? await resolveGeoSelectionIds({
          governorateId: payload.governorateId,
          governorate: payload.governorateName || payload.governorate,
          cityId: payload.cityId,
          city: payload.cityName || payload.city,
        })
      : { governorateId: null, governorateName: '', cityId: null, cityName: '' };

    if (neighborhoodIds.length > 0) {
      if (!geo.governorateId || !geo.cityId) {
        throw new AppError(400, 'يجب اختيار المحافظة والمدينة قبل ربط الأحياء بخط السير', 'GEO_SCOPE_REQUIRED');
      }
      const activeRouteIds = new Set(db.salesRoutes.filter((r) => r && r.status === 'active').map((r) => r.id));
      for (const nbId of neighborhoodIds) {
        const nbObj =
          findStaticNeighborhood(nbId, geo.cityId) ||
          (db.customNeighborhoods || []).find((n) => n && n.id === nbId && n.cityId === geo.cityId);
        if (!nbObj) throw new AppError(400, `الحي المحدد غير موجود في المدينة المختارة (${nbId})`, 'NEIGHBORHOOD_NOT_FOUND');
        if (status === 'active') {
          const conf = db.salesRouteNeighborhoods.find(
            (b) => b && b.isActiveBinding !== false && activeRouteIds.has(b.routeId) && b.governorateId === geo.governorateId && b.cityId === geo.cityId && b.neighborhoodId === nbId
          );
          if (conf) {
            const confRoute = db.salesRoutes.find((r) => r.id === conf.routeId);
            throw new AppError(
              409,
              `الحي (${nbObj.name}) مرتبط بالفعل بخط سير نشط آخر (${confRoute?.name || conf.routeId})`,
              'ROUTE_NEIGHBORHOOD_CONFLICT'
            );
          }
        }
      }
    }

    const route = {
      id: routeId,
      name,
      description,
      status,
      visibleOnRegistration,
      representativeId: representativeId || undefined,
      representativeName: repName,
      governorateId: geo.governorateId || undefined,
      governorateName: geo.governorateName || '',
      cityId: geo.cityId || undefined,
      cityName: geo.cityName || '',
      createdByUserId: actor?.id || undefined,
      createdAt: now,
      updatedAt: now,
    };
    db.salesRoutes.push(route);

    for (const nbId of neighborhoodIds) {
      const nbObj =
        findStaticNeighborhood(nbId, geo.cityId) ||
        (db.customNeighborhoods || []).find((n) => n && n.id === nbId && n.cityId === geo.cityId);
      db.salesRouteNeighborhoods.push({
        id: generateServerId('SRN'),
        routeId,
        governorateId: geo.governorateId,
        cityId: geo.cityId,
        neighborhoodId: nbId,
        neighborhoodName: nbObj?.name || nbId,
        isActiveBinding: status === 'active',
        createdAt: now,
      });
    }

    if (syncExistingCustomers && status === 'active' && neighborhoodIds.length > 0) {
      const nbSet = new Set(neighborhoodIds);
      for (const c of db.customers || []) {
        if (!c || c.salesRouteId) continue;
        if (c.governorateId === geo.governorateId && c.cityId === geo.cityId && nbSet.has(c.neighborhoodId)) {
          c.salesRouteId = routeId;
          c.routeAssignmentStatus = 'auto_assigned';
          if (representativeId && !c.assignedRepId) c.assignedRepId = representativeId;
          c.updatedAt = now;
          db.customerRouteHistory.push({
            id: generateServerId('CRH'),
            customerId: c.id,
            fromRouteId: undefined,
            fromRouteName: '',
            toRouteId: routeId,
            toRouteName: name,
            changedByUserId: actor?.id || undefined,
            changedByName: actorName,
            reason: 'ربط تلقائي حسب الحي الجغرافي',
            changedAt: now,
          });
        }
      }
    }
    created = enrichJsonRoute(route, db);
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

      const geoChanged = payload.governorateId !== undefined || payload.cityId !== undefined;
      const geo = geoChanged
        ? await resolveGeoSelectionIds({
            governorateId: payload.governorateId !== undefined ? payload.governorateId : cur.governorate_id,
            cityId: payload.cityId !== undefined ? payload.cityId : cur.city_id,
          }, client)
        : {
            governorateId: cur.governorate_id || null,
            governorateName: cur.governorate_name || '',
            cityId: cur.city_id || null,
            cityName: cur.city_name || '',
          };

      const updRes = await client.query(
        `UPDATE sales_routes
         SET name = $1, description = $2, status = $3, visible_on_registration = $4, representative_id = $5, representative_name = $6,
             governorate_id = $7, governorate_name = $8, city_id = $9, city_name = $10, updated_at = $11
         WHERE id = $12
         RETURNING *`,
        [nextName, nextDesc, nextStatus, nextVis, nextRepId, nextRepName, geo.governorateId, geo.governorateName, geo.cityId, geo.cityName, now, cleanId]
      );

      let neighborhoods = [];
      if (payload.neighborhoodIds !== undefined) {
        const nbIds = normalizeIdList(payload.neighborhoodIds);
        const synced = await syncNeighborhoodsToRoutePgTx(client, {
          routeId: cleanId,
          routeName: nextName,
          routeStatus: nextStatus,
          representativeId: nextRepId,
          governorateId: geo.governorateId,
          cityId: geo.cityId,
          neighborhoodIds: nbIds,
          syncExistingCustomers: payload.syncExistingCustomers === true,
          actor,
          actorName,
          now,
        });
        neighborhoods = synced.neighborhoods;
      } else {
        // Keep existing bindings and sync is_active_binding flag with route status
        const existingNbRes = await client.query(
          `SELECT id, governorate_id, city_id, neighborhood_id, neighborhood_name FROM sales_route_neighborhoods WHERE route_id = $1`,
          [cleanId]
        );
        if (nextStatus === 'active' && cur.status !== 'active' && existingNbRes.rows.length > 0) {
          for (const ex of existingNbRes.rows) {
            const conf = await client.query(
              `SELECT sr.name AS route_name FROM sales_route_neighborhoods srn
               JOIN sales_routes sr ON sr.id = srn.route_id
               WHERE srn.governorate_id = $1 AND srn.city_id = $2 AND srn.neighborhood_id = $3
                 AND srn.is_active_binding = TRUE AND sr.status = 'active' AND sr.id <> $4 LIMIT 1`,
              [ex.governorate_id, ex.city_id, ex.neighborhood_id, cleanId]
            );
            if (conf.rows[0]) {
              throw new AppError(
                409,
                `لا يمكن إعادة تفعيل الخط لأن الحي (${ex.neighborhood_name || ex.neighborhood_id}) مرتبط حاليًا بخط نشط آخر (${conf.rows[0].route_name})`,
                'ROUTE_NEIGHBORHOOD_CONFLICT'
              );
            }
          }
        }
        await client.query(
          `UPDATE sales_route_neighborhoods SET is_active_binding = $1 WHERE route_id = $2`,
          [nextStatus === 'active', cleanId]
        );
        neighborhoods = existingNbRes.rows.map((r) => ({
          id: r.neighborhood_id,
          name: r.neighborhood_name || '',
          cityId: r.city_id,
          governorateId: r.governorate_id,
          isActiveBinding: nextStatus === 'active',
        }));
      }

      const cntRes = await client.query(`SELECT COUNT(*)::int AS c FROM customers WHERE sales_route_id = $1`, [cleanId]);
      const oldMapped = mapPgRouteRow(cur);
      const newMapped = mapPgRouteRow(updRes.rows[0], neighborhoods, Number(cntRes.rows[0]?.c || 0));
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
  let updated = null;
  await withJsonTransaction(async (db) => {
    ensureJsonGeoCollections(db);
    const cur = db.salesRoutes.find((r) => r && r.id === cleanId);
    if (!cur) throw new AppError(404, 'خط السير غير موجود', 'ROUTE_NOT_FOUND');
    oldSnap = { ...cur };

    const nextName = payload.name !== undefined ? String(payload.name || '').trim() : cur.name;
    if (nextName.length < 2) {
      throw new AppError(400, 'يرجى إدخال اسم خط السير (حرفين على الأقل)', 'ROUTE_NAME_REQUIRED');
    }
    const dup = db.salesRoutes.find((r) => r && r.id !== cleanId && String(r.name || '').trim().toLowerCase() === nextName.toLowerCase());
    if (dup) throw new AppError(409, 'يوجد خط سير آخر بهذا الاسم', 'DUPLICATE_ROUTE_NAME');

    const nextStatus = payload.status !== undefined ? (payload.status === 'inactive' ? 'inactive' : 'active') : cur.status;
    cur.name = nextName;
    if (payload.description !== undefined) cur.description = String(payload.description || '').trim().slice(0, 500);
    cur.status = nextStatus;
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

    if (payload.governorateId !== undefined || payload.cityId !== undefined) {
      const geo = await resolveGeoSelectionIds({
        governorateId: payload.governorateId !== undefined ? payload.governorateId : cur.governorateId,
        cityId: payload.cityId !== undefined ? payload.cityId : cur.cityId,
      });
      cur.governorateId = geo.governorateId || undefined;
      cur.governorateName = geo.governorateName || '';
      cur.cityId = geo.cityId || undefined;
      cur.cityName = geo.cityName || '';
    }

    const activeOtherRouteIds = new Set(db.salesRoutes.filter((r) => r && r.id !== cleanId && r.status === 'active').map((r) => r.id));
    if (payload.neighborhoodIds !== undefined) {
      const nbIds = normalizeIdList(payload.neighborhoodIds);
      if (nbIds.length > 0 && (!cur.governorateId || !cur.cityId)) {
        throw new AppError(400, 'يجب اختيار المحافظة والمدينة قبل ربط الأحياء بخط السير', 'GEO_SCOPE_REQUIRED');
      }
      for (const nbId of nbIds) {
        const nbObj =
          findStaticNeighborhood(nbId, cur.cityId) ||
          (db.customNeighborhoods || []).find((n) => n && n.id === nbId && n.cityId === cur.cityId);
        if (!nbObj) throw new AppError(400, `الحي المحدد غير موجود في المدينة المختارة (${nbId})`, 'NEIGHBORHOOD_NOT_FOUND');
        if (nextStatus === 'active') {
          const conf = db.salesRouteNeighborhoods.find(
            (b) => b && b.isActiveBinding !== false && activeOtherRouteIds.has(b.routeId) && b.governorateId === cur.governorateId && b.cityId === cur.cityId && b.neighborhoodId === nbId
          );
          if (conf) {
            const confRoute = db.salesRoutes.find((r) => r.id === conf.routeId);
            throw new AppError(409, `الحي (${nbObj.name}) مرتبط بالفعل بخط سير نشط آخر (${confRoute?.name || conf.routeId})`, 'ROUTE_NEIGHBORHOOD_CONFLICT');
          }
        }
      }
      db.salesRouteNeighborhoods = db.salesRouteNeighborhoods.filter((b) => b && b.routeId !== cleanId);
      for (const nbId of nbIds) {
        const nbObj =
          findStaticNeighborhood(nbId, cur.cityId) ||
          (db.customNeighborhoods || []).find((n) => n && n.id === nbId && n.cityId === cur.cityId);
        db.salesRouteNeighborhoods.push({
          id: generateServerId('SRN'),
          routeId: cleanId,
          governorateId: cur.governorateId,
          cityId: cur.cityId,
          neighborhoodId: nbId,
          neighborhoodName: nbObj?.name || nbId,
          isActiveBinding: nextStatus === 'active',
          createdAt: now,
        });
      }
    } else {
      if (nextStatus === 'active' && oldSnap.status !== 'active') {
        const myBindings = db.salesRouteNeighborhoods.filter((b) => b && b.routeId === cleanId);
        for (const mb of myBindings) {
          const conf = db.salesRouteNeighborhoods.find(
            (b) => b && b.isActiveBinding !== false && activeOtherRouteIds.has(b.routeId) && b.governorateId === mb.governorateId && b.cityId === mb.cityId && b.neighborhoodId === mb.neighborhoodId
          );
          if (conf) {
            const confRoute = db.salesRoutes.find((r) => r.id === conf.routeId);
            throw new AppError(409, `لا يمكن إعادة تفعيل الخط لأن الحي (${mb.neighborhoodName}) مرتبط حاليًا بخط نشط آخر (${confRoute?.name || conf.routeId})`, 'ROUTE_NEIGHBORHOOD_CONFLICT');
          }
        }
      }
      for (const b of db.salesRouteNeighborhoods) {
        if (b && b.routeId === cleanId) b.isActiveBinding = nextStatus === 'active';
      }
    }

    cur.updatedAt = now;
    updated = enrichJsonRoute(cur, db);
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

/**
 * Atomically move a neighborhood from sourceRouteId to targetRouteId and safely
 * update customers residing in that neighborhood WITHOUT altering historical orders/invoices.
 */
export async function moveNeighborhoodBetweenRoutes(sourceRouteId, payload = {}, actor = null) {
  const fromId = String(sourceRouteId || '').trim();
  const toId = String(payload.toRouteId || payload.targetRouteId || '').trim();
  const neighborhoodId = String(payload.neighborhoodId || '').trim();
  const reason = String(payload.reason || '').trim().slice(0, 400) || 'نقل حي بين خطوط السير';
  if (!fromId || !toId || !neighborhoodId) {
    throw new AppError(400, 'يجب تحديد خط السير المصدر، خط السير المستهدف، والحي', 'INVALID_MOVE_PAYLOAD');
  }
  if (fromId === toId) {
    throw new AppError(400, 'لا يمكن نقل الحي إلى نفس خط السير', 'SAME_ROUTE_MOVE');
  }
  const now = nowIso();
  const actorName = String(actor?.fullName || actor?.username || 'النظام');

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const fromRoute = (await client.query(`SELECT * FROM sales_routes WHERE id = $1 FOR UPDATE`, [fromId])).rows[0];
      const toRoute = (await client.query(`SELECT * FROM sales_routes WHERE id = $1 FOR UPDATE`, [toId])).rows[0];
      if (!fromRoute) throw new AppError(404, 'خط السير المصدر غير موجود', 'ROUTE_NOT_FOUND');
      if (!toRoute) throw new AppError(404, 'خط السير المستهدف غير موجود', 'TARGET_ROUTE_NOT_FOUND');

      const bindingRes = await client.query(
        `SELECT * FROM sales_route_neighborhoods WHERE route_id = $1 AND neighborhood_id = $2 LIMIT 1`,
        [fromId, neighborhoodId]
      );
      const binding = bindingRes.rows[0];
      if (!binding) throw new AppError(404, 'الحي المحدد غير مرتبط بخط السير المصدر', 'NEIGHBORHOOD_BINDING_NOT_FOUND');

      if (toRoute.city_id && toRoute.city_id !== binding.city_id) {
        throw new AppError(400, 'يجب أن يكون خط السير المستهدف ضمن نفس المدينة/المركز', 'CITY_MISMATCH');
      }

      // Remove old binding first so unique active constraint succeeds
      await client.query(`DELETE FROM sales_route_neighborhoods WHERE id = $1`, [binding.id]);
      await client.query(
        `INSERT INTO sales_route_neighborhoods (id, route_id, governorate_id, city_id, neighborhood_id, neighborhood_name, is_active_binding, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [generateServerId('SRN'), toId, binding.governorate_id, binding.city_id, binding.neighborhood_id, binding.neighborhood_name, toRoute.status === 'active', now]
      );

      // Fill target route geo scope if empty
      if (!toRoute.governorate_id || !toRoute.city_id) {
        const gRow = (await client.query(`SELECT name FROM geo_governorates WHERE id = $1 LIMIT 1`, [binding.governorate_id])).rows[0];
        const cRow = (await client.query(`SELECT name FROM geo_cities WHERE id = $1 LIMIT 1`, [binding.city_id])).rows[0];
        await client.query(
          `UPDATE sales_routes SET governorate_id = $1, governorate_name = $2, city_id = $3, city_name = $4, updated_at = $5 WHERE id = $6`,
          [binding.governorate_id, gRow?.name || '', binding.city_id, cRow?.name || '', now, toId]
        );
      }

      // Safely update customers in this neighborhood whose current route was fromId (or unassigned)
      const custsRes = await client.query(
        `SELECT id, sales_route_id FROM customers
         WHERE governorate_id = $1 AND city_id = $2 AND neighborhood_id = $3
           AND (sales_route_id = $4 OR COALESCE(sales_route_id, '') = '')`,
        [binding.governorate_id, binding.city_id, binding.neighborhood_id, fromId]
      );
      let movedCustomersCount = 0;
      for (const c of custsRes.rows) {
        await client.query(
          `UPDATE customers
           SET sales_route_id = $1,
               route_assignment_status = 'auto_assigned',
               assigned_rep_id = COALESCE($2, assigned_rep_id),
               updated_at = $3
           WHERE id = $4`,
          [toRoute.status === 'active' ? toId : null, toRoute.representative_id || null, now, c.id]
        );
        await client.query(
          `INSERT INTO customer_route_history (id, customer_id, from_route_id, from_route_name, to_route_id, to_route_name, changed_by_user_id, changed_by_name, reason, changed_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [generateServerId('CRH'), c.id, c.sales_route_id || null, c.sales_route_id ? fromRoute.name : '', toRoute.status === 'active' ? toId : null, toRoute.status === 'active' ? toRoute.name : '', actor?.id || null, actorName, reason, now]
        );
        movedCustomersCount++;
      }

      await recordAuditLog({
        userId: actor?.id || null,
        userName: actorName,
        action: `نقل الحي (${binding.neighborhood_name}) من (${fromRoute.name}) إلى (${toRoute.name}) — تأثر ${movedCustomersCount} عميل`,
        module: 'خطوط السير',
        recordId: toId,
        oldValues: { routeId: fromId, neighborhoodId },
        newValues: { routeId: toId, neighborhoodId, movedCustomersCount },
        notes: reason,
        client,
      });

      return {
        neighborhoodId,
        neighborhoodName: binding.neighborhood_name,
        fromRouteId: fromId,
        toRouteId: toId,
        movedCustomersCount,
      };
    });
  }

  let out;
  await withJsonTransaction(async (db) => {
    ensureJsonGeoCollections(db);
    const fromRoute = db.salesRoutes.find((r) => r && r.id === fromId);
    const toRoute = db.salesRoutes.find((r) => r && r.id === toId);
    if (!fromRoute) throw new AppError(404, 'خط السير المصدر غير موجود', 'ROUTE_NOT_FOUND');
    if (!toRoute) throw new AppError(404, 'خط السير المستهدف غير موجود', 'TARGET_ROUTE_NOT_FOUND');
    const bindingIdx = db.salesRouteNeighborhoods.findIndex((b) => b && b.routeId === fromId && b.neighborhoodId === neighborhoodId);
    if (bindingIdx < 0) throw new AppError(404, 'الحي المحدد غير مرتبط بخط السير المصدر', 'NEIGHBORHOOD_BINDING_NOT_FOUND');
    const binding = db.salesRouteNeighborhoods[bindingIdx];
    if (toRoute.cityId && toRoute.cityId !== binding.cityId) {
      throw new AppError(400, 'يجب أن يكون خط السير المستهدف ضمن نفس المدينة/المركز', 'CITY_MISMATCH');
    }
    db.salesRouteNeighborhoods.splice(bindingIdx, 1);
    db.salesRouteNeighborhoods.push({
      id: generateServerId('SRN'),
      routeId: toId,
      governorateId: binding.governorateId,
      cityId: binding.cityId,
      neighborhoodId: binding.neighborhoodId,
      neighborhoodName: binding.neighborhoodName,
      isActiveBinding: toRoute.status === 'active',
      createdAt: now,
    });
    let movedCustomersCount = 0;
    for (const c of db.customers || []) {
      if (!c) continue;
      if (
        c.governorateId === binding.governorateId &&
        c.cityId === binding.cityId &&
        c.neighborhoodId === binding.neighborhoodId &&
        (c.salesRouteId === fromId || !c.salesRouteId)
      ) {
        const oldR = c.salesRouteId;
        c.salesRouteId = toRoute.status === 'active' ? toId : undefined;
        c.routeAssignmentStatus = toRoute.status === 'active' ? 'auto_assigned' : 'unassigned';
        if (toRoute.representativeId) c.assignedRepId = toRoute.representativeId;
        c.updatedAt = now;
        db.customerRouteHistory.push({
          id: generateServerId('CRH'),
          customerId: c.id,
          fromRouteId: oldR || undefined,
          fromRouteName: oldR ? fromRoute.name : '',
          toRouteId: toRoute.status === 'active' ? toId : undefined,
          toRouteName: toRoute.status === 'active' ? toRoute.name : '',
          changedByUserId: actor?.id || undefined,
          changedByName: actorName,
          reason,
          changedAt: now,
        });
        movedCustomersCount++;
      }
    }
    out = { neighborhoodId, neighborhoodName: binding.neighborhoodName, fromRouteId: fromId, toRouteId: toId, movedCustomersCount };
  });
  return out;
}

/**
 * Safely deletes a sales route ONLY when no customers, orders, invoices, or history reference it.
 * Otherwise returns 409 advising deactivation so historical data is never lost.
 */
export async function deleteSalesRoute(routeId, actor = null) {
  const cleanId = String(routeId || '').trim();
  if (!cleanId) throw new AppError(400, 'معرف خط السير غير صالح', 'INVALID_ROUTE_ID');
  const actorName = String(actor?.fullName || actor?.username || 'النظام');

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const cur = (await client.query(`SELECT * FROM sales_routes WHERE id = $1 FOR UPDATE`, [cleanId])).rows[0];
      if (!cur) throw new AppError(404, 'خط السير غير موجود', 'ROUTE_NOT_FOUND');

      const custCnt = Number((await client.query(`SELECT COUNT(*)::int AS c FROM customers WHERE sales_route_id = $1 OR proposed_route_id = $1`, [cleanId])).rows[0]?.c || 0);
      const ordCnt = Number((await client.query(`SELECT COUNT(*)::int AS c FROM customer_item_orders WHERE sales_route_id = $1`, [cleanId])).rows[0]?.c || 0);
      const invCnt = Number((await client.query(`SELECT COUNT(*)::int AS c FROM invoices WHERE sales_route_id = $1`, [cleanId])).rows[0]?.c || 0);
      if (custCnt > 0 || ordCnt > 0 || invCnt > 0) {
        throw new AppError(
          409,
          `لا يمكن حذف خط السير (${cur.name}) لأنه مرتبط بـ ${custCnt} عميل و${ordCnt} طلب و${invCnt} فاتورة. يمكنك تعطيله بدلًا من الحذف لحفظ البيانات التاريخية.`,
          'ROUTE_IN_USE'
        );
      }

      await client.query(`DELETE FROM sales_route_neighborhoods WHERE route_id = $1`, [cleanId]);
      await client.query(`DELETE FROM sales_routes WHERE id = $1`, [cleanId]);
      await recordAuditLog({
        userId: actor?.id || null,
        userName: actorName,
        action: `حذف خط السير (${cur.name})`,
        module: 'خطوط السير',
        recordId: cleanId,
        oldValues: { id: cur.id, name: cur.name },
        client,
      });
      return { deleted: true, id: cleanId, deletedId: cleanId };
    });
  }

  let deletedName = '';
  await withJsonTransaction(async (db) => {
    ensureJsonGeoCollections(db);
    const idx = db.salesRoutes.findIndex((r) => r && r.id === cleanId);
    if (idx < 0) throw new AppError(404, 'خط السير غير موجود', 'ROUTE_NOT_FOUND');
    const cur = db.salesRoutes[idx];
    const custCnt = (db.customers || []).filter((c) => c && (c.salesRouteId === cleanId || c.proposedRouteId === cleanId)).length;
    const ordCnt = (db.customerOrders || []).filter((o) => o && o.salesRouteId === cleanId).length;
    const invCnt = (db.invoices || []).filter((i) => i && i.salesRouteId === cleanId).length;
    if (custCnt > 0 || ordCnt > 0 || invCnt > 0) {
      throw new AppError(
        409,
        `لا يمكن حذف خط السير (${cur.name}) لأنه مرتبط ببيانات عملاء أو طلبات أو فواتير سابقة. يمكنك تعطيله بدلًا من الحذف.`,
        'ROUTE_IN_USE'
      );
    }
    deletedName = cur.name;
    db.salesRouteNeighborhoods = db.salesRouteNeighborhoods.filter((b) => b && b.routeId !== cleanId);
    db.salesRoutes.splice(idx, 1);
  });
  await recordAuditLog({
    userId: actor?.id || null,
    userName: actorName,
    action: `حذف خط السير (${deletedName})`,
    module: 'خطوط السير',
    recordId: cleanId,
  });
  return { deleted: true, id: cleanId, deletedId: cleanId };
}

/**
 * Safely rebinds existing customers to active routes based on their saved geo IDs (or exact catalog match),
 * without altering address text, orders, or invoices.
 */
export async function rebindExistingCustomersByGeo(actor = null) {
  const now = nowIso();
  const actorName = String(actor?.fullName || actor?.username || 'النظام');
  let updatedCount = 0;
  let skippedCount = 0;

  if (await isPgMode()) {
    return withTransaction(async (client) => {
      const custs = (
        await client.query(
          `SELECT id, governorate_id, governorate, city_id, city, neighborhood_id, neighborhood_name, area, sales_route_id
           FROM customers
           WHERE COALESCE(sales_route_id, '') = ''`
        )
      ).rows;

      for (const c of custs) {
        const geo = await resolveGeoSelectionIds(
          {
            governorateId: c.governorate_id,
            governorate: c.governorate,
            cityId: c.city_id,
            city: c.city,
            neighborhoodId: c.neighborhood_id,
            neighborhood: c.neighborhood_name || c.area,
          },
          client
        );
        if (!geo.neighborhoodId) {
          skippedCount++;
          continue;
        }
        const resolved = await resolveRouteByGeoIds(
          { governorateId: geo.governorateId, cityId: geo.cityId, neighborhoodId: geo.neighborhoodId },
          client
        );
        if (resolved.assigned && resolved.route) {
          await client.query(
            `UPDATE customers
             SET governorate_id = COALESCE(governorate_id, $1),
                 city_id = COALESCE(city_id, $2),
                 neighborhood_id = COALESCE(neighborhood_id, $3),
                 neighborhood_name = CASE WHEN COALESCE(neighborhood_name, '') = '' THEN $4 ELSE neighborhood_name END,
                 sales_route_id = $5,
                 route_assignment_status = 'auto_assigned',
                 assigned_rep_id = COALESCE($6, assigned_rep_id),
                 updated_at = $7
             WHERE id = $8`,
            [geo.governorateId, geo.cityId, geo.neighborhoodId, geo.neighborhoodName, resolved.route.id, resolved.route.representativeId || null, now, c.id]
          );
          await client.query(
            `INSERT INTO customer_route_history (id, customer_id, from_route_id, from_route_name, to_route_id, to_route_name, changed_by_user_id, changed_by_name, reason, changed_at)
             VALUES ($1,$2,NULL,'',$3,$4,$5,$6,'تحديث ربط تلقائي للعملاء الحاليين حسب الموقع الجغرافي',$7)`,
            [generateServerId('CRH'), c.id, resolved.route.id, resolved.route.name, actor?.id || null, actorName, now]
          );
          updatedCount++;
        } else {
          skippedCount++;
        }
      }
      return { updatedCount, reboundCount: updatedCount, skippedCount };
    });
  }

  await withJsonTransaction(async (db) => {
    ensureJsonGeoCollections(db);
    for (const c of db.customers || []) {
      if (!c || c.salesRouteId) continue;
      const geo = await resolveGeoSelectionIds({
        governorateId: c.governorateId,
        governorate: c.governorate,
        cityId: c.cityId,
        city: c.city,
        neighborhoodId: c.neighborhoodId,
        neighborhood: c.neighborhoodName || c.area,
      }, null, db);
      if (!geo.neighborhoodId) {
        skippedCount++;
        continue;
      }
      const resolved = await resolveRouteByGeoIds({
        governorateId: geo.governorateId,
        cityId: geo.cityId,
        neighborhoodId: geo.neighborhoodId,
      }, null, db);
      if (resolved.assigned && resolved.route) {
        if (!c.governorateId) c.governorateId = geo.governorateId || undefined;
        if (!c.cityId) c.cityId = geo.cityId || undefined;
        if (!c.neighborhoodId) c.neighborhoodId = geo.neighborhoodId || undefined;
        if (!c.neighborhoodName) c.neighborhoodName = geo.neighborhoodName || '';
        c.salesRouteId = resolved.route.id;
        c.routeAssignmentStatus = 'auto_assigned';
        if (resolved.route.representativeId && !c.assignedRepId) c.assignedRepId = resolved.route.representativeId;
        c.updatedAt = now;
        db.customerRouteHistory.push({
          id: generateServerId('CRH'),
          customerId: c.id,
          fromRouteId: undefined,
          fromRouteName: '',
          toRouteId: resolved.route.id,
          toRouteName: resolved.route.name,
          changedByUserId: actor?.id || undefined,
          changedByName: actorName,
          reason: 'تحديث ربط تلقائي للعملاء الحاليين حسب الموقع الجغرافي',
          changedAt: now,
        });
        updatedCount++;
      } else {
        skippedCount++;
      }
    }
  });
  return { updatedCount, reboundCount: updatedCount, skippedCount };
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
             route_assignment_status = $2,
             assigned_rep_id = COALESCE($3, assigned_rep_id),
             updated_at = $4
         WHERE id = $5`,
        [cleanRouteId, cleanRouteId ? 'manual_assigned' : 'unassigned', repIdForRoute, now, cleanCustomerId]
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
    ensureJsonGeoCollections(db);
    const cust = (db.customers || []).find((c) => c && c.id === cleanCustomerId);
    if (!cust) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');

    const fromRouteId = cust.salesRouteId || null;
    const fromRoute = fromRouteId ? db.salesRoutes.find((r) => r && r.id === fromRouteId) : null;
    const toRoute = cleanRouteId ? db.salesRoutes.find((r) => r && r.id === cleanRouteId) : null;
    if (cleanRouteId && !toRoute) throw new AppError(404, 'خط السير المحدد غير موجود', 'ROUTE_NOT_FOUND');

    cust.salesRouteId = cleanRouteId || undefined;
    cust.routeAssignmentStatus = cleanRouteId ? 'manual_assigned' : 'unassigned';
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
