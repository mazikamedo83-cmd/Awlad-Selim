/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { DataProvider, useData } from './context/DataContext';
import { PreferencesProvider, usePreferences } from './context/PreferencesContext';
import { ShortcutsProvider, useShortcuts } from './context/ShortcutsContext';
import { UnsavedChangesProvider, useUnsavedChanges } from './context/UnsavedChangesContext';
import { LoginView } from './components/modules/auth/LoginView';
import { ChangePasswordModal } from './components/modules/auth/ChangePasswordModal';
import { AccountSwitcherModal } from './components/modules/auth/AccountSwitcherModal';
import { Header } from './components/layout/Header';
import { Sidebar, NavItemKey } from './components/layout/Sidebar';
import { ShieldAlert, AlertCircle, CheckCircle2, X, Smartphone } from 'lucide-react';
import { UserPermissions, CashOperationType } from './types';

// Views
import { DashboardView } from './components/modules/dashboard/DashboardView';
import { CustomerRepOrdersView } from './components/modules/orders/CustomerRepOrdersView';
import { SalesInvoicesView } from './components/modules/sales/SalesInvoicesView';
import { DeletedInvoicesView } from './components/modules/sales/DeletedInvoicesView';
import { CustomersView } from './components/modules/customers/CustomersView';
import { PurchaseInvoicesView } from './components/modules/purchases/PurchaseInvoicesView';
import { SuppliersView } from './components/modules/suppliers/SuppliersView';
import { ReturnsView } from './components/modules/returns/ReturnsView';
import { InventoryView } from './components/modules/inventory/InventoryView';
import { StockAvailabilityRequestsView } from './components/modules/inventory/StockAvailabilityRequestsView';
import { FinanceView } from './components/modules/finance/FinanceView';
import { TreasuryHubView } from './components/modules/treasury/TreasuryHubView';
import { CashOperationModal } from './components/modules/finance/CashOperationModal';
import { PersonalAccountsView } from './components/modules/personal/PersonalAccountsView';
import { ChequesView } from './components/modules/cheques/ChequesView';
import { RepTransferView } from './components/modules/representatives/RepTransferView';
import { EmployeesView } from './components/modules/employees/EmployeesView';
import { ReportsView } from './components/modules/reports/ReportsView';
import { UsersManagementView } from './components/modules/users/UsersManagementView';
import { SettingsView } from './components/modules/settings/SettingsView';
import { StorefrontManagerView } from './components/modules/settings/StorefrontManagerView';
import { MinOrderSettingsView } from './components/modules/settings/MinOrderSettingsView';
import { MobilePortal } from './components/modules/mobile/MobilePortal';
import { StaffMobileShell } from './components/modules/mobile/StaffMobileShell';
import { SendReceiveView } from './components/modules/sync/SendReceiveView';
import { ExcelImportView } from './components/modules/import/ExcelImportView';
import {
  getLaunchDeepLinkUrl,
  isMobileAppPlatform,
  isNativeCapacitor,
  isWindowsDesktopApp,
  registerAndroidBackButton,
  subscribeAppForeground,
  subscribeDeepLinks,
  subscribeNetworkStatus,
  syncNativeStatusBarStyle,
} from './services/native';
import {
  getConfiguredApiBaseUrl,
  hasConfiguredServerUrl,
  hydrateServerUrlFromNative,
  saveFallbackEndpoints,
  saveStoredConnectionProfiles,
  setConfiguredApiBaseUrlAsync,
  setStoredInstallationIdAsync,
} from './services/api';
import {
  attemptAutoReconnect,
  claimPairingInvitation,
  discoverServerCandidates,
  isSupportedPairingDeepLink,
  parsePairingInput,
} from './services/discovery';
import { logDiagnostic } from './services/diagnostics';
import { canUserAccessSync } from './utils/syncPermissions';

