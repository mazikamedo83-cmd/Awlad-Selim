import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Printer,
  RefreshCw,
  Scissors,
  ShieldCheck,
  Usb,
  Wifi,
  Bluetooth,
  FileText,
} from 'lucide-react';
import { usePreferences } from '../../../context/PreferencesContext';
import type { SystemSettings, ThermalPrinterSettings, ThermalTransportMode } from '../../../types';
import {
  XPRINTER_PRINT_WIDTH_MM_58,
  XPRINTER_PRINT_WIDTH_MM_80,
  XPRINTER_TARGET_MODEL,
  type DetectedPrinterInfo,
} from '../../../utils/thermalPrinterConfig';
import {
  discoverAvailablePrinters,
  requestAndroidUsbPrinterPermission,
  runThermalTestPrint,
  type PrinterDiscoverySnapshot,
} from '../../../services/thermalPrintService';

export interface ThermalPrinterSettingsPanelProps {
  value: ThermalPrinterSettings;
  defaultPrintMode: 'a4' | 'thermal80' | 'thermal58';
  onDefaultPrintModeChange: (mode: 'a4' | 'thermal80' | 'thermal58') => void;
  companySettings: SystemSettings;
  resetSignal?: number;
  onDraftChange: (
    parsed: ThermalPrinterSettings | null,
    errors: Record<string, string>,
    isDirty: boolean
  ) => void;
}

interface ThermalDraftStrings {
  paperWidthMm: string;
  printableWidthMm: string;
  fontScalePct: string;
  copies: string;
  bottomFeedMm: string;
}

const toDraftStrings = (cfg: ThermalPrinterSettings): ThermalDraftStrings => ({
  paperWidthMm: String(cfg.paperWidthMm),
  printableWidthMm: String(cfg.printableWidthMm),
  fontScalePct: String(Math.round(cfg.fontScale * 100)),
  copies: String(cfg.copies),
  bottomFeedMm: String(cfg.bottomFeedMm),
});

const parseNumberStrict = (raw: string): number | null => {
  const cleaned = raw.trim().replace(',', '.');
  if (cleaned === '' || cleaned === '-' || cleaned === '.') return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
};

const CONN_LABELS_AR: Record<DetectedPrinterInfo['connectionType'], string> = {
  usb: 'USB مباشر',
  usb_otg: 'USB OTG',
  lan: 'شبكة LAN',
  bluetooth: 'بلوتوث',
  virtual: 'طابعة افتراضية / PDF',
  system: 'تعريف نظام',
  unknown: 'غير محدد',
};

const CONN_LABELS_EN: Record<DetectedPrinterInfo['connectionType'], string> = {
  usb: 'Direct USB',
  usb_otg: 'USB OTG',
  lan: 'LAN Network',
  bluetooth: 'Bluetooth',
  virtual: 'Virtual / PDF',
  system: 'OS Driver',
  unknown: 'Unknown',
};

