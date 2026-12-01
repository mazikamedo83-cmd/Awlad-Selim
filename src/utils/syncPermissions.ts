import type { User } from '../types';

/**
 * Unified Role-Based Sync & Device Management Authorization Helpers.
 * - Customers (`role === 'customer'`) NEVER have access to Send/Receive, Cloud Sync,
 *   sync activity logs, conflicts, or admin device management tools.
 * - Admins and managers always have sync permission.
 * - Representatives & staff must hold an explicit sync permission and not have both send & receive disabled.
 */
export function canUserAccessSync(user?: User | null): boolean {
  if (!user) return false;
  if (user.role === 'customer') return false;
  if (user.role === 'admin' || user.role === 'manager') return true;

  const p = user.permissions || {};
  if (p.canSend === false && p.canReceive === false) {
    return false;
  }

  return Boolean(
    p.canSend ||
      p.canReceive ||
      p.canManageReps ||
      p.canManageTransfers ||
      p.canManageSales ||
      p.canManageAccounts ||
      p.canApprove
  );
}

export function canUserSendSync(user?: User | null): boolean {
  if (!canUserAccessSync(user)) return false;
  if (user!.role === 'admin' || user!.role === 'manager') return true;
  return user!.permissions?.canSend !== false;
}

export function canUserReceiveSync(user?: User | null): boolean {
  if (!canUserAccessSync(user)) return false;
  if (user!.role === 'admin' || user!.role === 'manager') return true;
  return user!.permissions?.canReceive !== false;
}

export function canUserManageDevices(user?: User | null): boolean {
  if (!user) return false;
  if (user.role === 'customer' || user.role === 'representative') return false;
  return user.role === 'admin' || Boolean(user.permissions?.canManageSettings);
}
