/**
 * Granular RBAC Permissions Registry (server-side single source of truth).
 * Backward-compatible: legacy users whose explicit granular flag is `undefined`
 * fall back safely to their legacy parent permission without granting extra privileges.
 */

export const GRANULAR_LEGACY_FALLBACKS = Object.freeze({
  // Invoices
  canViewInvoices: ['canView', 'canManageSales'],
  canCreateInvoice: ['canAdd', 'canManageSales'],
  canEditInvoice: ['canEdit', 'canManageSales'],
  canDeleteInvoice: ['canDelete'],
  canEditInvoiceQty: ['canEdit', 'canManageSales'],
  canEditInvoicePrice: ['canEdit', 'canManageSales'],
  canEditInvoiceDiscount: ['canEdit', 'canManageSales'],
  canEditInvoiceTotal: ['canEdit'],
  canCancelInvoice: ['canDelete'],
  canApproveInvoice: ['canApprove'],
  canPrintInvoice: ['canPrint'],
  canReprintInvoice: ['canPrint'],

  // Customers
  canViewCustomers: ['canView'],
  canAddCustomer: ['canAdd'],
  canEditCustomer: ['canEdit'],
  canDeleteCustomer: ['canDelete'],
  canViewCustomerStatement: ['canView'],
  canViewCustomerBalance: ['canView'],
  // Sensitive history: no legacy fallback; grant only when explicitly enabled by admin.
  canViewCustomerPriceHistory: [],
  canRecordCustomerCollection: ['canManageAccounts'],
  canEditCustomerCollection: ['canManageAccounts'],
  canCancelCustomerCollection: ['canManageAccounts'],
  canViewCustomerPhone: ['canView'],
  canViewCustomerAddress: ['canView'],
  canChangeCustomerRoute: ['canManageReps'],
  canActivateCustomerAccount: ['canManageUsers'],
  canSuspendCustomerAccount: ['canManageUsers'],

  // Products & Inventory
  canViewProducts: ['canView'],
  canAddProduct: ['canAdd', 'canManageInventory'],
  canEditProduct: ['canEdit', 'canManageInventory'],
  canDeleteProduct: ['canDelete'],
  canEditPurchasePrice: ['canManagePurchases'],
  canEditSellingPrice: ['canManageInventory'],
  canEditWholesalePrice: ['canManageInventory'],
  canEditRetailPrice: ['canManageInventory'],
  canEditProductQty: ['canManageInventory'],
  canTransferItems: ['canManageWarehouses', 'canCreateStockTransfer'],
  canRecordProductReturn: ['canManageSales', 'canManagePurchases'],
  canViewInventoryData: ['canView', 'canManageInventory'],

  // Representatives & Routes
  canViewRoutes: ['canView', 'canManageReps'],
  canCreateRoute: ['canManageReps'],
  canEditRoute: ['canManageReps'],
  canAssignRouteRep: ['canManageReps'],
  canChangeRouteRep: ['canManageReps'],
  canTransferCustomerRoute: ['canManageReps'],
  canViewRepStatement: ['canManageReps', 'canManageAccounts'],
  canRecordRepCollection: ['canManageAccounts'],
  canViewRepCustody: ['canManageReps', 'canApproveRepCustody'],
  canApproveRepReturns: ['canApproveRepCustody', 'canApprove'],

  // Accounts & Reports
  canViewCashbox: ['canManageCashboxes'],
  canCreateReceiptVoucher: ['canManageCashboxes', 'canManageAccounts'],
  canCreatePaymentVoucher: ['canManageCashboxes'],
  canEditVoucher: ['canManageCashboxes'],
  canViewExpenses: ['canManageCashboxes', 'canManageAccounts'],
  canAddExpense: ['canManageCashboxes'],
  canEditExpense: ['canManageCashboxes'],
  canViewReportsGranular: ['canViewReports'],
  canPrintReports: ['canViewReports', 'canPrint'],
  canExportReports: ['canViewReports', 'canExport'],
  canViewProfits: ['canViewReports'],
  canViewDebts: ['canViewReports', 'canManageAccounts'],

  // Offers & Orders
  canCreateOffer: ['canManageMarketing'],
  canEditOffer: ['canManageMarketing'],
  canDeleteOffer: ['canManageMarketing'],
  canSetOfferPrice: ['canManageMarketing'],
  canViewOrders: ['canView', 'canManageSales'],
  canReviewOrders: ['canManageSales', 'canApprove'],
  canApproveOrdersToInvoice: ['canManageSales', 'canApprove'],
  canCancelOrders: ['canManageSales'],

  // Treasury, Banks, Rep Custody & Financial Transfers (v33)
  canViewCashboxes: ['canManageCashboxes'],
  canCreateCashbox: ['canManageCashboxes'],
  canDeliverCustody: ['canManageCashboxes', 'canManageAccounts'],
  canReceiveCustody: ['canManageCashboxes', 'canManageAccounts'],
  canCreateTreasuryTransfer: ['canManageCashboxes'],
  canApproveTreasuryTransfer: ['canManageCashboxes', 'canApprove'],
  canConfirmTreasuryReceipt: ['canManageCashboxes', 'canReceive'],
  canApproveCustodyExpense: ['canManageCashboxes', 'canApprove'],
  canApproveCustodySettlement: ['canManageCashboxes', 'canApprove'],
  // Special high-sensitivity permission: NO fallback — Admin or explicit true only
  canCancelFinancialTx: [],
  canViewTreasuryReports: ['canViewReports', 'canManageCashboxes'],
  canViewAllCashboxes: ['canManageCashboxes'],

  // System Administration
  canAddEmployee: ['canManageEmployees'],
  canEditEmployee: ['canManageEmployees'],
  canSuspendEmployee: ['canManageEmployees'],
  canCreateUser: ['canManageUsers'],
  canEditUserPermissions: ['canManageUsers'],
  canManageRoles: ['canManageUsers'],
  canManageAppSettings: ['canManageSettings'],
});

export function hasGranularPermission(user, permKey) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  const perms = user.permissions || {};

  // Explicit boolean set by admin ALWAYS wins (strict independent control!)
  if (typeof perms[permKey] === 'boolean') {
    return perms[permKey];
  }

  // Safe backward-compatible fallback for pre-upgrade accounts where granular key is unset
  const fallbacks = GRANULAR_LEGACY_FALLBACKS[permKey];
  if (Array.isArray(fallbacks) && fallbacks.length > 0) {
    return fallbacks.some((legacyKey) => perms[legacyKey] === true);
  }

  return perms[permKey] === true;
}

export function isSuperAdminUser(user) {
  return Boolean(user && (user.role === 'admin' || user.activeRole === 'admin'));
}

export function getGranularPermissionKeys() {
  return Object.keys(GRANULAR_LEGACY_FALLBACKS);
}
