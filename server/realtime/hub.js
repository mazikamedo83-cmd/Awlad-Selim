// ==============================================================================
// Realtime Event Policy Helper (SSE Disabled / Removed)
// All streaming sockets, keepalive timers, and client registrations have been
// removed. Pure RBAC filtering helpers remain for security policy tests, and
// legacy emitter/disconnect hooks are safe no-ops to preserve module contracts.
// ==============================================================================

const CUSTOMER_ALLOWED_ENTITIES = new Set([
  'products',
  'storefront',
  'marketing',
  'orders',
  'notifications',
  'account_status',
  'min_order_settings',
]);
const REP_ALLOWED_ENTITIES = new Set([
  'products',
  'storefront',
  'marketing',
  'orders',
  'customers',
  'invoices',
  'inventory',
  'sync',
  'mobile',
  'maps',
  'notifications',
]);

function isSensitiveOrAdminEvent(entity, cleanPath) {
  if (
    entity === 'admin' ||
    entity === 'users' ||
    entity === 'settings' ||
    entity === 'cashboxes' ||
    entity === 'expenses' ||
    entity === 'cheques' ||
    entity === 'employees' ||
    entity === 'salaries' ||
    entity === 'suppliers' ||
    entity === 'personal-accounts' ||
    entity === 'stock-counts' ||
    entity === 'stock-transfers' ||
    entity === 'reports' ||
    entity === 'database' ||
    entity === 'db' ||
    entity === 'pairing' ||
    entity === 'devices'
  ) {
    return true;
  }
  if (
    cleanPath.startsWith('/api/admin') ||
    cleanPath.startsWith('/api/personal-accounts') ||
    cleanPath.startsWith('/api/stock-counts') ||
    cleanPath.startsWith('/api/stock-transfers') ||
    cleanPath.startsWith('/api/reports') ||
    cleanPath.startsWith('/api/database') ||
    cleanPath.startsWith('/api/db') ||
    cleanPath.startsWith('/api/pairing') ||
    cleanPath.startsWith('/api/devices') ||
    cleanPath.startsWith('/api/invoices/purchases')
  ) {
    return true;
  }
  return false;
}

function isClientTokenExpired(client) {
  return Boolean(client && client.tokenExpMs > 0 && Date.now() >= client.tokenExpMs);
}

export function shouldDeliverRealtimeEvent(client, event = {}) {
  if (!client || client.closed || isClientTokenExpired(client)) {
    return false;
  }
  const role = String(client?.role || '').trim();
  const entity = String(event?.entity || 'system').trim().toLowerCase();
  const cleanPath = String(event?.path || '').split('?')[0].toLowerCase();
  const perms = client?.permissions && typeof client.permissions === 'object' ? client.permissions : {};

  if (role === 'customer') {
    if (isSensitiveOrAdminEvent(entity, cleanPath)) return false;
    if (!CUSTOMER_ALLOWED_ENTITIES.has(entity)) return false;
    if (entity === 'orders' || entity === 'notifications' || entity === 'account_status') {
      const targetUserId = String(event.targetUserId || '').trim();
      const targetCustomerId = String(event.targetCustomerId || '').trim();
      if (!targetUserId && !targetCustomerId) {
        return false;
      }
      const matchesUser = Boolean(targetUserId && client.userId && targetUserId === client.userId);
      const matchesCustomer = Boolean(targetCustomerId && client.customerId && targetCustomerId === client.customerId);
      if (!matchesUser && !matchesCustomer) {
        return false;
      }
    }
    if (entity === 'min_order_settings') {
      const targetCustomerId = String(event.targetCustomerId || '').trim();
      if (targetCustomerId && (!client.customerId || targetCustomerId !== client.customerId)) {
        return false;
      }
    }
    return true;
  }

  if (role === 'representative') {
    if (isSensitiveOrAdminEvent(entity, cleanPath)) return false;
    if (!REP_ALLOWED_ENTITIES.has(entity)) return false;
    if (entity === 'notifications') {
      const targetUserId = String(event.targetUserId || '').trim();
      if (!targetUserId || targetUserId !== client.userId) return false;
    }
    return true;
  }

  if (role === 'admin') {
    return true;
  }

  // Non-admin staff (accountant, warehouse, sales, viewer, etc.): filter sensitive entities by permissions
  if (entity === 'database' || entity === 'db' || cleanPath.startsWith('/api/database') || cleanPath.startsWith('/api/db')) {
    return false;
  }
  if (entity === 'personal-accounts' || cleanPath.startsWith('/api/personal-accounts')) {
    return Boolean(perms.canViewPersonalAccounts || perms.canCreatePersonalTx || perms.canEditPersonalTx);
  }
  if (cleanPath.startsWith('/api/admin/users') || cleanPath.startsWith('/api/admin/roles')) {
    return Boolean(perms.canManageUsers);
  }
  if (
    entity === 'pairing' ||
    entity === 'devices' ||
    cleanPath.startsWith('/api/admin/settings') ||
    cleanPath.startsWith('/api/admin/pairing') ||
    cleanPath.startsWith('/api/pairing') ||
    cleanPath.startsWith('/api/devices')
  ) {
    return Boolean(perms.canManageSettings);
  }
  if (
    cleanPath.startsWith('/api/admin/cashboxes') ||
    cleanPath.startsWith('/api/admin/expenses') ||
    cleanPath.startsWith('/api/admin/cheques')
  ) {
    return Boolean(perms.canManageAccounts || perms.canManageCashboxes || perms.canManageExpenses);
  }
  if (cleanPath.startsWith('/api/admin') || entity === 'admin') {
    return Boolean(perms.canManageSettings || perms.canManageUsers || perms.canManageAccounts);
  }
  if (entity === 'reports' || cleanPath.startsWith('/api/reports')) {
    return Boolean(perms.canViewReports);
  }
  if (entity === 'stock-counts' || cleanPath.startsWith('/api/stock-counts')) {
    return Boolean(perms.canCreateStockCount || perms.canApproveStockCount);
  }
  if (entity === 'stock-transfers' || cleanPath.startsWith('/api/stock-transfers')) {
    return Boolean(perms.canCreateStockTransfer || perms.canApproveStockTransfer || perms.canExecuteStockTransfer);
  }
  if (cleanPath.startsWith('/api/invoices/purchases')) {
    return Boolean(perms.canManagePurchases || perms.canManageInventory);
  }

  return true;
}

export function buildScopedRealtimePayload(client, event = {}) {
  const role = String(client?.role || '').trim();
  const baseTimestamp = event.timestamp || new Date().toISOString();
  const entity = event.entity || 'system';

  if (role === 'customer') {
    return {
      type: event.type || 'data_changed',
      entity,
      timestamp: baseTimestamp,
    };
  }

  if (role === 'representative' || role !== 'admin') {
    return {
      type: event.type || 'data_changed',
      entity,
      method: event.method || 'POST',
      timestamp: baseTimestamp,
    };
  }

  return {
    type: event.type || 'data_changed',
    entity,
    method: event.method || 'POST',
    originDeviceId: event.originDeviceId || '',
    timestamp: baseTimestamp,
  };
}

// Compatibility no-ops (SSE streaming transport intentionally disabled)
export function disconnectRealtimeClients(_filter = {}) {
  return 0;
}

export function broadcastRealtimeEvent(_event = {}) {
  return;
}

export function getRealtimeSubscriberCount() {
  return 0;
}

export function clearAllRealtimeClientsForTests() {
  return;
}
