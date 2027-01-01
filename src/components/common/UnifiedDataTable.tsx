import React, { useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Download,
  Printer,
  Search,
  Inbox,
} from 'lucide-react';
import { exportToExcel } from './ExcelExporter';
import { exportTableToPdf, PdfExportOptions } from './PdfExporter';
import { usePreferences } from '../../context/PreferencesContext';
import { DEFAULT_INFINITE_BATCH_SIZE, useInfiniteSlice } from '../../hooks/useInfiniteDataList';
import { useServerRecordsInfiniteScroll } from '../../hooks/useServerRecordsInfiniteScroll';
import { InfiniteScrollSentinel } from './InfiniteScrollSentinel';

export interface UnifiedColumn<T> {
  key: string;
  header: string;
  align?: 'right' | 'center' | 'left' | 'start' | 'end';
  width?: string;
  minWidth?: string;
  sortable?: boolean;
  sortValue?: (row: T) => string | number;
  exportValue?: (row: T, index?: number) => string | number | boolean;
  render: (row: T, index: number) => React.ReactNode;
  cellClassName?: string;
  headerClassName?: string;
}

export interface UnifiedDataTableProps<T> {
  title?: string;
  subtitle?: string;
  columns: UnifiedColumn<T>[];
  data: T[];
  rowKey: (row: T, index: number) => string;
  searchable?: boolean;
  searchPlaceholder?: string;
  searchFilter?: (row: T, query: string) => boolean;
  searchValue?: string;
  onSearchChange?: (val: string) => void;
  toolbarFilters?: React.ReactNode;
  headerActions?: React.ReactNode;
  summaryStrip?: React.ReactNode;
  footerTotalsRow?: React.ReactNode;
  selectable?: boolean;
  selectedKeys?: string[];
  onSelectionChange?: (keys: string[]) => void;
  isRowSelectable?: (row: T) => boolean;
  onRowClick?: (row: T) => void;
  rowClassName?: (row: T) => string;
  pageSizeOptions?: number[];
  defaultPageSize?: number;
  exportFilename?: string;
  pdfTitle?: string;
  pdfExtra?: Partial<PdfExportOptions>;
  emptyTitle?: string;
  emptySubtitle?: string;
  compact?: boolean;
  /** Explicit readable font size for dense operational tables. */
  cellFontSize?: number;
  maxHeightClassName?: string;
  paginated?: boolean;
  /** Optional server-side infinite scroll overrides (when records load via cursor API). */
  serverTotalCount?: number;
  serverHasMore?: boolean;
  serverIsLoadingMore?: boolean;
  serverError?: string | null;
  onServerRetry?: () => void;
  serverSentinelRef?: React.RefObject<HTMLDivElement | null>;
  serverSortKey?: string;
  serverSortDir?: 'asc' | 'desc';
  onServerSortChange?: (key: string, dir: 'asc' | 'desc') => void;
  /** Built-in offline-safe progressive cursor loading from GET /api/records/:entity. */
  serverEntity?: string;
  serverEnabled?: boolean;
  serverFilters?: Record<string, string | number | boolean | null | undefined>;
  serverDateFrom?: string;
  serverDateTo?: string;
  serverSortMap?: Record<string, string>;
  serverLocalOnlyFilter?: (row: T) => boolean;
}

