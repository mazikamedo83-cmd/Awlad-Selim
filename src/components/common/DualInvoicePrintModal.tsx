import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  History,
  Loader2,
  Printer,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  TestTube2,
  Users,
  XCircle,
} from 'lucide-react';
import { Modal } from './Modal';
import { useData } from '../../context/DataContext';
import { usePreferences } from '../../context/PreferencesContext';
import { isWindowsDesktopApp } from '../../services/native';
import type { Invoice } from '../../types';
import {
  buildCustomerConsolidatedHtml,
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  loadCopyPrintSettings,
  resetCopyPrintSettings,
  saveCopyPrintSettings,
  type DualPrintFormat,
  type InvoiceCopyPrintSettings,
} from '../../utils/dualInvoicePrint';
import {
  executeOneClickDualPrint,
  getDualPrintHistory,
  reprintSingleDualDocument,
  type DualPrintLogEntry,
  type PrintDocRole,
  type SingleDocPrintResult,
  type SingleDocPrintState,
} from '../../services/dualPrintService';
import {
  resolveEffectivePrinterSettings,
  XPRINTER_PRINT_WIDTH_MM_58,
  XPRINTER_PRINT_WIDTH_MM_80,
  XPRINTER_TARGET_MODEL,
  type DetectedPrinterInfo,
} from '../../utils/thermalPrinterConfig';
import {
  discoverAvailablePrinters,
  runThermalTestPrint,
} from '../../services/thermalPrintService';

export interface DualInvoicePrintModalProps {
  isOpen: boolean;
  onClose: () => void;
  invoice: Invoice | null;
  initialFormat?: DualPrintFormat;
}

const CONFIRMATION_LABEL_AR: Record<SingleDocPrintResult['confirmationLevel'], string> = {
  raw_usb_sent: 'أُرسلت البيانات الحرارية مباشرة عبر USB للطابعة',
  spooler_accepted: 'أُرسلت إلى خدمة الطباعة بالنظام (لا يؤكد خروج الورق فعليًا)',
  os_dialog_dispatched: 'تم فتح نافذة الطباعة بالنظام',
  share_sheet_opened: 'تم فتح نافذة المشاركة/الطباعة بالجهاز',
  failed: 'فشل الإرسال للطباعة',
};

const CONFIRMATION_LABEL_EN: Record<SingleDocPrintResult['confirmationLevel'], string> = {
  raw_usb_sent: 'Sent directly to printer via USB',
  spooler_accepted: 'Accepted by OS print spooler (physical paper exit not verified)',
  os_dialog_dispatched: 'System print dialog dispatched',
  share_sheet_opened: 'Device share/print sheet opened',
  failed: 'Print dispatch failed',
};

