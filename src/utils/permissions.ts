export interface PermissionItemDef {
  key: string;
  labelAr: string;
  labelEn: string;
  legacyFallback?: string[];
}

export interface PermissionSectionDef {
  id: string;
  titleAr: string;
  titleEn: string;
  items: PermissionItemDef[];
}

/**
 * Unified Granular Permissions Registry (8 sections) matching TEJARTY STORE RBAC requirements.
 * Every explicit boolean strictly controls that action independently on both UI and Backend.
 */
export const PERMISSION_SECTIONS: PermissionSectionDef[] = [
  {
    id: 'invoices',
    titleAr: 'صلاحيات الفواتير',
    titleEn: 'Invoices Permissions',
    items: [
      { key: 'canViewInvoices', labelAr: 'مشاهدة الفواتير', labelEn: 'View Invoices', legacyFallback: ['canView', 'canManageSales'] },
      { key: 'canCreateInvoice', labelAr: 'إنشاء فاتورة', labelEn: 'Create Invoice', legacyFallback: ['canAdd', 'canManageSales'] },
      { key: 'canEditInvoice', labelAr: 'تعديل فاتورة', labelEn: 'Edit Invoice', legacyFallback: ['canEdit', 'canManageSales'] },
      { key: 'canDeleteInvoice', labelAr: 'حذف فاتورة', labelEn: 'Delete Invoice', legacyFallback: ['canDelete'] },
      { key: 'canEditInvoiceQty', labelAr: 'تعديل كمية', labelEn: 'Edit Quantity', legacyFallback: ['canEdit', 'canManageSales'] },
      { key: 'canEditInvoicePrice', labelAr: 'تعديل سعر', labelEn: 'Edit Price', legacyFallback: ['canEdit', 'canManageSales'] },
      { key: 'canEditInvoiceDiscount', labelAr: 'تعديل خصم', labelEn: 'Edit Discount', legacyFallback: ['canEdit', 'canManageSales'] },
      { key: 'canEditInvoiceTotal', labelAr: 'تعديل إجمالي', labelEn: 'Edit Total', legacyFallback: ['canEdit'] },
      { key: 'canCancelInvoice', labelAr: 'إلغاء فاتورة', labelEn: 'Cancel Invoice', legacyFallback: ['canDelete'] },
      { key: 'canApproveInvoice', labelAr: 'اعتماد فاتورة', labelEn: 'Approve Invoice', legacyFallback: ['canApprove'] },
      { key: 'canPrintInvoice', labelAr: 'طباعة', labelEn: 'Print', legacyFallback: ['canPrint'] },
      { key: 'canReprintInvoice', labelAr: 'إعادة طباعة', labelEn: 'Reprint', legacyFallback: ['canPrint'] },
    ],
  },
  {
    id: 'customers',
    titleAr: 'صلاحيات العملاء',
    titleEn: 'Customers Permissions',
    items: [
      { key: 'canViewCustomers', labelAr: 'مشاهدة العملاء', labelEn: 'View Customers', legacyFallback: ['canView'] },
      { key: 'canAddCustomer', labelAr: 'إضافة عميل', labelEn: 'Add Customer', legacyFallback: ['canAdd'] },
      { key: 'canEditCustomer', labelAr: 'تعديل عميل', labelEn: 'Edit Customer', legacyFallback: ['canEdit'] },
      { key: 'canDeleteCustomer', labelAr: 'حذف عميل', labelEn: 'Delete Customer', legacyFallback: ['canDelete'] },
      { key: 'canViewCustomerStatement', labelAr: 'مشاهدة كشف الحساب', labelEn: 'View Statement', legacyFallback: ['canView'] },
      { key: 'canViewCustomerBalance', labelAr: 'مشاهدة المديونية', labelEn: 'View Balance/Debt', legacyFallback: ['canView'] },
      { key: 'canViewCustomerPriceHistory', labelAr: 'عرض آخر 3 أسعار بيع للعميل', labelEn: 'View Last 3 Customer Selling Prices' },
      { key: 'canRecordCustomerCollection', labelAr: 'تسجيل تحصيل', labelEn: 'Record Collection', legacyFallback: ['canManageAccounts'] },
      { key: 'canEditCustomerCollection', labelAr: 'تعديل تحصيل', labelEn: 'Edit Collection', legacyFallback: ['canManageAccounts'] },
      { key: 'canCancelCustomerCollection', labelAr: 'إلغاء تحصيل (عكس/تسوية)', labelEn: 'Reverse/Cancel Collection', legacyFallback: ['canManageAccounts'] },
      { key: 'canViewCustomerPhone', labelAr: 'مشاهدة الهاتف', labelEn: 'View Phone', legacyFallback: ['canView'] },
      { key: 'canViewCustomerAddress', labelAr: 'مشاهدة العنوان', labelEn: 'View Address', legacyFallback: ['canView'] },
      { key: 'canChangeCustomerRoute', labelAr: 'تغيير خط السير', labelEn: 'Change Sales Route', legacyFallback: ['canManageReps'] },
      { key: 'canActivateCustomerAccount', labelAr: 'تفعيل حساب عميل', labelEn: 'Activate Customer Account', legacyFallback: ['canManageUsers'] },
      { key: 'canSuspendCustomerAccount', labelAr: 'إيقاف حساب عميل', labelEn: 'Suspend Customer Account', legacyFallback: ['canManageUsers'] },
    ],
  },
  {
    id: 'products',
    titleAr: 'صلاحيات الأصناف والمخزون',
    titleEn: 'Products & Inventory Permissions',
    items: [
      { key: 'canViewProducts', labelAr: 'مشاهدة الأصناف', labelEn: 'View Products', legacyFallback: ['canView'] },
      { key: 'canAddProduct', labelAr: 'إضافة صنف', labelEn: 'Add Product', legacyFallback: ['canAdd', 'canManageInventory'] },
      { key: 'canEditProduct', labelAr: 'تعديل صنف', labelEn: 'Edit Product', legacyFallback: ['canEdit', 'canManageInventory'] },
      { key: 'canDeleteProduct', labelAr: 'حذف صنف', labelEn: 'Delete Product', legacyFallback: ['canDelete'] },
      { key: 'canEditPurchasePrice', labelAr: 'تعديل سعر الشراء', labelEn: 'Edit Purchase Price', legacyFallback: ['canManagePurchases'] },
      { key: 'canEditSellingPrice', labelAr: 'تعديل سعر البيع', labelEn: 'Edit Selling Price', legacyFallback: ['canManageInventory'] },
      { key: 'canEditWholesalePrice', labelAr: 'تعديل سعر الجملة', labelEn: 'Edit Wholesale Price', legacyFallback: ['canManageInventory'] },
      { key: 'canEditRetailPrice', labelAr: 'تعديل سعر التجزئة', labelEn: 'Edit Retail Price', legacyFallback: ['canManageInventory'] },
      { key: 'canEditProductQty', labelAr: 'تعديل الكمية', labelEn: 'Edit Quantity', legacyFallback: ['canManageInventory'] },
      { key: 'canTransferItems', labelAr: 'تحويل الأصناف', labelEn: 'Transfer Items', legacyFallback: ['canManageWarehouses', 'canCreateStockTransfer'] },
      { key: 'canRecordProductReturn', labelAr: 'تسجيل مرتجع', labelEn: 'Record Return', legacyFallback: ['canManageSales', 'canManagePurchases'] },
      { key: 'canViewInventoryData', labelAr: 'مشاهدة بيانات المخزون', labelEn: 'View Inventory Data', legacyFallback: ['canView', 'canManageInventory'] },
    ],
  },
  {
    id: 'routes_reps',
    titleAr: 'صلاحيات المندوبين وخطوط السير',
    titleEn: 'Representatives & Routes Permissions',
    items: [
      { key: 'canViewRoutes', labelAr: 'مشاهدة خطوط السير', labelEn: 'View Routes', legacyFallback: ['canView', 'canManageReps'] },
      { key: 'canCreateRoute', labelAr: 'إنشاء خط سير', labelEn: 'Create Route', legacyFallback: ['canManageReps'] },
      { key: 'canEditRoute', labelAr: 'تعديل خط سير', labelEn: 'Edit Route', legacyFallback: ['canManageReps'] },
      { key: 'canAssignRouteRep', labelAr: 'تعيين مندوب', labelEn: 'Assign Rep', legacyFallback: ['canManageReps'] },
      { key: 'canChangeRouteRep', labelAr: 'تغيير مندوب', labelEn: 'Change Rep', legacyFallback: ['canManageReps'] },
      { key: 'canTransferCustomerRoute', labelAr: 'نقل عميل لخط آخر', labelEn: 'Transfer Customer Route', legacyFallback: ['canManageReps'] },
      { key: 'canViewRepStatement', labelAr: 'مشاهدة كشف حساب مندوب', labelEn: 'View Rep Statement', legacyFallback: ['canManageReps', 'canManageAccounts'] },
      { key: 'canRecordRepCollection', labelAr: 'تسجيل تحصيل مندوب', labelEn: 'Record Rep Collection', legacyFallback: ['canManageAccounts'] },
      { key: 'canViewRepCustody', labelAr: 'مشاهدة العهدة', labelEn: 'View Custody', legacyFallback: ['canManageReps', 'canApproveRepCustody'] },
      { key: 'canApproveRepReturns', labelAr: 'اعتماد المرتجعات', labelEn: 'Approve Returns', legacyFallback: ['canApproveRepCustody', 'canApprove'] },
    ],
  },
  {
    id: 'accounts_reports',
    titleAr: 'صلاحيات الحسابات والتقارير',
    titleEn: 'Accounts & Reports Permissions',
    items: [
      { key: 'canViewCashbox', labelAr: 'مشاهدة الخزينة', labelEn: 'View Cashbox', legacyFallback: ['canManageCashboxes'] },
      { key: 'canCreateReceiptVoucher', labelAr: 'إنشاء سند قبض', labelEn: 'Create Receipt Voucher', legacyFallback: ['canManageCashboxes', 'canManageAccounts'] },
      { key: 'canCreatePaymentVoucher', labelAr: 'إنشاء سند صرف', labelEn: 'Create Payment Voucher', legacyFallback: ['canManageCashboxes'] },
      { key: 'canEditVoucher', labelAr: 'تعديل سند', labelEn: 'Edit Voucher', legacyFallback: ['canManageCashboxes'] },
      { key: 'canViewExpenses', labelAr: 'مشاهدة المصروفات', labelEn: 'View Expenses', legacyFallback: ['canManageCashboxes', 'canManageAccounts'] },
      { key: 'canAddExpense', labelAr: 'إضافة مصروف', labelEn: 'Add Expense', legacyFallback: ['canManageCashboxes'] },
      { key: 'canEditExpense', labelAr: 'تعديل مصروف', labelEn: 'Edit Expense', legacyFallback: ['canManageCashboxes'] },
      { key: 'canViewReportsGranular', labelAr: 'مشاهدة التقارير', labelEn: 'View Reports', legacyFallback: ['canViewReports'] },
      { key: 'canPrintReports', labelAr: 'طباعة التقارير', labelEn: 'Print Reports', legacyFallback: ['canViewReports', 'canPrint'] },
      { key: 'canExportReports', labelAr: 'تصدير التقارير', labelEn: 'Export Reports', legacyFallback: ['canViewReports', 'canExport'] },
      { key: 'canViewProfits', labelAr: 'مشاهدة الأرباح', labelEn: 'View Profits', legacyFallback: ['canViewReports'] },
      { key: 'canViewDebts', labelAr: 'مشاهدة المديونيات', labelEn: 'View Debts', legacyFallback: ['canViewReports', 'canManageAccounts'] },
    ],
  },
  {
    id: 'offers_orders',
    titleAr: 'صلاحيات العروض والطلبات',
    titleEn: 'Offers & Orders Permissions',
    items: [
      { key: 'canCreateOffer', labelAr: 'إنشاء عرض', labelEn: 'Create Offer', legacyFallback: ['canManageMarketing'] },
      { key: 'canEditOffer', labelAr: 'تعديل عرض', labelEn: 'Edit Offer', legacyFallback: ['canManageMarketing'] },
      { key: 'canDeleteOffer', labelAr: 'حذف عرض', labelEn: 'Delete Offer', legacyFallback: ['canManageMarketing'] },
      { key: 'canSetOfferPrice', labelAr: 'تحديد سعر عرض', labelEn: 'Set Offer Price', legacyFallback: ['canManageMarketing'] },
      { key: 'canViewOrders', labelAr: 'مشاهدة الطلبات', labelEn: 'View Orders', legacyFallback: ['canView', 'canManageSales'] },
      { key: 'canReviewOrders', labelAr: 'مراجعة الطلبات', labelEn: 'Review Orders', legacyFallback: ['canManageSales', 'canApprove'] },
      { key: 'canApproveOrdersToInvoice', labelAr: 'اعتماد الفواتير من الطلبات', labelEn: 'Approve Orders to Invoices', legacyFallback: ['canManageSales', 'canApprove'] },
      { key: 'canCancelOrders', labelAr: 'إلغاء الطلبات', labelEn: 'Cancel Orders', legacyFallback: ['canManageSales'] },
    ],
  },
  {
    id: 'treasury_custody',
    titleAr: 'صلاحيات الخزائن والعهد والتحويلات المالية',
    titleEn: 'Treasury, Custody & Transfers Permissions',
    items: [
      { key: 'canViewCashboxes', labelAr: 'مشاهدة الخزائن والحسابات البنكية', labelEn: 'View Cashboxes & Banks', legacyFallback: ['canManageCashboxes'] },
      { key: 'canCreateCashbox', labelAr: 'إنشاء وتعديل وإيقاف الخزائن', labelEn: 'Create/Edit Cashboxes', legacyFallback: ['canManageCashboxes'] },
      { key: 'canDeliverCustody', labelAr: 'تسليم عهدة مالية لمندوب', labelEn: 'Deliver Rep Custody', legacyFallback: ['canManageCashboxes', 'canManageAccounts'] },
      { key: 'canReceiveCustody', labelAr: 'استلام وتوريد عهدة مالية', labelEn: 'Receive Rep Custody', legacyFallback: ['canManageCashboxes', 'canManageAccounts'] },
      { key: 'canCreateTreasuryTransfer', labelAr: 'إنشاء تحويل مالي', labelEn: 'Create Financial Transfer', legacyFallback: ['canManageCashboxes'] },
      { key: 'canApproveTreasuryTransfer', labelAr: 'اعتماد تحويل مالي', labelEn: 'Approve Financial Transfer', legacyFallback: ['canManageCashboxes', 'canApprove'] },
      { key: 'canConfirmTreasuryReceipt', labelAr: 'تأكيد استلام تحويل مالي', labelEn: 'Confirm Transfer Receipt', legacyFallback: ['canManageCashboxes', 'canReceive'] },
      { key: 'canApproveCustodyExpense', labelAr: 'اعتماد مصروف من عهدة مندوب', labelEn: 'Approve Custody Expense', legacyFallback: ['canManageCashboxes', 'canApprove'] },
      { key: 'canApproveCustodySettlement', labelAr: 'اعتماد تسوية أو مرتجع عهدة', labelEn: 'Approve Custody Settlement', legacyFallback: ['canManageCashboxes', 'canApprove'] },
      { key: 'canCancelFinancialTx', labelAr: 'إلغاء معاملة مالية مكتملة بقيد عكسي (خاصة)', labelEn: 'Cancel Financial Tx (Reversal)', legacyFallback: [] },
      { key: 'canViewTreasuryReports', labelAr: 'مشاهدة تقارير الخزائن والعهد والمطابقة', labelEn: 'View Treasury Reports', legacyFallback: ['canViewReports', 'canManageCashboxes'] },
      { key: 'canViewAllCashboxes', labelAr: 'مشاهدة جميع الخزائن والعهد (تجاوز التقييد)', labelEn: 'View All Cashboxes & Custody', legacyFallback: ['canManageCashboxes'] },
    ],
  },
  {
    id: 'system_admin',
    titleAr: 'صلاحيات إدارة النظام',
    titleEn: 'System Administration Permissions',
    items: [
      { key: 'canAddEmployee', labelAr: 'إضافة موظف', labelEn: 'Add Employee', legacyFallback: ['canManageEmployees'] },
      { key: 'canEditEmployee', labelAr: 'تعديل موظف', labelEn: 'Edit Employee', legacyFallback: ['canManageEmployees'] },
      { key: 'canSuspendEmployee', labelAr: 'إيقاف موظف', labelEn: 'Suspend Employee', legacyFallback: ['canManageEmployees'] },
      { key: 'canCreateUser', labelAr: 'إنشاء مستخدم', labelEn: 'Create User', legacyFallback: ['canManageUsers'] },
      { key: 'canEditUserPermissions', labelAr: 'تعديل صلاحيات مستخدم', labelEn: 'Edit User Permissions', legacyFallback: ['canManageUsers'] },
      { key: 'canManageRoles', labelAr: 'إدارة الأدوار', labelEn: 'Manage Roles', legacyFallback: ['canManageUsers'] },
      { key: 'canManageAppSettings', labelAr: 'إعدادات البرنامج', labelEn: 'App Settings', legacyFallback: ['canManageSettings'] },
    ],
  },
];

export function resolveEffectiveGranularPermission(
  permissions: Record<string, any> | undefined,
  item: PermissionItemDef
): boolean {
  if (!permissions) return false;
  if (typeof permissions[item.key] === 'boolean') {
    return permissions[item.key];
  }
  if (Array.isArray(item.legacyFallback) && item.legacyFallback.length > 0) {
    return item.legacyFallback.some((k) => permissions[k] === true);
  }
  return false;
}