export function UnifiedDataTable<T>({
  title,
  subtitle,
  columns,
  data,
  rowKey,
  searchable = true,
  searchPlaceholder,
  searchFilter,
  searchValue,
  onSearchChange,
  toolbarFilters,
  headerActions,
  summaryStrip,
  footerTotalsRow,
  selectable = false,
  selectedKeys = [],
  onSelectionChange,
  isRowSelectable,
  onRowClick,
  rowClassName,
  pageSizeOptions: _legacyPageSizeOptions,
  defaultPageSize = DEFAULT_INFINITE_BATCH_SIZE,
  exportFilename,
  pdfTitle,
  pdfExtra,
  emptyTitle,
  emptySubtitle,
  compact = false,
  cellFontSize = 12,
  maxHeightClassName = 'max-h-[68vh]',
  paginated = true,
  serverTotalCount,
  serverHasMore,
  serverIsLoadingMore,
  serverError,
  onServerRetry,
  serverSentinelRef,
  serverSortKey,
  serverSortDir,
  onServerSortChange,
  serverEntity,
  serverEnabled = true,
  serverFilters,
  serverDateFrom,
  serverDateTo,
  serverSortMap,
  serverLocalOnlyFilter,
}: UnifiedDataTableProps<T>) {
  void _legacyPageSizeOptions;
  const { t, language } = usePreferences();
  const resolvedSearchPlaceholder = searchPlaceholder ?? t('بحث في الجدول...', 'Search table...');
  const resolvedEmptyTitle = emptyTitle ?? t('لا توجد سجلات مطابقة', 'No matching records');
  const resolvedEmptySubtitle = emptySubtitle ?? t('جرّب تغيير الفلاتر أو إضافة سجل جديد', 'Try changing filters or adding a new record');
  const [internalSearch, setInternalSearch] = useState('');
  const [sortKey, setSortKey] = useState<string>('');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const lastRowActivateRef = useRef<number>(0);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);

  const isInteractiveTarget = (target: EventTarget | null): boolean => {
    const el = target as HTMLElement | null;
    return Boolean(
      el?.closest('button, a, input, select, textarea, label, [role="button"], [data-no-row-activate]')
    );
  };

  const isCoarseOrCompactViewport = (): boolean => {
    if (typeof window === 'undefined') return false;
    return Boolean(window.matchMedia?.('(pointer: coarse)')?.matches || window.innerWidth < 768);
  };

  const triggerRowActivate = (row: T, e: React.MouseEvent) => {
    if (!onRowClick || isInteractiveTarget(e.target)) return;
    const now = Date.now();
    if (now - lastRowActivateRef.current < 260) return;
    lastRowActivateRef.current = now;
    onRowClick(row);
  };

  const effectiveSearch = searchValue !== undefined ? searchValue : internalSearch;
  const handleSearch = (val: string) => {
    if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
    if (onSearchChange) onSearchChange(val);
    else setInternalSearch(val);
  };

  const effectiveServerEntity = Boolean(serverEntity && serverEnabled);
  const mappedServerSortBy =
    effectiveServerEntity && sortKey && serverSortMap?.[sortKey]
      ? serverSortMap[sortKey]
      : serverSortKey;
  const activeServerSortDir = serverSortDir ?? sortDir;

  const builtInServerScroll = useServerRecordsInfiniteScroll<T>({
    entity: serverEntity,
    enabled: effectiveServerEntity,
    localItems: data,
    getKey: rowKey,
    search: effectiveSearch,
    dateFrom: serverDateFrom,
    dateTo: serverDateTo,
    sortBy: mappedServerSortBy,
    sortDir: activeServerSortDir,
    filters: serverFilters,
    pageSize: Math.max(10, defaultPageSize || DEFAULT_INFINITE_BATCH_SIZE),
    rootRef: scrollContainerRef,
    localOnlyFilter: serverLocalOnlyFilter,
  });

  const usingBuiltInServer =
    effectiveServerEntity &&
    (builtInServerScroll.sourceMode === 'server' || builtInServerScroll.sourceMode === 'hybrid');

  const isExternalServerDriven = typeof serverHasMore === 'boolean' || serverSentinelRef !== undefined;
  const isServerDriven = usingBuiltInServer || isExternalServerDriven;

  const filteredData = useMemo(() => {
    if (usingBuiltInServer) return builtInServerScroll.items;
    const q = effectiveSearch.trim().toLowerCase();
    if (!q) return data;
    if (searchFilter) return data.filter((row) => searchFilter(row, q));
    return data.filter((row) => {
      for (const col of columns) {
        if (col.exportValue) {
          const val = String(col.exportValue(row, 0) ?? '').toLowerCase();
          if (val.includes(q)) return true;
        } else if (col.sortValue) {
          const val = String(col.sortValue(row) ?? '').toLowerCase();
          if (val.includes(q)) return true;
        }
      }
      try {
        return JSON.stringify(row).toLowerCase().includes(q);
      } catch {
        return false;
      }
    });
  }, [usingBuiltInServer, builtInServerScroll.items, data, effectiveSearch, searchFilter, columns]);

  const sortedData = useMemo(() => {
    if (usingBuiltInServer && (!sortKey || Boolean(serverSortMap?.[sortKey]))) {
      return filteredData;
    }
    if (!sortKey) return filteredData;
    const col = columns.find((c) => c.key === sortKey);
    if (!col) return filteredData;
    const getter = col.sortValue || col.exportValue || ((r: any) => r?.[col.key]);
    const copy = [...filteredData];
    copy.sort((a, b) => {
      const va = getter(a);
      const vb = getter(b);
      if (typeof va === 'number' && typeof vb === 'number') {
        return sortDir === 'asc' ? va - vb : vb - va;
      }
      const sa = String(va ?? '');
      const sb = String(vb ?? '');
      return sortDir === 'asc' ? sa.localeCompare(sb, language) : sb.localeCompare(sa, language);
    });
    return copy;
  }, [usingBuiltInServer, serverSortMap, filteredData, sortKey, sortDir, columns, language]);

  const slice = useInfiniteSlice<T>({
    items: sortedData,
    getKey: rowKey,
    initialBatchSize: Math.max(10, defaultPageSize || DEFAULT_INFINITE_BATCH_SIZE),
    batchSize: DEFAULT_INFINITE_BATCH_SIZE,
    resetKey: `${effectiveSearch}::${sortKey}::${sortDir}`,
    rootRef: scrollContainerRef,
    enabled: paginated && !isServerDriven,
  });

  const visibleRows = isServerDriven ? sortedData : slice.visibleItems;
  const totalRows = usingBuiltInServer
    ? typeof builtInServerScroll.totalCount === 'number'
      ? builtInServerScroll.totalCount
      : sortedData.length
    : isExternalServerDriven && typeof serverTotalCount === 'number'
    ? serverTotalCount
    : slice.totalCount;
  const loadedCount = isServerDriven ? sortedData.length : slice.loadedCount;
  const hasMore = usingBuiltInServer
    ? builtInServerScroll.hasMore
    : isExternalServerDriven
    ? Boolean(serverHasMore)
    : slice.hasMore;
  const isLoadingMore = usingBuiltInServer
    ? builtInServerScroll.isLoadingMore || builtInServerScroll.isInitialLoading
    : isExternalServerDriven
    ? Boolean(serverIsLoadingMore)
    : slice.isLoadingMore;
  const activeError = usingBuiltInServer
    ? builtInServerScroll.error
    : isExternalServerDriven
    ? serverError || null
    : null;
  const activeRetry = usingBuiltInServer ? builtInServerScroll.retry : onServerRetry;
  const activeSentinelRef = usingBuiltInServer
    ? builtInServerScroll.sentinelRef
    : isExternalServerDriven && serverSentinelRef
    ? serverSentinelRef
    : slice.sentinelRef;

  const selectablePageKeys = useMemo(() => {
    if (!selectable) return [];
    return visibleRows
      .filter((r) => (isRowSelectable ? isRowSelectable(r) : true))
      .map((r, idx) => rowKey(r, idx));
  }, [selectable, visibleRows, isRowSelectable, rowKey]);

  const allPageSelected =
    selectable &&
    selectablePageKeys.length > 0 &&
    selectablePageKeys.every((k) => selectedKeys.includes(k));

  const toggleAllPage = () => {
    if (!onSelectionChange) return;
    if (allPageSelected) {
      onSelectionChange(selectedKeys.filter((k) => !selectablePageKeys.includes(k)));
    } else {
      onSelectionChange(Array.from(new Set([...selectedKeys, ...selectablePageKeys])));
    }
  };

  const toggleOne = (key: string) => {
    if (!onSelectionChange) return;
    if (selectedKeys.includes(key)) {
      onSelectionChange(selectedKeys.filter((k) => k !== key));
    } else {
      onSelectionChange([...selectedKeys, key]);
    }
  };

  const effectiveSortKey = serverSortKey !== undefined ? serverSortKey : sortKey;
  const effectiveSortDir = serverSortDir !== undefined ? serverSortDir : sortDir;

  const toggleSort = (col: UnifiedColumn<T>) => {
    if (col.sortable === false) return;
    const nextDir: 'asc' | 'desc' =
      effectiveSortKey === col.key ? (effectiveSortDir === 'asc' ? 'desc' : 'asc') : 'asc';
    if (onServerSortChange) {
      onServerSortChange(col.key, nextDir);
      return;
    }
    setSortKey(col.key);
    setSortDir(nextDir);
  };

  const exportableColumns = useMemo(
    () =>
      columns.filter(
        (c) =>
          Boolean(c.exportValue) ||
          (c.key !== 'actions' && c.header !== 'الإجراءات' && c.header !== 'Actions')
      ),
    [columns]
  );

  const buildExportMatrix = () => {
    const headers = exportableColumns.map((c) => c.header);
    const rows = sortedData.map((row, rowIdx) =>
      exportableColumns.map((c) => {
        if (c.exportValue) return c.exportValue(row, rowIdx);
        if (c.sortValue) return c.sortValue(row);
        const raw = (row as any)?.[c.key];
        return raw === undefined || raw === null ? '' : String(raw);
      })
    );
    return { headers, rows };
  };

  const handleExcelExport = () => {
    const { headers, rows } = buildExportMatrix();
    exportToExcel(exportFilename || title || 'TEJARTY_STORE_TABLE', headers, rows);
  };

  const handlePdfExport = () => {
    const { headers, rows } = buildExportMatrix();
    exportTableToPdf(
      pdfTitle || title || t('تقرير جدول نظام تجارتي ستور', 'TEJARTY STORE Table Report'),
      headers,
      rows.map((r) =>
        r.map((cell) => (typeof cell === 'boolean' ? (cell ? t('نعم', 'Yes') : t('لا', 'No')) : cell))
      ),
      {
        ...pdfExtra,
        printRole: pdfExtra?.printRole ?? 'admin',
      }
    );
  };

  const padCell = compact ? 'px-1 py-0.5' : 'px-1.5 py-1';

  return (
    <div className="bg-white dark:bg-[#0E1C36] rounded-lg border border-slate-200 dark:border-[#21375C] overflow-hidden flex flex-col">
      {(title || searchable || toolbarFilters || headerActions || exportFilename || pdfTitle) && (
        <div className={`${compact ? 'p-1.5 sm:p-2' : 'p-2'} border-b border-slate-200 dark:border-[#21375C] bg-[var(--tejarty-blue-tint-50)]/45 dark:bg-[#132544] space-y-1.5`}>
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            {(title || subtitle) && (
              <div className="min-w-0">
                {title && <h3 className="text-xs sm:text-sm font-black text-[var(--tejarty-navy-900)] dark:text-[#F3F7FC]">{title}</h3>}
                {subtitle && <p className="text-[11px] text-slate-500 dark:text-[#A9BCD9]">{subtitle}</p>}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5 ms-auto">
              {exportFilename && (
                <button
                  type="button"
                  onClick={handleExcelExport}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] hover:bg-slate-100 dark:hover:bg-[#1A3461] text-[var(--tejarty-navy-900)] dark:text-[#DCE6F5] text-[11px] font-bold transition-colors cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
                  <span>Excel</span>
                </button>
              )}
              {pdfTitle && (
                <button
                  type="button"
                  onClick={handlePdfExport}
                  className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-[var(--tejarty-navy-900)] dark:border-[#2E5CA8] bg-[var(--tejarty-navy-900)] hover:bg-[var(--tejarty-royal-700)] dark:bg-[#173C7E] dark:hover:bg-[#1659C8] text-white text-[11px] font-bold transition-colors cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>PDF</span>
                </button>
              )}
              {headerActions}
            </div>
          </div>

          {(searchable || toolbarFilters) && (
            <div className="awlad-filter-row" data-testid="unified-filter-row">
              {searchable && (
                <div className="relative w-full md:w-auto md:flex-[1.2] md:min-w-[160px]">
                  <Search className="w-3.5 h-3.5 text-slate-500 dark:text-[#8CA3C7] absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={effectiveSearch}
                    onChange={(e) => handleSearch(e.target.value)}
                    placeholder={resolvedSearchPlaceholder}
                    className="w-full h-8 md:h-7 ps-8 pe-2 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#10203D] text-[11.5px] text-slate-900 dark:text-[#EEF4FC] placeholder:text-slate-500 dark:placeholder:text-[#8CA3C7] focus:outline-none focus:ring-1 focus:ring-[var(--tejarty-royal-700)] focus:border-[var(--tejarty-royal-700)] dark:focus:border-[#3B82F6] dark:focus:ring-[#3B82F6]/30"
                  />
                </div>
              )}
              {toolbarFilters && (
                <div className="w-full md:w-auto flex flex-nowrap overflow-x-auto no-scrollbar touch-pan-x md:overflow-visible md:flex-wrap items-center gap-2 md:flex-[2.5] min-w-0 [&>*]:min-w-0 [&>*]:shrink-0 md:[&>*]:shrink">
                  {toolbarFilters}
                </div>
              )}
            </div>
          )}

          {summaryStrip && <div>{summaryStrip}</div>}
        </div>
      )}

      <div ref={scrollContainerRef} role="region" aria-label={t('جدول قابل للتمرير أفقيًا', 'Horizontally scrollable table')} tabIndex={0} className={`overflow-y-auto overflow-x-auto overscroll-x-contain touch-pan-x ${maxHeightClassName}`} style={{ WebkitOverflowScrolling: 'touch' }}>
        <table style={{ ['--awlad-table-font-size' as any]: `${Math.max(10, Math.min(18, cellFontSize))}px`, width: 'max-content', minWidth: '100%' }} className={`text-start border-collapse awlad-tabular awlad-single-row-table awlad-table-font-scaled ${compact ? 'awlad-table-compact' : ''}`}>
          <thead className="bg-[var(--tejarty-navy-900)] dark:bg-[#172E56] text-white dark:text-[#F3F7FC] sticky top-0 z-10">
            <tr>
              {selectable && (
                <th className="w-9 px-2 py-1.5 text-center border-b border-[var(--tejarty-royal-700)] dark:border-[#2A436E]">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={toggleAllPage}
                    aria-label={t('تحديد الكل', 'Select All')}
                    className="w-4 h-4 rounded accent-[var(--tejarty-royal-700)] dark:accent-[#1659C8] cursor-pointer"
                  />
                </th>
              )}
              {columns.map((col) => {
                const canSort = col.sortable !== false && (Boolean(col.sortValue) || Boolean(col.exportValue));
                const alignCls =
                  col.align === 'center' ? 'text-center' : col.align === 'left' || col.align === 'end' ? 'text-end' : 'text-start';
                return (
                  <th
                    key={col.key}
                    style={{ width: col.width, minWidth: col.minWidth }}
                    onClick={() => canSort && toggleSort(col)}
                    className={`${padCell} font-bold whitespace-nowrap border-b border-[var(--tejarty-royal-700)] dark:border-[#2A436E] select-none ${alignCls} ${
                      canSort ? 'cursor-pointer hover:bg-[var(--tejarty-royal-700)]/80 dark:hover:bg-[#1F3D70]' : ''
                    } ${col.headerClassName || ''}`}
                  >
                    <span className="inline-flex items-center gap-1">
                      <span>{col.header}</span>
                      {canSort &&
                        (sortKey === col.key ? (
                          sortDir === 'asc' ? (
                            <ArrowUp className="w-3.5 h-3.5 text-blue-200 dark:text-[#85B8FF]" />
                          ) : (
                            <ArrowDown className="w-3.5 h-3.5 text-blue-200 dark:text-[#85B8FF]" />
                          )
                        ) : (
                          <ArrowUpDown className="w-3 h-3 text-blue-300/60 dark:text-[#849BBF]" />
                        ))}
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>

          {visibleRows.length > 0 && (
            <tbody className="divide-y divide-slate-200 dark:divide-[#1B2F52] bg-white dark:bg-[#0E1C36]">
              {visibleRows.map((row, idx) => {
                const absIdx = idx;
                const key = rowKey(row, absIdx);
                const canSelect = selectable && (isRowSelectable ? isRowSelectable(row) : true);
                const isSelected = selectable && selectedKeys.includes(key);
                const customRowCls = rowClassName ? rowClassName(row) : '';
                return (
                  <tr
                    key={key}
                    onClick={(e) => {
                      if (!onRowClick) return;
                      if (isCoarseOrCompactViewport()) {
                        triggerRowActivate(row, e);
                      }
                    }}
                    onDoubleClick={(e) => {
                      if (!onRowClick) return;
                      if (!isCoarseOrCompactViewport()) {
                        triggerRowActivate(row, e);
                      }
                    }}
                    title={onRowClick ? t('نقر مزدوج للتفاصيل (أو نقرة واحدة على الجوال)', 'Double click for details (or single tap on mobile)') : undefined}
                    className={`transition-colors ${
                      onRowClick ? 'cursor-pointer' : ''
                    } ${
                      isSelected
                        ? 'bg-[var(--tejarty-blue-tint-50)] dark:bg-[#16366B] hover:bg-[var(--tejarty-blue-tint-100)]/70 dark:hover:bg-[#1B4282]'
                        : idx % 2 === 1
                        ? 'bg-slate-50/60 dark:bg-[#12223E] hover:bg-[var(--tejarty-blue-tint-50)]/60 dark:hover:bg-[#1A3461]'
                        : 'bg-white dark:bg-[#0E1C36] hover:bg-[var(--tejarty-blue-tint-50)]/60 dark:hover:bg-[#1A3461]'
                    } ${customRowCls}`}
                  >
                    {selectable && (
                      <td
                        className="w-9 px-2 py-1 text-center"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          disabled={!canSelect}
                          checked={isSelected}
                          onChange={() => toggleOne(key)}
                          className="w-4 h-4 rounded accent-[var(--tejarty-royal-700)] dark:accent-[#1659C8] cursor-pointer disabled:opacity-40"
                        />
                      </td>
                    )}
                    {columns.map((col) => {
                      const alignCls =
                        col.align === 'center'
                          ? 'text-center'
                          : col.align === 'left' || col.align === 'end'
                          ? 'text-end'
                          : 'text-start';
                      return (
                        <td
                          key={col.key}
                          className={`${padCell} whitespace-nowrap ${alignCls} text-slate-800 dark:text-[#DCE6F5] align-middle ${col.cellClassName || ''}`}
                        >
                          {col.render(row, absIdx)}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          )}

          {footerTotalsRow && (
            <tfoot className="bg-slate-100 dark:bg-[#172E56] border-t-2 border-slate-300 dark:border-[#2A436E] font-bold text-slate-900 dark:text-[#F3F7FC]">
              {footerTotalsRow}
            </tfoot>
          )}
        </table>
        {paginated && (
          <InfiniteScrollSentinel
            sentinelRef={activeSentinelRef}
            hasMore={hasMore}
            isLoadingMore={isLoadingMore}
            error={activeError}
            onRetry={activeRetry}
            loadedCount={loadedCount}
            totalCount={totalRows}
            showEndMessage={totalRows > DEFAULT_INFINITE_BATCH_SIZE || isServerDriven}
          />
        )}
      </div>

      {visibleRows.length === 0 && (
        <div className="px-3 py-6 text-center text-slate-500 dark:text-[#A9BCD9] bg-white dark:bg-[#0E1C36] flex flex-col items-center justify-center gap-1">
          <Inbox className="w-6 h-6 text-slate-300 dark:text-[#4F6B94]" />
          <p className="text-xs font-bold text-slate-700 dark:text-[#DCE6F5]">{resolvedEmptyTitle}</p>
          <p className="text-[11px] text-slate-400 dark:text-[#849BBF] leading-relaxed">{resolvedEmptySubtitle}</p>
        </div>
      )}

      {totalRows > 0 && (
        <div className="px-2.5 sm:px-3 py-1.5 border-t border-slate-200 dark:border-[#21375C] bg-slate-50 dark:bg-[#132544] flex flex-wrap items-center justify-between gap-1.5 text-[11px] text-slate-600 dark:text-[#A9BCD9]">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              {t('إجمالي السجلات:', 'Total Records:')}{' '}
              <strong className="font-mono tabular-nums text-slate-900 dark:text-[#F3F7FC]">{totalRows}</strong>
            </span>
            {paginated && loadedCount < totalRows && (
              <span className="text-slate-500 dark:text-[#95ACCE] font-mono tabular-nums">
                ({t('معروض:', 'Loaded:')} {loadedCount})
              </span>
            )}
            {effectiveServerEntity && builtInServerScroll.sourceMode === 'offline_local' && (
              <span className="px-1.5 py-0.5 rounded bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 border border-amber-200 dark:border-amber-800 text-[10px] font-bold">
                {t('وضع غير متصل — عرض البيانات المحلية', 'Offline — showing local data')}
              </span>
            )}
            {effectiveServerEntity && builtInServerScroll.preservedPendingCount > 0 && (
              <span className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-[#16366B] text-[#011E58] dark:text-[#85B8FF] border border-blue-200 dark:border-[#2A4E85] text-[10px] font-bold tabular-nums">
                {t('تعديلات محلية غير متزامنة محفوظة:', 'Unsynced local edits preserved:')} {builtInServerScroll.preservedPendingCount}
              </span>
            )}
            {selectable && selectedKeys.length > 0 && (
              <span className="px-2 py-0.5 rounded bg-[var(--tejarty-blue-tint-100)] dark:bg-[#16366B] text-[var(--tejarty-navy-900)] dark:text-[#85B8FF] font-bold">
                {t('المحدد:', 'Selected:')}{' '}
                <span className="font-mono tabular-nums">{selectedKeys.length}</span>
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