export const DualInvoicePrintModal: React.FC<DualInvoicePrintModalProps> = ({
  isOpen,
  onClose,
  invoice,
  initialFormat,
}) => {
  const {
    products,
    productGroups,
    categories,
    representatives,
    warehouses,
    invoiceReturns,
    customers,
    settings,
  } = useData();
  const { t, language } = usePreferences();
  const lang: 'ar' | 'en' = language === 'en' ? 'en' : 'ar';
  const isElectron = isWindowsDesktopApp();
  const thermalCfg = useMemo(
    () => resolveEffectivePrinterSettings(settings),
    [settings, isOpen]
  );
  const resolvedDefaultFormat: DualPrintFormat =
    initialFormat || (settings.defaultPrintMode as DualPrintFormat) || 'thermal80';

  const [activeTab, setActiveTab] = useState<PrintDocRole>('rep');
  const [format, setFormat] = useState<DualPrintFormat>(resolvedDefaultFormat);
  const [printers, setPrinters] = useState<DetectedPrinterInfo[]>([]);
  const [canEnumeratePrinters, setCanEnumeratePrinters] = useState<boolean>(false);
  const [selectedPrinter, setSelectedPrinter] = useState<string>(thermalCfg.defaultPrinterName || '');
  const [matchedReason, setMatchedReason] = useState<string>('not_found');
  const [silentPrint, setSilentPrint] = useState<boolean>(thermalCfg.silentPrint);
  const [copies, setCopies] = useState<number>(thermalCfg.copies || 1);
  const [testPrintMessage, setTestPrintMessage] = useState<string | null>(null);

  const [repState, setRepState] = useState<SingleDocPrintState>('idle');
  const [customerState, setCustomerState] = useState<SingleDocPrintState>('idle');
  const [repResult, setRepResult] = useState<SingleDocPrintResult | null>(null);
  const [customerResult, setCustomerResult] = useState<SingleDocPrintResult | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [showPrintLayoutSettings, setShowPrintLayoutSettings] = useState(false);
  const [repPrintSettings, setRepPrintSettings] = useState<InvoiceCopyPrintSettings>(() =>
    loadCopyPrintSettings('rep')
  );
  const [customerPrintSettings, setCustomerPrintSettings] = useState<InvoiceCopyPrintSettings>(() =>
    loadCopyPrintSettings('customer')
  );
  const [history, setHistory] = useState<DualPrintLogEntry[]>([]);
  const printClickGuardRef = useRef(false);

  const activePrintSettings = activeTab === 'rep' ? repPrintSettings : customerPrintSettings;
  const updateActivePrintSettings = (patch: Partial<InvoiceCopyPrintSettings>) => {
    if (activeTab === 'rep') {
      setRepPrintSettings((prev) => {
        const next = { ...prev, ...patch };
        saveCopyPrintSettings('rep', next);
        return next;
      });
    } else {
      setCustomerPrintSettings((prev) => {
        const next = { ...prev, ...patch };
        saveCopyPrintSettings('customer', next);
        return next;
      });
    }
  };
  const updateActiveColumnWidth = (index: number, value: number) => {
    const safe = Math.max(4, Math.min(70, Number(value) || 4));
    const nextCols = [...activePrintSettings.columnWidthsPct];
    nextCols[index] = safe;
    updateActivePrintSettings({ columnWidthsPct: nextCols });
  };
  const handleResetActivePrintSettings = () => {
    const defaults = resetCopyPrintSettings(activeTab);
    if (activeTab === 'rep') setRepPrintSettings(defaults);
    else setCustomerPrintSettings(defaults);
  };

  const isThermal = format === 'thermal80' || format === 'thermal58';
  const effectiveInnerMm =
    format === 'thermal58'
      ? Math.min(54, thermalCfg.paperWidthMm === 58 ? thermalCfg.printableWidthMm : XPRINTER_PRINT_WIDTH_MM_58)
      : format === 'thermal80'
      ? Math.min(76, thermalCfg.paperWidthMm === 80 ? thermalCfg.printableWidthMm : XPRINTER_PRINT_WIDTH_MM_80)
      : 210;
  const bottomFeedMm = Math.max(4, thermalCfg.bottomFeedMm ?? 8);
  const fontScale = thermalCfg.fontScale || 1;

  useEffect(() => {
    if (!isOpen) return;
    setFormat(resolvedDefaultFormat);
    setActiveTab('rep');
    setCopies(thermalCfg.copies || 1);
    setSilentPrint(thermalCfg.silentPrint);
    setTestPrintMessage(null);
    setRepState('idle');
    setCustomerState('idle');
    setRepResult(null);
    setCustomerResult(null);
    setIsPrinting(false);
    setShowHistory(false);
    printClickGuardRef.current = false;
    if (invoice?.id) {
      setHistory(getDualPrintHistory(invoice.id));
    } else {
      setHistory([]);
    }
  }, [isOpen, invoice?.id, resolvedDefaultFormat, thermalCfg.copies, thermalCfg.silentPrint]);

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    discoverAvailablePrinters(thermalCfg.defaultPrinterName || undefined).then((snap) => {
      if (!active) return;
      setCanEnumeratePrinters(snap.canEnumerateHardware);
      setPrinters(snap.printers);
      setMatchedReason(snap.matchReason);
      if (snap.matchedPrinter?.name) {
        setSelectedPrinter((prev) => prev || snap.matchedPrinter!.name);
      } else {
        setSelectedPrinter((prev) => prev || thermalCfg.defaultPrinterName || '');
      }
    });
    return () => {
      active = false;
    };
  }, [isOpen, thermalCfg.defaultPrinterName]);

  const customerRecord = useMemo(
    () => (invoice?.customerId ? customers.find((c) => c.id === invoice.customerId) : undefined),
    [customers, invoice?.customerId]
  );

  const bundle = useMemo(() => {
    if (!invoice) return null;
    return buildDualInvoiceDocuments(invoice, {
      products,
      productGroups,
      categories,
      representatives,
      warehouses,
      invoiceReturns,
      customerPhone: customerRecord?.phone,
      customerAddress: customerRecord?.address,
      lang,
      currencyLabel: t(settings.currency),
      groupBy: 'group',
    });
  }, [
    invoice,
    products,
    productGroups,
    categories,
    representatives,
    warehouses,
    invoiceReturns,
    customerRecord?.phone,
    customerRecord?.address,
    lang,
    settings.currency,
    t,
  ]);

  const repHtml = useMemo(() => {
    if (!bundle) return '';
    return buildRepPreparationHtml(bundle.repInvoice, settings, {
      format,
      lang,
      printableWidthMm: isThermal ? effectiveInnerMm : undefined,
      bottomFeedMm: isThermal ? bottomFeedMm : undefined,
      fontScale: isThermal ? fontScale : undefined,
      printSettings: repPrintSettings,
    });
  }, [bundle, settings, format, lang, isThermal, effectiveInnerMm, bottomFeedMm, fontScale, repPrintSettings]);

  const customerHtml = useMemo(() => {
    if (!bundle) return '';
    return buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, {
      format,
      lang,
      printableWidthMm: isThermal ? effectiveInnerMm : undefined,
      bottomFeedMm: isThermal ? bottomFeedMm : undefined,
      fontScale: isThermal ? fontScale : undefined,
      printSettings: customerPrintSettings,
    });
  }, [bundle, settings, format, lang, isThermal, effectiveInnerMm, bottomFeedMm, fontScale, customerPrintSettings]);

  const activeHtml = activeTab === 'rep' ? repHtml : customerHtml;

  const refreshHistory = () => {
    if (invoice?.id) {
      setHistory(getDualPrintHistory(invoice.id));
    }
  };

  const handlePrintBoth = async () => {
    if (!bundle || isPrinting || printClickGuardRef.current) return;
    printClickGuardRef.current = true;
    setIsPrinting(true);
    setRepState('printing');
    setCustomerState('idle');
    setRepResult(null);
    setCustomerResult(null);

    try {
      const outcome = await executeOneClickDualPrint(bundle, {
        format,
        lang,
        settings,
        preRenderedHtml: { rep: repHtml, customer: customerHtml },
        deviceName: selectedPrinter || undefined,
        silent: Boolean(selectedPrinter && silentPrint && isElectron),
        copies: Math.max(1, Math.min(5, copies)),
        printableWidthMm: isThermal ? effectiveInnerMm : undefined,
        autoCut: isThermal ? thermalCfg.autoCut : false,
        bottomFeedMm: isThermal ? bottomFeedMm : undefined,
        onStatusChange: (role, state, result) => {
          if (role === 'rep') {
            setRepState(state);
            if (result) setRepResult(result);
          } else {
            setCustomerState(state);
            if (result) setCustomerResult(result);
          }
        },
      });
      if (!outcome.locked) {
        setRepResult(outcome.rep);
        setRepState(outcome.rep.status);
        setCustomerResult(outcome.customer);
        setCustomerState(outcome.customer.status);
      }
      refreshHistory();
    } finally {
      setIsPrinting(false);
      printClickGuardRef.current = false;
    }
  };

  const handleReprintSingle = async (role: PrintDocRole) => {
    if (!bundle || isPrinting || printClickGuardRef.current) return;
    printClickGuardRef.current = true;
    setIsPrinting(true);
    if (role === 'rep') {
      setRepState('printing');
    } else {
      setCustomerState('printing');
    }

    try {
      const res = await reprintSingleDualDocument(bundle, role, {
        format,
        lang,
        settings,
        preRenderedHtml: { rep: repHtml, customer: customerHtml },
        deviceName: selectedPrinter || undefined,
        silent: Boolean(selectedPrinter && silentPrint && isElectron),
        copies: Math.max(1, Math.min(5, copies)),
        printableWidthMm: isThermal ? effectiveInnerMm : undefined,
        autoCut: isThermal ? thermalCfg.autoCut : false,
        bottomFeedMm: isThermal ? bottomFeedMm : undefined,
        onStatusChange: (targetRole, state, result) => {
          if (targetRole === 'rep') {
            setRepState(state);
            if (result) setRepResult(result);
          } else {
            setCustomerState(state);
            if (result) setCustomerResult(result);
          }
        },
      });
      if (role === 'rep') {
        setRepResult(res);
        setRepState(res.status);
      } else {
        setCustomerResult(res);
        setCustomerState(res.status);
      }
      refreshHistory();
    } finally {
      setIsPrinting(false);
      printClickGuardRef.current = false;
    }
  };

  const handleTestPrint = async () => {
    if (isPrinting || printClickGuardRef.current) return;
    printClickGuardRef.current = true;
    setIsPrinting(true);
    setTestPrintMessage(null);
    try {
      const res = await runThermalTestPrint({
        settings,
        printerSettings: {
          ...thermalCfg,
          paperWidthMm: format === 'thermal58' ? 58 : 80,
          printableWidthMm: isThermal ? effectiveInnerMm : XPRINTER_PRINT_WIDTH_MM_80,
          copies: 1,
        },
        printerName: selectedPrinter || undefined,
        lang,
      });
      setTestPrintMessage(
        res.ok
          ? t('تم إرسال إيصال اختبار Xprinter XP-Q805K.', 'Xprinter XP-Q805K test receipt sent.')
          : res.error || t('فشل إرسال إيصال الاختبار.', 'Test print failed.')
      );
    } finally {
      setIsPrinting(false);
      printClickGuardRef.current = false;
    }
  };

  useEffect(() => {
    if (!isOpen || !bundle) return;
    const onGlobalPrint = () => {
      void handleReprintSingle(activeTab);
    };
    window.addEventListener('tejarty:print-active-document', onGlobalPrint);
    return () => {
      window.removeEventListener('tejarty:print-active-document', onGlobalPrint);
    };
  }, [isOpen, bundle, activeTab, repHtml, customerHtml, format, selectedPrinter, silentPrint, printers.length]);

  const renderDocStatusBadge = (
    role: PrintDocRole,
    state: SingleDocPrintState,
    result: SingleDocPrintResult | null
  ) => {
    const title =
      role === 'rep'
        ? t('1. فاتورة تحضير المندوب', '1. Rep Preparation Copy')
        : t('2. فاتورة العميل المجمعة', '2. Customer Consolidated Copy');
    const confirmText = result
      ? lang === 'en'
        ? CONFIRMATION_LABEL_EN[result.confirmationLevel]
        : CONFIRMATION_LABEL_AR[result.confirmationLevel]
      : '';

    return (
      <div
        className={`flex flex-col gap-1.5 rounded-md border p-2.5 text-xs ${
          state === 'sent'
            ? 'border-emerald-200 bg-emerald-50/70 dark:border-emerald-800/60 dark:bg-emerald-950/30'
            : state === 'failed'
            ? 'border-rose-300 bg-rose-50/80 dark:border-rose-800/70 dark:bg-rose-950/30'
            : state === 'printing'
            ? 'border-blue-200 bg-blue-50/70 dark:border-blue-800/60 dark:bg-blue-950/30'
            : 'border-slate-200 bg-slate-50/70 dark:border-[#21375C] dark:bg-[#132544]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-bold text-slate-800 dark:text-[#E5F0FF]">
            {state === 'printing' && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#003589]" />}
            {state === 'sent' && <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
            {state === 'failed' && <XCircle className="w-3.5 h-3.5 text-rose-600" />}
            {state === 'idle' && <Clock className="w-3.5 h-3.5 text-slate-400" />}
            <span>{title}</span>
          </div>
          <span
            className={`text-[10px] font-bold px-2 py-0.5 rounded ${
              state === 'sent'
                ? 'bg-emerald-100 text-emerald-800'
                : state === 'failed'
                ? 'bg-rose-100 text-rose-800'
                : state === 'printing'
                ? 'bg-blue-100 text-blue-800'
                : 'bg-slate-200 text-slate-600'
            }`}
          >
            {state === 'sent'
              ? t('تم الإرسال', 'Dispatched')
              : state === 'failed'
              ? t('فشل', 'Failed')
              : state === 'printing'
              ? t('جاري الإرسال...', 'Sending...')
              : t('جاهزة', 'Ready')}
          </span>
        </div>

        {result && (
          <div className="text-[11px] leading-snug text-slate-600 dark:text-[#B5C9E8]">
            <span>{confirmText}</span>
            {result.error && (
              <p className="mt-0.5 font-bold text-rose-700 dark:text-rose-300">{result.error}</p>
            )}
          </div>
        )}

        {(state === 'failed' || state === 'sent') && (
          <div className="pt-0.5">
            <button
              type="button"
              disabled={isPrinting}
              onClick={() => handleReprintSingle(role)}
              className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50 ${
                state === 'failed'
                  ? 'border-rose-400 bg-white text-rose-700 hover:bg-rose-50'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-100'
              }`}
            >
              <RefreshCw className="w-3 h-3" />
              <span>
                {role === 'rep'
                  ? t('إعادة طباعة فاتورة المندوب فقط', 'Reprint Rep Copy Only')
                  : t('إعادة طباعة فاتورة العميل فقط', 'Reprint Customer Copy Only')}
              </span>
            </button>
          </div>
        )}
      </div>
    );
  };

  if (!invoice || !bundle) return null;

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`${t('معاينة وطباعة الفاتورة المزدوجة', 'Dual Invoice Print Preview')} — ${invoice.invoiceNumber}`}
      maxWidth="4xl"
      footer={
        <div className="flex flex-wrap items-center justify-between gap-2 w-full">
          <button
            type="button"
            onClick={() => setShowHistory((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-[#DCE6F5] hover:bg-slate-100 cursor-pointer"
          >
            <History className="w-3.5 h-3.5" />
            <span>
              {t('سجل الطباعة', 'Print Log')} ({history.length})
            </span>
          </button>

          <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto justify-end">
            <button
              type="button"
              disabled={isPrinting}
              onClick={onClose}
              className="rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-3 py-1.5 text-xs font-bold text-slate-700 dark:text-[#DCE6F5] hover:bg-slate-100 cursor-pointer disabled:opacity-50"
            >
              {t('إغلاق', 'Close')}
            </button>
            <button
              type="button"
              data-testid="print-rep-only-btn"
              disabled={isPrinting}
              onClick={() => void handleReprintSingle('rep')}
              className="inline-flex items-center gap-1 rounded-md border border-[#003589]/40 dark:border-[#60A5FA]/50 bg-[#EEF3FA] hover:bg-[#DCE6F5] dark:bg-[#132544] dark:hover:bg-[#1A3461] px-2.5 py-1.5 text-[11.5px] font-bold text-[#011E58] dark:text-[#85B8FF] transition-colors cursor-pointer disabled:opacity-50"
            >
              <FileText className="w-3.5 h-3.5 shrink-0" />
              <span>{t('طباعة فاتورة التحضير', 'Print Prep Copy')}</span>
            </button>
            <button
              type="button"
              data-testid="print-customer-only-btn"
              disabled={isPrinting}
              onClick={() => void handleReprintSingle('customer')}
              className="inline-flex items-center gap-1 rounded-md border border-emerald-500/50 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/50 px-2.5 py-1.5 text-[11.5px] font-bold text-emerald-800 dark:text-emerald-300 transition-colors cursor-pointer disabled:opacity-50"
            >
              <Users className="w-3.5 h-3.5 shrink-0" />
              <span>{t('طباعة فاتورة العميل', 'Print Customer Copy')}</span>
            </button>
            <button
              type="button"
              data-testid="dual-invoice-print-btn"
              disabled={isPrinting}
              onClick={handlePrintBoth}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#003589] hover:bg-[#011E58] px-3.5 py-1.5 text-xs font-black text-white shadow-sm transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
            >
              {isPrinting ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Printer className="w-4 h-4" />
              )}
              <span>
                {isPrinting
                  ? t('جاري إرسال المستندين...', 'Dispatching both copies...')
                  : t('طباعة الفاتورتين', 'Print Both Copies')}
              </span>
            </button>
          </div>
        </div>
      }
    >
      <div className="space-y-3 text-xs">
        {invoice.status === 'cancelled' && (
          <div className="flex items-center gap-2 rounded-md border border-rose-300 bg-rose-50 px-3 py-2 font-bold text-rose-800">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {t(
                'تنبيه: هذه الفاتورة ملغاة — سيظهر وسم الإلغاء بوضوح في نسختي المندوب والعميل.',
                'Notice: This invoice is cancelled — a cancellation banner will appear on both copies.'
              )}
            </span>
          </div>
        )}

        {invoice.status === 'draft' && (
          <div className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 font-bold text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {t(
                'تنبيه: هذه الفاتورة مسودة غير معتمدة — سيظهر وسم المسودة بوضوح في النسختين.',
                'Notice: This invoice is an unconfirmed draft — a draft banner will appear on both copies.'
              )}
            </span>
          </div>
        )}

        {!bundle.customerInvoice.isReconciled && (
          <div className="flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 font-bold text-amber-900">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              {t(
                `فرق مطابقة في المجموع: ${bundle.customerInvoice.reconciliationDelta.toFixed(2)}`,
                `Total reconciliation delta detected: ${bundle.customerInvoice.reconciliationDelta.toFixed(2)}`
              )}
            </span>
          </div>
        )}

        {/* Controls Bar: Format + Preview Switcher + Desktop Printer Selector */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-[#21375C] bg-[#EEF3FA]/70 dark:bg-[#132544] p-2">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab('rep')}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 font-bold transition-colors cursor-pointer ${
                activeTab === 'rep'
                  ? 'bg-[#011E58] text-white shadow-xs'
                  : 'bg-white dark:bg-[#0D1A33] text-slate-700 dark:text-[#CBD9EE] border border-slate-200 dark:border-[#2A436E] hover:bg-slate-50'
              }`}
            >
              <FileText className="w-3.5 h-3.5" />
              <span>{t('1. فاتورة تحضير المندوب', '1. Rep Preparation')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('customer')}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1.5 font-bold transition-colors cursor-pointer ${
                activeTab === 'customer'
                  ? 'bg-[#011E58] text-white shadow-xs'
                  : 'bg-white dark:bg-[#0D1A33] text-slate-700 dark:text-[#CBD9EE] border border-slate-200 dark:border-[#2A436E] hover:bg-slate-50'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>{t('2. فاتورة العميل المجمعة', '2. Customer Consolidated')}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(['a4', 'thermal80', 'thermal58'] as DualPrintFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => setFormat(fmt)}
                className={`rounded px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                  format === fmt
                    ? 'bg-[#003589] text-white'
                    : 'bg-white dark:bg-[#0D1A33] text-slate-600 dark:text-[#CBD9EE] border border-slate-200 dark:border-[#2A436E] hover:bg-slate-50'
                }`}
              >
                {fmt === 'a4'
                  ? t('A4 قياسي', 'A4 Standard')
                  : fmt === 'thermal80'
                  ? t('حراري 80 مم', '80mm Thermal')
                  : t('حراري 58 مم', '58mm Thermal')}
              </button>
            ))}
          </div>
        </div>

        {/* Printer Selection & Thermal Controls */}
        {(canEnumeratePrinters || isThermal) && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#0F1F3A] px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-[#001868] dark:text-[#85B8FF]">
                {XPRINTER_TARGET_MODEL} ({format === 'thermal58' ? '58' : '80'}mm / {effectiveInnerMm}mm)
              </span>
              {canEnumeratePrinters && (
                <select
                  value={selectedPrinter}
                  onChange={(e) => setSelectedPrinter(e.target.value)}
                  className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 text-xs font-semibold text-slate-800 dark:text-[#F3F7FC]"
                >
                  <option value="">{t('نافذة النظام الافتراضية', 'OS Default Print Dialog')}</option>
                  {printers.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.displayName || p.name}{' '}
                      {p.isXpQ805k ? '★ XP-Q805K' : p.isXprinter ? '(Thermal)' : ''}
                      {p.portName ? ` [${p.portName}]` : ''}
                    </option>
                  ))}
                </select>
              )}
              {canEnumeratePrinters && matchedReason === 'not_found' && (
                <span className="text-[11px] font-bold text-amber-700 dark:text-amber-300">
                  {t('لم يُرصد XP-Q805K تلقائيًا — لن يتم التبديل لطابعة غير مناسبة', 'XP-Q805K not detected — no silent switch to unrelated printer')}
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                <span>{t('النسخ:', 'Copies:')}</span>
                <input
                  type="number"
                  min={1}
                  max={5}
                  value={copies}
                  onChange={(e) => setCopies(Math.max(1, Math.min(5, Number(e.target.value) || 1)))}
                  className="w-12 rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-1.5 py-0.5 text-center font-mono text-xs"
                />
              </label>
              {isElectron && (
                <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-[#CBD9EE] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={silentPrint}
                    onChange={(e) => setSilentPrint(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>
                    {t('طباعة صامتة', 'Silent print')}
                  </span>
                </label>
              )}
              {isThermal && (
                <button
                  type="button"
                  disabled={isPrinting}
                  onClick={() => void handleTestPrint()}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#132544] px-2 py-1 text-[11px] font-bold text-slate-700 dark:text-[#DCE6F5] hover:bg-slate-100 cursor-pointer disabled:opacity-50"
                >
                  <TestTube2 className="w-3 h-3" />
                  <span>{t('اختبار الطابعة', 'Test Print')}</span>
                </button>
              )}
            </div>
            {testPrintMessage && (
              <div className="w-full text-[11px] font-bold text-blue-900 dark:text-blue-200 pt-0.5">
                {testPrintMessage}
              </div>
            )}
          </div>
        )}

        {/* Independent Status Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {renderDocStatusBadge('rep', repState, repResult)}
          {renderDocStatusBadge('customer', customerState, customerResult)}
        </div>

        {/* Independent Print Layout Settings (Customer vs Rep) */}
        <div className="rounded-md border border-slate-200 dark:border-[#21375C] bg-white dark:bg-[#0F1F3A]">
          <button
            type="button"
            onClick={() => setShowPrintLayoutSettings((v) => !v)}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs font-bold text-[#001868] dark:text-[#85B8FF] hover:bg-slate-50 dark:hover:bg-[#132544] cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <SlidersHorizontal className="w-3.5 h-3.5" />
              {activeTab === 'customer'
                ? t('إعدادات طباعة فاتورة العميل (مستقلة)', 'Customer Invoice Print Settings (Independent)')
                : t('إعدادات طباعة فاتورة المندوب (مستقلة)', 'Rep Invoice Print Settings (Independent)')}
            </span>
            <span className="text-[10.5px] font-semibold text-slate-500">
              {showPrintLayoutSettings ? t('إخفاء', 'Hide') : t('تعديل الهوامش والخطوط والأعمدة', 'Adjust Margins, Fonts & Columns')}
            </span>
          </button>
          {showPrintLayoutSettings && (
            <div className="border-t border-slate-200 dark:border-[#21375C] p-3 space-y-2.5 text-[11px]">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('هامش أعلى (مم)', 'Top Margin (mm)')}</span>
                  <input type="number" min={0} max={40} value={activePrintSettings.marginTopMm} onChange={(e) => updateActivePrintSettings({ marginTopMm: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('هامش أسفل (مم)', 'Bottom Margin (mm)')}</span>
                  <input type="number" min={0} max={40} value={activePrintSettings.marginBottomMm} onChange={(e) => updateActivePrintSettings({ marginBottomMm: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('هامش يمين (مم)', 'Right Margin (mm)')}</span>
                  <input type="number" min={0} max={40} value={activePrintSettings.marginRightMm} onChange={(e) => updateActivePrintSettings({ marginRightMm: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('هامش يسار (مم)', 'Left Margin (mm)')}</span>
                  <input type="number" min={0} max={40} value={activePrintSettings.marginLeftMm} onChange={(e) => updateActivePrintSettings({ marginLeftMm: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('حجم الخط (px)', 'Font Size (px)')}</span>
                  <input type="number" min={7} max={18} step={0.5} value={activePrintSettings.fontSizePx} onChange={(e) => updateActivePrintSettings({ fontSizePx: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('حجم العنوان (px)', 'Header Size (px)')}</span>
                  <input type="number" min={10} max={28} value={activePrintSettings.headerFontSizePx} onChange={(e) => updateActivePrintSettings({ headerFontSizePx: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('ارتفاع الصف (px)', 'Row Height (px)')}</span>
                  <input type="number" min={14} max={56} value={activePrintSettings.rowHeightPx} onChange={(e) => updateActivePrintSettings({ rowHeightPx: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('المسافات (px)', 'Spacing (px)')}</span>
                  <input type="number" min={0} max={28} value={activePrintSettings.spacingPx} onChange={(e) => updateActivePrintSettings({ spacingPx: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('حجم الشعار (px)', 'Logo Size (px)')}</span>
                  <input type="number" min={18} max={96} value={activePrintSettings.logoSizePx} onChange={(e) => updateActivePrintSettings({ logoSizePx: Number(e.target.value) })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1 font-mono" />
                </label>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('محاذاة النص', 'Text Align')}</span>
                  <select value={activePrintSettings.textAlign} onChange={(e) => updateActivePrintSettings({ textAlign: e.target.value as 'right' | 'center' | 'left' })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1">
                    <option value="right">{t('يمين', 'Right')}</option>
                    <option value="center">{t('وسط', 'Center')}</option>
                    <option value="left">{t('يسار', 'Left')}</option>
                  </select>
                </label>
                <label className="flex flex-col gap-0.5 font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  <span>{t('محاذاة الأرقام', 'Number Align')}</span>
                  <select value={activePrintSettings.numberAlign} onChange={(e) => updateActivePrintSettings({ numberAlign: e.target.value as 'right' | 'center' | 'left' })} className="rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-2 py-1">
                    <option value="right">{t('يمين', 'Right')}</option>
                    <option value="center">{t('وسط', 'Center')}</option>
                    <option value="left">{t('يسار', 'Left')}</option>
                  </select>
                </label>
                <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 dark:text-[#CBD9EE] py-1 cursor-pointer">
                  <input type="checkbox" checked={activePrintSettings.wrapText} onChange={(e) => updateActivePrintSettings({ wrapText: e.target.checked })} className="rounded border-slate-300" />
                  <span>{t('التفاف النص داخل الخلية', 'Wrap cell text')}</span>
                </label>
                <button
                  type="button"
                  onClick={handleResetActivePrintSettings}
                  className="inline-flex items-center justify-center gap-1 rounded border border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#132544] px-2 py-1 font-bold text-slate-700 dark:text-[#DCE6F5] hover:bg-slate-100 cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{t('إعادة ضبط الافتراضي', 'Reset Defaults')}</span>
                </button>
              </div>
              <div className="space-y-1">
                <div className="font-semibold text-slate-700 dark:text-[#CBD9EE]">
                  {t('نسب عرض الأعمدة (%)', 'Column Widths (%)')}
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(activeTab === 'customer'
                    ? [t('المجموعة', 'Group'), t('إجمالي الكمية', 'Total Qty'), t('الوحدة', 'Unit'), t('إجمالي القيمة', 'Total Value')]
                    : ['#', t('الصنف', 'Product'), t('الشركة', 'Brand'), t('الكود', 'Code'), t('الوحدة', 'Unit'), t('الكمية', 'Qty'), t('السعر', 'Price'), t('الإجمالي', 'Total')]
                  ).map((label, idx) => (
                    <label key={label} className="flex items-center justify-between gap-1 rounded border border-slate-200 dark:border-[#21375C] px-2 py-1 bg-slate-50 dark:bg-[#132544]">
                      <span className="truncate">{label}</span>
                      <input
                        type="number"
                        min={4}
                        max={70}
                        value={Math.round(activePrintSettings.columnWidthsPct[idx] ?? 10)}
                        onChange={(e) => updateActiveColumnWidth(idx, Number(e.target.value))}
                        className="w-12 rounded border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0D1A33] px-1 py-0.5 text-center font-mono"
                      />
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sandboxed Live Preview Matching Exact Print Output */}
        <div className="rounded-md border border-slate-200 dark:border-[#21375C] bg-slate-100 dark:bg-[#0B162C] p-2">
          <iframe
            key={`${activeTab}-${format}-${invoice.id}`}
            title={
              activeTab === 'rep'
                ? t('معاينة فاتورة تحضير المندوب', 'Rep Preparation Preview')
                : t('معاينة فاتورة العميل المجمعة', 'Customer Consolidated Preview')
            }
            srcDoc={activeHtml}
            sandbox=""
            className="w-full h-[390px] rounded border border-slate-300 bg-white"
          />
        </div>

        <p className="text-[11px] text-slate-500 dark:text-[#97AECE]">
          {t(
            'تُستخرج الفاتورتان من عملية بيع واحدة فقط دون إنشاء أي حركة مخزون أو قيد محاسبي أو مديونية مكررة. تعرض فاتورة العميل المجموعة وإجمالي الكمية والوحدة وإجمالي القيمة فقط دون تفاصيل الأصناف الفردية أو النكهات أو سعر الوحدة.',
            'Both copies are generated from ONE single sales invoice with zero duplicate stock movement, revenue, profit, or customer balance. The customer copy displays Group, Total Qty, Unit, and Total Value only — without item names, flavors, or unit prices.'
          )}
        </p>

        {showHistory && (
          <div className="rounded-md border border-slate-200 dark:border-[#21375C] bg-slate-50 dark:bg-[#132544] p-2.5 space-y-1.5 max-h-44 overflow-y-auto">
            <div className="font-bold text-slate-700 dark:text-[#DCE6F5]">
              {t('سجل محاولات الطباعة لهذه الفاتورة', 'Print Dispatch History for This Invoice')}
            </div>
            {history.length === 0 ? (
              <p className="text-slate-500">{t('لا توجد محاولات طباعة مسجلة بعد.', 'No print attempts recorded yet.')}</p>
            ) : (
              history.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 dark:border-[#2A436E] bg-white dark:bg-[#0D1A33] px-2 py-1 text-[11px]"
                >
                  <span className="font-mono text-slate-600 dark:text-[#CBD9EE]" dir="ltr">
                    {new Date(entry.at).toLocaleString(lang === 'en' ? 'en-US' : 'ar-EG')}
                  </span>
                  <span className="font-bold text-slate-700 dark:text-[#E5F0FF]">
                    {entry.mode === 'dual'
                      ? t('طباعة مزدوجة', 'Dual Print')
                      : entry.mode === 'reprint_rep'
                      ? t('إعادة طباعة المندوب', 'Reprint Rep')
                      : t('إعادة طباعة العميل', 'Reprint Customer')}{' '}
                    ({entry.format})
                  </span>
                  <div className="flex items-center gap-2">
                    {entry.rep && (
                      <span className={entry.rep.status === 'sent' ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                        {t('المندوب:', 'Rep:')} {entry.rep.status === 'sent' ? t('أُرسلت', 'Sent') : t('فشلت', 'Failed')}
                      </span>
                    )}
                    {entry.customer && (
                      <span className={entry.customer.status === 'sent' ? 'text-emerald-700 font-bold' : 'text-rose-700 font-bold'}>
                        {t('العميل:', 'Customer:')} {entry.customer.status === 'sent' ? t('أُرسلت', 'Sent') : t('فشلت', 'Failed')}
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </Modal>
  );
};
