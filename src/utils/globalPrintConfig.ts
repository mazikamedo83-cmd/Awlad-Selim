import type {
  CustomPrintField,
  ExtraSettingsConfig,
  RepPhonePrintConfig,
  SystemSettings,
  ThermalPrinterSettings,
} from '../types';
import {
  DEFAULT_CUSTOMER_PRINT_SETTINGS,
  DEFAULT_REP_PRINT_SETTINGS,
  loadCopyPrintSettings,
  normalizeCopyPrintSettings,
  type DualPrintFormat,
  type InvoiceCopyPrintSettings,
} from './dualInvoicePrint';
import {
  resolveEffectivePrinterSettings,
  XPRINTER_PRINT_WIDTH_MM_58,
  XPRINTER_PRINT_WIDTH_MM_80,
} from './thermalPrinterConfig';

export const GLOBAL_PRINT_FONT_FAMILY = "'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif";

export interface GlobalPrintCompanyInfo {
  companyName: string;
  companySubtitle: string;
  phone1: string;
  phone2: string;
  address: string;
  commercialRegistration: string;
  taxNumber: string;
  branchNumber: string;
  invoiceNotes: string;
}

export interface GlobalPrintVisibilitySettings {
  showLogo: boolean;
  showCompanyName: boolean;
  showCompanyAddress: boolean;
  showCompanyPhones: boolean;
  showPreviousBalance: boolean;
  showRemainingBalance: boolean;
  showSignatureBoxes: boolean;
  footerText: string;
  repPhoneConfig?: RepPhonePrintConfig;
  customPrintFields?: CustomPrintField[];
}

export interface GlobalPrintConfig {
  format: DualPrintFormat;
  paperWidthMm: number;
  printableWidthMm: number;
  sideMarginMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginRightMm: number;
  marginLeftMm: number;
  fontFamily: string;
  fontSizePx: number;
  headerFontSizePx: number;
  metaFontSizePx: number;
  totalsFontSizePx: number;
  fontScale: number;
  lineHeight: number;
  rowHeightPx: number;
  columnGapPx: number;
  spacingPx: number;
  tableToTotalsSpacingPx: number;
  logoSizePx: number;
  textAlign: 'right' | 'center' | 'left';
  numberAlign: 'right' | 'center' | 'left';
  wrapText: boolean;
  dir: 'rtl' | 'ltr';
  autoCut: boolean;
  bottomFeedMm: number;
  copies: number;
  defaultPrinterName: string;
  silentPrint: boolean;
  dpi: number;
  thermal: ThermalPrinterSettings;
  layout: InvoiceCopyPrintSettings;
  company: GlobalPrintCompanyInfo;
  visibility: GlobalPrintVisibilitySettings;
}

// Reactive snapshot synced from DataContext (PostgreSQL system_settings).
// Avoids duplicate tables or stale settings across non-React print helpers (PdfExporter, dualPrintService, etc.).
let activeGlobalPrintSettings: Partial<SystemSettings> | null = null;

function syncWindowPrintSnapshot(): void {
  if (typeof window === 'undefined') return;
  try {
    const resolved = resolveGlobalPrintConfig(activeGlobalPrintSettings, 'customer');
    (window as unknown as Record<string, unknown>).__TEJARTY_ACTIVE_PRINT_CFG__ = {
      format: resolved.format,
      paperWidthMm: resolved.paperWidthMm,
      printableWidthMm: resolved.printableWidthMm,
      copies: resolved.copies,
      defaultPrinterName: resolved.defaultPrinterName,
      silentPrint: resolved.silentPrint,
      autoCut: resolved.autoCut,
      bottomFeedMm: resolved.bottomFeedMm,
      marginTopMm: resolved.marginTopMm,
      marginBottomMm: resolved.marginBottomMm,
      marginRightMm: resolved.marginRightMm,
      marginLeftMm: resolved.marginLeftMm,
      fontSizePx: resolved.fontSizePx,
      showLogo: resolved.visibility.showLogo,
      showCompanyName: resolved.visibility.showCompanyName,
      showCompanyAddress: resolved.visibility.showCompanyAddress,
      showCompanyPhones: resolved.visibility.showCompanyPhones,
    };
  } catch {
    // ignore snapshot sync errors in restricted contexts
  }
}

