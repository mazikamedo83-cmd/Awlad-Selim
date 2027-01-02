import { isNativeCapacitor, saveAndShareDocument } from '../../services/native';
import { getActiveDir, getActiveLanguage, getActiveLocale, tr } from '../../i18n/translator';
import {
  OFFICIAL_LOGO_PATH,
  COMPANY_NAME_EN,
  COMPANY_FULL_NAME_AR,
  COMPANY_FULL_NAME_EN,
  resolveDisplayCompanyName,
} from '../../utils/branding';
import type {
  CustomPrintDocType,
  CustomPrintField,
  RepPhonePrintConfig,
  SystemSettings,
} from '../../types';
import {
  dispatchStandaloneHtmlPrint,
  inlineHtmlImages,
  type UnifiedPrintFormat,
} from '../../utils/wysiwygPrint';
import {
  mergeActiveGlobalPrintTemplatePatch,
  resolveGlobalPrintConfig,
  type GlobalPrintRole,
} from '../../utils/globalPrintConfig';
import { logoNudgeStyle, tableBoxStyle } from '../../utils/dualInvoicePrint';
import { renderDesignerElementsHtml } from '../../utils/dualInvoicePrint';

// Bilingual RTL/LTR Unified Printing & PDF Engine connected to central SystemSettings.
// Uses a hidden iframe on Desktop/Web, Electron spooler on Windows, and native Share/Print on Capacitor.

export interface ActivePrintTemplateConfig {
  showLogo?: boolean;
  showCompanyName?: boolean;
  showCompanyAddress?: boolean;
  showCompanyPhones?: boolean;
  footerText?: string;
  repPhoneConfig?: RepPhonePrintConfig;
  customPrintFields?: CustomPrintField[];
}

let activePrintTemplateConfig: ActivePrintTemplateConfig = {};

export function setActivePrintTemplateConfig(cfg?: ActivePrintTemplateConfig | null): void {
  activePrintTemplateConfig = cfg ? { ...cfg } : {};
  if (cfg) {
    mergeActiveGlobalPrintTemplatePatch({
      showLogo: cfg.showLogo,
      showCompanyName: cfg.showCompanyName,
      showCompanyAddress: cfg.showCompanyAddress,
      showCompanyPhones: cfg.showCompanyPhones,
      footerText: cfg.footerText,
      repPhoneConfig: cfg.repPhoneConfig,
      customPrintFields: cfg.customPrintFields,
    });
  }
}

export function getActivePrintTemplateConfig(): ActivePrintTemplateConfig {
  return activePrintTemplateConfig;
}

export function resolvePrintDocCategory(rawDocType?: string): CustomPrintDocType {
  const txt = String(rawDocType || '').toLowerCase();
  if (!txt) return 'all';
  if (txt.includes('مرتجع') || txt.includes('return')) return 'return';
  if (txt.includes('عرض سعر') || txt.includes('quote')) return 'quote';
  if (txt.includes('شراء') || txt.includes('مشتريات') || txt.includes('purchase')) return 'purchase';
  if (txt.includes('كشف') || txt.includes('statement') || txt.includes('حساب') || txt.includes('ledger')) return 'statement';
  if (txt.includes('عهد') || txt.includes('تحويل') || txt.includes('custody') || txt.includes('transfer')) return 'custody';
  if (txt.includes('بيع') || txt.includes('مبيعات') || txt.includes('فاتورة') || txt.includes('sale') || txt.includes('invoice')) return 'sales';
  return 'all';
}

export function formatCustomPrintFieldValue(field: CustomPrintField, locale: string): string {
  const raw = String(field.value ?? '').trim();
  if (!raw) return '';
  if (field.type === 'date') {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString(locale);
    }
  }
  if (field.type === 'number') {
    const num = Number(raw);
    if (Number.isFinite(num)) {
      return Math.abs(num).toLocaleString(locale);
    }
  }
  return raw;
}