const PAGE_PERMISSIONS: Partial<Record<NavItemKey, keyof UserPermissions | Array<keyof UserPermissions>>> = {
  'customer-orders': 'canManageSales',
  'sales-invoices': 'canManageSales',
  'quotes': 'canManageSales',
  'new-sale': 'canManageSales',
  'customers': 'canManageSales',
  'sales-returns': 'canManageSales',
  'deleted-invoices': 'canViewDeletedInvoices',
  'purchase-invoices': ['canManagePurchases', 'canCreatePurchase'],
  'new-purchase': ['canManagePurchases', 'canCreatePurchase'],
  'suppliers': ['canManagePurchases', 'canCreatePurchase'],
  'purchase-returns': 'canManagePurchases',
  'products': 'canManageInventory',
  'product-categories': 'canManageInventory',
  'units-settings': ['canManageInventory', 'canManageSettings'],
  'excel-import': ['canManageInventory', 'canManageSales', 'canManagePurchases', 'canCreatePurchase', 'canAdd', 'canManageAccounts'],
  'abu-selim-import': 'canManageInventory',
  'warehouses': 'canManageWarehouses',
  'stock-transfers': 'canManageInventory',
  'stock-transfers-orders': ['canCreateStockTransfer', 'canApproveStockTransfer', 'canExecuteStockTransfer', 'canManageInventory'],
  'stock-adjustments': 'canManageInventory',
  'stock-counts': ['canCreateStockCount', 'canApproveStockCount', 'canManageInventory'],
  'damaged-stock': 'canManageInventory',
  'stock-movements': 'canManageInventory',
  'availability-requests': ['canManageInventory', 'canManageSales', 'canManagePurchases', 'canManageMarketing', 'canViewReports', 'canApprove'],
  'item-movement-report': ['canManageInventory', 'canViewReports'],
  'accounts': ['canManageAccounts', 'canManageCashboxes'],
  'customer-accounts': ['canManageAccounts', 'canManageCashboxes'],
  'supplier-accounts': ['canManageAccounts', 'canManageCashboxes'],
  'cashboxes': 'canManageCashboxes',
  'cashbox-transfer': 'canManageCashboxes',
  'expenses': 'canManageCashboxes',
  'personal-accounts': 'canViewPersonalAccounts',
  'cheques': 'canManageAccounts',
  'installments': 'canManageAccounts',
  'reps': 'canManageReps',
  'rep-transfers': 'canManageTransfers',
  'refresh-sync': ['canManageReps', 'canManageTransfers', 'canManageSales', 'canManageAccounts', 'canApprove', 'canSend', 'canReceive'],
  'employees': 'canManageEmployees',
  'reports': 'canViewReports',
  'users': 'canManageUsers',
  'audit-log': 'canManageUsers',
  'server-settings': 'canManageSettings',
  'backup': 'canManageSettings',
  'migration': 'canManageSettings',
  'branches-settings': 'canManageSettings',
  'barcode-settings': 'canManageSettings',
  'printers-settings': 'canManageSettings',
  'invoice-settings': 'canManageSettings',
  'mobile-settings': 'canManageSettings',
  'online-sync-settings': 'canManageSettings',
  'services-settings': 'canManageSettings',
  'min-order-settings': 'canManageSettings',
  'diagnostics-settings': 'canManageSettings',
  'storefront-manager': 'canManageMarketing',
};

const ShortcutGlobalActions: React.FC<{ onOpenCashOp: (mode: CashOperationType) => void }> = ({ onOpenCashOp }) => {
  const { registerHandler } = useShortcuts();
  useEffect(() => {
    const u1 = registerHandler('action:cash_deposit', () => onOpenCashOp('cash_deposit'));
    const u2 = registerHandler('action:cash_withdrawal', () => onOpenCashOp('cash_withdrawal'));
    const u3 = registerHandler('action:add_expense', () => onOpenCashOp('expense'));
    return () => {
      u1();
      u2();
      u3();
    };
  }, [registerHandler, onOpenCashOp]);
  return null;
};

