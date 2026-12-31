import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FileText,
  SlidersHorizontal,
  Users,
  Plus,
  Copy,
  Trash2,
  Eye,
  EyeOff,
  Undo2,
  Redo2,
  RotateCcw,
  GripVertical,
  Type,
  Square,
  Minus as DividerIcon,
  Image as ImageIcon,
  Database,
  ChevronRight,
  ChevronLeft,
} from 'lucide-react';
import { usePreferences } from '../../../context/PreferencesContext';
import {
  DEFAULT_CUSTOMER_PRINT_SETTINGS,
  DEFAULT_REP_PRINT_SETTINGS,
  INVOICE_DESIGNER_DATA_SOURCES,
  INVOICE_DESIGNER_FONT_FAMILIES,
  INVOICE_DESIGNER_PLACEMENTS,
  type DualPrintFormat,
  type InvoiceCopyPrintSettings,
  type InvoiceDesignerDataSource,
  type InvoiceDesignerBindableDataSource,
  type InvoiceDesignerElement,
  type InvoiceDesignerPlacement,
  type InvoiceLayoutSection,
} from '../../../utils/dualInvoicePrint';

export interface DualInvoiceLayoutSettingsPanelProps {
  repValue: InvoiceCopyPrintSettings;
  customerValue: InvoiceCopyPrintSettings;
  resetSignal?: number;
  activeRole?: 'rep' | 'customer';
  onActiveRoleChange?: (role: 'rep' | 'customer') => void;
  activeFormat?: DualPrintFormat;
  onActiveFormatChange?: (format: DualPrintFormat) => void;
  onDraftChange: (payload: {
    rep: InvoiceCopyPrintSettings | null;
    customer: InvoiceCopyPrintSettings | null;
    errors: Record<string, string>;
    isDirty: boolean;
  }) => void;
}

interface CopyDraftStrings {
  marginTopMm: string;
  marginBottomMm: string;
  marginRightMm: string;
  marginLeftMm: string;
  fontFamily: string;
  headerFontSizePx: string;
  metaFontSizePx: string;
  fontSizePx: string;
  totalsFontSizePx: string;
  rowHeightPx: string;
  lineHeight: string;
  columnGapPx: string;
  spacingPx: string;
  tableToTotalsSpacingPx: string;
  logoSizePx: string;
  columnWidthsPct: string[];
  columnOrder: number[];
  columnLabels: string[];
  hiddenColumns: number[];
  textAlign: 'right' | 'center' | 'left';
  numberAlign: 'right' | 'center' | 'left';
  wrapText: boolean;
  showTotalPieces: boolean;
  showLastThreePrices: boolean;
  customElements: InvoiceDesignerElement[];
  sectionOffsets: Partial<Record<InvoiceLayoutSection, { x: number; y: number }>>;
  hiddenFields: InvoiceDesignerBindableDataSource[];
  paperLayouts?: InvoiceCopyPrintSettings['paperLayouts'];
}

const defaultOrder = (len: number) => Array.from({ length: len }, (_, i) => i);

const toCopyDraft = (cfg: InvoiceCopyPrintSettings): CopyDraftStrings => ({
  marginTopMm: String(cfg.marginTopMm),
  marginBottomMm: String(cfg.marginBottomMm),
  marginRightMm: String(cfg.marginRightMm),
  marginLeftMm: String(cfg.marginLeftMm),
  fontFamily: cfg.fontFamily || INVOICE_DESIGNER_FONT_FAMILIES[0].value,
  headerFontSizePx: String(cfg.headerFontSizePx),
  metaFontSizePx: String(cfg.metaFontSizePx),
  fontSizePx: String(cfg.fontSizePx),
  totalsFontSizePx: String(cfg.totalsFontSizePx),
  rowHeightPx: String(cfg.rowHeightPx),
  lineHeight: String(cfg.lineHeight),
  columnGapPx: String(cfg.columnGapPx),
  spacingPx: String(cfg.spacingPx),
  tableToTotalsSpacingPx: String(cfg.tableToTotalsSpacingPx),
  logoSizePx: String(cfg.logoSizePx),
  columnWidthsPct: cfg.columnWidthsPct.map((w) => String(Math.round(w * 10) / 10)),
  columnOrder:
    Array.isArray(cfg.columnOrder) && cfg.columnOrder.length === cfg.columnWidthsPct.length
      ? [...cfg.columnOrder]
      : defaultOrder(cfg.columnWidthsPct.length),
  columnLabels: Array.isArray(cfg.columnLabels) && cfg.columnLabels.length === cfg.columnWidthsPct.length ? [...cfg.columnLabels] : Array(cfg.columnWidthsPct.length).fill(''),
  hiddenColumns: Array.isArray(cfg.hiddenColumns) ? [...cfg.hiddenColumns] : [],
  textAlign: cfg.textAlign,
  numberAlign: cfg.numberAlign,
  wrapText: cfg.wrapText,
  showTotalPieces: cfg.showTotalPieces !== false,
  showLastThreePrices: cfg.showLastThreePrices === true,
  customElements: Array.isArray(cfg.customElements) ? cfg.customElements.map((el) => ({ ...el })) : [],
  sectionOffsets: cfg.sectionOffsets ? { ...cfg.sectionOffsets } : {},
  hiddenFields: Array.isArray(cfg.hiddenFields) ? [...cfg.hiddenFields] : [],
  paperLayouts: cfg.paperLayouts ? { ...cfg.paperLayouts } : undefined,
});

