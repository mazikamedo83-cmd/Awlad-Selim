import React, { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Clock, History, WifiOff, X } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { useData } from '../../context/DataContext';
import { usePreferences } from '../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../i18n/translator';
import { canUserAccessSync } from '../../utils/syncPermissions';
import { CloudSyncIcon } from './AppIcons';

interface CloudSyncButtonProps {
  variant?: 'header-dark' | 'light';
  onOpenSendReceive?: () => void;
  className?: string;
}

/**
 * زر المزامنة السحابية في الشريط العلوي: يظهر فقط للمستخدمين المصرح لهم بالمزامنة (مخفي كلياً عن العميل).
 */
export const CloudSyncButton: React.FC<CloudSyncButtonProps> = ({
  variant = 'header-dark',
  onOpenSendReceive,
  className = '',
}) => {
  const { currentUser } = useAuth();
  const {
    isCloudSyncing,
    triggerCloudSync,
    lastCloudSyncResult,
    cloudSyncLogs,
    pendingSyncCount,
  } = useData();
  const { t } = usePreferences();

  const [panelOpen, setPanelOpen] = useState(false);
  const autoHideTimerRef = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const canSync = canUserAccessSync(currentUser);

  useEffect(() => {
    return () => {
      if (autoHideTimerRef.current) {
        window.clearTimeout(autoHideTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!panelOpen) return;
    const handleClickOutside = (ev: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(ev.target as Node)) {
        setPanelOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [panelOpen]);

  // Strict role & permission gate: never render for customer or unauthorized staff
  if (!canSync) {
    return null;
  }

  const handleClickSync = async () => {
    if (isCloudSyncing) {
      setPanelOpen(true);
      return;
    }
    if (autoHideTimerRef.current) {
      window.clearTimeout(autoHideTimerRef.current);
      autoHideTimerRef.current = null;
    }
    await triggerCloudSync();
    setPanelOpen(true);
    autoHideTimerRef.current = window.setTimeout(() => {
      setPanelOpen(false);
    }, 6500);
  };

  const recentLogs = cloudSyncLogs.slice(0, 4);
  const buttonStyle =
    variant === 'header-dark'
      ? 'relative min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md bg-white/10 hover:bg-white/20 text-white cursor-pointer transition-colors disabled:opacity-70'
      : 'relative min-h-[32px] min-w-[32px] flex items-center justify-center rounded-md bg-slate-100 hover:bg-slate-200 text-[#003589] border border-slate-200 cursor-pointer transition-colors disabled:opacity-70';

  return (
    <div ref={rootRef} className={`relative shrink-0 ${className}`}>
      <button
        type="button"
        data-testid="cloud-sync-btn"
        disabled={isCloudSyncing}
        onClick={() => void handleClickSync()}
        title={t('مزامنة سحابية', 'Cloud Sync')}
        aria-label={t('مزامنة سحابية', 'Cloud Sync')}
        aria-busy={isCloudSyncing}
        className={buttonStyle}
      >
        <CloudSyncIcon className="w-[18px] h-[18px]" syncing={isCloudSyncing} />
        {pendingSyncCount > 0 && (
          <span className="absolute -top-1 -end-1 min-w-[15px] h-[15px] px-1 rounded bg-amber-500 text-slate-950 text-[9px] font-black flex items-center justify-center tabular-nums">
            {formatLocaleNumber(pendingSyncCount)}
          </span>
        )}
      </button>

      {panelOpen && (
        <div
          role="status"
          data-testid="cloud-sync-panel"
          className="fixed top-12 end-2 sm:absolute sm:top-10 sm:end-0 z-50 w-[min(320px,calc(100vw-1rem))] bg-white dark:bg-[#0E1C36] border border-[#DCE6F5] dark:border-[#2A436E] rounded-lg shadow-xl p-2.5 text-xs text-slate-800 dark:text-[#EEF4FC] space-y-2"
        >
          <div className="flex items-center justify-between gap-2 border-b border-slate-100 dark:border-[#1B2F52] pb-1.5">
            <div className="flex items-center gap-1.5 font-black text-[#011E58] dark:text-[#85B8FF]">
              <CloudSyncIcon className="w-4 h-4" syncing={isCloudSyncing} />
              <span>{t('المزامنة السحابية', 'Cloud Sync')}</span>
            </div>
            <button
              type="button"
              onClick={() => setPanelOpen(false)}
              className="p-1 rounded hover:bg-slate-100 dark:hover:bg-[#132544] text-slate-500 cursor-pointer"
              aria-label={t('إغلاق', 'Close')}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          {lastCloudSyncResult ? (
            <div
              className={`p-2 rounded-md border flex items-start gap-2 ${
                lastCloudSyncResult.status === 'offline'
                  ? 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-700/50 text-amber-900 dark:text-amber-200'
                  : lastCloudSyncResult.status === 'success'
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-700/50 text-emerald-900 dark:text-emerald-200'
                  : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-700/50 text-red-800 dark:text-red-200'
              }`}
            >
              {lastCloudSyncResult.status === 'offline' ? (
                <WifiOff className="w-4 h-4 shrink-0 mt-0.5" />
              ) : lastCloudSyncResult.status === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div className="min-w-0 space-y-0.5">
                <p className="font-black leading-snug">{t(lastCloudSyncResult.message)}</p>
                <p className="text-[10.5px] opacity-85 tabular-nums">
                  {t('مرسل:', 'Sent:')} {formatLocaleNumber(lastCloudSyncResult.sentCount)} ·{' '}
                  {t('معلق:', 'Pending:')} {formatLocaleNumber(lastCloudSyncResult.pendingRemainingCount)}
                </p>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-slate-600 dark:text-[#A9BCD9] font-bold">
              <Clock className="w-3.5 h-3.5" />
              <span>{t('جاهز للمزامنة السحابية', 'Ready for cloud sync')}</span>
            </div>
          )}

          {recentLogs.length > 0 && (
            <div className="space-y-1">
              <p className="text-[10.5px] font-black text-slate-500 dark:text-[#97AECE] flex items-center gap-1">
                <History className="w-3 h-3" />
                <span>{t('سجل المزامنة السحابية الأخير', 'Recent Cloud Sync Log')}</span>
              </p>
              <div className="max-h-32 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1B2F52] rounded-md border border-slate-100 dark:border-[#1B2F52]">
                {recentLogs.map((entry) => (
                  <div key={entry.id} className="px-2 py-1 text-[10.5px] flex items-center justify-between gap-2">
                    <span className="truncate font-bold text-slate-700 dark:text-[#DCE6F5]">
                      {entry.detailsSummary ? t(entry.detailsSummary) : entry.error ? t(entry.error) : t('مزامنة سحابية', 'Cloud Sync')}
                    </span>
                    <span className="text-[9.5px] font-mono text-slate-500 dark:text-[#97AECE] shrink-0">
                      {formatLocaleDateTime(entry.finishedAt || entry.startedAt)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {onOpenSendReceive && (
            <button
              type="button"
              onClick={() => {
                setPanelOpen(false);
                onOpenSendReceive();
              }}
              className="w-full h-8 rounded-md bg-[#003589] hover:bg-[#011E58] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white font-black text-[11px] cursor-pointer"
            >
              {t('فتح شاشة الإرسال والاستلام', 'Open Send & Receive')}
            </button>
          )}
        </div>
      )}
    </div>
  );
};