export function setActiveGlobalPrintSettings(settings?: Partial<SystemSettings> | null): void {
  activeGlobalPrintSettings = settings ? { ...settings } : null;
  syncWindowPrintSnapshot();
}

export function getActiveGlobalPrintSettings(): Partial<SystemSettings> | null {
  return activeGlobalPrintSettings;
}

export function mergeActiveGlobalPrintTemplatePatch(
  patch?: Partial<NonNullable<ExtraSettingsConfig['invoiceTemplate']>> | null
): void {
  if (!patch) return;
  const sanitizedPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) {
      sanitizedPatch[key] = value;
    }
  }
  const current = activeGlobalPrintSettings || {};
  const prevExtra = current.extraSettings || {};
  const prevTpl = prevExtra.invoiceTemplate || {
    showLogo: true,
    showPreviousBalance: true,
    showRemainingBalance: true,
    showSignatureBoxes: true,
    footerText: '',
  };
  activeGlobalPrintSettings = {
    ...current,
    extraSettings: {
      ...prevExtra,
      invoiceTemplate: {
        ...prevTpl,
        ...sanitizedPatch,
      },
    },
  };
  syncWindowPrintSnapshot();
}

function normalizeFormat(raw?: unknown): DualPrintFormat {
  if (raw === 'a4' || raw === 'thermal58' || raw === 'thermal80') return raw;
  return 'thermal80';
}

export type GlobalPrintRole = 'customer' | 'rep' | 'admin';