const parseStrict = (raw: string): number | null => {
  const cleaned = raw.trim().replace(',', '.');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

/**
 * Independent Rep (7 cols) & Customer (4 cols) Dual Invoice print layout editor.
 * Lives EXCLUSIVELY inside «المنشأة والطباعة» (`SettingsView` general tab).
 * Uses pure string Draft State — zero clamping or snapping back while typing.
 */
export const DualInvoiceLayoutSettingsPanel: React.FC<DualInvoiceLayoutSettingsPanelProps> = ({
  repValue,
  customerValue,
  resetSignal = 0,
  activeRole: controlledRole,
  onActiveRoleChange,
  activeFormat: controlledFormat,
  onActiveFormatChange,
  onDraftChange,
}) => {
  const { t, language } = usePreferences();
  const isEn = language === 'en';
  const [internalRole, setInternalRole] = useState<'rep' | 'customer'>('rep');
  const activeRole = controlledRole ?? internalRole;
  const setActiveRole = (role: 'rep' | 'customer') => {
    setInternalRole(role);
    onActiveRoleChange?.(role);
  };
  const [designScope, setDesignScope] = useState<'base' | DualPrintFormat>('base');

  const [repDraft, setRepDraft] = useState<CopyDraftStrings>(() => toCopyDraft(repValue));
  const [customerDraft, setCustomerDraft] = useState<CopyDraftStrings>(() => toCopyDraft(customerValue));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [past, setPast] = useState<Array<{ rep: CopyDraftStrings; customer: CopyDraftStrings }>>([]);
  const [future, setFuture] = useState<Array<{ rep: CopyDraftStrings; customer: CopyDraftStrings }>>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);
  const [canvasDrag, setCanvasDrag] = useState<{ id: string; mode: 'move' | 'resize'; startX: number; startY: number; offsetX: number; offsetY: number; deltaX: number; deltaY: number; startWidthPct?: number; startHeightPx?: number } | null>(null);

  const lastResetRef = useRef<number>(resetSignal);
  const lastSigRef = useRef<string>(JSON.stringify({ repValue, customerValue }));
  const dirtyRef = useRef<boolean>(false);

  const validateCopy = useCallback(
    (d: CopyDraftStrings, role: 'rep' | 'customer'): { parsed: InvoiceCopyPrintSettings | null; errs: Record<string, string> } => {
      const errs: Record<string, string> = {};
      const prefix = `${role}.`;
      const checkRange = (key: keyof CopyDraftStrings, min: number, max: number, labelAr: string, labelEn: string): number | null => {
        const val = parseStrict(String(d[key]));
        if (val === null || val < min || val > max) {
          errs[`${prefix}${key}`] = t(
            `${labelAr}: أدخل رقماً بين ${min} و ${max}.`,
            `${labelEn}: enter a number between ${min} and ${max}.`
          );
          return null;
        }
        return val;
      };

      const marginTopMm = checkRange('marginTopMm', 0, 40, 'هامش أعلى', 'Top margin');
      const marginBottomMm = checkRange('marginBottomMm', 0, 40, 'هامش أسفل', 'Bottom margin');
      const marginRightMm = checkRange('marginRightMm', 0, 40, 'هامش يمين', 'Right margin');
      const marginLeftMm = checkRange('marginLeftMm', 0, 40, 'هامش يسار', 'Left margin');
      const headerFontSizePx = checkRange('headerFontSizePx', 9, 30, 'خط العنوان', 'Header font');
      const metaFontSizePx = checkRange('metaFontSizePx', 6, 20, 'خط البيانات', 'Metadata font');
      const fontSizePx = checkRange('fontSizePx', 6, 20, 'خط الجدول', 'Table font');
      const totalsFontSizePx = checkRange('totalsFontSizePx', 7, 24, 'خط الإجماليات', 'Totals font');
      const rowHeightPx = checkRange('rowHeightPx', 14, 56, 'ارتفاع الصف', 'Row height');
      const lineHeight = checkRange('lineHeight', 1.0, 2.4, 'ارتفاع السطر', 'Line height');
      const columnGapPx = checkRange('columnGapPx', 0, 20, 'المسافة بين الأعمدة', 'Column gap');
      const spacingPx = checkRange('spacingPx', 0, 32, 'مسافة العنوان للجدول', 'Header-to-table gap');
      const tableToTotalsSpacingPx = checkRange('tableToTotalsSpacingPx', 0, 36, 'مسافة الجدول للإجماليات', 'Table-to-totals gap');
      const logoSizePx = checkRange('logoSizePx', 16, 110, 'حجم الشعار', 'Logo size');

      const parsedCols: number[] = [];
      for (let i = 0; i < d.columnWidthsPct.length; i++) {
        const w = parseStrict(d.columnWidthsPct[i]);
        if (w === null || w < 3 || w > 70) {
          errs[`${prefix}col.${i}`] = t('بين 3% و 70%', '3% - 70%');
        } else {
          parsedCols.push(w);
        }
      }

      if (Object.keys(errs).length > 0) {
        return { parsed: null, errs };
      }

      const colSum = parsedCols.reduce((a, b) => a + b, 0) || 100;
      const normalizedCols = parsedCols.map((w) => Math.round((w / colSum) * 1000) / 10);

      return {
        parsed: {
          marginTopMm: marginTopMm!,
          marginBottomMm: marginBottomMm!,
          marginRightMm: marginRightMm!,
          marginLeftMm: marginLeftMm!,
          fontFamily: d.fontFamily,
          headerFontSizePx: headerFontSizePx!,
          metaFontSizePx: metaFontSizePx!,
          fontSizePx: fontSizePx!,
          totalsFontSizePx: totalsFontSizePx!,
          rowHeightPx: rowHeightPx!,
          lineHeight: lineHeight!,
          columnGapPx: columnGapPx!,
          spacingPx: spacingPx!,
          tableToTotalsSpacingPx: tableToTotalsSpacingPx!,
          logoSizePx: logoSizePx!,
          columnWidthsPct: normalizedCols,
          columnOrder: d.columnOrder,
          columnLabels: d.columnLabels.map((label) => String(label || '').trim().slice(0, 40)),
          hiddenColumns: d.hiddenColumns,
          textAlign: d.textAlign,
          numberAlign: d.numberAlign,
          wrapText: d.wrapText,
          showTotalPieces: d.showTotalPieces,
          showLastThreePrices: role === 'rep' ? d.showLastThreePrices : false,
          hiddenFields: d.hiddenFields,
          customElements: d.customElements,
          sectionOffsets: d.sectionOffsets,
          paperLayouts: d.paperLayouts,
        },
        errs: {},
      };
    },
    [t]
  );

  // Sync from external value ONLY when explicitly reset OR when user is not editing
  useEffect(() => {
    const sig = JSON.stringify({ repValue, customerValue });
    const isExplicitReset = resetSignal !== lastResetRef.current;
    if (isExplicitReset || (!dirtyRef.current && sig !== lastSigRef.current)) {
      lastResetRef.current = resetSignal;
      lastSigRef.current = sig;
      dirtyRef.current = false;
      const nextRep = toCopyDraft(repValue);
      const nextCust = toCopyDraft(customerValue);
      setRepDraft(nextRep);
      setCustomerDraft(nextCust);
      const rRes = validateCopy(nextRep, 'rep');
      const cRes = validateCopy(nextCust, 'customer');
      const mergedErrs = { ...rRes.errs, ...cRes.errs };
      setErrors(mergedErrs);
      onDraftChange({ rep: rRes.parsed, customer: cRes.parsed, errors: mergedErrs, isDirty: false });
    }
  }, [repValue, customerValue, resetSignal, validateCopy, onDraftChange]);

  const emitBoth = (nextRep: CopyDraftStrings, nextCust: CopyDraftStrings, recordHistory = true) => {
    if (recordHistory) {
      setPast((prev) => [...prev.slice(-24), { rep: repDraft, customer: customerDraft }]);
      setFuture([]);
    }
    dirtyRef.current = true;
    setRepDraft(nextRep);
    setCustomerDraft(nextCust);
    const rRes = validateCopy(nextRep, 'rep');
    const cRes = validateCopy(nextCust, 'customer');
    const mergedErrs = { ...rRes.errs, ...cRes.errs };
    setErrors(mergedErrs);
    onDraftChange({ rep: rRes.parsed, customer: cRes.parsed, errors: mergedErrs, isDirty: true });
  };

  const handleUndo = () => {
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [{ rep: repDraft, customer: customerDraft }, ...f.slice(0, 24)]);
    emitBoth(prev.rep, prev.customer, false);
  };

  const handleRedo = () => {
    if (future.length === 0) return;
    const next = future[0];
    setFuture((f) => f.slice(1));
    setPast((p) => [...p.slice(-24), { rep: repDraft, customer: customerDraft }]);
    emitBoth(next.rep, next.customer, false);
  };

  const handleResetActive = () => {
    const def = toCopyDraft(activeRole === 'rep' ? DEFAULT_REP_PRINT_SETTINGS : DEFAULT_CUSTOMER_PRINT_SETTINGS);
    if (activeRole === 'rep') emitBoth(def, customerDraft);
    else emitBoth(repDraft, def);
  };

  const activeDraft = activeRole === 'rep' ? repDraft : customerDraft;

  const updateActive = (patch: Partial<CopyDraftStrings>) => {
    if (activeRole === 'rep') {
      emitBoth({ ...repDraft, ...patch }, customerDraft);
    } else {
      emitBoth(repDraft, { ...customerDraft, ...patch });
    }
  };

  const handleSavePaperOverride = () => {
    if (designScope === 'base') return;
    const roleParsed = validateCopy(activeDraft, activeRole).parsed;
    if (!roleParsed) return;
    const copyWithoutPaper: Omit<InvoiceCopyPrintSettings, 'paperLayouts'> = { ...roleParsed };
    delete (copyWithoutPaper as Partial<InvoiceCopyPrintSettings>).paperLayouts;
    updateActive({
      paperLayouts: {
        ...(activeDraft.paperLayouts || {}),
        [designScope]: copyWithoutPaper,
      },
    });
  };

  const handleClearPaperOverride = (fmt: DualPrintFormat) => {
    const nextMap = { ...(activeDraft.paperLayouts || {}) };
    delete nextMap[fmt];
    updateActive({ paperLayouts: Object.keys(nextMap).length > 0 ? nextMap : undefined });
  };

  const handleSelectDesignScope = (scope: 'base' | DualPrintFormat) => {
    setDesignScope(scope);
    if (scope !== 'base') {
      onActiveFormatChange?.(scope);
      const override = activeDraft.paperLayouts?.[scope];
      if (override) {
        updateActive(toCopyDraft({
          ...(validateCopy(activeDraft, activeRole).parsed ||
            (activeRole === 'rep' ? DEFAULT_REP_PRINT_SETTINGS : DEFAULT_CUSTOMER_PRINT_SETTINGS)),
          ...override,
          paperLayouts: activeDraft.paperLayouts,
        }));
      }
    }
  };

  const addDesignerElement = (type: InvoiceDesignerElement['type']) => {
    const newEl: InvoiceDesignerElement = {
      id: `el_${Date.now()}_${Math.floor(Math.random() * 999)}`,
      type,
      label: type === 'field' ? t('اسم العميل', 'Customer Name') : undefined,
      text: type === 'text' ? t('نص مخصص للفاتورة', 'Custom invoice text') : type === 'box' ? t('ملاحظة هامة للعميل', 'Important customer note') : '',
      imageUrl: '',
      dataSource: type === 'field' ? 'customerName' : 'none',
      placement: type === 'field' ? 'meta' : 'after_table',
      align: 'center',
      fontFamily: INVOICE_DESIGNER_FONT_FAMILIES[0].value,
      fontSizePx: 10,
      bold: type === 'box' || type === 'field',
      color: '#0B224C',
      bgColor: type === 'box' ? '#f8fafc' : undefined,
      borderWidthPx: type === 'box' ? 1 : 0,
      paddingPx: type === 'box' ? 5 : 2,
      marginTopPx: 6,
      marginBottomPx: 0,
      offsetXPx: 0,
      offsetYPx: 0,
      widthPct: type === 'image' ? 40 : 100,
      heightPx: type === 'divider' ? 1 : type === 'image' ? 48 : 24,
      visible: true,
    };
    updateActive({ customElements: [...activeDraft.customElements, newEl] });
  };

  const toggleHiddenField = (field: InvoiceDesignerBindableDataSource, hidden: boolean) => {
    const current = activeDraft.hiddenFields || [];
    updateActive({ hiddenFields: hidden ? Array.from(new Set([...current, field])) : current.filter((key) => key !== field) });
  };

  const updateSectionOffset = (section: InvoiceLayoutSection, x: number, y: number) => {
    updateActive({ sectionOffsets: { ...(activeDraft.sectionOffsets || {}), [section]: { x: Math.max(-120, Math.min(120, x)), y: Math.max(-180, Math.min(180, y)) } } });
  };

  const updateDesignerElement = (id: string, patch: Partial<InvoiceDesignerElement>) => {
    updateActive({
      customElements: activeDraft.customElements.map((el) => (el.id === id ? { ...el, ...patch } : el)),
    });
  };

  const duplicateDesignerElement = (id: string) => {
    const src = activeDraft.customElements.find((e) => e.id === id);
    if (!src) return;
    const copy: InvoiceDesignerElement = { ...src, id: `el_${Date.now()}_${Math.floor(Math.random() * 999)}` };
    const idx = activeDraft.customElements.findIndex((e) => e.id === id);
    const next = [...activeDraft.customElements];
    next.splice(idx + 1, 0, copy);
    updateActive({ customElements: next });
  };

  const deleteDesignerElement = (id: string) => {
    updateActive({ customElements: activeDraft.customElements.filter((e) => e.id !== id) });
  };

  const reorderDesignerElements = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
    const next = [...activeDraft.customElements];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    updateActive({ customElements: next });
  };

  const updateColumnWidth = (idx: number, rawVal: string) => {
    const nextCols = [...activeDraft.columnWidthsPct];
    nextCols[idx] = rawVal;
    updateActive({ columnWidthsPct: nextCols });
  };

  const moveColumnOrder = (orderPos: number, delta: -1 | 1) => {
    const nextPos = orderPos + delta;
    if (nextPos < 0 || nextPos >= activeDraft.columnOrder.length) return;
    const nextOrder = [...activeDraft.columnOrder];
    const tmp = nextOrder[orderPos];
    nextOrder[orderPos] = nextOrder[nextPos];
    nextOrder[nextPos] = tmp;
    updateActive({ columnOrder: nextOrder });
  };

  const toggleColumnVisibility = (colIdx: number) => {
    const isHidden = activeDraft.hiddenColumns.includes(colIdx);
    if (isHidden) {
      updateActive({ hiddenColumns: activeDraft.hiddenColumns.filter((i) => i !== colIdx) });
    } else {
      // Keep at least 1 column visible
      if (activeDraft.hiddenColumns.length >= activeDraft.columnOrder.length - 1) return;
      updateActive({ hiddenColumns: [...activeDraft.hiddenColumns, colIdx] });
    }
  };

  const columnLabels =
    activeRole === 'customer'
      ? [
          t('المجموعة', 'Group'),
          t('إجمالي الكمية', 'Total Qty'),
          t('الوحدة', 'Unit'),
          t('إجمالي القيمة', 'Total Value'),
        ]
      : [
          t('م', '#'),
          t('الصنف', 'Item'),
          t('النوع/النكهة', 'Type/Flavor'),
          t('الكمية', 'Qty'),
          t('الوحدة', 'Unit'),
          t('سعر الوحدة', 'Unit Price'),
          t('الإجمالي', 'Total'),
        ];

  const colSumRaw = activeDraft.columnWidthsPct.reduce((acc, s) => acc + (parseStrict(s) ?? 0), 0);
  const colSumDisplay = Math.round(colSumRaw * 10) / 10;

  const fieldError = (key: string) => errors[`${activeRole}.${key}`];
  const numInputClass = (key: string) =>
    `h-8 rounded-md border bg-white dark:bg-[#081326] px-2 font-mono text-xs ${
      fieldError(key) ? 'border-rose-500 ring-1 ring-rose-300' : 'border-slate-300 dark:border-[#2A436E]'
    }`;

  return (
    <div
      data-testid="dual-invoice-layout-settings-panel"
      className="bg-slate-50 dark:bg-[#0B162C] border border-slate-200 dark:border-[#21375C] rounded-lg p-3 space-y-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-[#21375C] pb-2">
        <div className="flex items-center gap-2">
          <SlidersHorizontal className="w-4 h-4 text-[#001868] dark:text-[#85B8FF] shrink-0" />
          <div>
            <h4 className="text-xs sm:text-sm font-black text-slate-900 dark:text-[#F3F7FC]">
              {t(
                'تنسيق الفاتورتين: الهوامش والخطوط والصفوف والأعمدة (مستقلة لكل نسخة)',
                'Dual Invoice Layout: Margins, Fonts, Rows & Columns (Independent Per Copy)'
              )}
            </h4>
            <p className="text-[10.5px] text-slate-500 dark:text-[#97AECE]">
              {t(
                'المكان الوحيد في النظام — تُطبق تلقائياً على المعاينة الحية والطباعة وتصدير PDF/HTML.',
                'Single source of truth — applied identically to live preview, printing, and PDF/HTML exports.'
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1 bg-white dark:bg-[#132544] p-0.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
            <button
              type="button"
              onClick={handleUndo}
              disabled={past.length === 0}
              title={t('تراجع', 'Undo')}
              className="h-7 px-2 rounded-md text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleRedo}
              disabled={future.length === 0}
              title={t('إعادة', 'Redo')}
              className="h-7 px-2 rounded-md text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
            >
              <Redo2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleResetActive}
              title={t('إعادة الضبط للافتراضي', 'Reset to default')}
              className="h-7 px-2 rounded-md text-amber-700 hover:bg-amber-50 inline-flex items-center gap-1 text-[11px] font-bold cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{t('افتراضي', 'Reset')}</span>
            </button>
          </div>
          <div className="flex items-center gap-1 bg-white dark:bg-[#132544] p-0.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
            <button
              type="button"
              onClick={() => setActiveRole('rep')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-bold cursor-pointer transition-colors ${
                activeRole === 'rep'
                  ? 'bg-[#0B224C] text-[#E8B838]'
                  : 'text-slate-700 dark:text-[#CBD9EE] hover:bg-slate-100'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{t('فاتورة المندوب (7 أعمدة)', 'Rep Copy (7 cols)')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveRole('customer')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-bold cursor-pointer transition-colors ${
                activeRole === 'customer'
                  ? 'bg-[#0B224C] text-[#E8B838]'
                  : 'text-slate-700 dark:text-[#CBD9EE] hover:bg-slate-100'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>{t('فاتورة العميل (4 أعمدة)', 'Customer Copy (4 cols)')}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Per-Paper-Size Design Scope Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#132544] px-2.5 py-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-black text-[11px] text-slate-700 dark:text-[#CBD9EE]">
            {t('تخصيص حسب مقاس الورق:', 'Design Scope by Paper Size:')}
          </span>
          {(
            [
              ['base', t('أساسي (مشترك)', 'Base (All)')],
              ['thermal80', '80mm'],
              ['thermal58', '58mm'],
              ['a4', 'A4'],
            ] as const
          ).map(([scope, label]) => {
            const hasOverride = scope !== 'base' && Boolean(activeDraft.paperLayouts?.[scope]);
            const isActive = designScope === scope || (scope === controlledFormat && designScope === scope);
            return (
              <button
                key={scope}
                type="button"
                onClick={() => handleSelectDesignScope(scope)}
                className={`px-2 py-1 rounded text-[11px] font-bold border cursor-pointer transition-colors ${
                  isActive
                    ? 'bg-[#001868] text-white border-[#001868]'
                    : 'bg-slate-50 dark:bg-[#081326] text-slate-700 dark:text-[#CBD9EE] border-slate-300 dark:border-[#2A436E] hover:bg-slate-100'
                }`}
              >
                {label}
                {hasOverride ? ' ★' : ''}
              </button>
            );
          })}
        </div>
        {designScope !== 'base' && (
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleSavePaperOverride}
              className="px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[10.5px] font-bold cursor-pointer"
            >
              {t(`تثبيت التصميم لمقاس ${designScope.toUpperCase()}`, `Apply to ${designScope.toUpperCase()}`)}
            </button>
            {activeDraft.paperLayouts?.[designScope] && (
              <button
                type="button"
                onClick={() => handleClearPaperOverride(designScope)}
                className="px-2 py-1 rounded border border-rose-300 text-rose-700 hover:bg-rose-50 text-[10.5px] font-bold cursor-pointer"
              >
                {t('إلغاء التخصيص', 'Clear Override')}
              </button>
            )}
          </div>
        )}
      </div>

      {/* Margins (4) */}
      <div>
        <div className="text-[11px] font-black text-slate-700 dark:text-[#CBD9EE] mb-1">
          {t('الهوامش (مم):', 'Margins (mm):')}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(
            [
              ['marginTopMm', t('هامش أعلى', 'Top Margin')],
              ['marginBottomMm', t('هامش أسفل', 'Bottom Margin')],
              ['marginRightMm', t('هامش يمين', 'Right Margin')],
              ['marginLeftMm', t('هامش يسار', 'Left Margin')],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex flex-col gap-0.5 font-bold text-slate-700 dark:text-[#CBD9EE]">
              <span>{label}</span>
              <input
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={activeDraft[key]}
                onChange={(e) => updateActive({ [key]: e.target.value } as Partial<CopyDraftStrings>)}
                className={numInputClass(key)}
              />
              {fieldError(key) && <span className="text-[10px] text-rose-600">{fieldError(key)}</span>}
            </label>
          ))}
        </div>
      </div>

      {/* Font Sizes (4) + Logo */}
      <div>
        <div className="text-[11px] font-black text-slate-700 dark:text-[#CBD9EE] mb-1">
          {t('أحجام الخطوط والشعار (px):', 'Font & Logo Sizes (px):')}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {(
            [
              ['headerFontSizePx', t('خط العنوان', 'Header Font')],
              ['metaFontSizePx', t('خط البيانات', 'Data Font')],
              ['fontSizePx', t('خط الجدول', 'Table Font')],
              ['totalsFontSizePx', t('خط الإجماليات', 'Totals Font')],
              ['logoSizePx', t('حجم الشعار', 'Logo Size')],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex flex-col gap-0.5 font-bold text-slate-700 dark:text-[#CBD9EE]">
              <span>{label}</span>
              <input
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={activeDraft[key]}
                onChange={(e) => updateActive({ [key]: e.target.value } as Partial<CopyDraftStrings>)}
                className={numInputClass(key)}
              />
              {fieldError(key) && <span className="text-[10px] text-rose-600">{fieldError(key)}</span>}
            </label>
          ))}
        </div>
      </div>

      {/* Rows & Spacing (5) */}
      <div>
        <div className="text-[11px] font-black text-slate-700 dark:text-[#CBD9EE] mb-1">
          {t('الصفوف والسطور والمسافات:', 'Rows, Line Height & Spacing:')}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {(
            [
              ['rowHeightPx', t('ارتفاع الصف (px)', 'Row Height (px)')],
              ['lineHeight', t('ارتفاع السطر (1–2.4)', 'Line Height')],
              ['columnGapPx', t('المسافة بين الأعمدة (px)', 'Column Gap (px)')],
              ['spacingPx', t('العنوان → الجدول (px)', 'Header → Table (px)')],
              ['tableToTotalsSpacingPx', t('الجدول → الإجماليات (px)', 'Table → Totals (px)')],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex flex-col gap-0.5 font-bold text-slate-700 dark:text-[#CBD9EE]">
              <span>{label}</span>
              <input
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={activeDraft[key]}
                onChange={(e) => updateActive({ [key]: e.target.value } as Partial<CopyDraftStrings>)}
                className={numInputClass(key)}
              />
              {fieldError(key) && <span className="text-[10px] text-rose-600">{fieldError(key)}</span>}
            </label>
          ))}
        </div>
      </div>

      {/* Alignment, Font Family, Wrap & Display Options */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 items-end">
        <label className="flex flex-col gap-0.5 font-bold text-slate-700 dark:text-[#CBD9EE]">
          <span>{t('نوع الخط', 'Font Family')}</span>
          <select
            value={activeDraft.fontFamily}
            onChange={(e) => updateActive({ fontFamily: e.target.value })}
            className="h-8 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-2 font-bold"
          >
            {INVOICE_DESIGNER_FONT_FAMILIES.map((f) => (
              <option key={f.value} value={f.value}>{isEn ? f.labelEn : f.labelAr}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-0.5 font-bold text-slate-700 dark:text-[#CBD9EE]">
          <span>{t('محاذاة النص', 'Text Align')}</span>
          <select
            value={activeDraft.textAlign}
            onChange={(e) => updateActive({ textAlign: e.target.value as 'right' | 'center' | 'left' })}
            className="h-8 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-2 font-bold"
          >
            <option value="right">{t('يمين', 'Right')}</option>
            <option value="center">{t('وسط', 'Center')}</option>
            <option value="left">{t('يسار', 'Left')}</option>
          </select>
        </label>
        <label className="flex flex-col gap-0.5 font-bold text-slate-700 dark:text-[#CBD9EE]">
          <span>{t('محاذاة الأرقام', 'Number Align')}</span>
          <select
            value={activeDraft.numberAlign}
            onChange={(e) => updateActive({ numberAlign: e.target.value as 'right' | 'center' | 'left' })}
            className="h-8 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] px-2 font-bold"
          >
            <option value="right">{t('يمين', 'Right')}</option>
            <option value="center">{t('وسط', 'Center')}</option>
            <option value="left">{t('يسار', 'Left')}</option>
          </select>
        </label>
        <label className="inline-flex items-center gap-2 h-8 px-2.5 rounded-md border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#132544] font-bold text-slate-800 dark:text-[#DCE6F5] cursor-pointer">
          <input
            type="checkbox"
            checked={activeDraft.wrapText}
            onChange={(e) => updateActive({ wrapText: e.target.checked })}
            className="rounded border-slate-300"
          />
          <span>{t('التفاف النص داخل الخلية', 'Wrap cell text')}</span>
        </label>
      </div>

      {/* Mandatory Total Pieces & Optional Last 3 Prices */}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-2 h-8 px-2.5 rounded-md border border-blue-200 dark:border-[#2A436E] bg-blue-50/70 dark:bg-[#132544] font-bold text-[#011E58] dark:text-[#85B8FF] cursor-pointer">
          <input
            type="checkbox"
            checked={activeDraft.showTotalPieces}
            onChange={(e) => updateActive({ showTotalPieces: e.target.checked })}
            className="rounded border-slate-300"
          />
          <span>{t('إظهار إجمالي عدد القطع في الفاتورة والطباعة', 'Show Total Pieces Count in Invoice & Print')}</span>
        </label>

      </div>

      {/* Repeating Table Column Order, Visibility & Widths */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-slate-700 dark:text-[#CBD9EE]">
          <span>
            {activeRole === 'customer'
              ? t('أعمدة فاتورة العميل (الترتيب / الإظهار / العرض %)', 'Customer Table Columns (Order / Visibility / Width %)')
              : t('أعمدة فاتورة المندوب (الترتيب / الإظهار / العرض %)', 'Rep Table Columns (Order / Visibility / Width %)')}
          </span>
          <span
            className={`text-[10.5px] font-mono ${
              Math.abs(colSumDisplay - 100) <= 1 ? 'text-emerald-700' : 'text-amber-700'
            }`}
          >
            {t('المجموع:', 'Sum:')} {colSumDisplay}%
            {Math.abs(colSumDisplay - 100) > 1 ? t(' (سيُوزّع تناسبياً عند الحفظ)', ' (scaled proportionally on save)') : ''}
          </span>
        </div>
        <div className={`grid grid-cols-2 ${activeRole === 'customer' ? 'sm:grid-cols-4' : 'sm:grid-cols-4 lg:grid-cols-7'} gap-2`}>
          {activeDraft.columnOrder.map((colIdx, orderPos) => {
            const label = columnLabels[colIdx] || `#${colIdx + 1}`;
            const isHidden = activeDraft.hiddenColumns.includes(colIdx);
            const err = errors[`${activeRole}.col.${colIdx}`];
            return (
              <div
                key={colIdx}
                className={`flex flex-col gap-1 rounded-md border px-2 py-1.5 bg-white dark:bg-[#132544] ${
                  err ? 'border-rose-500' : 'border-slate-200 dark:border-[#21375C]'
                } ${isHidden ? 'opacity-55' : ''}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="truncate font-bold text-[10.5px]" title={activeDraft.columnLabels[colIdx] || label}>{activeDraft.columnLabels[colIdx] || label}</span>
                  <button
                    type="button"
                    onClick={() => toggleColumnVisibility(colIdx)}
                    title={isHidden ? t('إظهار العمود', 'Show column') : t('إخفاء العمود', 'Hide column')}
                    className="p-0.5 rounded hover:bg-slate-100 cursor-pointer shrink-0"
                  >
                    {isHidden ? <EyeOff className="w-3 h-3 text-slate-400" /> : <Eye className="w-3 h-3 text-emerald-700" />}
                  </button>
                </div>
                <input
                  type="text"
                  dir={isEn ? 'ltr' : 'rtl'}
                  aria-label={t('عنوان العمود', 'Column heading') + ': ' + label}
                  placeholder={label}
                  maxLength={40}
                  value={activeDraft.columnLabels[colIdx] || ''}
                  onChange={(e) => {
                    const next = [...activeDraft.columnLabels];
                    next[colIdx] = e.target.value.slice(0, 40);
                    updateActive({ columnLabels: next });
                  }}
                  className="w-full rounded border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#081326] px-1.5 py-0.5 text-center text-[10px]"
                />
                <input
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  aria-label={label}
                  value={activeDraft.columnWidthsPct[colIdx] ?? ''}
                  onChange={(e) => updateColumnWidth(colIdx, e.target.value)}
                  className="w-full rounded border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#081326] px-1.5 py-0.5 text-center font-mono text-xs"
                />
                <div className="flex items-center justify-between gap-1">
                  <button
                    type="button"
                    disabled={orderPos === 0}
                    onClick={() => moveColumnOrder(orderPos, -1)}
                    title={t('تحريك لليمين', 'Move right')}
                    className="flex-1 h-5 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-30 flex items-center justify-center cursor-pointer"
                  >
                    <ChevronRight className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    disabled={orderPos === activeDraft.columnOrder.length - 1}
                    onClick={() => moveColumnOrder(orderPos, 1)}
                    title={t('تحريك لليسار', 'Move left')}
                    className="flex-1 h-5 rounded border border-slate-200 hover:bg-slate-50 disabled:opacity-30 flex items-center justify-center cursor-pointer"
                  >
                    <ChevronLeft className="w-3 h-3" />
                  </button>
                </div>
                {err && <span className="text-[9.5px] text-rose-600">{err}</span>}
              </div>
            );
          })}
        </div>
      </div>

      {/* Real Drag & Drop Custom Elements & Dynamic Data Binding Designer */}
      <div className="pt-3 border-t border-slate-200 dark:border-[#21375C] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="text-xs font-black text-[#0B224C] dark:text-[#E8B838]">
              {t('مصمم عناصر الفاتورة وربط الحقول (سحب وإفلات)', 'Invoice Elements & Data Binding Designer (Drag & Drop)')}
            </h5>
            <p className="text-[10.5px] text-slate-500 dark:text-[#97AECE]">
              {t('أضف حقولاً مرتبطة مباشرة ببيانات الفاتورة والعميل والقطع، أو نصوصاً ومربعات وفواصل وصوراً، وتحكم في الموضع والحجم واللون والخط.', 'Add live data-bound fields, text, boxes, dividers, or images with full placement, size, color, font, and drag-and-drop ordering.')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button type="button" onClick={() => addDesignerElement('field')} className="h-8 px-2.5 rounded-lg bg-[#001868] text-white font-bold inline-flex items-center gap-1 cursor-pointer">
              <Database className="w-3.5 h-3.5" /> <span>{t('حقل بيانات', 'Data Field')}</span>
            </button>
            <button type="button" onClick={() => addDesignerElement('text')} className="h-8 px-2.5 rounded-lg bg-[#0B224C] text-[#E8B838] font-bold inline-flex items-center gap-1 cursor-pointer">
              <Type className="w-3.5 h-3.5" /> <span>{t('نص', 'Text')}</span>
            </button>
            <button type="button" onClick={() => addDesignerElement('box')} className="h-8 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-800 font-bold inline-flex items-center gap-1 cursor-pointer hover:bg-slate-50">
              <Square className="w-3.5 h-3.5" /> <span>{t('مربع', 'Box')}</span>
            </button>
            <button type="button" onClick={() => addDesignerElement('divider')} className="h-8 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-800 font-bold inline-flex items-center gap-1 cursor-pointer hover:bg-slate-50">
              <DividerIcon className="w-3.5 h-3.5" /> <span>{t('خط فاصل', 'Divider')}</span>
            </button>
            <button type="button" onClick={() => addDesignerElement('image')} className="h-8 px-2.5 rounded-lg bg-white border border-slate-300 text-slate-800 font-bold inline-flex items-center gap-1 cursor-pointer hover:bg-slate-50">
              <ImageIcon className="w-3.5 h-3.5" /> <span>{t('صورة', 'Image')}</span>
            </button>
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#132544] p-2.5 space-y-2">
          <div className="text-[11px] font-black text-slate-700 dark:text-[#CBD9EE]">{t('إظهار أو حذف بيانات الفاتورة الأساسية', 'Show or hide built-in invoice fields')}</div>
          <div className="flex flex-wrap gap-3">
            {([
              ['customerName', t('اسم العميل', 'Customer name')],
              ['customerPhone', t('هاتف العميل', 'Customer phone')],
              ['customerAddress', t('عنوان العميل', 'Customer address')],
              ['invoiceNumber', t('رقم الفاتورة', 'Invoice number')],
              ['invoiceDate', t('تاريخ الفاتورة', 'Invoice date')],
              ['invoiceTime', t('وقت الفاتورة', 'Invoice time')],
              ['repName', t('اسم المندوب', 'Representative name')],
              ['issuedBy', t('المستخدم الذي أصدرها', 'Issued by')],
              ['warehouseName', t('المخزن', 'Warehouse')],
              ['statusLabel', t('حالة الفاتورة', 'Invoice status')],
              ['paymentTypeLabel', t('طريقة الدفع', 'Payment method')],
              ['itemsCount', t('عدد الأصناف', 'Items count')],
              ['totalPieces', t('إجمالي القطع', 'Total pieces')],
              ['subtotal', t('الإجمالي قبل الخصم', 'Subtotal')],
              ['discountTotal', t('الخصم', 'Discount')],
              ['grandTotal', t('صافي الفاتورة', 'Net total')],
              ['paidAmount', t('المدفوع', 'Paid')],
              ['remainingAmount', t('المتبقي', 'Remaining')],
              ['previousBalance', t('الرصيد السابق', 'Previous balance')],
              ['currentBalance', t('الرصيد الحالي', 'Current balance')],
              ['companyName', t('اسم المنشأة', 'Company name')],
              ['companyPhones', t('هواتف المنشأة', 'Company phones')],
              ['companyAddress', t('عنوان المنشأة', 'Company address')],
              ['notes', t('ملاحظات الفاتورة', 'Invoice notes')],
            ] as Array<[InvoiceDesignerBindableDataSource, string]>).map(([field, label]) => (
              <label key={field} className="inline-flex items-center gap-1.5 text-[11px] font-semibold cursor-pointer">
                <input type="checkbox" checked={!activeDraft.hiddenFields?.includes(field)} onChange={(e) => toggleHiddenField(field, !e.target.checked)} />
                {label}
              </label>
            ))}
          </div>
          <p className="text-[10px] text-slate-500">{t('إلغاء التحديد يخفي الحقل من النسخة المطبوعة فقط، ولا يحذف بيانات العميل من النظام.', 'Unchecking hides the field from print only; customer records are never deleted.')}</p>
        </div>

        <div className="rounded-xl border border-slate-300 dark:border-[#2A436E] bg-slate-100 dark:bg-[#081326] p-2.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-black text-slate-700 dark:text-[#CBD9EE]">{t('مساحة تحريك العناصر بالماوس', 'Mouse-driven layout canvas')}</div>
            <span className="text-[10px] text-slate-500">{t('اسحب أي عنصر لتغيير موضعه، ثم احفظ إعدادات الفاتورة.', 'Drag an element to reposition it, then save invoice settings.')}</span>
          </div>
          <div className="relative mx-auto w-full max-w-[560px] overflow-hidden rounded-md border border-slate-300 bg-white shadow-inner" style={{ aspectRatio: '210 / 297', minHeight: '360px' }} dir="rtl">
            <div className="absolute inset-x-[7%] top-[4%] text-center text-slate-900" role="button" aria-label={t('تحريك header', 'Move header') } tabIndex={0} onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); const current = activeDraft.sectionOffsets?.header || { x: 0, y: 0 }; setCanvasDrag({ id: 'section:header', mode: 'move', startX: event.clientX, startY: event.clientY, offsetX: current.x, offsetY: current.y, deltaX: 0, deltaY: 0 }); }} onPointerMove={(event) => { if (canvasDrag?.id === 'section:header') setCanvasDrag((current) => current ? { ...current, deltaX: event.clientX - current.startX, deltaY: event.clientY - current.startY } : null); }} onPointerUp={() => { if (canvasDrag?.id === 'section:header') { updateSectionOffset('header', canvasDrag.offsetX + canvasDrag.deltaX, canvasDrag.offsetY + canvasDrag.deltaY); setCanvasDrag(null); } }} onPointerCancel={() => setCanvasDrag(null)} className="cursor-grab touch-none select-none hover:outline hover:outline-1 hover:outline-dashed hover:outline-emerald-500" style={{ transform: `translate(${activeDraft.sectionOffsets?.header?.x || 0}px, ${activeDraft.sectionOffsets?.header?.y || 0}px)` }}>
              <div className="text-[17px] font-black text-[#0B224C]">{t('تجارتي ستور', 'TEJARTY STORE')}</div>
              <div className="text-[9px] font-semibold">{t('للتجارة والتوزيع — 0100 123 4567', 'Trading & Distribution — 0100 123 4567')}</div>
              <div className="mt-1 border-b-2 border-[#0B224C] pb-1 text-[12px] font-black">{t('فاتورة بيع', 'SALES INVOICE')}</div>
              <div className="mt-1 text-[9px]">{t('رقم الفاتورة: INV-000125', 'Invoice No: INV-000125')}</div>
            </div>
            <div className="absolute inset-x-[7%] top-[19%] rounded border border-slate-300 bg-white p-2 text-[9px] leading-5 text-slate-800 shadow-sm" role="button" aria-label={t('تحريك meta', 'Move meta') } tabIndex={0} onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); const current = activeDraft.sectionOffsets?.meta || { x: 0, y: 0 }; setCanvasDrag({ id: 'section:meta', mode: 'move', startX: event.clientX, startY: event.clientY, offsetX: current.x, offsetY: current.y, deltaX: 0, deltaY: 0 }); }} onPointerMove={(event) => { if (canvasDrag?.id === 'section:meta') setCanvasDrag((current) => current ? { ...current, deltaX: event.clientX - current.startX, deltaY: event.clientY - current.startY } : null); }} onPointerUp={() => { if (canvasDrag?.id === 'section:meta') { updateSectionOffset('meta', canvasDrag.offsetX + canvasDrag.deltaX, canvasDrag.offsetY + canvasDrag.deltaY); setCanvasDrag(null); } }} onPointerCancel={() => setCanvasDrag(null)} className="cursor-grab touch-none select-none hover:outline hover:outline-1 hover:outline-dashed hover:outline-emerald-500" style={{ transform: `translate(${activeDraft.sectionOffsets?.meta?.x || 0}px, ${activeDraft.sectionOffsets?.meta?.y || 0}px)` }}>
              <div className="flex justify-between gap-2 font-bold"><span>{t('العميل: أحمد محمد', 'Customer: Ahmed Mohamed')}</span><span>{t('الهاتف: 0101 234 5678', 'Phone: 0101 234 5678')}</span></div>
              <div className="flex justify-between gap-2"><span>{t('التاريخ: 31/12/2026', 'Date: 31/12/2026')}</span><span>{t('الوقت: 10:30 ص', 'Time: 10:30 AM')}</span></div>
              <div>{t('المندوب: محمد علي', 'Representative: Mohamed Ali')}</div>
            </div>
            <div className="absolute inset-x-[7%] top-[34%] text-[9px] text-slate-800" role="button" aria-label={t('تحريك table', 'Move table') } tabIndex={0} onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); const current = activeDraft.sectionOffsets?.table || { x: 0, y: 0 }; setCanvasDrag({ id: 'section:table', mode: 'move', startX: event.clientX, startY: event.clientY, offsetX: current.x, offsetY: current.y, deltaX: 0, deltaY: 0 }); }} onPointerMove={(event) => { if (canvasDrag?.id === 'section:table') setCanvasDrag((current) => current ? { ...current, deltaX: event.clientX - current.startX, deltaY: event.clientY - current.startY } : null); }} onPointerUp={() => { if (canvasDrag?.id === 'section:table') { updateSectionOffset('table', canvasDrag.offsetX + canvasDrag.deltaX, canvasDrag.offsetY + canvasDrag.deltaY); setCanvasDrag(null); } }} onPointerCancel={() => setCanvasDrag(null)} className="cursor-grab touch-none select-none hover:outline hover:outline-1 hover:outline-dashed hover:outline-emerald-500" style={{ transform: `translate(${activeDraft.sectionOffsets?.table?.x || 0}px, ${activeDraft.sectionOffsets?.table?.y || 0}px)` }}>
              <table className="w-full border-collapse text-center"><thead><tr className="bg-[#0B224C] text-white"><th className="border border-[#0B224C] p-1">{t('الصنف','Item')}</th><th className="border border-[#0B224C] p-1">{t('الكمية','Qty')}</th><th className="border border-[#0B224C] p-1">{t('السعر','Price')}</th><th className="border border-[#0B224C] p-1">{t('الإجمالي','Total')}</th></tr></thead><tbody><tr><td className="border border-slate-300 p-1">{t('منتج تجريبي أ','Sample Product A')}</td><td className="border border-slate-300 p-1">3</td><td className="border border-slate-300 p-1">120.00</td><td className="border border-slate-300 p-1">360.00</td></tr><tr><td className="border border-slate-300 p-1">{t('منتج تجريبي ب','Sample Product B')}</td><td className="border border-slate-300 p-1">2</td><td className="border border-slate-300 p-1">85.00</td><td className="border border-slate-300 p-1">170.00</td></tr><tr><td className="border border-slate-300 p-1">{t('منتج تجريبي ج','Sample Product C')}</td><td className="border border-slate-300 p-1">1</td><td className="border border-slate-300 p-1">50.00</td><td className="border border-slate-300 p-1">50.00</td></tr></tbody></table>
            </div>
            <div className="absolute inset-x-[7%] top-[61%] rounded border border-slate-300 bg-slate-50 p-2 text-[9px] leading-5 text-slate-900" role="button" aria-label={t('تحريك totals', 'Move totals') } tabIndex={0} onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); const current = activeDraft.sectionOffsets?.totals || { x: 0, y: 0 }; setCanvasDrag({ id: 'section:totals', mode: 'move', startX: event.clientX, startY: event.clientY, offsetX: current.x, offsetY: current.y, deltaX: 0, deltaY: 0 }); }} onPointerMove={(event) => { if (canvasDrag?.id === 'section:totals') setCanvasDrag((current) => current ? { ...current, deltaX: event.clientX - current.startX, deltaY: event.clientY - current.startY } : null); }} onPointerUp={() => { if (canvasDrag?.id === 'section:totals') { updateSectionOffset('totals', canvasDrag.offsetX + canvasDrag.deltaX, canvasDrag.offsetY + canvasDrag.deltaY); setCanvasDrag(null); } }} onPointerCancel={() => setCanvasDrag(null)} className="cursor-grab touch-none select-none hover:outline hover:outline-1 hover:outline-dashed hover:outline-emerald-500" style={{ transform: `translate(${activeDraft.sectionOffsets?.totals?.x || 0}px, ${activeDraft.sectionOffsets?.totals?.y || 0}px)` }}>
              <div className="flex justify-between"><span>{t('إجمالي القطع: 6','Total pieces: 6')}</span><span>{t('قبل الخصم: 580.00 ج','Subtotal: EGP 580.00')}</span></div>
              <div className="flex justify-between"><span>{t('الخصم: 20.00 ج','Discount: EGP 20.00')}</span><strong>{t('الصافي: 560.00 ج','Net: EGP 560.00')}</strong></div>
              <div className="flex justify-between"><span>{t('المدفوع: 300.00 ج','Paid: EGP 300.00')}</span><strong>{t('المتبقي: 260.00 ج','Remaining: EGP 260.00')}</strong></div>
            </div>
            <div className="absolute inset-x-[7%] bottom-[5%] border-t border-slate-300 pt-2 text-center text-[9px] leading-5 text-slate-700" role="button" aria-label={t('تحريك footer', 'Move footer') } tabIndex={0} onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); const current = activeDraft.sectionOffsets?.footer || { x: 0, y: 0 }; setCanvasDrag({ id: 'section:footer', mode: 'move', startX: event.clientX, startY: event.clientY, offsetX: current.x, offsetY: current.y, deltaX: 0, deltaY: 0 }); }} onPointerMove={(event) => { if (canvasDrag?.id === 'section:footer') setCanvasDrag((current) => current ? { ...current, deltaX: event.clientX - current.startX, deltaY: event.clientY - current.startY } : null); }} onPointerUp={() => { if (canvasDrag?.id === 'section:footer') { updateSectionOffset('footer', canvasDrag.offsetX + canvasDrag.deltaX, canvasDrag.offsetY + canvasDrag.deltaY); setCanvasDrag(null); } }} onPointerCancel={() => setCanvasDrag(null)} className="cursor-grab touch-none select-none hover:outline hover:outline-1 hover:outline-dashed hover:outline-emerald-500" style={{ transform: `translate(${activeDraft.sectionOffsets?.footer?.x || 0}px, ${activeDraft.sectionOffsets?.footer?.y || 0}px)` }}>
              <div>{t('ملاحظات: شكرًا لتعاملكم معنا','Notes: Thank you for your business')}</div><div className="mt-3 flex justify-between font-bold"><span>{t('توقيع المستلم','Receiver signature')}</span><span>{t('توقيع المسؤول','Authorized signature')}</span></div>
            </div>
            {activeDraft.customElements.filter((el) => el.visible !== false).map((el) => {
              const slotTop: Record<InvoiceDesignerPlacement, number> = { header: 9, meta: 21, after_table: 57, totals: 73, footer: 88 };
              const baseTop = slotTop[el.placement || 'after_table'] ?? 57;
              const isDragging = canvasDrag?.id === el.id;
              const left = Math.max(2, Math.min(88, 50 + (el.offsetXPx || 0) / 5 + (isDragging ? canvasDrag!.deltaX / 5 : 0)));
              const top = Math.max(2, Math.min(94, baseTop + (el.offsetYPx || 0) / 5 + (isDragging ? canvasDrag!.deltaY / 5 : 0)));
              const previewText = el.type === 'image' ? t('صورة', 'Image') : el.type === 'divider' ? t('فاصل', 'Divider') : (el.label || el.text || t('عنصر مخصص', 'Custom element'));
              return (
                <div key={el.id} role="button" tabIndex={0}
                  onPointerDown={(event) => { event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId); setCanvasDrag({ id: el.id, mode: 'move', startX: event.clientX, startY: event.clientY, offsetX: el.offsetXPx || 0, offsetY: el.offsetYPx || 0, deltaX: 0, deltaY: 0 }); }}
                  onPointerMove={(event) => { if (canvasDrag?.id === el.id) setCanvasDrag((current) => current ? { ...current, deltaX: event.clientX - current.startX, deltaY: event.clientY - current.startY } : null); }}
                  onPointerUp={() => { if (canvasDrag?.id === el.id) { if (canvasDrag.mode === 'resize') updateDesignerElement(el.id, { widthPct: Math.max(10, Math.min(100, (canvasDrag.startWidthPct || el.widthPct || 100) + canvasDrag.deltaX / 5.6)), heightPx: Math.max(18, Math.min(200, (canvasDrag.startHeightPx || el.heightPx || 24) + canvasDrag.deltaY / 2)) }); else updateDesignerElement(el.id, { offsetXPx: Math.max(-120, Math.min(120, canvasDrag.offsetX + canvasDrag.deltaX)), offsetYPx: Math.max(-80, Math.min(80, canvasDrag.offsetY + canvasDrag.deltaY)) }); setCanvasDrag(null); } }}
                  onPointerCancel={() => setCanvasDrag(null)}
                  className={`absolute z-10 flex min-h-6 items-center justify-center rounded border-2 px-2 text-center text-[9px] font-bold shadow-sm touch-none select-none cursor-grab ${isDragging ? 'border-amber-500 bg-amber-100 opacity-90' : 'border-blue-500 bg-blue-50/95 text-blue-900'}`}
                  style={{ left: `${left}%`, top: `${top}%`, width: `${Math.max(10, Math.min(100, el.widthPct || 100))}%`, transform: 'translateX(-50%)', minHeight: el.type === 'divider' ? '4px' : '24px', borderTopWidth: el.type === 'divider' ? '3px' : undefined }}>
                  <span>{previewText}</span>
                  <span role="button" aria-label={t('تغيير حجم العنصر', 'Resize element')}
                    onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); setCanvasDrag({ id: el.id, mode: 'resize', startX: event.clientX, startY: event.clientY, offsetX: el.offsetXPx || 0, offsetY: el.offsetYPx || 0, deltaX: 0, deltaY: 0, startWidthPct: el.widthPct || 100, startHeightPx: el.heightPx || 24 }); }}
                    onPointerMove={(event) => { if (canvasDrag?.id === el.id && canvasDrag.mode === 'resize') setCanvasDrag((current) => current ? { ...current, deltaX: event.clientX - current.startX, deltaY: event.clientY - current.startY } : null); }}
                    className="absolute -bottom-1 -right-1 h-3 w-3 rounded-sm border border-white bg-blue-700 cursor-nwse-resize" />
                </div>
              );
            })}
          </div>
          <p className="text-[10px] text-slate-500">{t('اسحب نصوص الفاتورة نفسها والعناصر المخصصة. تُحفظ مواضع الأقسام ضمن إعدادات طباعة الفاتورة.', 'Drag the actual invoice text and custom elements. Section positions are saved with the invoice print settings.')}</p>
        </div>

        {activeDraft.customElements.length === 0 ? (
          <div className="p-3 rounded-lg border border-dashed border-slate-300 dark:border-[#2A436E] text-center text-[11px] text-slate-500">
            {t('لا توجد عناصر إضافية مخصصة حالياً — استخدم الأزرار بالأعلى لإضافة نص أو مربع أو خط أو صورة.', 'No custom elements yet — use the buttons above to add text, boxes, dividers, or images.')}
          </div>
        ) : (
          <div className="space-y-2">
            {activeDraft.customElements.map((el, idx) => (
              <div
                key={el.id}
                draggable
                onDragStart={() => setDragIdx(idx)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  if (dragIdx !== null) reorderDesignerElements(dragIdx, idx);
                  setDragIdx(null);
                }}
                className={`rounded-lg border p-2.5 bg-white dark:bg-[#132544] space-y-2 ${
                  dragIdx === idx ? 'border-[#E8B838] ring-2 ring-[#E8B838]/40' : 'border-slate-200 dark:border-[#21375C]'
                } ${el.visible === false ? 'opacity-60' : ''}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-black text-[#0B224C] dark:text-white">
                    <GripVertical className="w-4 h-4 text-slate-400 cursor-grab" />
                    <span>
                      {el.type === 'field'
                        ? t('حقل مرتبط ببيانات النظام', 'Data-Bound Field')
                        : el.type === 'text'
                        ? t('نص مخصص', 'Text')
                        : el.type === 'box'
                        ? t('مربع ملاحظة', 'Note Box')
                        : el.type === 'divider'
                        ? t('خط فاصل', 'Divider')
                        : t('صورة / شعار', 'Image')}
                    </span>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => updateDesignerElement(el.id, { visible: el.visible === false })}
                      className="h-7 px-2 rounded border border-slate-200 hover:bg-slate-50 cursor-pointer"
                      title={el.visible === false ? t('إظهار', 'Show') : t('إخفاء', 'Hide')}
                    >
                      {el.visible === false ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => duplicateDesignerElement(el.id)}
                      className="h-7 px-2 rounded border border-slate-200 hover:bg-slate-50 cursor-pointer"
                      title={t('نسخ العنصر', 'Duplicate')}
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => deleteDesignerElement(el.id)}
                      className="h-7 px-2 rounded border border-red-200 text-red-600 hover:bg-red-50 cursor-pointer"
                      title={t('حذف', 'Delete')}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-end">
                  <label className="col-span-2 sm:col-span-3 flex flex-col gap-0.5 font-bold text-[10.5px]">
                    <span>{t('موضع الظهور في الفاتورة', 'Placement Slot')}</span>
                    <select
                      value={el.placement || 'after_table'}
                      onChange={(e) => updateDesignerElement(el.id, { placement: e.target.value as InvoiceDesignerPlacement })}
                      className="h-8 rounded border border-slate-300 px-1.5 bg-white dark:bg-[#081326]"
                    >
                      {INVOICE_DESIGNER_PLACEMENTS.map((p) => (
                        <option key={p.value} value={p.value}>{isEn ? p.labelEn : p.labelAr}</option>
                      ))}
                    </select>
                  </label>

                  {(el.type === 'field' || el.type === 'text' || el.type === 'box') && (
                    <label className="col-span-2 sm:col-span-4 flex flex-col gap-0.5 font-bold text-[10.5px]">
                      <span>{t('مصدر البيانات (ربط تلقائي)', 'Data Source Binding')}</span>
                      <select
                        value={el.dataSource || 'none'}
                        onChange={(e) => {
                          const nextSource = e.target.value as InvoiceDesignerDataSource;
                          const meta = INVOICE_DESIGNER_DATA_SOURCES.find((d) => d.value === nextSource);
                          const previousMeta = INVOICE_DESIGNER_DATA_SOURCES.find((d) => d.value === el.dataSource);
                          const labelWasAuto = !el.label || el.label === previousMeta?.labelAr || el.label === previousMeta?.labelEn;
                          updateDesignerElement(el.id, {
                            dataSource: nextSource,
                            customDataPath: undefined,
                            label: nextSource === 'none' ? (labelWasAuto ? '' : el.label) : (labelWasAuto ? (isEn ? meta?.labelEn : meta?.labelAr) : el.label),
                          });
                        }}
                        className="h-8 rounded border border-slate-300 px-1.5 bg-white dark:bg-[#081326]"
                      >
                        <option value="none">{t('— نص ثابت فقط —', '— Static text only —')}</option>
                        <optgroup label={t('بيانات العميل / customers', 'Customer record / customers')}>
                          {INVOICE_DESIGNER_DATA_SOURCES.filter((d) => ['customerName', 'customerPhone', 'customerAddress'].includes(d.value)).map((d) => <option key={d.value} value={d.value}>{isEn ? d.labelEn : d.labelAr}</option>)}
                        </optgroup>
                        <optgroup label={t('بيانات المندوب', 'Representative record')}>
                          {INVOICE_DESIGNER_DATA_SOURCES.filter((d) => ['repName', 'issuedBy', 'warehouseName'].includes(d.value)).map((d) => <option key={d.value} value={d.value}>{isEn ? d.labelEn : d.labelAr}</option>)}
                        </optgroup>
                        <optgroup label={t('بيانات الفاتورة', 'Invoice record')}>
                          {INVOICE_DESIGNER_DATA_SOURCES.filter((d) => ['invoiceNumber','invoiceDate','invoiceTime','saleChannelLabel','paymentTypeLabel','itemsCount','totalPieces','subtotal','discountTotal','grandTotal','paidAmount','remainingAmount','previousBalance','currentBalance','notes'].includes(d.value)).map((d) => <option key={d.value} value={d.value}>{isEn ? d.labelEn : d.labelAr}</option>)}
                        </optgroup>
                        <optgroup label={t('بيانات المنشأة', 'Company record')}>
                          {INVOICE_DESIGNER_DATA_SOURCES.filter((d) => ['companyName','companyPhones','companyAddress'].includes(d.value)).map((d) => <option key={d.value} value={d.value}>{isEn ? d.labelEn : d.labelAr}</option>)}
                        </optgroup>
                      </select>
                    </label>
                  )}

                  {(el.type === 'field' || el.type === 'text' || el.type === 'box') && (
                    <div className="col-span-2 sm:col-span-4 grid grid-cols-2 gap-2 rounded-lg border border-indigo-200 dark:border-indigo-900 p-2">
                      <label className="col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                        <span>{t('ربط مباشر بجدول وعمود من بيانات الفاتورة', 'Direct table and field binding')}</span>
                        <input
                          type="text"
                          dir="ltr"
                          value={String(el.customDataPath || 'customers.phone').split('.')[0]}
                          placeholder={t('اسم المصدر مثل customers أو suppliers', 'Entity key e.g. customers or suppliers')}
                          onChange={(e) => {
                            const currentField = String(el.customDataPath || '').split('.').slice(1).join('.') || 'phone';
                            const entity = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 40);
                            updateDesignerElement(el.id, { dataSource: 'none', customDataPath: /^[a-z][a-z0-9_]*$/.test(entity) ? `${entity}.${currentField}` : undefined });
                          }}
                          className="h-8 rounded border border-slate-300 px-2 bg-white dark:bg-[#081326]"
                        />
                      </label>
                      <label className="col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                        <span>{t('اسم الحقل في مصدر البيانات', 'Field key in the data source')}</span>
                        <input
                          type="text"
                          value={String(el.customDataPath || 'customers.phone').split('.').slice(1).join('.')}
                          placeholder={t('مثال: phone أو address أو invoiceNumber', 'e.g. phone, address, invoiceNumber')}
                          onChange={(e) => {
                            const entity = String(el.customDataPath || 'customers.phone').split('.')[0];
                            const field = e.target.value.trim().replace(/[^a-zA-Z0-9_]/g, '').slice(0, 60);
                            updateDesignerElement(el.id, { dataSource: 'none', customDataPath: field ? `${entity}.${field}` : undefined });
                          }}
                          className="h-8 rounded border border-slate-300 px-2 bg-white dark:bg-[#081326]"
                        />
                      </label>
                      <p className="col-span-2 text-[10px] text-slate-500">
                        {t('مثال: customers.phone يعرض هاتف العميل من سجل العملاء مباشرة. المصدر المخصص يعمل في معاينة وطباعة النسختين.', 'Example: customers.phone reads the phone from the customer record. Custom bindings are rendered in both invoice copies and previews.')}
                      </p>
                    </div>
                  )}

                  {(el.type === 'text' || el.type === 'box' || el.type === 'field') && (
                    <label className="col-span-2 sm:col-span-5 flex flex-col gap-0.5 font-bold text-[10.5px]">
                      <span>{el.type === 'field' || (el.dataSource && el.dataSource !== 'none') ? t('عنوان الحقل (اختياري)', 'Field Label (optional)') : t('النص', 'Text')}</span>
                      <input
                        type="text"
                        value={el.type === 'field' || (el.dataSource && el.dataSource !== 'none') ? (el.label ?? el.text ?? '') : (el.text || '')}
                        onChange={(e) =>
                          el.type === 'field' || (el.dataSource && el.dataSource !== 'none')
                            ? updateDesignerElement(el.id, { label: e.target.value, text: e.target.value })
                            : updateDesignerElement(el.id, { text: e.target.value })
                        }
                        className="h-8 rounded border border-slate-300 px-2 text-xs bg-white dark:bg-[#081326]"
                      />
                    </label>
                  )}

                  {el.type === 'image' && (
                    <label className="col-span-2 sm:col-span-9 flex flex-col gap-0.5 font-bold text-[10.5px]">
                      <span>{t('رابط الصورة أو رفع ملف', 'Image URL or Upload')}</span>
                      <div className="flex gap-1">
                        <input
                          type="text"
                          dir="ltr"
                          value={el.imageUrl || ''}
                          onChange={(e) => updateDesignerElement(el.id, { imageUrl: e.target.value })}
                          placeholder="https://... أو اختر صورة"
                          className="flex-1 h-8 rounded border border-slate-300 px-2 text-xs bg-white dark:bg-[#081326]"
                        />
                        <label className="h-8 px-2 rounded bg-slate-100 border border-slate-300 inline-flex items-center gap-1 cursor-pointer text-[11px] shrink-0">
                          <Plus className="w-3 h-3" />
                          <span>{t('رفع', 'Upload')}</span>
                          <input
                            type="file"
                            accept="image/png,image/jpeg,image/webp"
                            className="hidden"
                            onChange={(e) => {
                              const file = e.target.files?.[0];
                              if (!file || file.size > 80000) return;
                              const reader = new FileReader();
                              reader.onload = () => {
                                if (typeof reader.result === 'string') {
                                  updateDesignerElement(el.id, { imageUrl: reader.result });
                                }
                              };
                              reader.readAsDataURL(file);
                            }}
                          />
                        </label>
                      </div>
                    </label>
                  )}

                  <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                    <span>{t('العرض %', 'Width %')}</span>
                    <input
                      type="number"
                      min="10"
                      max="100"
                      value={el.widthPct ?? 100}
                      onChange={(e) => updateDesignerElement(el.id, { widthPct: Number(e.target.value) || 100 })}
                      className="h-8 rounded border border-slate-300 px-1.5 font-mono text-center bg-white dark:bg-[#081326]"
                    />
                  </label>
                  <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                    <span>{el.type === 'divider' ? t('السمك px', 'Thickness') : t('الارتفاع px', 'Height px')}</span>
                    <input
                      type="number"
                      min={el.type === 'divider' ? 1 : 0}
                      max={el.type === 'divider' ? 8 : 200}
                      value={el.heightPx ?? (el.type === 'divider' ? 1 : el.type === 'image' ? 48 : 24)}
                      onChange={(e) => updateDesignerElement(el.id, { heightPx: Number(e.target.value) || (el.type === 'divider' ? 1 : 24) })}
                      className="h-8 rounded border border-slate-300 px-1.5 font-mono text-center bg-white dark:bg-[#081326]"
                    />
                  </label>
                  <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                    <span>{t('المحاذاة', 'Align')}</span>
                    <select
                      value={el.align || 'center'}
                      onChange={(e) => updateDesignerElement(el.id, { align: e.target.value as 'right' | 'center' | 'left' })}
                      className="h-8 rounded border border-slate-300 px-1.5 bg-white dark:bg-[#081326]"
                    >
                      <option value="right">{t('يمين', 'Right')}</option>
                      <option value="center">{t('وسط', 'Center')}</option>
                      <option value="left">{t('يسار', 'Left')}</option>
                    </select>
                  </label>
                  <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                    <span>{t('لون النص/الإطار', 'Color')}</span>
                    <input
                      type="color"
                      value={el.color || '#0B224C'}
                      onChange={(e) => updateDesignerElement(el.id, { color: e.target.value })}
                      className="h-8 w-full rounded border border-slate-300 cursor-pointer"
                    />
                  </label>
                  <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                    <span>{t('إزاحة X px', 'Offset X')}</span>
                    <input
                      type="number"
                      min="-120"
                      max="120"
                      value={el.offsetXPx ?? 0}
                      onChange={(e) => updateDesignerElement(el.id, { offsetXPx: Number(e.target.value) || 0 })}
                      className="h-8 rounded border border-slate-300 px-1.5 font-mono text-center bg-white dark:bg-[#081326]"
                    />
                  </label>
                  <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                    <span>{t('إزاحة Y px', 'Offset Y')}</span>
                    <input
                      type="number"
                      min="-80"
                      max="80"
                      value={el.offsetYPx ?? 0}
                      onChange={(e) => updateDesignerElement(el.id, { offsetYPx: Number(e.target.value) || 0 })}
                      className="h-8 rounded border border-slate-300 px-1.5 font-mono text-center bg-white dark:bg-[#081326]"
                    />
                  </label>
                  {(el.type === 'text' || el.type === 'box' || el.type === 'field') && (
                    <>
                      <label className="col-span-2 sm:col-span-3 flex flex-col gap-0.5 font-bold text-[10.5px]">
                        <span>{t('الخط', 'Font')}</span>
                        <select
                          value={el.fontFamily || INVOICE_DESIGNER_FONT_FAMILIES[0].value}
                          onChange={(e) => updateDesignerElement(el.id, { fontFamily: e.target.value })}
                          className="h-8 rounded border border-slate-300 px-1.5 bg-white dark:bg-[#081326]"
                        >
                          {INVOICE_DESIGNER_FONT_FAMILIES.map((f) => (
                            <option key={f.value} value={f.value}>{isEn ? f.labelEn : f.labelAr}</option>
                          ))}
                        </select>
                      </label>
                      <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                        <span>{t('حجم الخط', 'Font px')}</span>
                        <input
                          type="number"
                          min="7"
                          max="26"
                          value={el.fontSizePx ?? 10}
                          onChange={(e) => updateDesignerElement(el.id, { fontSizePx: Number(e.target.value) || 10 })}
                          className="h-8 rounded border border-slate-300 px-1.5 font-mono text-center bg-white dark:bg-[#081326]"
                        />
                      </label>
                      <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                        <span>{t('الخلفية', 'Bg Color')}</span>
                        <input
                          type="color"
                          value={el.bgColor || '#ffffff'}
                          onChange={(e) => updateDesignerElement(el.id, { bgColor: e.target.value })}
                          className="h-8 w-full rounded border border-slate-300 cursor-pointer"
                        />
                      </label>
                      <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                        <span>{t('سمك الإطار', 'Border px')}</span>
                        <input
                          type="number"
                          min="0"
                          max="6"
                          value={el.borderWidthPx ?? (el.type === 'box' ? 1 : 0)}
                          onChange={(e) => updateDesignerElement(el.id, { borderWidthPx: Number(e.target.value) || 0 })}
                          className="h-8 rounded border border-slate-300 px-1.5 font-mono text-center bg-white dark:bg-[#081326]"
                        />
                      </label>
                      <label className="sm:col-span-1 flex flex-col gap-0.5 font-bold text-[10.5px]">
                        <span>{t('هامش علوي', 'MT')}</span>
                        <input
                          type="number"
                          min="0"
                          max="40"
                          value={el.marginTopPx ?? 6}
                          onChange={(e) => updateDesignerElement(el.id, { marginTopPx: Number(e.target.value) || 0 })}
                          className="h-8 rounded border border-slate-300 px-1 font-mono text-center bg-white dark:bg-[#081326]"
                        />
                      </label>
                      <label className="sm:col-span-2 inline-flex items-center gap-1.5 h-8 font-bold cursor-pointer">
                        <input
                          type="checkbox"
                          checked={Boolean(el.bold)}
                          onChange={(e) => updateDesignerElement(el.id, { bold: e.target.checked })}
                        />
                        <span>{t('عريض Bold', 'Bold')}</span>
                      </label>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
