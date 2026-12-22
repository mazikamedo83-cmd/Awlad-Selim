import React, { useState, useEffect, useMemo } from 'react';
import {
  Wallet,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ArrowDownCircle,
  ArrowUpCircle,
  TrendingUp,
  Tag,
  LayoutDashboard,
  ShoppingBag,
  Truck,
  Boxes,
  Landmark,
  FileSpreadsheet,
  Users,
  UserCheck,
  BarChart3,
  ShieldCheck,
  Settings,
  X,
} from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useData } from '../../context/DataContext';
import { usePreferences } from '../../context/PreferencesContext';
import { CashOperationType } from '../../types';
import { canUserAccessSync } from '../../utils/syncPermissions';

export type NavItemKey =
  | 'dashboard'
  | 'customer-orders'
  | 'sales-invoices'
  | 'quotes'
  | 'new-sale'
  | 'customers'
  | 'sales-returns'
  | 'deleted-invoices'
  | 'purchase-invoices'
  | 'new-purchase'
  | 'suppliers'
  | 'purchase-returns'
  | 'products'
  | 'product-categories'
  | 'units-settings'
  | 'warehouses'
  | 'stock-transfers'
  | 'stock-transfers-orders'
  | 'stock-adjustments'
  | 'stock-counts'
  | 'damaged-stock'
  | 'stock-movements'
  | 'availability-requests'
  | 'item-movement-report'
  | 'excel-import'
  | 'abu-selim-import'
  | 'accounts'
  | 'customer-accounts'
  | 'supplier-accounts'
  | 'cashboxes'
  | 'cashbox-transfer'
  | 'treasury-hub'
  | 'financial-transfers'
  | 'rep-financial-custody'
  | 'money-movements'
  | 'treasury-reports'
  | 'expenses'
  | 'personal-accounts'
  | 'cheques'
  | 'installments'
  | 'reps'
  | 'rep-transfers'
  | 'refresh-sync'
  | 'employees'
  | 'reports'
  | 'users'
  | 'audit-log'
  | 'system-settings'
  | 'server-settings'
  | 'backup'
  | 'migration'
  | 'branches-settings'
  | 'barcode-settings'
  | 'printers-settings'
  | 'invoice-settings'
  | 'mobile-settings'
  | 'online-sync-settings'
  | 'shortcuts-settings'
  | 'storefront-manager'
  | 'services-settings'
  | 'min-order-settings'
  | 'diagnostics-settings';

interface SidebarProps {
  currentPage: NavItemKey;
  onNavigate: (page: NavItemKey) => void;
  isOpen: boolean;
  onClose: () => void;
  isCollapsed?: boolean;
  onToggleCollapse?: () => void;
  onOpenCashOp?: (mode: CashOperationType) => void;
  mobileDrawer?: boolean;
}

interface NavSection {
  id: string;
  title: string;
  icon: React.ElementType;
  permission?: string | string[];
  items: Array<{
    key: NavItemKey;
    label: string;
    permission?: string | string[];
    allowAllStaff?: boolean;
    badge?: string;
  }>;
}

