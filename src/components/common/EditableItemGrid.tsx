import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ReactDOM from 'react-dom';
import {
  ClipboardCopy,
  Copy,
  Eye,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { Product, Warehouse } from '../../types';
import { usePreferences } from '../../context/PreferencesContext';
import { QuantityInput } from './QuantityInput';
import { computeLineTotal, formatQuantity, normalizeNumericText, roundCurrency } from '../../utils/quantity';
import { getCachedProductImageMap, resolveProductMediaUrl } from '../../services/mediaCache';

export interface EditableGridRow {
  rowKey: string;
  productId?: string;
  productName: string;
  productCode?: string;
  categoryName?: string;
  groupName?: string;
  barcode?: string;
  unit: string;
  unitFactor: number;
  quantity: number;
  maxQuantity?: number;
  unitPrice: number;
  sellingPrice?: number;
  purchasePriceAtTime?: number;
  discount?: number;
  total: number;
  availableStock?: number;
  secondaryBadge?: string;
}

export interface EditableItemGridProps {
  rows: EditableGridRow[];
  products: Product[];
  warehouses?: Warehouse[];
  currency?: string;
  priceMode?: 'selling' | 'purchase' | 'none';
  showPriceColumns?: boolean;
  showProductDetailsCols?: boolean;
  canViewPurchasePrice?: boolean;
  canViewSellingPrice?: boolean;
  showDiscountColumn?: boolean;
  showStockColumn?: boolean;
  stockColumnLabel?: string;
  qtyColumnLabel?: string;
  allowUnitEdit?: boolean;
  allowQtyEdit?: boolean;
  allowPriceEdit?: boolean;
  allowDiscountEdit?: boolean;
  allowTotalEdit?: boolean;
  allowProductChange?: boolean;
  minQty?: number;
  canDelete?: boolean;
  canDuplicate?: boolean;
  canAddNew?: boolean;
  hideCostInfo?: boolean;
  recalcPriceOnUnitChange?: boolean;
  maxHeightClass?: string;
  compact?: boolean;
  emptyStateText?: string;
  onUpdateRow: (idx: number, patch: Partial<EditableGridRow>) => void;
  onReplaceRowProduct?: (idx: number, product: Product) => void;
  onEditProductCard?: (row: EditableGridRow, idx: number) => void;
  onDeleteRow?: (idx: number) => void;
  onDuplicateRow?: (idx: number) => void;
  onAddNewItem?: () => void;
  onViewItemDetails?: (row: EditableGridRow, idx: number) => void;
  onGridAdvanceOut?: () => void;
  onFocusedRowChange?: (row: EditableGridRow | null, rowIndex: number | null) => void;
  onNotify?: (text: string, type?: 'error' | 'info' | 'success' | 'warning') => void;
}

interface UnitOption {
  name: string;
  factor: number;
  sellingPrice: number;
  purchasePrice: number;
}

export const EditableItemGrid: React.FC<EditableItemGridProps> = ({
  rows,
  products,
  warehouses = [],
  currency = 'ج.م',
  priceMode = 'selling',
  showPriceColumns = true,
  showProductDetailsCols,
  canViewPurchasePrice,
  canViewSellingPrice = true,
  showDiscountColumn = false,
  showStockColumn = false,
  stockColumnLabel,
  qtyColumnLabel,
  allowUnitEdit = true,
  allowQtyEdit = true,
  allowPriceEdit = true,
  allowDiscountEdit = false,
  allowTotalEdit = false,
  allowProductChange = false,
  minQty = 0.001,
  canDelete = true,
  canDuplicate = false,
  canAddNew = false,
  hideCostInfo = false,
  recalcPriceOnUnitChange = false,
  maxHeightClass = 'max-h-64',
  compact = false,
  emptyStateText,
  onUpdateRow,
  onReplaceRowProduct,
  onEditProductCard,
  onDeleteRow,
  onDuplicateRow,
  onAddNewItem,
  onViewItemDetails,
  onGridAdvanceOut,
  onFocusedRowChange,
  onNotify,
}) => {
  const { t, locale, dir } = usePreferences();
  const gridContainerRef = useRef<HTMLDivElement | null>(null);
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    rowIndex: number;
  } | null>(null);

  const [focusedRowIndex, setFocusedRowIndex] = useState<number | null>(null);
  const [editingRowIndex, setEditingRowIndex] = useState<number | null>(null);
  const editSnapshotRef = useRef<{ rowIndex: number; row: EditableGridRow } | null>(null);
  const [detailsModalState, setDetailsModalState] = useState<{
    row: EditableGridRow;
    product?: Product;
  } | null>(null);
  const [cachedMediaMap, setCachedMediaMap] = useState<Record<string, string>>({});
  const [brokenImageKeys, setBrokenImageKeys] = useState<Record<string, boolean>>({});
  const [replacingRowIndex, setReplacingRowIndex] = useState<number | null>(null);
  const [replaceQuery, setReplaceQuery] = useState('');

  useEffect(() => {
    let active = true;
    getCachedProductImageMap(products || [])
      .then((map) => {
        if (active) setCachedMediaMap(map);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [products]);

  const productsMap = useMemo(() => {
    const map = new Map<string, Product>();
    for (const p of products || []) {
      map.set(p.id, p);
    }
    return map;
  }, [products]);

  const enterRowEditMode = useCallback(
    (rowIdx: number, preferredCol?: 'unit' | 'qty' | 'price' | 'discount') => {
      const targetRow = rows[rowIdx];
      if (!targetRow) return;
      if (editingRowIndex !== rowIdx) {
        editSnapshotRef.current = { rowIndex: rowIdx, row: { ...targetRow } };
        setEditingRowIndex(rowIdx);
      }
      setFocusedRowIndex(rowIdx);
      window.setTimeout(() => {
        const root = gridContainerRef.current;
        if (!root) return;
        const tr = root.querySelector<HTMLElement>(`tr[data-grid-row-idx="${rowIdx}"]`);
        if (!tr) return;
        const selectorOrder = preferredCol
          ? [`[data-grid-col="${preferredCol}"]`, '[data-grid-col="qty"]', '[data-grid-col="unit"]', '[data-grid-col="price"]']
          : ['[data-grid-col="qty"]', '[data-grid-col="unit"]', '[data-grid-col="price"]', '[data-grid-col="discount"]'];
        for (const sel of selectorOrder) {
          const el = tr.querySelector<HTMLElement>(sel);
          if (el && !(el as HTMLInputElement | HTMLSelectElement).disabled) {
            el.focus();
            if (el instanceof HTMLInputElement && typeof el.select === 'function') {
              el.select();
            }
            return;
          }
        }
      }, 15);
    },
    [rows, editingRowIndex]
  );

  const commitRowEditMode = useCallback(() => {
    editSnapshotRef.current = null;
    setEditingRowIndex(null);
  }, []);

  const cancelRowEditMode = useCallback(
    (silent = false) => {
      const snap = editSnapshotRef.current;
      if (snap && snap.rowIndex >= 0 && snap.rowIndex < rows.length) {
        onUpdateRow(snap.rowIndex, {
          unit: snap.row.unit,
          unitFactor: snap.row.unitFactor,
          quantity: snap.row.quantity,
          unitPrice: snap.row.unitPrice,
          purchasePriceAtTime: snap.row.purchasePriceAtTime,
          discount: snap.row.discount,
          total: snap.row.total,
        });
        if (!silent) {
          onNotify?.(
            t('تم إلغاء التعديل واستعادة بيانات الصنف السابقة', 'Edit cancelled and previous item values restored'),
            'info'
          );
        }
      }
      editSnapshotRef.current = null;
      setEditingRowIndex(null);
    },
    [rows.length, onUpdateRow, onNotify, t]
  );

  // Keep edit/focus indices valid if rows shrink externally
  useEffect(() => {
    if (editingRowIndex !== null && editingRowIndex >= rows.length) {
      editSnapshotRef.current = null;
      setEditingRowIndex(null);
    }
    if (focusedRowIndex !== null && focusedRowIndex >= rows.length) {
      setFocusedRowIndex(rows.length > 0 ? rows.length - 1 : null);
    }
  }, [rows.length, editingRowIndex, focusedRowIndex]);

  const onFocusedRowChangeRef = useRef(onFocusedRowChange);
  onFocusedRowChangeRef.current = onFocusedRowChange;
  const lastFocusedEmitRef = useRef<string>('');

  useEffect(() => {
    const cb = onFocusedRowChangeRef.current;
    if (!cb) return;
    if (focusedRowIndex !== null && focusedRowIndex >= 0 && focusedRowIndex < rows.length) {
      const row = rows[focusedRowIndex];
      const key = `${focusedRowIndex}|${row?.rowKey || ''}|${row?.productId || ''}|${row?.unit || ''}`;
      if (lastFocusedEmitRef.current === key) return;
      lastFocusedEmitRef.current = key;
      cb(row, focusedRowIndex);
    } else {
      if (lastFocusedEmitRef.current === 'null') return;
      lastFocusedEmitRef.current = 'null';
      cb(null, null);
    }
  }, [focusedRowIndex, rows]);

  useEffect(() => {
    if (!contextMenu) return;
    const handleClose = () => setContextMenu(null);
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setContextMenu(null);
      }
    };
    window.addEventListener('click', handleClose);
    window.addEventListener('scroll', handleClose, true);
    window.addEventListener('keydown', handleKey, true);
    return () => {
      window.removeEventListener('click', handleClose);
      window.removeEventListener('scroll', handleClose, true);
      window.removeEventListener('keydown', handleKey, true);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!detailsModalState) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDetailsModalState(null);
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [detailsModalState]);

  const fmtMoney = (val: number) =>
    roundCurrency(val).toLocaleString(locale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });

  const getUnitOptions = (row: EditableGridRow): UnitOption[] => {
    const prod = row.productId ? productsMap.get(row.productId) : undefined;
    const opts: UnitOption[] = [];
    if (prod) {
      opts.push({
        name: prod.baseUnit,
        factor: 1,
        sellingPrice: Number(prod.sellingPrice || 0),
        purchasePrice: Number(prod.purchasePrice || 0),
      });
      for (const u of prod.units || []) {
        if (!u?.name || opts.some((o) => o.name === u.name)) continue;
        const factor = Number(u.conversionFactor || 1) || 1;
        opts.push({
          name: u.name,
          factor,
          sellingPrice: Number(u.sellingPrice ?? prod.sellingPrice * factor),
          purchasePrice: Number(u.purchasePrice ?? prod.purchasePrice * factor),
        });
      }
    }
    if (row.unit && !opts.some((o) => o.name === row.unit)) {
      opts.push({
        name: row.unit,
        factor: Number(row.unitFactor || 1) || 1,
        sellingPrice: Number(row.unitPrice || 0),
        purchasePrice: Number(row.purchasePriceAtTime ?? row.unitPrice ?? 0),
      });
    }
    return opts;
  };

  const handleUnitChange = (idx: number, row: EditableGridRow, nextUnitName: string) => {
    const opts = getUnitOptions(row);
    const chosen = opts.find((o) => o.name === nextUnitName);
    if (!chosen) return;

    const patch: Partial<EditableGridRow> = {
      unit: chosen.name,
      unitFactor: chosen.factor,
    };

    if (recalcPriceOnUnitChange && priceMode !== 'none') {
      const nextUnitPrice =
        priceMode === 'purchase'
          ? roundCurrency(chosen.purchasePrice)
          : roundCurrency(chosen.sellingPrice);
      patch.unitPrice = nextUnitPrice;
      if (!hideCostInfo) {
        patch.purchasePriceAtTime = roundCurrency(chosen.purchasePrice);
      }
      patch.total = computeLineTotal(row.quantity, nextUnitPrice, row.discount || 0);
    }

    onUpdateRow(idx, patch);
    onNotify?.(
      t(`تم تحديث الوحدة إلى ${t(chosen.name)}`, `Unit updated to ${t(chosen.name)}`),
      'info'
    );
  };

  const handlePriceInputChange = (idx: number, row: EditableGridRow, raw: string) => {
    const normalized = normalizeNumericText(raw);
    if (normalized !== '' && !/^\d*(?:\.\d*)?$/.test(normalized)) return;
    const parsed = normalized === '' ? 0 : Math.max(0, roundCurrency(Number(normalized)));
    onUpdateRow(idx, {
      unitPrice: parsed,
      ...(priceMode === 'purchase' && !hideCostInfo
        ? {
            purchasePriceAtTime:
              (row.unitFactor || 1) > 0
                ? roundCurrency(parsed / (row.unitFactor || 1))
                : parsed,
          }
        : {}),
      total: computeLineTotal(row.quantity, parsed, row.discount || 0),
    });
  };

  const handleDiscountInputChange = (idx: number, row: EditableGridRow, raw: string) => {
    const normalized = normalizeNumericText(raw);
    if (normalized !== '' && !/^\d*(?:\.\d*)?$/.test(normalized)) return;
    const parsed = normalized === '' ? 0 : Math.max(0, roundCurrency(Number(normalized)));
    onUpdateRow(idx, {
      discount: parsed,
      total: computeLineTotal(row.quantity, row.unitPrice, parsed),
    });
  };

  const handleTotalInputChange = (idx: number, row: EditableGridRow, raw: string) => {
    const normalized = normalizeNumericText(raw);
    if (normalized !== '' && !/^\d*(?:\.\d*)?$/.test(normalized)) return;
    const parsedTotal = normalized === '' ? 0 : Math.max(0, roundCurrency(Number(normalized)));
    const safeQty = Math.max(minQty, Number(row.quantity || 0) || minQty);
    const nextUnitPrice = roundCurrency(Math.max(0, parsedTotal + (row.discount || 0)) / safeQty);
    onUpdateRow(idx, {
      unitPrice: nextUnitPrice,
      ...(priceMode === 'purchase' && !hideCostInfo
        ? {
            purchasePriceAtTime:
              (row.unitFactor || 1) > 0
                ? roundCurrency(nextUnitPrice / (row.unitFactor || 1))
                : nextUnitPrice,
          }
        : {}),
      total: parsedTotal,
    });
  };

  const handleCopyRowData = (idx: number) => {
    const row = rows[idx];
    if (!row) return;
    const prod = row.productId ? productsMap.get(row.productId) : undefined;
    const codePart = prod?.code ? `[${prod.code}] ` : '';
    const summaryParts = [
      `${codePart}${row.productName}`,
      `${t('الوحدة:', 'Unit:')} ${t(row.unit)}`,
      `${t('الكمية:', 'Qty:')} ${formatQuantity(row.quantity)}`,
    ];
    if (showPriceColumns && priceMode !== 'none') {
      summaryParts.push(`${t('السعر:', 'Price:')} ${fmtMoney(row.unitPrice)} ${t(currency)}`);
      if (showDiscountColumn && (row.discount || 0) > 0) {
        summaryParts.push(`${t('الخصم:', 'Discount:')} ${fmtMoney(row.discount || 0)} ${t(currency)}`);
      }
      summaryParts.push(`${t('الإجمالي:', 'Total:')} ${fmtMoney(row.total)} ${t(currency)}`);
    }
    const text = summaryParts.join(' | ');
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    onNotify?.(
      t(`تم نسخ بيانات الصنف: ${row.productName}`, `Copied item data: ${row.productName}`),
      'success'
    );
  };

  const handleOpenItemDetails = (idx: number) => {
    const row = rows[idx];
    if (!row) return;
    if (onViewItemDetails) {
      onViewItemDetails(row, idx);
      return;
    }
    const prod = row.productId ? productsMap.get(row.productId) : undefined;
    setDetailsModalState({ row, product: prod });
  };

  const focusAdjacentGridControl = (currentEl: HTMLElement | null, delta: 1 | -1 = 1): boolean => {
    const root = gridContainerRef.current;
    if (!root || !currentEl) return false;
    const controls = Array.from(
      root.querySelectorAll<HTMLElement>('select:not(:disabled), input:not(:disabled):not([readonly])')
    );
    const curIdx = controls.indexOf(currentEl);
    const nextIdx = curIdx + delta;
    if (curIdx >= 0 && nextIdx >= 0 && nextIdx < controls.length) {
      const next = controls[nextIdx];
      next.focus();
      if (next instanceof HTMLInputElement && typeof next.select === 'function') {
        next.select();
      }
      return true;
    }
    return false;
  };

  const focusSameColumnInRow = (targetRowIdx: number, colName: string): boolean => {
    const root = gridContainerRef.current;
    if (!root || targetRowIdx < 0 || targetRowIdx >= rows.length) return false;
    const targetTr = root.querySelector<HTMLElement>(`tr[data-grid-row-idx="${targetRowIdx}"]`);
    if (!targetTr) return false;
    setFocusedRowIndex(targetRowIdx);
    const colEl = targetTr.querySelector<HTMLElement>(`[data-grid-col="${colName}"]:not(:disabled)`);
    if (colEl) {
      colEl.focus();
      if (colEl instanceof HTMLInputElement && typeof colEl.select === 'function') {
        colEl.select();
      }
      return true;
    }
    targetTr.focus();
    return true;
  };

  const handleCellKeyDown = (
    idx: number,
    colName: 'unit' | 'qty' | 'price' | 'discount' | 'total',
    isLastEditableCellInRow: boolean,
    e: React.KeyboardEvent<HTMLElement>
  ) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (editingRowIndex !== null) {
        cancelRowEditMode();
      } else {
        (e.currentTarget as HTMLElement).blur();
      }
      return;
    }

    if (e.key === 'Delete' && e.shiftKey && canDelete && onDeleteRow) {
      e.preventDefault();
      e.stopPropagation();
      onDeleteRow(idx);
      return;
    }

    if (contextMenu !== null) return;

    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && colName !== 'unit') {
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      const nextRowIdx = idx + delta;
      if (nextRowIdx >= 0 && nextRowIdx < rows.length) {
        e.preventDefault();
        e.stopPropagation();
        focusSameColumnInRow(nextRowIdx, colName);
      } else {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }

    if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && colName !== 'unit') {
      const inputEl = e.currentTarget as HTMLInputElement;
      const isAtEdge =
        inputEl.type === 'number' ||
        inputEl.selectionStart === null ||
        (inputEl.selectionStart === 0 && inputEl.selectionEnd === inputEl.value.length);
      if (isAtEdge) {
        const goNext = dir === 'rtl' ? e.key === 'ArrowLeft' : e.key === 'ArrowRight';
        if (focusAdjacentGridControl(e.currentTarget, goNext ? 1 : -1)) {
          e.preventDefault();
          e.stopPropagation();
        }
      }
      return;
    }

    if (e.key !== 'Enter') return;
    e.preventDefault();
    e.stopPropagation();
    if (editingRowIndex === idx && isLastEditableCellInRow) {
      commitRowEditMode();
    }
    if (isLastEditableCellInRow && idx === rows.length - 1 && onGridAdvanceOut) {
      onGridAdvanceOut();
      return;
    }
    const moved = focusAdjacentGridControl(e.currentTarget as HTMLElement, 1);
    if (!moved && idx === rows.length - 1 && onGridAdvanceOut) {
      onGridAdvanceOut();
    }
  };

  const showActionsCol =
    Boolean(onEditProductCard) ||
    (canDuplicate && Boolean(onDuplicateRow)) ||
    (canDelete && Boolean(onDeleteRow));
  const resolvedCanViewPurchasePrice = canViewPurchasePrice ?? !hideCostInfo;
  const effectiveShowPurchasePrice =
    showPriceColumns && priceMode !== 'none' && !hideCostInfo && resolvedCanViewPurchasePrice;
  const effectiveShowSellingPrice =
    showPriceColumns && priceMode !== 'none' && canViewSellingPrice;
  const effectiveShowDetails =
    showProductDetailsCols ?? (priceMode !== 'none' && showPriceColumns);
  const resolvedEmpty =
    emptyStateText ||
    t('لم يتم إضافة أي أصناف بعد', 'No items added yet');

  const padCell = compact ? 'px-1.5 py-1' : 'px-2 py-1.5';
  const inputH = compact ? 'h-7 text-[11px]' : 'h-8 text-xs';

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-slate-300 dark:border-[#21375C] bg-slate-50/70 dark:bg-[#0B172D] p-3 text-center space-y-1.5">
        <p className="text-xs font-bold text-slate-500 dark:text-[#A9BCD9]">{resolvedEmpty}</p>
        {canAddNew && onAddNewItem && (
          <button
            type="button"
            onClick={onAddNewItem}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#EEF3FA] dark:bg-[#172E56] text-[#003589] dark:text-[#85B8FF] border border-[#DCE6F5] dark:border-[#2A436E] text-[11px] font-bold hover:opacity-90 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t('إضافة صنف', 'Add Item')}</span>
          </button>
        )}
      </div>
    );
  }

  const menuRow = contextMenu ? rows[contextMenu.rowIndex] : undefined;

  return (
    <div
      ref={gridContainerRef}
      dir={dir}
      data-escape-layer={editingRowIndex !== null || contextMenu !== null || detailsModalState !== null ? 'true' : undefined}
      className="relative rounded-lg border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#0E1C36] overflow-hidden"
    >
      <div className={`overflow-x-auto overflow-y-auto ${maxHeightClass}`}>
        <table className="w-full text-xs border-collapse awlad-tabular">
          <thead className="sticky top-0 z-10 bg-[#EEF3FA] dark:bg-[#172E56] text-[#011E58] dark:text-[#DCE6F5] border-b border-slate-200 dark:border-[#21375C]">
            <tr>
              <th className={`${padCell} text-center font-black w-8 whitespace-nowrap`}>#</th>
              {effectiveShowDetails && (
                <th className={`${padCell} text-center font-black w-12 whitespace-nowrap`}>
                  {t('صورة الصنف', 'Image')}
                </th>
              )}
              {effectiveShowDetails && (
                <th className={`${padCell} text-start font-black min-w-[82px] whitespace-nowrap`}>
                  {t('التصنيف', 'Category')}
                </th>
              )}
              {effectiveShowDetails && (
                <th className={`${padCell} text-start font-black min-w-[82px] whitespace-nowrap`}>
                  {t('المجموعة', 'Group')}
                </th>
              )}
              <th className={`${padCell} text-start font-black min-w-[140px] whitespace-nowrap`}>
                {effectiveShowDetails ? t('اسم الصنف', 'Product Name') : t('الصنف', 'Item')}
              </th>
              {effectiveShowDetails && (
                <th className={`${padCell} text-center font-black min-w-[86px] whitespace-nowrap`}>
                  {t('كود الصنف', 'Code')}
                </th>
              )}
              <th className={`${padCell} text-center font-black min-w-[82px] whitespace-nowrap`}>
                {t('الوحدة', 'Unit')}
              </th>
              {showStockColumn && (
                <th className={`${padCell} text-center font-black min-w-[72px] whitespace-nowrap`}>
                  {stockColumnLabel || t('المتاح', 'Available')}
                </th>
              )}
              <th className={`${padCell} text-center font-black min-w-[86px] whitespace-nowrap`}>
                {qtyColumnLabel || t('الكمية', 'Quantity')}
              </th>
              {effectiveShowPurchasePrice && (
                <th className={`${padCell} text-center font-black min-w-[84px] whitespace-nowrap`}>
                  {t('سعر الشراء', 'Purchase Price')}
                </th>
              )}
              {effectiveShowSellingPrice && (
                <th className={`${padCell} text-center font-black min-w-[84px] whitespace-nowrap`}>
                  {t('سعر البيع', 'Selling Price')}
                </th>
              )}
              {showPriceColumns && priceMode !== 'none' && showDiscountColumn && (
                <th className={`${padCell} text-center font-black min-w-[70px] whitespace-nowrap`}>
                  {t('الخصم', 'Discount')}
                </th>
              )}
              {showPriceColumns && priceMode !== 'none' && (
                <th className={`${padCell} text-center font-black min-w-[88px] whitespace-nowrap`}>
                  {t('الإجمالي', 'Total')}
                </th>
              )}
              {showActionsCol && (
                <th className={`${padCell} text-center font-black w-16 whitespace-nowrap`}>
                  {t('إجراء', 'Actions')}
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-[#1B2F52]">
            {rows.map((row, idx) => {
              const unitOptions = getUnitOptions(row);
              const prod = row.productId ? productsMap.get(row.productId) : undefined;
              const thumbUrl = resolveProductMediaUrl(prod, cachedMediaMap);
              const imgKey = `${row.rowKey}::${thumbUrl}`;
              const hasRenderableImage = Boolean(thumbUrl) && !brokenImageKeys[imgKey];
              const resolvedCode = row.productCode || prod?.code || '';
              const resolvedCategory = row.categoryName || prod?.category || '';
              const resolvedGroup = row.groupName || prod?.groupName || '';
              const factor = Number(row.unitFactor || 1) || 1;
              const matchedUnit = unitOptions.find((u) => u.name === row.unit);
              const referencePurchasePrice =
                row.purchasePriceAtTime !== undefined && row.purchasePriceAtTime !== null
                  ? Number(row.purchasePriceAtTime)
                  : matchedUnit
                  ? matchedUnit.purchasePrice
                  : Number(prod?.purchasePrice || 0) * factor;
              const referenceSellingPrice =
                row.sellingPrice !== undefined && row.sellingPrice !== null
                  ? Number(row.sellingPrice)
                  : matchedUnit
                  ? matchedUnit.sellingPrice
                  : Number(prod?.sellingPrice || 0) * factor;

              const isDiscountLast =
                showPriceColumns && priceMode !== 'none' && showDiscountColumn && allowDiscountEdit;
              const isPriceEditableVisible =
                allowPriceEdit &&
                ((priceMode === 'purchase' && effectiveShowPurchasePrice) ||
                  (priceMode === 'selling' && effectiveShowSellingPrice));
              const isPriceLast = isPriceEditableVisible && !isDiscountLast;
              const isQtyLast = allowQtyEdit && !isPriceLast && !isDiscountLast;
              const isEditingThisRow = editingRowIndex === idx;
              const isFocusedThisRow = focusedRowIndex === idx;

              return (
                <tr
                  key={row.rowKey}
                  data-grid-row-idx={idx}
                  tabIndex={0}
                  onFocus={() => setFocusedRowIndex(idx)}
                  onDoubleClick={() => enterRowEditMode(idx)}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      enterRowEditMode(idx);
                    } else if (e.key === 'Delete' && canDelete && onDeleteRow) {
                      e.preventDefault();
                      e.stopPropagation();
                      onDeleteRow(idx);
                    } else if (e.key === 'Escape' && editingRowIndex !== null) {
                      e.preventDefault();
                      e.stopPropagation();
                      cancelRowEditMode();
                    } else if (e.key === 'ArrowDown' && idx < rows.length - 1) {
                      e.preventDefault();
                      const nextTr = gridContainerRef.current?.querySelector<HTMLElement>(`tr[data-grid-row-idx="${idx + 1}"]`);
                      nextTr?.focus();
                    } else if (e.key === 'ArrowUp' && idx > 0) {
                      e.preventDefault();
                      const prevTr = gridContainerRef.current?.querySelector<HTMLElement>(`tr[data-grid-row-idx="${idx - 1}"]`);
                      prevTr?.focus();
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setFocusedRowIndex(idx);
                    setContextMenu({ x: e.clientX, y: e.clientY, rowIndex: idx });
                  }}
                  title={t('نقر مزدوج للتعديل المباشر | كليك يمين لقائمة الخيارات', 'Double-click to edit inline | Right-click for item menu')}
                  className={`transition-colors outline-hidden ${
                    isEditingThisRow
                      ? 'bg-[#EEF3FA] dark:bg-[#16366B]/70 ring-1 ring-inset ring-[#003589] dark:ring-[#3B82F6]'
                      : isFocusedThisRow
                      ? 'bg-slate-50/95 dark:bg-[#132544]'
                      : 'hover:bg-slate-50/80 dark:hover:bg-[#132544]/70'
                  }`}
                >
                  <td className={`${padCell} text-center font-mono text-[11px] font-bold text-slate-500 dark:text-[#849BBF] whitespace-nowrap`}>
                    {idx + 1}
                  </td>

                  {effectiveShowDetails && (
                    <td className={`${padCell} text-center whitespace-nowrap`}>
                      <div className="w-8 h-8 mx-auto rounded-md border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] overflow-hidden flex items-center justify-center shrink-0">
                        {hasRenderableImage ? (
                          <img
                            src={thumbUrl}
                            alt={row.productName}
                            className="w-full h-full object-cover"
                            onError={() => {
                              setBrokenImageKeys((prev) => (prev[imgKey] ? prev : { ...prev, [imgKey]: true }));
                            }}
                          />
                        ) : (
                          <Package className="w-4 h-4 text-slate-400 dark:text-[#849BBF]" />
                        )}
                      </div>
                    </td>
                  )}

                  {effectiveShowDetails && (
                    <td className={`${padCell} text-start whitespace-nowrap`}>
                      <span className="text-[11px] font-bold text-slate-700 dark:text-[#DCE6F5] truncate block max-w-[110px]">
                        {resolvedCategory || '—'}
                      </span>
                    </td>
                  )}

                  {effectiveShowDetails && (
                    <td className={`${padCell} text-start whitespace-nowrap`}>
                      <span className="text-[11px] font-bold text-slate-600 dark:text-[#A9BCD9] truncate block max-w-[110px]">
                        {resolvedGroup || '—'}
                      </span>
                    </td>
                  )}

                  <td className={`${padCell} text-start whitespace-nowrap`}>
                    <div className="flex items-center gap-1.5 min-w-0">
                      {!effectiveShowDetails && (
                        <div className="w-6 h-6 rounded border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] overflow-hidden flex items-center justify-center shrink-0">
                          {hasRenderableImage ? (
                            <img
                              src={thumbUrl}
                              alt={row.productName}
                              className="w-full h-full object-cover"
                              onError={() => {
                                setBrokenImageKeys((prev) => (prev[imgKey] ? prev : { ...prev, [imgKey]: true }));
                              }}
                            />
                          ) : (
                            <Package className="w-3.5 h-3.5 text-slate-400 dark:text-[#849BBF]" />
                          )}
                        </div>
                      )}
                      {allowProductChange && onReplaceRowProduct && replacingRowIndex === idx ? (
                        <div className="relative flex items-center gap-1 min-w-[180px]" onClick={(e) => e.stopPropagation()}>
                          <input
                            type="text"
                            autoFocus
                            value={replaceQuery}
                            onChange={(e) => setReplaceQuery(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') {
                                e.stopPropagation();
                                setReplacingRowIndex(null);
                                setReplaceQuery('');
                              }
                            }}
                            placeholder={t('ابحث لاستبدال الصنف...', 'Search replacement...')}
                            className={`w-44 ${inputH} rounded-md border border-[#003589] dark:border-[#3B82F6] bg-white dark:bg-[#10203D] text-slate-900 dark:text-white px-2 font-bold outline-hidden`}
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setReplacingRowIndex(null);
                              setReplaceQuery('');
                            }}
                            className="p-0.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-white cursor-pointer"
                            title={t('إلغاء', 'Cancel')}
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                          <div className="absolute top-full start-0 mt-1 z-[120] w-64 max-h-48 overflow-y-auto rounded-lg border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] shadow-2xl divide-y divide-slate-100 dark:divide-[#1B2F52]">
                            {products
                              .filter((p) => {
                                if (p.status === 'archived') return false;
                                const q = replaceQuery.trim().toLowerCase();
                                if (!q) return true;
                                return (
                                  String(p.name || '').toLowerCase().includes(q) ||
                                  String(p.code || '').toLowerCase().includes(q) ||
                                  String(p.barcode || '').toLowerCase().includes(q)
                                );
                              })
                              .slice(0, 25)
                              .map((cand) => (
                                <button
                                  key={cand.id}
                                  type="button"
                                  onClick={() => {
                                    onReplaceRowProduct(idx, cand);
                                    setReplacingRowIndex(null);
                                    setReplaceQuery('');
                                  }}
                                  className="w-full px-2.5 py-1.5 text-start hover:bg-blue-50 dark:hover:bg-[#172E56] flex items-center justify-between gap-2 cursor-pointer"
                                >
                                  <span className="font-bold text-slate-800 dark:text-white truncate">{cand.name}</span>
                                  <span className="text-[10px] font-mono text-slate-500 dark:text-[#97AECE] shrink-0">
                                    {cand.code}
                                  </span>
                                </button>
                              ))}
                          </div>
                        </div>
                      ) : (
                        <>
                          <span className="font-bold text-slate-900 dark:text-[#F3F7FC] truncate max-w-[180px]">
                            {row.productName}
                          </span>
                          {allowProductChange && onReplaceRowProduct && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setReplacingRowIndex(idx);
                                setReplaceQuery('');
                              }}
                              title={t('تغيير الصنف', 'Change product')}
                              className="p-0.5 rounded text-slate-400 hover:text-[#003589] dark:hover:text-[#85B8FF] hover:bg-blue-50 dark:hover:bg-[#16366B] cursor-pointer shrink-0"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                          )}
                        </>
                      )}
                      {row.barcode && (
                        <span className="text-[10px] font-mono text-slate-400 dark:text-[#849BBF] shrink-0">
                          ({row.barcode})
                        </span>
                      )}
                      {row.secondaryBadge && (
                        <span className="px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 text-[10px] font-bold shrink-0">
                          {row.secondaryBadge}
                        </span>
                      )}
                    </div>
                  </td>

                  {effectiveShowDetails && (
                    <td className={`${padCell} text-center whitespace-nowrap`}>
                      <span className="inline-block px-1.5 py-0.5 rounded bg-slate-100 dark:bg-[#132544] font-mono text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9]">
                        {resolvedCode || '—'}
                      </span>
                    </td>
                  )}

                  <td className={`${padCell} text-center whitespace-nowrap`}>
                    {allowUnitEdit && unitOptions.length > 0 ? (
                      <select
                        data-grid-col="unit"
                        value={row.unit}
                        onFocus={() => {
                          if (editingRowIndex !== idx) {
                            editSnapshotRef.current = { rowIndex: idx, row: { ...row } };
                            setEditingRowIndex(idx);
                          }
                        }}
                        onChange={(e) => handleUnitChange(idx, row, e.target.value)}
                        onKeyDown={(e) => handleCellKeyDown(idx, 'unit', false, e)}
                        aria-label={t('الوحدة', 'Unit')}
                        className={`w-full ${inputH} rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-1.5 font-bold text-slate-900 dark:text-[#DCE6F5] outline-hidden focus:border-[#003589]`}
                      >
                        {unitOptions.map((opt) => (
                          <option key={opt.name} value={opt.name}>
                            {t(opt.name)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="inline-block px-2 py-0.5 rounded bg-slate-100 dark:bg-[#172E56] font-bold text-slate-700 dark:text-[#DCE6F5]">
                        {t(row.unit)}
                      </span>
                    )}
                  </td>

                  {showStockColumn && (
                    <td className={`${padCell} text-center font-mono font-bold text-slate-700 dark:text-[#A9BCD9] whitespace-nowrap`}>
                      {formatQuantity(row.availableStock ?? 0)}
                    </td>
                  )}

                  <td className={`${padCell} text-center whitespace-nowrap`}>
                    {allowQtyEdit ? (
                      <div className="flex justify-center">
                        <QuantityInput
                          dataGridCol="qty"
                          value={row.quantity}
                          min={minQty}
                          max={row.maxQuantity}
                          allowDecimals
                          showSteppers={compact}
                          ariaLabel={qtyColumnLabel || t('الكمية', 'Quantity')}
                          inputClassName={`w-16 ${inputH} rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-1.5 text-center font-bold font-mono text-slate-900 dark:text-[#F3F7FC] outline-hidden focus:border-[#003589]`}
                          onFocus={() => {
                            if (editingRowIndex !== idx) {
                              editSnapshotRef.current = { rowIndex: idx, row: { ...row } };
                              setEditingRowIndex(idx);
                            }
                          }}
                          onChange={(nextQty) => {
                            const clamped =
                              row.maxQuantity !== undefined
                                ? Math.min(row.maxQuantity, Math.max(minQty, nextQty))
                                : Math.max(minQty, nextQty);
                            onUpdateRow(idx, {
                              quantity: clamped,
                              total: computeLineTotal(clamped, row.unitPrice, row.discount || 0),
                            });
                          }}
                          onKeyDown={(e) => handleCellKeyDown(idx, 'qty', isQtyLast, e)}
                        />
                      </div>
                    ) : (
                      <span className="font-mono font-bold">{formatQuantity(row.quantity)}</span>
                    )}
                  </td>

                  {effectiveShowPurchasePrice && (
                    <td className={`${padCell} text-center whitespace-nowrap`}>
                      {priceMode === 'purchase' && allowPriceEdit ? (
                        <input
                          type="number"
                          data-grid-col="price"
                          step="0.01"
                          min="0"
                          dir="ltr"
                          value={row.unitPrice}
                          onFocus={(e) => {
                            if (editingRowIndex !== idx) {
                              editSnapshotRef.current = { rowIndex: idx, row: { ...row } };
                              setEditingRowIndex(idx);
                            }
                            e.currentTarget.select();
                          }}
                          onChange={(e) => handlePriceInputChange(idx, row, e.target.value)}
                          onKeyDown={(e) => handleCellKeyDown(idx, 'price', isPriceLast, e)}
                          aria-label={t('سعر الشراء', 'Purchase Price')}
                          className={`w-20 ${inputH} rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-1.5 text-center font-mono font-bold text-slate-900 dark:text-[#F3F7FC] outline-hidden focus:border-[#003589]`}
                        />
                      ) : (
                        <span className="font-mono font-bold text-slate-700 dark:text-[#A9BCD9]">
                          {fmtMoney(priceMode === 'purchase' ? row.unitPrice : referencePurchasePrice)}
                        </span>
                      )}
                    </td>
                  )}

                  {effectiveShowSellingPrice && (
                    <td className={`${padCell} text-center whitespace-nowrap`}>
                      {priceMode === 'selling' && allowPriceEdit ? (
                        <input
                          type="number"
                          data-grid-col="price"
                          step="0.01"
                          min="0"
                          dir="ltr"
                          value={row.unitPrice}
                          onFocus={(e) => {
                            if (editingRowIndex !== idx) {
                              editSnapshotRef.current = { rowIndex: idx, row: { ...row } };
                              setEditingRowIndex(idx);
                            }
                            e.currentTarget.select();
                          }}
                          onChange={(e) => handlePriceInputChange(idx, row, e.target.value)}
                          onKeyDown={(e) => handleCellKeyDown(idx, 'price', isPriceLast, e)}
                          aria-label={t('سعر البيع', 'Selling Price')}
                          className={`w-20 ${inputH} rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-1.5 text-center font-mono font-bold text-slate-900 dark:text-[#F3F7FC] outline-hidden focus:border-[#003589]`}
                        />
                      ) : (
                        <span className="font-mono font-bold text-emerald-700 dark:text-emerald-300">
                          {fmtMoney(priceMode === 'selling' ? row.unitPrice : referenceSellingPrice)}
                        </span>
                      )}
                    </td>
                  )}

                  {showPriceColumns && priceMode !== 'none' && showDiscountColumn && (
                    <td className={`${padCell} text-center whitespace-nowrap`}>
                      {allowDiscountEdit ? (
                        <input
                          type="number"
                          data-grid-col="discount"
                          step="0.01"
                          min="0"
                          dir="ltr"
                          value={row.discount || 0}
                          onFocus={(e) => {
                            if (editingRowIndex !== idx) {
                              editSnapshotRef.current = { rowIndex: idx, row: { ...row } };
                              setEditingRowIndex(idx);
                            }
                            e.currentTarget.select();
                          }}
                          onChange={(e) => handleDiscountInputChange(idx, row, e.target.value)}
                          onKeyDown={(e) => handleCellKeyDown(idx, 'discount', isDiscountLast, e)}
                          aria-label={t('الخصم', 'Discount')}
                          className={`w-16 ${inputH} rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-1.5 text-center font-mono font-bold text-slate-900 dark:text-[#F3F7FC] outline-hidden focus:border-[#003589]`}
                        />
                      ) : (
                        <span className="font-mono font-bold">{fmtMoney(row.discount || 0)}</span>
                      )}
                    </td>
                  )}

                  {showPriceColumns && priceMode !== 'none' && (
                    <td className={`${padCell} text-center font-mono font-black text-[#011E58] dark:text-[#85B8FF] whitespace-nowrap`}>
                      {allowTotalEdit && allowPriceEdit ? (
                        <input
                          type="number"
                          data-grid-col="total"
                          step="0.01"
                          min="0"
                          dir="ltr"
                          value={roundCurrency(row.total)}
                          onFocus={(e) => {
                            if (editingRowIndex !== idx) {
                              editSnapshotRef.current = { rowIndex: idx, row: { ...row } };
                              setEditingRowIndex(idx);
                            }
                            e.currentTarget.select();
                          }}
                          onChange={(e) => handleTotalInputChange(idx, row, e.target.value)}
                          onKeyDown={(e) => handleCellKeyDown(idx, 'total', true, e)}
                          aria-label={t('الإجمالي', 'Total')}
                          className={`w-24 ${inputH} rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-1.5 text-center font-mono font-black text-[#011E58] dark:text-white outline-hidden focus:border-[#003589]`}
                        />
                      ) : (
                        <>
                          {fmtMoney(row.total)} <span className="text-[10px] font-bold">{t(currency)}</span>
                        </>
                      )}
                    </td>
                  )}

                  {showActionsCol && (
                    <td className={`${padCell} text-center whitespace-nowrap`}>
                      <div className="inline-flex items-center justify-center gap-1">
                        {onEditProductCard && row.productId && (
                          <button
                            type="button"
                            onClick={() => onEditProductCard(row, idx)}
                            title={t('تعديل بطاقة الصنف والصور', 'Edit product card & images')}
                            aria-label={t('تعديل بطاقة الصنف والصور', 'Edit product card & images')}
                            className="p-1 rounded border border-blue-200 dark:border-[#2A436E] bg-blue-50 dark:bg-[#16366B] text-[#003589] dark:text-[#85B8FF] hover:opacity-90 cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canDuplicate && onDuplicateRow && (
                          <button
                            type="button"
                            onClick={() => {
                              onDuplicateRow(idx);
                              onNotify?.(t('تم تكرار الصنف', 'Item duplicated'), 'info');
                            }}
                            title={t('تكرار الصنف', 'Duplicate item')}
                            aria-label={t('تكرار الصنف', 'Duplicate item')}
                            className="p-1 rounded border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#132544] text-slate-600 dark:text-[#A9BCD9] hover:text-[#003589] hover:border-[#003589] cursor-pointer"
                          >
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {canDelete && onDeleteRow && (
                          <button
                            type="button"
                            onClick={() => onDeleteRow(idx)}
                            title={t('حذف الصنف', 'Delete item')}
                            aria-label={t('حذف الصنف', 'Delete item')}
                            className="p-1 rounded border border-rose-200 dark:border-rose-900/60 bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 hover:bg-rose-100 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {canAddNew && onAddNewItem && (
        <div className="px-2 py-1 border-t border-slate-100 dark:border-[#1B2F52] bg-slate-50/70 dark:bg-[#0B172D] flex items-center justify-between text-[11px]">
          <span className="font-bold text-slate-500 dark:text-[#849BBF]">
            {t(`عدد الأصناف: ${rows.length}`, `Items count: ${rows.length}`)}
            {editingRowIndex !== null && (
              <span className="ms-2 text-[#003589] dark:text-[#85B8FF]">
                ({t('وضع التعديل النشط — Esc للإلغاء', 'Edit active — Esc to cancel')})
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={onAddNewItem}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-[#172E56] border border-[#DCE6F5] dark:border-[#2A436E] text-[#003589] dark:text-[#85B8FF] font-bold hover:bg-[#EEF3FA] cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>{t('إضافة صنف آخر', 'Add another item')}</span>
          </button>
        </div>
      )}

      {contextMenu &&
        menuRow &&
        typeof document !== 'undefined' &&
        ReactDOM.createPortal(
          <div
            data-escape-layer="true"
            dir={dir}
            style={{
              position: 'fixed',
              top: Math.min(contextMenu.y, typeof window !== 'undefined' ? window.innerHeight - 270 : contextMenu.y),
              left: Math.min(contextMenu.x, typeof window !== 'undefined' ? window.innerWidth - 210 : contextMenu.x),
              zIndex: 99999,
            }}
            onClick={(e) => e.stopPropagation()}
            className="min-w-[195px] rounded-lg border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] shadow-2xl py-1 text-xs font-bold"
          >
            <div className="px-3 py-1 border-b border-slate-100 dark:border-[#1B2F52] text-[10px] text-slate-500 dark:text-[#849BBF] truncate max-w-[205px]">
              {menuRow.productName}
            </div>

            <button
              type="button"
              onClick={() => {
                const idx = contextMenu.rowIndex;
                setContextMenu(null);
                enterRowEditMode(idx);
              }}
              className="w-full px-3 py-1.5 text-start flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-[#172E56] text-slate-800 dark:text-[#DCE6F5] cursor-pointer"
            >
              <Pencil className="w-3.5 h-3.5 text-[#003589] dark:text-[#85B8FF]" />
              <span>{t('تعديل الصنف', 'Edit item')}</span>
            </button>

            {canDelete && onDeleteRow && (
              <button
                type="button"
                onClick={() => {
                  const idx = contextMenu.rowIndex;
                  setContextMenu(null);
                  if (editingRowIndex === idx) commitRowEditMode();
                  onDeleteRow(idx);
                }}
                className="w-full px-3 py-1.5 text-start flex items-center gap-2 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-rose-600 dark:text-rose-300 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{t('حذف الصنف', 'Delete item')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const idx = contextMenu.rowIndex;
                setContextMenu(null);
                handleCopyRowData(idx);
              }}
              className="w-full px-3 py-1.5 text-start flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-[#172E56] text-slate-800 dark:text-[#DCE6F5] cursor-pointer"
            >
              <ClipboardCopy className="w-3.5 h-3.5 text-slate-600 dark:text-[#A9BCD9]" />
              <span>{t('نسخ بيانات الصنف', 'Copy item data')}</span>
            </button>

            {canDuplicate && onDuplicateRow && (
              <button
                type="button"
                onClick={() => {
                  const idx = contextMenu.rowIndex;
                  setContextMenu(null);
                  onDuplicateRow(idx);
                  onNotify?.(t('تم تكرار الصنف', 'Item duplicated'), 'info');
                }}
                className="w-full px-3 py-1.5 text-start flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-[#172E56] text-slate-800 dark:text-[#DCE6F5] cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5 text-blue-700 dark:text-[#85B8FF]" />
                <span>{t('تكرار الصنف', 'Duplicate item')}</span>
              </button>
            )}

            {canAddNew && onAddNewItem && (
              <button
                type="button"
                onClick={() => {
                  setContextMenu(null);
                  onAddNewItem();
                }}
                className="w-full px-3 py-1.5 text-start flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-[#172E56] text-slate-800 dark:text-[#DCE6F5] cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-700 dark:text-emerald-400" />
                <span>{t('إضافة صنف جديد', 'Add new item')}</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => {
                const idx = contextMenu.rowIndex;
                setContextMenu(null);
                handleOpenItemDetails(idx);
              }}
              className="w-full px-3 py-1.5 text-start flex items-center gap-2 hover:bg-slate-100 dark:hover:bg-[#172E56] text-slate-800 dark:text-[#DCE6F5] cursor-pointer"
            >
              <Eye className="w-3.5 h-3.5 text-indigo-700 dark:text-indigo-300" />
              <span>{t('عرض تفاصيل الصنف', 'View item details')}</span>
            </button>

            <div className="my-0.5 border-t border-slate-100 dark:border-[#1B2F52]" />

            <button
              type="button"
              onClick={() => {
                setContextMenu(null);
                if (editingRowIndex !== null) {
                  cancelRowEditMode();
                } else {
                  setFocusedRowIndex(null);
                }
              }}
              className="w-full px-3 py-1.5 text-start flex items-center gap-2 hover:bg-amber-50 dark:hover:bg-amber-950/30 text-amber-800 dark:text-amber-300 cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{t('إلغاء التعديل', 'Cancel edit')}</span>
            </button>
          </div>,
          document.body
        )}

      {detailsModalState &&
        typeof document !== 'undefined' &&
        ReactDOM.createPortal(
          <div
            data-escape-layer="true"
            dir={dir}
            className="fixed inset-0 z-[100000] bg-slate-900/55 flex items-center justify-center p-3"
            onClick={() => setDetailsModalState(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-lg border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#0E1C36] shadow-2xl overflow-hidden text-xs"
            >
              <div className="flex items-center justify-between px-3 py-2 bg-[#011E58] text-white">
                <h4 className="font-black truncate">{t('تفاصيل الصنف', 'Item Details')}</h4>
                <button
                  type="button"
                  onClick={() => setDetailsModalState(null)}
                  className="p-1 rounded hover:bg-white/15 cursor-pointer"
                  aria-label={t('إغلاق', 'Close')}
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 space-y-2.5">
                {(() => {
                  const { row, product } = detailsModalState;
                  const totalStock = product
                    ? Object.values(product.stockPerWarehouse || {}).reduce((acc, q) => acc + Number(q || 0), 0)
                    : row.availableStock ?? 0;
                  const modalThumb = resolveProductMediaUrl(product, cachedMediaMap);
                  const modalImgKey = `detail::${row.rowKey}::${modalThumb}`;
                  const showModalImg = Boolean(modalThumb) && !brokenImageKeys[modalImgKey];
                  return (
                    <>
                      <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-[#1B2F52]">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-11 h-11 rounded-md border border-slate-200 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] overflow-hidden flex items-center justify-center shrink-0">
                            {showModalImg ? (
                              <img
                                src={modalThumb}
                                alt={row.productName}
                                className="w-full h-full object-cover"
                                onError={() => {
                                  setBrokenImageKeys((prev) => (prev[modalImgKey] ? prev : { ...prev, [modalImgKey]: true }));
                                }}
                              />
                            ) : (
                              <Package className="w-5 h-5 text-slate-400 dark:text-[#849BBF]" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="font-black text-sm text-slate-900 dark:text-[#F3F7FC] truncate">{row.productName}</div>
                            <div className="text-[11px] font-mono text-slate-500 dark:text-[#97AECE]">
                              {(row.productCode || product?.code) ? `${t('الكود:', 'Code:')} ${row.productCode || product?.code}` : ''}{' '}
                              {(product?.barcode || row.barcode) ? `· #${product?.barcode || row.barcode}` : ''}
                            </div>
                          </div>
                        </div>
                        <span className="px-2 py-0.5 rounded bg-[#EEF3FA] dark:bg-[#172E56] text-[#011E58] dark:text-[#85B8FF] font-bold shrink-0">
                          {t(row.unit)}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div className="p-2 rounded bg-slate-50 dark:bg-[#12223E] border border-slate-200 dark:border-[#21375C]">
                          <span className="text-slate-500 block">{t('المجموعة / التصنيف', 'Group / Category')}</span>
                          <span className="font-bold text-slate-800 dark:text-[#DCE6F5]">
                            {[row.groupName || product?.groupName, row.categoryName || product?.category].filter(Boolean).join(' · ') || '—'}
                          </span>
                        </div>
                        <div className="p-2 rounded bg-slate-50 dark:bg-[#12223E] border border-slate-200 dark:border-[#21375C]">
                          <span className="text-slate-500 block">{t('إجمالي الرصيد المتاح', 'Total Available Stock')}</span>
                          <span className="font-mono font-black text-emerald-700 dark:text-emerald-300">
                            {formatQuantity(totalStock)} {t(product?.baseUnit || row.unit)}
                          </span>
                        </div>
                        {showPriceColumns && priceMode !== 'none' && (
                          <div className="p-2 rounded bg-slate-50 dark:bg-[#12223E] border border-slate-200 dark:border-[#21375C]">
                            <span className="text-slate-500 block">{t('سعر الوحدة بالسطر', 'Row Unit Price')}</span>
                            <span className="font-mono font-black text-[#011E58] dark:text-[#85B8FF]">
                              {fmtMoney(row.unitPrice)} {t(currency)}
                            </span>
                          </div>
                        )}
                        {!hideCostInfo && resolvedCanViewPurchasePrice && product && (
                          <div className="p-2 rounded bg-slate-50 dark:bg-[#12223E] border border-slate-200 dark:border-[#21375C]">
                            <span className="text-slate-500 block">{t('سعر الشراء الأساسي', 'Base Purchase Price')}</span>
                            <span className="font-mono font-black text-slate-800 dark:text-[#DCE6F5]">
                              {fmtMoney(product.purchasePrice || 0)} {t(currency)}
                            </span>
                          </div>
                        )}
                      </div>

                      {product && warehouses.length > 0 && (
                        <div className="rounded border border-slate-200 dark:border-[#21375C] overflow-hidden">
                          <div className="px-2.5 py-1 bg-[#EEF3FA] dark:bg-[#172E56] font-bold text-[#011E58] dark:text-[#DCE6F5] text-[11px]">
                            {t('الرصيد بالمستودعات', 'Warehouse Stock Breakdown')}
                          </div>
                          <div className="divide-y divide-slate-100 dark:divide-[#1B2F52] max-h-32 overflow-y-auto">
                            {warehouses.map((w) => {
                              const q = Number(product.stockPerWarehouse?.[w.id] || 0);
                              return (
                                <div key={w.id} className="px-2.5 py-1 flex items-center justify-between text-[11px]">
                                  <span className="font-bold text-slate-700 dark:text-[#DCE6F5]">{t(w.name)}</span>
                                  <span className="font-mono font-bold text-slate-900 dark:text-[#F3F7FC]">
                                    {formatQuantity(q)} {t(product.baseUnit)}
                                  </span>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
