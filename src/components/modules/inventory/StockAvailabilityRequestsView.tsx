import React, { useMemo, useState } from 'react';
import {
  BellRing,
  CheckCheck,
  CheckCircle2,
  Clock,
  Eye,
  PackageCheck,
  PackageSearch,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react';
import { useData } from '../../../context/DataContext';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';
import {
  AdminNotificationItem,
  StockAvailabilityProductSummary,
  StockAvailabilityRequest,
  StockAvailabilityRequestStatus,
} from '../../../types';
import { UnifiedColumn, UnifiedDataTable } from '../../common/UnifiedDataTable';
import { computeProductSellableQtyClient } from '../../../utils/storefront';

const STATUS_META: Record<
  StockAvailabilityRequestStatus,
  { ar: string; en: string; badgeClass: string }
> = {
  new: {
    ar: 'طلب جديد',
    en: 'New Request',
    badgeClass: 'bg-blue-50 dark:bg-blue-950/50 text-blue-800 dark:text-blue-200 border-blue-200 dark:border-blue-800',
  },
  waiting_restock: {
    ar: 'بانتظار التوفير',
    en: 'Waiting Restock',
    badgeClass: 'bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 border-amber-200 dark:border-amber-800',
  },
  back_in_stock: {
    ar: 'أصبح متوفرًا بالمخزون',
    en: 'Back in Stock',
    badgeClass: 'bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 border-emerald-400 dark:border-emerald-700',
  },
  reviewed: {
    ar: 'تمت المراجعة',
    en: 'Reviewed',
    badgeClass: 'bg-indigo-50 dark:bg-indigo-950/50 text-indigo-800 dark:text-indigo-200 border-indigo-200 dark:border-indigo-800',
  },
  customer_notified: {
    ar: 'تم إبلاغ العميل',
    en: 'Customer Notified',
    badgeClass: 'bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-200 border-teal-200 dark:border-teal-800',
  },
  closed: {
    ar: 'مغلق يدوياً',
    en: 'Manually Closed',
    badgeClass: 'bg-slate-100 dark:bg-[#132544] text-slate-700 dark:text-[#A9BCD9] border-slate-300 dark:border-[#2A436E]',
  },
  cancelled: {
    ar: 'ملغى',
    en: 'Cancelled',
    badgeClass: 'bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800',
  },
};

export const StockAvailabilityRequestsView: React.FC = () => {
  const {
    stockAvailabilityRequests = [],
    availabilityProductSummaries = [],
    adminNotifications = [],
    adminNotificationsUnreadCount = 0,
    products = [],
    warehouses = [],
    refreshAvailabilityRequests,
    updateAvailabilityRequestStatus,
    refreshAdminNotifications,
    markAdminNotificationRead,
    markAllAdminNotificationsRead,
  } = useData();
  const { dir, t } = usePreferences();

  const [statusFilter, setStatusFilter] = useState<'all' | StockAvailabilityRequestStatus>('all');
  const [selectedProductIdFilter, setSelectedProductIdFilter] = useState<string>('all');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [detailRequest, setDetailRequest] = useState<StockAvailabilityRequest | null>(null);
  const [selectedNotification, setSelectedNotification] = useState<AdminNotificationItem | null>(null);
  const [actionNotes, setActionNotes] = useState('');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const enrichedRequests = useMemo(() => {
    return stockAvailabilityRequests.map((req) => {
      const prod = productById.get(req.productId);
      const sellableQty =
        typeof req.currentSellableQty === 'number'
          ? req.currentSellableQty
          : prod
          ? computeProductSellableQtyClient(prod, warehouses)
          : req.stockAtRequest || 0;
      const minStock =
        typeof req.currentMinStockLevel === 'number'
          ? req.currentMinStockLevel
          : prod
          ? Number(prod.minStockLevel || 0)
          : req.minStockAtRequest || 0;
      const isAvailable =
        typeof req.isCurrentlyAvailable === 'boolean' ? req.isCurrentlyAvailable : sellableQty > minStock;
      return {
        ...req,
        currentSellableQty: sellableQty,
        currentMinStockLevel: minStock,
        isCurrentlyAvailable: isAvailable,
      };
    });
  }, [stockAvailabilityRequests, productById, warehouses]);

  const productDemandCards: StockAvailabilityProductSummary[] = useMemo(() => {
    if (availabilityProductSummaries.length > 0) {
      return availabilityProductSummaries;
    }
    const grouped = new Map<string, StockAvailabilityProductSummary>();
    for (const r of enrichedRequests) {
      if (r.status === 'closed' || r.status === 'cancelled') continue;
      const existing = grouped.get(r.productId);
      const sellableQty = Number(r.currentSellableQty ?? 0);
      const minStock = Number(r.currentMinStockLevel ?? 0);
      if (!existing) {
        grouped.set(r.productId, {
          productId: r.productId,
          productCode: r.productCode || '',
          productName: r.productName,
          productUnit: r.productUnit,
          currentSellableQty: sellableQty,
          minStockLevel: minStock,
          isCurrentlyAvailable: sellableQty > minStock,
          waitingCustomersCount: 1,
          openRequestsCount: 1,
          backInStockCount: r.status === 'back_in_stock' ? 1 : 0,
          totalRequestedQty: Number(r.requestedQty || 1),
          latestRequestAt: r.createdAt,
        });
      } else {
        existing.waitingCustomersCount += 1;
        existing.openRequestsCount += 1;
        if (r.status === 'back_in_stock') existing.backInStockCount += 1;
        existing.totalRequestedQty += Number(r.requestedQty || 1);
      }
    }
    return Array.from(grouped.values()).sort(
      (a, b) => b.backInStockCount - a.backInStockCount || b.openRequestsCount - a.openRequestsCount
    );
  }, [availabilityProductSummaries, enrichedRequests]);

  const countsByStatus = useMemo(() => {
    const counts: Record<string, number> = {
      all: enrichedRequests.length,
      new: 0,
      waiting_restock: 0,
      back_in_stock: 0,
      reviewed: 0,
      customer_notified: 0,
      closed: 0,
      cancelled: 0,
    };
    for (const r of enrichedRequests) {
      counts[r.status] = (counts[r.status] || 0) + 1;
    }
    return counts;
  }, [enrichedRequests]);

  const filteredRequests = useMemo(() => {
    return enrichedRequests.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (selectedProductIdFilter !== 'all' && r.productId !== selectedProductIdFilter) return false;
      return true;
    });
  }, [enrichedRequests, statusFilter, selectedProductIdFilter]);

  const handleRefresh = async () => {
    setIsRefreshing(true);
    try {
      await Promise.all([refreshAvailabilityRequests(), refreshAdminNotifications()]);
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleStatusChange = async (
    reqItem: StockAvailabilityRequest,
    nextStatus: StockAvailabilityRequestStatus,
    notesText?: string
  ) => {
    setUpdatingId(reqItem.id);
    setFeedback(null);
    try {
      const res = await updateAvailabilityRequestStatus(reqItem.id, {
        status: nextStatus,
        notes: notesText?.trim() || undefined,
      });
      if (res.success) {
        setFeedback({
          type: 'success',
          text: t(
            `تم تحديث حالة الطلب (${reqItem.requestNumber}) إلى "${STATUS_META[nextStatus].ar}".`,
            `Request (${reqItem.requestNumber}) updated to "${STATUS_META[nextStatus].en}".`
          ),
        });
        if (detailRequest?.id === reqItem.id && res.request) {
          setDetailRequest(res.request);
          setActionNotes('');
        }
      } else {
        setFeedback({
          type: 'error',
          text: res.error || t('تعذر تحديث حالة الطلب', 'Could not update request status'),
        });
      }
    } finally {
      setUpdatingId(null);
    }
  };

  const columns: UnifiedColumn<StockAvailabilityRequest>[] = [
    {
      key: 'requestNumber',
      header: t('رقم الطلب / التاريخ', 'Request # / Date'),
      sortable: true,
      sortValue: (r) => r.createdAt || r.requestNumber,
      exportValue: (r) => `${r.requestNumber} - ${r.createdAt}`,
      render: (r) => (
        <div className="space-y-0.5">
          <span className="font-mono font-black text-xs text-[#011E58] dark:text-[#85B8FF] block">
            {r.requestNumber}
          </span>
          <span className="font-mono text-[10px] text-slate-500 dark:text-[#97AECE] block">
            {formatLocaleDateTime(r.createdAt)}
          </span>
        </div>
      ),
    },
    {
      key: 'customerName',
      header: t('العميل', 'Customer'),
      sortable: true,
      sortValue: (r) => r.customerName,
      exportValue: (r) => `${r.customerName} ${r.customerPhone || ''}`.trim(),
      render: (r) => (
        <div className="space-y-0.5 min-w-[130px]">
          <span className="font-black text-xs text-slate-900 dark:text-[#F3F7FC] block">
            {r.customerName}
          </span>
          {r.customerPhone && (
            <span className="font-mono text-[10px] text-slate-500 dark:text-[#97AECE]" dir="ltr">
              {r.customerPhone}
            </span>
          )}
        </div>
      ),
    },
    {
      key: 'productName',
      header: t('الصنف المطلوب', 'Requested Product'),
      sortable: true,
      sortValue: (r) => r.productName,
      exportValue: (r) => `${r.productName} (${r.productCode || ''})`,
      render: (r) => (
        <div className="space-y-0.5 min-w-[160px]">
          <span className="font-black text-xs text-slate-900 dark:text-[#F3F7FC] block">
            {r.productName}
          </span>
          <span className="text-[10px] font-mono text-slate-500 dark:text-[#97AECE]">
            {[r.productCode, r.productUnit].filter(Boolean).join(' · ')}
          </span>
        </div>
      ),
    },
    {
      key: 'requestedQty',
      header: t('الكمية المطلوبة', 'Requested Qty'),
      align: 'center',
      sortable: true,
      sortValue: (r) => Number(r.requestedQty || 0),
      exportValue: (r) => Number(r.requestedQty || 0),
      render: (r) => (
        <span className="font-mono font-black text-xs text-slate-900 dark:text-[#F3F7FC] awlad-tabular">
          {formatLocaleNumber(Number(r.requestedQty || 1))}
        </span>
      ),
    },
    {
      key: 'liveStock',
      header: t('المخزون الفعلي / الحد الأدنى', 'Sellable Stock / Min'),
      align: 'center',
      sortable: true,
      sortValue: (r) => {
        if (typeof r.currentSellableQty === 'number') return r.currentSellableQty;
        const prod = productById.get(r.productId);
        return prod ? computeProductSellableQtyClient(prod, warehouses) : Number(r.stockAtRequest || 0);
      },
      exportValue: (r) => {
        const prod = productById.get(r.productId);
        const q = typeof r.currentSellableQty === 'number' ? r.currentSellableQty : prod ? computeProductSellableQtyClient(prod, warehouses) : Number(r.stockAtRequest || 0);
        const m = typeof r.currentMinStockLevel === 'number' ? r.currentMinStockLevel : prod ? Number(prod.minStockLevel || 0) : Number(r.minStockAtRequest || 0);
        return `${q} / ${m}`;
      },
      render: (r) => {
        const prod = productById.get(r.productId);
        const qty =
          typeof r.currentSellableQty === 'number'
            ? r.currentSellableQty
            : prod
            ? computeProductSellableQtyClient(prod, warehouses)
            : Number(r.stockAtRequest || 0);
        const min =
          typeof r.currentMinStockLevel === 'number'
            ? r.currentMinStockLevel
            : prod
            ? Number(prod.minStockLevel || 0)
            : Number(r.minStockAtRequest || 0);
        const ok = typeof r.isCurrentlyAvailable === 'boolean' ? r.isCurrentlyAvailable : qty > min;
        return (
          <div className="inline-flex flex-col items-center gap-0.5">
            <span
              className={`px-2 py-0.5 rounded border text-[11px] font-mono font-black awlad-tabular ${
                ok
                  ? 'bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700'
                  : 'bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 border-red-200 dark:border-red-800'
              }`}
            >
              {formatLocaleNumber(qty)} {min > 0 ? `/ ${formatLocaleNumber(min)}` : ''}
            </span>
            <span className="text-[9.5px] font-bold text-slate-500 dark:text-[#97AECE]">
              {ok ? t('متاح بالمخازن', 'In Warehouse Stock') : t('غير متاح', 'Unavailable')}
            </span>
          </div>
        );
      },
    },
    {
      key: 'status',
      header: t('الحالة', 'Status'),
      align: 'center',
      sortable: true,
      sortValue: (r) => r.status,
      exportValue: (r) => STATUS_META[r.status]?.ar || r.status,
      render: (r) => {
        const meta = STATUS_META[r.status] || STATUS_META.new;
        return (
          <div className="inline-flex flex-col items-center gap-0.5">
            <span className={`px-2 py-0.5 rounded border text-[11px] font-black whitespace-nowrap ${meta.badgeClass}`}>
              {t(meta.ar, meta.en)}
            </span>
            {r.notes && (
              <span className="text-[10px] text-slate-500 dark:text-[#97AECE] max-w-[160px] truncate" title={r.notes}>
                {r.notes}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'actions',
      header: t('إجراءات المتابعة اليدوية', 'Manual Follow-up'),
      align: 'center',
      exportValue: () => '',
      render: (r) => {
        const busy = updatingId === r.id;
        return (
          <div className="flex flex-wrap items-center justify-center gap-1 min-w-[200px]">
            <button
              type="button"
              onClick={() => {
                setDetailRequest(r);
                setActionNotes('');
              }}
              className="h-7 px-2 rounded bg-slate-100 hover:bg-slate-200 dark:bg-[#132544] dark:hover:bg-[#1A3461] text-slate-800 dark:text-[#DCE6F5] text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              title={t('التفاصيل وسجل الحالات', 'Details & History')}
            >
              <Eye className="w-3 h-3" />
              <span>{t('التفاصيل', 'Details')}</span>
            </button>

            {r.status === 'new' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStatusChange(r, 'waiting_restock')}
                className="h-7 px-2 rounded bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold disabled:opacity-50 cursor-pointer"
              >
                {t('بانتظار التوفير', 'Wait Restock')}
              </button>
            )}

            {(r.status === 'new' || r.status === 'waiting_restock' || r.status === 'back_in_stock') && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStatusChange(r, 'reviewed')}
                className="h-7 px-2 rounded bg-[#003589] hover:bg-[#011E58] text-white text-[11px] font-bold disabled:opacity-50 cursor-pointer"
              >
                {t('تمت المراجعة', 'Mark Reviewed')}
              </button>
            )}

            {(r.status === 'back_in_stock' || r.status === 'reviewed') && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStatusChange(r, 'customer_notified')}
                className="h-7 px-2 rounded bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-bold disabled:opacity-50 cursor-pointer"
              >
                {t('تم إبلاغ العميل', 'Customer Notified')}
              </button>
            )}

            {r.status !== 'closed' && r.status !== 'cancelled' && (
              <button
                type="button"
                disabled={busy}
                onClick={() => handleStatusChange(r, 'closed')}
                className="h-7 px-2 rounded bg-slate-700 hover:bg-slate-800 text-white text-[11px] font-bold disabled:opacity-50 cursor-pointer"
              >
                {t('إغلاق', 'Close')}
              </button>
            )}
          </div>
        );
      },
    },
  ];

  return (
    <div dir={dir} className="space-y-2.5 pb-4">
      {/* Header */}
      <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-3 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#2A436E] text-[#003589] dark:text-[#85B8FF] flex items-center justify-center shrink-0">
            <PackageSearch className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
              {t('طلبات توفير الأصناف غير المتوفرة', 'Unavailable Product Availability Requests')}
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
              {t(
                'إدارة طلبات "اطلب نوفرهالك" ومتابعة توفر المخزون الفعلي (المستودعات النشطة عدا سيارات المناديب). لا يتم إغلاق أي طلب تلقائياً أو تحويله لفاتورة دون إجراء يدوي.',
                'Manage customer restock requests and live warehouse availability (excluding rep vans). Requests are never auto-closed or auto-converted to invoices.'
              )}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={handleRefresh}
          disabled={isRefreshing}
          className="h-8 px-3 rounded-md bg-[#003589] hover:bg-[#011E58] dark:bg-[#1659C8] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
          <span>{t('تحديث البيانات', 'Refresh')}</span>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-2.5 rounded-lg border text-xs font-bold flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
              : 'bg-red-50 dark:bg-red-950/50 border-red-200 dark:border-red-800 text-red-700 dark:text-red-300'
          }`}
        >
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{feedback.text}</span>
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="p-0.5 rounded hover:bg-black/5 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Unread Admin DB Notifications Strip */}
      {adminNotifications.length > 0 && (
        <div className="bg-[#EEF3FA] dark:bg-[#112254] rounded-lg border border-[#C6D5EE] dark:border-[#25438A] p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-black text-[#001868] dark:text-[#8EC0FF]">
              <BellRing className="w-4 h-4 text-[#002888] dark:text-[#8EC0FF]" />
              <span>
                {t('تنبيهات توفر الأصناف بالمخزون', 'Back-in-Stock Notifications')} (
                {formatLocaleNumber(adminNotificationsUnreadCount)} {t('غير مقروء', 'unread')})
              </span>
            </div>
            {adminNotificationsUnreadCount > 0 && (
              <button
                type="button"
                onClick={() => void markAllAdminNotificationsRead()}
                className="h-7 px-2.5 rounded bg-[#002888] hover:bg-[#001868] text-white text-[11px] font-bold flex items-center gap-1 cursor-pointer"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>{t('تحديد الكل كمقروء', 'Mark All Read')}</span>
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-1.5">
            {adminNotifications.slice(0, 9).map((notif) => {
              const meta = notif.metadata || {};
              const unitLabel = meta.productUnit || '';
              return (
                <button
                  key={notif.id}
                  type="button"
                  data-testid={`admin-notif-card-${notif.id}`}
                  onClick={() => {
                    if (!notif.isRead) void markAdminNotificationRead(notif.id);
                    setSelectedNotification(notif);
                    if (meta.productId) {
                      setSelectedProductIdFilter(meta.productId);
                    }
                  }}
                  className={`text-start p-2 rounded-md border transition-colors cursor-pointer space-y-1 ${
                    notif.isRead
                      ? 'bg-white/75 dark:bg-[#0E1C36]/75 border-emerald-200/70 dark:border-[#21375C] opacity-85'
                      : 'bg-white dark:bg-[#0E1C36] border-emerald-400 dark:border-emerald-600 shadow-2xs'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-[11px] font-black text-emerald-900 dark:text-emerald-200 truncate">
                      {notif.title}
                    </span>
                    {!notif.isRead && (
                      <span className="w-2 h-2 rounded-full bg-emerald-600 shrink-0" />
                    )}
                  </div>
                  <div className="text-[10px] text-slate-600 dark:text-[#A9BCD9] flex flex-wrap gap-x-2 gap-y-0.5">
                    {meta.customerName && (
                      <span>
                        <strong className="text-slate-800 dark:text-[#DCE6F5]">{t('العميل:', 'Customer:')}</strong>{' '}
                        {meta.customerName}
                      </span>
                    )}
                    {(meta.brand || meta.category) && (
                      <span>
                        {[meta.brand, meta.category].filter(Boolean).join(' · ')}
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-1 pt-0.5 text-[10px] font-bold awlad-tabular">
                    {meta.requestedQty !== undefined && (
                      <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-[#132544] text-blue-900 dark:text-[#85B8FF]">
                        {t('المطلوب:', 'Req:')} {formatLocaleNumber(Number(meta.requestedQty))} {unitLabel}
                      </span>
                    )}
                    {meta.totalRequestedQty !== undefined && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200">
                        {t('إجمالي الطلبات:', 'Total Req:')} {formatLocaleNumber(Number(meta.totalRequestedQty))} {unitLabel}
                      </span>
                    )}
                    {meta.availableQty !== undefined && (
                      <span className="px-1.5 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200">
                        {t('المتاح:', 'Avail:')} {formatLocaleNumber(Number(meta.availableQty))} {unitLabel}
                      </span>
                    )}
                  </div>
                  <p className="text-[10px] text-slate-500 dark:text-[#97AECE] truncate">
                    {meta.requestStatus || t('في انتظار معالجة المسؤول', 'Awaiting admin action')}
                  </p>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#97AECE] block">
            {t('طلبات بانتظار التوفير', 'Waiting Restock')}
          </span>
          <strong className="text-lg font-black font-mono text-[#011E58] dark:text-[#85B8FF] awlad-tabular">
            {formatLocaleNumber((countsByStatus.new || 0) + (countsByStatus.waiting_restock || 0))}
          </strong>
        </div>
        <div className="bg-emerald-50/70 dark:bg-emerald-950/30 rounded-lg border border-emerald-300 dark:border-emerald-700 p-2.5">
          <span className="text-[11px] font-bold text-emerald-800 dark:text-emerald-300 block">
            {t('توفر بالمخزون وبانتظار الإجراء', 'Back in Stock (Action Ready)')}
          </span>
          <strong className="text-lg font-black font-mono text-emerald-700 dark:text-emerald-300 awlad-tabular">
            {formatLocaleNumber(countsByStatus.back_in_stock || 0)}
          </strong>
        </div>
        <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#97AECE] block">
            {t('تم إبلاغ العميل / مراجعة', 'Reviewed / Notified')}
          </span>
          <strong className="text-lg font-black font-mono text-slate-900 dark:text-[#F3F7FC] awlad-tabular">
            {formatLocaleNumber((countsByStatus.reviewed || 0) + (countsByStatus.customer_notified || 0))}
          </strong>
        </div>
        <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5">
          <span className="text-[11px] font-bold text-slate-500 dark:text-[#97AECE] block">
            {t('الأصناف المطلوبة حالياً', 'Requested Distinct Products')}
          </span>
          <strong className="text-lg font-black font-mono text-slate-900 dark:text-[#F3F7FC] awlad-tabular">
            {formatLocaleNumber(productDemandCards.length)}
          </strong>
        </div>
      </div>

      {/* Product-Grouped Demand Cards */}
      {productDemandCards.length > 0 && (
        <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-2.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
              <PackageCheck className="w-4 h-4 text-[#003589] dark:text-[#85B8FF]" />
              <span>{t('الأصناف الأكثر طلباً من العملاء (مجمعة حسب الصنف)', 'Most Requested Products Summary')}</span>
            </h2>
            {selectedProductIdFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setSelectedProductIdFilter('all')}
                className="text-[11px] font-bold text-[#003589] dark:text-[#85B8FF] cursor-pointer"
              >
                {t('عرض كل الأصناف', 'Show All Products')}
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2">
            {productDemandCards.map((card) => {
              const selected = selectedProductIdFilter === card.productId;
              return (
                <button
                  key={card.productId}
                  type="button"
                  onClick={() =>
                    setSelectedProductIdFilter((prev) => (prev === card.productId ? 'all' : card.productId))
                  }
                  className={`text-start p-2.5 rounded-lg border transition-all cursor-pointer ${
                    selected
                      ? 'border-[#003589] ring-2 ring-[#003589]/25 bg-[#EEF3FA]/70 dark:bg-[#132544]'
                      : card.isCurrentlyAvailable
                      ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/40 dark:bg-emerald-950/20 hover:border-emerald-500'
                      : 'border-slate-200 dark:border-[#21375C] bg-slate-50/60 dark:bg-[#10203D] hover:border-[#003589]'
                  }`}
                >
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <p className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                        {card.productName}
                      </p>
                      <p className="text-[10px] font-mono text-slate-500 dark:text-[#97AECE]">
                        {[card.productCode, card.productUnit].filter(Boolean).join(' · ')}
                      </p>
                    </div>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-black shrink-0 ${
                        card.isCurrentlyAvailable
                          ? 'bg-[#002888] text-white'
                          : 'bg-red-100 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                      }`}
                    >
                      {card.isCurrentlyAvailable ? t('متوفر الآن', 'Available') : t('غير متوفر', 'Out of Stock')}
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-1 mt-2 pt-1.5 border-t border-slate-200/70 dark:border-[#21375C] text-center awlad-tabular">
                    <div>
                      <span className="text-[9.5px] text-slate-500 dark:text-[#97AECE] block">
                        {t('العملاء', 'Customers')}
                      </span>
                      <strong className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
                        {formatLocaleNumber(card.waitingCustomersCount)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[9.5px] text-slate-500 dark:text-[#97AECE] block">
                        {t('إجمالي المطلوب', 'Req. Qty')}
                      </span>
                      <strong className="text-xs font-black text-[#011E58] dark:text-[#85B8FF]">
                        {formatLocaleNumber(card.totalRequestedQty)}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[9.5px] text-slate-500 dark:text-[#97AECE] block">
                        {t('المتاح الآن', 'Stock')}
                      </span>
                      <strong
                        className={`text-xs font-black ${
                          card.isCurrentlyAvailable
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-red-700 dark:text-red-300'
                        }`}
                      >
                        {formatLocaleNumber(card.currentSellableQty)}
                      </strong>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Status Filter Pills */}
      <div className="flex flex-wrap items-center gap-1.5 bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] p-2">
        {(
          [
            { key: 'all', label: t('الكل', 'All') },
            { key: 'back_in_stock', label: t('أصبح متوفرًا', 'Back in Stock') },
            { key: 'new', label: t('جديد', 'New') },
            { key: 'waiting_restock', label: t('بانتظار التوفير', 'Waiting Restock') },
            { key: 'reviewed', label: t('تمت المراجعة', 'Reviewed') },
            { key: 'customer_notified', label: t('تم إبلاغ العميل', 'Notified') },
            { key: 'closed', label: t('مغلق', 'Closed') },
            { key: 'cancelled', label: t('ملغى', 'Cancelled') },
          ] as const
        ).map((tab) => {
          const active = statusFilter === tab.key;
          const cnt = countsByStatus[tab.key] || 0;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setStatusFilter(tab.key)}
              className={`h-7 px-2.5 rounded-md border text-[11px] font-black flex items-center gap-1.5 cursor-pointer transition-colors ${
                active
                  ? 'bg-[#003589] text-white border-[#003589]'
                  : tab.key === 'back_in_stock' && cnt > 0
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-300 dark:border-emerald-700'
                  : 'bg-slate-50 dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] border-slate-200 dark:border-[#21375C]'
              }`}
            >
              <span>{tab.label}</span>
              <span className="font-mono text-[10px] opacity-85 awlad-tabular">
                ({formatLocaleNumber(cnt)})
              </span>
            </button>
          );
        })}
      </div>

      {/* Main Requests Table */}
      <UnifiedDataTable<StockAvailabilityRequest>
        title={t('سجل طلبات العملاء لتوفير الأصناف', 'Customer Availability Requests Log')}
        columns={columns}
        data={filteredRequests}
        rowKey={(r) => r.id}
        serverEntity="availability_requests"
        serverFilters={{
          status: statusFilter !== 'all' ? statusFilter : undefined,
          productId: selectedProductIdFilter || undefined,
        }}
        serverSortMap={{ requestNumber: 'requestNumber', createdAt: 'createdAt' }}
        defaultPageSize={30}
        searchPlaceholder={t('بحث برقم الطلب، اسم العميل، الهاتف، أو اسم الصنف...', 'Search by request #, customer, phone, or product...')}
        searchFilter={(r, q) => {
          const ql = q.toLowerCase();
          return (
            r.requestNumber.toLowerCase().includes(ql) ||
            r.customerName.toLowerCase().includes(ql) ||
            (r.customerPhone || '').toLowerCase().includes(ql) ||
            r.productName.toLowerCase().includes(ql) ||
            (r.productCode || '').toLowerCase().includes(ql) ||
            (r.notes || '').toLowerCase().includes(ql)
          );
        }}
        rowClassName={(r) =>
          r.status === 'back_in_stock'
            ? 'bg-emerald-50/50 dark:bg-emerald-950/20'
            : ''
        }
        exportFilename="availability_requests"
        pdfTitle={t('تقرير طلبات توفير الأصناف غير المتوفرة', 'Stock Availability Requests Report')}
        emptyTitle={t('لا توجد طلبات توفير مطابقة', 'No matching availability requests')}
        emptySubtitle={t('تظهر هنا طلبات العملاء عند الضغط على "اطلب نوفرهالك" للصنف غير المتاح.', 'Customer "Request Availability" submissions appear here.')}
      />

      {/* Detail & Manual Status History Modal */}
      {detailRequest && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setDetailRequest(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
          >
            <div className="px-3.5 py-2.5 bg-[#011E58] text-white flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-xs sm:text-sm font-black truncate">
                  {t('تفاصيل طلب التوفير', 'Availability Request Details')} · {detailRequest.requestNumber}
                </h3>
                <p className="text-[10.5px] text-blue-200 truncate">
                  {detailRequest.customerName} {detailRequest.customerPhone ? `· ${detailRequest.customerPhone}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailRequest(null)}
                className="p-1 rounded hover:bg-white/15 cursor-pointer"
                aria-label={t('إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 space-y-3 overflow-y-auto flex-1 text-xs">
              <div className="grid grid-cols-2 gap-2 bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('الصنف', 'Product')}</span>
                  <strong className="font-black text-slate-900 dark:text-[#F3F7FC]">{detailRequest.productName}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('الكمية المطلوبة', 'Requested Qty')}</span>
                  <strong className="font-mono font-black text-[#011E58] dark:text-[#85B8FF]">
                    {formatLocaleNumber(detailRequest.requestedQty)} {detailRequest.productUnit || ''}
                  </strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('المخزون وقت الطلب / الحد الأدنى', 'Stock at Request / Min')}</span>
                  <strong className="font-mono text-slate-800 dark:text-[#DCE6F5]">
                    {formatLocaleNumber(detailRequest.stockAtRequest)} / {formatLocaleNumber(detailRequest.minStockAtRequest)}
                  </strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('المخزون الفعلي الحالي', 'Current Sellable Stock')}</span>
                  <strong
                    className={`font-mono font-black ${
                      detailRequest.isCurrentlyAvailable
                        ? 'text-emerald-700 dark:text-emerald-300'
                        : 'text-red-700 dark:text-red-300'
                    }`}
                  >
                    {formatLocaleNumber(detailRequest.currentSellableQty ?? detailRequest.stockAtRequest)}
                  </strong>
                </div>
              </div>

              {detailRequest.notes && (
                <div className="p-2 rounded bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800/50">
                  <span className="text-[10px] font-bold text-amber-800 dark:text-amber-300 block">
                    {t('ملاحظات العميل:', 'Customer Notes:')}
                  </span>
                  <p className="text-slate-800 dark:text-[#DCE6F5]">{detailRequest.notes}</p>
                </div>
              )}

              {/* Status History */}
              <div className="space-y-1.5">
                <h4 className="font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
                  <span>{t('سجل تطورات الطلب', 'Status Timeline')}</span>
                </h4>
                <div className="space-y-1 max-h-40 overflow-y-auto pe-1">
                  {(detailRequest.statusHistory || []).map((h, i) => {
                    const meta = STATUS_META[h.status] || STATUS_META.new;
                    return (
                      <div
                        key={i}
                        className="p-2 rounded border border-slate-200 dark:border-[#21375C] bg-slate-50/70 dark:bg-[#10203D] space-y-0.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`px-1.5 py-0.5 rounded border text-[10px] font-black ${meta.badgeClass}`}>
                            {t(meta.ar, meta.en)}
                          </span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {formatLocaleDateTime(h.at)}
                          </span>
                        </div>
                        {h.byName && (
                          <p className="text-[10px] font-bold text-slate-600 dark:text-[#A9BCD9]">
                            {t('بواسطة:', 'By:')} {h.byName}
                          </p>
                        )}
                        {h.notes && (
                          <p className="text-[11px] text-slate-700 dark:text-[#DCE6F5]">{h.notes}</p>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Manual Update Box */}
              <div className="pt-2 border-t border-slate-200 dark:border-[#21375C] space-y-2">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-[#003589] dark:text-[#85B8FF]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>{t('تحديث يدوي للحالة (لا يتم الإغلاق التلقائي)', 'Manual Status Action (Never Auto-Closed)')}</span>
                </div>
                <input
                  type="text"
                  value={actionNotes}
                  onChange={(e) => setActionNotes(e.target.value)}
                  placeholder={t('أضف ملاحظة متابعة اختيارية...', 'Optional follow-up note...')}
                  className="w-full h-8 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-slate-900 dark:text-[#EEF4FC] px-2.5 text-xs"
                />
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      { key: 'waiting_restock', label: t('بانتظار التوفير', 'Waiting Restock'), cls: 'bg-amber-600 hover:bg-amber-700 text-white' },
                      { key: 'reviewed', label: t('تمت المراجعة', 'Reviewed'), cls: 'bg-[#003589] hover:bg-[#011E58] text-white' },
                      { key: 'customer_notified', label: t('تم إبلاغ العميل', 'Customer Notified'), cls: 'bg-teal-600 hover:bg-teal-700 text-white' },
                      { key: 'closed', label: t('إغلاق الطلب', 'Close Request'), cls: 'bg-slate-700 hover:bg-slate-800 text-white' },
                      { key: 'cancelled', label: t('إلغاء الطلب', 'Cancel Request'), cls: 'bg-red-600 hover:bg-red-700 text-white' },
                    ] as const
                  ).map((btn) => (
                    <button
                      key={btn.key}
                      type="button"
                      disabled={updatingId === detailRequest.id || detailRequest.status === btn.key}
                      onClick={() => handleStatusChange(detailRequest, btn.key, actionNotes)}
                      className={`h-8 px-2.5 rounded-md text-[11px] font-bold disabled:opacity-45 cursor-pointer flex items-center gap-1 ${btn.cls}`}
                    >
                      {btn.key === 'cancelled' && <XCircle className="w-3 h-3" />}
                      <span>{btn.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Notification Details Modal */}
      {selectedNotification && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-950/60 backdrop-blur-xs"
          onClick={() => setSelectedNotification(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] shadow-2xl overflow-hidden flex flex-col max-h-[88vh]"
          >
            <div className="px-3.5 py-2.5 bg-[#001868] border-b-2 border-[#FFB800] text-white flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-xs sm:text-sm font-black truncate">
                  {selectedNotification.title || t('تفاصيل إشعار توفر الصنف', 'Back-in-Stock Notification Details')}
                </h3>
                <p className="text-[10.5px] text-blue-100 font-mono">
                  {formatLocaleDateTime(selectedNotification.createdAt)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedNotification(null)}
                className="p-1 rounded hover:bg-white/15 cursor-pointer"
                aria-label={t('إغلاق', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {(() => {
              const meta = selectedNotification.metadata || {};
              const unitLabel = meta.productUnit || '';
              const requestsList = Array.isArray(meta.requests) ? meta.requests : [];
              return (
                <div className="p-3 space-y-3 overflow-y-auto flex-1 text-xs">
                  <div className="grid grid-cols-2 gap-2 bg-slate-50 dark:bg-[#10203D] p-2.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('الصنف', 'Product')}</span>
                      <strong className="font-black text-slate-900 dark:text-[#F3F7FC]">
                        {meta.productName || '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('الشركة / القسم', 'Brand / Section')}</span>
                      <strong className="font-bold text-slate-800 dark:text-[#DCE6F5]">
                        {[meta.brand, meta.category || meta.section].filter(Boolean).join(' · ') || '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('اسم العميل', 'Customer Name')}</span>
                      <strong className="font-black text-slate-900 dark:text-[#F3F7FC]">
                        {meta.customerName || (meta.customerNames || []).join('، ') || '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('رقم العميل', 'Customer Phone / Code')}</span>
                      <strong className="font-mono font-bold text-slate-800 dark:text-[#DCE6F5]" dir="ltr">
                        {[meta.customerPhone, meta.customerCode].filter(Boolean).join(' · ') || '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('الكمية المطلوبة من العميل', 'Customer Requested Qty')}</span>
                      <strong className="font-mono font-black text-[#011E58] dark:text-[#85B8FF]">
                        {meta.requestedQty !== undefined ? `${formatLocaleNumber(Number(meta.requestedQty))} ${unitLabel}` : '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('إجمالي الكمية المطلوبة', 'Total Requested Qty')}</span>
                      <strong className="font-mono font-black text-amber-700 dark:text-amber-300">
                        {meta.totalRequestedQty !== undefined ? `${formatLocaleNumber(Number(meta.totalRequestedQty))} ${unitLabel}` : '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('الكمية المتاحة حاليًا بالمخزن', 'Available Warehouse Stock')}</span>
                      <strong className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                        {meta.availableQty !== undefined ? `${formatLocaleNumber(Number(meta.availableQty))} ${unitLabel}` : '-'}
                      </strong>
                    </div>
                    <div>
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('تاريخ الطلب', 'Request Date')}</span>
                      <strong className="font-mono text-slate-800 dark:text-[#DCE6F5]">
                        {meta.requestDate ? formatLocaleDateTime(meta.requestDate) : formatLocaleDateTime(selectedNotification.createdAt)}
                      </strong>
                    </div>
                    <div className="col-span-2">
                      <span className="text-[10px] text-slate-500 dark:text-[#97AECE] block">{t('حالة طلب التوفير', 'Availability Request Status')}</span>
                      <strong className="font-black text-emerald-800 dark:text-emerald-300">
                        {meta.requestStatus || t('في انتظار معالجة المسؤول', 'Awaiting admin action')}
                      </strong>
                    </div>
                  </div>

                  {requestsList.length > 0 && (
                    <div className="space-y-1.5">
                      <h4 className="font-black text-slate-900 dark:text-[#F3F7FC]">
                        {t('تفاصيل طلبات العملاء لهذا الصنف', 'Customer Requests Breakdown')} ({formatLocaleNumber(requestsList.length)})
                      </h4>
                      <div className="space-y-1 max-h-44 overflow-y-auto">
                        {requestsList.map((r) => (
                          <div
                            key={r.requestId}
                            className="p-2 rounded border border-slate-200 dark:border-[#21375C] bg-slate-50/70 dark:bg-[#10203D] flex items-center justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <p className="font-black text-slate-900 dark:text-[#F3F7FC] truncate">
                                {r.customerName} {r.customerPhone ? `· ${r.customerPhone}` : ''}
                              </p>
                              <p className="text-[10px] text-slate-500 dark:text-[#97AECE] font-mono">
                                {r.requestNumber} · {r.requestDate ? formatLocaleDateTime(r.requestDate) : ''}
                              </p>
                            </div>
                            <span className="px-2 py-0.5 rounded bg-blue-50 dark:bg-[#132544] text-[#011E58] dark:text-[#85B8FF] font-mono font-black shrink-0">
                              {formatLocaleNumber(Number(r.requestedQty))} {unitLabel}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  <div className="p-2 rounded bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-800/50 whitespace-pre-line text-slate-800 dark:text-[#DCE6F5]">
                    {selectedNotification.message}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
};