export const Sidebar: React.FC<SidebarProps> = ({
  currentPage,
  onNavigate,
  isOpen,
  onClose,
  isCollapsed = false,
  onToggleCollapse,
  onOpenCashOp,
  mobileDrawer = false,
}) => {
  const { hasPermission, currentUser } = useAuth();
  const {
    customerItemOrders = [],
    pendingSendReceiveCount = 0,
    availabilityRequestsOpenCount = 0,
  } = useData();
  const { dir, t, language } = usePreferences();
  const isLtr = dir === 'ltr';
  const pendingOrdersCount = customerItemOrders.filter((o) => o.status === 'pending').length;

  // Closed by default: only one section open at a time (accordion)
  const [openSectionId, setOpenSectionId] = useState<string | null>(null);
  const prevPageRef = React.useRef<NavItemKey | null>(null);

  const navSections: NavSection[] = useMemo(
    () => [
      {
        id: 'sales',
        title: t('المبيعات والعملاء', 'Sales & Customers'),
        icon: ShoppingBag,
        permission: 'canManageSales',
        items: [
          {
            key: 'customer-orders',
            label: t('طلبات العملاء والمندوبين', 'Customer & Rep Orders'),
            badge: pendingOrdersCount > 0 ? `${pendingOrdersCount}` : undefined,
          },
          { key: 'sales-invoices', label: t('فواتير المبيعات', 'Sales Invoices') },
          { key: 'quotes', label: t('عروض الأسعار', 'Price Quotes') },
          { key: 'new-sale', label: t('فاتورة مبيعات جديدة (+)', 'New Sales Invoice (+)') },
          { key: 'customers', label: t('العملاء والأرصدة', 'Customers & Balances') },
          { key: 'sales-returns', label: t('مرتجع المبيعات', 'Sales Returns') },
          { key: 'deleted-invoices', label: t('الفواتير المحذوفة والملغاة', 'Deleted & Cancelled Invoices'), permission: 'canViewDeletedInvoices' },
        ],
      },
      {
        id: 'purchases',
        title: t('المشتريات والموردون', 'Purchases & Suppliers'),
        icon: Truck,
        permission: ['canManagePurchases', 'canCreatePurchase'],
        items: [
          { key: 'purchase-invoices', label: t('فواتير المشتريات', 'Purchase Invoices') },
          { key: 'new-purchase', label: t('فاتورة شراء جديدة (+)', 'New Purchase Invoice (+)') },
          { key: 'suppliers', label: t('دليل الموردين والأرصدة', 'Suppliers & Balances') },
          { key: 'purchase-returns', label: t('مرتجع المشتريات', 'Purchase Returns'), permission: 'canManagePurchases' },
        ],
      },
      {
        id: 'inventory',
        title: t('المخازن والمنتجات', 'Inventory & Products'),
        icon: Boxes,
        permission: 'canManageInventory',
        items: [
          { key: 'products', label: t('المنتجات والأسعار', 'Products & Pricing') },
          { key: 'product-categories', label: t('تصنيفات السلع', 'Product Categories') },
          {
            key: 'units-settings',
            label: t('الوحدات ومعاملات التحويل', 'Units & Conversions'),
            permission: ['canManageInventory', 'canManageSettings'],
          },
          { key: 'abu-selim-import', label: t('استيراد الملفات', 'Import Files') },
          { key: 'warehouses', label: t('أرصدة المستودعات', 'Warehouse Balances'), permission: 'canManageWarehouses' },
          {
            key: 'stock-transfers-orders',
            label: t('أوامر التحويل', 'Transfer Orders'),
            permission: ['canCreateStockTransfer', 'canApproveStockTransfer', 'canExecuteStockTransfer', 'canManageInventory'],
          },
          {
            key: 'stock-counts',
            label: t('جرد المخزن المعتمد', 'Approved Stock Counts'),
            permission: ['canCreateStockCount', 'canApproveStockCount', 'canManageInventory'],
          },
          { key: 'stock-adjustments', label: t('تسوية سريعة للمخزون', 'Quick Stock Adjustment') },
          { key: 'damaged-stock', label: t('بضاعة تالفة ومنتهية', 'Damaged & Expired Stock') },
          { key: 'stock-movements', label: t('سجل حركة الأصناف', 'Stock Movement Log') },
          {
            key: 'availability-requests',
            label: t('طلبات توفير الأصناف', 'Availability Requests'),
            permission: ['canManageInventory', 'canManageSales', 'canManagePurchases', 'canManageMarketing', 'canViewReports', 'canApprove'],
            badge: availabilityRequestsOpenCount > 0 ? `${availabilityRequestsOpenCount}` : undefined,
          },
        ],
      },
      {
        id: 'excel-import-section',
        title: t('استيراد البيانات من Excel', 'Excel Data Import'),
        icon: FileSpreadsheet,
        permission: ['canManageInventory', 'canManageSales', 'canManagePurchases', 'canCreatePurchase', 'canAdd', 'canManageAccounts'],
        items: [
          {
            key: 'excel-import',
            label: t('استيراد العملاء والموردين والأصناف', 'Import Customers, Suppliers & Products'),
            permission: ['canManageInventory', 'canManageSales', 'canManagePurchases', 'canCreatePurchase', 'canAdd', 'canManageAccounts'],
          },
        ],
      },
      {
        id: 'finance',
        title: t('الحسابات والخزائن', 'Finance & Cashboxes'),
        icon: Landmark,
        permission: ['canManageCashboxes', 'canManageAccounts'],
        items: [
          {
            key: 'customer-accounts',
            label: t('حسابات العملاء وكشوف الحساب', 'Customer Accounts & Statements'),
            permission: ['canManageAccounts', 'canManageCashboxes'],
          },
          {
            key: 'supplier-accounts',
            label: t('حسابات الموردين وكشوف الحساب', 'Supplier Accounts & Statements'),
            permission: ['canManageAccounts', 'canManageCashboxes'],
          },
          { key: 'cashboxes', label: t('الخزائن والبنوك', 'Cashboxes & Banks'), permission: 'canManageCashboxes' },
          { key: 'cashbox-transfer', label: t('تحويل بين الخزائن', 'Cashbox Transfer'), permission: 'canManageCashboxes' },
          { key: 'treasury-hub', label: t('إدارة الخزائن والبنوك (مطور)', 'Advanced Treasury & Banks'), permission: ['canManageCashboxes', 'canViewCashboxes'] },
          { key: 'financial-transfers', label: t('التحويلات المالية وأموال بالطريق', 'Financial Transfers & In-Transit'), permission: ['canManageCashboxes', 'canCreateTreasuryTransfer'] },
          { key: 'money-movements', label: t('حركة الأموال المركزية', 'Central Money Movements'), permission: ['canManageCashboxes', 'canViewCashboxes', 'canManageAccounts'] },
          { key: 'expenses', label: t('المصروفات والإيرادات', 'Expenses & Revenues'), permission: 'canManageCashboxes' },
          {
            key: 'personal-accounts',
            label: t('الحسابات الشخصية للملاك', 'Owners Personal Accounts'),
            permission: 'canViewPersonalAccounts',
          },
        ],
      },
      {
        id: 'cheques-inst',
        title: t('الشيكات والأقساط', 'Cheques & Installments'),
        icon: FileSpreadsheet,
        permission: 'canManageAccounts',
        items: [
          { key: 'cheques', label: t('الشيكات (واردة / صادرة)', 'Cheques (Incoming / Outgoing)') },
          { key: 'installments', label: t('إدارة وجدولة الأقساط', 'Installments & Scheduling') },
        ],
      },
      {
        id: 'representatives',
        title: t('المندوبون والتحويلات', 'Representatives & Transfers'),
        icon: UserCheck,
        permission: ['canManageReps', 'canManageTransfers'],
        items: [
          {
            key: 'refresh-sync',
            label: t('سجل الإرسال والاستلام', 'Send & Receive Log'),
            permission: ['canManageReps', 'canManageTransfers', 'canManageSales', 'canManageAccounts', 'canApprove'],
            badge: pendingSendReceiveCount > 0 ? `${pendingSendReceiveCount}` : undefined,
          },
          { key: 'reps', label: t('قائمة المناديب والعهد', 'Representatives & Custody'), permission: 'canManageReps' },
          { key: 'rep-transfers', label: t('التحويلات النقدية للمناديب', 'Rep Cash Transfers'), permission: 'canManageTransfers' },
          { key: 'rep-financial-custody', label: t('العهد المالية وكشف الحساب', 'Rep Financial Custody'), permission: ['canManageReps', 'canManageCashboxes', 'canDeliverCustody', 'canReceiveCustody'] },
        ],
      },
      {
        id: 'employees',
        title: t('الموظفون', 'Employees'),
        icon: Users,
        permission: 'canManageEmployees',
        items: [
          { key: 'employees', label: t('شؤون الموظفين', 'HR & Payroll') },
        ],
      },
      {
        id: 'reports',
        title: t('التقارير المحاسبية', 'Accounting Reports'),
        icon: BarChart3,
        permission: 'canViewReports',
        items: [
          { key: 'reports', label: t('جميع التقارير والأرباح', 'All Reports & Profit') },
          {
            key: 'item-movement-report',
            label: t('تقرير حركة الصنف المفصل', 'Detailed Item Movement Report'),
            permission: ['canViewReports', 'canManageInventory'],
          },
          {
            key: 'treasury-reports',
            label: t('تقارير الخزائن والعهد والمطابقة', 'Treasury & Custody Reports'),
            permission: ['canViewReports', 'canViewTreasuryReports', 'canManageCashboxes'],
          },
        ],
      },
      {
        id: 'management',
        title: t('المستخدمون والصلاحيات', 'Users & Permissions'),
        icon: ShieldCheck,
        permission: 'canManageUsers',
        items: [
          { key: 'users', label: t('إدارة المستخدمين', 'Users Management') },
          { key: 'audit-log', label: t('سجل العمليات (Audit)', 'Audit Log') },
        ],
      },
      {
        id: 'marketing',
        title: t('العروض والتسويق', 'Offers & Marketing'),
        icon: Tag,
        permission: 'canManageMarketing',
        items: [
          {
            key: 'storefront-manager',
            label: t('إدارة العروض والأقسام والبانرات', 'Offers, Collections & Banners'),
            permission: 'canManageMarketing',
          },
        ],
      },
      {
        id: 'settings',
        title: t('الإعدادات والنسخ الاحتياطي', 'Settings & Backup'),
        icon: Settings,
        permission: 'canManageSettings',
        items: [
          { key: 'system-settings', label: t('إعدادات النظام والحساب', 'System & Account Settings'), allowAllStaff: true },
          { key: 'branches-settings', label: t('إدارة الفروع', 'Branches Management') },
          { key: 'barcode-settings', label: t('إعدادات الباركود', 'Barcode Settings') },
          { key: 'printers-settings', label: t('الطابعات المتعددة', 'Multiple Printers') },
          { key: 'invoice-settings', label: t('تصميم وإعدادات الفاتورة', 'Invoice Design & Settings') },
          { key: 'mobile-settings', label: t('إعدادات تطبيق الهاتف', 'Mobile App Settings') },
          { key: 'min-order-settings', label: t('الحد الأدنى للطلب', 'Minimum Order') },
          { key: 'online-sync-settings', label: t('مزامنة أونلاين', 'Online Sync') },
          { key: 'services-settings', label: t('الخدمات والتنبيهات', 'Services & Alerts') },
          { key: 'server-settings', label: t('إعدادات السيرفر والاتصال', 'Server & Connection') },
          { key: 'diagnostics-settings', label: t('سجل التشخيص والأخطاء', 'Diagnostic & Error Logs') },
          { key: 'backup', label: t('النسخ الاحتياطي والاستعادة', 'Backup & Restore') },
          { key: 'migration', label: t('سجل الترحيل و PostgreSQL', 'Migration & PostgreSQL') },
          { key: 'shortcuts-settings', label: t('اختصارات لوحة المفاتيح', 'Keyboard Shortcuts'), allowAllStaff: true },
        ],
      },
    ],
    [pendingOrdersCount, pendingSendReceiveCount, availabilityRequestsOpenCount, language]
  );

  // Auto-open ONLY the section owning the current page when navigating (keep all others closed)
  useEffect(() => {
    if (prevPageRef.current === currentPage) return;
    prevPageRef.current = currentPage;
    if (currentPage === 'dashboard') {
      setOpenSectionId(null);
      return;
    }
    const ownerSection = navSections.find((sec) => sec.items.some((it) => it.key === currentPage));
    setOpenSectionId(ownerSection ? ownerSection.id : null);
  }, [currentPage, navSections]);

  // Escape key closes the mobile sliding drawer ONLY when no modal is open (never auto-closes docked desktop sidebar)
  useEffect(() => {
    if (!isOpen || !mobileDrawer) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('[role="dialog"], [aria-modal="true"], .fixed.inset-0.z-50')) return;
      onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, mobileDrawer, onClose]);

  const checkPerm = (perm?: string | string[]) => {
    if (!perm) return true;
    if (currentUser?.role === 'admin') return true;
    if (Array.isArray(perm)) return perm.some((p) => hasPermission(p as any));
    return hasPermission(perm as any);
  };

  const canSync = canUserAccessSync(currentUser);
  const filteredSections = navSections
    .map((section) => {
      const sectionAllowed = checkPerm(section.permission);
      const allowedItems = section.items.filter((item) => {
        if (item.key === 'refresh-sync' && !canSync) return false;
        if (item.allowAllStaff) return true;
        if (item.permission) return checkPerm(item.permission);
        return sectionAllowed;
      });
      return {
        ...section,
        items: allowedItems,
      };
    })
    .filter((section) => section.items.length > 0);

  const toggleSection = (id: string) => {
    setOpenSectionId((prev) => (prev === id ? null : id));
  };

  const handleItemClick = (key: NavItemKey) => {
    onNavigate(key);
    if (mobileDrawer) {
      onClose();
    }
  };

  if (!mobileDrawer && !isOpen) {
    return null;
  }

  return (
    <>
      {/* Backdrop Overlay for Mobile Sliding Drawer ONLY */}
      {mobileDrawer && isOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/50 dark:bg-[#040B17]/75 backdrop-blur-[2px] transition-opacity no-print"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      {/* Compact Dark Navy Vertical Sidebar */}
      <aside
        id="system-sections-drawer"
        aria-label={t('قائمة الأقسام الجانبية', 'Sidebar Sections Menu')}
        aria-hidden={!isOpen}
        className={`${
          mobileDrawer
            ? `fixed top-0 bottom-0 ${isLtr ? 'left-0 border-r' : 'right-0 border-l'} z-50 w-[78vw] max-w-[260px] shadow-2xl transition-transform duration-200 ease-out ${
                isOpen
                  ? 'translate-x-0 pointer-events-auto'
                  : isLtr
                  ? '-translate-x-full pointer-events-none'
                  : 'translate-x-full pointer-events-none'
              }`
            : `relative shrink-0 h-full ${isLtr ? 'border-r' : 'border-l'} ${
                isCollapsed ? 'w-12' : 'w-[186px] sm:w-[214px]'
              }`
        } bg-[#001868] dark:bg-[#060F2E] text-white border-[#002888] dark:border-[#1D3570] flex flex-col pt-safe pb-safe select-none no-print`}
      >
        {/* Top Brand Identity Header */}
        <div className="h-11 flex items-center justify-between px-2.5 bg-[#001050] dark:bg-[#040A20] border-b border-[#FFB800]/45 shrink-0">
          <div className={`flex items-center gap-2 min-w-0 ${isCollapsed ? 'lg:hidden' : ''}`}>
            <img
              src="/tejarty-store-logo.png"
              alt={t('تجارتي ستور', 'TEJARTY STORE')}
              className="h-7 w-9 object-contain bg-white no-dark-surface rounded-md p-0.5 shrink-0"
            />
            <div className="text-start min-w-0 leading-tight">
              <span className="block font-black text-[11px] text-white leading-snug line-clamp-2">
                {t('تجارتي ستور', 'TEJARTY STORE')}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {!mobileDrawer && onToggleCollapse && (
              <button
                type="button"
                onClick={onToggleCollapse}
                className="hidden lg:flex h-7 w-7 items-center justify-center rounded-md text-blue-200 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                aria-label={isCollapsed ? t('توسيع القائمة', 'Expand Sidebar') : t('طي القائمة', 'Collapse Sidebar')}
                title={isCollapsed ? t('توسيع القائمة', 'Expand Sidebar') : t('طي القائمة', 'Collapse Sidebar')}
              >
                {isLtr ? (
                  isCollapsed ? <ChevronRight className="w-3.5 h-3.5" /> : <ChevronLeft className="w-3.5 h-3.5" />
                ) : (
                  isCollapsed ? <ChevronLeft className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
            )}
            <button
              type="button"
              data-testid="sidebar-close-btn"
              onClick={onClose}
              className={`h-7 ${isCollapsed ? 'w-7 px-0' : 'px-2'} flex items-center justify-center gap-1 rounded-md bg-white/10 hover:bg-white/20 text-white text-[11px] font-bold transition-colors cursor-pointer shrink-0`}
              aria-label={t('إغلاق قائمة الأقسام', 'Close Sections Menu')}
              title={t('إغلاق القائمة الجانبية', 'Close Sidebar')}
            >
              <X className="w-3.5 h-3.5 shrink-0" />
              {!isCollapsed && <span>{t('إغلاق', 'Close')}</span>}
            </button>
          </div>
        </div>

        {/* Collapsed Slim Rail Mode (Desktop lg+) */}
        {isCollapsed && (
          <div className="hidden lg:flex flex-col items-center flex-1 overflow-y-auto py-2 gap-1 no-scrollbar">
            <button
              type="button"
              onClick={() => handleItemClick('dashboard')}
              title={t('الصفحة الرئيسية', 'Home Dashboard')}
              className={`w-9 h-9 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                currentPage === 'dashboard'
                  ? 'bg-[#002888] ring-1 ring-[#FFB800]/60 text-white'
                  : 'text-blue-200 hover:text-white hover:bg-white/10'
              }`}
            >
              <LayoutDashboard className="w-4 h-4" />
            </button>
            {filteredSections.map((section) => {
              const SectionIcon = section.icon;
              const hasActiveChild = section.items.some((item) => item.key === currentPage);
              return (
                <button
                  key={section.id}
                  type="button"
                  title={section.title}
                  onClick={() => {
                    const firstItem = section.items[0];
                    if (firstItem) handleItemClick(firstItem.key);
                  }}
                  className={`w-9 h-9 rounded-md flex items-center justify-center transition-colors cursor-pointer ${
                    hasActiveChild
                      ? 'bg-[#002888] ring-1 ring-[#FFB800]/60 text-white'
                      : 'text-blue-200 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <SectionIcon className="w-4 h-4" />
                </button>
              );
            })}
          </div>
        )}

        {/* Clean Single-Line Dark Navy Sections List */}
        <nav
          className={`flex-1 overflow-y-auto overscroll-contain px-1.5 py-2 space-y-0.5 ${isCollapsed ? 'lg:hidden' : ''}`}
          aria-label={t('روابط الأقسام', 'Sections Navigation')}
        >
          {/* Main Dashboard Link */}
          <button
            type="button"
            onClick={() => handleItemClick('dashboard')}
            className={`w-full h-8 flex items-center justify-between px-2.5 rounded-md text-xs transition-colors cursor-pointer ${
              currentPage === 'dashboard'
                ? 'bg-[#002888] border-s-2 border-[#FFB800] text-white font-black'
                : 'text-blue-100 hover:bg-white/10 hover:text-white font-bold'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <LayoutDashboard className="w-4 h-4 shrink-0" />
              <span className="truncate">{t('الصفحة الرئيسية', 'Home')}</span>
            </div>
            {isLtr ? (
              <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-70" />
            ) : (
              <ChevronLeft className="w-3.5 h-3.5 shrink-0 opacity-70" />
            )}
          </button>

          {/* Subtle Divider */}
          <div className="my-1.5 border-t border-white/10" />

          {/* Clean Flat Sections List */}
          <div className="divide-y divide-white/8">
            {filteredSections.map((section) => {
              const SectionIcon = section.icon;
              const isExpanded = openSectionId === section.id;
              const hasActiveChild = section.items.some((item) => item.key === currentPage);

              return (
                <div key={section.id} className="py-0.5">
                  <button
                    type="button"
                    onClick={() => toggleSection(section.id)}
                    aria-expanded={isExpanded}
                    className={`w-full h-8 flex items-center justify-between px-2.5 rounded-md text-xs transition-colors cursor-pointer ${
                      hasActiveChild
                        ? 'bg-[#002888] dark:bg-[#0E4BB8]/90 text-white font-black'
                        : isExpanded
                        ? 'bg-white/12 text-white font-bold'
                        : 'text-blue-100/90 hover:bg-white/10 hover:text-white font-bold'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <SectionIcon
                        className={`w-4 h-4 shrink-0 ${
                          hasActiveChild || isExpanded ? 'text-white' : 'text-blue-200/80'
                        }`}
                      />
                      <span className="truncate">{section.title}</span>
                    </div>
                    <ChevronDown
                      className={`w-3.5 h-3.5 shrink-0 opacity-75 transition-transform duration-150 ${
                        isExpanded ? 'rotate-180 text-white' : ''
                      }`}
                    />
                  </button>

                  {isExpanded && (
                    <div className="mt-0.5 mb-1 ms-3 ps-2 border-s border-white/15 space-y-0.5">
                      {section.items.map((item) => {
                        const isActive = currentPage === item.key;
                        return (
                          <button
                            key={item.key}
                            type="button"
                            onClick={() => handleItemClick(item.key)}
                            className={`w-full min-h-[28px] flex items-center justify-between gap-1.5 px-2 py-1 rounded-md text-[11.5px] transition-colors cursor-pointer text-start ${
                              isActive
                                ? 'bg-[#0038A0] border-s-2 border-[#FFB800] text-white font-black'
                                : 'text-blue-100/80 hover:bg-white/10 hover:text-white font-medium'
                            }`}
                          >
                            <span className="truncate">{item.label}</span>

                            {item.badge && (
                              <span
                                className={`text-[10px] font-bold font-mono tabular-nums px-1.5 py-0.5 rounded shrink-0 ${
                                  isActive
                                    ? 'bg-white/25 text-white'
                                    : 'bg-[#002888] text-blue-100 border border-white/15'
                                }`}
                              >
                                {item.badge}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Compact Quick Cash Operations (non-duplicated actions only) */}
          {checkPerm('canManageCashboxes') && onOpenCashOp && (
            <div className="pt-2 mt-1 border-t border-white/10 px-1 space-y-1">
              <div className="flex items-center gap-1.5 px-1 text-[10.5px] font-bold text-blue-200/80">
                <Wallet className="w-3 h-3 shrink-0" />
                <span>{t('العمليات النقدية', 'Cash Operations')}</span>
              </div>
              <div className="grid grid-cols-2 gap-1 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => {
                    onOpenCashOp('cash_deposit');
                    if (mobileDrawer) onClose();
                  }}
                  className="h-7 flex items-center justify-center gap-1 rounded bg-white/10 hover:bg-white/18 text-white transition-colors cursor-pointer"
                >
                  <ArrowDownCircle className="w-3 h-3 text-emerald-300 shrink-0" />
                  <span className="truncate">{t('إيداع نقدي', 'Deposit')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onOpenCashOp('cash_withdrawal');
                    if (mobileDrawer) onClose();
                  }}
                  className="h-7 flex items-center justify-center gap-1 rounded bg-white/10 hover:bg-white/18 text-white transition-colors cursor-pointer"
                >
                  <ArrowUpCircle className="w-3 h-3 text-rose-300 shrink-0" />
                  <span className="truncate">{t('سحب نقدي', 'Withdraw')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onOpenCashOp('profit_deposit');
                    if (mobileDrawer) onClose();
                  }}
                  className="col-span-2 h-7 flex items-center justify-center gap-1 rounded bg-white/10 hover:bg-white/18 text-white transition-colors cursor-pointer"
                >
                  <TrendingUp className="w-3 h-3 text-blue-200 shrink-0" />
                  <span className="truncate">{t('إيداع ربحي', 'Profit Deposit')}</span>
                </button>
              </div>
            </div>
          )}
        </nav>

        {/* Clean Dark Navy Footer */}
        <div
          className={`px-2 py-1.5 border-t border-white/10 bg-[#001050] dark:bg-[#040A20] text-center shrink-0 ${
            isCollapsed ? 'lg:hidden' : ''
          }`}
        >
          <div className="text-[10px] text-blue-100/85 font-semibold">
            <span>{t('تجارتي ستور • v3.0.0', 'TEJARTY STORE • v3.0.0')}</span>
          </div>
        </div>
      </aside>
    </>
  );
};
