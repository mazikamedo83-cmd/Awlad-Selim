import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Printer, X, FileDown, Loader2, Share2 } from 'lucide-react';
import { useData } from '../../context/DataContext';
import { useOptionalShortcuts } from '../../context/ShortcutsContext';
import { usePreferences } from '../../context/PreferencesContext';
import { translateSystemEntityName } from '../../i18n/translator';
import {
  formatCustomPrintFieldValue,
  getApplicableCustomPrintFields,
} from './PdfExporter';
import { isNativeCapacitor, saveAndShareDocument } from '../../services/native';
import {
  OFFICIAL_LOGO_PATH,
  COMPANY_NAME_EN,
  resolveDisplayCompanyName,
} from '../../utils/branding';
import {
  captureElementAsStandaloneHtml,
  dispatchStandaloneHtmlPrint,
  renderStandaloneHtmlToJpeg,
} from '../../utils/wysiwygPrint';
import {
  resolveEffectivePrinterSettings,
  XPRINTER_PRINT_WIDTH_MM_58,
  XPRINTER_PRINT_WIDTH_MM_80,
} from '../../utils/thermalPrinterConfig';
import {
  measureElementHeightMm,
} from '../../services/thermalPrintService';
import {
  buildDesignerDataContext,
  computeInvoicePrintFinancials,
  renderDesignerElementsHtml,
  resolveEffectiveCopyPrintSettings,
  resolveCopyPrintSettingsForFormat,
  logoNudgeStyle,
  tableBoxStyle,
} from '../../utils/dualInvoicePrint';
import { resolveGlobalPrintConfig } from '../../utils/globalPrintConfig';

export interface PrintStatementRow {
  date: string;
  docNumber: string;
  type: string;
  description?: string;
  debit: number;
  credit: number;
  balanceAfter: number;
}

export interface PrintData {
  title: string;
  docNumber: string;
  docType: string;
  date: string;
  issueTime?: string;
  issuedBy?: string;
  statementPeriod?: string;
  statementRows?: PrintStatementRow[];
  partyName?: string;
  partyId?: string;
  partyEntityType?: 'customer' | 'supplier';
  invoiceId?: string;
  sourceEntities?: Record<string, Record<string, unknown>>;
  partyPhone?: string;
  partyAddress?: string;
  warehouseName?: string;
  branchName?: string;
  branchNumber?: string;
  representativeName?: string;
  representativePhone?: string;
  paymentType?: string;
  items?: Array<{
    name: string;
    unit: string;
    quantity: number;
    price: number;
    discount?: number;
    total: number;
  }>;
  subtotal?: number;
  discountTotal?: number;
  taxTotal?: number;
  grandTotal: number;
  paidAmount?: number;
  remainingAmount?: number;
  previousBalance?: number;
  currentBalance?: number;
  notes?: string;
  tableHeaders?: string[];
  isDraft?: boolean;
  isReprint?: boolean;
  reprintCount?: number;
}

interface PrintDocumentProps {
  isOpen: boolean;
  onClose: () => void;
  data: PrintData | null;
}

const noopRegisterHandler = () => () => {};