export const ThermalPrinterSettingsPanel: React.FC<ThermalPrinterSettingsPanelProps> = ({
  value,
  defaultPrintMode,
  onDefaultPrintModeChange,
  companySettings,
  resetSignal = 0,
  onDraftChange,
}) => {
  const { t, language } = usePreferences();
  const lang: 'ar' | 'en' = language === 'en' ? 'en' : 'ar';

  // Pure raw string Draft State — NEVER clamps or overwrites while typing
  const [draftNums, setDraftNums] = useState<ThermalDraftStrings>(() => toDraftStrings(value));
  const [draftMeta, setDraftMeta] = useState({
    defaultPrinterName: value.defaultPrinterName || '',
    density: value.density,
    autoCut: value.autoCut,
    silentPrint: value.silentPrint,
    transportMode: value.transportMode,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const lastResetRef = useRef<number>(resetSignal);
  const lastValueSigRef = useRef<string>(JSON.stringify(value));
  const dirtyRef = useRef<boolean>(false);

  const [discovery, setDiscovery] = useState<PrinterDiscoverySnapshot | null>(null);
  const [loadingPrinters, setLoadingPrinters] = useState(false);
  const [testingPrint, setTestingPrint] = useState(false);
  const [requestingUsb, setRequestingUsb] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warn'; text: string } | null>(null);

  const validateAndBuild = useCallback(
    (nums: ThermalDraftStrings, meta: typeof draftMeta): { parsed: ThermalPrinterSettings | null; errs: Record<string, string> } => {
      const errs: Record<string, string> = {};
      const paperW = parseNumberStrict(nums.paperWidthMm);
      if (paperW === null || paperW < 20 || paperW > 420) {
        errs.paperWidthMm = t(
          'أدخل عرض ورق اسمي صحيح بين 20 و 420 مم.',
          'Enter a valid nominal paper width between 20 and 420 mm.'
        );
      }
      const printW = parseNumberStrict(nums.printableWidthMm);
      if (printW === null || printW < 20) {
        errs.printableWidthMm = t(
          'عرض الطباعة الفعلي يجب أن يكون 20 مم على الأقل.',
          'Printable width must be at least 20 mm.'
        );
      } else if (paperW !== null && printW > paperW) {
        errs.printableWidthMm = t(
          `عرض الطباعة الفعلي (${printW} مم) لا يمكن أن يتجاوز عرض الورق الاسمي (${paperW} مم).`,
          `Printable width (${printW} mm) cannot exceed nominal paper width (${paperW} mm).`
        );
      }
      const fontPct = parseNumberStrict(nums.fontScalePct);
      if (fontPct === null || fontPct < 60 || fontPct > 200) {
        errs.fontScalePct = t(
          'نسبة تكبير الخط يجب أن تكون بين 60% و 200%.',
          'Font scale must be between 60% and 200%.'
        );
      }
      const copies = parseNumberStrict(nums.copies);
      if (copies === null || !Number.isInteger(copies) || copies < 1 || copies > 20) {
        errs.copies = t(
          'عدد النسخ يجب أن يكون عدداً صحيحاً بين 1 و 20.',
          'Copies must be an integer between 1 and 20.'
        );
      }
      const feed = parseNumberStrict(nums.bottomFeedMm);
      if (feed === null || feed < 0 || feed > 50) {
        errs.bottomFeedMm = t(
          'تغذية الأمان قبل القص يجب أن تكون بين 0 و 50 مم.',
          'Trailing feed before cut must be between 0 and 50 mm.'
        );
      }

      if (Object.keys(errs).length > 0) {
        return { parsed: null, errs };
      }

      const parsed: ThermalPrinterSettings = {
        targetModel: XPRINTER_TARGET_MODEL,
        defaultPrinterName: meta.defaultPrinterName,
        paperWidthMm: Math.round(paperW! * 10) / 10,
        printableWidthMm: Math.round(printW! * 10) / 10,
        fontScale: Math.round((fontPct! / 100) * 100) / 100,
        density: meta.density,
        copies: copies!,
        autoCut: meta.autoCut,
        bottomFeedMm: Math.round(feed! * 10) / 10,
        useArabicRasterForEscPos: value.useArabicRasterForEscPos ?? true,
        silentPrint: meta.silentPrint,
        transportMode: meta.transportMode,
        dpi: value.dpi || 203,
        updatedAt: value.updatedAt,
      };
      return { parsed, errs: {} };
    },
    [t, value.updatedAt, value.useArabicRasterForEscPos, value.dpi]
  );

  // Sync from external value ONLY when explicitly reset OR when user is not editing dirty draft
  useEffect(() => {
    const nextSig = JSON.stringify(value);
    const isExplicitReset = resetSignal !== lastResetRef.current;
    if (isExplicitReset || (!dirtyRef.current && nextSig !== lastValueSigRef.current)) {
      lastResetRef.current = resetSignal;
      lastValueSigRef.current = nextSig;
      dirtyRef.current = false;
      const nextNums = toDraftStrings(value);
      const nextMeta = {
        defaultPrinterName: value.defaultPrinterName || '',
        density: value.density,
        autoCut: value.autoCut,
        silentPrint: value.silentPrint,
        transportMode: value.transportMode,
      };
      setDraftNums(nextNums);
      setDraftMeta(nextMeta);
      const { parsed, errs } = validateAndBuild(nextNums, nextMeta);
      setErrors(errs);
      onDraftChange(parsed, errs, false);
    }
  }, [value, resetSignal, validateAndBuild, onDraftChange]);

  const emitChange = (nextNums: ThermalDraftStrings, nextMeta: typeof draftMeta) => {
    dirtyRef.current = true;
    setDraftNums(nextNums);
    setDraftMeta(nextMeta);
    const { parsed, errs } = validateAndBuild(nextNums, nextMeta);
    setErrors(errs);
    onDraftChange(parsed, errs, true);
  };

  const scanPrinters = useCallback(async () => {
    setLoadingPrinters(true);
    try {
      const snap = await discoverAvailablePrinters(draftMeta.defaultPrinterName);
      setDiscovery(snap);
      if (snap.error) {
        setFeedback({ type: 'error', text: snap.error });
      }
    } finally {
      setLoadingPrinters(false);
    }
  }, [draftMeta.defaultPrinterName]);

  useEffect(() => {
    void scanPrinters();
  }, [scanPrinters]);

  const handlePaperPreset = (mode: 'thermal80' | 'thermal58' | 'a4') => {
    onDefaultPrintModeChange(mode);
    if (mode === 'thermal80') {
      emitChange(
        {
          ...draftNums,
          paperWidthMm: '80',
          printableWidthMm:
            parseNumberStrict(draftNums.printableWidthMm) !== null &&
            parseNumberStrict(draftNums.printableWidthMm)! <= 80 &&
            parseNumberStrict(draftNums.paperWidthMm) === 80
              ? draftNums.printableWidthMm
              : String(XPRINTER_PRINT_WIDTH_MM_80),
        },
        draftMeta
      );
    } else if (mode === 'thermal58') {
      emitChange(
        {
          ...draftNums,
          paperWidthMm: '58',
          printableWidthMm: String(XPRINTER_PRINT_WIDTH_MM_58),
        },
        draftMeta
      );
    }
  };

  const handleRequestUsb = async (printer: DetectedPrinterInfo) => {
    setRequestingUsb(printer.name);
    setFeedback(null);
    try {
      const res = await requestAndroidUsbPrinterPermission(printer.name);
      if (res.granted) {
        setFeedback({
          type: 'success',
          text: t('تم منح صلاحية USB للطابعة بنجاح.', 'USB permission granted for printer.'),
        });
        await scanPrinters();
      } else {
        setFeedback({
          type: 'error',
          text: res.error || t('لم يتم منح صلاحية الوصول للطابعة عبر USB OTG.', 'USB OTG permission was denied.'),
        });
      }
    } finally {
      setRequestingUsb(null);
    }
  };

  const handleTestPrint = async () => {
    const { parsed, errs } = validateAndBuild(draftNums, draftMeta);
    if (!parsed) {
      setErrors(errs);
      setFeedback({
        type: 'error',
        text: t('صحح القيم الرقمية غير الصالحة قبل إرسال ورقة الاختبار.', 'Fix invalid numeric values before running test print.'),
      });
      return;
    }
    setTestingPrint(true);
    setFeedback(null);
    try {
      const targetName = parsed.defaultPrinterName || discovery?.matchedPrinter?.name || '';
      const connLabel = discovery?.matchedPrinter
        ? lang === 'en'
          ? CONN_LABELS_EN[discovery.matchedPrinter.connectionType]
          : CONN_LABELS_AR[discovery.matchedPrinter.connectionType]
        : t('تعريف النظام / معاينة المتصفح', 'OS Driver / Browser Print');
      const res = await runThermalTestPrint({
        settings: companySettings,
        printerSettings: parsed,
        printerName: targetName || undefined,
        connectionLabel: connLabel,
        lang,
      });
      if (res.ok) {
        setFeedback({
          type: 'success',
          text: t(
            'تم إرسال ورقة اختبار الطباعة — تحقّق من وضوح العربية والعرض الفعلي والقص التلقائي (عند توفر طابعة فعلية).',
            'Test receipt dispatched — verify Arabic shaping, actual printable width, and auto-cut on physical printer.'
          ),
        });
      } else {
        setFeedback({
          type: 'error',
          text: res.error || t('فشل إرسال ورقة الاختبار للطابعة.', 'Failed to send test receipt to printer.'),
        });
      }
    } finally {
      setTestingPrint(false);
    }
  };

  const matched = discovery?.matchedPrinter || null;

  return (
    <div
      data-testid="thermal-printer-settings-panel"
      className="bg-slate-50 dark:bg-[#0B162C] border border-slate-200 dark:border-[#21375C] rounded-lg p-3 space-y-3"
    >
      {/* Header & Status */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-[#21375C] pb-2">
        <div className="flex items-center gap-2">
          <Printer className="w-4 h-4 text-[#001868] dark:text-[#85B8FF] shrink-0" />
          <div>
            <div className="text-xs font-black text-slate-900 dark:text-[#F3F7FC]">
              {t(`إعدادات الطابعة الحرارية الأساسية (${XPRINTER_TARGET_MODEL})`, `Primary Thermal Printer (${XPRINTER_TARGET_MODEL})`)}
            </div>
            <p className="text-[10.5px] text-slate-500 dark:text-[#97AECE]">
              {t(
                'الوضع الافتراضي عند التثبيت النظيف: 80mm حراري · يمكنك تعديل العرض الفعلي بحرية (مثل 55 مم على ورق 80 مم) دون ارتداد الرقم.',
                'Clean-install default: 80mm thermal · Freely edit printable width (e.g. 55mm on 80mm roll) with zero number reversion.'
              )}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {matched ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                {matched.isXpQ805k
                  ? t('متصلة: XP-Q805K', 'Connected: XP-Q805K')
                  : `${t('متصلة:', 'Connected:')} ${matched.displayName}`}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>
                {discovery?.canEnumerateHardware
                  ? t('XP-Q805K غير متصلة حالياً', 'XP-Q805K not currently detected')
                  : t('الطباعة عبر نافذة المتصفح/النظام', 'Browser / OS Print Dialog')}
              </span>
            </span>
          )}
          <button
            type="button"
            onClick={() => void scanPrinters()}
            disabled={loadingPrinters}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] hover:bg-slate-100 text-[11px] font-bold text-slate-700 dark:text-[#DCE6F5] cursor-pointer disabled:opacity-60"
          >
            {loadingPrinters ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
            <span>{t('فحص الطابعات', 'Refresh Printers')}</span>
          </button>
          <button
            type="button"
            onClick={() => void handleTestPrint()}
            disabled={testingPrint}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-[#001868] hover:bg-[#002888] text-white text-[11px] font-bold cursor-pointer disabled:opacity-60"
          >
            {testingPrint ? <Loader2 className="w-3 h-3 animate-spin" /> : <Printer className="w-3 h-3" />}
            <span>{t('اختبار الطابعة', 'Test Print')}</span>
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-md border px-2.5 py-1.5 text-[11px] font-bold flex items-center justify-between gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : feedback.type === 'warn'
              ? 'bg-amber-50 border-amber-200 text-amber-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline text-[10px] cursor-pointer">
            {t('إخفاء', 'Dismiss')}
          </button>
        </div>
      )}

      {/* Default Paper Size Presets */}
      <div>
        <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
          {t('مقاس الورق الافتراضي عند إصدار الفواتير:', 'Default Paper Size for New Invoices:')}
        </label>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5">
          <button
            type="button"
            onClick={() => handlePaperPreset('thermal80')}
            className={`py-1.5 px-2.5 border rounded-md font-bold transition-all cursor-pointer ${
              defaultPrintMode === 'thermal80'
                ? 'bg-[#001868] text-white border-[#001868] shadow-xs'
                : 'bg-white dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E]'
            }`}
          >
            {t('حراري 80 مم (XP-Q805K — افتراضي)', 'Thermal 80mm (XP-Q805K — Default)')}
          </button>
          <button
            type="button"
            onClick={() => handlePaperPreset('thermal58')}
            className={`py-1.5 px-2.5 border rounded-md font-bold transition-all cursor-pointer ${
              defaultPrintMode === 'thermal58'
                ? 'bg-[#001868] text-white border-[#001868] shadow-xs'
                : 'bg-white dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E]'
            }`}
          >
            {t('حراري 58 مم', 'Thermal 58mm')}
          </button>
          <button
            type="button"
            onClick={() => handlePaperPreset('a4')}
            className={`py-1.5 px-2.5 border rounded-md font-bold transition-all cursor-pointer ${
              defaultPrintMode === 'a4'
                ? 'bg-[#001868] text-white border-[#001868] shadow-xs'
                : 'bg-white dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] border-slate-300 dark:border-[#2A436E]'
            }`}
          >
            {t('ورق قياسي A4', 'Standard A4')}
          </button>
        </div>
      </div>

      {/* Main Controls Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
        {/* Default Printer Selector */}
        <div className="sm:col-span-2 lg:col-span-1">
          <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-0.5">
            {t('الطابعة الافتراضية على هذا الجهاز:', 'Default Printer (This Device):')}
          </label>
          <select
            value={draftMeta.defaultPrinterName}
            onChange={(e) => emitChange(draftNums, { ...draftMeta, defaultPrinterName: e.target.value })}
            className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] rounded-md px-2 text-xs font-semibold"
          >
            <option value="">
              {t('تلقائي — Xprinter XP-Q805K عند توفرها', 'Auto — Xprinter XP-Q805K when connected')}
            </option>
            {(discovery?.printers || []).map((p) => (
              <option key={p.name} value={p.name}>
                {p.displayName} [{lang === 'en' ? CONN_LABELS_EN[p.connectionType] : CONN_LABELS_AR[p.connectionType]}]
              </option>
            ))}
          </select>
        </div>

        {/* Nominal Paper Width */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-0.5">
            {t('عرض الورق الاسمي (مم):', 'Nominal Paper Width (mm):')}
          </label>
          <input
            type="text"
            inputMode="decimal"
            dir="ltr"
            data-testid="thermal-paper-width-input"
            value={draftNums.paperWidthMm}
            onChange={(e) => emitChange({ ...draftNums, paperWidthMm: e.target.value }, draftMeta)}
            className={`w-full h-8 border bg-white dark:bg-[#081326] rounded-md px-2 font-mono ${
              errors.paperWidthMm ? 'border-rose-500 ring-1 ring-rose-300' : 'border-slate-300 dark:border-[#2A436E]'
            }`}
          />
          {errors.paperWidthMm && <p className="text-[10px] font-bold text-rose-600 mt-0.5">{errors.paperWidthMm}</p>}
        </div>

        {/* Actual Printable Width */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-0.5">
            {t('عرض الطباعة الفعلي (مم):', 'Actual Printable Width (mm):')}
          </label>
          <input
            type="text"
            inputMode="decimal"
            dir="ltr"
            data-testid="thermal-printable-width-input"
            value={draftNums.printableWidthMm}
            onChange={(e) => emitChange({ ...draftNums, printableWidthMm: e.target.value }, draftMeta)}
            className={`w-full h-8 border bg-white dark:bg-[#081326] rounded-md px-2 font-mono ${
              errors.printableWidthMm ? 'border-rose-500 ring-1 ring-rose-300' : 'border-slate-300 dark:border-[#2A436E]'
            }`}
          />
          {errors.printableWidthMm && (
            <p className="text-[10px] font-bold text-rose-600 mt-0.5">{errors.printableWidthMm}</p>
          )}
        </div>

        {/* Font Scale (%) */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-0.5">
            {t('نسبة تكبير الخط (%):', 'Font Scale (%):')}
          </label>
          <input
            type="text"
            inputMode="decimal"
            dir="ltr"
            data-testid="thermal-font-scale-input"
            value={draftNums.fontScalePct}
            onChange={(e) => emitChange({ ...draftNums, fontScalePct: e.target.value }, draftMeta)}
            className={`w-full h-8 border bg-white dark:bg-[#081326] rounded-md px-2 font-mono ${
              errors.fontScalePct ? 'border-rose-500 ring-1 ring-rose-300' : 'border-slate-300 dark:border-[#2A436E]'
            }`}
          />
          {errors.fontScalePct && <p className="text-[10px] font-bold text-rose-600 mt-0.5">{errors.fontScalePct}</p>}
        </div>

        {/* Print Density */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-0.5">
            {t('كثافة الطباعة الحرارية:', 'Thermal Print Density:')}
          </label>
          <select
            value={draftMeta.density}
            onChange={(e) => emitChange(draftNums, { ...draftMeta, density: Number(e.target.value) as 1 | 2 | 3 | 4 })}
            className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] rounded-md px-2 text-xs font-semibold"
          >
            <option value={1}>{t('خفيف (1)', 'Light (1)')}</option>
            <option value={2}>{t('قياسي متوازن (2)', 'Normal Balanced (2)')}</option>
            <option value={3}>{t('داكن واضح (3)', 'Dark Clear (3)')}</option>
            <option value={4}>{t('داكن جداً (4)', 'Extra Dark (4)')}</option>
          </select>
        </div>

        {/* Copies */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-0.5">
            {t('عدد النسخ (1 - 20):', 'Copies (1 - 20):')}
          </label>
          <input
            type="text"
            inputMode="numeric"
            dir="ltr"
            data-testid="thermal-copies-input"
            value={draftNums.copies}
            onChange={(e) => emitChange({ ...draftNums, copies: e.target.value }, draftMeta)}
            className={`w-full h-8 border bg-white dark:bg-[#081326] rounded-md px-2 font-mono ${
              errors.copies ? 'border-rose-500 ring-1 ring-rose-300' : 'border-slate-300 dark:border-[#2A436E]'
            }`}
          />
          {errors.copies && <p className="text-[10px] font-bold text-rose-600 mt-0.5">{errors.copies}</p>}
        </div>

        {/* Bottom Feed before Auto-Cut */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-0.5">
            {t('تغذية أمان قبل القص (مم):', 'Trailing Feed Before Cut (mm):')}
          </label>
          <input
            type="text"
            inputMode="decimal"
            dir="ltr"
            data-testid="thermal-bottom-feed-input"
            value={draftNums.bottomFeedMm}
            onChange={(e) => emitChange({ ...draftNums, bottomFeedMm: e.target.value }, draftMeta)}
            className={`w-full h-8 border bg-white dark:bg-[#081326] rounded-md px-2 font-mono ${
              errors.bottomFeedMm ? 'border-rose-500 ring-1 ring-rose-300' : 'border-slate-300 dark:border-[#2A436E]'
            }`}
          />
          {errors.bottomFeedMm && <p className="text-[10px] font-bold text-rose-600 mt-0.5">{errors.bottomFeedMm}</p>}
        </div>

        {/* Transport Mode */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE] mb-0.5">
            {t('وضع الاتصال والإرسال:', 'Print Transport Mode:')}
          </label>
          <select
            value={draftMeta.transportMode}
            onChange={(e) => emitChange(draftNums, { ...draftMeta, transportMode: e.target.value as ThermalTransportMode })}
            className="w-full h-8 border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#081326] rounded-md px-2 text-xs font-semibold"
          >
            <option value="auto">{t('تلقائي (تعريف النظام + بديل آمن)', 'Auto (OS Driver + Safe Fallback)')}</option>
            <option value="driver">{t('تعريف النظام الرسمي (Windows/Android)', 'Official OS Driver')}</option>
            <option value="escpos_raster">{t('ESC/POS Raster مباشر (عربي رسومي)', 'Direct ESC/POS Raster (Arabic Bitmap)')}</option>
          </select>
        </div>

        {/* Toggles */}
        <div className="flex flex-col justify-center gap-1.5 pt-1">
          <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800 dark:text-[#DCE6F5] cursor-pointer">
            <input
              type="checkbox"
              checked={draftMeta.autoCut}
              onChange={(e) => emitChange(draftNums, { ...draftMeta, autoCut: e.target.checked })}
              className="rounded border-slate-300"
            />
            <Scissors className="w-3.5 h-3.5 text-[#001868] dark:text-[#85B8FF]" />
            <span>{t('تفعيل القص التلقائي (Auto Cutter)', 'Enable Auto Cutter')}</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800 dark:text-[#DCE6F5] cursor-pointer">
            <input
              type="checkbox"
              checked={draftMeta.silentPrint}
              onChange={(e) => emitChange(draftNums, { ...draftMeta, silentPrint: e.target.checked })}
              className="rounded border-slate-300"
            />
            <span>{t('طباعة صامتة عند وجود طابعة متصلة', 'Silent print when printer connected')}</span>
          </label>
        </div>
      </div>

      {/* Connected Printers Discovery List */}
      {discovery && discovery.printers.length > 0 && (
        <div className="border-t border-slate-200 dark:border-[#21375C] pt-2 space-y-1.5">
          <div className="text-[11px] font-bold text-slate-700 dark:text-[#CBD9EE]">
            {t(`الطابعات المكتشفة فعلياً (${discovery.printers.length}):`, `Detected Printers (${discovery.printers.length}):`)}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
            {discovery.printers.map((p) => {
              const Icon =
                p.connectionType === 'usb' || p.connectionType === 'usb_otg'
                  ? Usb
                  : p.connectionType === 'lan'
                  ? Wifi
                  : p.connectionType === 'bluetooth'
                  ? Bluetooth
                  : FileText;
              const isSelected =
                draftMeta.defaultPrinterName === p.name ||
                (!draftMeta.defaultPrinterName && matched?.name === p.name);
              return (
                <div
                  key={p.name}
                  className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                    isSelected
                      ? 'bg-blue-50 dark:bg-[#132544] border-[#001868]/50'
                      : 'bg-white dark:bg-[#081326] border-slate-200 dark:border-[#21375C]'
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${p.isXpQ805k ? 'text-emerald-700' : 'text-slate-500'}`} />
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 dark:text-[#F3F7FC] truncate">
                        {p.displayName} {p.isXpQ805k && <span className="text-emerald-700">(XP-Q805K)</span>}
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">
                        {lang === 'en' ? CONN_LABELS_EN[p.connectionType] : CONN_LABELS_AR[p.connectionType]}
                        {p.portName ? ` · ${p.portName}` : ''}
                        {p.status ? ` · ${p.status}` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {p.platform === 'android' && p.isUsb && !p.hasPermission && (
                      <button
                        type="button"
                        disabled={requestingUsb === p.name}
                        onClick={() => void handleRequestUsb(p)}
                        className="px-2 py-0.5 rounded bg-amber-600 text-white text-[10px] font-bold cursor-pointer"
                      >
                        {requestingUsb === p.name ? '...' : t('منح إذن USB', 'Grant USB')}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => emitChange(draftNums, { ...draftMeta, defaultPrinterName: p.name })}
                      className={`px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${
                        isSelected
                          ? 'bg-[#001868] text-white'
                          : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                      }`}
                    >
                      {isSelected ? t('محددة', 'Selected') : t('اختيار', 'Select')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Honest Arabic Raster & Platform Notice */}
      <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50/70 dark:bg-[#0D1A33] dark:border-[#21375C] px-2.5 py-1.5 text-[10.5px] text-[#011E58] dark:text-[#B5C9E8]">
        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#003589] dark:text-[#85B8FF]" />
        <span>
          {t(
            'تُحفظ هذه القيم مركزياً في PostgreSQL فقط عند الضغط على «حفظ الإعدادات» أسفل الصفحة، ولا يتم تعديل أي رقم أثناء الكتابة. لا يُرسل نص عربي خام عبر ESC/POS أبداً.',
            'Values are persisted to PostgreSQL only when clicking "Save Settings" below, and never snap back while typing. Raw unshaped Arabic bytes are never sent over ESC/POS.'
          )}
        </span>
      </div>
    </div>
  );
};
