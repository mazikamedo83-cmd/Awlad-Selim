export type UserRole = 
  | 'admin'         // مالك / مسؤول عام
  | 'manager'       // مدير
  | 'accountant'    // محاسب
  | 'sales'         // موظف مبيعات
  | 'warehouse'     // أمين مستودع
  | 'purchasing'    // موظف مشتريات (الاسم المعتمد)
  | 'purchases'     // موظف مشتريات (توافق مع الحسابات القديمة)
  | 'representative'
  | 'customer';// مندوب مبيعات / عميل

export interface UserPermissions {
  canView: boolean;
  canAdd: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canPrint: boolean;
  canExport: boolean;
  canViewReports: boolean;
  canManageSales: boolean;
  canManagePurchases: boolean;
  canCreatePurchase?: boolean;
  canManageInventory: boolean;
  canManageWarehouses: boolean;
  canManageCashboxes: boolean;
  canManageAccounts: boolean;
  canManageReps: boolean;
  canManageTransfers: boolean;
  canManageEmployees: boolean;
  canManageUsers: boolean;
  canManageSettings: boolean;
  canAllowNegativeInventory: boolean;
  canApprove?: boolean;
  canSend?: boolean;
  canReceive?: boolean;
  canReviewRepInvoices?: boolean;
  canViewPersonalAccounts?: boolean;
  canCreatePersonalTx?: boolean;
  canEditPersonalTx?: boolean;
  canApprovePersonalAdjustment?: boolean;
  canCreateStockCount?: boolean;
  canApproveStockCount?: boolean;
  canCreateStockTransfer?: boolean;
  canApproveStockTransfer?: boolean;
  canExecuteStockTransfer?: boolean;
  canApproveRepCustody?: boolean;
  canViewDeletedInvoices?: boolean;
  canManageMarketing?: boolean;
  canManageCategories?: boolean;
  canChangeTaxonomyImages?: boolean;
  canEditPurchasePrice?: boolean;
  canEditWholesalePrice?: boolean;
  canEditRetailPrice?: boolean;
  canEditSalePrice?: boolean;
  canApplyDiscount?: boolean;
  canCancelInvoice?: boolean;
  canViewCustomerPriceHistory?: boolean;
  [key: string]: boolean | undefined;
}

export type ShortcutCategory = 'التنقل' | 'المبيعات والمشتريات' | 'المخزون' | 'العملاء والمالية' | 'عام';

export type ShortcutActionId =
  | 'nav:dashboard'
  | 'nav:new-sale'
  | 'nav:sales'
  | 'nav:new-purchase'
  | 'nav:purchases'
  | 'nav:returns'
  | 'nav:purchase-returns'
  | 'nav:deleted-invoices'
  | 'nav:products'
  | 'nav:product-categories'
  | 'nav:units-settings'
  | 'nav:excel-import'
  | 'nav:abu-selim-import'
  | 'nav:warehouses'
  | 'nav:stock-transfers'
  | 'nav:stock-transfers-fast'
  | 'nav:stock-count'
  | 'nav:stock-adjustments'
  | 'nav:damaged-stock'
  | 'nav:stock-movements'
  | 'nav:customers'
  | 'nav:suppliers'
  | 'nav:cashboxes'
  | 'nav:cashbox-transfer'
  | 'nav:expenses'
  | 'nav:personal-accounts'
  | 'nav:cheques'
  | 'nav:installments'
  | 'nav:reps'
  | 'nav:refresh-sync'
  | 'nav:rep-transfers'
  | 'nav:employees'
  | 'nav:reports'
  | 'nav:users'
  | 'nav:audit-log'
  | 'nav:settings'
  | 'nav:server-settings'
  | 'nav:backup'
  | 'nav:migration'
  | 'nav:shortcuts-settings'
  | 'nav:storefront-manager'
  | 'nav:availability-requests'
  | 'action:save_invoice'
  | 'action:print_document'
  | 'action:focus_product_search'
  | 'action:new_customer'
  | 'action:customer_collection'
  | 'action:add_product'
  | 'action:add_supplier'
  | 'action:add_expense'
  | 'action:cash_deposit'
  | 'action:cash_withdrawal'
  | 'action:new_stock_transfer'
  | 'action:new_sale_invoice'
  | 'action:new_purchase_invoice'
  | 'action:new_sales_return'
  | 'action:new_purchase_return'
  | 'action:new_damaged_stock';

export interface UserShortcutItem {
  id: string;
  actionId: ShortcutActionId | string;
  label: string;
  category: ShortcutCategory | string;
  keyCombo: string;
  enabled: boolean;
}

export type IdentityEntityType =
  | 'user'
  | 'employee'
  | 'customer'
  | 'representative'
  | 'supplier';

export interface IdentityRoleLink {
  id: string;
  identityId: string;
  roleKey: string;
  linkedRecordType: IdentityEntityType | string;
  linkedRecordId: string;
  isPrimary?: boolean;
  status?: 'active' | 'inactive' | string;
  createdAt?: string;
  updatedAt?: string;
}

export interface UnifiedIdentity {
  id: string;
  fullName: string;
  phone?: string;
  normalizedPhone?: string;
  nationalId?: string;
  commercialReg?: string;
  address?: string;
  status?: 'active' | 'inactive' | string;
  notes?: string;
  roles?: IdentityRoleLink[];
  createdAt?: string;
  updatedAt?: string;
}

export interface IdentityConflictCandidate {
  recordType: IdentityEntityType | string;
  recordId: string;
  name?: string;
  phone?: string;
  identityId?: string;
  username?: string;
}

export interface IdentityConflict {
  id: string;
  conflictType: string;
  severity?: 'info' | 'warning' | 'critical' | string;
  identifierKey?: string;
  candidateRecords: IdentityConflictCandidate[];
  status: 'pending_review' | 'resolved' | 'dismissed' | string;
  resolutionNotes?: string;
  resolvedBy?: string | null;
  resolvedAt?: string | null;
  createdAt?: string;
}

export interface User {
  id: string;
  fullName: string;
  username: string;
  passwordHash: string;
  phone: string;
  role: UserRole;
  jobTitle: string;
  department: string;
  address?: string;
  notes?: string;
  identityId?: string;
  employeeId?: string;
  activeRole?: UserRole | string;
  additionalRoles?: string[];
  isActive: boolean;
  mustChangePassword?: boolean;
  lastLogin?: string;
  permissions: UserPermissions;
  shortcuts?: UserShortcutItem[];
  createdAt: string;
}

export type SaleChannel = 'wholesale' | 'retail';
export type OfferSaleChannelScope = 'wholesale' | 'retail' | 'both';
export type MarketingOfferConflictPolicy = 'highest_discount' | 'highest_priority' | 'allow_stacking';
export type MarketingBannerPlacement =
  | 'hero'
  | 'mid'
  | 'secondary'
  | 'home_hero'
  | 'home_mid'
  | 'deals_top'
  | 'category_top'
  | 'featured_sidebar';

export interface MarketingBundleItem {
  productId: string;
  unit?: string;
  quantity: number;
  offerUnitPrice?: number;
}

export interface ProductUnit {
  id: string;
  name: string;        // مثلا: كرتونة، باكت، قطعة، كيلو
  conversionFactor: number; // كم تحتوي من الوحدة الصغرى الأساسية
  sellingPrice: number;
  wholesaleSellingPrice?: number;
  retailSellingPrice?: number;
  purchasePrice: number;
  barcode?: string;
}

export interface ProductGroup {
  id: string;
  name: string;
  description?: string;
  image?: string;
  clearImage?: boolean;
  sortOrder?: number;
  status: 'active' | 'suspended';
  createdAt: string;
  updatedAt?: string;
}

export interface ProductCategory {
  id: string;
  name: string;
  groupId?: string;
  groupName?: string;
  description?: string;
  image?: string;
  clearImage?: boolean;
  sortOrder?: number;
  status: 'active' | 'suspended';
  createdAt: string;
  updatedAt?: string;
}

export interface WholesalePriceTier {
  id: string;
  name: string;
  minQty: number;
  unitName?: string;
  price: number;
}

export interface Product {
  id: string;
  code: string;
  barcode: string;
  name: string;
  category: string;
  categoryId?: string;
  groupId?: string;
  groupName?: string;
  brandId?: string;
  brand?: string;
  shortDescription?: string;
  baseUnit: string;     // الوحدة المسجلة للصنف
  unitId?: string;      // معرف الوحدة في كتالوج الوحدات المسجلة
  units: ProductUnit[]; // وحدات البيع والعبوة
  wholesaleTiers?: WholesalePriceTier[]; // مستويات تسعير الجملة
  size?: string;        // المقاس عند الحاجة
  color?: string;       // اللون عند الحاجة
  class1?: string;      // التصنيف 1 المستقل عند الحاجة
  class2?: string;      // التصنيف 2 المستقل عند الحاجة
  purchasePrice: number;
  sellingPrice: number;
  wholesaleSellingPrice?: number;
  retailSellingPrice?: number;
  wholesaleVisible?: boolean;
  retailVisible?: boolean;
  isFeatured?: boolean;
  minStockLevel: number;
  reorderLevel?: number;
  stockPerWarehouse: Record<string, number>; // warehouseId -> quantity in base unit
  image?: string;
  imageUrl?: string;
  clearImage?: boolean;
  inStock?: boolean;
  isAvailableForOrder?: boolean;
  availableQty?: number;
  status: 'active' | 'archived'; // active = نشط، archived = موقوف منطقياً
  notes?: string;
  importBatchId?: string;
  importedFromFile?: boolean;
  sourceFileName?: string;
  version?: number;
  updatedAt?: string;
  createdAt: string;
  syncStatus?: SyncQueueStatus | 'synced';
}

export interface Warehouse {
  id: string;
  name: string;
  code: string;
  location: string;
  managerName?: string;
  manager?: string;
  phone?: string;
  isDefault: boolean;
  isRepWarehouse?: boolean;
  status?: 'active' | 'suspended'; // إيقاف المستودع وفق الصلاحيات
  version?: number;
  updatedAt?: string;
}

export interface CustomerPhoneEntry {
  id: string;
  phone: string;
  number?: string;
  label?: string;
  isPrimary?: boolean;
}

export interface Customer {
  id: string;
  code: string;
  name: string;
  phone: string;
  phones?: CustomerPhoneEntry[];
  identityId?: string;
  userId?: string; // حساب الدخول المرتبط بالعميل
  assignedRepId?: string;
  assignedRep?: {
    id: string;
    name: string;
    phone?: string;
  } | null;
  allowedRepIds?: string[];
  secondaryPhone?: string; // رقم هاتف إضافي
  shopName?: string;       // اسم المحل
  shopPhoto?: string;      // صورة المحل
  clearShopPhoto?: boolean;
  governorate?: string;    // المحافظة
  governorateId?: string;
  area?: string;           // المنطقة
  city?: string;           // المدينة
  cityId?: string;
  neighborhoodId?: string;
  neighborhoodName?: string;
  geoCoordinates?: string; // الموقع الجغرافي / إحداثيات GPS أو رابط خرائط
  latitude?: number;
  longitude?: number;
  locationCapturedAt?: string;
  favoriteProductIds?: string[];
  address: string;
  photo?: string;
  notes?: string;
  openingBalance: number; // موجب = عليه دين للشركة، سالب = له رصيد دائن
  currentBalance: number;
  creditLimit?: number;
  allowCredit?: boolean;
  scheduledCollectionEnabled?: boolean;
  customerGroup?: string;
  defaultSaleChannel?: SaleChannel;
  status: 'active' | 'blocked';
  salesRouteId?: string;
  salesRouteName?: string;
  routeAssignmentStatus?: 'auto_assigned' | 'manual_assigned' | 'unassigned';
  proposedRouteId?: string;
  accountStatus?: CustomerAccountStatus;
  minOrderAmount?: number | null;
  nationalId?: string;
  activationNotes?: string;
  activatedByUserId?: string;
  activatedAt?: string;
  contactRequestCount?: number;
  lastContactRequestedAt?: string | null;
  rejectionReason?: string;
  rejectedByUserId?: string | null;
  rejectedAt?: string | null;
  activationLogs?: Array<{
    id: string;
    action: string;
    previousStatus?: string | null;
    newStatus?: string | null;
    reason?: string;
    actorName?: string;
    createdAt?: string | null;
  }>;
  // التاريخ الفعلي لأسعار الشراء السابقة لكل منتج: productId -> prices array [oldest to newest]
  priceHistory: Record<string, Array<number | CustomerPriceHistoryEntry>>;
  importBatchId?: string;
  importedFromFile?: boolean;
  sourceFileName?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  originDeviceId?: string;
  version?: number;
  updatedAt?: string;
  createdAt: string;
}
export type CustomerAccountStatus =
  | 'pending_review'
  | 'pending_activation'
  | 'active'
  | 'suspended'
  | 'rejected';

export interface RouteNeighborhoodBinding {
  id: string;
  name: string;
  cityId: string;
  governorateId: string;
  isActiveBinding?: boolean;
}

export interface UnmappedGeoArea {
  governorateId?: string | null;
  governorateName: string;
  cityId?: string | null;
  cityName: string;
  neighborhoodId?: string | null;
  neighborhoodName: string;
  customerCount: number;
  sampleCustomers?: string[];
}