function resolveLayoutForRole(
  settings: Partial<SystemSettings> | null | undefined,
  role: GlobalPrintRole,
  hasExplicitSettingsOverride: boolean
): InvoiceCopyPrintSettings {
  const central = settings?.extraSettings?.dualInvoicePrintSettings?.[role];
  const sharedSource = settings?.extraSettings?.dualInvoicePrintSettings?.customer
    || settings?.extraSettings?.dualInvoicePrintSettings?.rep;
  const sharedLayout = sharedSource && typeof sharedSource === 'object'
    ? normalizeCopyPrintSettings(sharedSource, settings?.extraSettings?.dualInvoicePrintSettings?.customer ? 'customer' : 'rep')
    : null;
  const applySharedPageLayout = (roleLayout: InvoiceCopyPrintSettings): InvoiceCopyPrintSettings => {
    if (!sharedLayout) return roleLayout;
    // Content structure stays role-specific (columns/custom elements), while page-fit
    // controls are a single shared setting so every document prints with the same geometry.
    return {
      ...roleLayout,
      marginTopMm: sharedLayout.marginTopMm,
      marginBottomMm: sharedLayout.marginBottomMm,
      marginRightMm: sharedLayout.marginRightMm,
      marginLeftMm: sharedLayout.marginLeftMm,
      fontSizePx: sharedLayout.fontSizePx,
      headerFontSizePx: sharedLayout.headerFontSizePx,
      metaFontSizePx: sharedLayout.metaFontSizePx,
      totalsFontSizePx: sharedLayout.totalsFontSizePx,
      lineHeight: sharedLayout.lineHeight,
      rowHeightPx: sharedLayout.rowHeightPx,
      columnGapPx: sharedLayout.columnGapPx,
      spacingPx: sharedLayout.spacingPx,
      tableToTotalsSpacingPx: sharedLayout.tableToTotalsSpacingPx,
      logoSizePx: sharedLayout.logoSizePx,
      textAlign: sharedLayout.textAlign,
      numberAlign: sharedLayout.numberAlign,
      wrapText: sharedLayout.wrapText,
      ...(role === 'admin' ? {} : {
        hiddenFields: sharedLayout.hiddenFields,
        customElements: sharedLayout.customElements,
      }),
    };
  };
  if (central && typeof central === 'object') {
    const normalized = normalizeCopyPrintSettings(central, role === 'rep' ? 'rep' : 'customer');
    if (role === 'admin') {
      // Admin reports may have their own table shape (including legacy 2-column
      // layouts), but must not inherit customer/rep invoice designer elements.
      const rawWidths = Array.isArray(central.columnWidthsPct)
        ? central.columnWidthsPct.map(Number).filter((value) => Number.isFinite(value) && value > 0).slice(0, 12)
        : [];
      const totalWidth = rawWidths.reduce((sum, value) => sum + value, 0);
      const adminWidths = rawWidths.length >= 2 && totalWidth > 0
        ? rawWidths.map((value) => Math.round((value / totalWidth) * 1000) / 10)
        : normalized.columnWidthsPct;
      return applySharedPageLayout({
        ...normalized,
        columnWidthsPct: adminWidths,
        customElements: [],
      });
    }
    return applySharedPageLayout(normalized);
  }
  if (role === 'admin') {
    // Inherit global layout metrics (margins, fonts, spacing) when admin layout is not separately set,
    // while strictly stripping customer/rep customElements so they never leak into admin reports.
    const fallbackGlobal = settings?.extraSettings?.dualInvoicePrintSettings?.customer;
    if (fallbackGlobal && typeof fallbackGlobal === 'object') {
      return {
        ...normalizeCopyPrintSettings(fallbackGlobal, 'customer'),
        customElements: [],
      };
    }
    return {
      ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
      columnWidthsPct: [...DEFAULT_CUSTOMER_PRINT_SETTINGS.columnWidthsPct],
      customElements: [],
    };
  }
  // If caller explicitly passed a settings object without role layout, check the other role
  // only when neither exists fall back to local cache (when not isolated) then defaults.
  if (!hasExplicitSettingsOverride) {
    return applySharedPageLayout(loadCopyPrintSettings(role));
  }
  const base = role === 'customer' ? DEFAULT_CUSTOMER_PRINT_SETTINGS : DEFAULT_REP_PRINT_SETTINGS;
  return {
    ...base,
    columnWidthsPct: [...base.columnWidthsPct],
    customElements: [],
  };
}

/**
 * Single Source of Truth resolver for ALL print operations in TEJARTY STORE.
 * Priority:
 *   1. Explicit `settingsOverride` (when passed by a React modal / service / test)
 *   2. Live central PostgreSQL snapshot synced from `DataContext.tsx`
 *   3. Cold-start local cache (`localStorage`) for offline/pre-load safety
 *   4. Approved XP-Q805K 80mm / 72mm clean-install defaults
 */
