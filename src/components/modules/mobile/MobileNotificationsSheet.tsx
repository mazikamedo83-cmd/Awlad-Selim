import React, { useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, X, ArrowLeft, ArrowRight, Volume2, VolumeX, Settings2 } from 'lucide-react';
import { MobileNotificationItem } from '../../../types';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';
import { DEFAULT_INFINITE_BATCH_SIZE } from '../../../hooks/useInfiniteDataList';
import { useServerRecordsInfiniteScroll } from '../../../hooks/useServerRecordsInfiniteScroll';
import { InfiniteScrollSentinel } from '../../common/InfiniteScrollSentinel';

interface MobileNotificationsSheetProps {
  isOpen: boolean;
  onClose: () => void;
  notifications: MobileNotificationItem[];
  unreadCount: number;
  onMarkAllRead: () => void;
  onSelectNotification: (item: MobileNotificationItem) => void;
}

export const MobileNotificationsSheet: React.FC<MobileNotificationsSheetProps> = ({
  isOpen,
  onClose,
  notifications,
  unreadCount,
  onMarkAllRead,
  onSelectNotification,
}) => {
  const { t, dir, isRtl } = usePreferences();
  const scrollListRef = useRef<HTMLDivElement | null>(null);
  const previousNotificationIdsRef = useRef<Set<string> | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(() => {
    try { return window.localStorage.getItem('tejarty_notification_sound') !== 'off'; } catch { return true; }
  });
  const [vibrationEnabled, setVibrationEnabled] = useState(() => { try { return window.localStorage.getItem('tejarty_notification_vibration') === 'on'; } catch { return false; } });
  const [orderAlertsEnabled, setOrderAlertsEnabled] = useState(() => { try { return window.localStorage.getItem('tejarty_notification_orders') !== 'off'; } catch { return true; } });
  const [marketingAlertsEnabled, setMarketingAlertsEnabled] = useState(() => { try { return window.localStorage.getItem('tejarty_notification_marketing') !== 'off'; } catch { return true; } });
  const [quietHoursEnabled, setQuietHoursEnabled] = useState(() => { try { return window.localStorage.getItem('tejarty_notification_quiet_hours') === 'on'; } catch { return false; } });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const {
    items: visibleNotifications,
    totalCount: serverTotalNotifications,
    hasMore: hasMoreNotifications,
    isInitialLoading: isInitialLoadingNotifications,
    isLoadingMore: isLoadingMoreNotifications,
    error: notificationsError,
    retry: retryNotifications,
    sentinelRef: notificationsSentinelRef,
  } = useServerRecordsInfiniteScroll<MobileNotificationItem>({
    entity: 'notifications',
    enabled: isOpen,
    localItems: notifications,
    getKey: (item) => String(item.id),
    pageSize: DEFAULT_INFINITE_BATCH_SIZE,
    rootRef: scrollListRef,
  });
  const totalNotifications = serverTotalNotifications ?? visibleNotifications.length;
  const loadedNotifications = visibleNotifications.length;

  useEffect(() => {
    const syncPreferences = () => {
      try {
        setSoundEnabled(window.localStorage.getItem('tejarty_notification_sound') !== 'off');
        setVibrationEnabled(window.localStorage.getItem('tejarty_notification_vibration') === 'on');
        setOrderAlertsEnabled(window.localStorage.getItem('tejarty_notification_orders') !== 'off');
        setMarketingAlertsEnabled(window.localStorage.getItem('tejarty_notification_marketing') !== 'off');
        setQuietHoursEnabled(window.localStorage.getItem('tejarty_notification_quiet_hours') === 'on');
      } catch {}
    };
    window.addEventListener('awlad-notif-prefs-changed', syncPreferences);
    return () => window.removeEventListener('awlad-notif-prefs-changed', syncPreferences);
  }, []);

  useEffect(() => {
    const current = new Set((notifications || []).map((item) => String(item.id)));
    const previous = previousNotificationIdsRef.current;
    previousNotificationIdsRef.current = current;
    if (!previous) return;
    const hour = new Date().getHours();
    const quietNow = quietHoursEnabled && (hour >= 22 || hour < 8);
    const hasNewUnread = (notifications || []).some((item) => {
      if (previous.has(String(item.id)) || item.isRead !== false) return false;
      const type = String(item.type || '').toLowerCase();
      const marketing = type.includes('offer') || type.includes('marketing') || type.includes('promotion');
      const order = type.includes('order') || type.includes('invoice') || type.includes('delivery');
      return (!marketing || marketingAlertsEnabled) && (!order || orderAlertsEnabled);
    });
    if (!hasNewUnread || quietNow) return;
    if (vibrationEnabled && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try { navigator.vibrate([80, 45, 80]); } catch {}
    }
    if (!soundEnabled) return;
    try {
      const AudioContextCtor = window.AudioContext;
      if (!AudioContextCtor) return;
      const context = new AudioContextCtor();
      if (context.state === 'suspended') context.resume().catch(() => {});
      const playTone = (frequency: number, start: number) => {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0.0001, context.currentTime + start);
        gain.gain.exponentialRampToValueAtTime(0.055, context.currentTime + start + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + start + 0.22);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(context.currentTime + start);
        oscillator.stop(context.currentTime + start + 0.24);
      };
      playTone(660, 0);
      playTone(880, 0.16);
      window.setTimeout(() => context.close().catch(() => {}), 650);
    } catch {
      // Sound is optional; notification delivery must never depend on audio support.
    }
  }, [notifications, soundEnabled, vibrationEnabled, orderAlertsEnabled, marketingAlertsEnabled, quietHoursEnabled]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const NavArrow = isRtl ? ArrowLeft : ArrowRight;

  return (
    <div
      dir={dir}
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/60 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-white dark:bg-[#0E1C36] rounded-t-xl sm:rounded-xl shadow-2xl border border-slate-200 dark:border-[#21375C] max-h-[82vh] flex flex-col overflow-hidden pb-safe"
      >
        <div className="w-9 h-1 bg-slate-300 rounded-full mx-auto mt-2 mb-0.5 sm:hidden" />

        <div className="flex items-center justify-between px-2.5 py-2 border-b border-slate-200">
          <div className="flex items-center gap-1.5">
            <Bell className="w-4 h-4 text-blue-900" />
            <h3 className="text-xs font-black text-slate-900">
              {t('التنبيهات والإشعارات', 'Alerts & Notifications')} {unreadCount > 0 ? `(${formatLocaleNumber(unreadCount)})` : ''}
            </h3>
          </div>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setSettingsOpen((value) => !value)} className="h-8 w-8 flex items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 cursor-pointer" aria-label={t('إعدادات الإشعارات', 'Notification settings')}>
              <Settings2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                const next = !soundEnabled;
                setSoundEnabled(next);
                try { window.localStorage.setItem('tejarty_notification_sound', next ? 'on' : 'off'); } catch {}
              }}
              className="h-8 w-8 flex items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 cursor-pointer"
              aria-label={soundEnabled ? t('إيقاف صوت الإشعارات', 'Mute notification sound') : t('تشغيل صوت الإشعارات', 'Enable notification sound')}
              title={soundEnabled ? t('الصوت مفعّل', 'Sound on') : t('الصوت مغلق', 'Sound off')}
            >
              {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
            </button>
            {notifications.length > 0 && (
              <button
                type="button"
                onClick={onMarkAllRead}
                className="h-8 px-2 rounded-md bg-blue-50 hover:bg-blue-100 text-blue-900 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{t('تحديد الكل كمقروء', 'Mark All Read')}</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="h-8 w-8 flex items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 cursor-pointer"
              aria-label={t('إغلاق', 'Close')}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {settingsOpen && (
          <div className="px-3 py-2 border-b border-slate-200 bg-slate-50 dark:bg-[#122746] space-y-2 text-xs">
            <p className="font-black text-slate-800 dark:text-white">{t('تفضيلات الإشعارات على هذا الجهاز', 'Notification preferences on this device')}</p>
            {[
              { label: t('صوت الإشعارات', 'Notification sound'), value: soundEnabled, set: setSoundEnabled, key: 'tejarty_notification_sound' },
              { label: t('اهتزاز الجهاز', 'Device vibration'), value: vibrationEnabled, set: setVibrationEnabled, key: 'tejarty_notification_vibration' },
              { label: t('تنبيهات الطلبات والفواتير', 'Orders and invoices'), value: orderAlertsEnabled, set: setOrderAlertsEnabled, key: 'tejarty_notification_orders' },
              { label: t('تنبيهات العروض والتسويق', 'Offers and marketing'), value: marketingAlertsEnabled, set: setMarketingAlertsEnabled, key: 'tejarty_notification_marketing' },
              { label: t('عدم الإزعاج من 10 مساءً إلى 8 صباحًا', 'Do not disturb, 10 PM–8 AM'), value: quietHoursEnabled, set: setQuietHoursEnabled, key: 'tejarty_notification_quiet_hours' },
            ].map((setting) => (
              <label key={setting.key} className="flex items-center justify-between gap-3 py-1 cursor-pointer">
                <span className="text-slate-700 dark:text-slate-200">{setting.label}</span>
                <input type="checkbox" checked={setting.value} onChange={(event) => {
                  const next = event.target.checked;
                  setting.set(next);
                  try { window.localStorage.setItem(setting.key, next ? 'on' : 'off'); } catch {}
                }} className="h-4 w-4 accent-blue-700" />
              </label>
            ))}
            <p className="text-[10px] text-slate-500">{t('الإعدادات دي خاصة بالجهاز الحالي. عدم الإزعاج بيوقف الصوت والاهتزاز فقط، والإشعارات بتفضل محفوظة داخل التطبيق.', 'These settings apply to this device. Do not disturb mutes sound and vibration; notifications remain available in the app.')}</p>
          </div>
        )}
        <div ref={scrollListRef} className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {notifications.length === 0 ? (
            <div className="p-3 text-center space-y-1 text-slate-500 text-xs">
              <Bell className="w-6 h-6 text-slate-300 mx-auto" />
              <p className="font-bold text-slate-700">{t('لا توجد إشعارات جديدة حالياً', 'No new notifications at the moment')}</p>
              <p>{t('تظهر هنا تحديثات الطلبات والفواتير والتحويلات المخزنية والنقدية فور حدوثها.', 'Order, invoice, stock transfer, and cash updates appear here as they happen.')}</p>
            </div>
          ) : (
            <>
              {visibleNotifications.map((item) => {
              const isBackInStock = item.type === 'product_back_in_stock';
              const isUnreadItem = item.isPersistent ? item.isRead === false : item.severity === 'success' && isBackInStock;
              const badgeLabel =
                item.type === 'product_back_in_stock'
                  ? t('توفر بالمخزون', 'Back in Stock')
                  : item.type === 'customer_registered'
                  ? t('تسجيل عميل جديد', 'New Registration')
                  : item.type === 'customer_contact_request'
                  ? t('طلب تواصل', 'Support Request')
                  : item.type === 'account_activated'
                  ? t('تفعيل الحساب', 'Account Activated')
                  : item.type === 'account_rejected'
                  ? t('رفض التفعيل', 'Activation Rejected')
                  : item.type === 'account_suspended'
                  ? t('إيقاف الحساب', 'Account Suspended')
                  : item.type === 'new_customer_order' || item.type === 'order_received'
                  ? t('طلب شراء', 'Order')
                  : item.type === 'order_approved'
                  ? t('قبول الطلب', 'Order Approved')
                  : item.type === 'order_rejected'
                  ? t('رفض الطلب', 'Order Rejected')
                  : null;
              const badgeClass =
                item.type === 'account_rejected' || item.type === 'account_suspended' || item.type === 'order_rejected'
                  ? 'bg-red-600 text-white border border-red-400/50'
                  : item.type === 'account_activated' || item.type === 'order_approved' || item.type === 'order_received'
                  ? 'bg-emerald-600 text-white border border-emerald-400/50'
                  : item.type === 'customer_contact_request' || item.type === 'customer_registered'
                  ? 'bg-amber-600 text-white border border-amber-400/50'
                  : 'bg-[#002888] text-white border border-[#FFB800]/60';
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectNotification(item);
                    onClose();
                  }}
                  className={`w-full text-start px-2.5 py-2 hover:bg-slate-50 dark:hover:bg-[#1A3461] active:bg-slate-100 transition-colors flex items-start justify-between gap-2 cursor-pointer ${
                    isUnreadItem ? 'bg-[#EEF3FA] dark:bg-[#143682]/35' : ''
                  }`}
                >
                  <div className="space-y-0.5 flex-1 min-w-0">
                    <div className="flex items-center flex-wrap gap-1.5 text-xs">
                      {isUnreadItem && (
                        <span className="w-2 h-2 rounded-full bg-blue-600 dark:bg-[#FFB800] shrink-0" aria-hidden="true" />
                      )}
                      {badgeLabel && (
                        <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-black shrink-0 ${badgeClass}`}>
                          {badgeLabel}
                        </span>
                      )}
                      <span className="font-black text-slate-900 dark:text-[#F3F7FC]">{t(item.title)}</span>
                      {item.referenceNumber && (
                        <span className="font-mono text-[11px] text-blue-800 dark:text-[#85B8FF]">
                          · {item.referenceNumber}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-slate-600 dark:text-[#A9BCD9] leading-snug whitespace-pre-line">{t(item.body)}</p>
                    {isBackInStock && item.metadata && (
                      <div className="flex flex-wrap gap-1 pt-0.5 text-[10px] font-bold">
                        {item.metadata.requestedQty !== undefined && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-[#132544] text-blue-900 dark:text-[#85B8FF]">
                            {t('المطلوب:', 'Req:')} {formatLocaleNumber(Number(item.metadata.requestedQty))}
                          </span>
                        )}
                        {item.metadata.totalRequestedQty !== undefined && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300">
                            {t('الإجمالي:', 'Total:')} {formatLocaleNumber(Number(item.metadata.totalRequestedQty))}
                          </span>
                        )}
                        {item.metadata.availableQty !== undefined && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-200">
                            {t('المتاح:', 'Avail:')} {formatLocaleNumber(Number(item.metadata.availableQty))}
                          </span>
                        )}
                      </div>
                    )}
                    <p className="text-[10px] text-slate-400 dark:text-[#849BBF] font-mono">
                      {formatLocaleDateTime(item.createdAt)}
                    </p>
                  </div>
                  <NavArrow className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-1" />
                </button>
              );
              })}
              <InfiniteScrollSentinel
                sentinelRef={notificationsSentinelRef}
                hasMore={hasMoreNotifications}
                isLoadingMore={isLoadingMoreNotifications || isInitialLoadingNotifications}
                error={notificationsError}
                onRetry={retryNotifications}
                loadedCount={loadedNotifications}
                totalCount={totalNotifications}
                showEndMessage={totalNotifications > DEFAULT_INFINITE_BATCH_SIZE}
              />
            </>
          )}
        </div>
      </div>
    </div>
  );
};
