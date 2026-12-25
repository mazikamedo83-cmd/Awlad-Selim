import React, { useState } from 'react';
import { Wifi, WifiOff, RefreshCw, AlertCircle, Clock, AlertTriangle, ShieldAlert, RotateCcw } from 'lucide-react';
import { useData } from '../../context/DataContext';
import { useAuth } from '../../context/AuthContext';
import { usePreferences } from '../../context/PreferencesContext';
import { canUserAccessSync } from '../../utils/syncPermissions';
import { SendReceiveView } from '../modules/sync/SendReceiveView';
import { Modal } from '../common/Modal';

interface OfflineIndicatorProps {
  variant?: 'light' | 'dark';
  onOpenSendReceive?: () => void;
}

export const OfflineIndicator: React.FC<OfflineIndicatorProps> = ({ variant = 'light', onOpenSendReceive }) => {
  const { currentUser, isOfflineSession, permissionsMayBeStale, isDatabaseUnavailable } = useAuth();
  const {
    networkStatus,
    pendingSyncCount,
    failedSyncCount,
    conflictsCount,
    lastSyncTime,
    lastError,
    hasTentativeLocalBalances,
    retryFailedOutboxOps,
  } = useData();
  const { t } = usePreferences();
  const [isSyncModalOpen, setIsSyncModalOpen] = useState(false);
  const [isRetryingOutbox, setIsRetryingOutbox] = useState(false);

  const isDark = variant === 'dark';
  const canSync = canUserAccessSync(currentUser);

  const handleRetryOutbox = async () => {
    if (isRetryingOutbox) return;
    setIsRetryingOutbox(true);
    try {
      await retryFailedOutboxOps();
    } finally {
      setIsRetryingOutbox(false);
    }
  };

  const getStatusConfig = () => {
    if (canSync && conflictsCount > 0) {
      return {
        icon: AlertTriangle,
        color: isDark
          ? 'text-amber-100 bg-amber-500/25 border-amber-300/40'
          : 'text-amber-700 bg-amber-500/10 border-amber-500/30',
        dot: 'bg-amber-400',
        label: t(`تعارض يحتاج مراجعة (${conflictsCount})`, `Conflicts need review (${conflictsCount})`),
      };
    }
    if (canSync && failedSyncCount > 0 && networkStatus !== 'disconnected' && networkStatus !== 'synchronizing') {
      return {
        icon: AlertTriangle,
        color: isDark
          ? 'text-rose-100 bg-rose-500/25 border-rose-300/40'
          : 'text-rose-700 bg-rose-500/10 border-rose-500/30',
        dot: 'bg-rose-400',
        label: t(`فشل مزامنة (${failedSyncCount}) · محاولة لاحقة`, `Sync failed (${failedSyncCount}) · retry pending`),
      };
    }
    switch (networkStatus) {
      case 'connected':
        return {
          icon: Wifi,
          color: isDark
            ? 'text-emerald-100 bg-emerald-500/20 border-emerald-300/35'
            : 'text-emerald-600 bg-emerald-500/10 border-emerald-500/20',
          dot: 'bg-emerald-400',
          label:
            canSync && pendingSyncCount > 0
              ? t(`متصل (${pendingSyncCount} معلقة)`, `Connected (${pendingSyncCount} pending)`)
              : t('متصل بالشبكة المركزية', 'Connected to central network'),
        };
      case 'disconnected':
        return {
          icon: WifiOff,
          color: isDark
            ? 'text-rose-100 bg-rose-500/25 border-rose-300/40'
            : 'text-rose-600 bg-rose-500/10 border-rose-500/20',
          dot: 'bg-rose-400',
          label:
            canSync && pendingSyncCount > 0
              ? t(`عمل محلي دون إنترنت (${pendingSyncCount} معلقة)`, `Offline mode (${pendingSyncCount} pending)`)
              : t('وضع العمل دون إنترنت (محلي)', 'Offline mode (local)'),
        };
      case 'synchronizing':
        return {
          icon: RefreshCw,
          color: isDark
            ? 'text-blue-100 bg-[#1659C8]/30 border-blue-300/40'
            : 'text-[#003589] bg-[#EEF3FA] border-[#DCE6F5]',
          dot: 'bg-blue-300 animate-ping',
          label: canSync ? t('جاري مزامنة البيانات...', 'Syncing data...') : t('جاري تحديث البيانات...', 'Refreshing data...'),
        };
      case 'pending':
        return {
          icon: Clock,
          color: isDark
            ? 'text-amber-100 bg-amber-500/25 border-amber-300/40'
            : 'text-amber-600 bg-amber-500/10 border-amber-500/20',
          dot: 'bg-amber-400',
          label: canSync ? t(`معلق محليًا (${pendingSyncCount})`, `Pending locally (${pendingSyncCount})`) : t('تحديث معلق', 'Pending refresh'),
        };
      case 'error':
      default:
        return {
          icon: AlertCircle,
          color: isDark
            ? 'text-rose-100 bg-rose-500/25 border-rose-300/40'
            : 'text-rose-600 bg-rose-500/10 border-rose-500/20',
          dot: 'bg-rose-400',
          label: isDatabaseUnavailable
            ? t('قاعدة البيانات غير متاحة مؤقتًا', 'Database temporarily unavailable')
            : canSync && failedSyncCount > 0
            ? t(`عمليات بانتظار إعادة المحاولة (${failedSyncCount})`, `Operations awaiting retry (${failedSyncCount})`)
            : canSync
            ? t('تعذر الإرسال والاستلام اليدوي', 'Manual Send & Receive unavailable')
            : t('تعذر الاتصال المؤقت بالشبكة', 'Temporary network error'),
        };
    }
  };

  const config = getStatusConfig();
  const IconComponent = config.icon;
  const totalBadge = canSync ? pendingSyncCount + conflictsCount : 0;
  const showOutboxRetry =
    canSync &&
    !isDatabaseUnavailable &&
    networkStatus !== 'disconnected' &&
    networkStatus !== 'synchronizing' &&
    (failedSyncCount > 0 || pendingSyncCount > 0);

  return (
    <>
      <div className="flex items-center gap-1">
        {canSync ? (
          <button
            type="button"
            onClick={() => (onOpenSendReceive ? onOpenSendReceive() : setIsSyncModalOpen(true))}
            title={`${t('الإرسال والاستلام', 'Send & Receive')}: ${config.label}${lastError ? ` | ${t(lastError)}` : ''} | ${t('آخر فحص', 'Last check')}: ${lastSyncTime}${
              hasTentativeLocalBalances ? ` | ${t('توجد عمليات غير متزامنة (أرصدة محلية مبدئية)', 'Unsynced operations (tentative local balances)')}` : ''
            }`}
            className={`flex items-center gap-1 px-2 py-1 rounded-md border text-xs font-bold ${config.color} transition-all cursor-pointer hover:opacity-90 whitespace-nowrap`}
          >
            <span className="relative flex h-2 w-2 shrink-0">
              <span className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${config.dot}`}></span>
              <span className={`relative inline-flex rounded-full h-2 w-2 ${config.dot}`}></span>
            </span>
            <IconComponent className={`w-3.5 h-3.5 shrink-0 ${networkStatus === 'synchronizing' ? 'animate-spin' : ''}`} />
            <span className="hidden 2xl:inline">{config.label}</span>
            {totalBadge > 0 && (
              <span className="px-1.5 py-0.5 rounded-full bg-slate-900 dark:bg-[#1659C8] text-white text-[10px] font-mono">
                {totalBadge}
              </span>
            )}
          </button>
        ) : (
          <div
            title={`${config.label}${lastError ? ` | ${t(lastError)}` : ''} | ${t('آخر فحص', 'Last check')}: ${lastSyncTime}`}
            className={`flex items-center gap-1 px-2 py-1 rounded-md border text-xs font-bold ${config.color} whitespace-nowrap`}
          >
            <span className="relative flex h-2 w-2 shrink-0">
              <span className={`absolute inline-flex h-full w-full rounded-full opacity-75 ${config.dot}`}></span>
              <span className={`relative inline-flex rounded-full h-2 w-2 ${config.dot}`}></span>
            </span>
            <IconComponent className={`w-3.5 h-3.5 shrink-0 ${networkStatus === 'synchronizing' ? 'animate-spin' : ''}`} />
            <span className="hidden 2xl:inline">{config.label}</span>
          </div>
        )}

        {showOutboxRetry && (
          <button
            type="button"
            disabled={isRetryingOutbox}
            onClick={() => void handleRetryOutbox()}
            title={t('إعادة محاولة العمليات التقنية المسموح بها فقط — تبقى العمليات المالية والمخزنية للإرسال اليدوي', 'Retry allowed technical sync operations only — financial and stock ops stay for manual Send')}
            aria-label={t('إعادة محاولة المزامنة التقنية', 'Retry technical sync')}
            className={`min-h-[32px] px-2 flex items-center gap-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-60 whitespace-nowrap ${
              isDark
                ? 'bg-amber-500/25 hover:bg-amber-500/40 text-amber-100 border border-amber-300/40'
                : 'bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300'
            }`}
          >
            <RotateCcw className={`w-3.5 h-3.5 shrink-0 ${isRetryingOutbox ? 'animate-spin' : ''}`} />
            <span className="hidden xl:inline">{t('إعادة المحاولة', 'Retry Sync')}</span>
          </button>
        )}

        {!isDatabaseUnavailable && (isOfflineSession || permissionsMayBeStale) && (
          <div
            title={t('جلسة محلية موثقة — الصلاحيات المطبقة من آخر تحقق وقد تتحدث عند الاتصال', 'Verified offline session — permissions are from last online check and may update on reconnect')}
            className="hidden xl:flex items-center gap-1 px-2 py-1 rounded-md bg-amber-400/20 border border-amber-300/40 text-amber-100 text-[10px] font-bold whitespace-nowrap"
          >
            <ShieldAlert className="w-3 h-3 shrink-0" />
            <span>{t('صلاحيات محلية', 'Local permissions')}</span>
          </div>
        )}

        {canSync && (
          <button
            type="button"
            onClick={() => (onOpenSendReceive ? onOpenSendReceive() : setIsSyncModalOpen(true))}
            title={t('فتح الإرسال والاستلام اليدوي', 'Open Manual Send & Receive')}
            aria-label={t('الإرسال والاستلام', 'Send & Receive')}
            className={`min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md transition-colors cursor-pointer ${
              isDark
                ? 'bg-white/10 hover:bg-white/20 text-blue-100 hover:text-white'
                : 'p-1.5 text-slate-500 hover:text-blue-600 hover:bg-slate-100'
            }`}
          >
            <RefreshCw className={`w-4 h-4 ${networkStatus === 'synchronizing' ? 'animate-spin' : ''}`} />
          </button>
        )}
      </div>

      {canSync && (
        <Modal
          isOpen={isSyncModalOpen}
          onClose={() => setIsSyncModalOpen(false)}
          title={t('الإرسال والاستلام', 'Send & Receive')}
          maxWidth="4xl"
        >
          <SendReceiveView onBack={() => setIsSyncModalOpen(false)} />
        </Modal>
      )}
    </>
  );
};

