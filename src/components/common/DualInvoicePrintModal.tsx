import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  History,
  Loader2,
  Printer,
  RefreshCw,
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
  resolveEffectiveCopyPrintSettings,
  type DualPrintFormat,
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
} from '../../utils/thermalPrinterConfig';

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
    invoices,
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

  const [repState, setRepState] = useState<SingleDocPrintState>('idle');
  const [customerState, setCustomerState] = useState<SingleDocPrintState>('idle');
  const [repResult, setRepResult] = useState<SingleDocPrintResult | null>(null);
  const [customerResult, setCustomerResult] = useState<SingleDocPrintResult | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [history, setHistory] = useState<DualPrintLogEntry[]>([]);
  const printClickGuardRef = useRef(false);

  // Exclusively read saved settings from «الإعدادات والنسخ الاحتياطي» (never edited inside invoice modal)
  const repPrintSettings = useMemo(
    () => resolveEffectiveCopyPrintSettings('rep', settings),
    [settings, isOpen]
  );
  const customerPrintSettings = useMemo(
    () => resolveEffectiveCopyPrintSettings('customer', settings),
    [settings, isOpen]
  );
  const effectivePrinterName = (thermalCfg.defaultPrinterName || '').trim() || undefined;
  const effectiveCopies = Math.max(1, Math.min(20, Number(thermalCfg.copies) || 1));
  const effectiveSilentPrint = Boolean(effectivePrinterName && thermalCfg.silentPrint && isElectron);

  const isThermal = format === 'thermal80' || format === 'thermal58';
  const effectivePaperMm =
    format === 'thermal58'
      ? (thermalCfg.paperWidthMm === 58 ? 58 : 58)
      : format === 'thermal80'
      ? (thermalCfg.paperWidthMm >= 59 ? thermalCfg.paperWidthMm : 80)
      : 210;
  const effectiveInnerMm =
    format === 'thermal58'
      ? Math.max(20, Math.min(58, thermalCfg.paperWidthMm === 58 ? thermalCfg.printableWidthMm : XPRINTER_PRINT_WIDTH_MM_58))
      : format === 'thermal80'
      ? Math.max(20, Math.min(effectivePaperMm, thermalCfg.paperWidthMm >= 59 ? thermalCfg.printableWidthMm : XPRINTER_PRINT_WIDTH_MM_80))
      : 210;
  const bottomFeedMm = Math.max(0, thermalCfg.bottomFeedMm ?? 8);
  const fontScale = thermalCfg.fontScale || 1;

  useEffect(() => {
    if (!isOpen) return;
    setFormat(resolvedDefaultFormat);
    setActiveTab('rep');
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
  }, [isOpen, invoice?.id, resolvedDefaultFormat]);

  const customerRecord = useMemo(
    () => (invoice?.customerId ? customers.find((c) => c.id === invoice.customerId) : undefined),
    [customers, invoice?.customerId]
  );

  const realBalances = useMemo(() => {
    if (!invoice || !customerRecord) return { previousBalance: undefined, currentBalance: undefined };
    const bal = Number(customerRecord.currentBalance);
    if (!Number.isFinite(bal)) return { previousBalance: undefined, currentBalance: undefined };
    const round = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
    const appliedAdv = Math.max(0, Number(invoice.appliedAdvanceAmount || 0));
    const rem =
      invoice.paidAmount !== undefined
        ? Math.max(0, round(Number(invoice.grandTotal || 0) - Number(invoice.paidAmount || 0)))
        : Math.max(0, Number(invoice.remainingAmount || 0));
    // Matches invoicesStore.js: customer balance delta = remainingAmount + appliedAdvanceAmount
    const customerBalanceDelta = round(rem + appliedAdv);
    if (invoice.status === 'confirmed') {
      const currentBalance = round(bal);
      const previousBalance = round(currentBalance - customerBalanceDelta);
      return { previousBalance, currentBalance };
    }
    const previousBalance = round(bal);
    const currentBalance = round(previousBalance + customerBalanceDelta);
    return { previousBalance, currentBalance };
  }, [invoice, customerRecord]);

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
      previousBalance: realBalances.previousBalance,
      currentBalance: realBalances.currentBalance,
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
    realBalances.previousBalance,
    realBalances.currentBalance,
    lang,
    settings.currency,
    t,
  ]);

  const repHtml = useMemo(() => {
    if (!bundle) return '';
    return buildRepPreparationHtml(bundle.repInvoice, settings, {
      format,
      lang,
      paperWidthMm: isThermal ? effectivePaperMm : undefined,
      printableWidthMm: isThermal ? effectiveInnerMm : undefined,
      bottomFeedMm: isThermal ? bottomFeedMm : undefined,
      fontScale: isThermal ? fontScale : undefined,
      printSettings: repPrintSettings,
    });
  }, [bundle, settings, format, lang, isThermal, effectivePaperMm, effectiveInnerMm, bottomFeedMm, fontScale, repPrintSettings]);

  const customerHtml = useMemo(() => {
    if (!bundle) return '';
    return buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, {
      format,
      lang,
      paperWidthMm: isThermal ? effectivePaperMm : undefined,
      printableWidthMm: isThermal ? effectiveInnerMm : undefined,
      bottomFeedMm: isThermal ? bottomFeedMm : undefined,
      fontScale: isThermal ? fontScale : undefined,
      printSettings: customerPrintSettings,
    });
  }, [bundle, settings, format, lang, isThermal, effectivePaperMm, effectiveInnerMm, bottomFeedMm, fontScale, customerPrintSettings]);

  const activeHtml = activeTab === 'rep' ? repHtml : customerHtml;

  const handleExportJpg = async () => {
    if (!activeHtml || !invoice) return;
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1200px;height:800px;border:0;opacity:0;pointer-events:none;';
    let svgUrl = '';
    let jpgUrl = '';
    try {
      const loaded = new Promise<void>((resolve, reject) => {
        frame.onload = () => resolve();
        frame.onerror = () => reject(new Error('تعذر تجهيز معاينة الفاتورة للتصدير'));
      });
      frame.srcdoc = activeHtml;
      document.body.appendChild(frame);
      const waitWithTimeout = async <T,>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
        let timeoutId: number | undefined;
        try {
          return await Promise.race([
            promise,
            new Promise<T>((_, reject) => {
              timeoutId = window.setTimeout(() => reject(new Error(label)), timeoutMs);
            }),
          ]);
        } finally {
          if (timeoutId !== undefined) window.clearTimeout(timeoutId);
        }
      };
      await waitWithTimeout(loaded, 12000, 'انتهت مهلة تجهيز معاينة الفاتورة للتصدير');
      const exportDocument = frame.contentDocument;
      if (!exportDocument?.body) throw new Error('تعذر قراءة محتوى الفاتورة للتصدير');
      if (exportDocument.fonts?.ready) {
        await waitWithTimeout(exportDocument.fonts.ready, 8000, 'انتهت مهلة تحميل خطوط الفاتورة');
      }
      const images = Array.from(exportDocument.images);
      await Promise.all(images.map(async (image) => {
        if (image.complete && image.naturalWidth > 0) return;
        if (typeof image.decode === 'function') {
          try {
            await waitWithTimeout(image.decode(), 6000, 'انتهت مهلة تحميل صورة في الفاتورة');
          } catch {
            // A missing optional image must not block exporting the remaining invoice content.
          }
          return;
        }
        await waitWithTimeout(new Promise<void>((resolve) => {
          image.onload = () => resolve();
          image.onerror = () => resolve();
        }), 6000, 'انتهت مهلة تحميل صورة في الفاتورة').catch(() => undefined);
      }));

      const content = exportDocument.body;
      const root = exportDocument.documentElement;
      const width = Math.max(800, content.scrollWidth, content.offsetWidth, root.scrollWidth, root.offsetWidth);
      const height = Math.max(600, content.scrollHeight, content.offsetHeight, root.scrollHeight, root.offsetHeight);
      if (!Number.isFinite(width) || !Number.isFinite(height) || width > 20000 || height > 30000) {
        throw new Error('أبعاد الفاتورة أكبر من الحد المسموح لتصدير الصورة');
      }
      const serialized = content.innerHTML;
      const inlineStyles = Array.from(exportDocument.head.querySelectorAll('style, link[rel="stylesheet"]'))
        .map((style) => style.outerHTML)
        .join('');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xhtml="http://www.w3.org/1999/xhtml" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><foreignObject x="0" y="0" width="${width}" height="${height}"><xhtml:div xmlns="http://www.w3.org/1999/xhtml" style="box-sizing:border-box;width:${width}px;min-height:${height}px;background:#fff;overflow:hidden;">${inlineStyles}${serialized}</xhtml:div></foreignObject></svg>`;
      svgUrl = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
      const image = new Image();
      image.decoding = 'async';
      image.src = svgUrl;
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('المتصفح لا يدعم تحويل محتوى الفاتورة إلى صورة؛ جرّب الحفظ من متصفح آخر'));
      });
      // Keep large/long invoices within a predictable canvas memory budget.
      // A fixed 2x scale can allocate hundreds of megapixels for long receipts.
      const maxCanvasPixels = 16_000_000;
      const requestedScale = 2;
      const scale = Math.min(requestedScale, Math.sqrt(maxCanvasPixels / (width * height)));
      if (!Number.isFinite(scale) || scale < 0.25) {
        throw new Error('الفاتورة طويلة جدًا لتصديرها كصورة واحدة؛ قلّل المحتوى أو صدّر نسخة أقصر');
      }
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.ceil(width * scale));
      canvas.height = Math.max(1, Math.ceil(height * scale));
      const context = canvas.getContext('2d');
      if (!context) throw new Error('متصفح الجهاز لا يدعم تصدير JPG');
      context.scale(scale, scale);
      context.fillStyle = '#fff';
      context.fillRect(0, 0, width, height);
      context.drawImage(image, 0, 0, width, height);
      const jpg = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('فشل إنشاء ملف JPG')), 'image/jpeg', 0.94);
      });
      jpgUrl = URL.createObjectURL(jpg);
      const link = document.createElement('a');
      link.href = jpgUrl;
      link.download = `TEJARTY-${activeTab === 'rep' ? 'REP' : 'CUSTOMER'}-${invoice.invoiceNumber || invoice.id}.jpg`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : 'تعذر تصدير الفاتورة كصورة JPG');
    } finally {
      frame.remove();
      if (svgUrl) URL.revokeObjectURL(svgUrl);
      if (jpgUrl) window.setTimeout(() => URL.revokeObjectURL(jpgUrl), 1000);
    }
  };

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
        deviceName: effectivePrinterName,
        silent: effectiveSilentPrint,
        copies: effectiveCopies,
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
        deviceName: effectivePrinterName,
        silent: effectiveSilentPrint,
        copies: effectiveCopies,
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

  useEffect(() => {
    if (!isOpen || !bundle) return;
    const onGlobalPrint = () => {
      void handleReprintSingle(activeTab);
    };
    window.addEventListener('tejarty:print-active-document', onGlobalPrint);
    return () => {
      window.removeEventListener('tejarty:print-active-document', onGlobalPrint);
    };
  }, [isOpen, bundle, activeTab, repHtml, customerHtml, format, effectivePrinterName, effectiveSilentPrint]);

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
              onClick={() => void handleExportJpg()}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#132544] px-3.5 py-1.5 text-xs font-bold text-slate-700 dark:text-[#DCE6F5] hover:bg-slate-100 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>{t('حفظ النسخة الحالية JPG', 'Save Current Copy as JPG')}</span>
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
            {(['thermal80', 'thermal58', 'a4'] as DualPrintFormat[]).map((fmt) => (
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
                {fmt === 'thermal80'
                  ? t('حراري 80 مم (افتراضي)', '80mm Thermal (Default)')
                  : fmt === 'thermal58'
                  ? t('حراري 58 مم', '58mm Thermal')
                  : t('A4 قياسي', 'A4 Standard')}
              </button>
            ))}
          </div>
        </div>

        {/* Independent Status Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {renderDocStatusBadge('rep', repState, repResult)}
          {renderDocStatusBadge('customer', customerState, customerResult)}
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
            'تُستخرج الفاتورتان من عملية بيع واحدة فقط دون إنشاء أي حركة مخزون أو قيد محاسبي أو مديونية مكررة. تعرض فاتورة العميل (المجموعة | إجمالي الكمية | الوحدة | إجمالي القيمة) فقط دون تفاصيل الأصناف الفردية أو النكهات أو سعر الوحدة أو سجل الأسعار.',
            'Both copies are generated from ONE single sales invoice with zero duplicate stock movement, revenue, profit, or customer balance. The customer copy displays (Group | Total Qty | Unit | Total Value) only — without item names, flavors, unit prices, or price history.'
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