const MainAppContent: React.FC = () => {
  const {
    isAuthenticated,
    isLoading,
    currentUser,
    hasPermission,
    refreshAuthContext,
    pairingBanner,
    setPairingBanner,
    clearPairingBanner,
    isDatabaseUnavailable,
    databaseUnavailableMessage,
  } = useAuth();
  const { networkStatus, lastError, refreshData, isSyncing } = useData();
  const { dir, t } = usePreferences();
  const { confirmNavigation } = useUnsavedChanges();
  const [currentPage, setCurrentPageState] = useState<NavItemKey>('dashboard');
  const currentPageRef = useRef<NavItemKey>(currentPage);
  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);
  const setCurrentPage = React.useCallback(
    (next: NavItemKey | ((prev: NavItemKey) => NavItemKey)) => {
      const prev = currentPageRef.current;
      const resolved = typeof next === 'function' ? next(prev) : next;
      if (resolved === prev) return;
      confirmNavigation(() => setCurrentPageState(resolved));
    },
    [confirmNavigation]
  );
  const [reportProductId, setReportProductId] = useState<string | undefined>(undefined);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 || isNativeCapacitor() : false
  );
  const [isSectionsOpen, setIsSectionsOpen] = useState<boolean>(true);
  const [isMobilePreviewOpen, setIsMobilePreviewOpen] = useState(false);
  const [mobilePreviewWidth, setMobilePreviewWidth] = useState<360 | 390 | 430>(390);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(false);
  const [cashOpModal, setCashOpModal] = useState<{ open: boolean; mode: CashOperationType }>({
    open: false,
    mode: 'cash_deposit',
  });
  const [mapsQuotaWarning, setMapsQuotaWarning] = useState<string | null>(() =>
    typeof window !== 'undefined' && (window as any).__AWLAD_GMP_QUOTA_EXCEEDED__
      ? String((window as any).__AWLAD_GMP_QUOTA_EXCEEDED__)
      : null
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onQuotaExceeded = (ev: Event) => {
      const detail = (ev as CustomEvent<{ reason?: string }>)?.detail;
      setMapsQuotaWarning(detail?.reason || 'OverQuotaMapError');
    };
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResize = () => {
      const mobile = window.innerWidth < 768 || isNativeCapacitor();
      setIsMobileViewport(mobile);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const isWindowsDesktop = isWindowsDesktopApp();
  const isMobileApp = isMobileAppPlatform();

  // Auto-open vertical sections sidebar immediately after login on Desktop/Web
  useEffect(() => {
    if (
      isAuthenticated &&
      currentUser &&
      currentUser.role !== 'customer' &&
      currentUser.role !== 'representative'
    ) {
      setIsSectionsOpen(true);
    }
  }, [isAuthenticated, currentUser?.id, currentUser?.role]);

  const inFlightPairingUrlsRef = useRef<Set<string>>(new Set());
  const recentPairingUrlsRef = useRef<Map<string, number>>(new Map());
  const didBootstrapLaunchRef = useRef(false);

  useEffect(() => {
    let active = true;

    const handlePairingUrl = async (rawUrl: string) => {
      const cleanUrl = String(rawUrl || '').trim();
      if (!cleanUrl) return;
      const parsed = parsePairingInput(cleanUrl);
      if (!parsed?.token) {
        if (isSupportedPairingDeepLink(cleanUrl)) {
          setPairingBanner({
            type: 'error',
            message: t('رابط الدعوة غير مكتمل أو لا يحتوي على رمز ربط صالح.'),
          });
        }
        return;
      }

      const dedupeKey = `${parsed.serverUrl || ''}|${parsed.token}`;
      const lastHandledAt = recentPairingUrlsRef.current.get(dedupeKey) || 0;
      if (inFlightPairingUrlsRef.current.has(dedupeKey) || Date.now() - lastHandledAt < 5000) {
        return;
      }

      inFlightPairingUrlsRef.current.add(dedupeKey);
      let claimSucceeded = false;
      try {
        await hydrateServerUrlFromNative();
        if (!active) return;
        const res = await claimPairingInvitation(cleanUrl, { clearExistingAuth: true });
        if (!active) return;
        if (res.ok) {
          claimSucceeded = true;
          logDiagnostic({
            category: 'app_event',
            severity: 'info',
            source: 'app.deepLinkPairing',
            message: `تم ربط التطبيق بسيرفر (${res.companyName || ''}) عبر رابط دعوة`,
            details: { requiresAdminApproval: Boolean(res.requiresAdminApproval) },
          });
          setPairingBanner({
            type: res.requiresAdminApproval ? 'warning' : 'success',
            message: res.requiresAdminApproval
              ? t(`تم ربط الجهاز بسيرفر (${res.companyName || ''}). بانتظار اعتماد مدير النظام، ثم أدخل بيانات حسابك للدخول.`)
              : t(`تم إعداد الاتصال تلقائياً بسيرفر (${res.companyName || ''}). يرجى تسجيل الدخول باسم المستخدم وكلمة المرور المعتادة.`),
          });
          await refreshAuthContext();
        } else {
          logDiagnostic({
            category: 'app_event',
            severity: 'error',
            source: 'app.deepLinkPairing',
            message: res.error || 'تعذر تفعيل رابط الربط',
          });
          setPairingBanner({
            type: 'error',
            message: t(res.error || 'تعذر تفعيل رابط الربط'),
          });
        }
        if (typeof window !== 'undefined' && window.history?.replaceState) {
          const cleanPath = window.location.pathname;
          if (cleanPath.startsWith('/pair/') || cleanPath.startsWith('/invite/') || window.location.search.includes('pair_token=')) {
            window.history.replaceState({}, '', '/');
          }
        }
      } finally {
        recentPairingUrlsRef.current.set(dedupeKey, claimSucceeded ? Date.now() : Date.now() - 4200);
        inFlightPairingUrlsRef.current.delete(dedupeKey);
      }
    };

    const unsubscribeLinks = subscribeDeepLinks(
      (url) => {
        handlePairingUrl(url);
      },
      { skipInitialLaunchUrl: true }
    );

    const bootstrapLinksAndDiscovery = async () => {
      if (didBootstrapLaunchRef.current) return;
      didBootstrapLaunchRef.current = true;

      await hydrateServerUrlFromNative();
      if (!active) return;

      const nativeLaunchUrl = isNativeCapacitor() ? await getLaunchDeepLinkUrl() : null;
      if (!active) return;

      if (nativeLaunchUrl) {
        const parsedLaunch = parsePairingInput(nativeLaunchUrl);
        if (parsedLaunch?.token || isSupportedPairingDeepLink(nativeLaunchUrl)) {
          await handlePairingUrl(nativeLaunchUrl);
          return;
        }
      }

      if (typeof window !== 'undefined') {
        const loc = window.location.href;
        if (
          loc.includes('pair_token=') ||
          window.location.pathname.startsWith('/pair/') ||
          window.location.pathname.startsWith('/invite/')
        ) {
          await handlePairingUrl(loc);
          return;
        }
      }

      if (isNativeCapacitor() && !hasConfiguredServerUrl()) {
        try {
          const found = await discoverServerCandidates();
          if (!active || found.length === 0 || hasConfiguredServerUrl()) return;
          const first = found[0];
          if (first.profiles) saveStoredConnectionProfiles(first.profiles);
          if (Array.isArray(first.fallbackEndpoints)) saveFallbackEndpoints(first.fallbackEndpoints);
          if (first.installationId) await setStoredInstallationIdAsync(first.installationId);
          await setConfiguredApiBaseUrlAsync(first.url);
          logDiagnostic({
            category: 'app_event',
            severity: 'info',
            source: 'app.lanDiscovery',
            message: `تم اكتشاف السيرفر المركزي تلقائياً (${first.url})`,
            details: { candidateCount: found.length, source: first.source },
          });
          setPairingBanner({
            type: 'success',
            message: t(`تم اكتشاف السيرفر المركزي تلقائياً على الشبكة المحلية (${first.url}). يرجى تسجيل الدخول بحسابك.`),
          });
          await refreshAuthContext();
        } catch {
          // ignore discovery failures
        }
      }
    };

    bootstrapLinksAndDiscovery();

    return () => {
      active = false;
      unsubscribeLinks();
    };
  }, [refreshAuthContext, setPairingBanner]);

  // Automatic transport reconnection on Wi-Fi recovery, foreground resume, and laptop DHCP IP changes
  // Preserves saved pairing config across temporary drops and never auto-dispatches offline queues.
  const autoReconnectInFlightRef = useRef(false);
  const lastAutoReconnectAtRef = useRef(0);
  useEffect(() => {
    if (!isNativeCapacitor() && !getConfiguredApiBaseUrl()) {
      return;
    }

    let disposed = false;
    const runReconnect = async (force = false) => {
      if (disposed || autoReconnectInFlightRef.current) return;
      const now = Date.now();
      if (!force && now - lastAutoReconnectAtRef.current < 4000) return;
      if (!hasConfiguredServerUrl() && !isNativeCapacitor()) return;

      autoReconnectInFlightRef.current = true;
      lastAutoReconnectAtRef.current = now;
      try {
        await hydrateServerUrlFromNative();
        if (disposed) return;
        if (!hasConfiguredServerUrl()) return;
        const res = await attemptAutoReconnect({ triggerHeartbeat: true });
        if (disposed || !res.ok) return;
        if (res.recovered || res.switchedUrl) {
          logDiagnostic({
            category: 'app_event',
            severity: 'info',
            source: 'app.autoReconnect',
            message: `تمت إعادة الاتصال التلقائي بالسيرفر (${res.activeUrl || ''})`,
            details: { switchedUrl: res.switchedUrl },
          });
          // Reconnect recovery only verifies server reachability/session metadata.
          // Never auto-pull or auto-push business data — manual Send/Receive only.
          await refreshAuthContext().catch(() => {});
        }
      } finally {
        autoReconnectInFlightRef.current = false;
      }
    };

    const unsubNet = subscribeNetworkStatus((connected) => {
      if (connected) {
        runReconnect(true).catch(() => {});
      }
    });
    const unsubFg = subscribeAppForeground(() => {
      runReconnect(false).catch(() => {});
    });

    // Verify the configured central endpoint as soon as the app opens.
    // This is connection-only: business queues remain manual Send/Receive.
    if (isNativeCapacitor() && hasConfiguredServerUrl()) {
      runReconnect(true).catch(() => {});
    }

    const retryTimer =
      networkStatus === 'disconnected'
        ? window.setInterval(() => {
            runReconnect(true).catch(() => {});
          }, 12000)
        : null;

    return () => {
      disposed = true;
      unsubNet();
      unsubFg();
      if (retryTimer !== null) {
        window.clearInterval(retryTimer);
      }
    };
  }, [isAuthenticated, networkStatus, refreshAuthContext]);

  useEffect(() => {
    if (!isAuthenticated || currentUser?.role === 'customer' || currentUser?.role === 'representative') {
      return;
    }
    return registerAndroidBackButton(() => {
      if (cashOpModal.open) {
        setCashOpModal((prev) => ({ ...prev, open: false }));
        return true;
      }
      if (currentPage !== 'dashboard') {
        setCurrentPage('dashboard');
        return true;
      }
      return false;
    });
  }, [isAuthenticated, currentUser?.role, cashOpModal.open, currentPage]);

  useEffect(() => {
    syncNativeStatusBarStyle('dark-header');
  }, [isLoading, isAuthenticated, currentUser?.role]);

  if (isLoading) {
    return (
      <main dir={dir} className="tejarty-launch-screen min-h-screen w-full flex items-center justify-center text-white font-sans">
        <div className="tejarty-launch-orbit" aria-hidden="true" />
        <div className="relative z-10 flex flex-col items-center text-center px-6">
          <div className="tejarty-launch-logo inline-flex items-center justify-center bg-white/95 rounded-[1.65rem] p-4 sm:p-5 border border-[#F4D38A]/70">
            <img src="/tejarty-store-logo.png" alt={t('تجارتي ستور', 'TEJARTY STORE')} className="h-20 sm:h-24 w-auto max-w-[72vw] object-contain" />
          </div>
          <h1 className="mt-7 text-2xl sm:text-3xl font-black tracking-wide text-white">{t('تجارتي ستور', 'TEJARTY STORE')}</h1>
          <p className="mt-2 text-xs sm:text-sm font-semibold text-blue-100/90">{t('كل تجارتك… في مكان واحد', 'Your business, beautifully connected.')}</p>
          <div className="flex items-center justify-center gap-2 mt-7" role="status" aria-label={t('لحظة واحدة', 'One moment')}>
            <span className="tejarty-launch-dot w-1.5 h-1.5 rounded-full bg-[#FFD477]" />
            <span className="tejarty-launch-dot w-1.5 h-1.5 rounded-full bg-[#FFD477]" />
            <span className="tejarty-launch-dot w-1.5 h-1.5 rounded-full bg-[#FFD477]" />
          </div>
        </div>
      </main>
    );
  }

  if (!isAuthenticated) {
    return <LoginView />;
  }

  const renderFloatingPairingBanner = () =>
    pairingBanner ? (
      <div className="fixed top-3 left-1/2 -translate-x-1/2 z-[70] w-[calc(100%-1.5rem)] max-w-lg px-2 pointer-events-none">
        <div
          className={`pointer-events-auto px-2.5 py-2 rounded-lg border shadow-lg text-xs font-bold flex items-start justify-between gap-2 ${
            pairingBanner.type === 'success'
              ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
              : pairingBanner.type === 'warning'
              ? 'bg-amber-50 border-amber-300 text-amber-900'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          <div className="flex items-start gap-2">
            {pairingBanner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700 mt-0.5" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            )}
            <span className="leading-relaxed">{t(pairingBanner.message)}</span>
          </div>
          <button
            type="button"
            onClick={clearPairingBanner}
            className="p-1 rounded-lg hover:bg-black/5 shrink-0 cursor-pointer"
            aria-label={t('إغلاق')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    ) : null;

  const renderMapsQuotaBanner = () =>
    mapsQuotaWarning ? (
      <div className="sticky top-0 z-[75] w-full bg-amber-50 border-b border-amber-300 text-amber-900 px-3 py-2 text-xs font-bold flex items-center justify-between gap-2 shadow-xs">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-amber-700" />
          <span>
            {t(
              'تم تجاوز حصة مفتاح الخرائط التجريبي مؤقتاً — يرجى تفعيل مشروع Google Cloud أو المحاولة لاحقاً عند استمرار تحميل الخرائط.',
              'Maps API quota temporarily exceeded — please check your Google Cloud project or try again later.'
            )}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setMapsQuotaWarning(null)}
          className="p-1 rounded-lg hover:bg-amber-200/60 shrink-0 cursor-pointer"
          aria-label={t('إغلاق تنبيه الخرائط', 'Close maps warning')}
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    ) : null;

  if (currentUser?.role === 'customer' || currentUser?.role === 'representative') {
    return (
      <ShortcutsProvider onNavigate={(page) => setCurrentPage(page as NavItemKey)}>
        {renderMapsQuotaBanner()}
        {renderFloatingPairingBanner()}
        <AccountSwitcherModal />
        <MobilePortal />
      </ShortcutsProvider>
    );
  }

  const requiredPerm = PAGE_PERMISSIONS[currentPage];
  const isPageAllowed =
    (currentPage !== 'refresh-sync' || canUserAccessSync(currentUser)) &&
    (!requiredPerm ||
      currentUser?.role === 'admin' ||
      (Array.isArray(requiredPerm) ? requiredPerm.some((p) => hasPermission(p)) : hasPermission(requiredPerm)));

  const renderActivePage = () => {
    if (!isPageAllowed) {
      return (
        <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-red-200 dark:border-red-500/35 p-4 text-center space-y-2 shadow-xs">
          <ShieldAlert className="w-8 h-8 text-red-500 dark:text-red-400 mx-auto" />
          <h3 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
            {t('غير مصرح لك بالوصول إلى هذه الشاشة', 'You are not authorized to access this screen')}
          </h3>
          <p className="text-xs text-slate-500 dark:text-[#A9BCD9]">
            {t('هذه الصلاحية مقيدة لحسابك. يرجى مراجعة المدير العام عند الحاجة.', 'This permission is restricted for your account. Contact the general manager if needed.')}
          </p>
          <button
            onClick={() => setCurrentPage('dashboard')}
            className="h-8 px-4 rounded-md bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-navy-900)] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white text-xs font-bold cursor-pointer"
          >
            {t('العودة إلى الرئيسية', 'Back to Dashboard')}
          </button>
        </div>
      );
    }

    switch (currentPage) {
      case 'dashboard':
        return (
          <DashboardView
            isMobileShell={!isWindowsDesktop && (isMobileApp || isMobileViewport)}
            onNavigate={(page) => setCurrentPage(page)}
            onOpenCashOp={(mode) => setCashOpModal({ open: true, mode })}
          />
        );

      case 'customer-orders':
        return <CustomerRepOrdersView />;

      case 'sales-invoices':
        return <SalesInvoicesView />;

      case 'quotes':
        return <SalesInvoicesView initialTab="quotes" />;

      case 'new-sale':
        return <SalesInvoicesView initialOpenNew={true} />;

      case 'deleted-invoices':
        return <DeletedInvoicesView />;

      case 'customers':
        return <CustomersView onNavigate={(page) => setCurrentPage(page)} />;

      case 'purchase-invoices':
        return <PurchaseInvoicesView />;

      case 'new-purchase':
        return <PurchaseInvoicesView initialOpenNew={true} />;

      case 'suppliers':
        return <SuppliersView onNavigate={(page) => setCurrentPage(page)} />;

      case 'sales-returns':
        return <ReturnsView initialTypeFilter="sales_return" />;

      case 'purchase-returns':
        return <ReturnsView initialTypeFilter="purchase_return" />;

      case 'products':
        return (
          <InventoryView
            initialTab="products"
            onNavigate={(page) => setCurrentPage(page)}
            onOpenItemMovementReport={(productId) => {
              setReportProductId(productId);
              setCurrentPage('item-movement-report');
            }}
          />
        );

      case 'product-categories':
        return <InventoryView initialTab="categories" onNavigate={(page) => setCurrentPage(page)} />;

      case 'units-settings':
        return <InventoryView initialTab="units" onNavigate={(page) => setCurrentPage(page)} />;

      case 'warehouses':
        return <InventoryView initialTab="warehouses" onNavigate={(page) => setCurrentPage(page)} />;

      case 'stock-transfers':
      case 'stock-transfers-orders':
        return <InventoryView initialTab="stock-transfers" onNavigate={(page) => setCurrentPage(page)} />;

      case 'stock-adjustments':
        return <InventoryView initialTab="adjustments" onNavigate={(page) => setCurrentPage(page)} />;

      case 'stock-counts':
        return <InventoryView initialTab="stock-counts" onNavigate={(page) => setCurrentPage(page)} />;

      case 'damaged-stock':
        return <InventoryView initialTab="damaged" onNavigate={(page) => setCurrentPage(page)} />;

      case 'stock-movements':
        return <InventoryView initialTab="movements" onNavigate={(page) => setCurrentPage(page)} />;

      case 'availability-requests':
        return <StockAvailabilityRequestsView />;

      case 'item-movement-report':
        return <ReportsView key="item-movement-report" initialTab="item_movement" initialProductId={reportProductId} />;

      case 'excel-import':
        return <ExcelImportView onNavigate={(page) => setCurrentPage(page)} />;

      case 'abu-selim-import':
        return <SettingsView initialTab="abu-selim" onNavigate={(page) => setCurrentPage(page)} />;

      case 'accounts':
      case 'customer-accounts':
        return <FinanceView initialTab="customer-accounts" />;
      case 'supplier-accounts':
        return <FinanceView initialTab="supplier-accounts" />;
      case 'cashboxes':
        return <FinanceView initialTab="cashboxes" />;
      case 'cashbox-transfer':
        return <FinanceView initialTab="transfer" />;
      case 'treasury-hub':
        return <TreasuryHubView initialTab="accounts" />;
      case 'financial-transfers':
        return <TreasuryHubView initialTab="transfers" />;
      case 'rep-financial-custody':
        return <TreasuryHubView initialTab="custody" />;
      case 'money-movements':
        return <TreasuryHubView initialTab="movements" />;
      case 'treasury-reports':
        return <TreasuryHubView initialTab="reports" />;
      case 'expenses':
        return <FinanceView initialTab="expenses" />;

      case 'personal-accounts':
        return <PersonalAccountsView />;

      case 'cheques':
        return <ChequesView initialTab="cheques" />;
      case 'installments':
        return <ChequesView initialTab="installments" />;

      case 'reps':
        return <RepTransferView initialTab="reps-list" />;

      case 'rep-transfers':
        return <RepTransferView initialTab="cash-transfers" />;

      case 'refresh-sync':
        return <SendReceiveView onNavigate={(page) => setCurrentPage(page)} />;

      case 'employees':
        return <EmployeesView />;

      case 'reports':
        return <ReportsView key="reports-default" />;

      case 'users':
        return <UsersManagementView initialTab="users" />;
      case 'audit-log':
        return <UsersManagementView initialTab="audit" />;

      case 'system-settings':
        return (
          <SettingsView
            initialTab={
              currentUser?.role === 'admin' || hasPermission('canManageSettings') ? 'general' : 'account'
            }
          />
        );

      case 'server-settings':
        return <SettingsView initialTab="server" />;

      case 'backup':
        return <SettingsView initialTab="backup" />;

      case 'migration':
        return <SettingsView initialTab="migration" />;

      case 'branches-settings':
        return <SettingsView initialTab="branches" />;

      case 'barcode-settings':
        return <SettingsView initialTab="barcode" />;

      case 'printers-settings':
        return <SettingsView initialTab="printers" />;

      case 'invoice-settings':
        return <SettingsView initialTab="invoice-design" />;

      case 'mobile-settings':
        return <SettingsView initialTab="mobile-config" onNavigate={(page) => setCurrentPage(page)} />;

      case 'online-sync-settings':
        return <SettingsView initialTab="online-sync" />;

      case 'shortcuts-settings':
        return <SettingsView initialTab="shortcuts" />;

      case 'services-settings':
        return <SettingsView initialTab="services" />;

      case 'diagnostics-settings':
        return <SettingsView initialTab="diagnostics" />;

      case 'storefront-manager':
        return <StorefrontManagerView initialShowMobilePreview />;

      case 'min-order-settings':
        return <MinOrderSettingsView />;

      default:
        return (
          <DashboardView
            isMobileShell={!isWindowsDesktop && (isMobileApp || isMobileViewport)}
            onNavigate={(page) => setCurrentPage(page)}
            onOpenCashOp={(mode) => setCashOpModal({ open: true, mode })}
          />
        );
    }
  };

  const renderDbOrSyncAlert = () =>
    isDatabaseUnavailable || (networkStatus === 'error' && lastError) ? (
      <div className="mb-2 p-2 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs font-bold flex flex-wrap items-center justify-between gap-2 shadow-2xs">
        <div className="flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
          <span>
            {t(
              (isDatabaseUnavailable
                ? databaseUnavailableMessage || lastError
                : lastError) || ''
            )}
          </span>
        </div>
        <button
          type="button"
          disabled={isSyncing}
          onClick={() => {
            refreshAuthContext().catch(() => {});
            refreshData();
          }}
          className="px-2.5 py-1 rounded-md bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 transition-colors cursor-pointer"
        >
          {isSyncing ? t('جاري الفحص...') : t('إعادة المحاولة')}
        </button>
      </div>
    ) : null;

  return (
    <ShortcutsProvider onNavigate={(page) => setCurrentPage(page as NavItemKey)}>
      <ShortcutGlobalActions onOpenCashOp={(mode) => setCashOpModal({ open: true, mode })} />
      <ChangePasswordModal />
      <AccountSwitcherModal />

      <CashOperationModal
        isOpen={cashOpModal.open}
        initialMode={cashOpModal.mode}
        onClose={() => setCashOpModal((prev) => ({ ...prev, open: false }))}
      />

      {renderMapsQuotaBanner()}
      {renderFloatingPairingBanner()}

      {isWindowsDesktop && isAuthenticated && currentUser && (
        <>
          <button
            type="button"
            onClick={() => setIsMobilePreviewOpen((open) => !open)}
            className="fixed bottom-5 right-5 z-[90] h-11 px-4 rounded-full bg-[var(--tejarty-royal-700)] text-white shadow-xl flex items-center gap-2 text-xs font-black hover:brightness-110"
            aria-label={isMobilePreviewOpen ? t('إغلاق معاينة الموبايل') : t('فتح معاينة الموبايل')}
          >
            {isMobilePreviewOpen ? <X className="w-4 h-4" /> : <Smartphone className="w-4 h-4" />}
            {isMobilePreviewOpen ? t('إغلاق المعاينة') : t('معاينة الموبايل')}
          </button>
          {isMobilePreviewOpen && (
            <div className="fixed inset-0 z-[85] bg-slate-950/45 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-6">
              <div className="w-full max-w-[460px] h-[min(880px,94vh)] flex flex-col items-center gap-2">
                <div className="w-full flex items-center justify-between gap-2 text-white text-xs font-bold px-2">
                  <div className="min-w-0">
                    <span className="block">{t('معاينة واجهة الموبايل —')} {currentUser.fullName || currentUser.role}</span>
                    <span className="block mt-1 text-[10px] text-white/70">{t('نفس دور الحساب الحالي وصلاحياته')}</span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <select aria-label={t('عرض شاشة الموبايل')} value={mobilePreviewWidth} onChange={(event) => setMobilePreviewWidth(Number(event.target.value) as 360 | 390 | 430)} className="h-8 rounded-lg bg-white/15 border border-white/20 px-2 text-white text-[11px] font-bold outline-none">
                      <option value={360} className="text-slate-900">360 px</option>
                      <option value={390} className="text-slate-900">390 px</option>
                      <option value={430} className="text-slate-900">430 px</option>
                    </select>
                    <button type="button" onClick={() => setIsMobilePreviewOpen(false)} className="p-2 rounded-full bg-white/15 hover:bg-white/25" aria-label={t('إغلاق')}><X className="w-4 h-4" /></button>
                  </div>
                </div>
                <div className="relative flex-1 min-h-0 w-full bg-black rounded-[34px] border-[7px] border-slate-900 shadow-2xl overflow-hidden transition-[max-width] duration-200" style={{ maxWidth: `${mobilePreviewWidth}px` }}>
                  <div className="absolute top-0 left-1/2 -translate-x-1/2 z-[80] w-24 h-4 rounded-b-xl bg-slate-900" />
                  <div className="h-full w-full overflow-y-auto bg-[var(--tejarty-surface-page)] pointer-events-none select-none" aria-label={t('معاينة مرئية للقراءة فقط؛ التفاعل مع الأزرار والعمليات معطل لحماية البيانات الحقيقية.')}>
                    {String(currentUser.role) === 'customer' || String(currentUser.role) === 'representative' ? (
                      <MobilePortal />
                    ) : (
                      <StaffMobileShell
                        currentPage={currentPage}
                        onNavigate={(page) => setCurrentPage(page)}
                        onOpenCashOp={(mode) => setCashOpModal({ open: true, mode })}
                      >
                        {renderDbOrSyncAlert()}
                        {renderActivePage()}
                      </StaffMobileShell>
                    )}
                  </div>
                </div>
                <p className="text-[10px] text-center text-white/85 max-w-[430px]">{t('المعاينة للعرض والقراءة فقط؛ التفاعل مع الأزرار والعمليات معطل لحماية بيانات الحساب الحقيقي. استخدم التطبيق الفعلي لتنفيذ العمليات.')}</p>
              </div>
            </div>
          )}
        </>
      )}

      {!isWindowsDesktop && (isMobileApp || isMobileViewport) ? (
        <StaffMobileShell
          currentPage={currentPage}
          onNavigate={(page) => setCurrentPage(page)}
          onOpenCashOp={(mode) => setCashOpModal({ open: true, mode })}
        >
          {renderDbOrSyncAlert()}
          {renderActivePage()}
        </StaffMobileShell>
      ) : !isMobilePreviewOpen ? (
        <div
          dir={dir}
          className={`${
            isWindowsDesktop ? 'h-screen overflow-hidden' : 'min-h-screen md:h-screen md:overflow-hidden'
          } print:h-auto print:overflow-visible bg-[var(--tejarty-surface-page)] text-slate-800 dark:text-[#DCE6F5] flex flex-col font-sans antialiased pb-safe`}
        >
          <Header
            currentPage={currentPage}
            isWindowsDesktop={isWindowsDesktop}
            isSidebarOpen={isSectionsOpen}
            onToggleSidebar={() => setIsSectionsOpen((prev) => !prev)}
            onNavigate={(page) => setCurrentPage(page)}
            onNavigateToTransfers={() => setCurrentPage('refresh-sync')}
          />

          <div className="flex-1 min-h-0 flex items-stretch min-w-0 print:block">
            <Sidebar
              currentPage={currentPage}
              onNavigate={(page) => setCurrentPage(page)}
              isOpen={isSectionsOpen}
              onClose={() => setIsSectionsOpen(false)}
              isCollapsed={isSidebarCollapsed}
              onToggleCollapse={() => setIsSidebarCollapsed((prev) => !prev)}
              onOpenCashOp={(mode) => setCashOpModal({ open: true, mode })}
            />

            <main
              className={`flex-1 flex flex-col min-w-0 min-h-0 overflow-y-auto print:overflow-visible ${
                currentPage === 'reports' || currentPage === 'item-movement-report'
                  ? 'px-1.5 sm:px-2 py-1.5'
                  : 'p-1.5 sm:p-2'
              }`}
            >
              {renderDbOrSyncAlert()}
              {renderActivePage()}
            </main>
          </div>
        </div>
      ) : null}
    </ShortcutsProvider>
  );
};

export default function App() {
  return (
    <PreferencesProvider>
      <AuthProvider>
        <DataProvider>
          <UnsavedChangesProvider>
            <MainAppContent />
          </UnsavedChangesProvider>
        </DataProvider>
      </AuthProvider>
    </PreferencesProvider>
  );
}
