import React, { useState, useEffect } from 'react';
import { Printer, X, FileDown } from 'lucide-react';
import { useData } from '../../context/DataContext';
import { useOptionalShortcuts } from '../../context/ShortcutsContext';
import { usePreferences } from '../../context/PreferencesContext';
import { translateSystemEntityName } from '../../i18n/translator';
import {
  exportHtmlToPdf,
  formatCustomPrintFieldValue,
  getApplicableCustomPrintFields,
} from './PdfExporter';
import { isNativeCapacitor } from '../../services/native';
import {
  OFFICIAL_LOGO_PATH,
  COMPANY_NAME_EN,
  resolveDisplayCompanyName,
} from '../../utils/branding';

export interface PrintData {
  title: string;
  docNumber: string;
  docType: string;
  date: string;
  partyName?: string;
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
}

interface PrintDocumentProps {
  isOpen: boolean;
  onClose: () => void;
  data: PrintData | null;
}

const noopRegisterHandler = () => () => {};

export const PrintDocumentModal: React.FC<PrintDocumentProps> = ({ isOpen, onClose, data }) => {
  const { settings, representatives, warehouses } = useData();
  const shortcutsCtx = useOptionalShortcuts();
  const registerHandler = shortcutsCtx?.registerHandler ?? noopRegisterHandler;
  const { t, dir, locale } = usePreferences();
  const [printFormat, setPrintFormat] = useState<'a4' | 'thermal80' | 'thermal58'>(settings.defaultPrintMode || 'a4');
  const displayCurrency = settings.currency === 'ج.م' ? t('ج.م', 'EGP') : settings.currency;

  const tpl = settings.extraSettings?.invoiceTemplate;
  const showLogo = tpl?.showLogo !== false;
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
  const resolvedPhonesStr = [settings.phone1?.trim(), settings.phone2?.trim()].filter(Boolean).join(' / ');
  const resolvedAddressStr = (settings.address || '').trim();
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
  const displayCompanyName = resolveDisplayCompanyName(settings.companyName, brandLang);
  const resolvedFooterText = (
    tpl?.footerText ||
    settings.invoiceNotes ||
    t('شكراً لتعاملكم مع تجارتي ستور', 'Thank you for doing business with TEJARTY STORE')
  ).trim();

  useEffect(() => {
    if (isOpen) {
      setPrintFormat(settings.defaultPrintMode || 'a4');
    }
  }, [isOpen, settings.defaultPrintMode]);

  const buildPdfPayload = () => {
    if (!data) return null;
    const summaryPairs = [
      ...(data.subtotal !== undefined ? [{ label: t('المجموع الفرعي', 'Subtotal'), value: `${data.subtotal.toFixed(2)} ${displayCurrency}` }] : []),
      ...(data.discountTotal ? [{ label: t('الخصم', 'Discount'), value: `-${data.discountTotal.toFixed(2)} ${displayCurrency}` }] : []),
      { label: t('الصافي الإجمالي', 'Grand Total'), value: `${data.grandTotal.toFixed(2)} ${displayCurrency}`, highlight: true },
      ...(data.paidAmount !== undefined ? [{ label: t('المدفوع', 'Paid'), value: `${data.paidAmount.toFixed(2)} ${displayCurrency}` }] : []),
      ...(showRemainingBalance && data.remainingAmount !== undefined ? [{ label: t('المتبقي', 'Remaining'), value: `${data.remainingAmount.toFixed(2)} ${displayCurrency}` }] : []),
      ...(showPreviousBalance && data.previousBalance !== undefined ? [{ label: t('الرصيد السابق', 'Previous Balance'), value: `${data.previousBalance.toFixed(2)} ${displayCurrency}` }] : []),
    ];

    return {
      title: t(data.docType),
      docTypeCategory: data.docType,
      subtitle: settings.companySubtitle,
      companyName: displayCompanyName,
      address: resolvedAddressStr || undefined,
      phone1: settings.phone1?.trim() || undefined,
      phone2: settings.phone2?.trim() || undefined,
      branchName: resolvedBranchName || undefined,
      branchNumber: resolvedBranchNumber || undefined,
      representativeName: data.representativeName?.trim() || undefined,
      representativePhone: showRepPhone ? (resolvedRepPhone || undefined) : undefined,
      repPhoneConfig,
      customPrintFields: tpl?.customPrintFields,
      commercialRegistration: settings.commercialRegistration?.trim() || undefined,
      taxNumber: settings.taxNumber?.trim() || undefined,
      docNumber: data.docNumber,
      dateRangeText: data.date,
      meta: [
        ...(data.partyName ? [{ label: t('العميل / الطرف', 'Customer / Party'), value: translateSystemEntityName(data.partyName) }] : []),
        ...(data.partyPhone ? [{ label: t('الهاتف', 'Phone'), value: data.partyPhone }] : []),
        ...(data.partyAddress ? [{ label: t('العنوان', 'Address'), value: data.partyAddress }] : []),
        ...(data.warehouseName ? [{ label: t('المستودع', 'Warehouse'), value: translateSystemEntityName(data.warehouseName) }] : []),
        ...(branchLabelStr ? [{ label: t('الفرع', 'Branch'), value: branchLabelStr }] : []),
        ...(data.representativeName ? [{ label: t('المندوب', 'Representative'), value: data.representativeName }] : []),
        ...(showRepPhone && repPhonePlacement === 'party_box' && resolvedRepPhone
          ? [{ label: repPhoneLabel, value: resolvedRepPhone }]
          : []),
        ...(data.paymentType ? [{ label: t('طريقة السداد', 'Payment Method'), value: t(data.paymentType) }] : []),
      ],
      tableHeaders: data.items && data.items.length > 0
        ? (data.tableHeaders || [
            t('م', '#'),
            t('البيان / الصنف', 'Item Description'),
            t('الوحدة', 'Unit'),
            t('الكمية', 'Qty'),
            t('السعر', 'Price'),
            t('الخصم', 'Discount'),
            t('الإجمالي', 'Total'),
          ])
        : undefined,
      tableRows: data.items && data.items.length > 0
        ? data.items.map((it, idx) => [
            idx + 1,
            it.name,
            t(it.unit),
            it.quantity,
            it.price.toFixed(2),
            it.discount ? it.discount.toFixed(2) : '-',
            it.total.toFixed(2),
          ])
        : undefined,
      summaryPairs,
      notes: data.notes || settings.invoiceNotes,
      footerText: resolvedFooterText,
      isDraft: Boolean(data.isDraft),
    };
  };

  const triggerIsolatedPrint = async () => {
    try {
      document.body.classList.add('tejarty-printing-doc');
      // Wait for fonts to finish loading so Arabic glyphs render cleanly
      if (document.fonts && typeof document.fonts.ready?.then === 'function') {
        await Promise.race([
          document.fonts.ready,
          new Promise((resolve) => setTimeout(resolve, 600)),
        ]);
      }
      // Wait for images inside the print container to finish loading
      const imgs = Array.from(document.querySelectorAll('.print-isolation-root img')) as HTMLImageElement[];
      if (imgs.length > 0) {
        await Promise.race([
          Promise.all(
            imgs.map((img) =>
              img.complete
                ? Promise.resolve()
                : new Promise<void>((res) => {
                    img.addEventListener('load', () => res(), { once: true });
                    img.addEventListener('error', () => res(), { once: true });
                  })
            )
          ),
          new Promise((resolve) => setTimeout(resolve, 900)),
        ]);
      }
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const cleanup = () => {
        document.body.classList.remove('tejarty-printing-doc');
        window.removeEventListener('afterprint', cleanup);
      };
      window.addEventListener('afterprint', cleanup);
      window.print();
      setTimeout(cleanup, 1500);
    } catch {
      document.body.classList.remove('tejarty-printing-doc');
      window.print();
    }
  };

  const handlePrint = () => {
    if (isNativeCapacitor()) {
      handleExportPdf();
      return;
    }
    void triggerIsolatedPrint();
  };

  useEffect(() => {
    if (!isOpen || !data) return;
    return registerHandler('action:print_document', () => {
      if (isNativeCapacitor()) {
        const payload = buildPdfPayload();
        if (payload) exportHtmlToPdf(payload);
      } else {
        void triggerIsolatedPrint();
      }
    });
  }, [isOpen, data, registerHandler, settings, resolvedBranchName, resolvedBranchNumber, resolvedRepPhone]);

  if (!isOpen || !data) return null;

  const handleExportPdf = () => {
    const payload = buildPdfPayload();
    if (payload) exportHtmlToPdf(payload);
  };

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
                  onClick={() => setPrintFormat('a4')}
                  className={`px-2 sm:px-2.5 py-1 rounded-md transition-all cursor-pointer whitespace-nowrap ${
                    printFormat === 'a4' ? 'bg-[#002888] text-white shadow-xs' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {t('ورق قياسي A4', 'Standard A4')}
                </button>
                <button
                  type="button"
                  onClick={() => setPrintFormat('thermal80')}
                  className={`px-2 sm:px-2.5 py-1 rounded-md transition-all cursor-pointer whitespace-nowrap ${
                    printFormat === 'thermal80' ? 'bg-[#002888] text-white shadow-xs' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {t('حراري 80 مم', 'Thermal 80mm')}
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
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={handleExportPdf}
                className="flex items-center gap-1.5 bg-[#002888] hover:bg-[#0038A0] text-white text-[11px] sm:text-xs font-bold px-2.5 sm:px-3 py-1.5 rounded-lg shadow-xs transition-all active:scale-95 cursor-pointer"
              >
                <FileDown className="w-3.5 h-3.5 shrink-0" />
                <span>{t('تصدير / حفظ PDF', 'Export / Save PDF')}</span>
              </button>
              <button
                type="button"
                onClick={handlePrint}
                className="flex items-center gap-1.5 bg-white text-[#001868] hover:bg-[#EEF3FA] text-[11px] sm:text-xs font-black px-2.5 sm:px-3 py-1.5 rounded-lg shadow-xs transition-all active:scale-95 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5 shrink-0" />
                <span>{isNativeCapacitor() ? t('مشاركة / حفظ المستند', 'Share / Save Document') : t('طباعة المستند الآن', 'Print Document Now')}</span>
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

          {/* Printable Document Body */}
          <div className="flex-1 min-h-0 overflow-y-auto overflow-x-auto p-2 sm:p-5 bg-slate-100 flex flex-col items-start sm:items-center print-container">
            {/* A4 FORMAT */}
            {printFormat === 'a4' && (
              <div className="w-[210mm] max-w-none shrink-0 mx-auto min-h-[297mm] bg-white p-5 sm:p-8 shadow-md border border-slate-300 text-slate-900 rounded-sm text-sm print:p-0 print:border-none print:shadow-none print:w-full">
                {data.isDraft && (
                  <div className="mb-3 px-3 py-1.5 rounded-lg border-2 border-dashed border-amber-500 bg-amber-50 text-amber-900 text-center text-xs font-black">
                    {t('مسودة غير معتمدة — للمراجعة فقط ولا يُعتد بها كفاتورة أو سند نهائي', 'UNAPPROVED DRAFT — FOR REVIEW ONLY, NOT A FINAL DOCUMENT')}
                  </div>
                )}
                {/* Header with Official Logo */}
                <div className="flex items-center justify-between border-b-2 border-[#001868] pb-5">
                  {showLogo ? (
                    <div className="w-48">
                      <img
                        src={OFFICIAL_LOGO_PATH}
                        alt={COMPANY_NAME_EN}
                        className="max-h-20 object-contain"
                      />
                    </div>
                  ) : (
                    <div className="w-16" />
                  )}
                  <div className="text-center flex-1 px-4">
                    <h1 className="text-2xl font-black text-[#001868] tracking-tight">{displayCompanyName}</h1>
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
                  <div className="w-44 text-end font-mono text-xs text-slate-600 space-y-1">
                    <div className="bg-blue-50 border border-blue-200 p-2 rounded-lg text-center">
                      <span className="block font-bold text-blue-900 text-sm">{t(data.docType)}</span>
                      <span className="font-extrabold text-blue-700 text-base">{data.docNumber}</span>
                    </div>
                  </div>
                </div>

                {/* Document & Party Meta */}
                <div className="grid grid-cols-2 gap-4 my-4 p-3 bg-slate-50 rounded-xl border border-slate-200 text-xs">
                  <div className="space-y-1.5">
                    <div className="flex"><span className="text-slate-500 w-28">{t('العميل / الطرف:', 'Customer / Party:')}</span><strong className="text-slate-800 text-sm">{data.partyName ? translateSystemEntityName(data.partyName) : t('نقدي / عام', 'Cash / Walk-in')}</strong></div>
                    {data.partyPhone && <div className="flex"><span className="text-slate-500 w-28">{t('رقم الهاتف:', 'Phone:')}</span><span>{data.partyPhone}</span></div>}
                    {data.partyAddress && <div className="flex"><span className="text-slate-500 w-28">{t('العنوان:', 'Address:')}</span><span>{data.partyAddress}</span></div>}
                    {data.representativeName && <div className="flex"><span className="text-slate-500 w-28">{t('المندوب المسؤول:', 'Representative:')}</span><strong className="text-blue-800">{data.representativeName}</strong></div>}
                    {showRepPhone && repPhonePlacement === 'party_box' && resolvedRepPhone && (
                      <div className="flex"><span className="text-slate-500 w-28">{repPhoneLabel}:</span><span className="font-mono font-bold text-blue-900">{resolvedRepPhone}</span></div>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex"><span className="text-slate-500 w-28">{t('تاريخ التحرير:', 'Issue Date:')}</span><strong>{data.date}</strong></div>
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

                {/* Items Table */}
                {data.items && data.items.length > 0 && (
                  <table className="w-full text-start border-collapse text-xs my-4">
                    <thead>
                      <tr className="bg-blue-950 text-white font-bold">
                        <th className="p-2 border border-blue-900 text-center w-10">{data.tableHeaders?.[0] || t('م', '#')}</th>
                        <th className="p-2 border border-blue-900">{data.tableHeaders?.[1] || t('بيان الصنف والسلعة الغذائية', 'Item Description')}</th>
                        <th className="p-2 border border-blue-900 text-center w-24">{data.tableHeaders?.[2] || t('الوحدة', 'Unit')}</th>
                        <th className="p-2 border border-blue-900 text-center w-20">{data.tableHeaders?.[3] || t('الكمية', 'Qty')}</th>
                        <th className="p-2 border border-blue-900 text-center w-24">{data.tableHeaders?.[4] || t('سعر الوحدة', 'Unit Price')}</th>
                        <th className="p-2 border border-blue-900 text-center w-20">{data.tableHeaders?.[5] || t('الخصم', 'Discount')}</th>
                        <th className="p-2 border border-blue-900 text-center w-28">{data.tableHeaders?.[6] || t('الإجمالي', 'Total')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {data.items.map((item, idx) => (
                        <tr key={idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                          <td className="p-2 border border-slate-200 text-center font-bold text-slate-500">{idx + 1}</td>
                          <td className="p-2 border border-slate-200 font-semibold">{item.name}</td>
                          <td className="p-2 border border-slate-200 text-center text-slate-600">{t(item.unit)}</td>
                          <td className="p-2 border border-slate-200 text-center font-bold">{item.quantity}</td>
                          <td className="p-2 border border-slate-200 text-center">{item.price.toFixed(2)}</td>
                          <td className="p-2 border border-slate-200 text-center text-slate-500">{item.discount ? item.discount.toFixed(2) : '-'}</td>
                          <td className="p-2 border border-slate-200 text-center font-bold text-blue-950">{item.total.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {/* Totals Summary */}
                <div className="flex justify-between items-start gap-6 mt-4">
                  <div className="flex-1 text-xs text-slate-600 border border-slate-200 rounded-xl p-3 bg-slate-50">
                    <p className="font-bold text-slate-800 mb-1">{t('ملاحظات وشروط الفاتورة:', 'Invoice Notes & Terms:')}</p>
                    <p className="leading-relaxed">{data.notes || resolvedFooterText}</p>
                    <div className="mt-3 pt-3 border-t border-slate-200 flex flex-wrap justify-between gap-2 text-[11px] text-slate-500 font-mono">
                      <span>{settings.commercialRegistration}</span>
                      <span>{settings.taxNumber}</span>
                    </div>
                  </div>

                  <div className="w-72 bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs space-y-2">
                    {showPreviousBalance && data.previousBalance !== undefined && (
                      <div className="flex justify-between text-slate-600">
                        <span>{t('الرصيد السابق:', 'Previous Balance:')}</span>
                        <span className="font-semibold">{data.previousBalance.toFixed(2)} {displayCurrency}</span>
                      </div>
                    )}
                    {data.subtotal !== undefined && (
                      <div className="flex justify-between text-slate-600">
                        <span>{t('المجموع الفرعي:', 'Subtotal:')}</span>
                        <span className="font-semibold">{data.subtotal.toFixed(2)} {displayCurrency}</span>
                      </div>
                    )}
                    {data.discountTotal !== undefined && data.discountTotal > 0 && (
                      <div className="flex justify-between text-red-600">
                        <span>{t('إجمالي الخصم:', 'Total Discount:')}</span>
                        <span className="font-semibold">-{data.discountTotal.toFixed(2)} {displayCurrency}</span>
                      </div>
                    )}
                    <div className="flex justify-between text-sm font-black text-blue-950 pt-2 border-t border-slate-300">
                      <span>{t('الصافي الإجمالي:', 'Grand Total:')}</span>
                      <span>{data.grandTotal.toFixed(2)} {displayCurrency}</span>
                    </div>
                    {data.paidAmount !== undefined && (
                      <div className="flex justify-between text-emerald-700 font-bold pt-1">
                        <span>{t('المبلغ المدفوع:', 'Paid Amount:')}</span>
                        <span>{data.paidAmount.toFixed(2)} {displayCurrency}</span>
                      </div>
                    )}
                    {showRemainingBalance && data.remainingAmount !== undefined && (
                      <div className="flex justify-between text-red-700 font-bold pt-1">
                        <span>{t('المبلغ المتبقي:', 'Remaining Amount:')}</span>
                        <span>{data.remainingAmount.toFixed(2)} {displayCurrency}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Footer Custom Print Fields & Rep Phone (Footer placement) */}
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

                {/* Signatures */}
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

            {/* THERMAL 80MM FORMAT */}
            {printFormat === 'thermal80' && (
              <div className="thermal-80 mx-auto shrink-0 bg-white p-3 shadow-md border border-slate-300 text-slate-900 rounded-sm font-sans text-xs">
                {data.isDraft && (
                  <div className="mb-1.5 px-1.5 py-1 border border-dashed border-amber-600 bg-amber-50 text-amber-900 text-center text-[10px] font-black">
                    {t('مسودة غير معتمدة', 'UNAPPROVED DRAFT')}
                  </div>
                )}
                <div className="text-center pb-2 border-b border-dashed border-slate-400">
                  {showLogo && (
                    <img
                      src={OFFICIAL_LOGO_PATH}
                      alt={COMPANY_NAME_EN}
                      className="max-h-12 mx-auto object-contain mb-1"
                    />
                  )}
                  <h2 className="font-extrabold text-sm">{displayCompanyName}</h2>
                  {branchLabelStr && <p className="text-[10px] font-bold text-slate-700">{branchLabelStr}</p>}
                  {resolvedPhonesStr && <p className="text-[10px] text-slate-600">{resolvedPhonesStr}</p>}
                  {resolvedAddressStr && <p className="text-[10px] text-slate-500">{resolvedAddressStr}</p>}
                  {showRepPhone && repPhonePlacement === 'header' && resolvedRepPhone && (
                    <p className="text-[10px] font-mono font-bold text-blue-900">
                      {repPhoneLabel}: {resolvedRepPhone}
                    </p>
                  )}
                  {[...companyInfoCustomFields, ...headerCustomFields].map((cf) => (
                    <p key={cf.id} className="text-[10px] text-slate-700 font-semibold">
                      {cf.label}: {formatCustomPrintFieldValue(cf, locale)}
                    </p>
                  ))}
                </div>

                <div className="my-2 py-1 border-b border-dashed border-slate-400 text-[11px] space-y-0.5">
                  <div className="flex justify-between font-bold text-blue-900">
                    <span>{t(data.docType)}:</span>
                    <span>{data.docNumber}</span>
                  </div>
                  <div className="flex justify-between">
                    <span>{t('التاريخ:', 'Date:')}</span>
                    <span>{data.date}</span>
                  </div>
                  {data.partyName && (
                    <div className="flex justify-between font-semibold">
                      <span>{t('العميل:', 'Customer:')}</span>
                      <span>{translateSystemEntityName(data.partyName)}</span>
                    </div>
                  )}
                  {data.representativeName && (
                    <div className="flex justify-between">
                      <span>{t('المندوب:', 'Rep:')}</span>
                      <span>{data.representativeName}</span>
                    </div>
                  )}
                  {showRepPhone && repPhonePlacement === 'party_box' && resolvedRepPhone && (
                    <div className="flex justify-between">
                      <span>{repPhoneLabel}:</span>
                      <span className="font-mono">{resolvedRepPhone}</span>
                    </div>
                  )}
                  {partyInfoCustomFields.map((cf) => (
                    <div key={cf.id} className="flex justify-between">
                      <span>{cf.label}:</span>
                      <span>{formatCustomPrintFieldValue(cf, locale)}</span>
                    </div>
                  ))}
                </div>

                {/* Items */}
                {data.items && (
                  <table className="w-full text-start text-[10px] my-2">
                    <thead>
                      <tr className="border-b border-slate-300 font-bold">
                        <th className="py-1">{t('الصنف', 'Item')}</th>
                        <th className="py-1 text-center">{t('الكمية', 'Qty')}</th>
                        <th className="py-1 text-center">{t('السعر', 'Price')}</th>
                        <th className="py-1 text-end">{t('المجموع', 'Total')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.items.map((item, i) => (
                        <tr key={i}>
                          <td className="py-1 font-medium">{item.name}</td>
                          <td className="py-1 text-center">{item.quantity} {t(item.unit)}</td>
                          <td className="py-1 text-center">{item.price.toFixed(1)}</td>
                          <td className="py-1 text-end font-bold">{item.total.toFixed(1)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {/* Totals */}
                <div className="border-t-2 border-slate-800 pt-1.5 text-[11px] space-y-1">
                  <div className="flex justify-between font-black text-sm">
                    <span>{t('الإجمالي:', 'Total:')}</span>
                    <span>{data.grandTotal.toFixed(2)} {displayCurrency}</span>
                  </div>
                  {data.paidAmount !== undefined && (
                    <div className="flex justify-between font-bold text-emerald-700">
                      <span>{t('المدفوع:', 'Paid:')}</span>
                      <span>{data.paidAmount.toFixed(2)}</span>
                    </div>
                  )}
                  {showRemainingBalance && data.remainingAmount !== undefined && (
                    <div className="flex justify-between font-bold text-red-700">
                      <span>{t('المتبقي:', 'Remaining:')}</span>
                      <span>{data.remainingAmount.toFixed(2)}</span>
                    </div>
                  )}
                </div>

                {((showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone) || footerCustomFields.length > 0) && (
                  <div className="mt-2 pt-1 border-t border-dashed border-slate-300 text-[10px] space-y-0.5 text-slate-700">
                    {showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone && (
                      <div className="flex justify-between font-bold">
                        <span>{repPhoneLabel}:</span>
                        <span className="font-mono">{resolvedRepPhone}</span>
                      </div>
                    )}
                    {footerCustomFields.map((cf) => (
                      <div key={cf.id} className="flex justify-between">
                        <span>{cf.label}:</span>
                        <span>{formatCustomPrintFieldValue(cf, locale)}</span>
                      </div>
                    ))}
                  </div>
                )}

                <div className="text-center text-[9px] text-slate-500 mt-3 pt-2 border-t border-dashed border-slate-400">
                  <p>{resolvedFooterText}</p>
                </div>
              </div>
            )}

            {/* THERMAL 58MM FORMAT */}
            {printFormat === 'thermal58' && (
              <div className="thermal-58 mx-auto shrink-0 bg-white p-2 shadow-md border border-slate-300 text-slate-900 rounded-sm font-sans text-[10px]">
                {data.isDraft && (
                  <div className="mb-1 px-1 py-0.5 border border-dashed border-amber-600 bg-amber-50 text-amber-900 text-center text-[9px] font-black">
                    {t('مسودة غير معتمدة', 'UNAPPROVED DRAFT')}
                  </div>
                )}
                <div className="text-center pb-1 border-b border-dashed border-slate-400">
                  <h3 className="font-black text-xs">{displayCompanyName}</h3>
                  {resolvedBranchNumber && <p className="text-[9px] font-bold">{t('فرع رقم:', 'Branch No:')} {resolvedBranchNumber}</p>}
                  {resolvedPhonesStr && <p className="text-[8px] text-slate-600">{resolvedPhonesStr}</p>}
                  {showRepPhone && repPhonePlacement === 'header' && resolvedRepPhone && (
                    <p className="text-[8px] font-mono font-bold text-blue-900">
                      {repPhoneLabel}: {resolvedRepPhone}
                    </p>
                  )}
                  {[...companyInfoCustomFields, ...headerCustomFields].map((cf) => (
                    <p key={cf.id} className="text-[8px] text-slate-700 font-semibold">
                      {cf.label}: {formatCustomPrintFieldValue(cf, locale)}
                    </p>
                  ))}
                  <p className="text-[9px]">{t(data.docType)}: {data.docNumber}</p>
                  <p className="text-[8px]">{data.date}</p>
                </div>

                {data.partyName && (
                  <p className="font-bold my-1 text-[9px]">{t('العميل:', 'Customer:')} {translateSystemEntityName(data.partyName)}</p>
                )}
                {(data.representativeName || (showRepPhone && repPhonePlacement === 'party_box' && resolvedRepPhone)) && (
                  <p className="my-0.5 text-[9px] text-slate-700">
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
                  <p key={cf.id} className="my-0.5 text-[8px] text-slate-700">
                    {cf.label}: {formatCustomPrintFieldValue(cf, locale)}
                  </p>
                ))}

                {data.items && (
                  <div className="divide-y divide-slate-200 my-1 text-[9px]">
                    {data.items.map((item, idx) => (
                      <div key={idx} className="py-1">
                        <div className="font-semibold">{item.name}</div>
                        <div className="flex justify-between text-slate-600">
                          <span>{item.quantity} × {item.price.toFixed(1)}</span>
                          <span className="font-bold text-black">{item.total.toFixed(1)}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <div className="border-t border-black pt-1 text-[10px] font-black space-y-0.5">
                  <div className="flex justify-between">
                    <span>{t('الإجمالي:', 'Total:')}</span>
                    <span>{data.grandTotal.toFixed(2)} {displayCurrency}</span>
                  </div>
                  {data.paidAmount !== undefined && (
                    <div className="flex justify-between text-emerald-800">
                      <span>{t('المدفوع:', 'Paid:')}</span>
                      <span>{data.paidAmount.toFixed(2)}</span>
                    </div>
                  )}
                  {showRemainingBalance && data.remainingAmount !== undefined && (
                    <div className="flex justify-between text-red-800">
                      <span>{t('المتبقي:', 'Remaining:')}</span>
                      <span>{data.remainingAmount.toFixed(2)}</span>
                    </div>
                  )}
                </div>

                {((showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone) || footerCustomFields.length > 0) && (
                  <div className="mt-1 pt-1 border-t border-dashed border-slate-300 text-[8px] text-slate-700 space-y-0.5">
                    {showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone && (
                      <div>{repPhoneLabel}: {resolvedRepPhone}</div>
                    )}
                    {footerCustomFields.map((cf) => (
                      <div key={cf.id}>{cf.label}: {formatCustomPrintFieldValue(cf, locale)}</div>
                    ))}
                  </div>
                )}

                <div className="text-center text-[8px] text-slate-500 mt-2 pt-1 border-t border-dashed border-slate-300">
                  {resolvedFooterText}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