export const PrintDocumentModal: React.FC<PrintDocumentProps> = ({ isOpen, onClose, data }) => {
  const { settings, representatives, warehouses, customers, suppliers } = useData();
  const shortcutsCtx = useOptionalShortcuts();
  const registerHandler = shortcutsCtx?.registerHandler ?? noopRegisterHandler;
  const { t, dir, locale } = usePreferences();

  const [printFormat, setPrintFormat] = useState<'a4' | 'thermal80' | 'thermal58'>(
    settings.defaultPrintMode || 'thermal80'
  );
  const globalPrintCfg = useMemo(
    () => resolveGlobalPrintConfig(settings, 'customer', { formatOverride: printFormat }),
    [settings, isOpen, printFormat]
  );
  const thermalCfg = globalPrintCfg.thermal;
  const layoutCfg = globalPrintCfg.layout;

  // Read printer name, copies & silent-print exclusively from Settings & Backup
  const configuredPrinterName = (thermalCfg.defaultPrinterName || '').trim() || undefined;
  const configuredCopies = Math.max(1, Math.min(20, Number(thermalCfg.copies) || 1));
  const [isPrinting, setIsPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);
  const [printNotice, setPrintNotice] = useState<string | null>(null);
  const previewSheetRef = useRef<HTMLDivElement | null>(null);
  const printLockRef = useRef(false);
  const displayCurrency = settings.currency === 'ج.م' ? t('ج.م', 'EGP') : settings.currency;

  const isThermal = printFormat === 'thermal80' || printFormat === 'thermal58';
  const effectivePaperMm =
    printFormat === 'thermal58'
      ? 58
      : printFormat === 'thermal80'
      ? (thermalCfg.paperWidthMm >= 59 && thermalCfg.paperWidthMm < 180 ? thermalCfg.paperWidthMm : 80)
      : 210;
  const effectiveInnerMm =
    printFormat === 'thermal58'
      ? Math.max(20, Math.min(58, thermalCfg.paperWidthMm === 58 ? thermalCfg.printableWidthMm : XPRINTER_PRINT_WIDTH_MM_58))
      : printFormat === 'thermal80'
      ? Math.max(
          20,
          Math.min(
            effectivePaperMm,
            thermalCfg.paperWidthMm >= 59 && thermalCfg.paperWidthMm < 180
              ? thermalCfg.printableWidthMm
              : XPRINTER_PRINT_WIDTH_MM_80
          )
        )
      : 210;
  const fontScale = thermalCfg.fontScale || 1;
  const bottomFeedMm = Math.max(4, thermalCfg.bottomFeedMm ?? 8);
  const baseFontScaleRatio = Math.max(0.5, Math.min(3.6, (layoutCfg.fontSizePx || 10) / 10));
  const effectiveFontMultiplier = fontScale * baseFontScaleRatio;
  const sheetPaddingStyle = isThermal
    ? {
        paddingTop: `${layoutCfg.marginTopMm}mm`,
        paddingRight: `${Math.max(0.5, layoutCfg.marginRightMm)}mm`,
        paddingBottom: `${Math.max(bottomFeedMm, layoutCfg.marginBottomMm)}mm`,
        paddingLeft: `${Math.max(0.5, layoutCfg.marginLeftMm)}mm`,
        lineHeight: layoutCfg.lineHeight,
        textAlign: layoutCfg.textAlign,
        fontFamily: globalPrintCfg.fontFamily,
      }
    : {
        paddingTop: `${layoutCfg.marginTopMm}mm`,
        paddingRight: `${layoutCfg.marginRightMm}mm`,
        paddingBottom: `${layoutCfg.marginBottomMm}mm`,
        paddingLeft: `${layoutCfg.marginLeftMm}mm`,
        lineHeight: layoutCfg.lineHeight,
        textAlign: layoutCfg.textAlign,
        fontSize: `${globalPrintCfg.fontSizePx}px`,
        fontFamily: globalPrintCfg.fontFamily,
      };
  const headerLogoMaxH = Math.max(16, Math.min(200, layoutCfg.logoSizePx || 40));
  const logoPosition = layoutCfg.logoPosition;
  const logoBeside = logoPosition === 'left' || logoPosition === 'right';
  const logoSide: 'ltr' | 'rtl' = logoPosition === 'left' ? 'ltr' : 'rtl';
  // Beside: logo and details share a row; `direction` picks the physical side of the logo.
  const logoRowStyle: React.CSSProperties | undefined = logoBeside
    ? { display: 'flex', alignItems: 'center', gap: '6px', direction: logoSide }
    : undefined;
  const logoImgStyle: React.CSSProperties = { ...(logoBeside ? { maxWidth: '45%', flexShrink: 0, margin: 0 } : {}), ...logoNudgeStyle(layoutCfg) };
  const itemsBoxStyle: React.CSSProperties = tableBoxStyle(layoutCfg);
  const logoTextStyle: React.CSSProperties | undefined = logoBeside ? { flex: 1, minWidth: 0, direction: dir } : undefined;

  const tpl = settings.extraSettings?.invoiceTemplate;
  const showLogo = tpl?.showLogo !== false;
  const showCompanyName = tpl?.showCompanyName !== false && !layoutCfg.hiddenFields?.includes('companyName');
  const showCompanyAddress = tpl?.showCompanyAddress !== false && !layoutCfg.hiddenFields?.includes('companyAddress');
  const showCompanyPhones = tpl?.showCompanyPhones !== false && !layoutCfg.hiddenFields?.includes('companyPhones');
  const showPreviousBalance = tpl?.showPreviousBalance !== false;
  const showRemainingBalance = tpl?.showRemainingBalance !== false;
  const showSignatureBoxes = tpl?.showSignatureBoxes !== false;
  const repPhoneConfig = tpl?.repPhoneConfig;
  const showRepPhone = repPhoneConfig?.showInPrint !== false;
  const repPhoneLabel = (repPhoneConfig?.label || t('هاتف المندوب', 'Rep Phone')).trim();
  const repPhonePlacement = repPhoneConfig?.placement || 'party_box';

  const activeBranches = settings.extraSettings?.branches || [];
  const matchedWarehouse = data?.warehouseName
    ? warehouses.find((w) => w.name === data.warehouseName || w.id === data.warehouseName)
    : undefined;
  const matchedBranch =
    (matchedWarehouse ? activeBranches.find((b) => b.warehouseId === matchedWarehouse.id) : undefined) ||
    activeBranches.find((b) => b.isDefault) ||
    activeBranches[0];
  const resolvedBranchName = (data?.branchName || matchedBranch?.name || '').trim();
  const resolvedBranchNumber = (data?.branchNumber || matchedBranch?.branchNumber || settings.branchNumber || '').trim();
  const resolvedRepPhone = (
    data?.representativePhone ||
    (data?.representativeName ? representatives.find((r) => r.name === data.representativeName)?.phone : '') ||
    repPhoneConfig?.defaultPhone ||
    ''
  ).trim();
  const resolvedPhonesStr = showCompanyPhones
    ? [settings.phone1?.trim(), settings.phone2?.trim()].filter(Boolean).join(' / ')
    : '';
  const resolvedAddressStr = showCompanyAddress ? (settings.address || '').trim() : '';
  const branchLabelStr = [
    resolvedBranchName,
    resolvedBranchNumber ? `${t('فرع رقم:', 'Branch No:')} ${resolvedBranchNumber}` : '',
  ]
    .filter(Boolean)
    .join(' · ');

  const applicableCustomFields = getApplicableCustomPrintFields(tpl?.customPrintFields, data?.docType);
  const headerCustomFields = applicableCustomFields.filter((f) => f.placement === 'header');
  const companyInfoCustomFields = applicableCustomFields.filter((f) => f.placement === 'company_info');
  const partyInfoCustomFields = applicableCustomFields.filter((f) => f.placement === 'party_info');
  const footerCustomFields = applicableCustomFields.filter((f) => f.placement === 'footer');

  const brandLang: 'ar' | 'en' = locale.toLowerCase().startsWith('en') ? 'en' : 'ar';
  const designerCopySettings = useMemo(
    () => resolveCopyPrintSettingsForFormat(resolveEffectiveCopyPrintSettings('customer', settings), 'customer', printFormat),
    [settings, printFormat]
  );
  const designerEntityRecords = useMemo(() => {
    const partyRecord =
      data?.partyEntityType === 'supplier'
        ? suppliers.find((s) => s.id === data.partyId)
        : data?.partyEntityType === 'customer'
          ? customers.find((s) => s.id === data.partyId)
          : undefined;
    const repRecord = data?.representativeName
      ? representatives.find((r) => r.name === data.representativeName)
      : undefined;
    const sourceEntities = data?.sourceEntities || {};
    const partyFields = (partyRecord || {
      name: data?.partyName || '',
      phone: data?.partyPhone || '',
      address: data?.partyAddress || '',
    }) as unknown as Record<string, unknown>;
    return {
      ...sourceEntities,
      // Preserve caller-supplied entity fields; enrich only the active party record.
      customers: {
        ...(sourceEntities.customers || {}),
        ...(data?.partyEntityType === 'customer' ? partyFields : {}),
      },
      suppliers: {
        ...(sourceEntities.suppliers || {}),
        ...(data?.partyEntityType === 'supplier' ? partyFields : {}),
      },
      invoices: {
        ...(sourceEntities.invoices || {}),
        id: data?.invoiceId || (sourceEntities.invoices as Record<string, unknown> | undefined)?.id || '',
        invoiceNumber: data?.docNumber || (sourceEntities.invoices as Record<string, unknown> | undefined)?.invoiceNumber || '',
        date: data?.date || (sourceEntities.invoices as Record<string, unknown> | undefined)?.date || '',
        docType: data?.docType || (sourceEntities.invoices as Record<string, unknown> | undefined)?.docType || '',
        grandTotal: data?.grandTotal ?? (sourceEntities.invoices as Record<string, unknown> | undefined)?.grandTotal ?? 0,
      },
      representatives: {
        ...(sourceEntities.representatives || {}),
        ...((repRecord || {}) as unknown as Record<string, unknown>),
      },
      warehouses: {
        ...(sourceEntities.warehouses || {}),
        ...((matchedWarehouse || {}) as unknown as Record<string, unknown>),
      },
      company: {
        ...(sourceEntities.company || {}),
        name: settings.companyName || (sourceEntities.company as Record<string, unknown> | undefined)?.name || '',
        phone: resolvedPhonesStr || (sourceEntities.company as Record<string, unknown> | undefined)?.phone || '',
        address: settings.address || (sourceEntities.company as Record<string, unknown> | undefined)?.address || '',
      },
    };
  }, [data, suppliers, customers, representatives, matchedWarehouse, settings.companyName, settings.address, resolvedPhonesStr]);
  const designerDataContext = useMemo(
    () => buildDesignerDataContext({
      customerName: data?.partyName,
      customerPhone: data?.partyPhone,
      customerAddress: data?.partyAddress,
      representativeName: data?.representativeName,
      issuedBy: data?.issuedBy,
      warehouseName: data?.warehouseName,
      invoiceNumber: data?.docNumber,
      date: data?.date,
      issueTime: data?.issueTime,
      paymentTypeLabel: data?.paymentType,
      itemsCount: data?.items?.length,
      subtotal: data?.subtotal,
      discountTotal: data?.discountTotal,
      grandTotal: data?.grandTotal,
      paidAmount: data?.paidAmount,
      remainingAmount: data?.remainingAmount,
      previousBalance: data?.previousBalance,
      currentBalance: data?.currentBalance,
      notes: data?.notes,
      currencyLabel: displayCurrency,
      customEntities: designerEntityRecords,
    }, {
      companyName: settings.companyName || '',
      companyPhones: resolvedPhonesStr,
      companyAddress: settings.address || '',
    }, brandLang),
    [data, designerEntityRecords, settings.companyName, settings.address, resolvedPhonesStr, displayCurrency, brandLang]
  );
  const renderDesignerPlacement = (placement: 'header' | 'meta' | 'after_table' | 'totals' | 'footer') =>
    renderDesignerElementsHtml(designerCopySettings.customElements, layoutCfg.textAlign, designerDataContext, placement);
  const designerHeaderHtml = renderDesignerPlacement('header');
  const designerMetaHtml = renderDesignerPlacement('meta');
  const designerAfterTableHtml = renderDesignerPlacement('after_table');
  const designerTotalsHtml = renderDesignerPlacement('totals');
  const designerFooterHtml = renderDesignerPlacement('footer');
  const displayCompanyName = resolveDisplayCompanyName(settings.companyName, brandLang);
  const resolvedFooterText = (
    tpl?.footerText ||
    settings.invoiceNotes ||
    t('شكراً لتعاملكم مع تجارتي ستور', 'Thank you for doing business with TEJARTY STORE')
  ).trim();

  const isStatementDoc = Boolean(data?.statementRows && data.statementRows.length > 0);
  const effectiveIsReprint = Boolean(data?.isReprint || (data?.reprintCount && data.reprintCount > 0));

  useEffect(() => {
    if (isOpen) {
      setPrintFormat(settings.defaultPrintMode || 'thermal80');
      setPrintError(null);
      setPrintNotice(null);
      setIsPrinting(false);
      printLockRef.current = false;
    }
  }, [isOpen, settings.defaultPrintMode]);

  const capturePreviewHtml = async (): Promise<string> => {
    const sheetEl = previewSheetRef.current;
    if (!sheetEl || !data) {
      throw new Error(t('معاينة المستند غير جاهزة للطباعة بعد', 'Document preview is not ready to print yet'));
    }
    return captureElementAsStandaloneHtml(sheetEl, {
      format: printFormat,
      dir,
      lang: brandLang,
      title: `${t(data.docType)} - ${data.docNumber}`,
      paperWidthMm: isThermal ? globalPrintCfg.paperWidthMm : undefined,
      printableWidthMm: isThermal ? effectiveInnerMm : undefined,
      marginTopMm: layoutCfg.marginTopMm,
      marginBottomMm: layoutCfg.marginBottomMm,
      marginRightMm: layoutCfg.marginRightMm,
      marginLeftMm: layoutCfg.marginLeftMm,
      bottomFeedMm: isThermal ? bottomFeedMm : undefined,
      fontScale: isThermal ? fontScale : undefined,
      fontSizePx: globalPrintCfg.fontSizePx,
      lineHeight: layoutCfg.lineHeight,
      skipFontScaleMultiply: true,
    });
  };

  const triggerWysiwygPrint = async () => {
    if (!data || printLockRef.current) return;
    printLockRef.current = true;
    setIsPrinting(true);
    setPrintError(null);
    setPrintNotice(null);
    try {
      const sheetEl = previewSheetRef.current;
      const measuredHeightMm = isThermal ? measureElementHeightMm(sheetEl) : 297;
      const html = await capturePreviewHtml();
      const jobName = `TEJARTY-${data.docNumber || 'DOC'}`;
      const chosenDevice = configuredPrinterName;
      const useSilent = Boolean(chosenDevice && thermalCfg.silentPrint);
      const result = await dispatchStandaloneHtmlPrint({
        html,
        jobName,
        format: printFormat,
        deviceName: chosenDevice,
        silent: useSilent,
        copies: configuredCopies,
        printableWidthMm: isThermal ? effectiveInnerMm : undefined,
        contentHeightMm: measuredHeightMm,
        autoCut: isThermal ? thermalCfg.autoCut : false,
        bottomFeedMm: isThermal ? bottomFeedMm : undefined,
      });
      if (!result.ok) {
        setPrintError(result.error || t('فشل إرسال المستند إلى الطابعة', 'Failed to send document to printer'));
      } else {
        setPrintNotice(
          result.confirmationLevel === 'raw_usb_sent'
            ? t('تم إرسال البيانات الحرارية مباشرة عبر USB للطابعة.', 'Thermal job sent directly via USB.')
            : result.confirmationLevel === 'spooler_accepted'
            ? t('تم تسليم المستند لخدمة الطباعة بنجاح.', 'Document accepted by OS print spooler.')
            : t('تم فتح نافذة الطباعة بالنظام بنجاح.', 'System print dialog opened.')
        );
      }
    } catch (err: any) {
      setPrintError(err?.message || t('تعذر تجهيز المستند للطباعة', 'Unable to prepare document for printing'));
    } finally {
      setIsPrinting(false);
      printLockRef.current = false;
    }
  };

  const handlePrint = () => {
    void triggerWysiwygPrint();
  };

  const handleShareInvoiceImage = async () => {
    if (!data || printLockRef.current) return;
    printLockRef.current = true;
    setIsPrinting(true);
    setPrintError(null);
    setPrintNotice(null);
    try {
      const html = await capturePreviewHtml();
      const jpegBase64 = await renderStandaloneHtmlToJpeg(html, {
        printableWidthMm: isThermal ? effectiveInnerMm : 210,
        quality: 0.9,
      });
      const fileLabel = String(data.docNumber || data.docType || 'invoice').replace(/[^a-zA-Z0-9_-]+/g, '_');
      const result = await saveAndShareDocument({
        filename: `TEJARTY_STORE_${fileLabel}_${Date.now()}.jpg`,
        content: jpegBase64,
        mimeType: 'image/jpeg',
        title: `${t(data.docType)} - ${data.docNumber}`,
        isBase64: true,
      });
      if (!result.ok) throw new Error(result.error || t('تعذرت مشاركة صورة الفاتورة', 'Unable to share invoice image'));
      setPrintNotice(t('تم تجهيز صورة الفاتورة JPG للمشاركة', 'Invoice JPG image is ready to share'));
    } catch (err: any) {
      setPrintError(err?.message || t('تعذر تحويل الفاتورة إلى صورة JPG', 'Unable to convert invoice to JPG'));
    } finally {
      setIsPrinting(false);
      printLockRef.current = false;
    }
  };

  const handleExportPdf = async () => {
    if (!data || printLockRef.current) return;
    printLockRef.current = true;
    setIsPrinting(true);
    setPrintError(null);
    setPrintNotice(null);
    try {
      const html = await capturePreviewHtml();
      if (isNativeCapacitor()) {
        const fileLabel = data.docNumber || data.docType || 'document';
        await saveAndShareDocument({
          filename: `TEJARTY_STORE_${fileLabel}_${Date.now()}.html`,
          content: html,
          mimeType: 'text/html;charset=utf-8',
          title: `${t(data.docType)} - ${data.docNumber}`,
        });
      } else {
        const sheetEl = previewSheetRef.current;
        const measuredHeightMm = isThermal ? measureElementHeightMm(sheetEl) : 297;
        const result = await dispatchStandaloneHtmlPrint({
          html,
          jobName: `TEJARTY-PDF-${data.docNumber || 'DOC'}`,
          format: printFormat,
          silent: false,
          copies: configuredCopies,
          printableWidthMm: isThermal ? effectiveInnerMm : undefined,
          contentHeightMm: measuredHeightMm,
          autoCut: isThermal ? thermalCfg.autoCut : false,
          bottomFeedMm: isThermal ? bottomFeedMm : undefined,
        });
        if (!result.ok) {
          setPrintError(result.error || t('تعذر تصدير المستند', 'Failed to export document'));
        }
      }
    } catch (err: any) {
      setPrintError(err?.message || t('تعذر تجهيز ملف PDF', 'Unable to prepare PDF output'));
    } finally {
      setIsPrinting(false);
      printLockRef.current = false;
    }
  };

  useEffect(() => {
    if (!isOpen || !data) return;
    const unregister = registerHandler('action:print_document', () => {
      void triggerWysiwygPrint();
    });
    const onGlobalPrint = () => {
      void triggerWysiwygPrint();
    };
    window.addEventListener('tejarty:print-active-document', onGlobalPrint);
    return () => {
      unregister();
      window.removeEventListener('tejarty:print-active-document', onGlobalPrint);
    };
  }, [
    isOpen,
    data,
    printFormat,
    configuredCopies,
    configuredPrinterName,
    dir,
    brandLang,
    registerHandler,
    settings,
    resolvedBranchName,
    resolvedBranchNumber,
    resolvedRepPhone,
  ]);

  if (!isOpen || !data) return null;

  const fmtMoney = (n: number) => Math.abs(Number(n || 0)).toFixed(2);
  const balanceLabel = (n: number | undefined, period: 'previous' | 'current') => {
    const isReceipt = /سند قبض|إيصال تحصيل|receipt/i.test(String(data.docType || ''));
    const periodLabel = period === 'previous'
      ? t('الرصيد السابق', 'Previous Balance')
      : isReceipt
        ? t('الرصيد الحالي للعميل', 'Customer Balance After Collection')
        : t('الرصيد الحالي بعد الفاتورة', 'Current Balance After Invoice');
    const kindLabel = Number(n || 0) < -0.005
      ? t('رصيد دائن للعميل', 'Customer Credit')
      : t('مديونية على العميل', 'Customer Debt');
    return `${periodLabel} — ${kindLabel}`;
  };
  const statementBalanceLabel = (n: number) => Number(n || 0) < -0.005
    ? t('دائن', 'Credit')
    : Number(n || 0) > 0.005
      ? t('مدين', 'Debit')
      : t('ماعليكش حاجة', 'Nothing Due');
  const statementTotals = (data.statementRows || []).reduce(
    (totals, row) => ({
      debit: totals.debit + Math.max(0, Number(row.debit || 0)),
      credit: totals.credit + Math.max(0, Number(row.credit || 0)),
    }),
    { debit: 0, credit: 0 }
  );
  const thermalFontSizePx = (base: number) => `${Math.round(base * effectiveFontMultiplier * 10) / 10}px`;
  const fin = computeInvoicePrintFinancials({
    subtotal: data.subtotal,
    discountTotal: data.discountTotal,
    taxTotal: data.taxTotal,
    grandTotal: data.grandTotal,
    paidAmount: data.paidAmount,
    remainingAmount: data.remainingAmount,
    previousBalance: data.previousBalance,
    currentBalance: data.currentBalance,
  });

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto print-isolation-root">
      {/* Screen Backdrop */}
      <div className="fixed inset-0 bg-slate-900/70 backdrop-blur-xs no-print" onClick={onClose} />

      <div dir={dir} className="flex min-h-full items-center justify-center p-1.5 sm:p-3 text-start">
        <div className="relative w-full max-w-[calc(100vw-0.75rem)] sm:max-w-4xl max-h-[94dvh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 overflow-hidden no-print-wrapper">
          {/* Controls Bar (hidden during actual print) */}
          <div className="shrink-0 flex flex-wrap items-center justify-between border-b-2 border-[#FFB800] bg-[#001868] text-white px-2.5 sm:px-4 py-2 no-print gap-2">
            <div className="flex items-center gap-2 flex-wrap min-w-0">
              <span className="font-bold text-xs whitespace-nowrap">{t('معاينة المستند والطباعة:', 'Document Preview & Print:')}</span>
              <div className="flex flex-wrap bg-[#001050] p-0.5 rounded-lg text-[11px] sm:text-xs font-medium">
                <button
                  type="button"
                  onClick={() => setPrintFormat('thermal80')}
                  className={`px-2 sm:px-2.5 py-1 rounded-md transition-all cursor-pointer whitespace-nowrap ${
                    printFormat === 'thermal80' ? 'bg-[#002888] text-white shadow-xs' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {t('حراري 80 مم (XP-Q805K)', 'Thermal 80mm (XP-Q805K)')}
                </button>
                <button
                  type="button"
                  onClick={() => setPrintFormat('thermal58')}
                  className={`px-2 sm:px-2.5 py-1 rounded-md transition-all cursor-pointer whitespace-nowrap ${
                    printFormat === 'thermal58' ? 'bg-[#002888] text-white shadow-xs' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {t('حراري 58 مم', 'Thermal 58mm')}
                </button>
                <button
                  type="button"
                  onClick={() => setPrintFormat('a4')}
                  className={`px-2 sm:px-2.5 py-1 rounded-md transition-all cursor-pointer whitespace-nowrap ${
                    printFormat === 'a4' ? 'bg-[#002888] text-white shadow-xs' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {t('ورق قياسي A4', 'Standard A4')}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto justify-end">
              <button
                type="button"
                disabled={isPrinting}
                onClick={() => void handleShareInvoiceImage()}
                className="flex items-center gap-1.5 bg-[#0B6B45] hover:bg-[#087A4D] text-white text-[11px] sm:text-xs font-bold px-2.5 sm:px-3 py-1.5 rounded-lg shadow-xs transition-all active:scale-95 cursor-pointer disabled:opacity-60"
              >
                <Share2 className="w-3.5 h-3.5 shrink-0" />
                <span>{t('مشاركة الفاتورة صورة JPG', 'Share Invoice as JPG')}</span>
              </button>
              <button
                type="button"
                disabled={isPrinting}
                onClick={() => void handleExportPdf()}
                className="flex items-center gap-1.5 bg-[#002888] hover:bg-[#0038A0] text-white text-[11px] sm:text-xs font-bold px-2.5 sm:px-3 py-1.5 rounded-lg shadow-xs transition-all active:scale-95 cursor-pointer disabled:opacity-60"
              >
                <FileDown className="w-3.5 h-3.5 shrink-0" />
                <span>{t('تصدير / حفظ PDF', 'Export / Save PDF')}</span>
              </button>
              <button
                type="button"
                disabled={isPrinting}
                onClick={handlePrint}
                className="flex items-center gap-1.5 bg-white text-[#001868] hover:bg-[#EEF3FA] text-[11px] sm:text-xs font-black px-2.5 sm:px-3 py-1.5 rounded-lg shadow-xs transition-all active:scale-95 cursor-pointer disabled:opacity-60"
              >
                {isPrinting ? <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" /> : <Printer className="w-3.5 h-3.5 shrink-0" />}
                <span>{isPrinting ? t('جاري تجهيز الطباعة...', 'Preparing print...') : t('طباعة المستند الآن', 'Print Document Now')}</span>
              </button>
              <button
                type="button"
                onClick={onClose}
                aria-label={t('إغلاق', 'Close')}
                className="rounded-lg p-1.5 text-slate-300 hover:bg-slate-700 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {printError && (
            <div className="shrink-0 bg-rose-50 border-b border-rose-200 text-rose-800 px-3 py-1.5 text-xs font-bold flex items-center justify-between gap-2 no-print">
              <span>{printError}</span>
              <button type="button" onClick={() => setPrintError(null)} className="underline text-[11px] cursor-pointer">
                {t('إخفاء', 'Dismiss')}
              </button>
            </div>
          )}
          {printNotice && !printError && (
            <div className="shrink-0 bg-emerald-50 border-b border-emerald-200 text-emerald-800 px-3 py-1.5 text-xs font-bold flex items-center justify-between gap-2 no-print">
              <span>{printNotice}</span>
              <button type="button" onClick={() => setPrintNotice(null)} className="underline text-[11px] cursor-pointer">
                {t('إخفاء', 'Dismiss')}
              </button>
            </div>
          )}

          {/* Printable Document Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto p-2 sm:p-5 bg-slate-100 flex flex-col items-start sm:items-center print-container">
            {/* A4 FORMAT */}
            {printFormat === 'a4' && (
              <div
                ref={previewSheetRef}
                style={sheetPaddingStyle}
                className="print-sheet a4-sheet w-[210mm] max-w-none shrink-0 mx-auto min-h-[297mm] bg-white p-5 sm:p-8 shadow-md border border-slate-300 text-slate-900 rounded-sm text-sm print:p-0 print:border-none print:shadow-none print:w-full"
              >
                {data.isDraft && (
                  <div className="mb-3 px-3 py-1.5 rounded-lg border-2 border-dashed border-amber-500 bg-amber-50 text-amber-900 text-center text-xs font-black">
                    {t('مسودة غير معتمدة — للمراجعة فقط ولا يُعتد بها كفاتورة أو سند نهائي', 'UNAPPROVED DRAFT — FOR REVIEW ONLY, NOT A FINAL DOCUMENT')}
                  </div>
                )}
                {effectiveIsReprint && (
                  <div className="mb-2 text-center">
                    <span className="inline-block px-2.5 py-0.5 border border-dashed border-slate-500 rounded text-[11px] font-black text-slate-700">
                      {t('نسخة معادة الطباعة', 'REPRINT COPY')}
                    </span>
                  </div>
                )}
                {/* Header with Official Logo */}
                <div className="flex items-center justify-between border-b-2 border-[#001868] pb-5" style={{ ...(logoBeside ? { direction: logoSide } : {}), ...(logoPosition === 'top' ? { flexDirection: 'column' as const } : {}), paddingBottom: `${Math.max(6, layoutCfg.spacingPx)}px`, marginBottom: `${Math.max(6, layoutCfg.spacingPx)}px` }}>
                  {showLogo ? (
                    <div className="w-48">
                      <img
                        src={OFFICIAL_LOGO_PATH}
                        alt={COMPANY_NAME_EN}
                        style={{ maxHeight: `${headerLogoMaxH}px`, ...logoNudgeStyle(layoutCfg) }}
                        className="object-contain"
                      />
                    </div>
                  ) : (
                    <div className="w-16" />
                  )}
                  <div className="text-center flex-1 px-4" style={logoBeside ? { direction: dir } : undefined}>
                    {showCompanyName && (
                      <h1 className="font-black text-[#001868] tracking-tight" style={{ fontSize: `${globalPrintCfg.headerFontSizePx}px` }}>{displayCompanyName}</h1>
                    )}
                    {settings.companySubtitle?.trim() && (
                      <p className="text-xs font-semibold text-slate-600 mt-1">{settings.companySubtitle}</p>
                    )}
                    {branchLabelStr && (
                      <p className="text-[11px] font-bold text-blue-900 mt-0.5">{branchLabelStr}</p>
                    )}
                    {(resolvedAddressStr || resolvedPhonesStr) && (
                      <div className="text-[11px] text-slate-500 mt-1.5 flex flex-wrap justify-center gap-3">
                        {resolvedAddressStr && <span>{resolvedAddressStr}</span>}
                        {resolvedAddressStr && resolvedPhonesStr && <span>•</span>}
                        {resolvedPhonesStr && <span>{t('هاتف:', 'Tel:')} {resolvedPhonesStr}</span>}
                      </div>
                    )}
                    {showRepPhone && repPhonePlacement === 'header' && resolvedRepPhone && (
                      <p className="text-[11px] font-bold text-blue-900 mt-1 font-mono">
                        {repPhoneLabel}: {resolvedRepPhone}
                      </p>
                    )}
                    {(companyInfoCustomFields.length > 0 || headerCustomFields.length > 0) && (
                      <div className="mt-1.5 flex flex-wrap justify-center gap-x-4 gap-y-0.5 text-[11px] text-slate-700 font-semibold">
                        {[...companyInfoCustomFields, ...headerCustomFields].map((cf) => (
                          <span key={cf.id}>
                            <strong className="text-blue-950">{cf.label}:</strong>{' '}
                            <span>{formatCustomPrintFieldValue(cf, locale)}</span>
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="w-44 text-end font-mono text-xs text-slate-600 space-y-1" style={logoBeside ? { direction: dir } : undefined}>
                    <div className="bg-blue-50 border border-blue-200 p-2 rounded-lg text-center">
                      <span className="block font-bold text-blue-900 text-sm">{t(data.docType)}</span>
                      <span className="font-extrabold text-blue-700 text-base">{data.docNumber}</span>
                    </div>
                  </div>
                </div>

                {/* Document & Party Meta */}
                <div
                  className="grid grid-cols-2 my-4 p-3 bg-slate-50 rounded-xl border border-slate-200"
                  style={{
                    gap: `${Math.max(4, layoutCfg.columnGapPx * 2)}px`,
                    marginTop: `${Math.max(4, layoutCfg.spacingPx)}px`,
                    marginBottom: `${Math.max(4, layoutCfg.spacingPx)}px`,
                    fontSize: `${globalPrintCfg.metaFontSizePx}px`,
                  }}
                >
                  <div className="space-y-1.5">
                    <div className="flex"><span className="text-slate-500 w-28">{t('العميل / الطرف:', 'Customer / Party:')}</span><strong className="text-slate-800">{data.partyName ? translateSystemEntityName(data.partyName) : t('نقدي / عام', 'Cash / Walk-in')}</strong></div>
                    {data.partyPhone && <div className="flex"><span className="text-slate-500 w-28">{t('رقم الهاتف:', 'Phone:')}</span><span dir="ltr">{data.partyPhone}</span></div>}
                    {data.partyAddress && <div className="flex"><span className="text-slate-500 w-28">{t('العنوان:', 'Address:')}</span><span>{data.partyAddress}</span></div>}
                    {data.representativeName && <div className="flex"><span className="text-slate-500 w-28">{t('المندوب المسؤول:', 'Representative:')}</span><strong className="text-blue-800">{data.representativeName}</strong></div>}
                    {data.issuedBy && <div className="flex"><span className="text-slate-500 w-28">{t('المستخدم:', 'User:')}</span><span className="font-semibold">{data.issuedBy}</span></div>}
                    {showRepPhone && repPhonePlacement === 'party_box' && resolvedRepPhone && (
                      <div className="flex"><span className="text-slate-500 w-28">{repPhoneLabel}:</span><span className="font-mono font-bold text-blue-900" dir="ltr">{resolvedRepPhone}</span></div>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex"><span className="text-slate-500 w-28">{t('تاريخ التحرير:', 'Issue Date:')}</span><strong>{data.date}{data.issueTime ? ` — ${data.issueTime}` : ''}</strong></div>
                    {data.statementPeriod && <div className="flex"><span className="text-slate-500 w-28">{t('الفترة:', 'Period:')}</span><span className="font-semibold">{data.statementPeriod}</span></div>}
                    {data.warehouseName && <div className="flex"><span className="text-slate-500 w-28">{t('المستودع المصروف:', 'Warehouse:')}</span><span>{translateSystemEntityName(data.warehouseName)}</span></div>}
                    {branchLabelStr && <div className="flex"><span className="text-slate-500 w-28">{t('الفرع:', 'Branch:')}</span><span className="font-semibold">{branchLabelStr}</span></div>}
                    {data.paymentType && <div className="flex"><span className="text-slate-500 w-28">{t('نوع الدفع:', 'Payment Type:')}</span><span className="px-2 py-0.5 rounded bg-slate-200 font-bold">{t(data.paymentType)}</span></div>}
                    {partyInfoCustomFields.map((cf) => (
                      <div key={cf.id} className="flex">
                        <span className="text-slate-500 w-28">{cf.label}:</span>
                        <span className="font-semibold">{formatCustomPrintFieldValue(cf, locale)}</span>
                      </div>
                    ))}
                  </div>
                </div>

{designerHeaderHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerHeaderHtml }} />}
                {designerMetaHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerMetaHtml }} />}
                {/* Items / Statement Table */}
                {data.items && data.items.length > 0 && (
                  <table
                    className="w-full border-collapse my-4"
                    style={{
                      fontSize: `${globalPrintCfg.fontSizePx}px`,
                      textAlign: layoutCfg.textAlign,
                      marginBottom: `${Math.max(4, layoutCfg.tableToTotalsSpacingPx)}px`,
                      ...itemsBoxStyle,
                    }}
                  >
                    <thead>
                      <tr className="bg-blue-950 text-white font-bold">
                        <th className="border border-blue-900 w-10" style={{ padding: `${Math.max(3, Math.round((layoutCfg.rowHeightPx - globalPrintCfg.fontSizePx) / 2))}px ${Math.max(2, layoutCfg.columnGapPx)}px`, textAlign: layoutCfg.numberAlign }}>{data.tableHeaders?.[0] || t('م', '#')}</th>
                        <th className="border border-blue-900" style={{ padding: `${Math.max(3, Math.round((layoutCfg.rowHeightPx - globalPrintCfg.fontSizePx) / 2))}px ${Math.max(2, layoutCfg.columnGapPx)}px`, textAlign: layoutCfg.textAlign }}>{data.tableHeaders?.[1] || t('بيان الصنف والسلعة الغذائية', 'Item Description')}</th>
                        <th className="border border-blue-900 w-24" style={{ padding: `${Math.max(3, Math.round((layoutCfg.rowHeightPx - globalPrintCfg.fontSizePx) / 2))}px ${Math.max(2, layoutCfg.columnGapPx)}px`, textAlign: layoutCfg.textAlign }}>{data.tableHeaders?.[2] || t('الوحدة', 'Unit')}</th>
                        <th className="border border-blue-900 w-20" style={{ padding: `${Math.max(3, Math.round((layoutCfg.rowHeightPx - globalPrintCfg.fontSizePx) / 2))}px ${Math.max(2, layoutCfg.columnGapPx)}px`, textAlign: layoutCfg.numberAlign }}>{data.tableHeaders?.[3] || t('الكمية', 'Qty')}</th>
                        <th className="border border-blue-900 w-24" style={{ padding: `${Math.max(3, Math.round((layoutCfg.rowHeightPx - globalPrintCfg.fontSizePx) / 2))}px ${Math.max(2, layoutCfg.columnGapPx)}px`, textAlign: layoutCfg.numberAlign }}>{data.tableHeaders?.[4] || t('سعر الوحدة', 'Unit Price')}</th>
                        <th className="border border-blue-900 w-20" style={{ padding: `${Math.max(3, Math.round((layoutCfg.rowHeightPx - globalPrintCfg.fontSizePx) / 2))}px ${Math.max(2, layoutCfg.columnGapPx)}px`, textAlign: layoutCfg.numberAlign }}>{data.tableHeaders?.[5] || t('الخصم', 'Discount')}</th>
                        <th className="border border-blue-900 w-28" style={{ padding: `${Math.max(3, Math.round((layoutCfg.rowHeightPx - globalPrintCfg.fontSizePx) / 2))}px ${Math.max(2, layoutCfg.columnGapPx)}px`, textAlign: layoutCfg.numberAlign }}>{data.tableHeaders?.[6] || t('الإجمالي', 'Total')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {data.items.map((item, idx) => {
                        const cellStyle = {
                          padding: `${Math.max(3, Math.round((layoutCfg.rowHeightPx - globalPrintCfg.fontSizePx) / 2))}px ${Math.max(2, layoutCfg.columnGapPx)}px`,
                          lineHeight: layoutCfg.lineHeight,
                          whiteSpace: (layoutCfg.wrapText ? 'normal' : 'nowrap') as 'normal' | 'nowrap',
                        };
                        return (
                          <tr key={idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                            <td className="border border-slate-200 font-bold text-slate-500" style={{ ...cellStyle, textAlign: layoutCfg.numberAlign }}>{idx + 1}</td>
                            <td className="border border-slate-200 font-semibold break-words" style={{ ...cellStyle, textAlign: layoutCfg.textAlign }}>{item.name}</td>
                            <td className="border border-slate-200 text-slate-600" style={{ ...cellStyle, textAlign: layoutCfg.textAlign }}>{t(item.unit)}</td>
                            <td className="border border-slate-200 font-bold" style={{ ...cellStyle, textAlign: layoutCfg.numberAlign }}>{item.quantity}</td>
                            <td className="border border-slate-200 font-mono" style={{ ...cellStyle, textAlign: layoutCfg.numberAlign }} dir="ltr">{fmtMoney(item.price)}</td>
                            <td className="border border-slate-200 text-slate-500 font-mono" style={{ ...cellStyle, textAlign: layoutCfg.numberAlign }} dir="ltr">{item.discount ? fmtMoney(item.discount) : '-'}</td>
                            <td className="border border-slate-200 font-bold text-blue-950 font-mono" style={{ ...cellStyle, textAlign: layoutCfg.numberAlign }} dir="ltr">{fmtMoney(item.total)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}

{designerAfterTableHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerAfterTableHtml }} />}
                {/* Totals Summary */}
                <div className="flex justify-between items-start gap-6" style={{ marginTop: `${Math.max(6, layoutCfg.tableToTotalsSpacingPx)}px` }}>
                  <div className="flex-1 text-slate-600 border border-slate-200 rounded-xl p-3 bg-slate-50" style={{ fontSize: `${globalPrintCfg.metaFontSizePx}px` }}>
                    <p className="font-bold text-slate-800 mb-1">{t('ملاحظات وشروط الفاتورة:', 'Invoice Notes & Terms:')}</p>
                    <p className="leading-relaxed">{data.notes || resolvedFooterText}</p>
                    <div className="mt-3 pt-3 border-t border-slate-200 flex flex-wrap justify-between gap-2 text-[11px] text-slate-500 font-mono">
                      <span>{settings.commercialRegistration}</span>
                      <span>{settings.taxNumber}</span>
                    </div>
                  </div>

                  <div className="w-72 bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2" style={{ fontSize: `${globalPrintCfg.totalsFontSizePx}px` }}>
                    {isStatementDoc ? (
                      <>
                        <div className="flex justify-between gap-2 text-slate-700">
                          <span>{t('إجمالي المديونية', 'Total Debits')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(statementTotals.debit)} {displayCurrency}</span>
                        </div>
                        <div className="flex justify-between gap-2 text-emerald-700 font-semibold">
                          <span>{t('إجمالي ما تم دفعه / تحصيله', 'Total Paid / Collected')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(statementTotals.credit)} {displayCurrency}</span>
                        </div>
                        {showPreviousBalance && data.previousBalance !== undefined && (
                          <div className="flex justify-between text-slate-600">
                            <span>{balanceLabel(data.previousBalance ?? fin.previousBalance, 'previous')}</span>
                            <span className="font-semibold font-mono whitespace-nowrap" dir="ltr">{fmtMoney(data.previousBalance)} {displayCurrency}</span>
                          </div>
                        )}
                        <div className="flex justify-between text-sm font-black text-blue-950 pt-2 border-t border-slate-300">
                          <span>{balanceLabel(data.currentBalance ?? fin.currentBalance, 'current')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(data.currentBalance !== undefined ? data.currentBalance : data.grandTotal)} {displayCurrency}</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="flex justify-between gap-2 text-slate-600">
                          <span>{t('إجمالي الفاتورة:', 'Subtotal:')}</span>
                          <span className="font-semibold font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.subtotal)} {displayCurrency}</span>
                        </div>
                        {fin.showManualDiscount && (
                          <div className="flex justify-between gap-2 text-red-600">
                            <span>{t('الخصم اليدوي:', 'Manual Discount:')}</span>
                            <span className="font-semibold font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.discountTotal)} {displayCurrency}</span>
                          </div>
                        )}
                        {fin.showTax && (
                          <div className="flex justify-between gap-2 text-slate-700">
                            <span>{t('الضريبة:', 'Tax:')}</span>
                            <span className="font-semibold font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.taxTotal)} {displayCurrency}</span>
                          </div>
                        )}
                        <div className="flex justify-between gap-2 text-sm font-black text-blue-950 pt-2 border-t border-slate-300">
                          <span>{t('صافي الفاتورة:', 'Net Total:')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.netTotal)} {displayCurrency}</span>
                        </div>
                        {data.paidAmount !== undefined && (
                          <div className="flex justify-between gap-2 text-emerald-700 font-bold pt-1">
                            <span>{t('المدفوع:', 'Paid:')}</span>
                            <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.paidAmount)} {displayCurrency}</span>
                          </div>
                        )}
                        {showPreviousBalance && fin.showPreviousBalance && (
                          <div className="flex justify-between gap-2 text-slate-700 font-semibold pt-1">
                            <span>{balanceLabel(data.previousBalance ?? fin.previousBalance, 'previous')}</span>
                            <span className="font-semibold font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.previousBalance!)} {displayCurrency}</span>
                          </div>
                        )}
                        {showRemainingBalance && fin.showRemainingAmount && (
                          <div className="flex justify-between gap-2 text-red-700 font-bold pt-1">
                            <span>{t('المتبقي من الفاتورة:', 'Remaining from Invoice:')}</span>
                            <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.remainingAmount)} {displayCurrency}</span>
                          </div>
                        )}
                        {fin.showCurrentBalance && (
                          <div className="flex justify-between gap-2 text-slate-900 font-black pt-1 border-t border-dashed border-slate-300">
                            <span>{balanceLabel(fin.currentBalance, 'current')}</span>
                            <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.currentBalance!)} {displayCurrency}</span>
                          </div>
                        )}
                      </>
                    )}
                  </div>
                </div>

{designerTotalsHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerTotalsHtml }} />}
                {((showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone) || footerCustomFields.length > 0) && (
                  <div className="mt-4 pt-3 border-t border-slate-200 flex flex-wrap gap-x-5 gap-y-1 text-xs font-semibold text-blue-950">
                    {showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone && (
                      <span className="font-mono">
                        <strong>{repPhoneLabel}:</strong> {resolvedRepPhone}
                      </span>
                    )}
                    {footerCustomFields.map((cf) => (
                      <span key={cf.id}>
                        <strong>{cf.label}:</strong> {formatCustomPrintFieldValue(cf, locale)}
                      </span>
                    ))}
                  </div>
                )}

{designerFooterHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerFooterHtml }} />}
                {showSignatureBoxes && (
                  <div className="grid grid-cols-3 gap-6 text-center text-xs mt-12 pt-6 border-t border-slate-200">
                    <div>
                      <span className="block text-slate-500 font-semibold mb-8">{t('المستلم / العميل', 'Recipient / Customer')}</span>
                      <span className="border-t border-slate-400 block pt-1 text-slate-400">{t('التوقيع / البصمة', 'Signature')}</span>
                    </div>
                    <div>
                      <span className="block text-slate-500 font-semibold mb-8">{t('أمين المستودع / المحاسب', 'Warehouse / Accountant')}</span>
                      <span className="border-t border-slate-400 block pt-1 text-slate-400">{t('التوقيع', 'Signature')}</span>
                    </div>
                    <div>
                      <span className="block text-slate-500 font-semibold mb-8">{t('ختم تجارتي ستور', 'TEJARTY STORE Stamp')}</span>
                      <div className="w-20 h-10 border-2 border-dashed border-[#002888]/40 rounded-lg mx-auto flex items-center justify-center text-[10px] text-[#002888]">
                        {t('ختم الإدارة', 'Official Stamp')}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* THERMAL 80MM FORMAT (Xprinter XP-Q805K: 80mm roll / 72mm printable width / 576 dots @ 203 DPI) */}
            {printFormat === 'thermal80' && (
              <div
                ref={previewSheetRef}
                style={{
                  width: `${effectiveInnerMm}mm`,
                  maxWidth: `${effectiveInnerMm}mm`,
                  fontSize: thermalFontSizePx(11),
                  ...sheetPaddingStyle,
                }}
                className="print-sheet thermal-80 mx-auto shrink-0 bg-white px-1.5 pt-2 shadow-md border border-slate-300 text-black rounded-sm font-sans leading-snug"
              >
                {data.isDraft && (
                  <div className="mb-1.5 px-1.5 py-1 border border-dashed border-black text-center font-black" style={{ fontSize: thermalFontSizePx(10) }}>
                    {t('مسودة غير معتمدة', 'UNAPPROVED DRAFT')}
                  </div>
                )}
                {effectiveIsReprint && (
                  <div className="mb-1 text-center">
                    <span className="inline-block px-2 py-0.5 border border-dashed border-black font-black" style={{ fontSize: thermalFontSizePx(9.5) }}>
                      {t('نسخة معادة الطباعة', 'REPRINT COPY')}
                    </span>
                  </div>
                )}

                {/* Header */}
                <div className="text-center pb-2 border-b-2 border-black" style={{ paddingBottom: `${Math.max(4, layoutCfg.spacingPx)}px`, marginBottom: `${Math.max(4, layoutCfg.spacingPx)}px` }}>
                  <div style={logoRowStyle}>
                  {showLogo && (
                    <img
                      src={OFFICIAL_LOGO_PATH}
                      alt={COMPANY_NAME_EN}
                      style={{ maxHeight: `${headerLogoMaxH}px` , ...logoImgStyle }}
                      className="mx-auto object-contain mb-1"
                    />
                  )}
                  <div style={logoTextStyle}>
                  {showCompanyName && (
                    <h2 className="font-black" style={{ fontSize: `${globalPrintCfg.headerFontSizePx}px` }}>{displayCompanyName}</h2>
                  )}
                  {branchLabelStr && <p className="font-bold" style={{ fontSize: thermalFontSizePx(9.5) }}>{branchLabelStr}</p>}
                  {resolvedPhonesStr && <p dir="ltr" className="font-mono font-semibold" style={{ fontSize: thermalFontSizePx(9.5) }}>{resolvedPhonesStr}</p>}
                  {resolvedAddressStr && <p className="break-words" style={{ fontSize: thermalFontSizePx(9) }}>{resolvedAddressStr}</p>}
                  {showRepPhone && repPhonePlacement === 'header' && resolvedRepPhone && (
                    <p className="font-mono font-bold" dir="ltr" style={{ fontSize: thermalFontSizePx(9.5) }}>
                      {repPhoneLabel}: {resolvedRepPhone}
                    </p>
                  )}
                  {[...companyInfoCustomFields, ...headerCustomFields].map((cf) => (
                    <p key={cf.id} className="font-semibold break-words" style={{ fontSize: thermalFontSizePx(9) }}>
                      {cf.label}: {formatCustomPrintFieldValue(cf, locale)}
                    </p>
                  ))}
                  </div>
                  </div>
                </div>

                {/* Metadata */}
                <div className="my-1.5 pb-1.5 border-b border-dashed border-black space-y-0.5" style={{ fontSize: thermalFontSizePx(10.2) }}>
                  <div className="flex justify-between gap-2 font-black">
                    <span>{t(data.docType)}:</span>
                    <span className="font-mono" dir="ltr">{data.docNumber}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>{t('التاريخ:', 'Date:')}</span>
                    <span className="font-mono" dir="ltr">{data.date}{data.issueTime ? ` ${data.issueTime}` : ''}</span>
                  </div>
                  {data.statementPeriod && (
                    <div className="flex justify-between gap-2">
                      <span>{t('الفترة:', 'Period:')}</span>
                      <span className="font-semibold text-end">{data.statementPeriod}</span>
                    </div>
                  )}
                  {data.partyName && (
                    <div className="flex justify-between gap-2 font-bold">
                      <span className="shrink-0">{t('الطرف:', 'Party:')}</span>
                      <span className="text-end break-words">{translateSystemEntityName(data.partyName)}</span>
                    </div>
                  )}
                  {data.partyPhone && (
                    <div className="flex justify-between gap-2">
                      <span>{t('الهاتف:', 'Phone:')}</span>
                      <span className="font-mono" dir="ltr">{data.partyPhone}</span>
                    </div>
                  )}
                  {data.representativeName && (
                    <div className="flex justify-between gap-2">
                      <span className="shrink-0">{t('المندوب:', 'Rep:')}</span>
                      <span className="text-end break-words">{data.representativeName}</span>
                    </div>
                  )}
                  {data.issuedBy && (
                    <div className="flex justify-between gap-2">
                      <span className="shrink-0">{t('المستخدم:', 'User:')}</span>
                      <span className="text-end break-words">{data.issuedBy}</span>
                    </div>
                  )}
                  {data.warehouseName && (
                    <div className="flex justify-between gap-2">
                      <span className="shrink-0">{t('المخزن:', 'Store:')}</span>
                      <span className="text-end break-words">{translateSystemEntityName(data.warehouseName)}</span>
                    </div>
                  )}
                  {data.paymentType && (
                    <div className="flex justify-between gap-2 font-bold">
                      <span>{t('الدفع:', 'Payment:')}</span>
                      <span>{t(data.paymentType)}</span>
                    </div>
                  )}
                  {showRepPhone && repPhonePlacement === 'party_box' && resolvedRepPhone && (
                    <div className="flex justify-between gap-2">
                      <span>{repPhoneLabel}:</span>
                      <span className="font-mono" dir="ltr">{resolvedRepPhone}</span>
                    </div>
                  )}
                  {partyInfoCustomFields.map((cf) => (
                    <div key={cf.id} className="flex justify-between gap-2">
                      <span>{cf.label}:</span>
                      <span className="text-end break-words">{formatCustomPrintFieldValue(cf, locale)}</span>
                    </div>
                  ))}
                </div>

{designerHeaderHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerHeaderHtml }} />}
                {designerMetaHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerMetaHtml }} />}
                {/* Previous Balance before statement rows (invoices display it inside ordered totals block below) */}
                {isStatementDoc && showPreviousBalance && data.previousBalance !== undefined && (
                  <div className="flex justify-between gap-2 py-1 border-b border-dashed border-black font-bold" style={{ fontSize: thermalFontSizePx(10.5) }}>
                    <span>{balanceLabel(data.previousBalance ?? fin.previousBalance, 'previous')}</span>
                    <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(data.previousBalance)} {displayCurrency}</span>
                  </div>
                )}

                {/* Dedicated Account Statement Thermal Ledger */}
                {isStatementDoc && data.statementRows && (
                  <div className="my-1.5 border-b-2 border-black" style={itemsBoxStyle}>
                    <div className="flex justify-between font-black border-b border-black pb-0.5 mb-0.5" style={{ fontSize: thermalFontSizePx(9.5) }}>
                      <span>{t('الحركة / المستند', 'Entry / Doc')}</span>
                      <span>{t('الرصيد بعد', 'Balance')}</span>
                    </div>
                    {data.statementRows.map((row, idx) => (
                      <div key={idx} className="thermal-stmt-row py-1 border-b border-dashed border-slate-500 last:border-b-0 break-inside-avoid">
                        <div className="flex justify-between gap-1 font-bold" style={{ fontSize: thermalFontSizePx(9.8) }}>
                          <span className="break-words">{row.type}</span>
                          <span className="font-mono shrink-0" dir="ltr">{row.date}</span>
                        </div>
                        {row.docNumber && (
                          <div className="text-slate-700 font-mono" style={{ fontSize: thermalFontSizePx(9) }} dir="ltr">
                            #{row.docNumber}
                          </div>
                        )}
                        <div className="flex justify-between gap-2 mt-0.5" style={{ fontSize: thermalFontSizePx(9.5) }}>
                          <span className="font-semibold">
                            {row.debit > 0 ? `${t('مدين:', 'DR:')} ${fmtMoney(row.debit)}` : ''}
                            {row.debit > 0 && row.credit > 0 ? ' · ' : ''}
                            {row.credit > 0 ? `${t('دائن:', 'CR:')} ${fmtMoney(row.credit)}` : ''}
                            {row.debit === 0 && row.credit === 0 ? '—' : ''}
                          </span>
                          <span className="font-mono font-black shrink-0" dir="ltr">{fmtMoney(row.balanceAfter)} <small>{statementBalanceLabel(row.balanceAfter)}</small></span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Stacked 2-Line Thermal Items (NO squeezed columns, NO truncated Arabic names) */}
                {!isStatementDoc && data.items && data.items.length > 0 && (
                  <div className="my-1.5 border-b-2 border-black" style={itemsBoxStyle}>
                    <div className="flex justify-between font-black border-b border-black pb-0.5 mb-0.5" style={{ fontSize: thermalFontSizePx(9.8) }}>
                      <span>{t('الصنف (الكمية × السعر)', 'Item (Qty × Price)')}</span>
                      <span>{t('الإجمالي', 'Total')}</span>
                    </div>
                    {data.items.map((item, i) => (
                      <div key={i} className="thermal-item-block py-1 border-b border-dashed border-slate-500 last:border-b-0 break-inside-avoid">
                        <div className="font-extrabold break-words leading-snug" style={{ fontSize: thermalFontSizePx(10.5) }}>
                          {item.name}
                        </div>
                        <div className="flex justify-between items-baseline gap-2 mt-0.5" style={{ fontSize: thermalFontSizePx(9.8) }}>
                          <span className="font-semibold text-slate-900">
                            {item.quantity} {t(item.unit)} × <span className="font-mono" dir="ltr">{fmtMoney(item.price)}</span>
                            {item.discount && item.discount > 0 ? (
                              <span className="font-bold"> ({t('خصم', 'disc')}: <span className="font-mono" dir="ltr">{fmtMoney(item.discount)}</span>)</span>
                            ) : null}
                          </span>
                          <span className="font-mono font-black shrink-0" dir="ltr">{fmtMoney(item.total)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

{designerAfterTableHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerAfterTableHtml }} />}
                {/* Complete Totals Block — Mandatory Order 1→7 & Strict >0 Visibility */}
                <div className="pt-1 space-y-1" style={{ fontSize: thermalFontSizePx(10.5) }}>
                  {isStatementDoc ? (
                    <>
                      <div className="flex justify-between gap-2">
                        <span>{t('إجمالي المديونية:', 'Total Due:')}</span>
                        <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(statementTotals.debit)} {displayCurrency}</span>
                      </div>
                      <div className="flex justify-between gap-2 font-bold">
                        <span>{t('إجمالي المدفوع / المحصل:', 'Total Paid:')}</span>
                        <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(statementTotals.credit)} {displayCurrency}</span>
                      </div>
                      <div className="flex justify-between gap-2 font-black border-t border-black pt-1" style={{ fontSize: thermalFontSizePx(12.5) }}>
                      <span>{balanceLabel(data.currentBalance ?? fin.currentBalance, 'current')}</span>
                      <span className="font-mono whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(data.currentBalance !== undefined ? data.currentBalance : data.grandTotal)} {displayCurrency}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between gap-2">
                        <span>{t('إجمالي الفاتورة:', 'Subtotal:')}</span>
                        <span className="font-mono font-bold whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(fin.subtotal)} {displayCurrency}</span>
                      </div>
                      {fin.showManualDiscount && (
                        <div className="flex justify-between gap-2 font-bold">
                          <span>{t('الخصم اليدوي:', 'Manual Discount:')}</span>
                          <span className="font-mono whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(fin.discountTotal)} {displayCurrency}</span>
                        </div>
                      )}
                      {fin.showTax && (
                        <div className="flex justify-between gap-2">
                          <span>{t('الضريبة:', 'Tax:')}</span>
                          <span className="font-mono font-bold whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(fin.taxTotal)} {displayCurrency}</span>
                        </div>
                      )}
                      <div className="flex justify-between gap-2 font-black border-t border-black pt-1" style={{ fontSize: thermalFontSizePx(12.5) }}>
                        <span>{t('صافي الفاتورة:', 'Net Total:')}</span>
                        <span className="font-mono whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(fin.netTotal)} {displayCurrency}</span>
                      </div>
                      {data.paidAmount !== undefined && (
                        <div className="flex justify-between gap-2 font-bold">
                          <span>{t('المدفوع:', 'Paid:')}</span>
                          <span className="font-mono whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(fin.paidAmount)} {displayCurrency}</span>
                        </div>
                      )}
                      {showPreviousBalance && fin.showPreviousBalance && (
                        <div className="flex justify-between gap-2 font-bold">
                          <span>{balanceLabel(data.previousBalance ?? fin.previousBalance, 'previous')}</span>
                          <span className="font-mono whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(fin.previousBalance!)} {displayCurrency}</span>
                        </div>
                      )}
                      {showRemainingBalance && fin.showRemainingAmount && (
                        <div className="flex justify-between gap-2 font-black">
                          <span>{t('المتبقي من الفاتورة:', 'Remaining:')}</span>
                          <span className="font-mono whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(fin.remainingAmount)} {displayCurrency}</span>
                        </div>
                      )}
                      {fin.showCurrentBalance && (
                        <div className="flex justify-between gap-2 font-black border-t border-dashed border-black pt-1">
                          <span>{t('الرصيد الحالي بعد الفاتورة:', 'Balance After:')}</span>
                          <span className="font-mono whitespace-nowrap shrink-0" dir="ltr">{fmtMoney(fin.currentBalance!)} {displayCurrency}</span>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {data.notes && (
                  <div className="mt-1.5 pt-1 border-t border-dashed border-black break-words" style={{ fontSize: thermalFontSizePx(9.2) }}>
                    <strong>{t('ملاحظات:', 'Notes:')}</strong> {data.notes}
                  </div>
                )}

                {((showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone) || footerCustomFields.length > 0) && (
                  <div className="mt-1.5 pt-1 border-t border-dashed border-black space-y-0.5" style={{ fontSize: thermalFontSizePx(9.5) }}>
                    {showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone && (
                      <div className="flex justify-between font-bold">
                        <span>{repPhoneLabel}:</span>
                        <span className="font-mono" dir="ltr">{resolvedRepPhone}</span>
                      </div>
                    )}
                    {footerCustomFields.map((cf) => (
                      <div key={cf.id} className="flex justify-between gap-2">
                        <span>{cf.label}:</span>
                        <span className="text-end break-words">{formatCustomPrintFieldValue(cf, locale)}</span>
                      </div>
                    ))}
                  </div>
                )}

{designerTotalsHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerTotalsHtml }} />}
                {designerFooterHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerFooterHtml }} />}
                <div className="text-center mt-2 pt-1.5 border-t border-dashed border-black font-semibold" style={{ fontSize: thermalFontSizePx(9.2) }}>
                  <p>{resolvedFooterText}</p>
                  <p className="font-mono mt-0.5" dir="ltr" style={{ fontSize: thermalFontSizePx(8.5) }}>
                    {settings.commercialRegistration || ''} {settings.taxNumber ? `· ${settings.taxNumber}` : ''}
                  </p>
                </div>
                <div aria-hidden="true" style={{ height: `${Math.max(4, bottomFeedMm)}mm` }} />
              </div>
            )}

            {/* THERMAL 58MM FORMAT (48mm printable width / 384 dots @ 203 DPI) */}
            {printFormat === 'thermal58' && (
              <div
                ref={previewSheetRef}
                style={{
                  width: `${effectiveInnerMm}mm`,
                  maxWidth: `${effectiveInnerMm}mm`,
                  fontSize: thermalFontSizePx(9.5),
                  ...sheetPaddingStyle,
                }}
                className="print-sheet thermal-58 mx-auto shrink-0 bg-white px-1 pt-1.5 shadow-md border border-slate-300 text-black rounded-sm font-sans leading-snug"
              >
                {data.isDraft && (
                  <div className="mb-1 px-1 py-0.5 border border-dashed border-black text-center font-black" style={{ fontSize: thermalFontSizePx(8.8) }}>
                    {t('مسودة غير معتمدة', 'UNAPPROVED DRAFT')}
                  </div>
                )}
                {effectiveIsReprint && (
                  <div className="mb-1 text-center font-black" style={{ fontSize: thermalFontSizePx(8.5) }}>
                    [{t('نسخة معادة', 'REPRINT')}]
                  </div>
                )}
                <div className="text-center pb-1 border-b border-dashed border-black">
                  <div style={logoRowStyle}>
                  {showLogo && (
                    <img
                      src={OFFICIAL_LOGO_PATH}
                      alt={COMPANY_NAME_EN}
                      style={{ maxHeight: `${Math.min(headerLogoMaxH, 36)}px` , ...logoImgStyle }}
                      className="mx-auto object-contain mb-0.5"
                    />
                  )}
                  <div style={logoTextStyle}>
                  {showCompanyName && (
                    <h3 className="font-black" style={{ fontSize: thermalFontSizePx(11.5) }}>{displayCompanyName}</h3>
                  )}
                  {resolvedBranchNumber && <p className="font-bold" style={{ fontSize: thermalFontSizePx(8.5) }}>{t('فرع رقم:', 'Branch No:')} {resolvedBranchNumber}</p>}
                  {resolvedPhonesStr && <p dir="ltr" className="font-mono" style={{ fontSize: thermalFontSizePx(8) }}>{resolvedPhonesStr}</p>}
                  {showRepPhone && repPhonePlacement === 'header' && resolvedRepPhone && (
                    <p className="font-mono font-bold" dir="ltr" style={{ fontSize: thermalFontSizePx(8) }}>
                      {repPhoneLabel}: {resolvedRepPhone}
                    </p>
                  )}
                  {[...companyInfoCustomFields, ...headerCustomFields].map((cf) => (
                    <p key={cf.id} className="font-semibold break-words" style={{ fontSize: thermalFontSizePx(8) }}>
                      {cf.label}: {formatCustomPrintFieldValue(cf, locale)}
                    </p>
                  ))}
                  <p className="font-bold mt-0.5" style={{ fontSize: thermalFontSizePx(9) }}>{t(data.docType)}: <span className="font-mono" dir="ltr">{data.docNumber}</span></p>
                  <p className="font-mono" dir="ltr" style={{ fontSize: thermalFontSizePx(8.2) }}>{data.date}{data.issueTime ? ` ${data.issueTime}` : ''}</p>
                  </div>
                  </div>
                </div>

                {data.partyName && (
                  <p className="font-bold my-0.5 break-words" style={{ fontSize: thermalFontSizePx(9) }}>{t('الطرف:', 'Party:')} {translateSystemEntityName(data.partyName)}</p>
                )}
                {data.paymentType && (
                  <p className="my-0.5" style={{ fontSize: thermalFontSizePx(8.5) }}>{t('الدفع:', 'Pay:')} <strong>{t(data.paymentType)}</strong></p>
                )}
                {(data.representativeName || (showRepPhone && repPhonePlacement === 'party_box' && resolvedRepPhone)) && (
                  <p className="my-0.5 break-words" style={{ fontSize: thermalFontSizePx(8.5) }}>
                    {[
                      data.representativeName ? `${t('المندوب:', 'Rep:')} ${data.representativeName}` : '',
                      showRepPhone && repPhonePlacement === 'party_box' && resolvedRepPhone
                        ? `${repPhoneLabel}: ${resolvedRepPhone}`
                        : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                )}
                {partyInfoCustomFields.map((cf) => (
                  <p key={cf.id} className="my-0.5 break-words" style={{ fontSize: thermalFontSizePx(8) }}>
                    {cf.label}: {formatCustomPrintFieldValue(cf, locale)}
                  </p>
                ))}

{designerHeaderHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerHeaderHtml }} />}
                {designerMetaHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerMetaHtml }} />}
                {isStatementDoc && showPreviousBalance && data.previousBalance !== undefined && (
                  <div className="flex justify-between gap-1 border-t border-dashed border-black pt-0.5 font-bold" style={{ fontSize: thermalFontSizePx(8.8) }}>
                    <span>{t('السابق:', 'Prev:')}</span>
                    <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(data.previousBalance)}</span>
                  </div>
                )}

                {isStatementDoc && data.statementRows && (
                  <div className="divide-y divide-dashed divide-slate-500 my-1 border-y border-black" style={itemsBoxStyle}>
                    {data.statementRows.map((row, idx) => (
                      <div key={idx} className="thermal-stmt-row py-0.5 break-inside-avoid" style={{ fontSize: thermalFontSizePx(8.5) }}>
                        <div className="font-bold break-words">{row.type} ({row.docNumber})</div>
                        <div className="flex justify-between">
                          <span className="font-mono" dir="ltr">{row.date}</span>
                          <span className="font-mono font-black" dir="ltr">{fmtMoney(row.balanceAfter)} <small>{statementBalanceLabel(row.balanceAfter)}</small></span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {!isStatementDoc && data.items && data.items.length > 0 && (
                  <div className="divide-y divide-dashed divide-slate-500 my-1 border-y border-black" style={itemsBoxStyle}>
                    {data.items.map((item, idx) => (
                      <div key={idx} className="thermal-item-block py-1 break-inside-avoid">
                        <div className="font-bold break-words" style={{ fontSize: thermalFontSizePx(9.2) }}>{item.name}</div>
                        <div className="flex justify-between gap-1" style={{ fontSize: thermalFontSizePx(8.6) }}>
                          <span>{item.quantity} {t(item.unit)} × <span className="font-mono" dir="ltr">{fmtMoney(item.price)}</span></span>
                          <span className="font-mono font-black shrink-0" dir="ltr">{fmtMoney(item.total)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

{designerAfterTableHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerAfterTableHtml }} />}
                <div className="pt-1 font-bold space-y-0.5" style={{ fontSize: thermalFontSizePx(9.5) }}>
                  {isStatementDoc ? (
                    <>
                      <div className="flex justify-between gap-1">
                        <span>{t('عليه:', 'Due:')}</span>
                        <span className="font-mono" dir="ltr">{fmtMoney(statementTotals.debit)}</span>
                      </div>
                      <div className="flex justify-between gap-1">
                        <span>{t('دفع:', 'Paid:')}</span>
                        <span className="font-mono" dir="ltr">{fmtMoney(statementTotals.credit)}</span>
                      </div>
                      <div className="flex justify-between gap-1 font-black border-t border-black pt-0.5" style={{ fontSize: thermalFontSizePx(10.5) }}>
                      <span>{balanceLabel(fin.currentBalance, 'current')}</span>
                      <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(data.currentBalance !== undefined ? data.currentBalance : data.grandTotal)} {displayCurrency}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between gap-1">
                        <span>{t('إجمالي الفاتورة:', 'Sub:')}</span>
                        <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.subtotal)}</span>
                      </div>
                      {fin.showManualDiscount && (
                        <div className="flex justify-between gap-1">
                          <span>{t('الخصم:', 'Disc:')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.discountTotal)}</span>
                        </div>
                      )}
                      {fin.showTax && (
                        <div className="flex justify-between gap-1">
                          <span>{t('الضريبة:', 'Tax:')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.taxTotal)}</span>
                        </div>
                      )}
                      <div className="flex justify-between gap-1 font-black border-t border-black pt-0.5" style={{ fontSize: thermalFontSizePx(10.5) }}>
                        <span>{t('صافي الفاتورة:', 'Net:')}</span>
                        <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.netTotal)} {displayCurrency}</span>
                      </div>
                      {data.paidAmount !== undefined && (
                        <div className="flex justify-between gap-1">
                          <span>{t('المدفوع:', 'Paid:')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.paidAmount)}</span>
                        </div>
                      )}
                      {showPreviousBalance && fin.showPreviousBalance && (
                        <div className="flex justify-between gap-1">
                          <span>{t('السابق:', 'Prev:')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.previousBalance!)}</span>
                        </div>
                      )}
                      {showRemainingBalance && fin.showRemainingAmount && (
                        <div className="flex justify-between gap-1 font-black">
                          <span>{t('المتبقي:', 'Rem:')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.remainingAmount)}</span>
                        </div>
                      )}
                      {fin.showCurrentBalance && (
                        <div className="flex justify-between gap-1 font-black border-t border-dashed border-black pt-0.5">
                          <span>{balanceLabel(fin.currentBalance, 'current')}</span>
                          <span className="font-mono whitespace-nowrap" dir="ltr">{fmtMoney(fin.currentBalance!)}</span>
                        </div>
                      )}
                    </>
                  )}
                </div>

                {((showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone) || footerCustomFields.length > 0) && (
                  <div className="mt-1 pt-1 border-t border-dashed border-black space-y-0.5" style={{ fontSize: thermalFontSizePx(8) }}>
                    {showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone && (
                      <div>{repPhoneLabel}: {resolvedRepPhone}</div>
                    )}
                    {footerCustomFields.map((cf) => (
                      <div key={cf.id}>{cf.label}: {formatCustomPrintFieldValue(cf, locale)}</div>
                    ))}
                  </div>
                )}

{designerTotalsHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerTotalsHtml }} />}
                {designerFooterHtml && <div className="invoice-designer-custom-field" dangerouslySetInnerHTML={{ __html: designerFooterHtml }} />}
                <div className="text-center mt-2 pt-1 border-t border-dashed border-black" style={{ fontSize: thermalFontSizePx(8) }}>
                  {resolvedFooterText}
                </div>
                <div aria-hidden="true" style={{ height: `${Math.max(4, bottomFeedMm)}mm` }} />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
