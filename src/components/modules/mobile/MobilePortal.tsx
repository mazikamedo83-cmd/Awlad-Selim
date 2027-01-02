import React, { useState, useEffect, useRef } from 'react';
import {
  Bell,
  CloudOff,
  LogOut,
  RefreshCw,
  Server,
  ShieldAlert,
  WifiOff,
  Home,
  Globe,
  BellRing,
  Volume2,
  ClipboardList,
  Receipt,
  Users,
  FilePlus2,
  FileText,
  X,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
  Settings,
  Lock,
  ShieldCheck,
  Tag,
  Menu,
  Sun,
  Moon,
  Monitor,
  ShoppingCart,
  Search,
  Barcode,
  LayoutGrid,
  Store,
  User,
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { useData } from '../../../context/DataContext';
import {
  OFFICIAL_LOGO_PATH,
  COMPANY_NAME_EN,
  COMPANY_SHORT_AR,
  COMPANY_SHORT_EN,
  COMPANY_SLOGAN_AR,
  COMPANY_SLOGAN_EN,
} from '../../../utils/branding';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleNumber, formatLocaleTime } from '../../../i18n/translator';
import { getStoredTokens, getNotificationPreferencesApi, saveNotificationPreferencesApi } from '../../../services/api';
import { registerAndroidBackButton } from '../../../services/native';
import { MobileNotificationItem } from '../../../types';
import { CustomerPortal, CustomerTabKey } from './CustomerPortal';
import { RepPortal, RepTabKey } from './RepPortal';
import { MobileNotificationsSheet } from './MobileNotificationsSheet';
import { MobileServerModal } from './MobileServerModal';
import { SendReceiveView } from '../sync/SendReceiveView';
import { Modal } from '../../common/Modal';
import { PullToRefreshContainer } from '../../common/PullToRefreshContainer';
import { CloudSyncButton } from '../../common/CloudSyncButton';
import { SyncStatusIndicator } from '../../common/SyncStatusIndicator';
import { canUserAccessSync } from '../../../utils/syncPermissions';

