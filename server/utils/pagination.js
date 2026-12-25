/**
 * Shared Server-Side Cursor Pagination Engine for TEJARTY STORE.
 * Supports deterministic keyset/cursor pagination on PostgreSQL (and pg-mem)
 * with safe offset/cursor fallback for in-memory JSON test mode.
 *
 * Default page size: 30 records (clamped between 1 and 100).
 */

export const DEFAULT_PAGE_SIZE = 30;
export const MAX_PAGE_SIZE = 100;

export function clampPageSize(raw, fallback = DEFAULT_PAGE_SIZE) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor(n)));
}

export function encodeCursor(payload) {
  if (!payload || payload.id === undefined || payload.id === null) return null;
  try {
    const raw = JSON.stringify({
      v: payload.v === undefined ? null : payload.v,
      id: String(payload.id),
    });
    return Buffer.from(raw, 'utf8').toString('base64url');
  } catch {
    return null;
  }
}

export function decodeCursor(token) {
  if (!token || typeof token !== 'string') return null;
  const trimmed = token.trim();
  if (!trimmed || trimmed.length > 512) return null;
  try {
    const decoded = Buffer.from(trimmed, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (!parsed || typeof parsed !== 'object' || parsed.id === undefined || parsed.id === null) {
      return null;
    }
    const id = String(parsed.id);
    if (!id || id.length > 160) return null;
    return {
      v: parsed.v === undefined ? null : parsed.v,
      id,
    };
  } catch {
    return null;
  }
}

/**
 * Parses common pagination, search, date-range, and sort parameters from req.query.
 */
export function parsePaginationQuery(query = {}, options = {}) {
  const limit = clampPageSize(query.limit ?? query.pageSize, options.defaultLimit ?? DEFAULT_PAGE_SIZE);
  const rawPage = Number(query.page);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.floor(rawPage) : 1;
  const cursor = decodeCursor(typeof query.cursor === 'string' ? query.cursor : '');
  const search = typeof query.search === 'string' ? query.search.trim().slice(0, 160) : '';
  const dateFrom =
    typeof query.dateFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.dateFrom.trim())
      ? query.dateFrom.trim()
      : '';
  const dateTo =
    typeof query.dateTo === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.dateTo.trim())
      ? query.dateTo.trim()
      : '';
  const rawDir = String(query.sortDir || options.defaultSortDir || 'desc').trim().toLowerCase();
  const sortDir = rawDir === 'asc' ? 'asc' : 'desc';
  const sortBy = typeof query.sortBy === 'string' ? query.sortBy.trim() : '';

  return {
    limit,
    page,
    cursor,
    search,
    dateFrom,
    dateTo,
    sortBy,
    sortDir,
  };
}

/**
 * Normalizes a sort value to a stable string/number for cursor encoding & comparison.
 */
export function normalizeCursorSortValue(val) {
  if (val === null || val === undefined) return null;
  if (val instanceof Date) {
    return Number.isFinite(val.getTime()) ? val.toISOString() : null;
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : null;
  }
  return String(val);
}

/**
 * Builds a deterministic SQL keyset predicate compatible with both PostgreSQL and pg-mem.
 * Only call with allowlisted SQL column expressions (never raw user input).
 */
export function buildKeysetSqlPredicate({
  sortExpr,
  idExpr,
  sortDir,
  cursor,
  paramOffset,
  isNumericSort = false,
}) {
  if (!cursor || !cursor.id) {
    return { sql: '', params: [] };
  }
  const op = sortDir === 'asc' ? '>' : '<';
  const idIdx = paramOffset + 1;
  if (cursor.v === null || cursor.v === undefined) {
    return {
      sql: `${idExpr} ${op} $${idIdx}`,
      params: [cursor.id],
    };
  }
  const valIdx = paramOffset + 1;
  const tieIdIdx = paramOffset + 2;
  const coercedVal = isNumericSort ? Number(cursor.v) : cursor.v;
  if (isNumericSort && !Number.isFinite(coercedVal)) {
    return {
      sql: `${idExpr} ${op} $${valIdx}`,
      params: [cursor.id],
    };
  }
  return {
    sql: `(${sortExpr} ${op} $${valIdx} OR (${sortExpr} = $${valIdx} AND ${idExpr} ${op} $${tieIdIdx}))`,
    params: [coercedVal, cursor.id],
  };
}

