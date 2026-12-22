import React, { useCallback, useEffect, useState } from 'react';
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
  DEFAULT_THERMAL_PRINTER_SETTINGS,
  normalizeThermalPrinterSettings,
  saveLocalPrinterSettings,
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

interface ThermalPrinterSettingsPanelProps {
  formData: SystemSettings;
  onChangeFormData: (next: SystemSettings) => void;
}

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
  formData,
  onChangeFormData,
}) => {
  const { t, language } = usePreferences();
  const lang: 'ar' | 'en' = language === 'en' ? 'en' : 'ar';

  const cfg: ThermalPrinterSettings = normalizeThermalPrinterSettings(
    formData.extraSettings?.thermalPrinter || DEFAULT_THERMAL_PRINTER_SETTINGS
  );

  const [discovery, setDiscovery] = useState<PrinterDiscoverySnapshot | null>(null);
  const [loadingPrinters, setLoadingPrinters] = useState(false);
  const [testingPrint, setTestingPrint] = useState(false);
  const [requestingUsb, setRequestingUsb] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'warn'; text: string } | null>(null);

  const scanPrinters = useCallback(async () => {
    setLoadingPrinters(true);
    try {
      const snap = await discoverAvailablePrinters(cfg.defaultPrinterName);
      setDiscovery(snap);
      if (snap.error) {
        setFeedback({ type: 'error', text: snap.error });
      }
    } finally {
      setLoadingPrinters(false);
    }
  }, [cfg.defaultPrinterName]);

  useEffect(() => {
    void scanPrinters();
  }, [scanPrinters]);

  const updateThermalCfg = (patch: Partial<ThermalPrinterSettings>) => {
    const merged = normalizeThermalPrinterSettings({ ...cfg, ...patch, updatedAt: new Date().toISOString() });
    saveLocalPrinterSettings(merged);
    onChangeFormData({
      ...formData,
      extraSettings: {
        ...(formData.extraSettings || {}),
        thermalPrinter: merged,
      },
    });
  };

  const handlePaperWidthChange = (paperWidthMm: 80 | 58) => {
    updateThermalCfg({
      paperWidthMm,
      printableWidthMm: paperWidthMm === 58 ? XPRINTER_PRINT_WIDTH_MM_58 : XPRINTER_PRINT_WIDTH_MM_80,
    });
    onChangeFormData({
      ...formData,
      defaultPrintMode: paperWidthMm === 58 ? 'thermal58' : 'thermal80',
      extraSettings: {
        ...(formData.extraSettings || {}),
        thermalPrinter: normalizeThermalPrinterSettings({
          ...cfg,
          paperWidthMm,
          printableWidthMm: paperWidthMm === 58 ? XPRINTER_PRINT_WIDTH_MM_58 : XPRINTER_PRINT_WIDTH_MM_80,
          updatedAt: new Date().toISOString(),
        }),
      },
    });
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
    setTestingPrint(true);
    setFeedback(null);
    try {
      const targetName =
        cfg.defaultPrinterName || discovery?.matchedPrinter?.name || '';
      const connLabel = discovery?.matchedPrinter
        ? lang === 'en'
          ? CONN_LABELS_EN[discovery.matchedPrinter.connectionType]
          : CONN_LABELS_AR[discovery.matchedPrinter.connectionType]
        : t('تعريف النظام / معاينة المتصفح', 'OS Driver / Browser Print');
      const res = await runThermalTestPrint({
        settings: formData,
        printerSettings: cfg,
        printerName: targetName || undefined,
        connectionLabel: connLabel,
        lang,
      });
      if (res.ok) {
        setFeedback({
          type: 'success',
          text: t(
            'تم إرسال ورقة اختبار Xprinter XP-Q805K بنجاح — تحقّق من وضوح العربية وعدم قص الحواف والقص التلقائي.',
            'Xprinter XP-Q805K test receipt dispatched — verify Arabic shaping, edge borders, and auto-cut.'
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
    <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-3">
      {/* Header & Status Pill */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
        <div className="flex items-center gap-2">
          <Printer className="w-4 h-4 text-[#001868] shrink-0" />
          <div>
            <div className="text-xs font-black text-slate-900">
              {t(`إعدادات الطابعة الحرارية الأساسية (${XPRINTER_TARGET_MODEL})`, `Primary Thermal Printer (${XPRINTER_TARGET_MODEL})`)}
            </div>
            <p className="text-[10.5px] text-slate-500">
              {t('80mm Direct Thermal · عرض فعلي 72mm · 203 DPI · ESC/POS Raster عربي · قص تلقائي', '80mm Direct Thermal · 72mm printable · 203 DPI · Arabic-safe ESC/POS Raster · Auto Cutter')}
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
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-bold text-slate-700 cursor-pointer disabled:opacity-60"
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
            <span>{t('اختبار الطباعة', 'Test Print')}</span>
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

      {/* Main Controls Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
        {/* Default Printer */}
        <div className="sm:col-span-2 lg:col-span-1">
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            {t('الطابعة الافتراضية على هذا الجهاز:', 'Default Printer (This Device):')}
          </label>
          <select
            value={cfg.defaultPrinterName}
            onChange={(e) => updateThermalCfg({ defaultPrinterName: e.target.value })}
            className="w-full h-8 border border-slate-300 bg-white rounded-md px-2 text-xs font-semibold"
          >
            <option value="">
              {t('تلقائي — Xprinter XP-Q805K فقط عند توفرها', 'Auto — Xprinter XP-Q805K only if connected')}
            </option>
            {(discovery?.printers || []).map((p) => (
              <option key={p.name} value={p.name}>
                {p.displayName} [{lang === 'en' ? CONN_LABELS_EN[p.connectionType] : CONN_LABELS_AR[p.connectionType]}]
              </option>
            ))}
          </select>
        </div>

        {/* Paper Roll Width */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            {t('مقاس الورق الحراري:', 'Thermal Paper Width:')}
          </label>
          <div className="grid grid-cols-2 gap-1">
            <button
              type="button"
              onClick={() => handlePaperWidthChange(80)}
              className={`h-8 rounded-md border text-[11px] font-bold cursor-pointer ${
                cfg.paperWidthMm === 80 ? 'bg-[#001868] text-white border-[#001868]' : 'bg-white text-slate-700 border-slate-300'
              }`}
            >
              80mm (XP-Q805K)
            </button>
            <button
              type="button"
              onClick={() => handlePaperWidthChange(58)}
              className={`h-8 rounded-md border text-[11px] font-bold cursor-pointer ${
                cfg.paperWidthMm === 58 ? 'bg-[#001868] text-white border-[#001868]' : 'bg-white text-slate-700 border-slate-300'
              }`}
            >
              58mm
            </button>
          </div>
        </div>

        {/* Effective Printable Width */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            {t('عرض الطباعة الفعلي (مم):', 'Printable Width (mm):')}
          </label>
          <input
            type="number"
            min={cfg.paperWidthMm === 58 ? 42 : 60}
            max={cfg.paperWidthMm === 58 ? 54 : 76}
            step={0.5}
            value={cfg.printableWidthMm}
            onChange={(e) => updateThermalCfg({ printableWidthMm: Number(e.target.value) })}
            className="w-full h-8 border border-slate-300 bg-white rounded-md px-2 font-mono"
          />
        </div>

        {/* Font Scale */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            {t(`حجم الخط (${Math.round(cfg.fontScale * 100)}%):`, `Font Size (${Math.round(cfg.fontScale * 100)}%):`)}
          </label>
          <input
            type="range"
            min={0.85}
            max={1.35}
            step={0.05}
            value={cfg.fontScale}
            onChange={(e) => updateThermalCfg({ fontScale: Number(e.target.value) })}
            className="w-full h-8 accent-[#001868]"
          />
        </div>

        {/* Print Density */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            {t('كثافة الطباعة الحرارية:', 'Thermal Print Density:')}
          </label>
          <select
            value={cfg.density}
            onChange={(e) => updateThermalCfg({ density: Number(e.target.value) as 1 | 2 | 3 | 4 })}
            className="w-full h-8 border border-slate-300 bg-white rounded-md px-2 text-xs font-semibold"
          >
            <option value={1}>{t('خفيف (1)', 'Light (1)')}</option>
            <option value={2}>{t('قياسي متوازن (2)', 'Normal Balanced (2)')}</option>
            <option value={3}>{t('داكن واضح (3)', 'Dark Clear (3)')}</option>
            <option value={4}>{t('داكن جداً (4)', 'Extra Dark (4)')}</option>
          </select>
        </div>

        {/* Copies */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            {t('عدد النسخ الافتراضي:', 'Default Copies:')}
          </label>
          <input
            type="number"
            min={1}
            max={5}
            value={cfg.copies}
            onChange={(e) => updateThermalCfg({ copies: Number(e.target.value) })}
            className="w-full h-8 border border-slate-300 bg-white rounded-md px-2 font-mono"
          />
        </div>

        {/* Bottom Feed before Auto-Cut */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            {t('تغذية أمان قبل القص (مم):', 'Trailing Feed Before Cut (mm):')}
          </label>
          <input
            type="number"
            min={0}
            max={25}
            value={cfg.bottomFeedMm}
            onChange={(e) => updateThermalCfg({ bottomFeedMm: Number(e.target.value) })}
            className="w-full h-8 border border-slate-300 bg-white rounded-md px-2 font-mono"
          />
        </div>

        {/* Transport Mode */}
        <div>
          <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
            {t('وضع الاتصال والإرسال:', 'Print Transport Mode:')}
          </label>
          <select
            value={cfg.transportMode}
            onChange={(e) => updateThermalCfg({ transportMode: e.target.value as ThermalTransportMode })}
            className="w-full h-8 border border-slate-300 bg-white rounded-md px-2 text-xs font-semibold"
          >
            <option value="auto">{t('تلقائي (تعريف النظام + بديل آمن)', 'Auto (OS Driver + Safe Fallback)')}</option>
            <option value="driver">{t('تعريف النظام الرسمي (Windows/Android)', 'Official OS Driver')}</option>
            <option value="escpos_raster">{t('ESC/POS Raster مباشر (عربي رسومي)', 'Direct ESC/POS Raster (Arabic Bitmap)')}</option>
          </select>
        </div>

        {/* Toggles */}
        <div className="flex flex-col justify-center gap-1.5 pt-1">
          <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.autoCut}
              onChange={(e) => updateThermalCfg({ autoCut: e.target.checked })}
              className="rounded border-slate-300"
            />
            <Scissors className="w-3.5 h-3.5 text-[#001868]" />
            <span>{t('تفعيل القص التلقائي (Auto Cutter)', 'Enable Auto Cutter')}</span>
          </label>
          <label className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={cfg.silentPrint}
              onChange={(e) => updateThermalCfg({ silentPrint: e.target.checked })}
              className="rounded border-slate-300"
            />
            <span>{t('طباعة صامتة عند وجود طابعة متصلة', 'Silent print when printer connected')}</span>
          </label>
        </div>
      </div>

      {/* Connected Printers Discovery List */}
      {discovery && discovery.printers.length > 0 && (
        <div className="border-t border-slate-200 pt-2 space-y-1.5">
          <div className="text-[11px] font-bold text-slate-700">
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
              const isSelected = cfg.defaultPrinterName === p.name || (!cfg.defaultPrinterName && matched?.name === p.name);
              return (
                <div
                  key={p.name}
                  className={`flex items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] ${
                    isSelected
                      ? 'bg-blue-50 border-[#001868]/50'
                      : 'bg-white border-slate-200'
                  }`}
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${p.isXpQ805k ? 'text-emerald-700' : 'text-slate-500'}`} />
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">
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
                      onClick={() => updateThermalCfg({ defaultPrinterName: p.name })}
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
      <div className="flex items-start gap-2 rounded-md border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-[10.5px] text-[#011E58]">
        <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5 text-[#003589]" />
        <span>
          {t(
            'ضمان اللغة العربية: لا يتم إرسال نص عربي خام عبر ESC/POS أبداً. على Windows يُستخدم تعريف Xprinter الرسمي (مع دعم ESC/POS Raster كصورة)، وعلى Android يُدعم USB OTG عند توافق الجهاز وإعطاء الإذن أو الطباعة عبر خدمة Android PrintManager كبديل آمن. لا تتغير أي فواتير أو قيود محاسبية عند تعديل إعدادات الطباعة.',
            'Arabic Guarantee: Raw unshaped Arabic bytes are never sent over ESC/POS. Windows uses the official Xprinter driver (or rasterized ESC/POS bitmap), and Android supports USB OTG where compatible with automatic fallback to Android PrintManager. Printer settings never modify invoices or accounting.'
          )}
        </span>
      </div>
    </div>
  );
};