export interface SalesRoute {
  id: string;
  name: string;
  description?: string;
  status: 'active' | 'inactive';
  visibleOnRegistration?: boolean;
  representativeId?: string;
  representativeName?: string;
  governorateId?: string;
  governorateName?: string;
  cityId?: string;
  cityName?: string;
  neighborhoods?: RouteNeighborhoodBinding[];
  neighborhoodIds?: string[];
  neighborhoodCount?: number;
  customerCount?: number;
  createdByUserId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface CustomerRouteHistoryEntry {
  id: string;
  customerId: string;
  fromRouteId?: string;
  fromRouteName?: string;
  toRouteId?: string;
  toRouteName?: string;
  changedByUserId?: string;
  changedByName?: string;
  reason?: string;
  changedAt: string;
}
export interface Supplier {
  id: string;
  code: string;
  name: string;
  companyName?: string;
  phone: string;
  secondaryPhone?: string;
  address: string;
  governorate?: string;
  area?: string;
  contactInfo?: string;
  identityId?: string;
  userId?: string;
  notes?: string;
  openingBalance: number; // موجب = له مستحقات علينا، سالب = دفع زيادة
  currentBalance: number;
  status?: 'active' | 'suspended'; // حالة المورد: نشط / موقوف
  importBatchId?: string;
  importedFromFile?: boolean;
  sourceFileName?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  version?: number;
  updatedAt?: string;
  createdAt: string;
}

export interface InlinePurchaseNewProduct {
  name: string;
  barcode?: string;
  code?: string;
  groupId?: string;
  groupName?: string;
  groupImage?: string;
  categoryId?: string;
  category?: string;
  categoryImage?: string;
  unitId?: string;
  baseUnit?: string;
  class1?: string;
  class2?: string;
  purchasePrice?: number;
  sellingPrice?: number;
  wholesaleSellingPrice?: number;
  retailSellingPrice?: number;
  wholesaleVisible?: boolean;
  retailVisible?: boolean;
  minStockLevel?: number;
  image?: string;
}

export interface InvoiceItem {
  productId: string;
  productCode?: string;
  productName: string;
  barcode: string;
  groupId?: string;
  groupName?: string;
  categoryId?: string;
  categoryName?: string;
  /** Immutable product details captured when the invoice line is saved. */
  productSnapshot?: {
    brand?: string;
    flavor?: string;
    class1?: string;
    class2?: string;
    color?: string;
    size?: string;
  };
  unit: string;
  unitFactor: number;
  quantity: number;
  unitPrice: number;
  regularUnitPrice?: number;
  sellingPrice?: number;
  purchasePriceAtTime: number;
  discount: number; // خصم بالجنيه لكل بند
  offerDiscount?: number;
  appliedOfferId?: string;
  isFreeGift?: boolean;
  giftSourceOfferId?: string;
  total: number;
  newProduct?: InlinePurchaseNewProduct;
}

export interface InvoicePayment {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  amount: number;
  date: string;
  paymentMethod: 'cash' | 'bank' | 'cheque';
  cashboxId: string;
  cashboxName: string;
  notes?: string;
  createdBy: string;
  createdAt: string;
}

export interface InvoiceEditHistoryEntry {
  operationId?: string;
  editedBy: string;
  editedByUserId?: string;
  editedAt: string;
  reason?: string;
  before?: {
    date?: string;
    grandTotal?: number;
    discountTotal?: number;
    itemsCount?: number;
  };
  after?: {
    date?: string;
    grandTotal?: number;
    discountTotal?: number;
    itemsCount?: number;
  };
}

export type InvoiceDispatchStatus = 'draft' | 'sent' | 'received' | 'rejected' | 'confirmed';

export interface InvoiceDispatchHistoryEntry {
  id?: string;
  action: 'created' | 'sent' | 'resent' | 'received' | 'rejected' | 'confirmed' | 'edited';
  by: string;
  byUserId?: string;
  at: string;
  recipientUserId?: string;
  recipientName?: string;
  reason?: string;
  notes?: string;
}

export interface PurchaseReceiverOption {
  id: string;
  fullName: string;
  role: UserRole | string;
  jobTitle?: string;
}

export interface Invoice {
  id: string;
  invoiceNumber: string;
  type: 'sales' | 'purchase' | 'quote';
  date: string;
  customerId?: string;
  customerName?: string;
  customerPhone?: string;
  salesRouteId?: string;
  salesRouteName?: string;
  supplierId?: string;
  supplierName?: string;
  representativeId?: string;
  representativeName?: string;
  warehouseId: string;
  warehouseName: string;
  items: InvoiceItem[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
  paidAmount: number;
  paidAtInvoice?: number;
  appliedAdvanceAmount?: number;
  remainingAmount: number;
  paymentType: 'cash' | 'credit' | 'partial';
  paymentMethod: 'cash' | 'bank' | 'cheque';
  cashboxId: string;
  saleChannel?: SaleChannel;
  offerDiscountTotal?: number;
  cartOfferId?: string;
  cartOfferDiscount?: number;
  appliedOfferIds?: string[];
  appliedOffersSnapshot?: Array<Record<string, unknown>>;
  status: 'draft' | 'confirmed' | 'cancelled';
  isRepPurchase?: boolean;
  dispatchStatus?: InvoiceDispatchStatus;
  sentBy?: string;
  sentByUserId?: string;
  sentAt?: string;
  recipientUserId?: string;
  recipientName?: string;
  receivedBy?: string;
  receivedByUserId?: string;
  receivedAt?: string;
  rejectedBy?: string;
  rejectedByUserId?: string;
  rejectedAt?: string;
  rejectionReason?: string;
  dispatchHistory?: InvoiceDispatchHistoryEntry[];
  reviewStatus?: 'not_required' | 'needs_review' | 'reviewed';
  reviewedBy?: string;
  reviewedAt?: string;
  reviewNotes?: string;
  editedBy?: string;
  editedAt?: string;
  editHistory?: InvoiceEditHistoryEntry[];
  cancelledBy?: string;
  cancelledAt?: string;
  cancelReason?: string;
  convertedFromQuoteId?: string;
  convertedFromQuoteNumber?: string;
  convertedInvoiceId?: string;
  notes?: string;
  printCount?: number;
  payments?: InvoicePayment[]; // دفعات متعددة مسجلة على نفس الفاتورة
  linkedRepTransferId?: string; // معرف طلب تحويل عهدة المندوب المرتبط
  linkedRepTransferNumber?: string; // رقم طلب تحويل عهدة المندوب المرتبط
  linkedCustomerOrderId?: string; // معرف طلب العميل المرتبط (1:1)
  localId?: string;
  operationId?: string;
  originDeviceId?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  version?: number;
  updatedAt?: string;
  createdBy: string;
  createdByUserId?: string;
  createdByName?: string;
  actorIdentityId?: string;
  actorEmployeeId?: string;
  actingRole?: string;
  createdAt: string;
  returnedQuantityByItem?: Record<string, number>;
}

export interface InvoiceReturnItem {
  productId: string;
  productName: string;
  groupId?: string;
  groupName?: string;
  categoryId?: string;
  categoryName?: string;
  unit: string;
  unitFactor?: number;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface InvoiceReturn {
  id: string;
  returnNumber: string;
  type: 'sales_return' | 'purchase_return';
  originalInvoiceId: string;
  originalInvoiceNumber: string;
  relatedDocType?: string;
  relatedDocId?: string;
  relatedDocNumber?: string;
  date: string;
  partyId: string; // customerId or supplierId
  partyName: string;
  warehouseId: string;
  warehouseName: string;
  items: InvoiceReturnItem[];
  grandTotal: number;
  refundType: 'cash' | 'balance';
  cashboxId?: string;
  reason: string;
  notes?: string;
  linkedRepTransferId?: string;
  linkedRepTransferNumber?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  createdBy: string;
  createdByUserId?: string;
  createdAt: string;
}

export interface PurchaseReturnRequestItem {
  productId: string;
  productName: string;
  unit: string;
  unitFactor?: number;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface PurchaseReturnRequest {
  id: string;
  requestNumber: string;
  date: string;
  originalInvoiceId: string;
  originalInvoiceNumber: string;
  supplierId: string;
  supplierName: string;
  warehouseId: string;
  warehouseName: string;
  representativeId?: string;
  representativeName?: string;
  requestedByUserId: string;
  requestedByName: string;
  items: PurchaseReturnRequestItem[];
  grandTotal: number;
  refundType: 'balance' | 'cash';
  cashboxId?: string;
  reason: string;
  notes?: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedByUserId?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  rejectionReason?: string;
  approvedReturnId?: string;
  approvedReturnNumber?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  createdAt: string;
  updatedAt?: string;
}

export interface SalesReturnRequestItem {
  productId: string;
  productName: string;
  unit: string;
  unitFactor?: number;
  quantity: number;
  unitPrice: number;
  total: number;
}

export interface SalesReturnRequest {
  id: string;
  requestNumber: string;
  date: string;
  originalInvoiceId: string;
  originalInvoiceNumber: string;
  customerId: string;
  customerName: string;
  warehouseId: string;
  warehouseName: string;
  representativeId?: string;
  representativeName?: string;
  requestedByUserId: string;
  requestedByName: string;
  items: SalesReturnRequestItem[];
  grandTotal: number;
  refundType: 'cash' | 'balance';
  cashboxId?: string;
  reason: string;
  notes?: string;
  status: 'pending' | 'approved' | 'rejected';
  reviewedByUserId?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  rejectionReason?: string;
  approvedReturnId?: string;
  approvedReturnNumber?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  createdAt: string;
  updatedAt?: string;
}

export interface Cashbox {
  id: string;
  name: string;
  type: 'cashbox' | 'bank';
  accountCode?: string;
  subtype?: string;
  status?: 'active' | 'suspended';
  accountNumber?: string;
  openingBalance?: number;
  currentBalance?: number;
  balanceHidden?: boolean;
  isDefault: boolean;
  isPrimary?: boolean;
  isArchived?: boolean;
  archivedAt?: string;
  version?: number;
  updatedAt?: string;
}

export type FinancialTransactionType =
  | 'income'             // إيراد / سند قبض
  | 'expense'            // مصروف / سند صرف
  | 'deposit'            // إيداع بنكي
  | 'withdrawal'         // سحب
  | 'transfer'           // تحويل بين الخزائن
  | 'customer_payment'   // تحصيل من عميل
  | 'supplier_payment'   // سداد لمورد
  | 'salary_payout'      // صرف راتب
  | 'rep_transfer'       // تحويل مندوب معتمد
  | 'sales_return_refund'; // رد قيمة مرتجع مبيعات نقدي

export interface FinancialTransaction {
  id: string;
  transactionNumber: string;
  date: string;
  type: FinancialTransactionType;
  cashboxId: string;
  cashboxName: string;
  targetCashboxId?: string;
  targetCashboxName?: string;
  amount: number;
  category: string;
  relatedDocType?: 'sales' | 'purchase' | 'sales_return' | 'purchase_return' | 'rep_transfer' | 'salary' | 'manual' | 'order_advance';
  relatedDocId?: string;
  relatedDocNumber?: string;
  partyId?: string;
  partyName?: string;
  paymentMethod?: 'cash' | 'bank' | 'cheque';
  description: string;
  notes?: string;
  linkedRepTransferId?: string;
  linkedRepTransferNumber?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  createdBy: string;
  createdByUserId?: string;
  createdAt: string;
}

export type ChequeStatus = 'new' | 'pending' | 'collected' | 'rejected' | 'returned';

export interface Cheque {
  id: string;
  chequeNumber: string;
  type: 'incoming' | 'outgoing';
  bankName: string;
  amount: number;
  issueDate: string;
  dueDate: string;
  partyId?: string;
  partyName: string;
  relatedDocNumber?: string;
  status: ChequeStatus;
  cashboxId?: string;
  notes?: string;
  collectedDate?: string;
  createdAt: string;
}

export interface InstallmentPaymentRecord {
  transactionId: string;
  transactionNumber: string;
  amount: number;
  date: string;
  createdAt?: string;
  paymentMethod?: string;
  cashboxId?: string;
  cashboxName?: string;
  recordedByUserId?: string;
  recordedByName?: string;
  recordedByRole?: string;
  notes?: string;
}

export interface InstallmentItem {
  id: string;
  installmentNumber: number;
  dueDate: string;
  amount: number;
  paidAmount: number;
  remainingAmount?: number;
  status: 'pending' | 'partial' | 'paid' | 'overdue';
  paidDate?: string;
  payments?: InstallmentPaymentRecord[];
  notes?: string;
}

export interface InstallmentAuditEntry {
  id: string;
  action: string;
  at: string;
  byUserId?: string;
  byName?: string;
  itemId?: string;
  installmentNumber?: number;
  oldAmount?: number;
  newAmount?: number;
  oldDueDate?: string;
  newDueDate?: string;
  amount?: number;
  transactionNumber?: string;
  cashboxName?: string;
  reason?: string;
  details?: string;
}

export type PaymentPlanIntervalType = 'daily' | 'every_2_days' | 'every_4_days' | 'weekly' | 'custom_days';

export interface InstallmentSchedule {
  id: string;
  scheduleNumber: string;
  customerId: string;
  customerName: string;
  invoiceId?: string;
  invoiceNumber?: string;
  totalAmount: number;
  paidAmount: number;
  remainingAmount: number;
  numberOfInstallments?: number;
  intervalType?: PaymentPlanIntervalType;
  intervalDays?: number;
  startDate?: string;
  status?: 'active' | 'completed';
  items: InstallmentItem[];
  auditLog?: InstallmentAuditEntry[];
  notes?: string;
  createdBy?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface Representative {
  id: string;
  code?: string;
  name: string;
  phone: string;
  vehicleNumber?: string;
  identityId?: string;
  userId?: string; // حساب الدخول المرتبط
  employeeId?: string;
  warehouseId?: string;
  openingBalance?: number;
  currentBalance?: number;
  balanceHidden?: boolean;
  commissionRate?: number;
  notes?: string;
  status: 'active' | 'inactive';
  version?: number;
  updatedAt?: string;
}

export type RepTransferStatus = 
  | 'new'               // جديد
  | 'awaiting_receipt'  // قيد الاستلام
  | 'received'          // تم الاستلام
  | 'rejected'          // مرفوض
  | 'cancelled';        // ملغى

export interface RepTransferTarget {
  id: string;
  name: string;
  warehouseId?: string;
  status: 'active' | 'inactive';
}

export interface RepTransfer {
  id: string;
  transferNumber: string; // ترقيم تسلسلي فريد
  date: string;
  timestamp: string;
  direction: 'owner_to_rep' | 'rep_to_owner' | 'rep_to_rep'; // اتجاه التحويل
  senderId: string;
  senderName: string;
  receiverId: string;
  receiverName: string;
  amount: number;
  cashboxId: string; // الخزينة المتأثرة للفرع
  cashboxName: string;
  notes?: string;
  status: RepTransferStatus;
  sentAt: string;
  confirmedAt?: string;
  rejectedAt?: string;
  rejectionReason?: string;
  confirmedBy?: string;
  linkedRepTransferId?: string;
  linkedRepTransferNumber?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  auditTrail: Array<{
    timestamp: string;
    action: string;
    user: string;
    note?: string;
  }>;
}

export interface Employee {
  id: string;
  code: string;
  name: string;
  phone: string;
  jobTitle: string;
  department: string;
  nationalId?: string;
  identityId?: string;
  userId?: string;
  hireDate: string;
  status: 'active' | 'suspended';
  notes?: string;
}

export interface ExpenseIncomeRecord {
  id: string;
  recordNumber: string;
  type: 'expense' | 'income';
  category: string;
  amount: number;
  date: string;
  cashboxId: string;
  cashboxName: string;
  paymentMethod: string;
  recipientOrPayer: string;
  notes?: string;
  attachmentName?: string;
  linkedRepTransferId?: string;
  linkedRepTransferNumber?: string;
  relatedDocType?: string;
  relatedDocId?: string;
  relatedDocNumber?: string;
  syncStatus?: SyncQueueStatus | 'synced';
  createdBy: string;
  createdAt: string;
}

export interface StockMovement {
  id: string;
  date: string;
  type: 'opening' | 'purchase' | 'sale' | 'sale_return' | 'purchase_return' | 'transfer_in' | 'transfer_out' | 'adjustment' | 'damaged';
  productId: string;
  productName: string;
  warehouseId: string;
  warehouseName: string;
  targetWarehouseId?: string;
  targetWarehouseName?: string;
  quantity: number; // in base unit
  unitCost: number;
  referenceId?: string;
  referenceNumber?: string;
  notes?: string;
  createdBy: string;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  timestamp: string;
  userId: string;
  userName: string;
  action: string;
  module: string;
  recordId?: string;
  details: string;
}

export type NetworkSyncStatus = 'connected' | 'disconnected' | 'synchronizing' | 'pending' | 'error';

export interface BranchSettingItem {
  id: string;
  name: string;
  code: string;
  branchNumber?: string;
  phone?: string;
  address?: string;
  warehouseId?: string;
  cashboxId?: string;
  isDefault?: boolean;
  isActive?: boolean;
}

export interface UnitCatalogItem {
  id: string;
  name: string;
  shortCode?: string;
  defaultConversionFactor?: number;
  notes?: string;
  status?: 'active' | 'suspended';
  createdAt?: string;
  updatedAt?: string;
}

export interface PrinterSettingItem {
  id: string;
  name: string;
  role: 'a4' | 'cashier_thermal80' | 'cashier_thermal58' | 'barcode_label';
  paperWidthMm: number;
  ipOrPort: string;
  copies: number;
  isDefault?: boolean;
  isActive?: boolean;
}

export type RepPhonePrintPlacement = 'header' | 'party_box' | 'footer';

export interface RepPhonePrintConfig {
  showInPrint: boolean;
  defaultPhone?: string;
  label?: string;
  placement: RepPhonePrintPlacement;
}

export type CustomPrintFieldType = 'text' | 'number' | 'phone' | 'date';
export type CustomPrintFieldPlacement = 'header' | 'company_info' | 'party_info' | 'footer';
export type CustomPrintDocType = 'all' | 'sales' | 'purchase' | 'quote' | 'return' | 'statement' | 'custody';

export interface CustomPrintField {
  id: string;
  label: string;
  value: string;
  type: CustomPrintFieldType;
  placement: CustomPrintFieldPlacement;
  docTypes: CustomPrintDocType[];
  visible: boolean;
  order: number;
}

export interface ExtraSettingsConfig {
  branches?: BranchSettingItem[];
  unitsCatalog?: UnitCatalogItem[];
  barcodeConfig?: {
    labelWidthMm: number;
    labelHeightMm: number;
    showCompanyName: boolean;
    showProductCode: boolean;
    showPrice: boolean;
    prefix: string;
  };
  printers?: PrinterSettingItem[];
  invoiceTemplate?: {
    showLogo: boolean;
    showCompanyName?: boolean;
    showCompanyAddress?: boolean;
    showCompanyPhones?: boolean;
    showPreviousBalance: boolean;
    showRemainingBalance: boolean;
    showSignatureBoxes: boolean;
    footerText: string;
    repPhoneConfig?: RepPhonePrintConfig;
    customPrintFields?: CustomPrintField[];
  };
  mobileConfig?: {
    enableCustomerApp: boolean;
    enableRepApp: boolean;
    allowCustomerPriceView: boolean;
    requireOrderApproval: boolean;
  };
  onlineSyncConfig?: {
    autoSyncEnabled: boolean;
    syncIntervalSeconds: number;
    mandatorySendEnabled?: boolean;
    mandatorySendIntervalMinutes?: number;
    cloudEndpointUrl?: string;
  };
  shortcuts?: Array<{ keyCombo: string; actionLabel: string; targetPage: string }>;
  servicesConfig?: {
    enableBarcodeScanner: boolean;
    enableAutoBackup: boolean;
    enableWhatsAppAlerts: boolean;
    whatsappNumber?: string;
  };
  connectionConfig?: ConnectionProfilesConfig;
  roleDefaultPermissions?: RoleDefaultPermissionPresets;
  storefrontDraft?: StorefrontConfig;
  storefrontPublished?: StorefrontConfig;
  salesIndicators?: SalesIndicatorsSettings;
  thermalPrinter?: ThermalPrinterSettings;
  dualInvoicePrintSettings?: {
    rep?: DualInvoiceCopyLayoutConfig;
    customer?: DualInvoiceCopyLayoutConfig;
    admin?: DualInvoiceCopyLayoutConfig;
  };
}

export interface DualInvoiceDesignerElementConfig {
  id: string;
  type: 'text' | 'image' | 'divider' | 'box' | 'field';
  label?: string;
  text?: string;
  imageUrl?: string;
  dataSource?:
    | 'none'
    | 'customerName'
    | 'customerPhone'
    | 'customerAddress'
    | 'repName'
    | 'issuedBy'
    | 'warehouseName'
    | 'invoiceNumber'
    | 'invoiceDate'
    | 'invoiceTime'
    | 'saleChannelLabel'
    | 'paymentTypeLabel'
    | 'statusLabel'
    | 'itemsCount'
    | 'totalPieces'
    | 'subtotal'
    | 'discountTotal'
    | 'grandTotal'
    | 'paidAmount'
    | 'remainingAmount'
    | 'previousBalance'
    | 'currentBalance'
    | 'companyName'
    | 'companyPhones'
    | 'companyAddress'
    | 'notes';
  placement?: 'header' | 'meta' | 'after_table' | 'totals' | 'footer';
  align?: 'right' | 'center' | 'left';
  fontFamily?: string;
  fontSizePx?: number;
  bold?: boolean;
  color?: string;
  bgColor?: string;
  borderWidthPx?: number;
  paddingPx?: number;
  marginTopPx?: number;
  marginBottomPx?: number;
  offsetXPx?: number;
  offsetYPx?: number;
  widthPct?: number;
  heightPx?: number;
  visible?: boolean;
}

export interface DualInvoiceCopyLayoutConfig {
  marginTopMm: number;
  marginBottomMm: number;
  marginRightMm: number;
  marginLeftMm: number;
  fontFamily?: string;
  fontSizePx: number;
  headerFontSizePx: number;
  metaFontSizePx?: number;
  totalsFontSizePx?: number;
  rowHeightPx: number;
  lineHeight?: number;
  columnGapPx?: number;
  spacingPx: number;
  tableToTotalsSpacingPx?: number;
  columnWidthsPct: number[];
  columnOrder?: number[];
  columnLabels?: string[];
  hiddenColumns?: number[];
  textAlign: 'right' | 'center' | 'left';
  numberAlign: 'right' | 'center' | 'left';
  wrapText: boolean;
  logoSizePx: number;
  showTotalPieces?: boolean;
  showLastThreePrices?: boolean;
  hiddenFields?: Array<Exclude<NonNullable<DualInvoiceDesignerElementConfig['dataSource']>, 'none'>>;
  sectionOffsets?: Partial<Record<'header' | 'meta' | 'table' | 'totals' | 'footer', { x: number; y: number }>>;
  customElements?: DualInvoiceDesignerElementConfig[];
  sectionOrder?: string[];
  paperLayouts?: Partial<Record<'a4' | 'thermal80' | 'thermal58', Partial<Omit<DualInvoiceCopyLayoutConfig, 'paperLayouts'>>>>;
}

export type ThermalTransportMode = 'auto' | 'driver' | 'escpos_raster';
export type ThermalConnectionType = 'usb' | 'usb_otg' | 'lan' | 'bluetooth' | 'virtual' | 'system' | 'unknown';

export interface ThermalLayoutProfile {
  /** Page margins in mm (effective on thermal & preview) */
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
  /** Base body font size in px */
  fontSizePx: number;
  /** Table header font size in px */
  tableHeaderSizePx: number;
  /** Table row vertical padding / minimum height in px */
  rowHeightPx: number;
  /** Gap between item blocks / rows in px */
  rowGapPx: number;
  /** Horizontal gap between columns in px */
  columnGapPx: number;
  /** Spacing between header and items table in px */
  headerToTableGapPx: number;
  /** Spacing between items table and totals box in px */
  tableToTotalsGapPx: number;
  /** Spacing between sections/groups in px */
  sectionGapPx: number;
  /** Default text alignment */
  textAlign: 'right' | 'center' | 'left';
  /** Allow long Arabic product/customer names to wrap without clipping */
  wrapLongNames: boolean;
  /** Column width percentages summing ~100% */
  colWidths: {
    itemPct: number;
    qtyPct: number;
    pricePct: number;
    totalPct: number;
  };
}

export interface ThermalPrinterSettings {
  /** Target hardware profile identifier */
  targetModel: string;
  /** Selected OS / USB printer identifier (empty = auto-detect XP-Q805K / compatible XP-Q808K or ask user; never silently hijack unrelated printer) */
  defaultPrinterName: string;
  /** Nominal paper roll / sheet width in mm (80mm default for Xprinter XP-Q805K / compatible XP-Q808K, 58mm, or 210mm A4) */
  paperWidthMm: number;
  /** Actual printable inner width in mm (~72mm default on XP-Q805K; freely editable e.g. 55mm without clamping to 60) */
  printableWidthMm: number;
  /** Font scale multiplier applied identically to preview & print output (0.6 – 2.0) */
  fontScale: number;
  /** Print density level (1=light, 2=normal, 3=dark, 4=extra dark) for thermal raster/driver */
  density: 1 | 2 | 3 | 4;
  /** Default number of copies (1 – 20) */
  copies: number;
  /** Enable automatic paper cutter when supported by hardware */
  autoCut: boolean;
  /** Extra trailing paper feed in mm so auto-cutter never clips the final footer line */
  bottomFeedMm: number;
  /** Preferred dispatch mode: auto (driver on Windows, USB OTG fallback on Android), driver, or escpos_raster */
  transportMode: ThermalTransportMode;
  /** Rasterize HTML to monochrome bitmap before ESC/POS transmission to guarantee connected Arabic shaping */
  useArabicRasterForEscPos: boolean;
  /** Attempt silent spooling when a verified printer is selected on Windows Electron */
  silentPrint: boolean;
  /** Printer resolution in DPI (203 DPI standard on XP-Q805K) */
  dpi: number;
  /** Independent layout profile for Representative Preparation Invoice */
  repLayout?: ThermalLayoutProfile;
  /** Independent layout profile for Customer Invoice */
  customerLayout?: ThermalLayoutProfile;
  updatedAt?: string;
}

export type SalesIndicatorVisibilityMode = 'auto' | 'show' | 'hide';

export interface SalesIndicatorsSettings {
  retailMode: SalesIndicatorVisibilityMode;
  combinedMode: SalesIndicatorVisibilityMode;
  updatedAt?: string;
  updatedBy?: string;
}

export type ThemePreference = 'light' | 'dark' | 'system';
export type LanguagePreference = 'ar' | 'en';
export type StorefrontTargetType = 'product' | 'category' | 'offers' | 'internal_page' | 'none';

export interface StorefrontBanner {
  id: string;
  title: string;
  subtitle?: string;
  imageUrl: string;
  targetType: StorefrontTargetType;
  targetId?: string;
  sortOrder: number;
  isActive: boolean;
  startsAt?: string;
  endsAt?: string;
}

export interface StorefrontShortcut {
  id: string;
  label: string;
  iconKey: string;
  targetType: StorefrontTargetType;
  targetId?: string;
  sortOrder: number;
  isActive: boolean;
}

export interface StorefrontOffer {
  id: string;
  title: string;
  productId: string;
  unit?: string;
  promoPrice: number;
  badgeText?: string;
  startsAt?: string;
  endsAt?: string;
  sortOrder: number;
  isActive: boolean;
}

export interface StorefrontImageCategorySetting {
  categoryId: string;
  displayName?: string;
  imageUrl?: string;
  sortOrder: number;
  isVisible: boolean;
}

export interface StorefrontDisplayCategory {
  id: string;
  name: string;
  imageUrl?: string;
  productIds: string[];
  sortOrder: number;
  isActive: boolean;
}

export interface StorefrontSectionConfig {
  key:
    | 'banners'
    | 'shortcuts'
    | 'customer_offers'
    | 'offers'
    | 'categories'
    | 'new_arrivals'
    | 'most_requested'
    | 'featured'
    | string;
  title: string;
  isVisible: boolean;
  sortOrder: number;
}

export interface StorefrontConfig {
  version: number;
  status: 'draft' | 'published';
  updatedAt?: string;
  updatedBy?: string;
  publishedAt?: string;
  publishedBy?: string;
  offersSectionTitle?: string;
  categoriesSectionTitle?: string;
  newArrivalsSectionTitle?: string;
  featuredSectionTitle?: string;
  banners: StorefrontBanner[];
  shortcuts: StorefrontShortcut[];
  offers: StorefrontOffer[];
  imageCategorySettings: StorefrontImageCategorySetting[];
  displayCategories: StorefrontDisplayCategory[];
  featuredProductIds: string[];
  hiddenProductIds: string[];
  sections: StorefrontSectionConfig[];
}

export type MarketingOfferType =
  | 'single_product'
  | 'group'
  | 'section'
  | 'category'
  | 'selected_products'
  | 'time_limited'
  | 'new_arrivals'
  | 'flash_deal'
  | 'image_banner'
  | 'multi_product'
  | 'quantity_deal'
  | 'buy_x_get_y'
  | 'bundle'
  | 'cart_total';

export type MarketingDiscountType = 'none' | 'percent' | 'fixed_amount' | 'fixed_price' | 'buy_x_get_y';

export type MarketingOfferStatus = 'draft' | 'scheduled' | 'published' | 'paused' | 'ended';

export type MarketingBannerTargetType =
  | 'none'
  | 'offer'
  | 'collection'
  | 'section'
  | 'brand'
  | 'product'
  | 'offers'
  | 'internal_page';

export interface MarketingBrand {
  id: string;
  name: string;
  normalizedName?: string;
  slug?: string;
  description?: string;
  logoUrl?: string;
  clearLogo?: boolean;
  sortOrder: number;
  isActive: boolean;
  collectionIds?: string[];
  productCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface MarketingSectionBrand {
  id: string;
  collectionId: string;
  brandId: string;
  sortOrder: number;
  isActive: boolean;
  createdAt?: string;
}

export interface MarketingOfferImage {
  id: string;
  offerId?: string;
  imageUrl: string;
  altText?: string;
  sortOrder: number;
  isPrimary: boolean;
  createdAt?: string;
}

export interface MarketingCollection {
  id: string;
  parentId: string | null;
  name: string;
  slug?: string;
  description?: string;
  imageUrl?: string;
  sortOrder: number;
  isActive: boolean;
  productIds?: string[];
  directProductIds?: string[];
  recursiveProductIds?: string[];
  brandIds?: string[];
  brands?: MarketingBrand[];
  childCount?: number;
  children?: MarketingCollection[];
  createdAt?: string;
  updatedAt?: string;
}

export interface MarketingOffer {
  id: string;
  internalName?: string;
  title: string;
  description?: string;
  offerType: MarketingOfferType;
  badgeText?: string;
  collectionId?: string | null;
  discountType: MarketingDiscountType;
  discountValue: number;
  offerPrice?: number | null;
  applyToPricing: boolean;
  unit?: string;
  minQuantity?: number;
  buyQty?: number;
  getQty?: number;
  terms?: string;
  allowStacking?: boolean;
  saleChannel?: OfferSaleChannelScope;
  conflictPolicy?: MarketingOfferConflictPolicy;
  minCartTotal?: number;
  bundleItems?: MarketingBundleItem[];
  allowRepeat?: boolean;
  maxRepeatsPerInvoice?: number;
  /** Bundle only: hide each component's price from the customer and show the bundle total only. */
  hideComponentPrices?: boolean;
  maxTotalUses?: number | null;
  maxUsesPerCustomer?: number | null;
  usageCount?: number;
  priority?: number;
  status?: MarketingOfferStatus;
  targetProductIds: string[];
  targetCollectionIds: string[];
  targetBrandIds?: string[];
  targetCustomerIds?: string[];
  targetCustomerGroups?: string[];
  isTargetedForCustomer?: boolean;
  resolvedProductIds?: string[];
  startsAt?: string | null;
  endsAt?: string | null;
  isActive?: boolean;
  isPublished?: boolean;
  sortOrder: number;
  images: MarketingOfferImage[];
  createdAt?: string;
  updatedAt?: string;
}

export interface MarketingBanner {
  id: string;
  offerId?: string | null;
  title: string;
  subtitle?: string;
  imageUrl: string;
  targetType: MarketingBannerTargetType;
  targetId?: string;
  targetLabel?: string;
  placement?: MarketingBannerPlacement;
  badgeText?: string;
  ctaText?: string;
  accentTheme?: string;
  isActive?: boolean;
  isStatic: boolean;
  durationMs: number;
  sortOrder: number;
  startsAt?: string | null;
  endsAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface MarketingProductUnitPricing {
  hasPromo: boolean;
  source?: 'marketing' | 'storefront';
  offerId?: string;
  badgeText?: string;
  regularPrice: number;
  effectivePrice: number;
  discountAmount?: number;
  appliedOfferIds?: string[];
  competingOffersCount?: number;
  saleChannel?: SaleChannel;
}

export interface CartPricingPreviewItem {
  productId: string;
  productCode?: string;
  productName: string;
  unit: string;
  unitFactor: number;
  quantity: number;
  regularUnitPrice: number;
  unitPrice: number;
  lineTotal: number;
  offerDiscount: number;
  appliedOfferId?: string;
  isFreeGift: boolean;
  giftSourceOfferId?: string;
}

export interface CartPricingPreviewResult {
  saleChannel: SaleChannel;
  allowPriceView: boolean;
  items: CartPricingPreviewItem[];
  freeGiftItems: CartPricingPreviewItem[];
  allItems: CartPricingPreviewItem[];
  subtotalBeforeDiscount: number;
  subtotalAfterLineOffers: number;
  itemAndBundleDiscountTotal: number;
  cartOfferId?: string | null;
  cartOfferDiscount: number;
  offerDiscountTotal: number;
  grandTotal: number;
  appliedOfferIds: string[];
  appliedOffersSnapshot: Array<{
    offerId: string;
    title: string;
    offerType: string;
    badgeText?: string;
    discountType?: string;
    saleChannel?: OfferSaleChannelScope;
    conflictPolicy?: MarketingOfferConflictPolicy;
    discountAmount: number;
    giftValue?: number;
    freeGiftQty?: number;
  }>;
  skippedOffersDueToLimit?: Array<{
    offerId: string;
    title?: string;
    reason: string;
  }>;
  minOrderCheck?: MinOrderCheckResult | null;
}

export type MinOrderScopeMode = 'all' | 'selected_only' | 'all_except_excluded';
export type MinOrderSource =
  | 'global_default'
  | 'customer_override'
  | 'customer_exempt'
  | 'not_targeted'
  | 'disabled';
export type MinOrderReason =
  | 'applied_global'
  | 'applied_custom'
  | 'system_disabled'
  | 'customer_exempt'
  | 'not_in_selected_scope';

export interface MinOrderPolicy {
  effectiveMinAmount: number;
  defaultMinAmount: number;
  customMinAmount: number | null;
  source: MinOrderSource;
  currency: string;
  isEnabled?: boolean;
  scopeMode?: MinOrderScopeMode;
  applies?: boolean;
  isExempt?: boolean;
  isTargeted?: boolean;
  reason?: MinOrderReason;
}

export interface MinOrderCheckResult {
  allowed: boolean;
  applies?: boolean;
  isEnabled?: boolean;
  scopeMode?: MinOrderScopeMode;
  isExempt?: boolean;
  isTargeted?: boolean;
  reason?: MinOrderReason;
  minOrderAmount: number;
  defaultMinOrderAmount: number;
  customMinOrderAmount: number | null;
  source: MinOrderSource;
  currentOrderTotal: number;
  remainingAmount: number;
  currency: string;
  messageAr: string;
}

export interface MinOrderOverrideItem {
  id: string;
  customerId: string;
  customerName: string;
  customerCode: string;
  customerPhone: string;
  customerGroup: string;
  minOrderAmount: number | null;
  isExempt?: boolean;
  isTargeted?: boolean;
  notes: string;
  updatedByUserId: string | null;
  updatedByName: string;
  createdAt: string;
  updatedAt: string;
}

export interface MinOrderCustomerRow {
  id: string;
  code: string;
  name: string;
  phone: string;
  shopName: string;
  customerGroup: string;
  status: string;
  customMinOrderAmount: number | null;
  isExempt?: boolean;
  isTargeted?: boolean;
  applies?: boolean;
  reason?: MinOrderReason;
  overrideNotes: string;
  effectiveMinOrderAmount: number;
  source: MinOrderSource;
  updatedAt: string | null;
}

export interface MinOrderAuditLogItem {
  id: string;
  scope: 'global' | 'customer_override' | 'bulk_override';
  customerId: string | null;
  customerName: string;
  action:
    | 'set_global'
    | 'set_override'
    | 'clear_override'
    | 'set_enabled'
    | 'set_scope_mode'
    | 'set_exempt'
    | 'set_targeted'
    | 'bulk_exempt'
    | 'bulk_targeted'
    | 'bulk_clear';
  oldAmount: number | null;
  newAmount: number | null;
  changedByUserId: string | null;
  changedByName: string;
  changedAt: string;
}

export interface MinOrderAdminSettings {
  defaultMinOrderAmount: number;
  isEnabled: boolean;
  scopeMode: MinOrderScopeMode;
  updatedByName: string;
  updatedAt: string | null;
  currency: string;
  overrides: MinOrderOverrideItem[];
  customers: MinOrderCustomerRow[];
  auditLogs: MinOrderAuditLogItem[];
}

export interface MarketingCatalogSnapshot {
  version: number;
  notModified?: boolean;
  generatedAt?: string;
  allowPriceView: boolean;
  defaultSaleChannel?: SaleChannel;
  collections: MarketingCollection[];
  brands?: MarketingBrand[];
  sectionBrands?: MarketingSectionBrand[];
  offers: MarketingOffer[];
  banners: MarketingBanner[];
  mostRequestedProductIds?: string[];
  bestSellerProductIds?: string[];
  fastestGrowingProductIds?: string[];
  productPricingById?: Record<
    string,
    MarketingProductUnitPricing & {
      units?: Record<string, MarketingProductUnitPricing>;
      wholesale?: MarketingProductUnitPricing & { units?: Record<string, MarketingProductUnitPricing> };
      retail?: MarketingProductUnitPricing & { units?: Record<string, MarketingProductUnitPricing> };
    }
  >;
}

export interface StoreAnalyticsChannelMetrics {
  confirmedInvoicesCount: number;
  returnsCount: number;
  paidUnits: number;
  paidBaseQty: number;
  freeGiftUnits: number;
  freeGiftBaseQty: number;
  returnedBaseQty: number;
  netPaidBaseQty: number;
  netTotalBaseQty: number;
  grossSalesBeforeDiscounts: number;
  itemOfferDiscounts: number;
  cartOfferDiscounts: number;
  manualDiscounts: number;
  totalDiscounts: number;
  taxTotal: number;
  returnsTotal: number;
  netRevenue: number;
  paidCogs?: number;
  freeGiftCost?: number;
  returnedCogs?: number;
  netCogs?: number;
  grossProfit?: number;
  netProfit?: number;
  profitMarginPct?: number;
  averageOrderValue: number;
}

export interface StoreAnalyticsProductRow {
  productId: string;
  productCode: string;
  productName: string;
  category: string;
  brandId?: string;
  brandName: string;
  baseUnit: string;
  paidBaseQty: number;
  freeGiftBaseQty: number;
  returnedBaseQty: number;
  netSoldBaseQty: number;
  netTotalBaseQty: number;
  confirmedInvoiceCount: number;
  netInvoiceCount: number;
  grossRevenue: number;
  itemOfferDiscount: number;
  netRevenue: number;
  netCogs?: number;
  freeGiftCost?: number;
  netProfit?: number;
  profitMarginPct?: number;
  wholesaleNetBaseQty: number;
  retailNetBaseQty: number;
  wholesaleNetRevenue: number;
  retailNetRevenue: number;
  previousNetSoldBaseQty?: number;
  previousNetRevenue?: number;
  growthDeltaQty?: number;
  growthDeltaRevenue?: number;
  growthPercent?: number | null;
  isNewGrowthInPeriod?: boolean;
  createdAt?: string;
  totalStock?: number;
  wholesalePrice?: number;
  retailPrice?: number;
}

export interface StoreAnalyticsGroupBucket {
  collectionId?: string;
  collectionName?: string;
  imageUrl?: string;
  brandId?: string;
  brandName?: string;
  logoUrl?: string;
  totalNetBaseQty: number;
  totalNetRevenue: number;
  productsWithSalesCount: number;
  topProducts: StoreAnalyticsProductRow[];
}

export interface OfferReportItemSold {
  productId: string;
  productName: string;
  unit: string;
  paidQty: number;
  freeGiftQty: number;
  revenue: number;
  cost?: number;
  savings: number;
}

export interface OfferReportCustomerEntry {
  customerId: string;
  customerName: string;
  invoicesCount: number;
  totalRevenue: number;
  savings: number;
}

export interface OfferReportRepEntry {
  representativeId: string;
  representativeName: string;
  invoicesCount: number;
  totalRevenue: number;
}

export interface OfferReportInvoiceEntry {
  invoiceId: string;
  invoiceNumber: string;
  date: string;
  saleChannel: string;
  customerId: string;
  customerName: string;
  representativeId: string;
  representativeName: string;
  offerDiscount: number;
  invoiceTotal: number;
  invoiceCost?: number;
  returnsTotal: number;
}

export interface StoreAnalyticsOfferPerformanceRow {
  offerId: string;
  title: string;
  internalName?: string;
  offerType: string;
  discountType: string;
  saleChannel: string;
  status: string;
  validityStatus?: 'active' | 'upcoming' | 'expired' | 'paused' | 'draft';
  startsAt?: string | null;
  endsAt?: string | null;
  maxTotalUses: number | null;
  storedUsageCount: number;
  usageCount?: number;
  reservedRedemptionsCount: number;
  appliedRedemptionsCount: number;
  cancelledRedemptionsCount: number;
  uniqueCustomersCount: number;
  invoicedCount: number;
  wholesaleInvoicedCount: number;
  retailInvoicedCount: number;
  revenueDriven: number;
  netRevenueOnOffer?: number;
  invoiceTotalRevenue: number;
  discountGiven: number;
  customerSavings?: number;
  freeGiftUnits: number;
  freeGiftBaseUnits: number;
  freeGiftCost?: number;
  freeGiftRetailValue?: number;
  cogsOnOfferLines?: number;
  returnedCogsOnOfferInvoices?: number;
  totalCost?: number;
  actualProfit?: number;
  profitMarginPct?: number;
  totalPromoCost?: number;
  returnsCountOnOfferInvoices: number;
  returnsTotalOnOfferInvoices: number;
  itemsSold?: OfferReportItemSold[];
  customers?: OfferReportCustomerEntry[];
  representatives?: OfferReportRepEntry[];
  invoices?: OfferReportInvoiceEntry[];
}

export interface OffersReportResponse {
  generatedAt: string;
  hasData: boolean;
  canViewFinancialProfit: boolean;
  filters: Record<string, any>;
  summary: {
    totalOffers: number;
    activeOffers: number;
    totalUses: number;
    totalInvoicesCount: number;
    totalRevenue: number;
    totalNetRevenue: number;
    totalDiscounts: number;
    totalCustomerSavings: number;
    totalFreeGiftUnits: number;
    totalReturnsOnOffers: number;
    totalCost?: number;
    totalFreeGiftCost?: number;
    totalActualProfit?: number;
  };
  offers: StoreAnalyticsOfferPerformanceRow[];
}

export interface StoreAnalyticsResponse {
  generatedAt: string;
  hasData: boolean;
  canViewFinancialProfit: boolean;
  filters: {
    allTime: boolean;
    dateFrom: string | null;
    dateTo: string | null;
    prevFrom: string | null;
    prevTo: string | null;
    hasComparisonPeriod: boolean;
    spanDays: number | null;
    saleChannel: 'all' | 'wholesale' | 'retail';
    collectionId: string;
    brandId: string;
    limit: number;
  };
  summary: StoreAnalyticsChannelMetrics;
  channelBreakdown: {
    wholesale: StoreAnalyticsChannelMetrics;
    retail: StoreAnalyticsChannelMetrics;
    combined: StoreAnalyticsChannelMetrics;
  };
  bestSellers: StoreAnalyticsProductRow[];
  mostRequested: StoreAnalyticsProductRow[];
  fastestGrowing: StoreAnalyticsProductRow[];
  bestSellersByCollection: StoreAnalyticsGroupBucket[];
  bestSellersByBrand: StoreAnalyticsGroupBucket[];
  newArrivals: StoreAnalyticsProductRow[];
  offerPerformance: StoreAnalyticsOfferPerformanceRow[];
  publicCatalogIds: {
    bestSellerProductIds: string[];
    mostRequestedProductIds: string[];
    fastestGrowingProductIds: string[];
  };
}

export interface MarketingAdminSnapshot {
  collections: MarketingCollection[];
  collectionTree: MarketingCollection[];
  collectionProducts: Array<{
    id: string;
    collectionId: string;
    productId: string;
    sortOrder: number;
  }>;
  brands?: MarketingBrand[];
  sectionBrands?: MarketingSectionBrand[];
  offers: MarketingOffer[];
  banners: MarketingBanner[];
  updatedAt?: string;
}

export type StockAvailabilityRequestStatus =
  | 'new'
  | 'waiting_restock'
  | 'back_in_stock'
  | 'reviewed'
  | 'customer_notified'
  | 'closed'
  | 'cancelled';

export interface StockAvailabilityStatusHistoryEntry {
  status: StockAvailabilityRequestStatus;
  byUserId?: string;
  byName?: string;
  notes?: string;
  at: string;
}

export interface StockAvailabilityRequest {
  id: string;
  requestNumber: string;
  customerId: string;
  customerName: string;
  customerPhone?: string;
  userId?: string;
  productId: string;
  productCode?: string;
  productName: string;
  productUnit?: string;
  requestedQty: number;
  notes?: string;
  stockAtRequest: number;
  minStockAtRequest: number;
  currentSellableQty?: number;
  currentMinStockLevel?: number;
  isCurrentlyAvailable?: boolean;
  status: StockAvailabilityRequestStatus;
  statusHistory: StockAvailabilityStatusHistoryEntry[];
  becameAvailableAt?: string;
  reviewedByUserId?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  notifiedCustomerAt?: string;
  closedAt?: string;
  idempotencyKey?: string;
  originDeviceId?: string;
  syncStatus?: 'pending' | 'failed' | 'synced';
  isLocalPending?: boolean;
  operationId?: string;
  lastSyncError?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface StockAvailabilityProductSummary {
  productId: string;
  productCode: string;
  productName: string;
  productUnit?: string;
  currentSellableQty: number;
  minStockLevel: number;
  isCurrentlyAvailable: boolean;
  waitingCustomersCount: number;
  openRequestsCount: number;
  backInStockCount: number;
  totalRequestedQty: number;
  latestRequestAt?: string;
}

export interface AdminNotificationItem {
  id: string;
  type: 'product_back_in_stock' | string;
  title: string;
  message: string;
  entityType?: string;
  entityId?: string;
  dedupKey?: string;
  metadata?: {
    productId?: string;
    productName?: string;
    productCode?: string;
    productUnit?: string;
    brand?: string;
    category?: string;
    section?: string;
    customerId?: string;
    customerName?: string;
    customerPhone?: string;
    customerCode?: string;
    requestedQty?: number;
    totalRequestedQty?: number;
    availableQty?: number;
    minStockLevel?: number;
    requestDate?: string;
    requestStatus?: string;
    waitingCount?: number;
    requestsCount?: number;
    requestIds?: string[];
    customerNames?: string[];
    requests?: Array<{
      requestId: string;
      requestNumber: string;
      customerId: string;
      customerName: string;
      customerPhone?: string;
      customerCode?: string;
      requestedQty: number;
      requestDate?: string;
      status?: string;
      rawStatus?: string;
    }>;
    triggerSource?: string;
    triggerDocNumber?: string;
    [key: string]: any;
  };
  isRead: boolean;
  readByUserId?: string;
  readAt?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface RoleDefaultPermissionPresets {
  representative: Partial<UserPermissions>;
  customer: Partial<UserPermissions>;
  updatedAt?: string;
  updatedBy?: string;
}

export interface SystemSettings {
  companyName: string;
  companySubtitle: string;
  branchNumber?: string;
  phone1: string;
  phone2: string;
  address: string;
  commercialRegistration: string;
  taxNumber: string;
  currency: string;
  defaultPrintMode: 'a4' | 'thermal80' | 'thermal58';
  invoiceNotes: string;
  allowNegativeStock: boolean;
  customerServicePhone?: string;
  customerServiceWhatsapp?: string;
  customerServiceMessage?: string;
  extraSettings?: ExtraSettingsConfig;
  version?: number;
  updatedAt?: string;
}

// طلب تحويل أصناف عهدة مرتبط بفاتورة مبيعات للمندوب
export interface RepTransferItem {
  productId: string;
  productName: string;
  barcode?: string;
  unit: string;
  requestedQty: number;
  availableInVanQty: number;
  shortageQty: number;
  approvedQty?: number;
  executedQty?: number;
  receivedQty?: number;
  discrepancyQty?: number;
  referencePrice?: number;
  lineTotal?: number;
}

export type RepItemTransferStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'received' | 'cancelled';

export type RepTransferLifecycleStatus = 'draft' | 'sent' | 'received' | 'settled' | 'rejected' | 'cancelled';

export interface RepItemTransferRequest {
  id: string;
  requestNumber: string;
  date: string;
  representativeId: string;
  representativeName: string;
  senderRepresentativeId?: string;
  senderRepresentativeName?: string;
  invoiceId?: string; // معرف الفاتورة الأصلية المرتبطة
  invoiceNumber?: string;
  linkedCustomerOrderId?: string;
  linkedCustomerOrderNumber?: string;
  sourceWarehouseId: string; // المستودع الرئيسي المصدر
  sourceWarehouseName: string;
  targetWarehouseId: string; // مستودع سيارة المندوب
  targetWarehouseName: string;
  items: RepTransferItem[];
  status: RepItemTransferStatus;
  lifecycleStatus?: RepTransferLifecycleStatus;
  transferMode?: 'transfer' | 'custody_dispatch' | 'rep_to_rep';
  goodsTransferInvoiceNumber?: string;
  financialVoucherNumber?: string;
  goodsTotalValue?: number;
  attachedCashAmount?: number;
  attachedCashTransferId?: string;
  attachedCashTransferNumber?: string;
  cashboxId?: string;
  cashboxName?: string;
  settlementBatchId?: string;
  settlementBatchNumber?: string;
  settledBy?: string;
  settledByUserId?: string;
  settledAt?: string;
  settlementSummary?: Record<string, unknown> | null;
  rejectionReason?: string;
  notes?: string;
  createdBy: string;
  requestedBy?: string;
  createdAt: string;
  reviewedBy?: string;
  reviewedAt?: string;
  approvedAt?: string;
  dispatchedBy?: string;
  dispatchedAt?: string;
  sentBy?: string;
  sentAt?: string;
  durationMs?: number;
  executedAt?: string;
  receivedBy?: string;
  receivedAt?: string;
  confirmedByUserId?: string;
  confirmationNotes?: string;
  syncStatus?: SyncQueueStatus | 'synced';
}

export interface PendingRepOperationItem {
  key: string;
  kind: 'sales_invoice' | 'purchase_invoice' | 'collection' | 'return' | 'expense' | 'transfer';
  kindLabel?: string;
  sourceTable?: string;
  id?: string;
  docId?: string;
  docNumber: string;
  date: string;
  createdAt?: string;
  amount: number;
  paidAmount?: number;
  remainingAmount?: number;
  label?: string;
  partyName?: string;
  createdBy?: string;
  status?: string;
  reference?: string;
  linkedTransferOrderId?: string;
  linkedTransferOrderNumber?: string;
  linkedRepTransferId?: string;
}

export interface PendingRepRemainingGood {
  productId: string;
  productName: string;
  unit: string;
  openingQty?: number;
  receivedQty?: number;
  purchasedQty?: number;
  soldQty?: number;
  returnedQty?: number;
  inboundReturnQty?: number;
  outboundReturnQty?: number;
  adjustedQty?: number;
  remainingQty: number;
  reconciledRemainingQty?: number;
  referencePrice: number;
  estimatedValue: number;
}

export interface PendingRepOperationsSummary {
  representative: { id: string; name: string; warehouseId?: string; currentBalance?: number };
  transferOrder: {
    id: string;
    requestNumber: string;
    goodsTransferInvoiceNumber?: string;
    financialVoucherNumber?: string;
    goodsTotalValue?: number;
    attachedCashAmount?: number;
    lifecycleStatus?: RepTransferLifecycleStatus;
  } | null;
  custodyCashbox: { id?: string; name: string; currentBalance: number };
  counts: {
    totalOperations: number;
    salesInvoices: number;
    purchaseInvoices: number;
    collections: number;
    returns: number;
    expenses: number;
    transfers: number;
  };
  totals: {
    totalSalesAmount: number;
    totalPurchasesAmount: number;
    totalCollectionsAmount: number;
    totalReturnsAmount: number;
    cashSalesReturnsAmount?: number;
    creditReturnsAmount?: number;
    totalExpensesAmount: number;
    totalTransfersAmount: number;
    goodsValueAmount: number;
    attachedCashAmount: number;
    remainingGoodsQty: number;
    remainingGoodsValue: number;
    cashOwedAmount: number;
    netSettlementAmount: number;
  };
  operations: PendingRepOperationItem[];
  remainingGoods: PendingRepRemainingGood[];
}

export interface RepSettlementBatch {
  id: string;
  batchNumber: string;
  representativeId: string;
  representativeName: string;
  transferOrderId?: string | null;
  transferOrderNumber?: string | null;
  lifecycleStatus: 'draft' | 'sent' | 'received' | 'settled' | 'rejected' | 'cancelled';
  repCopyRetained: boolean;
  totalSalesAmount: number;
  totalPurchasesAmount: number;
  totalCollectionsAmount: number;
  totalReturnsAmount: number;
  totalExpensesAmount: number;
  totalTransfersAmount: number;
  goodsValueAmount: number;
  attachedCashAmount: number;
  remainingGoodsQty: number;
  remainingGoodsValue: number;
  cashOwedAmount: number;
  cashSettledAmount: number;
  netSettlementAmount: number;
  operationsCount: number;
  operationsSnapshot?: PendingRepOperationItem[];
  operationKeys?: string[];
  remainingGoodsSnapshot?: PendingRepRemainingGood[];
  mainCashboxId?: string | null;
  mainCashboxName?: string | null;
  targetCashboxId?: string | null;
  targetCashboxName?: string | null;
  sentBy?: string;
  sentByUserId?: string;
  sentAt?: string;
  receivedBy?: string;
  receivedByName?: string;
  receivedByUserId?: string;
  receivedAt?: string;
  settledBy?: string;
  settledByName?: string;
  settledByUserId?: string;
  settledAt?: string;
  notes?: string;
  settlementNotes?: string;
  createdAt?: string;
}

export interface TransferOrderIntegratedReportRow extends RepItemTransferRequest {
  totalRequestedQty: number;
  totalReceivedQty: number;
  collectionsTotal: number;
  expensesTotal: number;
  returnsTotal: number;
  netSettlementAmount: number;
}

export interface RepCustodyReturnRequestItem {
  id?: string;
  productId: string;
  productName: string;
  barcode?: string;
  unit: string;
  unitFactor?: number;
  requestedQty: number;
  actualReceivedQty?: number;
  approvedQty?: number;
  rejectedQty?: number;
  remainingCustodyQty?: number;
  notes?: string;
}

export type RepCustodyReturnRequestStatus =
  | 'pending'
  | 'partially_approved'
  | 'approved'
  | 'rejected'
  | 'cancelled';

export interface RepCustodyReturnRequest {
  id: string;
  requestNumber: string;
  date: string;
  representativeId: string;
  representativeName: string;
  vanWarehouseId: string;
  vanWarehouseName: string;
  targetWarehouseId: string;
  targetWarehouseName: string;
  requestedByUserId: string;
  requestedByName: string;
  notes?: string;
  status: RepCustodyReturnRequestStatus;
  sentAt: string;
  reviewedByUserId?: string;
  reviewedByName?: string;
  reviewedAt?: string;
  approvedAt?: string;
  rejectionReason?: string;
  reviewNotes?: string;
  items: RepCustodyReturnRequestItem[];
  createdAt: string;
  updatedAt?: string;
}

export interface RepCustodyOperation {
  id: string;
  operationNumber: string;
  representativeId: string;
  representativeName: string;
  warehouseId: string;
  warehouseName: string;
  targetWarehouseId?: string;
  targetWarehouseName?: string;
  operationType:
    | 'delivered_to_customer'
    | 'returned_to_warehouse'
    | 'custody_damaged'
    | 'custody_shortage'
    | 'custody_adjustment';
  productId: string;
  productName: string;
  unit: string;
  unitFactor: number;
  quantity: number;
  baseQuantity: number;
  customerId?: string;
  customerName?: string;
  invoiceId?: string;
  invoiceNumber?: string;
  date: string;
  reason?: string;
  notes?: string;
  status: 'pending' | 'approved' | 'rejected';
  createdBy: string;
  createdAt: string;
}

export interface RepCustodyStatementItem {
  productId: string;
  productName: string;
  productCode: string;
  baseUnit: string;
  purchasePrice: number;
  sellingPrice: number;
  receivedQty: number;
  pendingReceiveQty: number;
  deliveredToCustomersQty: number;
  invoicedSoldQty: number;
  returnedToWarehouseQty: number;
  approvedReductionsQty: number;
  vanPhysicalStockQty: number;
  remainingCustodyQty: number;
  custodyValueAtCost: number;
}

export interface RepCustodyStatementResponse {
  representative: Representative;
  vanWarehouseId: string;
  financialSummary: {
    currentCashCustodyBalance: number;
    totalSalesAmount: number;
    totalSalesPaidAmount: number;
    totalSalesRemainingAmount: number;
  };
  totals: {
    totalReceivedQty: number;
    totalPendingReceiveQty: number;
    totalDeliveredQty: number;
    totalReturnedQty: number;
    totalReductionsQty: number;
    totalRemainingCustodyQty: number;
    totalVanPhysicalQty: number;
    totalCustodyCostValue: number;
  };
  itemsSummary: RepCustodyStatementItem[];
  ledger: Array<{
    id: string;
    date: string;
    createdAt: string;
    docType: string;
    docNumber: string;
    productId: string;
    productName: string;
    customerName?: string;
    quantityIn: number;
    quantityOut: number;
    notes?: string;
  }>;
}

export type CustomerItemOrderStatus =
  | 'pending'
  | 'under_review'
  | 'approved'
  | 'rejected'
  | 'preparing'
  | 'ready_for_delivery'
  | 'rep_assigned'
  | 'out_for_delivery'
  | 'delivered'
  | 'delivery_failed'
  | 'collected'
  | 'closed'
  | 'needs_review'
  | 'invoiced'
  | 'cancelled';

export interface CustomerOrderStatusHistoryEntry {
  id: string;
  fromStatus: string | null;
  toStatus: string;
  changedByName: string;
  reason?: string;
  changedAt: string;
}

export interface CustomerOrderPaymentHistoryEntry {
  id: string;
  source: 'advance' | 'invoice_payment';
  paymentNumber: string;
  amount: number;
  paymentMethod: string;
  cashboxName?: string;
  date: string;
  createdAt: string;
  notes?: string;
}

export interface OrderAdvancePayment {
  id: string;
  paymentNumber: string;
  orderId: string;
  orderNumber?: string;
  customerId: string;
  customerName?: string;
  cashboxId: string;
  cashboxName?: string;
  paymentMethod: 'cash' | 'bank' | 'cheque';
  amount: number;
  date: string;
  notes?: string;
  status: 'active' | 'applied' | 'refunded';
  appliedInvoiceId?: string;
  createdBy: string;
  createdAt: string;
  operationId?: string;
  originDeviceId?: string;
  syncStatus?: SyncQueueStatus;
}

export interface CustomerItemOrderRequest {
  id: string;
  requestNumber: string;
  requesterType?: 'customer' | 'representative' | 'staff';
  submittedByName?: string;
  representativeId?: string;
  representativeName?: string;
  deliveryRepId?: string;
  deliveryRepName?: string;
  deliveryRecipientName?: string;
  deliveredAt?: string;
  deliveryNotes?: string;
  deliveryProof?: string;
  collectedAmount?: number;
  customerId: string;
  userId?: string;
  customerName: string;
  customerPhone?: string;
  shopName?: string;
  deliveryAddress?: string;
  geoCoordinates?: string;
  salesRouteId?: string;
  salesRouteName?: string;
  items: Array<{
    productId: string;
    productCode?: string;
    productName: string;
    unit: string;
    unitFactor?: number;
    quantity: number;
    unitPrice?: number;
    regularUnitPrice?: number;
    offerDiscount?: number;
    appliedOfferId?: string;
    isFreeGift?: boolean;
    giftSourceOfferId?: string;
  }>;
  saleChannel?: SaleChannel;
  subtotalBeforeDiscount?: number;
  offerDiscountTotal?: number;
  cartOfferId?: string;
  cartOfferDiscount?: number;
  appliedOfferIds?: string[];
  appliedOffersSnapshot?: Array<Record<string, unknown>>;
  totalAmount?: number;
  totalEstimatedAmount?: number;
  advancePaidAmount?: number;
  remainingAmount?: number;
  invoiceTotal?: number;
  invoicePaidAmount?: number;
  invoiceRemainingAmount?: number;
  paymentStatus?: 'unpaid' | 'partial' | 'paid';
  paymentsHistory?: CustomerOrderPaymentHistoryEntry[];
  status: CustomerItemOrderStatus;
  customerDisplayStatus?: 'pending_review' | 'reviewed' | 'invoice_approved' | 'rejected' | 'cancelled' | string;
  customerDisplayLabel?: string;
  sourcePlatform?: string;
  localId?: string;
  operationId?: string;
  originDeviceId?: string;
  syncStatus?: SyncQueueStatus;
  version?: number;
  notes?: string;
  rejectionReason?: string;
  createdAt: string;
  updatedAt?: string;
  reviewedAt?: string;
  reviewedBy?: string;
  invoiceId?: string;
  invoiceNumber?: string;
  linkedRepTransferId?: string;
  linkedRepTransferNumber?: string;
  idempotencyKey?: string;
  statusHistory?: CustomerOrderStatusHistoryEntry[];
}

// أوضاع الاتصال المتعددة بالسيرفر المركزي (Dual / Multi Connection System)
export type ConnectionMode = 'local_network' | 'free_remote' | 'pro_remote' | 'cloud_vps';

export interface ConnectionProfilesConfig {
  activeMode: ConnectionMode;
  configVersion?: number;
  localNetwork: {
    ip: string;
    port: number;
    hostname?: string;
  };
  freeRemote: {
    tunnelUrl: string; // Cloudflare Quick Tunnel (https://xxxx.trycloudflare.com)
    autoDetect?: boolean;
  };
  proRemote: {
    domainUrl: string; // Cloudflare Named Tunnel / Custom HTTPS Domain
    provider?: string;
  };
  cloudVps: {
    vpsUrl: string; // Future Cloud VPS HTTPS Endpoint
    notes?: string;
  };
  enforceHttpsForRemote?: boolean;
  updatedAt?: string;
}

export type DevicePlatform = 'windows' | 'android' | 'ios' | 'web';

export interface TunnelRuntimeStatus {
  status: 'offline' | 'starting' | 'online' | 'error';
  provider: string;
  tunnelUrl: string;
  localPort: number;
  startedAt: string | null;
  updatedAt: string | null;
  lastError: string | null;
}

export interface PairedDevice {
  deviceId: string;
  deviceName: string;
  deviceType: DevicePlatform;
  osVersion?: string;
  appVersion?: string;
  linkedUserId?: string;
  linkedUserName?: string;
  connectionMode: ConnectionMode | string;
  serverUrlUsed?: string;
  ipAddress?: string;
  status: 'active' | 'pending_approval' | 'revoked';
  pairingTokenId?: string;
  configVersion?: number;
  pairedAt: string;
  lastSeenAt: string;
  revokedAt?: string;
  isRecentlyOnline?: boolean;
  notes?: string;
}

export interface PairedDevicesSummary {
  total: number;
  active: number;
  pendingApproval: number;
  revoked: number;
  onlineNow: number;
}

export interface PairingTokenRecord {
  id: string;
  tokenPreview: string;
  createdByUserId?: string;
  createdByName: string;
  targetUserId?: string;
  targetUserName?: string;
  targetRole?: string;
  targetDeviceType: 'any' | 'windows' | 'android' | 'ios';
  connectionMode: ConnectionMode | 'auto';
  expiresAt: string;
  singleUse: boolean;
  usedCount: number;
  lastUsedAt?: string;
  requireAdminApproval: boolean;
  revokedAt?: string;
  status: 'active' | 'used' | 'expired' | 'revoked' | 'invalid';
  notes?: string;
  createdAt: string;
}

export interface PairingCreateResponse {
  ok: boolean;
  tokenRecord: PairingTokenRecord;
  rawToken: string;
  serverBaseUrl: string;
  port?: number;
  serverId?: string;
  protocolVersion?: number;
  lanUrls?: string[];
  signature?: string;
  directInviteUrl: string;
  deepLinkUrl: string;
  qrPayload: string;
}

export interface LanDiscoveryRuntimeStatus {
  udpActive: boolean;
  udpPort: number;
  mdnsActive: boolean;
  mdnsPort: number;
  serviceType: string;
  lastProbeAt?: string | null;
  lastBeaconAt?: string | null;
}

export interface ConnectionDiscoveryResponse {
  ok: boolean;
  service: string;
  version: string;
  protocolVersion?: string;
  timestamp: string;
  installationId?: string;
  serverId?: string;
  companyName: string;
  activeMode: ConnectionMode;
  configVersion: number;
  supportedModes: ConnectionMode[];
  port: number;
  httpsActive: boolean;
  activeEndpoint: string;
  primaryLanUrl?: string;
  currentHostUrl?: string;
  lanUrls: string[];
  profiles: ConnectionProfilesConfig;
  fallbackEndpoints: Array<{ mode: ConnectionMode; url: string; label: string }>;
  tunnelStatus?: TunnelRuntimeStatus;
  lanDiscovery?: LanDiscoveryRuntimeStatus;
}

// إعدادات السيرفر والاتصال المحلي والشبكة
export interface ServerConnectionSettings {
  serverIp: string;
  hostname: string;
  port: number;
  apiBaseUrl: string;
  connectionType: ConnectionMode | 'lan' | 'vpn' | 'reverse_proxy' | 'offline_local';
  activeMode?: ConnectionMode;
  profiles?: ConnectionProfilesConfig;
  serverStatus: 'online' | 'offline' | 'checking';
  databaseStatus: 'connected' | 'disconnected' | 'migrating';
  latencyMs: number;
  syncStatus: NetworkSyncStatus;
  lastSuccessfulConnection?: string;
}

// استيراد ملفات الأصناف (Excel/CSV)
export interface ProductImportCandidate {
  id: string;
  code: string;
  name: string;
  category: string;
  baseUnit: string;
  sourceFile: string;
  isDuplicateCode: boolean;
  isDuplicateName: boolean;
  isValid: boolean;
  status: 'pending' | 'imported' | 'skipped';
  sellingPrice?: number;
  oldPrice?: number;
  description?: string;
}

// سجل الترحيل وتدقيق نقل البيانات (Migration Log)
export interface MigrationLogEntry {
  id: string;
  timestamp: string;
  version: string;
  action: string;
  source: string;
  destination: string;
  status: 'pending' | 'success' | 'failed' | 'rolled_back';
  totalRecords: number;
  migratedRecords: number;
  failedRecords: number;
  details: {
    users?: number;
    customers?: number;
    suppliers?: number;
    products?: number;
    warehouses?: number;
    invoices?: number;
    payments?: number;
    cashboxes?: number;
    financialTransactions?: number;
    repTransfers?: number;
    repItemTransfers?: number;
    ownerAccounts?: number;
    stockCounts?: number;
    stockTransfers?: number;
    auditLogs?: number;
    settings?: number;
    errors?: string[];
  };
  executedBy: string;
  notes?: string;
}

// ==============================================================================
// v4 Comprehensive ERP Extensions
// ==============================================================================

export type CashOperationType =
  | 'cash_withdrawal'
  | 'cash_deposit'
  | 'cashbox_transfer'
  | 'expense'
  | 'profit_deposit';

export interface CashOperationPayload {
  type: CashOperationType;
  cashboxId: string;
  targetCashboxId?: string;
  amount: number;
  date?: string;
  category?: string;
  recipientOrPayer?: string;
  notes?: string;
  relatedDocType?: string;
  relatedDocId?: string;
  relatedDocNumber?: string;
  idempotencyKey?: string;
}

export interface OwnerPersonalAccount {
  id: string;
  ownerName: string;
  accountName: string;
  description?: string;
  openingBalance: number;
  currentBalance: number;
  status: 'active' | 'suspended';
  notes?: string;
  createdBy: string;
  createdAt: string;
  updatedAt?: string;
}

export type OwnerPersonalTransactionType =
  | 'opening_balance'
  | 'personal_deposit'
  | 'personal_withdrawal'
  | 'personal_expense'
  | 'adjustment';

export interface OwnerPersonalTransaction {
  id: string;
  txNumber: string;
  accountId: string;
  accountName: string;
  ownerName: string;
  type: OwnerPersonalTransactionType;
  amount: number;
  date: string;
  cashboxId?: string;
  cashboxName?: string;
  balanceBefore: number;
  balanceAfter: number;
  notes?: string;
  reason?: string;
  status: string;
  idempotencyKey?: string;
  createdByUserId?: string;
  createdBy: string;
  editedBy?: string;
  editedAt?: string;
  createdAt: string;
}

export type StockCountStatus = 'draft' | 'submitted' | 'approved' | 'rejected';

export interface StockCountItem {
  id: string;
  productId: string;
  productCode?: string;
  productBarcode?: string;
  productName: string;
  unit: string;
  systemQty: number;
  actualQty: number;
  varianceQty: number;
  varianceType: 'matched' | 'shortage' | 'surplus';
  liveQtyAtApproval?: number;
  reason?: string;
}

export interface StockCountSession {
  id: string;
  countNumber: string;
  date: string;
  warehouseId: string;
  warehouseName: string;
  status: StockCountStatus;
  notes?: string;
  rejectionReason?: string;
  counterUserId?: string;
  counterName: string;
  submittedAt?: string;
  approvedByUserId?: string;
  approvedByName?: string;
  approvedAt?: string;
  createdAt: string;
  updatedAt?: string;
  items: StockCountItem[];
}

export type StockTransferRequestStatus = 'draft' | 'submitted' | 'approved' | 'rejected' | 'executed';

export interface StockTransferRequestItem {
  id: string;
  productId: string;
  productCode?: string;
  productBarcode?: string;
  productName: string;
  unit: string;
  unitFactor: number;
  requestedQty: number;
  availableQtySnapshot: number;
  executedQty?: number;
  notes?: string;
}

export interface StockTransferRequest {
  id: string;
  transferNumber: string;
  date: string;
  sourceWarehouseId: string;
  sourceWarehouseName: string;
  targetWarehouseId: string;
  targetWarehouseName: string;
  transferType: string;
  status: StockTransferRequestStatus;
  reason?: string;
  notes?: string;
  rejectionReason?: string;
  createdByUserId?: string;
  createdBy: string;
  submittedAt?: string;
  approvedByUserId?: string;
  approvedBy?: string;
  approvedAt?: string;
  executedByUserId?: string;
  executedBy?: string;
  executedAt?: string;
  createdAt: string;
  updatedAt?: string;
  items: StockTransferRequestItem[];
}

export interface CustomerPriceHistoryEntry {
  price: number;
  date: string;
  invoiceId?: string;
  invoiceNumber?: string;
  unit?: string;
  quantity?: number;
  unitFactor?: number;
  createdAt?: string;
}

export type SupplierPriceHistoryEntry = CustomerPriceHistoryEntry;

export interface MobileConfig {
  enableCustomerApp: boolean;
  enableRepApp: boolean;
  allowCustomerPriceView: boolean;
  requireOrderApproval: boolean;
}

export interface MobileNotificationItem {
  id: string;
  type:
    | 'customer_order'
    | 'order_under_review'
    | 'order_approved'
    | 'order_rejected'
    | 'order_invoiced'
    | 'order_status'
    | 'invoice_confirmed'
    | 'rep_invoice_review'
    | 'custody_dispatch'
    | 'item_transfer'
    | 'cash_transfer'
    | 'invoice'
    | 'balance'
    | 'draft_ready'
    | 'stock_count'
    | 'stock_transfer'
    | 'low_stock'
    | 'rep_item_transfer_executed'
    | 'rep_item_transfer_rejected'
    | 'rep_cash_awaiting_receipt'
    | 'draft_invoice_ready'
    | 'rep_purchase_sent'
    | 'rep_purchase_received'
    | 'rep_purchase_rejected'
    | 'rep_purchase_confirmed'
    | 'sync_dispatch_incoming'
    | 'sync_dispatch_confirmed'
    | 'sync_dispatch_failed'
    | 'product_back_in_stock'
    | 'customer_registered'
    | 'registration_received'
    | 'customer_contact_request'
    | 'account_activated'
    | 'account_rejected'
    | 'account_suspended'
    | 'new_customer_order'
    | 'order_received'
    | 'order_status_updated'
    | string;
  title: string;
  body: string;
  createdAt: string;
  targetTab?: string;
  actionRoute?: string;
  entityType?: string;
  entityId?: string;
  referenceId?: string;
  referenceNumber?: string;
  relatedId?: string;
  severity?: 'info' | 'warning' | 'success' | 'error';
  isRead?: boolean;
  readAt?: string | null;
  pushStatus?: string;
  isPersistent?: boolean;
  metadata?: Record<string, any>;
}

export interface CustomerStatementEntry {
  id: string;
  docId?: string;
  docType?: 'opening_balance' | 'sales' | 'customer_payment' | 'order_advance' | 'sales_return';
  date: string;
  docNumber: string;
  type: 'opening_balance' | 'sales_invoice' | 'customer_payment' | 'order_advance' | 'sales_return';
  label: string;
  description: string;
  debit: number | null;
  credit: number | null;
  paidAmount?: number | null;
  remainingAmount?: number | null;
  runningBalance: number | null;
  createdBy?: string;
  createdByUserId?: string;
}

export interface CustomerStatementResponse {
  customer: Customer | null;
  customerType?: 'regular' | 'app' | 'hybrid';
  allowPriceView: boolean;
  scope?: {
    isRepScoped?: boolean;
    accountBalanceScope?: 'company_wide' | string;
    operationsScope?: string;
  };
  invoices?: Invoice[];
  returns?: InvoiceReturn[];
  orders?: CustomerItemOrderRequest[];
  advancePayments?: OrderAdvancePayment[];
  summary: {
    openingBalance: number | null;
    totalDebit: number | null;
    totalCredit: number | null;
    totalSales?: number | null;
    totalPaid?: number | null;
    totalReturns?: number | null;
    totalInvoicesRemaining?: number | null;
    currentBalance: number | null;
    debtAmount?: number | null;
    creditAmount?: number | null;
    balanceDirection?: 'debt' | 'credit' | 'settled';
    activeAdvanceBalance?: number | null;
    openOrdersCount?: number;
    openOrdersEstimatedTotal?: number | null;
    invoicesCount: number;
    returnsCount: number;
    ordersCount?: number;
    lastInvoiceDate?: string | null;
    lastInvoiceNumber?: string | null;
    lastPaymentDate?: string | null;
    lastPaymentAmount?: number | null;
    lastTransactionDate?: string | null;
  };
  entries: CustomerStatementEntry[];
}

export interface SupplierStatementEntry {
  id: string;
  docId?: string;
  docType?: 'opening_balance' | 'purchase' | 'supplier_payment' | 'purchase_return';
  date: string;
  docNumber: string;
  type: 'opening_balance' | 'purchase_invoice' | 'supplier_payment' | 'purchase_return';
  label: string;
  description: string;
  credit: number;
  debit: number;
  paidAmount?: number;
  remainingAmount?: number;
  runningBalance: number;
  createdBy?: string;
  createdByUserId?: string;
}

export interface SupplierStatementResponse {
  supplier: Supplier;
  invoices: Invoice[];
  returns: InvoiceReturn[];
  scope?: {
    isRepScoped?: boolean;
    accountBalanceScope?: 'company_wide' | string;
    operationsScope?: string;
  };
  summary: {
    openingBalance: number;
    totalPurchases: number;
    totalCredit: number;
    totalDebit: number;
    totalPaid: number;
    currentBalance: number;
    payableAmount: number;
    advanceCreditAmount: number;
    balanceDirection: 'payable' | 'advance' | 'settled';
    invoicesCount: number;
    returnsCount: number;
    lastInvoiceDate?: string | null;
    lastInvoiceNumber?: string | null;
    lastTransactionDate?: string | null;
  };
  entries: SupplierStatementEntry[];
}

export type SyncQueueStatus = 'local' | 'pending' | 'syncing' | 'synced' | 'failed' | 'needs_review';

export type SyncOperationType =
  | 'create_order'
  | 'create_availability_request'
  | 'create_sales_invoice'
  | 'create_sales_quote'
  | 'edit_sales_invoice'
  | 'create_purchase_invoice'
  | 'send_purchase_invoice'
  | 'edit_purchase_invoice'
  | 'delete_purchase_draft'
  | 'confirm_draft_invoice'
  | 'convert_quote_to_invoice'
  | 'cancel_invoice'
  | 'create_invoice_return'
  | 'create_purchase_return'
  | 'create_purchase_return_request'
  | 'create_sales_return_request'
  | 'add_invoice_payment'
  | 'record_customer_payment'
  | 'record_supplier_payment'
  | 'settle_supplier_advance'
  | 'record_order_advance'
  | 'update_order_delivery'
  | 'advance_order_stage'
  | 'execute_cash_operation'
  | 'create_cashbox'
  | 'update_cashbox'
  | 'create_customer'
  | 'update_customer'
  | 'update_own_profile'
  | 'update_customer_favorites'
  | 'create_supplier'
  | 'update_supplier'
  | 'create_product_group'
  | 'update_product_group'
  | 'create_category'
  | 'update_category'
  | 'create_product_unit'
  | 'update_product_unit'
  | 'create_warehouse'
  | 'update_warehouse'
  | 'create_product'
  | 'update_product'
  | 'delete_product'
  | 'adjust_stock'
  | 'record_damaged_stock'
  | 'transfer_stock'
  | 'stock_transfer_create'
  | 'stock_transfer_execute'
  | 'create_rep_transfer'
  | 'confirm_rep_transfer'
  | 'reject_rep_transfer'
  | 'create_rep_item_transfer'
  | 'confirm_custody_receipt'
  | 'record_custody_delivery'
  | 'record_custody_return'
  | 'bulk_excel_import';

export type SyncDispatchBatchStatus =
  | 'محفوظة محليًا'
  | 'جاهزة للإرسال'
  | 'جاري الإرسال'
  | 'تم الإرسال'
  | 'في انتظار الاستلام'
  | 'جاري الاستلام'
  | 'تم الاستلام'
  | 'فشل الإرسال'
  | 'تعذر الاستلام';

export interface SyncQueueItem {
  operationId: string;
  userId: string;
  deviceId: string;
  operationType: SyncOperationType;
  entityType: string;
  entityId?: string;
  localId?: string;
  summaryAr: string;
  payload: Record<string, any>;
  status: SyncQueueStatus;
  holdForDispatchBatch?: boolean;
  dispatchBatchId?: string;
  dispatchStage?: SyncDispatchBatchStatus;
  attempts: number;
  lastError?: string;
  lastErrorCode?: string;
  conflictId?: string;
  nextRetryAt?: number;
  createdAt: string;
  updatedAt: string;
}

export interface DispatchRecipientOption {
  id: string;
  fullName: string;
  role: string;
  jobTitle?: string;
}

export interface SyncDispatchBatchDocSummaryItem {
  operationId: string;
  operationType: SyncOperationType | string;
  entityType: string;
  entityId?: string;
  docNumber?: string;
  customerName?: string;
  amount?: number;
  paidAmount?: number;
  summaryAr: string;
  deduplicated?: boolean;
  status?: string;
  createdAt?: string;
}

export interface SyncDispatchBatch {
  id: string;
  batchNumber: string;
  clientBatchUuid: string;
  idempotencyKey: string;
  deviceId?: string;
  senderUserId: string;
  senderName: string;
  representativeId?: string;
  representativeName?: string;
  recipientUserId: string;
  recipientName: string;
  recipientRole?: string;
  sendStatus: SyncDispatchBatchStatus;
  receiptStatus: SyncDispatchBatchStatus;
  salesCount: number;
  purchasesCount: number;
  returnsCount: number;
  collectionsCount: number;
  ordersCount: number;
  customersCount: number;
  custodyOpsCount: number;
  totalSalesAmount: number;
  totalCashAmount: number;
  operationIds: string[];
  operationsSnapshot?: SyncQueueItem[];
  docSummary?: SyncDispatchBatchDocSummaryItem[];
  notes?: string;
  receiptNotes?: string;
  errorMessage?: string;
  sentAt?: string;
  receivedByUserId?: string;
  receivedByName?: string;
  receivedAt?: string;
  receivedDeviceId?: string;
  discrepancyDetails?: {
    hasDiscrepancy?: boolean;
    note?: string;
    items?: Array<{ label: string; expected?: string | number; actual?: string | number; note?: string }>;
    reportedAt?: string;
    reportedByUserId?: string;
  };
  rejectionReason?: string;
  createdAt: string;
  updatedAt: string;
  isLocalOnly?: boolean;
  isConfirmedSendQueued?: boolean;
}

export interface SyncConflictRecord {
  id: string;
  operationId: string;
  operationType: SyncOperationType | string;
  entityType: string;
  entityId?: string;
  deviceId?: string;
  userId?: string;
  userName?: string;
  conflictReason: string;
  localPayload: Record<string, any>;
  serverSnapshot: Record<string, any>;
  status: 'needs_review' | 'resolved_keep_server' | 'resolved_apply_local' | 'dismissed';
  resolutionNotes?: string;
  resolvedBy?: string;
  resolvedAt?: string;
  createdAt: string;
}

export interface ItemMovementRow {
  id: string;
  date: string;
  createdAt?: string;
  docType: string;
  docId: string;
  docNumber: string;
  productId: string;
  productName: string;
  class1?: string;
  class2?: string;
  warehouseId?: string;
  warehouseName?: string;
  targetWarehouseId?: string;
  targetWarehouseName?: string;
  partyId?: string;
  partyName?: string;
  representativeId?: string;
  representativeName?: string;
  unit: string;
  quantity: number;
  baseQuantity: number;
  unitPrice: number;
  costPrice: number;
  totalValue: number;
  costValue?: number;
  profitValue: number;
  direction: 'in' | 'out' | 'neutral';
  notes?: string;
  createdBy?: string;
}

export interface ItemMovementReportResponse {
  product: Product | null;
  filters: {
    productId: string;
    warehouseId: string;
    movementType: string;
    representativeId: string;
    class1?: string;
    class2?: string;
    dateFrom: string | null;
    dateTo: string | null;
    search: string;
  };
  warehouseBreakdown: Array<{
    warehouseId: string;
    warehouseName: string;
    code?: string;
    quantity: number;
    costValue: number;
    sellingValue: number;
  }>;
  repCustodyBreakdown: Array<{
    representativeId: string;
    representativeName: string;
    warehouseId: string;
    warehouseName: string;
    quantity: number;
    costValue: number;
    sellingValue: number;
  }>;
  sections: {
    sales: ItemMovementRow[];
    purchases: ItemMovementRow[];
    sales_returns: ItemMovementRow[];
    purchase_returns: ItemMovementRow[];
    transfers: ItemMovementRow[];
    custody_sent: ItemMovementRow[];
    custody_received: ItemMovementRow[];
    custody_deliveries: ItemMovementRow[];
    adjustments: ItemMovementRow[];
  };
  totals: {
    totalSalesQty: number;
    totalSalesValue: number;
    totalPurchaseQty: number;
    totalPurchaseValue: number;
    totalSalesReturnQty: number;
    totalSalesReturnValue: number;
    totalPurchaseReturnQty: number;
    totalPurchaseReturnValue: number;
    totalCostOfGoodsSold: number;
    totalProfit: number;
    totalQtyIn: number;
    totalQtyOut: number;
    currentBalance: number;
    inventoryValuation: number;
  };
}

export type ComprehensiveReportTypeKey =
  | 'all'
  | 'sales_items'
  | 'sales_invoices'
  | 'sales_items_by_unit'
  | 'sales_items_grouped'
  | 'sales_items_grouped_by_customer'
  | 'sales_items_grouped_by_category'
  | 'sales_items_grouped_by_category_class1'
  | 'sales_return_items'
  | 'sales_return_invoices'
  | 'purchase_items'
  | 'purchase_invoices'
  | 'purchase_return_items'
  | 'purchase_return_invoices'
  | 'damaged_items'
  | 'damaged_invoices'
  | 'cash_payment'
  | 'cash_payment_customer'
  | 'cash_payment_supplier'
  | 'cash_payment_employee'
  | 'cash_withdrawal'
  | 'cash_withdrawal_customer'
  | 'cash_withdrawal_supplier';

export interface ComprehensiveReportOption {
  key: ComprehensiveReportTypeKey;
  label: string;
  group: number;
}

export interface ComprehensiveReportRow {
  rowId: string;
  docType: string;
  docId: string;
  txId?: string;
  productId?: string;
  productName?: string;
  groupId?: string;
  groupName?: string;
  categoryName?: string;
  class1?: string;
  class2?: string;
  operationLabel: string;
  quantity: number;
  returnedQuantity?: number;
  netQuantity?: number;
  returnedBaseQuantity?: number;
  netBaseQuantity?: number;
  baseQuantity?: number;
  unit: string;
  priceOrTotal: number;
  valueOrPaid: number;
  movementOrRemaining: string | number;
  employeeId?: string;
  employeeName: string;
  userName: string;
  businessDate: string;
  rawDate: string;
  actualDateTime: string;
  rawCreatedAt: string;
  profit: number;
  costValue?: number;
  barcode: string;
  displayId: string;
  invoiceNumber: string;
  branchName: string;
  warehouseId?: string;
  warehouseName?: string;
  cashboxId?: string;
  cashboxName: string;
  paymentMethod?: string;
  notes: string;
  discount: number;
  profitPercent: number;
  customerId?: string;
  supplierId?: string;
  partyName?: string;
  representativeId?: string;
  representativeName?: string;
  productCode?: string;
  paidAmount?: number;
  remainingAmount?: number;
  paymentStatus?: string;
  invoiceStatus?: string;
  actorIdentityId?: string;
  actorEmployeeId?: string;
  actingRole?: string;
  rowTone?: 'default' | 'invoice_blue' | 'cash_green' | 'warning_rose';
}

export type ReportMovementTypeKey =
  | 'all'
  | 'sales'
  | 'sales_return'
  | 'purchase'
  | 'purchase_return'
  | 'damaged'
  | 'cash_in'
  | 'cash_out';

export interface ComprehensiveReportSection {
  key: string;
  title: string;
  theme: 'sage' | 'slate';
  isInvoiceLayout: boolean;
  cashHighlightCol?: boolean;
  rows: ComprehensiveReportRow[];
  totals: {
    count: number;
    quantity: number;
    returnedQuantity: number;
    netQuantity: number;
    priceOrTotal: number | null;
    valueOrPaid: number;
    remaining: number | null;
    profit: number;
    costValue: number;
    discount: number;
    profitPercent: number;
  };
}

export interface ItemHistoryTimelineEntry {
  id: string;
  sortTime: string;
  date: string;
  actualDateTime: string;
  eventType: string;
  eventLabel: string;
  docType: string;
  docId: string;
  docNumber: string;
  warehouseName: string;
  partyName: string;
  unit: string;
  qty: number;
  qtyIn: number;
  qtyOut: number;
  unitPrice: number;
  unitCost: number;
  totalValue: number;
  runningBalance: number;
  userName: string;
  notes: string;
}

export interface ItemLifecyclePayload {
  product: Product & { class1?: string; createdAtFormatted?: string };
  lastPurchasePrice: number;
  lastPurchaseDate: string | null;
  lastSalePrice: number;
  lastSaleDate: string | null;
  currentStockTotal: number;
  currentStockValueAtCost: number;
  warehouseBalances: Array<{
    warehouseId: string;
    warehouseName: string;
    branchName: string;
    quantity: number;
    costValue: number;
    sellingValue: number;
  }>;
  timeline: ItemHistoryTimelineEntry[];
  fullCount: number;
}

export interface ItemLossTransaction {
  id: string;
  date: string;
  actualDateTime: string;
  docType: string;
  docId: string;
  docNumber: string;
  partyName: string;
  quantity: number;
  unit: string;
  sellingPrice: number;
  costPrice: number;
  discount: number;
  lossAmount: number;
  reason: string;
}

export interface ItemPnlSummary {
  productId: string;
  code: string;
  barcode: string;
  productName: string;
  category: string;
  class1: string;
  class2?: string;
  baseUnit: string;
  totalPurchaseQty: number;
  totalPurchaseValue: number;
  purchaseReturnsQty: number;
  purchaseReturnsValue: number;
  netPurchaseQty: number;
  netPurchaseValue: number;
  totalSalesQty: number;
  totalSalesValue: number;
  salesReturnsQty: number;
  salesReturnsValue: number;
  netSalesQty: number;
  netSalesValue: number;
  cogs: number;
  avgPurchasePrice: number;
  minPurchasePrice: number;
  maxPurchasePrice: number;
  lastPurchasePrice: number;
  lastPurchaseDate: string | null;
  avgSalePrice: number;
  minSalePrice: number;
  maxSalePrice: number;
  lastSalePrice: number;
  lastSaleDate: string | null;
  totalDiscounts: number;
  damagedQty: number;
  damagedLossValue: number;
  shortageQty: number;
  shortageLossValue: number;
  allocatedExpenses: number;
  grossProfit: number;
  netProfit: number;
  totalLoss: number;
  profitPercentOnCost: number;
  profitMarginOnSales: number;
  currentStockQty: number;
  currentStockValue: number;
  lossTransactionsCount: number;
  lossTransactions: ItemLossTransaction[];
}

export interface ReportChannelMetrics {
  invoicesCount: number;
  returnsCount: number;
  salesTotal: number;
  discounts: number;
  returnsTotal: number;
  netSales: number;
  salesCogs: number;
  returnsCogs: number;
  netCogs: number;
  salesProfit: number;
  returnsProfit: number;
  netProfit: number;
  profitMarginPct: number;
}

export interface ComprehensiveReportResponse {
  reportType: ComprehensiveReportTypeKey;
  reportTypeLabel: string;
  reportTypes: ComprehensiveReportOption[];
  filters: Record<string, any>;
  filterOptions: {
    branches: BranchSettingItem[];
    warehouses: Array<{ id: string; name: string; code?: string }>;
    cashboxes: Array<{ id: string; name: string; type?: string; currentBalance?: number }>;
    products: Array<{
      id: string;
      code: string;
      barcode?: string;
      name: string;
      category: string;
      baseUnit: string;
      class1?: string;
      class2?: string;
      size?: string;
      color?: string;
    }>;
    customers: Array<{ id: string; name: string; phone?: string }>;
    suppliers: Array<{ id: string; name: string; phone?: string }>;
    employees: Array<{ id: string; name: string; jobTitle?: string; identityId?: string; userId?: string }>;
    representatives: Array<{ id: string; name: string; warehouseId?: string; identityId?: string; userId?: string }>;
    users: Array<{ id: string; fullName: string; username: string; role: string; identityId?: string; employeeId?: string }>;
  };
  sections: ComprehensiveReportSection[];
  pagination?: {
    enabled: boolean;
    page: number;
    pageSize: number;
    totalRows: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
  summary: {
    drawerBalance: number;
    reportBalance: number;
    carriedFromYesterday: number;
    reportProfit: number;
    reportProfitPercent: number;
    filteredSalesNet: number;
    filteredPurchasesNet: number;
    filteredCashIn: number;
    filteredCashOut: number;
    totalRows: number;
  };
  channelBreakdown?: {
    wholesale: ReportChannelMetrics;
    retail: ReportChannelMetrics;
    combined: ReportChannelMetrics;
  };
  itemLifecycle: ItemLifecyclePayload | null;
  itemPnl: {
    selectedItem: ItemPnlSummary | null;
    items: ItemPnlSummary[];
    portfolioTotals: {
      totalPurchaseValue: number;
      totalSalesValue: number;
      netSalesValue: number;
      cogs: number;
      totalDiscounts: number;
      salesReturnsValue: number;
      purchaseReturnsValue: number;
      allocatedExpenses: number;
      grossProfit: number;
      netProfit: number;
      totalLoss: number;
      stockValuation: number;
    };
  };
}

export interface ReportSourceDocumentResponse {
  ok: boolean;
  docType: string;
  title: string;
  document: Record<string, any>;
  auditTrail: Array<{
    id: string;
    timestamp: string;
    userName: string;
    action: string;
    module: string;
    oldValues?: Record<string, any> | null;
    newValues?: Record<string, any> | null;
    notes?: string;
  }>;
}

export interface RepDetailedReportInvoiceRow {
  id: string;
  invoiceNumber: string;
  date: string;
  type: 'sales' | 'purchase' | 'quote';
  status: string;
  dispatchStatus?: string;
  partyId: string;
  partyName: string;
  warehouseId?: string;
  warehouseName: string;
  representativeId?: string;
  representativeName?: string;
  grandTotal: number;
  paidAmount: number;
  remainingAmount: number;
  paymentStatus: 'paid' | 'partial' | 'credit';
  itemsCount: number;
  items: Array<{
    productId: string;
    productName: string;
    productCode?: string;
    barcode?: string;
    unit: string;
    unitFactor: number;
    quantity: number;
    unitPrice: number;
    discount: number;
    total: number;
  }>;
  notes?: string;
}

export interface RepDetailedReportItemRow {
  rowId: string;
  invoiceId: string;
  invoiceNumber: string;
  date: string;
  opType: 'sales' | 'purchase' | 'sales_return' | 'purchase_return';
  status: string;
  invoiceStatus?: string;
  paymentStatus?: 'paid' | 'partial' | 'credit';
  partyId: string;
  partyName: string;
  representativeName?: string;
  createdByName?: string;
  productId: string;
  productName: string;
  productCode?: string;
  barcode?: string;
  categoryName?: string;
  class1?: string;
  class2?: string;
  unit: string;
  quantity: number;
  unitFactor: number;
  unitPrice: number;
  grossTotal?: number;
  discount: number;
  total: number;
  returnedQty?: number;
  returnedValue?: number;
  netQty?: number;
  netValue?: number;
  paidAmount?: number;
  remainingAmount?: number;
}

export interface RepDetailedReportResponse {
  scope: {
    isRepScoped: boolean;
    representativeId?: string;
    representativeName?: string;
    canViewSuppliers: boolean;
    availableRepresentatives?: Array<{
      id: string;
      name: string;
      code?: string;
      warehouseId?: string;
    }>;
    accountBalanceNote: string;
  };
  summary: {
    salesCount: number;
    salesTotal: number;
    salesPaid: number;
    salesRemaining: number;
    salesReturnsCount: number;
    salesReturnsTotal: number;
    netSalesTotal: number;
    purchasesCount: number;
    purchasesTotal: number;
    purchasesPaid: number;
    purchasesRemaining: number;
    purchaseReturnsCount: number;
    purchaseReturnsTotal: number;
    purchaseReturnRequestsCount?: number;
    pendingPurchaseReturnRequestsCount?: number;
    salesReturnRequestsCount?: number;
    pendingSalesReturnRequestsCount?: number;
    collectionsCount: number;
    collectionsTotal: number;
    collectedByRepCount?: number;
    collectedByRepTotal?: number;
    collectedByBranchCount?: number;
    collectedByBranchTotal?: number;
    purchasePaymentsTotal: number;
    totalCustomerReceivables?: number;
    totalSupplierPayables?: number;
  };
  pagination?: {
    enabled: boolean;
    page: number;
    pageSize: number;
    totalRows: number;
    totalInvoices: number;
    totalItemRows: number;
    totalReturns: number;
    totalCollections: number;
    totalPurchaseReturnRequests: number;
    totalSalesReturnRequests?: number;
    totalPages: number;
    hasNextPage: boolean;
    hasPrevPage: boolean;
  };
  customersSummary: Array<{
    id: string;
    name: string;
    shopName?: string;
    phone: string;
    companyBalance: number;
    repSalesCount: number;
    repSalesTotal: number;
    repPaidTotal: number;
    repCollectionsTotal: number;
    repDirectCollectionsTotal?: number;
    branchCollectionsTotal?: number;
  }>;
  suppliersSummary: Array<{
    id: string;
    name: string;
    companyName?: string;
    phone: string;
    companyBalance: number;
    repPurchasesCount: number;
    repPurchasesTotal: number;
    repPaidTotal: number;
  }>;
  invoices: RepDetailedReportInvoiceRow[];
  itemRows: RepDetailedReportItemRow[];
  returns: InvoiceReturn[];
  purchaseReturnRequests?: PurchaseReturnRequest[];
  salesReturnRequests?: SalesReturnRequest[];
  collections: Array<{
    id: string;
    transactionNumber?: string;
    date: string;
    amount: number;
    partyId?: string;
    partyName: string;
    paymentMethod?: string;
    relatedDocId?: string;
    relatedDocNumber?: string;
    remainingAfter?: number;
    isInvoiceLinked?: boolean;
    collectionLocation?: 'rep' | 'branch';
    collectedByRep?: boolean;
    collectedByBranch?: boolean;
    collectorName?: string;
    collectorRole?: string;
    createdBy?: string;
    notes?: string;
  }>;
  purchasePayments?: Array<{
    id: string;
    transactionNumber?: string;
    date: string;
    amount: number;
    partyId?: string;
    partyName: string;
    paymentMethod?: string;
    relatedDocId?: string;
    relatedDocNumber?: string;
    remainingAfter?: number;
    createdBy?: string;
    notes?: string;
  }>;
}

export interface ServerUserSyncState {
  userId?: string;
  lastSendAt: string | null;
  lastSendStatus: 'never' | 'success' | 'failed';
  lastSendCount: number;
  lastSendSummary?: Record<string, number>;
  lastReceiveAt: string | null;
  lastReceiveStatus: 'never' | 'success' | 'failed';
  lastReceiveCount: number;
  lastReceiveSummary?: Record<string, number>;
  updatedAt?: string;
}

export interface ServerSendSyncResponse {
  ok: boolean;
  allSucceeded: boolean;
  sentAt: string | null;
  sentCount: number;
  deduplicatedCount: number;
  failedCount: number;
  conflictCount: number;
  summary: Record<string, number>;
  results: Array<{
    operationId: string;
    status: 'synced' | 'failed' | 'needs_review';
    deduplicated?: boolean;
    code?: string;
    error?: string;
    conflictId?: string;
    conflict?: SyncConflictRecord;
    result?: any;
  }>;
  syncState: ServerUserSyncState;
  serverTime: string;
}

export interface SendReceiveHistoryEntry {
  id: string;
  userId: string;
  type: 'send' | 'receive' | 'cloud_sync';
  status: 'success' | 'failed' | 'partial';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  count: number;
  sentCount?: number;
  receivedCount?: number;
  deduplicatedCount?: number;
  pendingRemainingCount?: number;
  pendingActionableCount?: number;
  failedCount?: number;
  conflictCount?: number;
  offlineSaved?: boolean;
  error?: string;
  detailsSummary?: string;
}

export interface CloudSyncResult {
  ok: boolean;
  status: 'success' | 'partial' | 'failed' | 'offline';
  alreadyInProgress?: boolean;
  unauthorized?: boolean;
  sentCount: number;
  deduplicatedCount: number;
  receivedRecordsCount: number;
  pendingRemainingCount: number;
  pendingActionableCount: number;
  failedCount: number;
  conflictCount: number;
  durationMs: number;
  timestamp: string;
  message: string;
  error?: string;
}

export interface ReceivePreviewResponse {
  ok: boolean;
  syncState: ServerUserSyncState;
  hasUpdates: boolean;
  hasActionableItems: boolean;
  totalItemsCount: number;
  actionableCount: number;
  summary: {
    custodyDispatchesCount: number;
    cashTransfersCount: number;
    dispatchBatchesCount: number;
    purchaseInvoicesCount?: number;
    updatedDocumentsCount: number;
    updatedCatalogCount?: number;
    updatedCustomersCount?: number;
    updatedInvoicesCount?: number;
  };
  items: {
    custodyDispatches: Array<{
      id: string;
      requestNumber: string;
      date: string;
      sourceWarehouseName: string;
      targetWarehouseName: string;
      itemsCount: number;
      totalQty: number;
      notes?: string;
      createdAt: string;
    }>;
    cashTransfers: Array<{
      id: string;
      transferNumber: string;
      date: string;
      direction: string;
      senderName: string;
      amount: number;
      notes?: string;
      sentAt: string;
    }>;
    dispatchBatches: Array<{
      id: string;
      batchNumber: string;
      senderName: string;
      representativeName?: string;
      isFromRepresentative?: boolean;
      salesCount: number;
      purchasesCount?: number;
      collectionsCount: number;
      returnsCount: number;
      totalAmount: number;
      sentAt?: string;
      receiptStatus: string;
      unresolvedOperationsCount?: number;
      failedOperationsCount?: number;
      needsReviewOperationsCount?: number;
    }>;
    purchaseInvoices?: Array<{
      id: string;
      invoiceNumber: string;
      date: string;
      supplierName: string;
      representativeName?: string;
      warehouseName?: string;
      grandTotal: number;
      paidAmount: number;
      itemsCount: number;
      sentAt?: string;
      dispatchStatus: string;
    }>;
    updatedDocuments: Array<{
      kind: string;
      id: string;
      number: string;
      status: string;
      date: string;
    }>;
    updatedCatalogItems?: Array<{
      id: string;
      name: string;
      code: string;
      sellingPrice: number;
    }>;
    updatedCustomerItems?: Array<{
      id: string;
      name: string;
      code?: string;
    }>;
  };
  serverTime: string;
}

export interface ReceiveConfirmResponse {
  ok: boolean;
  allSucceeded: boolean;
  nothingAvailable?: boolean;
  statusMessageAr?: string;
  receivedAt: string | null;
  receivedCount: number;
  summary: {
    custodyDispatchesCount: number;
    cashTransfersCount: number;
    dispatchBatchesCount: number;
    purchaseInvoicesCount?: number;
    salesCount?: number;
    purchasesCount?: number;
    totalInvoicesCount?: number;
    collectionsCount?: number;
    returnsCount?: number;
    updatedDocumentsCount: number;
    updatedCatalogCount?: number;
    updatedCustomersCount?: number;
    updatedInvoicesCount?: number;
  };
  succeededItems?: Array<{ type: string; id: string; label?: string; deduplicated?: boolean }>;
  failedItems?: Array<{ type: string; id: string; label?: string; error: string }>;
  errors: Array<{ type: string; id: string; error: string }>;
  syncState: ServerUserSyncState;
  bootstrap?: any;
}

export interface ReceiveFromRepsPreviewResponse {
  ok: boolean;
  hasPendingItems: boolean;
  actionableCount: number;
  noPendingMessage?: string;
  summary: {
    dispatchBatchesCount: number;
    purchaseInvoicesCount: number;
    cashTransfersCount: number;
    salesCount: number;
    purchasesCount: number;
    totalInvoicesCount: number;
    collectionsCount: number;
    returnsCount: number;
  };
  items: {
    dispatchBatches: Array<{
      id: string;
      batchNumber: string;
      senderName: string;
      representativeName?: string;
      salesCount: number;
      purchasesCount?: number;
      collectionsCount: number;
      returnsCount: number;
      totalAmount: number;
      sentAt?: string;
      receiptStatus: string;
    }>;
    purchaseInvoices: Array<{
      id: string;
      invoiceNumber: string;
      date: string;
      supplierName: string;
      representativeName?: string;
      warehouseName?: string;
      grandTotal: number;
      paidAmount: number;
      itemsCount: number;
      sentAt?: string;
      dispatchStatus: string;
    }>;
    cashTransfers: Array<{
      id: string;
      transferNumber: string;
      date: string;
      direction: string;
      senderName: string;
      amount: number;
      notes?: string;
      sentAt: string;
    }>;
  };
  syncState: ServerUserSyncState;
  serverTime: string;
}

export interface ReceiveFromRepsConfirmResponse {
  ok: boolean;
  allSucceeded: boolean;
  nothingAvailable?: boolean;
  statusMessageAr: string;
  receivedAt: string | null;
  receivedCount: number;
  summary: {
    dispatchBatchesCount: number;
    purchaseInvoicesCount: number;
    cashTransfersCount: number;
    salesCount: number;
    purchasesCount: number;
    totalInvoicesCount: number;
    collectionsCount: number;
    returnsCount: number;
  };
  succeededItems: Array<{ type: string; id: string; label?: string; deduplicated?: boolean }>;
  failedItems: Array<{ type: string; id: string; label?: string; error: string }>;
  errors: Array<{ type: string; id: string; error: string }>;
  syncState: ServerUserSyncState;
  bootstrap?: any;
}

export interface RepresentativeAccountStatement {
  representative: Representative;
  balanceSummary: {
    openingBalance: number;
    currentBalance: number;
    owedByRep: number;
    owedToRep: number;
    direction: 'debt' | 'credit' | 'settled';
    statusLabel: 'عليه' | 'له' | 'متعادل';
    issuedToRepTotal: number;
    receivedToCompanyTotal: number;
    pendingTransfersCount: number;
  };
  movements: Array<{
    id: string;
    transferNumber: string;
    date: string;
    timestamp: string;
    direction: string;
    senderId: string;
    senderName: string;
    receiverId: string;
    receiverName: string;
    amount: number;
    cashboxId?: string;
    cashboxName?: string;
    notes?: string;
    status: string;
    sentAt?: string;
    confirmedAt?: string;
    confirmedBy?: string;
  }>;
}

export interface SendReceiveLogTransferRow {
  id: string;
  docType: 'rep_item_transfer' | 'stock_transfer';
  documentNumber: string;
  createdAt: string;
  date: string;
  representativeId?: string;
  representativeName: string;
  sourceWarehouseName: string;
  targetWarehouseName: string;
  items: Array<{
    productId: string;
    productName: string;
    unit: string;
    quantity: number;
  }>;
  status: string;
  sentAt?: string;
  receivedAt?: string;
  receivedBy?: string;
  confirmationDetails?: string;
}

export interface SendReceiveLogDispatchRow {
  id: string;
  docType: 'rep_item_transfer' | 'rep_custody_return_request' | 'sync_dispatch_batch' | 'rep_transfer' | 'purchase_invoice';
  docId: string;
  operationType: string;
  operationTypeLabel: string;
  documentNumber: string;
  senderName: string;
  receiverName: string;
  representativeId?: string;
  representativeName?: string;
  timestamp: string;
  durationMs?: number | null;
  sendResult: string;
  status: string;
}

export interface SendReceiveLogConfirmationRow {
  id: string;
  docType: 'rep_item_transfer' | 'rep_custody_return_request' | 'sync_dispatch_batch' | 'rep_transfer';
  docId: string;
  operationTypeLabel: string;
  documentNumber: string;
  representativeId?: string;
  representativeName?: string;
  arrivedStatus: string;
  repConfirmed?: boolean;
  adminConfirmed?: boolean;
  approvedQty?: number;
  rejectedOrDisputedQty?: number;
  discrepancyNotes?: string;
  confirmedByName: string;
  confirmedAt: string;
}

export interface SendReceiveActivityLogResponse {
  ok: boolean;
  transferOrders: SendReceiveLogTransferRow[];
  custodyReturnRequests: RepCustodyReturnRequest[];
  dispatchLogs: SendReceiveLogDispatchRow[];
  confirmationLogs: SendReceiveLogConfirmationRow[];
}

// نظام استيراد البيانات من Excel (XLSX / XLS)
export type ExcelImportEntityType = 'customers' | 'suppliers' | 'products';
export type ExcelImportDuplicateMode = 'skip' | 'update' | 'manual';
export type ExcelImportRowAction = 'create' | 'update' | 'skip';

export interface ExcelImportRowError {
  field?: string;
  messageAr: string;
  messageEn: string;
}

export interface ExcelImportRowCandidate {
  rowIndex: number; // 1-based row index inside worksheet
  raw: Record<string, any>;
  mapped: Record<string, any>;
  status: 'valid' | 'invalid' | 'duplicate';
  errors: ExcelImportRowError[];
  duplicateReason?: 'code' | 'barcode' | 'phone' | 'name' | 'batch_duplicate';
  duplicateMatchId?: string;
  duplicateMatchName?: string;
  duplicateMatchCode?: string;
  isDuplicateInBatch?: boolean;
  action: ExcelImportRowAction;
  excluded?: boolean;
}

export interface ExcelImportBatch {
  id: string;
  entityType: ExcelImportEntityType;
  sourceProgram: string;
  fileName: string;
  sheetName: string;
  duplicateMode: ExcelImportDuplicateMode;
  allowUpdateBalancesAndStock: boolean;
  defaultWarehouseId?: string | null;
  totalRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  status: 'committed' | 'rolled_back' | 'partially_rolled_back' | string;
  mapping?: Record<string, any>;
  summary?: {
    rejectedCount?: number;
    rejectedRows?: Array<{ rowNumber: number; name?: string; errors?: string[] }>;
    skippedDetails?: Array<{ rowNumber: number; name?: string; reason?: string; existingId?: string }>;
  };
  createdByUserId?: string;
  createdByName?: string;
  createdAt: string;
  rolledBackAt?: string | null;
  rolledBackBy?: string | null;
}

export interface ExcelImportMappingPreset {
  id: string;
  name: string;
  entityType: ExcelImportEntityType;
  sourceProgram: string;
  mapping: Record<string, string>;
  createdBy?: string;
  createdAt: string;
  updatedAt?: string;
}

export interface ExcelImportExecutePayload {
  entityType: ExcelImportEntityType;
  sourceProgram?: string;
  fileName?: string;
  sheetName?: string;
  duplicateMode: ExcelImportDuplicateMode;
  allowUpdateBalancesAndStock?: boolean;
  skipInvalidRows?: boolean;
  defaultWarehouseId?: string;
  mapping?: Record<string, string>;
  rows: Array<Record<string, any>>;
  idempotencyKey?: string;
}

export interface ExcelImportExecuteResponse {
  ok: boolean;
  deduplicated?: boolean;
  batch: ExcelImportBatch;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  rejectedRows?: Array<{ rowNumber: number; name?: string; errors?: string[] }>;
  skippedDetails?: Array<{ rowNumber: number; name?: string; reason?: string; existingId?: string }>;
}
