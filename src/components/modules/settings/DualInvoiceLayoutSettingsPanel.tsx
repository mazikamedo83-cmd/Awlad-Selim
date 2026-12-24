import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, SlidersHorizontal, Users } from 'lucide-react';
import { usePreferences } from '../../../context/PreferencesContext';
import type { InvoiceCopyPrintSettings } from '../../../utils/dualInvoicePrint';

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
});

const parseStrict = (raw: string): number | null => {
  const cleaned = raw.trim().replace(',', '.');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

/**
 * Independent Rep (7 cols) & Customer (5 cols) Dual Invoice print layout editor.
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

  const emitBoth = (nextRep: CopyDraftStrings, nextCust: CopyDraftStrings) => {
    dirtyRef.current = true;
    setRepDraft(nextRep);
    setCustomerDraft(nextCust);
    const rRes = validateCopy(nextRep, 'rep');
    const cRes = validateCopy(nextCust, 'customer');
    const mergedErrs = { ...rRes.errs, ...cRes.errs };
    setErrors(mergedErrs);
    onDraftChange({ rep: rRes.parsed, customer: cRes.parsed, errors: mergedErrs, isDirty: true });
  };

  const activeDraft = activeRole === 'rep' ? repDraft : customerDraft;

  const updateActive = (patch: Partial<CopyDraftStrings>) => {
    if (activeRole === 'rep') {
      emitBoth({ ...repDraft, ...patch }, customerDraft);
    } else {
      emitBoth(repDraft, { ...customerDraft, ...patch });
    }
  };

  const updateColumnWidth = (idx: number, rawVal: string) => {
    const nextCols = [...activeDraft.columnWidthsPct];
    nextCols[idx] = rawVal;
    updateActive({ columnWidthsPct: nextCols });
  };

  const columnLabels =
    activeRole === 'customer'
      ? [
          t('م', '#'),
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

        <div className="flex items-center gap-1 bg-white dark:bg-[#132544] p-0.5 rounded-lg border border-slate-200 dark:border-[#21375C]">
          <button
            type="button"
            onClick={() => setActiveRole('rep')}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-bold cursor-pointer transition-colors ${
              activeRole === 'rep'
                ? 'bg-[#001868] text-white'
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
                ? 'bg-[#001868] text-white'
                : 'text-slate-700 dark:text-[#CBD9EE] hover:bg-slate-100'
            }`}
          >
            <Users className="w-3.5 h-3.5" />
            <span>{t('فاتورة العميل (5 أعمدة)', 'Customer Copy (5 cols)')}</span>
          </button>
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
              ? t('عرض كل عمود لفاتورة العميل المجمعة (%) — 5 أعمدة', 'Customer Invoice Column Widths (%) — 5 Columns')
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
        <div className={`grid grid-cols-2 ${activeRole === 'customer' ? 'sm:grid-cols-5' : 'sm:grid-cols-4 lg:grid-cols-7'} gap-2`}>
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
    </div>
  );
};