export const MobilePortal: React.FC = () => {
  const {
    currentUser,
    isOfflineSession,
    permissionsMayBeStale,
    isDatabaseUnavailable,
    databaseUnavailableMessage,
    linkWarning,
    logout,
    refreshAuthContext,
    hasPermission,
    updatePassword,
  } = useAuth();
  const data = useData();
  const { themePreference, setThemePreference, language, setLanguage, isRtl, t } = usePreferences();
  const NavChevron = isRtl ? ChevronLeft : ChevronRight;
  const isRep = currentUser?.role === 'representative';
  const canSync = canUserAccessSync(currentUser);

  const [customerTab, setCustomerTab] = useState<CustomerTabKey>('home');
  const [repTab, setRepTab] = useState<RepTabKey>('home');
  const [isNotificationsOpen, setIsNotificationsOpen] = useState(false);
  const [isServerModalOpen, setIsServerModalOpen] = useState(false);
  const [isSyncCenterOpen, setIsSyncCenterOpen] = useState(false);
  const [isSettingsModalOpen, setIsSettingsModalOpen] = useState(false);
  const [showPasswordBox, setShowPasswordBox] = useState(false);
  const [currPwd, setCurrPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [isSavingPwd, setIsSavingPwd] = useState(false);
  const [pwdFeedback, setPwdFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [hasUnsavedRepInvoice, setHasUnsavedRepInvoice] = useState(false);
  const [pendingRepTab, setPendingRepTab] = useState<RepTabKey | null>(null);
  const [customerCartCount, setCustomerCartCount] = useState(0);
  const [customerFocusRef, setCustomerFocusRef] = useState<string | null>(null);
  const [customerSearchQuery, setCustomerSearchQuery] = useState('');
  const [barcodeScanSignal, setBarcodeScanSignal] = useState(0);

  const notifStorageKey = `awlad_selim_notif_prefs_${currentUser?.id || 'guest'}`;
  const [notifPrefs, setNotifPrefs] = useState<{
    soundEnabled: boolean;
    dispatchAlerts: boolean;
    orderAlerts: boolean;
    marketingAlerts: boolean;
    vibrationEnabled: boolean;
    quietHoursEnabled: boolean;
  }>(() => ({
    soundEnabled: true,
    dispatchAlerts: true,
    orderAlerts: true,
    marketingAlerts: true,
    vibrationEnabled: false,
    quietHoursEnabled: false,
  }));
  const notifPrefsRef = useRef(notifPrefs);
  const notifPrefsWriteQueueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let active = true;
    const loadFromSqlite = async () => {
      try {
        const { getKV, setKV } = await import('../../../services/localDb');
        const stored = await getKV<typeof notifPrefs>('notification_preferences', notifStorageKey);
        if (stored && active) {
          const normalized = {
            soundEnabled: stored.soundEnabled !== false,
            dispatchAlerts: stored.dispatchAlerts !== false,
            orderAlerts: stored.orderAlerts !== false,
            marketingAlerts: stored.marketingAlerts !== false,
            vibrationEnabled: stored.vibrationEnabled === true,
            quietHoursEnabled: stored.quietHoursEnabled === true,
          };
          notifPrefsRef.current = normalized;
          setNotifPrefs(normalized);
          return;
        }
        // Import the former browser preference only after SQLite is available.
        const legacy = typeof window !== 'undefined' ? window.localStorage.getItem(notifStorageKey) : null;
        if (legacy) {
          const parsed = JSON.parse(legacy);
          const normalized = {
            soundEnabled: parsed.soundEnabled !== false,
            dispatchAlerts: parsed.dispatchAlerts !== false,
            orderAlerts: parsed.orderAlerts !== false,
            marketingAlerts: parsed.marketingAlerts !== false,
            vibrationEnabled: parsed.vibrationEnabled === true,
            quietHoursEnabled: parsed.quietHoursEnabled === true,
          };
          await setKV('notification_preferences', notifStorageKey, normalized);
          const verified = await getKV<typeof normalized>('notification_preferences', notifStorageKey);
          if (!verified || JSON.stringify(verified) !== JSON.stringify(normalized)) {
            throw new Error('SQLite notification preference read-back did not match; legacy preference was retained');
          }
          if (!active) return;
          notifPrefsRef.current = normalized;
          setNotifPrefs(normalized);
          try { window.localStorage.removeItem(notifStorageKey); } catch { /* keep legacy copy if cleanup fails */ }
        }
      } catch (error) {
        console.error('[TEJARTY] SQLite notification preferences load failed:', error);
      }
    };
    void loadFromSqlite();
    const handler = () => { void loadFromSqlite(); };
    if (typeof window !== 'undefined') window.addEventListener('awlad-notif-prefs-changed', handler);
    return () => {
      active = false;
      if (typeof window !== 'undefined') window.removeEventListener('awlad-notif-prefs-changed', handler);
    };
  }, [notifStorageKey]);

  useEffect(() => {
    if (!currentUser?.id || isOfflineSession) return;
    let active = true;
    getNotificationPreferencesApi().then(({ preferences }) => {
      if (!active || !preferences) return;
      const next = { ...notifPrefsRef.current, ...preferences };
      notifPrefsRef.current = next;
      setNotifPrefs(next);
      notifPrefsWriteQueueRef.current = notifPrefsWriteQueueRef.current.catch(() => {}).then(async () => {
        const { setKV } = await import('../../../services/localDb');
        await setKV('notification_preferences', notifStorageKey, next);
      }).catch((error) => console.error('[TEJARTY] SQLite notification preferences save failed:', error));
    }).catch((error) => {
      console.error('[TEJARTY] Server notification preferences could not be loaded:', error);
    });
    return () => { active = false; };
  }, [currentUser?.id, isOfflineSession, notifStorageKey]);

  const toggleNotifPref = (key: 'soundEnabled' | 'dispatchAlerts' | 'orderAlerts' | 'marketingAlerts' | 'vibrationEnabled' | 'quietHoursEnabled') => {
    const next = { ...notifPrefsRef.current, [key]: !notifPrefsRef.current[key] };
    notifPrefsRef.current = next;
    setNotifPrefs(next);
    notifPrefsWriteQueueRef.current = notifPrefsWriteQueueRef.current.catch(() => {}).then(async () => {
      const { setKV } = await import('../../../services/localDb');
      await setKV('notification_preferences', notifStorageKey, next);
      window.dispatchEvent(new CustomEvent('awlad-notif-prefs-changed'));
    }).catch((error) => console.error('[TEJARTY] SQLite notification preferences save failed:', error));
    if (key !== 'dispatchAlerts') {
      saveNotificationPreferencesApi({ [key]: next[key] }).catch((error) => {
        console.error('[TEJARTY] Server notification preference update failed:', error);
      });
    }
  };

  const requestRepTabChange = (nextTab: RepTabKey) => {
    if (isRep && repTab === 'new-invoice' && hasUnsavedRepInvoice && nextTab !== 'new-invoice') {
      setPendingRepTab(nextTab);
      return;
    }
    setRepTab(nextTab);
  };

  const syncBadgeCount = data.pendingSyncCount + data.conflictsCount;

  // Android hardware back button handling: close modals/drawer first, else return to home tab
  useEffect(() => {
    return registerAndroidBackButton(() => {
      if (pendingRepTab) {
        setPendingRepTab(null);
        return true;
      }
      if (isSettingsModalOpen) {
        setIsSettingsModalOpen(false);
        return true;
      }
      if (isSyncCenterOpen) {
        setIsSyncCenterOpen(false);
        return true;
      }
      if (isNotificationsOpen) {
        setIsNotificationsOpen(false);
        return true;
      }
      if (isServerModalOpen) {
        setIsServerModalOpen(false);
        return true;
      }
      if (isRep && repTab !== 'home') {
        requestRepTabChange('home');
        return true;
      }
      if (!isRep && customerTab !== 'home') {
        setCustomerTab('home');
        return true;
      }
      return false;
    });
  }, [pendingRepTab, isSettingsModalOpen, isSyncCenterOpen, isNotificationsOpen, isServerModalOpen, isRep, repTab, customerTab, hasUnsavedRepInvoice]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (pendingRepTab) {
        setPendingRepTab(null);
        return;
      }
      if (isSettingsModalOpen) {
        setIsSettingsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pendingRepTab, isSettingsModalOpen]);

  const handleSelectNotification = (item: MobileNotificationItem) => {
    if (isRep) {
      if (
        item.targetTab === 'custody' ||
        item.targetTab === 'invoices' ||
        item.targetTab === 'purchases-list' ||
        item.targetTab === 'suppliers' ||
        item.targetTab === 'rep-reports' ||
        item.targetTab === 'customers' ||
        item.targetTab === 'new-invoice' ||
        item.targetTab === 'orders' ||
        (item.targetTab === 'refresh' && canSync) ||
        item.targetTab === 'cash'
      ) {
        requestRepTabChange(item.targetTab as RepTabKey);
      } else {
        requestRepTabChange('home');
      }
    } else {
      if (
        item.type === 'product_back_in_stock' ||
        (item.targetTab as string) === 'availability-requests' ||
        (item.targetTab as string) === 'availability'
      ) {
        setCustomerFocusRef('availability');
        setCustomerTab('orders');
      } else if (
        item.targetTab === 'account' ||
        item.targetTab === 'orders' ||
        item.targetTab === 'categories' ||
        item.targetTab === 'offers' ||
        item.targetTab === 'favorites' ||
        item.targetTab === 'more' ||
        item.targetTab === 'cart'
      ) {
        setCustomerFocusRef(null);
        setCustomerTab(item.targetTab);
      } else if ((item.targetTab as string) === 'catalog') {
        setCustomerFocusRef(null);
        setCustomerTab('categories');
      } else {
        setCustomerFocusRef(null);
        setCustomerTab('orders');
      }
      data.markSingleNotificationRead(item.id);
    }
  };

  // Rep permission flags for bottom nav
  const isAdmin = currentUser?.role === 'admin';
  const canRepSales = isAdmin || hasPermission('canManageSales');
  const canRepCreatePurchase = isAdmin || hasPermission('canManagePurchases') || hasPermission('canCreatePurchase');
  const canRepCash =
    isAdmin ||
    hasPermission('canManageCashboxes') ||
    hasPermission('canManageAccounts') ||
    hasPermission('canManageTransfers') ||
    hasPermission('canManageSales');

  const repMoreSecondaryTabs: RepTabKey[] = [
    'more',
    'new-purchase',
    'sales-return',
    'purchase-return',
    'cash-deposit',
    'cash-withdrawal',
    'custody-transfer',
    'new-customer',
    'new-supplier',
    'refresh',
    'cheques-installments',
    'new-quote',
    'orders',
    'invoices',
    'purchases-list',
    'sales-returns-list',
    'purchase-returns-list',
    'custody',
    'suppliers',
    'reps-accounts',
    'rep-reports',
  ];

  // Fixed 5-tab bottom navigation bar items (Customer matches reference: Home, Categories, Offers, Cart, Account)
  const bottomNavItems = isRep
    ? [
        { key: 'home', label: t('الرئيسية', 'Home'), icon: Home, active: repTab === 'home', badge: 0, onSelect: () => requestRepTabChange('home') },
        { key: 'customers', label: t('العملاء', 'Customers'), icon: Users, active: repTab === 'customers', badge: 0, onSelect: () => requestRepTabChange('customers') },
        canRepSales
          ? { key: 'new-invoice', label: t('فاتورة', 'Invoice'), icon: FilePlus2, active: repTab === 'new-invoice', badge: 0, onSelect: () => requestRepTabChange('new-invoice') }
          : canRepCreatePurchase
          ? { key: 'new-purchase', label: t('شراء', 'Purchase'), icon: Receipt, active: repTab === 'new-purchase', badge: 0, onSelect: () => requestRepTabChange('new-purchase') }
          : { key: 'orders', label: t('الطلبات', 'Orders'), icon: ClipboardList, active: repTab === 'orders', badge: 0, onSelect: () => requestRepTabChange('orders') },
        canRepCash
          ? { key: 'cash', label: t('النقدية', 'Cash'), icon: Receipt, active: repTab === 'cash', badge: 0, onSelect: () => requestRepTabChange('cash') }
          : { key: 'rep-reports', label: t('التقارير', 'Reports'), icon: FileText, active: repTab === 'rep-reports', badge: 0, onSelect: () => requestRepTabChange('rep-reports') },
        {
          key: 'more',
          label: t('المزيد', 'More'),
          icon: Menu,
          active: repMoreSecondaryTabs.includes(repTab) && !(repTab === 'rep-reports' && !canRepCash) && !(repTab === 'new-purchase' && !canRepSales) && !(repTab === 'orders' && !canRepSales && !canRepCreatePurchase),
          badge: 0,
          onSelect: () => requestRepTabChange('more'),
        },
      ]
    : [
        { key: 'home', label: t('الرئيسية', 'Home'), icon: Home, active: customerTab === 'home', badge: 0, onSelect: () => setCustomerTab('home') },
        { key: 'categories', label: t('الأقسام', 'Categories'), icon: LayoutGrid, active: customerTab === 'categories', badge: 0, onSelect: () => setCustomerTab('categories') },
        { key: 'offers', label: t('العروض', 'Offers'), icon: Tag, active: customerTab === 'offers', badge: 0, onSelect: () => setCustomerTab('offers') },
        { key: 'cart', label: t('السلة', 'Cart'), icon: ShoppingCart, active: customerTab === 'cart', badge: customerCartCount, onSelect: () => setCustomerTab('cart') },
        { key: 'account', label: t('حسابي', 'Account'), icon: User, active: ['account', 'orders', 'more', 'favorites'].includes(customerTab), badge: 0, onSelect: () => setCustomerTab('account') },
      ];

  const handleCustomerHeaderSearch = (nextQuery: string) => {
    setCustomerSearchQuery(nextQuery);
    if (nextQuery.trim().length > 0 && !['home', 'categories', 'offers', 'favorites'].includes(customerTab)) {
      setCustomerTab('home');
    }
  };

  return (
    <div className="h-[100dvh] overflow-hidden bg-[#F4F6FA] dark:bg-[#081326] text-slate-800 dark:text-[#DCE6F5] font-sans antialiased flex flex-col pb-safe">
      {/* Header: Preserved slim header for Rep, Royal Blue Curved Storefront Header for Customer */}
      {isRep ? (
        <header className="shrink-0 z-30 tejarty-brand-gradient text-white shadow-sm border-b-2 border-[#FFB800] pt-safe">
          <div className="w-full max-w-full mx-auto px-2 sm:px-3">
            <div className="h-11 flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-[80px] flex-1">
                <img
                  src={OFFICIAL_LOGO_PATH}
                  alt={COMPANY_NAME_EN}
                  className="no-dark-surface h-7 w-7 object-contain bg-white dark:bg-white rounded-md p-0.5 shrink-0 border border-[#FFB800]/60"
                />
                <div className="min-w-0">
                  <h1 className="text-xs sm:text-sm font-black truncate leading-tight">{t(COMPANY_SHORT_AR, COMPANY_SHORT_EN)}</h1>
                  <p className="text-[10px] text-blue-100 truncate">
                    {t('بوابة المندوب', 'Rep Portal')} · {currentUser?.fullName}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-1 min-w-0 max-w-[65vw] sm:max-w-none overflow-x-auto no-scrollbar shrink-0">
                <SyncStatusIndicator variant="compact" />
                {canSync && (
                  <CloudSyncButton
                    variant="header-dark"
                    onOpenSendReceive={() => setIsSyncCenterOpen(true)}
                  />
                )}

                {canSync && (
                  <button
                    type="button"
                    onClick={() => setIsSyncCenterOpen(true)}
                    className={`relative min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg text-white cursor-pointer shrink-0 ${
                      data.conflictsCount > 0
                        ? 'bg-red-700 hover:bg-red-800'
                        : data.pendingSyncCount > 0
                        ? 'bg-amber-600 hover:bg-amber-700'
                        : 'bg-white/10 hover:bg-white/20'
                    }`}
                    title={t('الإرسال والاستلام', 'Send & Receive')}
                    aria-label={t('الإرسال والاستلام', 'Send & Receive')}
                  >
                    <CloudOff className="w-4 h-4" />
                    {syncBadgeCount > 0 && (
                      <span className="absolute top-0 end-0 min-w-[15px] h-[15px] px-1 rounded bg-slate-900 dark:bg-[#1659C8] text-white text-[9px] font-black flex items-center justify-center tabular-nums">
                        {formatLocaleNumber(syncBadgeCount)}
                      </span>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setIsNotificationsOpen(true);
                    data.markNotificationsRead();
                  }}
                  className="relative min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer shrink-0"
                  title={t('الإشعارات', 'Notifications')}
                  aria-label={t('الإشعارات', 'Notifications')}
                >
                  <Bell className="w-4 h-4" />
                  {data.unreadNotificationCount > 0 && (
                    <span className="absolute top-0 end-0 min-w-[15px] h-[15px] px-1 rounded bg-red-600 text-white text-[9px] font-black flex items-center justify-center tabular-nums">
                      {formatLocaleNumber(data.unreadNotificationCount)}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => void data.refreshScreenData()}
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                  title={t('تحديث الشاشة الحالية', 'Refresh Current Screen')}
                  aria-label={t('تحديث الشاشة الحالية', 'Refresh Current Screen')}
                >
                  <RefreshCw className={`w-4 h-4 ${data.isRefreshing ? 'animate-spin' : ''}`} />
                </button>

                <button
                  type="button"
                  onClick={() => setIsSettingsModalOpen(true)}
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
                  title={t('الإعدادات', 'Settings')}
                  aria-label={t('الإعدادات', 'Settings')}
                >
                  <Settings className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={logout}
                  className="min-h-[34px] min-w-[34px] flex items-center justify-center rounded-lg bg-red-600/90 hover:bg-red-700 text-white cursor-pointer"
                  title={t('تسجيل الخروج', 'Logout')}
                  aria-label={t('تسجيل الخروج', 'Logout')}
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </header>
      ) : (
        <header className="shrink-0 z-30 bg-gradient-to-b from-[#071836] via-[#0B224C] to-[#102A5C] text-white rounded-b-[26px] md:rounded-b-2xl shadow-[0_6px_22px_rgba(7,24,54,0.34)] border-b border-[#E8B838]/30 pt-safe">
          <div className="max-w-7xl mx-auto px-3 sm:px-5 pt-2 pb-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              {/* Start Slot: Circular Store / Account Badge */}
              <button
                type="button"
                onClick={() => setCustomerTab('account')}
                aria-label={t('حسابي وبيانات المحل', 'My Account')}
                title={currentUser?.fullName || t('حسابي', 'My Account')}
                className="relative w-10 h-10 rounded-full bg-gradient-to-b from-[#F2C94C] to-[#D9A426] border-2 border-white/85 shadow-sm flex items-center justify-center cursor-pointer shrink-0 hover:brightness-105 transition"
              >
                <Store className="w-5 h-5 text-[#0B224C]" />
              </button>

              {/* Center Brand Logo & Wordmark (no duplicate cart icon in header) */}
              <button
                type="button"
                onClick={() => setCustomerTab('home')}
                className="flex items-center justify-center min-w-0 cursor-pointer group"
              >
                <div className="text-center min-w-0">
                  <h1 className="text-base sm:text-xl font-black tracking-tight text-[#F2C94C] leading-none truncate">
                    {t(COMPANY_SHORT_AR, COMPANY_SHORT_EN)}
                  </h1>
                  <p className="text-[10px] sm:text-[11px] font-bold text-white/90 truncate mt-0.5">
                    {t(COMPANY_SLOGAN_AR, COMPANY_SLOGAN_EN)}
                  </p>
                  <span className="block mx-auto mt-0.5 h-[2px] w-20 rounded-full bg-[#E8B838]" aria-hidden="true" />
                </div>
              </button>

              {/* End Slot: Sync Status + Refresh + Notification Bell with Red Unread Badge */}
              <div className="flex items-center gap-1.5 shrink-0">
                <SyncStatusIndicator variant="compact" className="rounded-full" />
                <button
                  type="button"
                  onClick={() => void data.refreshScreenData()}
                  className="hidden sm:flex w-9 h-9 rounded-full bg-white/12 hover:bg-white/22 text-white items-center justify-center cursor-pointer transition-colors"
                  title={t('تحديث المتجر', 'Refresh Store')}
                  aria-label={t('تحديث المتجر', 'Refresh Store')}
                >
                  <RefreshCw className={`w-4 h-4 ${data.isRefreshing ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsNotificationsOpen(true);
                    data.markNotificationsRead();
                  }}
                  className="relative w-10 h-10 rounded-full bg-white/12 hover:bg-white/22 text-[#F2C94C] flex items-center justify-center cursor-pointer transition-colors"
                  title={t('الإشعارات', 'Notifications')}
                  aria-label={t('الإشعارات', 'Notifications')}
                >
                  <Bell className="w-5 h-5" />
                  {data.unreadNotificationCount > 0 && (
                    <span className="absolute -top-0.5 -end-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#DC2626] border-2 border-[#0B224C] text-white text-[10px] font-black flex items-center justify-center awlad-tabular">
                      {formatLocaleNumber(data.unreadNotificationCount)}
                    </span>
                  )}
                </button>
              </div>
            </div>

            {/* Desktop Customer Navigation Links + Pill Search Row */}
            <div className="flex flex-col md:flex-row md:items-center gap-2.5">
              {/* Desktop Horizontal 5-Tab Bar */}
              <nav
                aria-label={t('قائمة المتجر الرئيسية', 'Storefront Navigation')}
                className="hidden md:flex items-center gap-1 bg-white/10 border border-white/10 rounded-full p-1 shrink-0"
              >
                {bottomNavItems.map((item) => {
                  const Icon = item.icon;
                  const isOffersTab = item.key === 'offers';
                  const isCartTab = item.key === 'cart';
                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={item.onSelect}
                      aria-current={item.active ? 'page' : undefined}
                      data-cart-nav-target={isCartTab ? 'true' : undefined}
                      className={`relative h-9 px-3.5 rounded-full text-xs font-black flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                        item.active
                          ? isOffersTab
                            ? 'bg-[#DC2626] text-white shadow-sm'
                            : 'bg-[#E8B838] text-[#0B224C] shadow-sm'
                          : 'text-white/90 hover:bg-white/15'
                      }`}
                    >
                      <span
                        data-cart-icon-wrap={isCartTab ? 'true' : undefined}
                        className="inline-flex items-center justify-center"
                      >
                        <Icon className="w-4 h-4 shrink-0" />
                      </span>
                      <span>{item.label}</span>
                      {item.badge > 0 && (
                        <span
                          data-cart-badge={isCartTab ? 'true' : undefined}
                          className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#DC2626] text-white text-[10px] font-black flex items-center justify-center awlad-tabular"
                        >
                          {formatLocaleNumber(item.badge)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>

              {/* Pill Search Bar Built Inside Navy Curve */}
              <div className="flex-1 flex items-center gap-1.5 bg-white dark:bg-[#10203D] rounded-full p-1 ps-2.5 pe-1.5 shadow-md border border-[#E8B838]/30 dark:border-[#2A436E]">
                <Search className="w-4 h-4 text-[#0B224C]/70 dark:text-[#F2C94C] shrink-0" />
                <input
                  type="text"
                  value={customerSearchQuery}
                  onChange={(e) => handleCustomerHeaderSearch(e.target.value)}
                  placeholder={t('ابحث عن صنف أو شركة أو منتج...', 'Search for item, brand, or product...')}
                  className="flex-1 min-w-0 h-8 bg-transparent text-xs sm:text-sm font-bold text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-400 dark:placeholder:text-[#849BBF] outline-none px-1.5"
                />
                {customerSearchQuery && (
                  <button
                    type="button"
                    onClick={() => handleCustomerHeaderSearch('')}
                    className="w-7 h-7 rounded-full text-slate-400 hover:text-slate-700 dark:hover:text-[#DCE6F5] flex items-center justify-center cursor-pointer shrink-0"
                    aria-label={t('مسح البحث', 'Clear search')}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setBarcodeScanSignal((n) => n + 1)}
                  className="h-8 min-w-[36px] px-2.5 rounded-full bg-[#0B224C]/8 hover:bg-[#0B224C]/15 dark:bg-[#172E56] text-[#0B224C] dark:text-[#F2C94C] border border-[#0B224C]/15 dark:border-[#2A436E] flex items-center justify-center cursor-pointer shrink-0 transition-colors"
                  title={t('بحث بالباركود', 'Search by barcode')}
                  aria-label={t('بحث بالباركود', 'Search by barcode')}
                >
                  <Barcode className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        </header>
      )}

      <PullToRefreshContainer
        onRefresh={data.refreshScreenData}
        isRefreshing={data.isRefreshing}
        className={`flex-1 min-w-0 min-h-0 overflow-y-auto ${
          isRep ? 'p-1.5 sm:p-2 space-y-2' : 'px-2.5 sm:px-5 py-3 space-y-3'
        }`}
      >
        {linkWarning && (
          <div className="px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900">
            {t(linkWarning)}
          </div>
        )}

        {(isDatabaseUnavailable || (data.networkStatus === 'error' && data.lastError)) && (
          <div className="px-2.5 py-1.5 rounded-lg bg-red-50 border border-red-200 text-xs font-bold text-red-800 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
              <span>
                {isDatabaseUnavailable
                  ? t(databaseUnavailableMessage || data.lastError || '')
                  : t(data.lastError || '')}
              </span>
            </div>
            <button
              type="button"
              disabled={data.isRefreshing || data.isSyncing}
              onClick={() => {
                refreshAuthContext().catch(() => {});
                if (isRep && canSync) {
                  setIsSyncCenterOpen(true);
                } else {
                  void data.refreshScreenData();
                }
              }}
              className="px-2 py-1 rounded-md bg-red-600 text-white text-[11px] font-bold shrink-0 disabled:opacity-50 cursor-pointer"
            >
              {data.isRefreshing || data.isSyncing
                ? t('جاري الفحص...', 'Checking...')
                : isRep && canSync
                ? t('الإرسال والاستلام', 'Send & Receive')
                : t('إعادة المحاولة', 'Retry')}
            </button>
          </div>
        )}

        {!isDatabaseUnavailable && (isOfflineSession || permissionsMayBeStale) && (
          <div className="px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900 flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              {t('وضع الدخول المحلي الموثق — يتم تطبيق آخر صلاحيات موثقة من السيرفر وقد تتحدث فور عودة الاتصال.', 'Trusted offline login mode — latest verified server permissions apply and will update on reconnect.')}
            </span>
          </div>
        )}

        {!isDatabaseUnavailable &&
          data.networkStatus !== 'error' &&
          (data.isUsingOfflineCache || data.networkStatus === 'disconnected') && (
            <div className="px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <WifiOff className="w-4 h-4 text-amber-700 shrink-0" />
                <span>
                  {isRep && canSync
                    ? t('العمل دون اتصال — تُحفظ عملياتك محلياً ويمكنك إرسالها يدوياً من شاشة الإرسال والاستلام', 'Offline mode — operations are saved locally and can be sent manually from Send & Receive')
                    : t('الاتصال غير متاح حالياً — تُعرض البيانات المحفوظة محلياً', 'Currently offline — displaying saved local data')}
                  {data.lastServerSyncAt ? ` · ${t('آخر تحديث:', 'Last update:')} ${formatLocaleTime(data.lastServerSyncAt)}` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => (isRep && canSync ? setIsSyncCenterOpen(true) : void data.refreshScreenData())}
                className="px-2 py-1 rounded-md bg-amber-600 text-white text-[11px] font-bold shrink-0 cursor-pointer"
              >
                {isRep && canSync ? t('الإرسال والاستلام', 'Send & Receive') : t('إعادة المحاولة', 'Retry')}
              </button>
            </div>
          )}

        {isRep && canSync && (data.pendingSyncCount > 0 || data.conflictsCount > 0) && (
          <div className="px-2.5 py-1.5 rounded-lg bg-blue-50 border border-blue-200 text-xs font-bold text-blue-900 flex items-center justify-between gap-2">
            <span>
              {data.conflictsCount > 0
                ? t(
                    `توجد (${data.conflictsCount}) تعارضات مزامنة تحتاج مراجعة و(${data.pendingSyncCount}) عمليات محلية بانتظار الإرسال اليدوي.`,
                    `${data.conflictsCount} sync conflict(s) need review and ${data.pendingSyncCount} local operation(s) pending manual send.`
                  )
                : t(
                    `توجد (${data.pendingSyncCount}) عمليات محلية بانتظار الإرسال اليدوي من شاشة الإرسال والاستلام.`,
                    `${data.pendingSyncCount} local operation(s) awaiting manual send from Send & Receive.`
                  )}
            </span>
            <div className="flex items-center gap-1 shrink-0">
              <button
                type="button"
                onClick={() => setIsSyncCenterOpen(true)}
                className="px-2.5 py-1 rounded-md bg-blue-900 text-white text-[11px] font-bold cursor-pointer"
              >
                {t('الإرسال والاستلام', 'Send & Receive')}
              </button>
            </div>
          </div>
        )}

        {isRep ? (
          <RepPortal
            activeTab={repTab}
            onTabChange={setRepTab}
            onOpenServerModal={() => setIsServerModalOpen(true)}
            onLogout={logout}
            onUnsavedInvoiceChange={setHasUnsavedRepInvoice}
          />
        ) : (
          <div className="max-w-7xl mx-auto w-full">
            <CustomerPortal
              activeTab={customerTab}
              focusReferenceId={customerFocusRef}
              externalSearchQuery={customerSearchQuery}
              onExternalSearchChange={handleCustomerHeaderSearch}
              hideHeaderSearch
              barcodeScanSignal={barcodeScanSignal}
              onTabChange={(nextTab) => {
                if (nextTab !== 'orders') setCustomerFocusRef(null);
                setCustomerTab(nextTab);
              }}
              onCartCountChange={setCustomerCartCount}
              onOpenNotifications={() => {
                setIsNotificationsOpen(true);
                data.markNotificationsRead();
              }}
              onOpenServerModal={() => setIsServerModalOpen(true)}
              onLogout={logout}
            />
          </div>
        )}
      </PullToRefreshContainer>

      {/* Bottom Navigation: Rep keeps original bar, Customer gets Royal Blue 5-tab bar matching reference (mobile & tablet) */}
      {isRep ? (
        <nav
          aria-label={t('شريط التنقل السفلي', 'Bottom Navigation Bar')}
          className="shrink-0 z-30 bg-white dark:bg-[#0E1C36] border-t border-slate-200 dark:border-[#21375C] pb-safe shadow-sm dark:shadow-[0_-4px_16px_rgba(0,0,0,0.35)]"
        >
          <div className="max-w-5xl mx-auto grid grid-cols-5 gap-0.5 px-1">
            {bottomNavItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={item.onSelect}
                  aria-current={item.active ? 'page' : undefined}
                  className={`relative min-h-[48px] py-1 px-1 flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                    item.active
                      ? 'text-[var(--tejarty-royal-700)] dark:text-[#60A5FA] font-black'
                      : 'text-slate-500 dark:text-[#95ACCE] hover:text-slate-800 dark:hover:text-[#DCE6F5] font-bold'
                  }`}
                >
                  {item.active && (
                    <span className="absolute top-0 inset-x-3 h-[2.5px] rounded-b bg-[var(--tejarty-royal-700)] dark:bg-[#60A5FA]" />
                  )}
                  <div className="relative">
                    <Icon className="w-4 h-4 shrink-0" />
                    {item.badge > 0 && (
                      <span className="absolute -top-1.5 -start-2 min-w-[15px] h-[15px] px-1 rounded bg-[var(--tejarty-royal-700)] text-white text-[9px] font-black flex items-center justify-center tabular-nums">
                        {formatLocaleNumber(item.badge)}
                      </span>
                    )}
                  </div>
                  <span className="text-[10px] leading-none truncate max-w-full">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      ) : (
        <nav
          aria-label={t('شريط التنقل السفلي للمتجر', 'Storefront Bottom Navigation')}
          className="md:hidden shrink-0 z-30 bg-[#0B224C] text-white border-t border-[#E8B838]/30 pb-safe shadow-[0_-4px_20px_rgba(7,24,54,0.42)]"
        >
          <div className="max-w-lg mx-auto grid grid-cols-5 items-end gap-0.5 px-1.5 pt-1 pb-1">
            {bottomNavItems.map((item) => {
              const Icon = item.icon;
              const isOffersTab = item.key === 'offers';
              const isCartTab = item.key === 'cart';
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={item.onSelect}
                  aria-current={item.active ? 'page' : undefined}
                  data-cart-nav-target={isCartTab ? 'true' : undefined}
                  className={`relative min-h-[50px] py-1 px-1 flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                    item.active
                      ? isOffersTab
                        ? 'text-[#F2C94C] font-black'
                        : 'text-[#E8B838] font-black'
                      : 'text-white/85 hover:text-white font-bold'
                  }`}
                >
                  {isOffersTab ? (
                    <div className="relative -mt-1 flex flex-col items-center">
                      <div className="w-8 h-8 rounded-full bg-[#DC2626] border-2 border-[#E8B838]/85 shadow-md flex items-center justify-center">
                        <Icon className="w-4 h-4 text-white fill-white/25" />
                      </div>
                    </div>
                  ) : (
                    <div
                      data-cart-icon-wrap={isCartTab ? 'true' : undefined}
                      className="relative inline-flex items-center justify-center"
                    >
                      <Icon className={`w-5 h-5 shrink-0 ${item.active && item.key === 'home' ? 'fill-[#E8B838]/25' : ''}`} />
                      {item.badge > 0 && (
                        <span
                          data-cart-badge={isCartTab ? 'true' : undefined}
                          className="absolute -top-1.5 -start-2.5 min-w-[17px] h-[17px] px-1 rounded-full bg-[#DC2626] border border-[#0B224C] text-white text-[9.5px] font-black flex items-center justify-center tabular-nums shadow-xs"
                        >
                          {formatLocaleNumber(item.badge)}
                        </span>
                      )}
                    </div>
                  )}
                  <span className="text-[10.5px] leading-tight truncate max-w-full">{item.label}</span>
                  {item.active && (
                    <span
                      className={`h-[3px] w-10 rounded-full mt-0.5 ${
                        isOffersTab ? 'bg-[#DC2626]' : 'bg-[#E8B838]'
                      }`}
                    />
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {pendingRepTab && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-2.5 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setPendingRepTab(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-white dark:bg-[#0E1C36] rounded-lg p-3 shadow-2xl border border-slate-200 dark:border-[#21375C] space-y-2 text-xs"
          >
            <div className="flex items-center gap-1.5 font-black text-sm text-amber-800">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{t('توجد أصناف غير محفوظة في الفاتورة', 'Unsaved Invoice Items')}</span>
            </div>
            <p className="text-slate-600 leading-snug">
              {t(
                'توجد أصناف مضافة في شاشة فاتورة البيع لم تُحفظ بعد. هل تود البقاء لإكمال الفاتورة أم الانتقال مع الاحتفاظ بالبيانات مؤقتاً؟',
                'There are unsaved items added to the sales invoice. Would you like to stay and complete the invoice or navigate away while keeping draft data?'
              )}
            </p>
            <div className="grid grid-cols-2 gap-1.5 pt-0.5">
              <button
                type="button"
                onClick={() => setPendingRepTab(null)}
                className="h-8 rounded-md bg-blue-900 text-white font-black cursor-pointer"
              >
                {t('البقاء في الفاتورة', 'Stay on Invoice')}
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = pendingRepTab;
                  setPendingRepTab(null);
                  setRepTab(target);
                }}
                className="h-8 rounded-md bg-slate-100 text-slate-800 font-bold cursor-pointer"
              >
                {t('الانتقال مؤقتاً', 'Leave Temporarily')}
              </button>
            </div>
          </div>
        </div>
      )}

      <MobileNotificationsSheet
        isOpen={isNotificationsOpen}
        onClose={() => setIsNotificationsOpen(false)}
        notifications={data.mobileNotifications}
        unreadCount={data.unreadNotificationCount}
        onMarkAllRead={data.markNotificationsRead}
        onSelectNotification={handleSelectNotification}
        notificationPreferences={notifPrefs}
        onNotificationPreferenceChange={toggleNotifPref}
      />

      <MobileServerModal
        isOpen={isServerModalOpen}
        onClose={() => setIsServerModalOpen(false)}
        onSaved={async () => {
          await refreshAuthContext();
          if (getStoredTokens()?.accessToken) {
            await data.refreshData();
          }
        }}
      />

      {isRep && canSync && (
        <Modal
          isOpen={isSyncCenterOpen}
          onClose={() => setIsSyncCenterOpen(false)}
          title={t('الإرسال والاستلام', 'Send & Receive')}
          maxWidth="4xl"
        >
          <SendReceiveView onBack={() => setIsSyncCenterOpen(false)} />
        </Modal>
      )}

      {isSettingsModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-2.5 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setIsSettingsModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm bg-white dark:bg-[#0E1C36] rounded-t-xl sm:rounded-lg shadow-2xl border border-slate-200 dark:border-[#21375C] max-h-[92dvh] flex flex-col overflow-hidden text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-[#1B2F52] px-3 py-2 shrink-0 bg-white dark:bg-[#0E1C36]">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-md bg-blue-50 dark:bg-[#172E56] text-blue-800 dark:text-[#85B8FF] flex items-center justify-center shrink-0">
                  <Settings className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="font-black text-xs text-slate-900 dark:text-[#F3F7FC] truncate">{t('إعدادات التطبيق والحساب', 'App & Account Settings')}</h3>
                  <p className="text-[11px] text-slate-500 dark:text-[#97AECE] truncate">
                    {isRep ? t('بوابة المندوب', 'Rep Portal') : t('بوابة العميل', 'Customer Portal')} · {currentUser?.fullName}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsSettingsModalOpen(false)}
                className="h-8 w-8 rounded-md bg-slate-100 dark:bg-[#132544] hover:bg-slate-200 dark:hover:bg-[#1A3461] flex items-center justify-center text-slate-700 dark:text-[#DCE6F5] cursor-pointer shrink-0"
                aria-label={t('إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-1.5">
              {/* Theme Switcher */}
              <div className="p-2 rounded-md bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] space-y-1">
                <p className="font-black text-[11px] text-slate-800 dark:text-[#F3F7FC]">{t('مظهر التطبيق', 'App Theme')}</p>
                <div className="grid grid-cols-3 gap-1">
                  {(
                    [
                      { key: 'light', label: t('نهاري', 'Light'), icon: Sun },
                      { key: 'dark', label: t('داكن', 'Dark'), icon: Moon },
                      { key: 'system', label: t('تلقائي', 'System'), icon: Monitor },
                    ] as const
                  ).map((opt) => {
                    const Icon = opt.icon;
                    const active = themePreference === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setThemePreference(opt.key)}
                        className={`h-8 rounded-md border text-[11px] font-bold flex items-center justify-center gap-1 cursor-pointer transition-colors ${
                          active
                            ? 'bg-[var(--tejarty-royal-700)] dark:bg-[#1659C8] text-white border-[var(--tejarty-royal-700)] dark:border-[#60A5FA]/40'
                            : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border-slate-200 dark:border-[#21375C] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
                        }`}
                      >
                        <Icon className="w-3.5 h-3.5" />
                        <span>{opt.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Language Switcher (preserving RTL/LTR engine without exposing technical strings) */}
              <div className="p-2 rounded-md bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] space-y-1">
                <p className="font-black text-[11px] text-slate-800 dark:text-[#F3F7FC] flex items-center gap-1.5">
                  <Globe className="w-3.5 h-3.5 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
                  <span>{t('لغة الواجهة', 'Interface Language')}</span>
                </p>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setLanguage('ar')}
                    className={`h-8 rounded-md border font-bold cursor-pointer transition-colors ${
                      language === 'ar'
                        ? 'bg-[var(--tejarty-royal-700)] dark:bg-[#1659C8] text-white border-[var(--tejarty-royal-700)] dark:border-[#60A5FA]/40'
                        : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border-slate-200 dark:border-[#21375C] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
                    }`}
                  >
                    العربية
                  </button>
                  <button
                    type="button"
                    onClick={() => setLanguage('en')}
                    className={`h-8 rounded-md border font-bold cursor-pointer transition-colors ${
                      language === 'en'
                        ? 'bg-[var(--tejarty-royal-700)] dark:bg-[#1659C8] text-white border-[var(--tejarty-royal-700)] dark:border-[#60A5FA]/40'
                        : 'bg-white dark:bg-[#0E1C36] text-slate-700 dark:text-[#DCE6F5] border-slate-200 dark:border-[#21375C] hover:bg-slate-100 dark:hover:bg-[#1A3461]'
                    }`}
                  >
                    English
                  </button>
                </div>
              </div>

              {/* Notifications & Alert Toggles */}
              <div className="p-2 rounded-md bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] space-y-1.5">
                <p className="font-black text-[11px] text-slate-800 dark:text-[#F3F7FC] flex items-center gap-1.5">
                  <BellRing className="w-3.5 h-3.5 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
                  <span>{t('تفضيلات التنبيهات', 'Notification Preferences')}</span>
                </p>
                <div className="space-y-1">
                  <label className="flex items-center justify-between gap-2 px-1.5 py-1 rounded bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] cursor-pointer">
                    <span className="flex items-center gap-1.5 font-bold text-[11px] text-slate-700 dark:text-[#DCE6F5]">
                      <Volume2 className="w-3.5 h-3.5 text-slate-500 dark:text-[#8CA3C7]" />
                      <span>{t('أصوات التنبيه والباركود', 'Alert & Barcode Sounds')}</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={notifPrefs.soundEnabled}
                      onChange={() => toggleNotifPref('soundEnabled')}
                      className="w-4 h-4 accent-[#003589] dark:accent-[#3B82F6] cursor-pointer"
                    />
                  </label>
                  {isRep && canSync && (
                    <label className="flex items-center justify-between gap-2 px-1.5 py-1 rounded bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] cursor-pointer">
                      <span className="font-bold text-[11px] text-slate-700 dark:text-[#DCE6F5]">
                        {t('تنبيهات الإرسال والاستلام والترحيل', 'Dispatch & Posting Alerts')}
                      </span>
                      <input
                        type="checkbox"
                        checked={notifPrefs.dispatchAlerts}
                        onChange={() => toggleNotifPref('dispatchAlerts')}
                        className="w-4 h-4 accent-[#003589] dark:accent-[#3B82F6] cursor-pointer"
                      />
                    </label>
                  )}
                  <label className="flex items-center justify-between gap-2 px-1.5 py-1 rounded bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] cursor-pointer">
                    <span className="font-bold text-[11px] text-slate-700 dark:text-[#DCE6F5]">
                      {t('تنبيهات الطلبات والموافقات الفورية', 'Order & Instant Approval Alerts')}
                    </span>
                    <input
                      type="checkbox"
                      checked={notifPrefs.orderAlerts}
                      onChange={() => toggleNotifPref('orderAlerts')}
                      className="w-4 h-4 accent-[#003589] dark:accent-[#3B82F6] cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 px-1.5 py-1 rounded bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] cursor-pointer">
                    <span className="font-bold text-[11px] text-slate-700 dark:text-[#DCE6F5]">{t('تنبيهات العروض والخصومات الجديدة', 'New Offers & Promotions')}</span>
                    <input type="checkbox" checked={notifPrefs.marketingAlerts} onChange={() => toggleNotifPref('marketingAlerts')} className="w-4 h-4 accent-[#003589] dark:accent-[#3B82F6] cursor-pointer" />
                  </label>
                </div>
              </div>

              {/* Scoped Permissions Summary */}
              <div className="p-2 rounded-md bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] space-y-1">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-black text-slate-800 dark:text-[#F3F7FC]">
                    <ShieldCheck className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400 shrink-0" />
                    <span>{t('حالة الحساب والصلاحيات', 'Account Status & Permissions')}</span>
                  </div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] font-mono">
                    @{currentUser?.username} · {isRep ? t('مندوب', 'Rep') : t('عميل', 'Customer')}
                  </span>
                </div>
                <p className="text-[11px] text-slate-700 dark:text-[#CBD9EE] font-bold leading-snug">
                  {Object.entries(currentUser?.permissions || {})
                    .filter(([, ok]) => Boolean(ok))
                    .slice(0, 8)
                    .map(([k]) =>
                      k === 'canManageSales'
                        ? t('المبيعات', 'Sales')
                        : k === 'canCreatePurchase'
                        ? t('فواتير الشراء', 'Purchase Invoices')
                        : k === 'canManageTransfers'
                        ? t('العهد والتحويل', 'Custody & Transfers')
                        : k === 'canView'
                        ? t('العرض', 'View')
                        : k === 'canAdd'
                        ? t('الإضافة', 'Add')
                        : k === 'canEdit'
                        ? t('التعديل', 'Edit')
                        : k === 'canPrint'
                        ? t('الطباعة', 'Print')
                        : k === 'canSend'
                        ? t('الإرسال', 'Send')
                        : k === 'canReceive'
                        ? t('الاستلام', 'Receive')
                        : k
                    )
                    .join(' · ') || t('صلاحيات العرض الأساسية', 'Basic view permissions')}
                </p>
              </div>

              {/* Change Password Inline Accordion */}
              <button
                type="button"
                onClick={() => {
                  setShowPasswordBox((prev) => !prev);
                  setPwdFeedback(null);
                }}
                className="w-full min-h-[34px] px-2.5 rounded-md bg-slate-50 dark:bg-[#132544] hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461] border border-slate-200 dark:border-[#21375C] flex items-center justify-between font-bold text-slate-800 dark:text-[#F3F7FC] cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
                  <span>{t('تغيير كلمة المرور', 'Change Password')}</span>
                </span>
                <NavChevron className={`w-3.5 h-3.5 text-slate-400 dark:text-[#849BBF] transition-transform ${showPasswordBox ? (isRtl ? '-rotate-90' : 'rotate-90') : ''}`} />
              </button>

              {showPasswordBox && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (isSavingPwd) return;
                    setPwdFeedback(null);
                    if (newPwd.length < 4) {
                      setPwdFeedback({ type: 'error', text: t('كلمة المرور يجب أن تكون 4 أحرف على الأقل.', 'Password must be at least 4 characters.') });
                      return;
                    }
                    if (newPwd !== confirmPwd) {
                      setPwdFeedback({ type: 'error', text: t('تأكيد كلمة المرور غير مطابق.', 'Password confirmation does not match.') });
                      return;
                    }
                    setIsSavingPwd(true);
                    const res = await updatePassword(newPwd, currPwd || undefined);
                    setIsSavingPwd(false);
                    if (res.success) {
                      setCurrPwd('');
                      setNewPwd('');
                      setConfirmPwd('');
                      setPwdFeedback({ type: 'success', text: t('تم تحديث كلمة المرور بنجاح.', 'Password updated successfully.') });
                    } else {
                      setPwdFeedback({ type: 'error', text: res.error ? t(res.error) : t('تعذر تغيير كلمة المرور.', 'Failed to update password.') });
                    }
                  }}
                  className="p-2 rounded-md bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#21375C] space-y-1.5"
                >
                  {pwdFeedback && (
                    <p className={`text-[11px] font-bold ${pwdFeedback.type === 'success' ? 'text-emerald-800 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'}`}>
                      {pwdFeedback.text}
                    </p>
                  )}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                      {t('كلمة المرور الحالية:', 'Current Password:')}
                    </label>
                    <input
                      type="password"
                      dir="ltr"
                      required
                      value={currPwd}
                      onChange={(e) => setCurrPwd(e.target.value)}
                      className="w-full h-8 rounded-md border border-slate-300 dark:border-[#2A436E] px-2 bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                      {t('كلمة المرور الجديدة:', 'New Password:')}
                    </label>
                    <input
                      type="password"
                      dir="ltr"
                      required
                      minLength={4}
                      value={newPwd}
                      onChange={(e) => setNewPwd(e.target.value)}
                      className="w-full h-8 rounded-md border border-slate-300 dark:border-[#2A436E] px-2 bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                      {t('تأكيد كلمة المرور الجديدة:', 'Confirm New Password:')}
                    </label>
                    <input
                      type="password"
                      dir="ltr"
                      required
                      minLength={4}
                      value={confirmPwd}
                      onChange={(e) => setConfirmPwd(e.target.value)}
                      className="w-full h-8 rounded-md border border-slate-300 dark:border-[#2A436E] px-2 bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] font-mono"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={isSavingPwd}
                    className="w-full h-8 rounded-md bg-[var(--tejarty-royal-700)] dark:bg-[#1659C8] hover:bg-[var(--tejarty-royal-600)] dark:hover:bg-[#1F6BE6] text-white font-black cursor-pointer disabled:opacity-50"
                  >
                    {isSavingPwd ? t('جاري التحديث...', 'Updating...') : t('حفظ كلمة المرور', 'Save Password')}
                  </button>
                </form>
              )}

              <button
                type="button"
                onClick={() => {
                  setIsSettingsModalOpen(false);
                  setIsServerModalOpen(true);
                }}
                className="w-full min-h-[34px] px-2.5 rounded-md bg-slate-50 dark:bg-[#132544] hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461] border border-slate-200 dark:border-[#21375C] flex items-center justify-between font-bold text-slate-800 dark:text-[#F3F7FC] cursor-pointer"
              >
                <span className="flex items-center gap-2">
                  <Server className="w-3.5 h-3.5 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
                  <span>{t('عنوان السيرفر والاتصال المركزي', 'Server Address & Central Connection')}</span>
                </span>
                <NavChevron className="w-3.5 h-3.5 text-slate-400 dark:text-[#849BBF]" />
              </button>

              {isRep && canSync && (
                <button
                  type="button"
                  onClick={() => {
                    setIsSettingsModalOpen(false);
                    setIsSyncCenterOpen(true);
                  }}
                  className="w-full min-h-[34px] px-2.5 rounded-md bg-slate-50 dark:bg-[#132544] hover:bg-[#EEF3FA] dark:hover:bg-[#1A3461] border border-slate-200 dark:border-[#21375C] flex items-center justify-between font-bold text-slate-800 dark:text-[#F3F7FC] cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <CloudOff className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                    <span>{t('شاشة الإرسال والاستلام اليدوي', 'Manual Send & Receive')}</span>
                  </span>
                  <span className="font-mono font-black text-slate-800 dark:text-[#F3F7FC] tabular-nums">
                    {formatLocaleNumber(syncBadgeCount)}
                  </span>
                </button>
              )}

            </div>

            <div className="shrink-0 border-t border-slate-100 dark:border-[#1B2F52] px-3 py-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] bg-slate-50/90 dark:bg-[#0E1C36]">
              <button
                type="button"
                onClick={() => {
                  setIsSettingsModalOpen(false);
                  logout();
                }}
                className="w-full min-h-[36px] px-2.5 rounded-md bg-red-50 dark:bg-red-500/15 hover:bg-red-100 dark:hover:bg-red-500/25 border border-red-200 dark:border-red-500/35 text-red-700 dark:text-red-300 flex items-center justify-center gap-1.5 font-black cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>{t('تسجيل الخروج من الحساب', 'Log Out of Account')}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
