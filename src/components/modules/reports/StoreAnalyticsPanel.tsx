import React, { useCallback, useEffect, useState } from 'react';
import { useCursorEndpointPagination } from '../../../hooks/useCursorEndpointPagination';
import {
  AlertCircle,
  BarChart3,
  Flame,
  Gift,
  Layers,
  Percent,
  RefreshCw,
  Sparkles,
  Tag,
  TrendingUp,
} from 'lucide-react';
import { usePreferences } from '../../../context/PreferencesContext';
import { useData } from '../../../context/DataContext';
import { fetchStoreAnalyticsApi } from '../../../services/api';
import type { StoreAnalyticsChannelMetrics, StoreAnalyticsResponse } from '../../../types';
import { formatLocaleNumber } from '../../../i18n/translator';

interface StoreAnalyticsPanelProps {
  dateFrom?: string;
  dateTo?: string;
  allTime?: boolean;
  currency: string;
}

const fmtMoney = (v: number | undefined | null) =>
  formatLocaleNumber(Number(v || 0), { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const fmtNum = (v: number | undefined | null) =>
  formatLocaleNumber(Number(v || 0), { maximumFractionDigits: 3 });

export const StoreAnalyticsPanel: React.FC<StoreAnalyticsPanelProps> = ({
  dateFrom,
  dateTo,
  allTime = false,
  currency,
}) => {
  const { t, dir } = usePreferences();
  const { publishedMarketing, refreshPublishedMarketing } = useData();
  const [saleChannel, setSaleChannel] = useState<'all' | 'wholesale' | 'retail'>('all');
  const [collectionId, setCollectionId] = useState<string>('all');
  const [brandId, setBrandId] = useState<string>('all');
  const [data, setData] = useState<StoreAnalyticsResponse | null>(null);
  const [expandedOfferId, setExpandedOfferId] = useState<string | null>(null);
  const [offerSearch, setOfferSearch] = useState<string>('');
  const [offerStatusFilter, setOfferStatusFilter] = useState<string>('all');
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const offerPage = useCursorEndpointPagination<NonNullable<StoreAnalyticsResponse['offerPerformance']>[number]>({
    endpoint: '/api/reports/store-analytics/offers',
    queryParams: {
      dateFrom: allTime ? undefined : dateFrom || undefined,
      dateTo: allTime ? undefined : dateTo || undefined,
      allTime: allTime ? 'true' : undefined,
      saleChannel: saleChannel !== 'all' ? saleChannel : undefined,
      collectionId: collectionId !== 'all' ? collectionId : undefined,
      brandId: brandId !== 'all' ? brandId : undefined,
      validityStatus: offerStatusFilter !== 'all' ? offerStatusFilter : undefined,
      search: offerSearch.trim() || undefined,
    },
    enabled: Boolean(data),
    pageSize: 30,
    fallbackItems: data?.offerPerformance || [],
    getRowKey: (o) => String(o.offerId),
  });

  const loadAnalytics = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await fetchStoreAnalyticsApi({
        dateFrom: allTime ? undefined : dateFrom || undefined,
        dateTo: allTime ? undefined : dateTo || undefined,
        allTime,
        saleChannel,
        collectionId,
        brandId,
        limit: 12,
      });
      setData(res);
    } catch (err) {
      setError((err as Error)?.message || t('تعذر تحميل تحليلات المتجر', 'Failed to load store analytics'));
    } finally {
      setIsLoading(false);
    }
  }, [dateFrom, dateTo, allTime, saleChannel, collectionId, brandId, t]);

  useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  useEffect(() => {
    if (!publishedMarketing) {
      void refreshPublishedMarketing();
    }
  }, [publishedMarketing, refreshPublishedMarketing]);

  const collections = publishedMarketing?.collections || [];
  const brands = publishedMarketing?.brands || [];
  const summary: StoreAnalyticsChannelMetrics | undefined = data?.summary;
  const ws = data?.channelBreakdown?.wholesale;
  const rt = data?.channelBreakdown?.retail;
  const canSeeProfit = Boolean(data?.canViewFinancialProfit);

  return (
    <div
      className="flex-1 overflow-y-auto bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#21375C] rounded-b-md p-3 space-y-3"
      dir={dir}
      data-testid="store-analytics-panel"
    >
      {/* Controls bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-[#EEF3FA] dark:bg-[#132544] border border-slate-300 dark:border-[#21375C] rounded p-2">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
          <span className="text-xs font-black text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC]">
            {t('تحليلات المتجر والأكثر مبيعاً والعروض (بيانات فواتير ومرتجعات حقيقية)', 'Real Store, Best-Sellers & Offer Analytics')}
          </span>
          {data?.filters && !data.filters.allTime && (
            <span className="text-[10.5px] font-bold px-2 py-0.5 rounded bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] text-slate-700 dark:text-[#DCE6F5]">
              {data.filters.dateFrom} → {data.filters.dateTo}
              {data.filters.hasComparisonPeriod && data.filters.prevFrom
                ? ` (${t('مقارنة بـ', 'vs')} ${data.filters.prevFrom} → ${data.filters.prevTo})`
                : ''}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <select
            value={saleChannel}
            onChange={(e) => setSaleChannel(e.target.value as 'all' | 'wholesale' | 'retail')}
            aria-label={t('قناة البيع', 'Sale Channel')}
            className="h-7 px-2 text-xs font-bold bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded"
          >
            <option value="all">{t('كل القنوات (جملة + تجزئة)', 'All Channels (Wholesale + Retail)')}</option>
            <option value="wholesale">{t('قطاع الجملة فقط', 'Wholesale Only')}</option>
            <option value="retail">{t('قطاع التجزئة فقط', 'Retail Only')}</option>
          </select>

          <select
            value={collectionId}
            onChange={(e) => setCollectionId(e.target.value)}
            aria-label={t('القسم التسويقي', 'Collection')}
            className="h-7 px-2 text-xs font-bold bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded"
          >
            <option value="all">{t('كل الأقسام', 'All Sections')}</option>
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>

          <select
            value={brandId}
            onChange={(e) => setBrandId(e.target.value)}
            aria-label={t('الشركة', 'Brand')}
            className="h-7 px-2 text-xs font-bold bg-white dark:bg-[#0E1C36] border border-slate-300 dark:border-[#2A436E] rounded"
          >
            <option value="all">{t('كل الشركات', 'All Brands')}</option>
            {brands.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => void loadAnalytics()}
            disabled={isLoading}
            className="h-7 px-2.5 rounded bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] text-white text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>{t('تحديث', 'Refresh')}</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-2.5 rounded bg-rose-50 dark:bg-rose-950/40 border border-rose-300 text-rose-700 dark:text-rose-300 text-xs font-bold flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* KPI Strip */}
      {summary && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          <div className="p-2.5 rounded border border-slate-300 dark:border-[#21375C] bg-[#F8FAFC] dark:bg-[#132544]">
            <span className="block text-[10.5px] font-bold text-slate-600 dark:text-[#97AECE]">
              {t('الفواتير المعتمدة / المرتجعات', 'Invoices / Returns')}
            </span>
            <strong className="text-sm font-black font-mono">
              {fmtNum(summary.confirmedInvoicesCount)} / {fmtNum(summary.returnsCount)}
            </strong>
          </div>

          <div className="p-2.5 rounded border border-slate-300 dark:border-[#21375C] bg-[#F8FAFC] dark:bg-[#132544]">
            <span className="block text-[10.5px] font-bold text-slate-600 dark:text-[#97AECE]">
              {t('صافي الكمية المباعة', 'Net Sold Base Qty')}
            </span>
            <strong className="text-sm font-black font-mono text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]">
              {fmtNum(summary.netPaidBaseQty)}
            </strong>
            {summary.returnedBaseQty > 0 && (
              <span className="block text-[10px] text-rose-600 dark:text-rose-400">
                {t('مرتجع:', 'Ret:')} {fmtNum(summary.returnedBaseQty)}
              </span>
            )}
          </div>

          <div className="p-2.5 rounded border border-slate-300 dark:border-[#21375C] bg-[#F8FAFC] dark:bg-[#132544]">
            <span className="block text-[10.5px] font-bold text-slate-600 dark:text-[#97AECE]">
              {t('إجمالي الخصومات', 'Total Discounts')}
            </span>
            <strong className="text-sm font-black font-mono text-amber-700 dark:text-amber-300">
              {fmtMoney(summary.totalDiscounts)} {currency}
            </strong>
            <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">
              {t('عروض:', 'Offers:')} {fmtMoney(summary.itemOfferDiscounts + summary.cartOfferDiscounts)}
            </span>
          </div>

          <div className="p-2.5 rounded border border-slate-300 dark:border-[#21375C] bg-[#F8FAFC] dark:bg-[#132544]">
            <span className="block text-[10.5px] font-bold text-slate-600 dark:text-[#97AECE]">
              {t('تكلفة الهدايا المجانية', 'Free Gifts Cost')}
            </span>
            <strong className="text-sm font-black font-mono text-purple-700 dark:text-purple-300">
              {canSeeProfit ? `${fmtMoney(summary.freeGiftCost)} ${currency}` : '—'}
            </strong>
            <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">
              {t('الكمية المجانية:', 'Gift Qty:')} {fmtNum(summary.freeGiftBaseQty)}
            </span>
          </div>

          <div className="p-2.5 rounded border border-slate-300 dark:border-[#21375C] bg-[#F8FAFC] dark:bg-[#132544]">
            <span className="block text-[10.5px] font-bold text-slate-600 dark:text-[#97AECE]">
              {t('صافي الإيرادات (بعد المرتجع والخصم)', 'Net Revenue')}
            </span>
            <strong className="text-sm font-black font-mono text-emerald-700 dark:text-emerald-300">
              {fmtMoney(summary.netRevenue)} {currency}
            </strong>
            <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">
              {t('قيمة المرتجع:', 'Returns:')} {fmtMoney(summary.returnsTotal)}
            </span>
          </div>

          <div className="p-2.5 rounded border border-slate-300 dark:border-[#21375C] bg-[#F8FAFC] dark:bg-[#132544]">
            <span className="block text-[10.5px] font-bold text-slate-600 dark:text-[#97AECE]">
              {t('صافي الربح (بعد التكلفة والهدايا)', 'Net Profit')}
            </span>
            <strong
              className={`text-sm font-black font-mono ${
                Number(summary.netProfit || 0) >= 0
                  ? 'text-emerald-700 dark:text-emerald-300'
                  : 'text-rose-700 dark:text-rose-400'
              }`}
            >
              {canSeeProfit ? `${fmtMoney(summary.netProfit)} ${currency}` : '—'}
            </strong>
            {canSeeProfit && (
              <span className="block text-[10px] text-slate-500 dark:text-[#97AECE]">
                {t('هامش:', 'Margin:')} {fmtNum(summary.profitMarginPct)}% | {t('التكلفة:', 'COGS:')} {fmtMoney(summary.netCogs)}
              </span>
            )}
          </div>
        </div>
      )}

      {/* Wholesale vs Retail Split */}
      {ws && rt && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
          {[
            { label: t('تحليل قطاع الجملة', 'Wholesale Channel'), m: ws, accent: 'border-blue-300 bg-blue-50/40 dark:bg-[#132544]' },
            { label: t('تحليل قطاع التجزئة', 'Retail Channel'), m: rt, accent: 'border-emerald-300 bg-emerald-50/40 dark:bg-[#132544]' },
          ].map(({ label, m, accent }) => (
            <div key={label} className={`p-2.5 rounded border ${accent} dark:border-[#21375C] flex flex-wrap items-center justify-between gap-2 text-xs`}>
              <div>
                <div className="font-black text-[var(--tejarty-navy-950)] dark:text-[#EEF4FC]">{label}</div>
                <div className="text-[11px] text-slate-600 dark:text-[#97AECE]">
                  {t('فواتير:', 'Invoices:')} {fmtNum(m.confirmedInvoicesCount)} | {t('صافي كمية:', 'Net Qty:')} {fmtNum(m.netTotalBaseQty)} | {t('خصومات:', 'Disc:')} {fmtMoney(m.totalDiscounts)}
                </div>
              </div>
              <div className="text-end font-mono">
                <div className="font-black text-emerald-700 dark:text-emerald-300">
                  {t('الإيراد:', 'Rev:')} {fmtMoney(m.netRevenue)} {currency}
                </div>
                {canSeeProfit && (
                  <div className="text-[11px] font-bold text-slate-700 dark:text-[#DCE6F5]">
                    {t('الربح:', 'Profit:')} {fmtMoney(m.netProfit)} {currency} ({fmtNum(m.profitMarginPct)}%)
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {!isLoading && data && !data.hasData && (
        <div className="p-4 rounded border border-dashed border-slate-300 dark:border-[#2A436E] text-center text-xs font-bold text-slate-600 dark:text-[#97AECE]">
          {t(
            'لا توجد فواتير مبيعات معتمدة أو بيانات كافية في الفترة المحددة لعرض تحليلات الأكثر مبيعاً والنمو.',
            'No confirmed sales invoices or sufficient data found in the selected period.'
          )}
        </div>
      )}

      {/* Ranked Lists Grid: Best Sellers, Most Requested, Fastest Growing */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {/* 1. Best Sellers */}
        <div className="border border-slate-300 dark:border-[#21375C] rounded p-2.5">
          <h4 className="text-xs font-black flex items-center gap-1.5 mb-2">
            <Flame className="w-4 h-4 text-rose-600" />
            <span>{t('الأكثر مبيعاً (صافي الكميات بعد المرتجع)', 'Best Sellers (Net Qty After Returns)')}</span>
          </h4>
          {!data?.bestSellers?.length ? (
            <p className="text-[11px] text-slate-500 py-3 text-center">{t('لا توجد بيانات كافية بعد', 'Insufficient data yet')}</p>
          ) : (
            <div className="space-y-1.5 text-xs">
              {data.bestSellers.map((row, idx) => (
                <div key={row.productId} className="flex items-center justify-between gap-2 p-1.5 rounded bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <div className="min-w-0">
                    <div className="font-bold truncate">#{idx + 1} {row.productName}</div>
                    <div className="text-[10.5px] text-slate-500 dark:text-[#97AECE]">
                      {t('مباع:', 'Sold:')} {fmtNum(row.paidBaseQty)} | {t('مرتجع:', 'Ret:')} {fmtNum(row.returnedBaseQty)} | {t('فواتير:', 'Inv:')} {row.netInvoiceCount}
                    </div>
                  </div>
                  <div className="text-end font-mono shrink-0">
                    <div className="font-black text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]">
                      {fmtNum(row.netSoldBaseQty)} {row.baseUnit}
                    </div>
                    <div className="text-[10.5px] text-emerald-700 dark:text-emerald-300">
                      {fmtMoney(row.netRevenue)} {currency}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 2. Most Requested */}
        <div className="border border-slate-300 dark:border-[#21375C] rounded p-2.5">
          <h4 className="text-xs font-black flex items-center gap-1.5 mb-2">
            <Tag className="w-4 h-4 text-blue-600" />
            <span>{t('الأكثر طلباً (حسب عدد الفواتير)', 'Most Requested (By Invoice Count)')}</span>
          </h4>
          {!data?.mostRequested?.length ? (
            <p className="text-[11px] text-slate-500 py-3 text-center">{t('لا توجد بيانات كافية بعد', 'Insufficient data yet')}</p>
          ) : (
            <div className="space-y-1.5 text-xs">
              {data.mostRequested.map((row, idx) => (
                <div key={row.productId} className="flex items-center justify-between gap-2 p-1.5 rounded bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <div className="min-w-0">
                    <div className="font-bold truncate">#{idx + 1} {row.productName}</div>
                    <div className="text-[10.5px] text-slate-500 dark:text-[#97AECE]">
                      {t('صافي الكمية:', 'Net Qty:')} {fmtNum(row.netSoldBaseQty)} {row.baseUnit}
                    </div>
                  </div>
                  <div className="text-end font-mono shrink-0">
                    <div className="font-black text-blue-700 dark:text-blue-300">
                      {fmtNum(row.netInvoiceCount)} {t('فاتورة', 'inv')}
                    </div>
                    <div className="text-[10.5px] text-emerald-700 dark:text-emerald-300">
                      {fmtMoney(row.netRevenue)} {currency}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 3. Fastest Growing */}
        <div className="border border-slate-300 dark:border-[#21375C] rounded p-2.5">
          <h4 className="text-xs font-black flex items-center gap-1.5 mb-2">
            <TrendingUp className="w-4 h-4 text-emerald-600" />
            <span>{t('الأسرع نمواً (مقارنة بالفترة السابقة)', 'Fastest Growing (vs Prior Period)')}</span>
          </h4>
          {!data?.filters?.hasComparisonPeriod ? (
            <p className="text-[11px] text-slate-500 py-3 text-center">
              {t('اختر فترة زمنية محددة لحساب النمو مقارنة بالفترة السابقة', 'Select a bounded date range to compute growth vs prior period')}
            </p>
          ) : !data?.fastestGrowing?.length ? (
            <p className="text-[11px] text-slate-500 py-3 text-center">{t('لا توجد بيانات نمو كافية بين الفترتين', 'Insufficient period comparison data')}</p>
          ) : (
            <div className="space-y-1.5 text-xs">
              {data.fastestGrowing.map((row, idx) => (
                <div key={row.productId} className="flex items-center justify-between gap-2 p-1.5 rounded bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <div className="min-w-0">
                    <div className="font-bold truncate">#{idx + 1} {row.productName}</div>
                    <div className="text-[10.5px] text-slate-500 dark:text-[#97AECE]">
                      {t('السابق:', 'Prev:')} {fmtNum(row.previousNetSoldBaseQty)} → {t('الحالي:', 'Cur:')} {fmtNum(row.netSoldBaseQty)}
                    </div>
                  </div>
                  <div className="text-end font-mono shrink-0">
                    <div className="font-black text-emerald-700 dark:text-emerald-300">
                      {row.growthPercent !== null && row.growthPercent !== undefined
                        ? `+${fmtNum(row.growthPercent)}%`
                        : `+${fmtNum(row.growthDeltaQty)} (${t('جديد', 'New')})`}
                    </div>
                    <div className="text-[10.5px] text-slate-600 dark:text-[#97AECE]">
                      +{fmtNum(row.growthDeltaQty)} {row.baseUnit}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Section & Brand Best Sellers + New Arrivals */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <div className="border border-slate-300 dark:border-[#21375C] rounded p-2.5">
          <h4 className="text-xs font-black flex items-center gap-1.5 mb-2">
            <Layers className="w-4 h-4 text-indigo-600" />
            <span>{t('الأكثر مبيعاً داخل كل قسم', 'Best Sellers by Section')}</span>
          </h4>
          {!data?.bestSellersByCollection?.length ? (
            <p className="text-[11px] text-slate-500 py-3 text-center">{t('لا توجد مبيعات مرتبطة بالأقسام بعد', 'No section sales data yet')}</p>
          ) : (
            <div className="space-y-2 text-xs">
              {data.bestSellersByCollection.map((col) => (
                <div key={col.collectionId} className="p-2 rounded bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <div className="flex items-center justify-between font-black mb-1">
                    <span>{col.collectionName}</span>
                    <span className="font-mono text-emerald-700 dark:text-emerald-300">{fmtMoney(col.totalNetRevenue)} {currency}</span>
                  </div>
                  <div className="space-y-0.5 text-[11px] text-slate-600 dark:text-[#DCE6F5]">
                    {col.topProducts.map((tp) => (
                      <div key={tp.productId} className="flex justify-between">
                        <span className="truncate">{tp.productName}</span>
                        <span className="font-mono">{fmtNum(tp.netSoldBaseQty)} {tp.baseUnit}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border border-slate-300 dark:border-[#21375C] rounded p-2.5">
          <h4 className="text-xs font-black flex items-center gap-1.5 mb-2">
            <Layers className="w-4 h-4 text-teal-600" />
            <span>{t('الأكثر مبيعاً داخل كل شركة', 'Best Sellers by Brand')}</span>
          </h4>
          {!data?.bestSellersByBrand?.length ? (
            <p className="text-[11px] text-slate-500 py-3 text-center">{t('لا توجد مبيعات مرتبطة بالشركات بعد', 'No brand sales data yet')}</p>
          ) : (
            <div className="space-y-2 text-xs">
              {data.bestSellersByBrand.map((br) => (
                <div key={br.brandId} className="p-2 rounded bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <div className="flex items-center justify-between font-black mb-1">
                    <span>{br.brandName}</span>
                    <span className="font-mono text-emerald-700 dark:text-emerald-300">{fmtMoney(br.totalNetRevenue)} {currency}</span>
                  </div>
                  <div className="space-y-0.5 text-[11px] text-slate-600 dark:text-[#DCE6F5]">
                    {br.topProducts.map((tp) => (
                      <div key={tp.productId} className="flex justify-between">
                        <span className="truncate">{tp.productName}</span>
                        <span className="font-mono">{fmtNum(tp.netSoldBaseQty)} {tp.baseUnit}</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="border border-slate-300 dark:border-[#21375C] rounded p-2.5">
          <h4 className="text-xs font-black flex items-center gap-1.5 mb-2">
            <Sparkles className="w-4 h-4 text-amber-500" />
            <span>{t('المنتجات الجديدة (مع أداء المبيعات الفعلي)', 'New Arrivals (Real Sales Metrics)')}</span>
          </h4>
          {!data?.newArrivals?.length ? (
            <p className="text-[11px] text-slate-500 py-3 text-center">{t('لا توجد منتجات جديدة متاحة', 'No new arrivals available')}</p>
          ) : (
            <div className="space-y-1.5 text-xs">
              {data.newArrivals.map((p) => (
                <div key={p.productId} className="flex items-center justify-between gap-2 p-1.5 rounded bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                  <div className="min-w-0">
                    <div className="font-bold truncate">{p.productName}</div>
                    <div className="text-[10.5px] text-slate-500 dark:text-[#97AECE]">
                      {t('الرصيد:', 'Stock:')} {fmtNum(p.totalStock)} | {t('المباع:', 'Sold:')} {fmtNum(p.netSoldBaseQty)}
                    </div>
                  </div>
                  <div className="text-end font-mono text-[11px] shrink-0">
                    <div>{fmtMoney(p.netRevenue)} {currency}</div>
                    <div className="text-[10px] text-slate-500">{p.netInvoiceCount} {t('فاتورة', 'inv')}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Offer Performance Table */}
      <div className="border border-slate-300 dark:border-[#21375C] rounded p-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h4 className="text-xs font-black flex items-center gap-1.5">
            <Percent className="w-4 h-4 text-rose-600" />
            <span>{t('تقارير أداء العروض والخصومات والهدايا', 'Offer Performance, Discounts & Free Gift Cost')}</span>
            <span className="text-[11px] font-mono text-slate-500">({formatLocaleNumber(offerPage.total)})</span>
          </h4>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              type="text"
              value={offerSearch}
              onChange={(e) => setOfferSearch(e.target.value)}
              placeholder={t('بحث باسم العرض...', 'Search offer...')}
              className="h-7 px-2 text-xs rounded border border-slate-300 dark:border-[#21375C] bg-white dark:bg-[#132544]"
            />
            <select
              value={offerStatusFilter}
              onChange={(e) => setOfferStatusFilter(e.target.value)}
              className="h-7 px-2 text-xs rounded border border-slate-300 dark:border-[#21375C] bg-white dark:bg-[#132544]"
            >
              <option value="all">{t('كل الحالات', 'All Statuses')}</option>
              <option value="active">{t('نشط', 'Active')}</option>
              <option value="upcoming">{t('قادم', 'Upcoming')}</option>
              <option value="expired">{t('منتهي', 'Expired')}</option>
              <option value="paused">{t('متوقف', 'Paused')}</option>
              <option value="draft">{t('مسودة', 'Draft')}</option>
            </select>
          </div>
        </div>
        {!offerPage.items.length && !offerPage.isLoading ? (
          <p className="text-[11px] text-slate-500 py-3 text-center">{t('لا توجد عروض مسجلة بعد', 'No offers recorded yet')}</p>
        ) : (
          <div className="overflow-x-auto max-h-[65vh] overflow-y-auto">
            {(() => {
              const visibleOffers = offerPage.items;
              return (
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-[#EEF3FA] dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5]">
                  <th className="p-2 text-start border border-slate-200 dark:border-[#21375C]">{t('العرض / الصلاحية', 'Offer / Validity')}</th>
                  <th className="p-2 text-center border border-slate-200 dark:border-[#21375C]">{t('القناة', 'Channel')}</th>
                  <th className="p-2 text-center border border-slate-200 dark:border-[#21375C]">{t('الاستخدام / الفواتير', 'Uses / Invoices')}</th>
                  <th className="p-2 text-center border border-slate-200 dark:border-[#21375C]">{t('إيراد العرض', 'Offer Revenue')}</th>
                  {canSeeProfit && (
                    <th className="p-2 text-center border border-slate-200 dark:border-[#21375C]">{t('التكلفة / الربح الفعلي', 'Cost / Actual Profit')}</th>
                  )}
                  <th className="p-2 text-center border border-slate-200 dark:border-[#21375C]">{t('توفير العملاء', 'Customer Savings')}</th>
                  <th className="p-2 text-center border border-slate-200 dark:border-[#21375C]">{t('الهدايا / المرتجع', 'Gifts / Returns')}</th>
                  <th className="p-2 text-center border border-slate-200 dark:border-[#21375C]">{t('التفاصيل', 'Details')}</th>
                </tr>
              </thead>
              <tbody>
                {visibleOffers.map((o) => {
                  const isOpen = expandedOfferId === o.offerId;
                  const validityLabel =
                    o.validityStatus === 'expired'
                      ? t('منتهي', 'Expired')
                      : o.validityStatus === 'upcoming'
                      ? t('قادم', 'Upcoming')
                      : o.validityStatus === 'paused'
                      ? t('متوقف', 'Paused')
                      : o.validityStatus === 'draft'
                      ? t('مسودة', 'Draft')
                      : t('نشط', 'Active');
                  const validityCls =
                    o.validityStatus === 'active'
                      ? 'text-emerald-700 bg-emerald-50 border-emerald-200'
                      : o.validityStatus === 'expired'
                      ? 'text-rose-700 bg-rose-50 border-rose-200'
                      : 'text-amber-700 bg-amber-50 border-amber-200';
                  return (
                    <React.Fragment key={o.offerId}>
                      <tr className="hover:bg-slate-50 dark:hover:bg-[#15294C]">
                        <td className="p-2 border border-slate-200 dark:border-[#21375C]">
                          <div className="font-bold">{o.title}</div>
                          <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px] text-slate-500">
                            <span className={`px-1.5 py-0.2 rounded border font-bold ${validityCls}`}>{validityLabel}</span>
                            <span>{o.offerType}</span>
                            {(o.startsAt || o.endsAt) && (
                              <span className="font-mono">
                                ({o.startsAt ? o.startsAt.slice(0, 10) : '—'} → {o.endsAt ? o.endsAt.slice(0, 10) : '—'})
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="p-2 text-center border border-slate-200 dark:border-[#21375C] font-bold">
                          {o.saleChannel === 'wholesale' ? t('جملة', 'Wholesale') : o.saleChannel === 'retail' ? t('تجزئة', 'Retail') : t('الكل', 'Both')}
                        </td>
                        <td className="p-2 text-center border border-slate-200 dark:border-[#21375C] font-mono">
                          <div className="font-bold">{o.usageCount ?? o.invoicedCount} / {o.invoicedCount}</div>
                          <div className="text-[10px] text-slate-500">
                            {o.reservedRedemptionsCount}/{o.appliedRedemptionsCount}/{o.cancelledRedemptionsCount}
                          </div>
                        </td>
                        <td className="p-2 text-center border border-slate-200 dark:border-[#21375C] font-mono text-emerald-700 dark:text-emerald-300 font-bold">
                          {fmtMoney(o.netRevenueOnOffer ?? o.revenueDriven)} {currency}
                        </td>
                        {canSeeProfit && (
                          <td className="p-2 text-center border border-slate-200 dark:border-[#21375C] font-mono">
                            <div className="text-slate-600 dark:text-slate-300">{fmtMoney(o.totalCost ?? o.cogsOnOfferLines)} {currency}</div>
                            <div className={`font-bold ${(o.actualProfit ?? 0) >= 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-rose-700 dark:text-rose-400'}`}>
                              {fmtMoney(o.actualProfit)} ({o.profitMarginPct ?? 0}%)
                            </div>
                          </td>
                        )}
                        <td className="p-2 text-center border border-slate-200 dark:border-[#21375C] font-mono text-amber-700 dark:text-amber-300 font-bold">
                          {fmtMoney(o.customerSavings ?? o.discountGiven)} {currency}
                        </td>
                        <td className="p-2 text-center border border-slate-200 dark:border-[#21375C] font-mono">
                          <div className="inline-flex items-center gap-1">
                            <Gift className="w-3 h-3 text-purple-600" />
                            {fmtNum(o.freeGiftUnits)}
                          </div>
                          {o.returnsCountOnOfferInvoices > 0 && (
                            <div className="text-[10px] text-rose-600">
                              {t('مرتجع:', 'Ret:')} {fmtMoney(o.returnsTotalOnOfferInvoices)}
                            </div>
                          )}
                        </td>
                        <td className="p-2 text-center border border-slate-200 dark:border-[#21375C]">
                          <button
                            type="button"
                            onClick={() => setExpandedOfferId(isOpen ? null : o.offerId)}
                            className="px-2 py-0.5 rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] text-[10.5px] font-bold hover:bg-slate-100 cursor-pointer"
                          >
                            {isOpen ? t('إخفاء', 'Hide') : t('عرض', 'View')}
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr className="bg-slate-50/80 dark:bg-[#0F1E3A]">
                          <td colSpan={canSeeProfit ? 8 : 7} className="p-2.5 border border-slate-200 dark:border-[#21375C] text-[11px] space-y-2">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                              <div className="p-2 rounded bg-white dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                                <div className="font-black mb-1">{t('الأصناف والكميات المباعة', 'Items & Quantities')} ({o.itemsSold?.length || 0})</div>
                                {!o.itemsSold?.length ? (
                                  <div className="text-slate-500">{t('لا توجد أصناف مسجلة', 'None')}</div>
                                ) : (
                                  <div className="space-y-0.5">
                                    {o.itemsSold.map((it) => (
                                      <div key={`${it.productId}-${it.unit}`} className="flex justify-between gap-2">
                                        <span className="truncate">{it.productName} ({it.unit})</span>
                                        <span className="font-mono shrink-0">{fmtNum(it.paidQty)}{it.freeGiftQty > 0 ? `+${fmtNum(it.freeGiftQty)}🎁` : ''}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                              <div className="p-2 rounded bg-white dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                                <div className="font-black mb-1">{t('العملاء والمندوبون', 'Customers & Reps')} ({o.customers?.length || 0} / {o.representatives?.length || 0})</div>
                                {(o.customers || []).slice(0, 6).map((c) => (
                                  <div key={c.customerId || c.customerName} className="flex justify-between gap-2">
                                    <span className="truncate">{c.customerName}</span>
                                    <span className="font-mono shrink-0">{c.invoicesCount} {t('ف', 'inv')}</span>
                                  </div>
                                ))}
                                {(o.representatives || []).length > 0 && (
                                  <div className="mt-1 pt-1 border-t border-slate-200 dark:border-[#21375C] text-[10.5px] text-slate-600 dark:text-slate-300">
                                    {t('المندوبون:', 'Reps:')} {o.representatives!.map((r) => `${r.representativeName} (${r.invoicesCount})`).join('، ')}
                                  </div>
                                )}
                              </div>
                              <div className="p-2 rounded bg-white dark:bg-[#132544] border border-slate-200 dark:border-[#21375C]">
                                <div className="font-black mb-1">{t('الفواتير المرتبطة', 'Linked Invoices')} ({o.invoices?.length || 0})</div>
                                {!o.invoices?.length ? (
                                  <div className="text-slate-500">{t('لا توجد فواتير', 'None')}</div>
                                ) : (
                                  <div className="space-y-0.5 max-h-28 overflow-y-auto">
                                    {o.invoices.map((inv) => (
                                      <div key={inv.invoiceId} className="flex justify-between gap-2 font-mono">
                                        <span>{inv.invoiceNumber}</span>
                                        <span className="text-slate-500">{inv.date}</span>
                                        <span>{fmtMoney(inv.invoiceTotal)}</span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
              );
            })()}
            <div ref={offerPage.sentinelRef} className="h-2" />
            {(offerPage.isLoading || offerPage.isLoadingMore) && (
              <div className="text-center text-[11px] text-slate-500 py-2">
                {t('جاري تحميل المزيد من العروض...', 'Loading more offers...')}
              </div>
            )}
            {offerPage.hasMore && !offerPage.isLoadingMore && (
              <div className="text-center py-2">
                <button
                  type="button"
                  onClick={offerPage.loadMore}
                  className="px-3 py-1 text-xs font-bold rounded border border-slate-300 bg-white hover:bg-slate-50 cursor-pointer"
                >
                  {t('تحميل 30 عرضًا إضافيًا', 'Load 30 more offers')}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