/**
 * Uniform paginated response envelope for all /api/records/* endpoints.
 */
export function buildPaginatedResponse({
  entity,
  items,
  total,
  limit,
  hasMore,
  nextCursor,
  page = 1,
}) {
  const safeTotal = Number.isFinite(Number(total)) ? Math.max(0, Number(total)) : items.length;
  const safeLimit = Math.max(1, Number(limit) || DEFAULT_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeLimit));
  return {
    ok: true,
    entity,
    items,
    data: items,
    total: safeTotal,
    totalCount: safeTotal,
    limit: safeLimit,
    pageSize: safeLimit,
    page,
    totalPages,
    hasMore: Boolean(hasMore),
    hasNextPage: Boolean(hasMore),
    nextCursor: hasMore ? nextCursor || null : null,
  };
}

/**
 * Deterministic in-memory keyset/cursor pagination helper (for JSON fallback mode & computed views).
 */
export function paginateArrayDeterministically({
  entity,
  rows,
  limit = DEFAULT_PAGE_SIZE,
  page = 1,
  cursor = null,
  sortDir = 'desc',
  getSortValue,
  getId = (r) => String(r?.id ?? ''),
}) {
  const safeLimit = clampPageSize(limit, DEFAULT_PAGE_SIZE);
  const dirFactor = sortDir === 'asc' ? 1 : -1;

  const sorted = [...rows].sort((a, b) => {
    const va = normalizeCursorSortValue(getSortValue(a));
    const vb = normalizeCursorSortValue(getSortValue(b));
    if (va !== vb) {
      if (va === null) return 1;
      if (vb === null) return -1;
      if (typeof va === 'number' && typeof vb === 'number') {
        return (va - vb) * dirFactor;
      }
      const sa = String(va);
      const sb = String(vb);
      if (sa < sb) return -1 * dirFactor;
      if (sa > sb) return 1 * dirFactor;
    }
    const ida = getId(a);
    const idb = getId(b);
    if (ida < idb) return -1 * dirFactor;
    if (ida > idb) return 1 * dirFactor;
    return 0;
  });

  const total = sorted.length;
  let startIdx = 0;

  if (cursor && cursor.id) {
    const cursorVal = cursor.v;
    const foundIdx = sorted.findIndex((item) => {
      const iv = normalizeCursorSortValue(getSortValue(item));
      const id = getId(item);
      if (id === cursor.id && (cursorVal === null || String(iv) === String(cursorVal))) {
        return true;
      }
      // If the cursor row was deleted, advance to the first row strictly after cursor position.
      if (cursorVal !== null && iv !== null) {
        if (typeof iv === 'number' && typeof cursorVal === 'number') {
          if (iv !== cursorVal) return sortDir === 'asc' ? iv > cursorVal : iv < cursorVal;
        } else {
          const siv = String(iv);
          const scv = String(cursorVal);
          if (siv !== scv) return sortDir === 'asc' ? siv > scv : siv < scv;
        }
      }
      return sortDir === 'asc' ? id > cursor.id : id < cursor.id;
    });
    if (foundIdx === -1) {
      startIdx = sorted.length;
    } else {
      const exactMatch = getId(sorted[foundIdx]) === cursor.id;
      startIdx = exactMatch ? foundIdx + 1 : foundIdx;
    }
  } else if (page > 1) {
    startIdx = (page - 1) * safeLimit;
  }

  const slicePlusOne = sorted.slice(startIdx, startIdx + safeLimit + 1);
  const hasMore = slicePlusOne.length > safeLimit;
  const items = hasMore ? slicePlusOne.slice(0, safeLimit) : slicePlusOne;
  const last = items[items.length - 1];
  const nextCursor =
    hasMore && last
      ? encodeCursor({ v: normalizeCursorSortValue(getSortValue(last)), id: getId(last) })
      : null;

  return buildPaginatedResponse({
    entity,
    items,
    total,
    limit: safeLimit,
    hasMore,
    nextCursor,
    page,
  });
}