export function resolveGlobalPrintConfig(
  settingsOverride?: Partial<SystemSettings> | null,
  role: GlobalPrintRole = 'customer',
  options?: { formatOverride?: DualPrintFormat; dirOverride?: 'rtl' | 'ltr' }
): GlobalPrintConfig {
  const hasExplicitOverride = settingsOverride !== undefined && settingsOverride !== null;
  const source: Partial<SystemSettings> | null = hasExplicitOverride
    ? settingsOverride
    : activeGlobalPrintSettings;

  const thermal = resolveEffectivePrinterSettings(source);
  const layout = resolveLayoutForRole(source, role, hasExplicitOverride);

  const format: DualPrintFormat = options?.formatOverride
    ? normalizeFormat(options.formatOverride)
    : normalizeFormat(source?.defaultPrintMode);

  const paperWidthMm =
    format === 'a4'
      ? 210
      : format === 'thermal58'
      ? 58
      : thermal.paperWidthMm >= 59 && thermal.paperWidthMm < 180
      ? thermal.paperWidthMm
      : 80;

  const printableWidthMm =
    format === 'a4'
      ? 190
      : format === 'thermal58'
      ? Math.max(20, Math.min(58, thermal.paperWidthMm === 58 ? thermal.printableWidthMm : XPRINTER_PRINT_WIDTH_MM_58))
      : Math.max(
          20,
          Math.min(
            paperWidthMm,
            thermal.paperWidthMm >= 59 && thermal.paperWidthMm < 180
              ? thermal.printableWidthMm
              : XPRINTER_PRINT_WIDTH_MM_80
          )
        );

  const sideMarginMm =
    format === 'a4'
      ? Math.max(0, Math.round(((layout.marginLeftMm + layout.marginRightMm) / 2) * 10) / 10)
      : Math.max(0, Math.round(((paperWidthMm - printableWidthMm) / 2) * 10) / 10);

  const tpl = source?.extraSettings?.invoiceTemplate;
  const dir: 'rtl' | 'ltr' = options?.dirOverride === 'ltr' ? 'ltr' : 'rtl';
  const fontScale = thermal.fontScale || 1;
  const footerText = String(tpl?.footerText || source?.invoiceNotes || '').trim();

  return {
    format,
    paperWidthMm,
    printableWidthMm,
    sideMarginMm,
    marginTopMm: layout.marginTopMm,
    marginBottomMm: layout.marginBottomMm,
    marginRightMm: layout.marginRightMm,
    marginLeftMm: layout.marginLeftMm,
    fontFamily: GLOBAL_PRINT_FONT_FAMILY,
    fontSizePx: Math.round(layout.fontSizePx * fontScale * 10) / 10,
    headerFontSizePx: Math.round(layout.headerFontSizePx * fontScale * 10) / 10,
    metaFontSizePx: Math.round(layout.metaFontSizePx * fontScale * 10) / 10,
    totalsFontSizePx: Math.round(layout.totalsFontSizePx * fontScale * 10) / 10,
    fontScale,
    lineHeight: layout.lineHeight,
    rowHeightPx: layout.rowHeightPx,
    columnGapPx: layout.columnGapPx,
    spacingPx: layout.spacingPx,
    tableToTotalsSpacingPx: layout.tableToTotalsSpacingPx,
    logoSizePx: layout.logoSizePx,
    textAlign: layout.textAlign,
    numberAlign: layout.numberAlign,
    wrapText: layout.wrapText,
    dir,
    autoCut: thermal.autoCut,
    bottomFeedMm: Math.max(0, thermal.bottomFeedMm ?? 8),
    copies: Math.max(1, Math.min(20, Number(thermal.copies) || 1)),
    defaultPrinterName: (thermal.defaultPrinterName || '').trim(),
    silentPrint: thermal.silentPrint,
    dpi: thermal.dpi,
    thermal,
    layout,
    company: {
      companyName: String(source?.companyName || '').trim(),
      companySubtitle: String(source?.companySubtitle || '').trim(),
      phone1: String(source?.phone1 || '').trim(),
      phone2: String(source?.phone2 || '').trim(),
      address: String(source?.address || '').trim(),
      commercialRegistration: String(source?.commercialRegistration || '').trim(),
      taxNumber: String(source?.taxNumber || '').trim(),
      branchNumber: String(source?.branchNumber || '').trim(),
      invoiceNotes: String(source?.invoiceNotes || '').trim(),
    },
    visibility: {
      showLogo: tpl?.showLogo !== false,
      showCompanyName: tpl?.showCompanyName !== false,
      showCompanyAddress: tpl?.showCompanyAddress !== false,
      showCompanyPhones: tpl?.showCompanyPhones !== false,
      showPreviousBalance: tpl?.showPreviousBalance !== false,
      showRemainingBalance: tpl?.showRemainingBalance !== false,
      showSignatureBoxes: tpl?.showSignatureBoxes !== false,
      footerText,
      repPhoneConfig: tpl?.repPhoneConfig,
      customPrintFields: tpl?.customPrintFields,
    },
  };
}
