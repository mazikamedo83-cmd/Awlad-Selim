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
} from 'lucide-react';
import { usePreferences } from '../../../context/PreferencesContext';
import {
  DEFAULT_CUSTOMER_PRINT_SETTINGS,
  DEFAULT_REP_PRINT_SETTINGS,
  type InvoiceCopyPrintSettings,
  type InvoiceDesignerElement,
} from '../../../utils/dualInvoicePrint';

export interface DualInvoiceLayoutSettingsPanelProps {
  repValue: InvoiceCopyPrintSettings;
  customerValue: InvoiceCopyPrintSettings;
  resetSignal?: number;
  activeRole?: 'rep' | 'customer';
  onActiveRoleChange?: (role: 'rep' | 'customer') => void;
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
  textAlign: 'right' | 'center' | 'left';
  numberAlign: 'right' | 'center' | 'left';
  wrapText: boolean;
  customElements: InvoiceDesignerElement[];
}

const toCopyDraft = (cfg: InvoiceCopyPrintSettings): CopyDraftStrings => ({
  marginTopMm: String(cfg.marginTopMm),
  marginBottomMm: String(cfg.marginBottomMm),
  marginRightMm: String(cfg.marginRightMm),
  marginLeftMm: String(cfg.marginLeftMm),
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
  textAlign: cfg.textAlign,
  numberAlign: cfg.numberAlign,
  wrapText: cfg.wrapText,
  customElements: Array.isArray(cfg.customElements) ? cfg.customElements.map((el) => ({ ...el })) : [],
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
  onDraftChange,
}) => {
  const { t } = usePreferences();
  const [internalRole, setInternalRole] = useState<'rep' | 'customer'>('rep');
  const activeRole = controlledRole ?? internalRole;
  const setActiveRole = (role: 'rep' | 'customer') => {
    setInternalRole(role);
    onActiveRoleChange?.(role);
  };

  const [repDraft, setRepDraft] = useState<CopyDraftStrings>(() => toCopyDraft(repValue));
  const [customerDraft, setCustomerDraft] = useState<CopyDraftStrings>(() => toCopyDraft(customerValue));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [past, setPast] = useState<Array<{ rep: CopyDraftStrings; customer: CopyDraftStrings }>>([]);
  const [future, setFuture] = useState<Array<{ rep: CopyDraftStrings; customer: CopyDraftStrings }>>([]);
  const [dragIdx, setDragIdx] = useState<number | null>(null);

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
          textAlign: d.textAlign,
          numberAlign: d.numberAlign,
          wrapText: d.wrapText,
          customElements: d.customElements,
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

  const addDesignerElement = (type: InvoiceDesignerElement['type']) => {
    const newEl: InvoiceDesignerElement = {
      id: `el_${Date.now()}_${Math.floor(Math.random() * 999)}`,
      type,
      text: type === 'text' ? t('نص مخصص للفاتورة', 'Custom invoice text') : type === 'box' ? t('ملاحظة هامة للعميل', 'Important customer note') : '',
      imageUrl: '',
      align: 'center',
      fontSizePx: 10,
      bold: type === 'box',
      color: '#0B224C',
      widthPct: type === 'image' ? 40 : 100,
      heightPx: type === 'divider' ? 1 : 48,
      visible: true,
    };
    updateActive({ customElements: [...activeDraft.customElements, newEl] });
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

      {/* Alignment & Wrap */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-end">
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

      {/* Column Widths */}
      <div className="space-y-1">
        <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-slate-700 dark:text-[#CBD9EE]">
          <span>
            {activeRole === 'customer'
              ? t('عرض كل عمود لفاتورة العميل المجمعة (%) — 4 أعمدة', 'Customer Invoice Column Widths (%) — 4 Columns')
              : t('عرض كل عمود لفاتورة المندوب التفصيلية (%) — 7 أعمدة', 'Rep Invoice Column Widths (%) — 7 Columns')}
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
          {columnLabels.map((label, idx) => {
            const err = errors[`${activeRole}.col.${idx}`];
            return (
              <label
                key={idx}
                className={`flex flex-col gap-0.5 rounded-md border px-2 py-1 bg-white dark:bg-[#132544] ${
                  err ? 'border-rose-500' : 'border-slate-200 dark:border-[#21375C]'
                }`}
              >
                <span className="truncate font-bold text-[10.5px]">{label}</span>
                <input
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  value={activeDraft.columnWidthsPct[idx] ?? ''}
                  onChange={(e) => updateColumnWidth(idx, e.target.value)}
                  className="w-full rounded border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#081326] px-1.5 py-0.5 text-center font-mono text-xs"
                />
                {err && <span className="text-[9.5px] text-rose-600">{err}</span>}
              </label>
            );
          })}
        </div>
      </div>

      {/* Real Drag & Drop Custom Elements Designer */}
      <div className="pt-3 border-t border-slate-200 dark:border-[#21375C] space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h5 className="text-xs font-black text-[#0B224C] dark:text-[#E8B838]">
              {t('مصمم عناصر الفاتورة الإضافية (سحب وإفلات)', 'Invoice Custom Elements Designer (Drag & Drop)')}
            </h5>
            <p className="text-[10.5px] text-slate-500 dark:text-[#97AECE]">
              {t('أضف نصوصاً أو مربعات ملاحظات أو فواصل أو صوراً، ورتّبها بالسحب والإفلات لتظهر في المعاينة والطباعة الفعلية.', 'Add text, note boxes, dividers, or images and drag to reorder identically in preview and print.')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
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
                      {el.type === 'text'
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

                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                  {(el.type === 'text' || el.type === 'box') && (
                    <label className="sm:col-span-6 flex flex-col gap-0.5 font-bold text-[10.5px]">
                      <span>{t('النص', 'Text')}</span>
                      <input
                        type="text"
                        value={el.text || ''}
                        onChange={(e) => updateDesignerElement(el.id, { text: e.target.value })}
                        className="h-8 rounded border border-slate-300 px-2 text-xs bg-white dark:bg-[#081326]"
                      />
                    </label>
                  )}
                  {el.type === 'image' && (
                    <label className="sm:col-span-6 flex flex-col gap-0.5 font-bold text-[10.5px]">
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
                    <span>{t('المحاذاة', 'Align')}</span>
                    <select
                      value={el.align || 'center'}
                      onChange={(e) => updateDesignerElement(el.id, { align: e.target.value as any })}
                      className="h-8 rounded border border-slate-300 px-1.5 bg-white dark:bg-[#081326]"
                    >
                      <option value="right">{t('يمين', 'Right')}</option>
                      <option value="center">{t('وسط', 'Center')}</option>
                      <option value="left">{t('يسار', 'Left')}</option>
                    </select>
                  </label>
                  <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                    <span>{t('اللون', 'Color')}</span>
                    <input
                      type="color"
                      value={el.color || '#0B224C'}
                      onChange={(e) => updateDesignerElement(el.id, { color: e.target.value })}
                      className="h-8 w-full rounded border border-slate-300 cursor-pointer"
                    />
                  </label>
                  {(el.type === 'text' || el.type === 'box') && (
                    <>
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
                  {(el.type === 'image' || el.type === 'divider') && (
                    <label className="sm:col-span-2 flex flex-col gap-0.5 font-bold text-[10.5px]">
                      <span>{el.type === 'divider' ? t('السمك px', 'Thickness') : t('الارتفاع px', 'Height px')}</span>
                      <input
                        type="number"
                        min={el.type === 'divider' ? 1 : 20}
                        max={el.type === 'divider' ? 8 : 200}
                        value={el.heightPx ?? (el.type === 'divider' ? 1 : 48)}
                        onChange={(e) => updateDesignerElement(el.id, { heightPx: Number(e.target.value) || (el.type === 'divider' ? 1 : 48) })}
                        className="h-8 rounded border border-slate-300 px-1.5 font-mono text-center bg-white dark:bg-[#081326]"
                      />
                    </label>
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