export function getApplicableCustomPrintFields(
  fields: CustomPrintField[] | undefined,
  rawDocType?: string
): CustomPrintField[] {
  if (!Array.isArray(fields) || fields.length === 0) return [];
  const docCategory = resolvePrintDocCategory(rawDocType);
  return [...fields]
    .filter((f) => f && f.visible !== false && String(f.label || '').trim() && String(f.value ?? '').trim())
    .filter((f) => {
      const types = Array.isArray(f.docTypes) && f.docTypes.length > 0 ? f.docTypes : ['all'];
      return types.includes('all') || (docCategory !== 'all' && types.includes(docCategory));
    })
    .sort((a, b) => Number(a.order || 0) - Number(b.order || 0));
}

export interface PdfExportOptions {
  title: string;
  docTypeCategory?: string;
  printRole?: GlobalPrintRole;
  subtitle?: string;
  companyName?: string;
  companySubtitle?: string;
  address?: string;
  phone1?: string;
  phone2?: string;
  branchName?: string;
  branchNumber?: string;
  representativeName?: string;
  representativePhone?: string;
  repPhoneConfig?: RepPhonePrintConfig;
  customPrintFields?: CustomPrintField[];
  commercialRegistration?: string;
  taxNumber?: string;
  docNumber?: string;
  dateRangeText?: string;
  meta?: Array<{ label: string; value: string }>;
  tableHeaders?: string[];
  tableRows?: Array<Array<string | number>>;
  summaryPairs?: Array<{ label: string; value: string; highlight?: boolean }>;
  notes?: string;
  footerText?: string;
  isDraft?: boolean;
  isReprint?: boolean;
  showLogo?: boolean;
  format?: UnifiedPrintFormat;
  settings?: Partial<SystemSettings> | null;
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function estimatePrintableHeightMm(html: string, format: UnifiedPrintFormat, bottomFeedMm: number): number {
  if (format === 'a4') return 297;
  const trCount = (html.match(/<tr\b/gi) || []).length;
  const metaCount = (html.match(/class="meta-item"/gi) || []).length;
  const summaryCount = (html.match(/class="summary-row/gi) || []).length;
  const perRowMm = format === 'thermal58' ? 9.5 : 8.5;
  const baseMm = format === 'thermal58' ? 95 : 105;
  return Math.max(85, Math.min(3000, Math.ceil(baseMm + (trCount + summaryCount) * perRowMm + metaCount * 5 + bottomFeedMm)));
}

function isNumericLookingCell(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  if (!s) return false;
  return /^[-+]?[\d,]+(?:\.\d+)?(?:\s*(?:ج\.م|EGP|%|كجم|جم))?$/i.test(s);
}

export function resolveEffectivePdfPrintRole(options: Pick<PdfExportOptions, 'printRole' | 'docTypeCategory'>): GlobalPrintRole {
  if (options.printRole === 'rep' || options.printRole === 'customer' || options.printRole === 'admin') {
    return options.printRole;
  }
  const cat = String(options.docTypeCategory || '').trim().toLowerCase();
  if (cat === 'rep' || cat.startsWith('rep_') || cat.includes('mandoub') || cat.includes('مندوب')) {
    return 'rep';
  }
  if (cat === 'customer' || cat.startsWith('customer_') || cat.includes('عميل')) {
    return 'customer';
  }
  return 'admin';
}

export function buildPrintableHtml(options: PdfExportOptions): string {
  const lang = getActiveLanguage();
  const dir = getActiveDir();
  const locale = getActiveLocale();
  const isEn = lang === 'en';
  const printRole = resolveEffectivePdfPrintRole(options);

  const globalCfg = resolveGlobalPrintConfig(options.settings, printRole, {
    formatOverride: options.format,
    dirOverride: dir,
  });
  const tpl = activePrintTemplateConfig;
  const isThermal = globalCfg.format === 'thermal80' || globalCfg.format === 'thermal58';
  const is58 = globalCfg.format === 'thermal58';

  const {
    title,
    docTypeCategory,
    subtitle,
    branchName,
    representativeName,
    representativePhone,
    docNumber,
    dateRangeText,
    meta = [],
    tableHeaders = [],
    tableRows = [],
    summaryPairs = [],
    notes,
    isDraft = false,
    isReprint = false,
  } = options;

  const rawCompanyName = options.companyName ?? (globalCfg.company.companyName || undefined);
  const rawCompanySubtitle = options.companySubtitle ?? (globalCfg.company.companySubtitle || undefined);
  const address = options.address ?? (globalCfg.company.address || undefined);
  const phone1 = options.phone1 ?? (globalCfg.company.phone1 || undefined);
  const phone2 = options.phone2 ?? (globalCfg.company.phone2 || undefined);
  const branchNumber = options.branchNumber ?? (globalCfg.company.branchNumber || undefined);
  const commercialRegistration = options.commercialRegistration ?? (globalCfg.company.commercialRegistration || undefined);
  const taxNumber = options.taxNumber ?? (globalCfg.company.taxNumber || undefined);
  const repPhoneConfig = options.repPhoneConfig ?? globalCfg.visibility.repPhoneConfig ?? tpl.repPhoneConfig;
  const customPrintFields = options.customPrintFields ?? globalCfg.visibility.customPrintFields ?? tpl.customPrintFields;
  const footerText =
    options.footerText ||
    globalCfg.visibility.footerText ||
    tpl.footerText ||
    tr(
      'تم إصدار هذا المستند آلياً من نظام تجارتي ستور لتجارة الجملة والتوزيع',
      'Automatically generated by TEJARTY STORE Wholesale & Distribution System'
    );

  const showLogo =
    options.showLogo !== undefined
      ? options.showLogo
      : options.settings
      ? globalCfg.visibility.showLogo
      : tpl.showLogo !== undefined
      ? tpl.showLogo
      : globalCfg.visibility.showLogo;
  const logoPosition = globalCfg.layout.logoPosition;
  const logoBeside = logoPosition === 'left' || logoPosition === 'right';
  const showCompanyName = globalCfg.visibility.showCompanyName !== false && !globalCfg.layout.hiddenFields?.includes('companyName');
  const showCompanyAddress = globalCfg.visibility.showCompanyAddress !== false && !globalCfg.layout.hiddenFields?.includes('companyAddress');
  const showCompanyPhones = globalCfg.visibility.showCompanyPhones !== false && !globalCfg.layout.hiddenFields?.includes('companyPhones');

  const companyName = resolveDisplayCompanyName(rawCompanyName, lang);
  const trimmedSub = String(rawCompanySubtitle || '').trim();
  const companySubtitle =
    !trimmedSub ||
    /^(?:awlad\s*selim.*|al\s*mostakbal(?:\s*wholesale\s*trading)?|شركة\s*المستقبل.*|تجارتي|شركة\s*تجارتي(?:\s*لتجارة\s*الجملة)?|tejarty)$/i.test(
      trimmedSub
    )
      ? isEn
        ? COMPANY_FULL_NAME_EN
        : COMPANY_FULL_NAME_AR
      : trimmedSub;

  const origin =
    typeof window !== 'undefined' && !window.location.origin.startsWith('capacitor://')
      ? window.location.origin
      : '';
  const generatedAt = new Date().toLocaleString(locale);

  const phoneLine = showCompanyPhones ? [phone1?.trim(), phone2?.trim()].filter(Boolean).join(' / ') : '';
  const branchParts = [
    branchName?.trim() || '',
    branchNumber?.trim() ? `${tr('رقم الفرع', 'Branch No.')}: ${branchNumber.trim()}` : '',
  ].filter(Boolean);
  const branchLine = branchParts.join(' · ');

  const contactBits = [
    showCompanyAddress ? address?.trim() || '' : '',
    phoneLine ? `${tr('هاتف', 'Phone')}: ${phoneLine}` : '',
  ].filter(Boolean);

  const showRepPhone = repPhoneConfig?.showInPrint !== false;
  const repPhoneLabel = (repPhoneConfig?.label || tr('هاتف المندوب', 'Rep Phone')).trim();
  const repPhonePlacement = repPhoneConfig?.placement || 'party_box';
  const resolvedRepPhone = (
    representativePhone?.trim() ||
    repPhoneConfig?.defaultPhone?.trim() ||
    ''
  ).trim();

  const applicableCustomFields = getApplicableCustomPrintFields(
    customPrintFields,
    docTypeCategory || title
  );
  const headerCustomFields = applicableCustomFields.filter((f) => f.placement === 'header');
  const companyInfoCustomFields = applicableCustomFields.filter((f) => f.placement === 'company_info');
  const partyInfoCustomFields = applicableCustomFields.filter((f) => f.placement === 'party_info');
  const footerCustomFields = applicableCustomFields.filter((f) => f.placement === 'footer');

  const enrichedMeta = meta.filter((m) => {
    if (!showRepPhone && (m.label.includes('هاتف المندوب') || /rep phone/i.test(m.label))) {
      return false;
    }
    return true;
  });
  if (
    representativeName?.trim() &&
    !enrichedMeta.some((m) => m.label.includes('المندوب') && !m.label.includes('هاتف'))
  ) {
    enrichedMeta.push({ label: tr('المندوب المسؤول', 'Representative'), value: representativeName.trim() });
  }
  if (
    showRepPhone &&
    repPhonePlacement === 'party_box' &&
    resolvedRepPhone &&
    !enrichedMeta.some((m) => m.label === repPhoneLabel || m.label.includes('هاتف المندوب') || /rep phone/i.test(m.label))
  ) {
    enrichedMeta.push({ label: repPhoneLabel, value: resolvedRepPhone });
  }
  if (branchLine && !enrichedMeta.some((m) => m.label.includes('الفرع') || /branch/i.test(m.label))) {
    enrichedMeta.push({ label: tr('الفرع', 'Branch'), value: branchLine });
  }
  for (const cf of partyInfoCustomFields) {
    const val = formatCustomPrintFieldValue(cf, locale);
    if (val) enrichedMeta.push({ label: cf.label, value: val });
  }

  const metaHtml = enrichedMeta.length
    ? `<div class="meta-grid">${enrichedMeta
        .filter((m) => String(m.value ?? '').trim() !== '')
        .map(
          (m) =>
            `<div class="meta-item"><span class="meta-label">${escapeHtml(m.label)}:</span> <strong>${escapeHtml(m.value)}</strong></div>`
        )
        .join('')}</div>`
    : '';

  const toInline = (style: object) =>
    Object.entries(style).map(([k, v]) => `${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${v}`).join(';');
  const tableHtml =
    tableHeaders.length > 0
      ? `<table style="${toInline(tableBoxStyle(globalCfg.layout))}">
          <thead>
            <tr>${tableHeaders.map((h) => `<th>${escapeHtml(h)}</th>`).join('')}</tr>
          </thead>
          <tbody>
            ${
              tableRows.length > 0
                ? tableRows
                    .map(
                      (row) =>
                        `<tr>${row
                          .map((cell) => {
                            const isNum = typeof cell === 'number' || isNumericLookingCell(cell);
                            return `<td${isNum ? ' class="num"' : ''}>${escapeHtml(cell)}</td>`;
                          })
                          .join('')}</tr>`
                    )
                    .join('')
                : `<tr><td colspan="${tableHeaders.length}" style="text-align:center;color:#64748b;">${escapeHtml(tr('لا توجد بيانات للعرض'))}</td></tr>`
            }
          </tbody>
        </table>`
      : '';

  const summaryHtml = summaryPairs.length
    ? `<div class="summary-box">${summaryPairs
        .map(
          (s) =>
            `<div class="summary-row ${s.highlight ? 'highlight' : ''}"><span>${escapeHtml(s.label)}</span><strong class="num">${escapeHtml(s.value)}</strong></div>`
        )
        .join('')}</div>`
    : '';

  const legalParts = [commercialRegistration?.trim(), taxNumber?.trim()].filter(Boolean);

  const headerRepPhoneHtml =
    showRepPhone && repPhonePlacement === 'header' && resolvedRepPhone
      ? `<p><strong>${escapeHtml(repPhoneLabel)}:</strong> <span class="num">${escapeHtml(resolvedRepPhone)}</span></p>`
      : '';

  const headerFieldsHtml =
    headerCustomFields.length > 0 || companyInfoCustomFields.length > 0
      ? `<div class="custom-header-fields">${[...companyInfoCustomFields, ...headerCustomFields]
          .map((cf) => `<span><strong>${escapeHtml(cf.label)}:</strong> ${escapeHtml(formatCustomPrintFieldValue(cf, locale))}</span>`)
          .join('')}</div>`
      : '';

  const footerExtraBits: string[] = [];
  if (showRepPhone && repPhonePlacement === 'footer' && resolvedRepPhone) {
    footerExtraBits.push(`${repPhoneLabel}: ${resolvedRepPhone}`);
  }
  for (const cf of footerCustomFields) {
    const v = formatCustomPrintFieldValue(cf, locale);
    if (v) footerExtraBits.push(`${cf.label}: ${v}`);
  }
  const roleCustomElementsHtml = renderDesignerElementsHtml(
    globalCfg.layout.customElements,
    globalCfg.textAlign || (isEn ? 'left' : 'right')
  );

  // Dynamic central typography, margins, spacing & paper width
  const mTop = globalCfg.marginTopMm;
  const mBottom = globalCfg.marginBottomMm;
  const mRight = globalCfg.marginRightMm;
  const mLeft = globalCfg.marginLeftMm;
  const baseFontPx = is58
    ? Math.max(7.5, Math.round(globalCfg.fontSizePx * 0.88 * 10) / 10)
    : globalCfg.fontSizePx;
  const hdrFontPx = is58
    ? Math.max(10, Math.round(globalCfg.headerFontSizePx * 0.84 * 10) / 10)
    : globalCfg.headerFontSizePx;
  const metaFontPx = is58
    ? Math.max(7, Math.round(globalCfg.metaFontSizePx * 0.88 * 10) / 10)
    : globalCfg.metaFontSizePx;
  const totalsFontPx = is58
    ? Math.max(8, Math.round(globalCfg.totalsFontSizePx * 0.88 * 10) / 10)
    : globalCfg.totalsFontSizePx;
  const cellPadV = Math.max(2, Math.round((globalCfg.rowHeightPx - baseFontPx * globalCfg.lineHeight) / 2));
  const textAlignCss = globalCfg.textAlign || (isEn ? 'left' : 'right');
  const numAlignCss = globalCfg.numberAlign || 'center';
  // Printable content must wrap instead of being clipped when a user chooses narrow paper or large fonts.
  const wrapCss = 'overflow-wrap: anywhere; word-break: break-word; white-space: normal;';
  const pageSizeCss = isThermal ? `${globalCfg.paperWidthMm}mm auto` : 'A4';
  const pageMarginCss = isThermal
    ? `0mm ${globalCfg.sideMarginMm}mm`
    : `${mTop}mm ${mRight}mm ${mBottom}mm ${mLeft}mm`;
  const bodyWidthCss = isThermal ? `${globalCfg.printableWidthMm}mm` : '100%';
  const maxSafeThermalInnerSide = isThermal ? Math.max(0, (globalCfg.printableWidthMm - 32) / 2) : mRight;
  const thermalPadRight = isThermal ? Math.min(mRight, maxSafeThermalInnerSide) : mRight;
  const thermalPadLeft = isThermal ? Math.min(mLeft, maxSafeThermalInnerSide) : mLeft;
  const thermalPadBottom = isThermal ? Math.max(mBottom, Math.max(4, globalCfg.bottomFeedMm)) : mBottom;
  const tableFontPx = isThermal ? Math.max(7, Math.round((baseFontPx - 0.8) * 10) / 10) : Math.max(8, Math.round((baseFontPx - 0.5) * 10) / 10);

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
  <style>
    @page { size: ${pageSizeCss}; margin: ${pageMarginCss}; }
    * { box-sizing: border-box; font-family: ${globalCfg.fontFamily}; }
    html, body {
      margin: 0 auto;
      padding: ${isThermal ? `${mTop}mm ${thermalPadRight}mm ${thermalPadBottom}mm ${thermalPadLeft}mm` : `${mTop}mm ${mRight}mm ${mBottom}mm ${mLeft}mm`};
      width: ${bodyWidthCss};
      max-width: ${bodyWidthCss};
      color: ${isThermal ? '#000' : '#0f172a'};
      font-size: ${baseFontPx}px;
      line-height: ${globalCfg.lineHeight};
      direction: ${dir};
      background: #fff;
      text-align: ${textAlignCss};
    }
    @media print {
      body { margin: 0 auto !important; padding: ${isThermal ? `${mTop}mm ${thermalPadRight}mm ${thermalPadBottom}mm ${thermalPadLeft}mm` : '0'} !important; }
    }
    .num { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate; white-space: nowrap; word-break: keep-all; overflow-wrap: normal; }
    .reprint-tag { display: inline-block; padding: 2px 8px; border: 1px dashed ${isThermal ? '#000' : '#475569'}; font-size: ${Math.max(8, baseFontPx - 1)}px; font-weight: 800; margin-bottom: ${Math.max(3, globalCfg.spacingPx / 2)}px; border-radius: 3px; }
    .header {
      display: flex;
      ${isThermal ? 'flex-direction: column; text-align: center; gap: 4px;' : 'justify-content: space-between; align-items: center;'}
      border-bottom: ${isThermal ? '2px solid #000' : '3px solid #001868; box-shadow: 0 2px 0 #FFB800;'};
      padding-bottom: ${Math.max(4, globalCfg.spacingPx)}px;
      margin-bottom: ${Math.max(4, globalCfg.spacingPx)}px;
    }
    .header img { height: ${globalCfg.logoSizePx}px; max-height: ${globalCfg.logoSizePx}px; width: auto; object-fit: contain; ${isThermal ? 'margin: 0 auto;' : ''} }
    .brand-row { display: flex; flex-direction: row; align-items: center; gap: 6px; flex: 1; align-self: stretch; min-width: 0; }
    .brand-row img { max-width: 45%; margin: 0; flex-shrink: 0; }
    ${logoPosition === 'top' ? '.header { flex-direction: column; align-items: center; }' : ''}
    .company-info { text-align: center; flex: 1; padding: ${isThermal ? '0' : '0 12px'}; }
    .company-info h1 { margin: 0; font-size: ${hdrFontPx}px; color: ${isThermal ? '#000' : '#001868'}; font-weight: 800; line-height: 1.25; }
    .company-info p { margin: 2px 0 0; font-size: ${metaFontPx}px; color: ${isThermal ? '#000' : '#475569'}; }
    .custom-header-fields { margin-top: 3px; display: flex; flex-wrap: wrap; justify-content: center; gap: 6px; font-size: ${metaFontPx}px; color: ${isThermal ? '#000' : '#001868'}; }
    .doc-badge {
      background: ${isThermal ? '#fff' : '#EEF3FA'};
      border: 1px solid ${isThermal ? '#000' : '#C6D5EE'};
      ${isThermal ? 'border-style: dashed; padding: 3px 6px; width: 100%;' : 'border-top: 3px solid #C80000; border-radius: 8px; padding: 8px 12px; min-width: 120px;'}
      text-align: center;
    }
    .doc-badge .title { font-weight: 800; color: ${isThermal ? '#000' : '#001868'}; font-size: ${Math.max(9, baseFontPx + 0.5)}px; display: block; }
    .doc-badge .num { font-weight: 800; color: ${isThermal ? '#000' : '#002888'}; font-size: ${Math.max(9.5, baseFontPx + 1)}px; }
    .meta-grid {
      display: grid;
      grid-template-columns: ${isThermal ? '1fr' : 'repeat(2, 1fr)'};
      gap: ${isThermal ? '2px' : `${Math.max(4, globalCfg.spacingPx / 1.5)}px`};
      background: ${isThermal ? '#fff' : '#f8fafc'};
      border: 1px ${isThermal ? 'dashed #000' : 'solid #e2e8f0'};
      border-radius: ${isThermal ? '0' : '8px'};
      padding: ${isThermal ? '4px 5px' : '8px 12px'};
      margin-bottom: ${Math.max(4, globalCfg.spacingPx)}px;
      font-size: ${metaFontPx}px;
    }
    .meta-item { ${isThermal ? 'display: flex; justify-content: space-between; gap: 4px;' : ''} ${wrapCss} }
    .meta-label { color: ${isThermal ? '#000' : '#64748b'}; }
    table {
      width: 100%;
      border-collapse: collapse;
      table-layout: ${isThermal ? 'fixed' : 'auto'};
      margin-bottom: ${Math.max(4, globalCfg.tableToTotalsSpacingPx)}px;
      font-size: ${tableFontPx}px;
    }
    th {
      background: ${isThermal ? '#000' : '#001868'};
      color: #fff;
      padding: ${cellPadV}px ${Math.max(2, globalCfg.columnGapPx)}px;
      text-align: ${textAlignCss};
      border: 1px solid ${isThermal ? '#000' : '#002888'};
      font-weight: 700;
      ${wrapCss}
    }
    td {
      padding: ${cellPadV}px ${Math.max(2, globalCfg.columnGapPx)}px;
      border: 1px solid ${isThermal ? '#000' : '#cbd5e1'};
      text-align: ${textAlignCss};
      vertical-align: middle;
      ${wrapCss}
    }
    td.num { text-align: ${numAlignCss}; white-space: nowrap; word-break: keep-all; overflow-wrap: normal; }
    tr:nth-child(even) td { background: ${isThermal ? '#fff' : '#f8fafc'}; }
    .summary-box {
      ${isThermal ? 'width: 100%; border: 1.5px solid #000; background: #fff; padding: 5px 6px;' : `${isEn ? 'margin-left: auto;' : 'margin-right: auto;'} width: 280px; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; background: #f8fafc;`}
      font-size: ${totalsFontPx}px;
    }
    .summary-row { display: flex; justify-content: space-between; align-items: baseline; gap: 6px; padding: 3px 0; border-bottom: 1px dashed ${isThermal ? '#000' : '#e2e8f0'}; }
    .summary-row:last-child { border-bottom: 0; }
    .summary-row.highlight { font-size: ${Math.round((totalsFontPx + 1.5) * 10) / 10}px; color: ${isThermal ? '#000' : '#001868'}; font-weight: 900; padding-top: 5px; }
    .notes { margin-top: ${Math.max(4, globalCfg.spacingPx)}px; padding: ${isThermal ? '4px 5px' : '8px 12px'}; background: ${isThermal ? '#fff' : '#f8fafc'}; border: 1px ${isThermal ? 'dashed #000' : 'solid #e2e8f0'}; border-radius: ${isThermal ? '0' : '8px'}; font-size: ${metaFontPx}px; ${wrapCss} }
    .footer-extra { margin-top: 6px; display: flex; flex-wrap: wrap; gap: 8px; font-size: ${metaFontPx}px; color: ${isThermal ? '#000' : '#001868'}; font-weight: 600; }
    .footer {
      margin-top: ${Math.max(6, globalCfg.spacingPx + 2)}px;
      padding-top: 5px;
      border-top: 1px ${isThermal ? 'dashed #000' : 'solid #cbd5e1'};
      display: flex;
      ${isThermal ? 'flex-direction: column; text-align: center; gap: 2px;' : 'justify-content: space-between;'}
      font-size: ${Math.max(7.5, metaFontPx - 0.5)}px;
      color: ${isThermal ? '#000' : '#64748b'};
    }
    .draft-banner { background: ${isThermal ? '#fff' : '#fffbeb'}; border: 1.5px dashed ${isThermal ? '#000' : '#d97706'}; color: ${isThermal ? '#000' : '#92400e'}; text-align: center; font-weight: 800; padding: 5px 8px; border-radius: ${isThermal ? '0' : '6px'}; margin-bottom: 6px; font-size: ${metaFontPx}px; }
    .cut-safe-space { height: ${Math.max(4, globalCfg.bottomFeedMm)}mm; width: 100%; }
  </style>
</head>
<body>
  ${isDraft ? `<div class="draft-banner">${escapeHtml(tr('مسودة غير معتمدة — للمراجعة فقط ولا يُعتد بها كمستند مالي نهائي', 'UNAPPROVED DRAFT — FOR REVIEW ONLY, NOT A FINAL FINANCIAL DOCUMENT'))}</div>` : ''}
  ${isReprint ? `<div style="text-align:center;"><span class="reprint-tag">${escapeHtml(tr('نسخة معادة الطباعة', 'REPRINT COPY'))}</span></div>` : ''}
  <div class="header">
    ${logoBeside ? `<div class="brand-row" style="direction:${logoPosition === 'left' ? 'ltr' : 'rtl'}">` : ''}
    ${showLogo ? `<img src="${origin ? `${origin}${OFFICIAL_LOGO_PATH}` : OFFICIAL_LOGO_PATH}" alt="${escapeHtml(COMPANY_NAME_EN)}" onerror="this.style.display='none'" style="${toInline(logoNudgeStyle(globalCfg.layout))}" />` : ''}
    <div class="company-info"${logoBeside ? ` style="direction:${dir}"` : ''}>
      ${showCompanyName ? `<h1>${escapeHtml(companyName)}</h1>` : ''}
      ${subtitle || companySubtitle ? `<p>${escapeHtml(subtitle || companySubtitle)}</p>` : ''}
      ${branchLine ? `<p><strong>${escapeHtml(branchLine)}</strong></p>` : ''}
      ${contactBits.length > 0 ? `<p>${escapeHtml(contactBits.join(' • '))}</p>` : ''}
      ${headerRepPhoneHtml}
      ${headerFieldsHtml}
      ${dateRangeText ? `<p>${escapeHtml(dateRangeText)}</p>` : ''}
    </div>
    ${logoBeside ? '</div>' : ''}
    <div class="doc-badge">
      <span class="title">${escapeHtml(title)}</span>
      ${docNumber ? `<span class="num">${escapeHtml(docNumber)}</span>` : ''}
    </div>
  </div>
  ${metaHtml}
  ${tableHtml}
  ${summaryHtml}
  ${notes || legalParts.length > 0 ? `<div class="notes">${notes ? `<div><strong>${escapeHtml(tr('ملاحظات:'))}</strong> ${escapeHtml(notes)}</div>` : ''}${legalParts.length > 0 ? `<div style="margin-top:4px;color:${isThermal ? '#000' : '#64748b'};">${escapeHtml(legalParts.join(' • '))}</div>` : ''}</div>` : ''}
  ${footerExtraBits.length > 0 ? `<div class="footer-extra">${footerExtraBits.map((b) => `<span>${escapeHtml(b)}</span>`).join('')}</div>` : ''}
  ${roleCustomElementsHtml}
  <div class="footer">
    <span>${escapeHtml(footerText)}</span>
    <span>${escapeHtml(tr('تاريخ الطباعة', 'Printed At'))}: <span class="num">${escapeHtml(generatedAt)}</span></span>
  </div>
  ${isThermal ? '<div class="cut-safe-space"></div>' : ''}
</body>
</html>`;
}

export function exportHtmlToPdf(options: PdfExportOptions): void {
  if (typeof document === 'undefined') return;
  const printRole = resolveEffectivePdfPrintRole(options);
  const globalCfg = resolveGlobalPrintConfig(options.settings, printRole, {
    formatOverride: options.format,
  });
  const isThermal = globalCfg.format === 'thermal80' || globalCfg.format === 'thermal58';
  const html = buildPrintableHtml(options);
  const fileLabel = options.docNumber || options.title || 'document';
  const jobName = `TEJARTY_STORE_${fileLabel}`;
  const chosenDevice = globalCfg.defaultPrinterName || undefined;
  const contentHeightMm = estimatePrintableHeightMm(html, globalCfg.format, globalCfg.bottomFeedMm);

  const dispatchParams = {
    jobName,
    format: globalCfg.format,
    deviceName: chosenDevice,
    silent: Boolean(chosenDevice && globalCfg.silentPrint),
    copies: globalCfg.copies,
    printableWidthMm: isThermal ? globalCfg.printableWidthMm : undefined,
    contentHeightMm,
    autoCut: isThermal ? globalCfg.autoCut : false,
    bottomFeedMm: isThermal ? globalCfg.bottomFeedMm : undefined,
  };

  if (isNativeCapacitor()) {
    void inlineHtmlImages(html)
      .then((readyHtml) =>
        dispatchStandaloneHtmlPrint({
          html: readyHtml,
          ...dispatchParams,
        })
      )
      .then((res) => {
        if (!res.ok) {
          return saveAndShareDocument({
            filename: `${jobName}_${Date.now()}.html`,
            content: html,
            mimeType: 'text/html;charset=utf-8',
            title: `${options.title}${options.docNumber ? ` - ${options.docNumber}` : ''}`,
          });
        }
      })
      .catch(() => {});
    return;
  }

  void dispatchStandaloneHtmlPrint({
    html,
    ...dispatchParams,
  });
}

export function exportTableToPdf(
  title: string,
  headers: string[],
  rows: Array<Array<string | number>>,
  extra?: Partial<PdfExportOptions>
): void {
  exportHtmlToPdf({
    title,
    tableHeaders: headers,
    tableRows: rows,
    ...extra,
  });
}

