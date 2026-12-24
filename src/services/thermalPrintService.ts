import { Capacitor } from '@capacitor/core';
import { getAppPlatform, isNativeCapacitor, isWindowsDesktopApp } from './native';
import {
  buildThermalTestReceiptHtml,
  classifyPrinterInfo,
  resolveEffectivePrinterSettings,
  selectTargetThermalPrinter,
  type DetectedPrinterInfo,
} from '../utils/thermalPrinterConfig';
import {
  dispatchStandaloneHtmlPrint,
  NativePrint,
  type DispatchPrintResult,
  type UnifiedPrintFormat,
} from '../utils/wysiwygPrint';
import { resolveGlobalPrintConfig } from '../utils/globalPrintConfig';
import type { SystemSettings, ThermalPrinterSettings } from '../types';

export interface PrinterDiscoverySnapshot {
  platform: 'windows-desktop' | 'android' | 'ios' | 'web';
  printers: DetectedPrinterInfo[];
  matchedPrinter: DetectedPrinterInfo | null;
  matchReason: 'user_selected' | 'auto_xp_q805k' | 'auto_xprinter' | 'not_found';
  canEnumerateHardware: boolean;
  canDirectEscPos: boolean;
  error?: string;
}

function getDesktopBridge(): any {
  if (typeof window === 'undefined') return null;
  return (window as any).tejartyDesktop || (window as any).awladDesktop || null;
}

/**
 * Discovers real connected printers on Windows Electron (via OS spooler + port metadata)
 * or Android Capacitor (via USB OTG UsbManager). Never fakes printers on Web.
 */
export async function discoverAvailablePrinters(
  preferredName?: string
): Promise<PrinterDiscoverySnapshot> {
  const platform = getAppPlatform();

  if (isNativeCapacitor()) {
    try {
      if (Capacitor.isPluginAvailable('NativePrint') && typeof (NativePrint as any).listPrinters === 'function') {
        const res = await (NativePrint as any).listPrinters();
        const rawList = Array.isArray(res?.printers) ? res.printers : [];
        const printers = rawList.map((p: any) => classifyPrinterInfo(p, platform));
        const match = selectTargetThermalPrinter(printers, preferredName);
        return {
          platform,
          printers,
          matchedPrinter: match.printer,
          matchReason: match.reason,
          canEnumerateHardware: true,
          canDirectEscPos: Boolean(match.printer?.isUsb && match.printer?.hasPermission),
          error: res?.ok === false ? res?.error : undefined,
        };
      }
      return {
        platform,
        printers: [],
        matchedPrinter: null,
        matchReason: 'not_found',
        canEnumerateHardware: false,
        canDirectEscPos: false,
      };
    } catch (err: any) {
      return {
        platform,
        printers: [],
        matchedPrinter: null,
        matchReason: 'not_found',
        canEnumerateHardware: false,
        canDirectEscPos: false,
        error: err?.message || String(err),
      };
    }
  }

  const bridge = getDesktopBridge();
  if (isWindowsDesktopApp() || (bridge && typeof bridge.getPrinters === 'function')) {
    try {
      const res = await bridge.getPrinters();
      const rawList = Array.isArray(res?.printers) ? res.printers : [];
      const printers = rawList.map((p: any) => classifyPrinterInfo(p, 'windows-desktop'));
      const match = selectTargetThermalPrinter(printers, preferredName);
      return {
        platform: 'windows-desktop',
        printers,
        matchedPrinter: match.printer,
        matchReason: match.reason,
        canEnumerateHardware: true,
        canDirectEscPos: Boolean(bridge && typeof bridge.printRawEscPos === 'function' && match.printer && !match.printer.isVirtual),
        error: res?.ok === false ? res?.error : undefined,
      };
    } catch (err: any) {
      return {
        platform: 'windows-desktop',
        printers: [],
        matchedPrinter: null,
        matchReason: 'not_found',
        canEnumerateHardware: false,
        canDirectEscPos: false,
        error: err?.message || String(err),
      };
    }
  }

  return {
    platform,
    printers: [],
    matchedPrinter: null,
    matchReason: 'not_found',
    canEnumerateHardware: false,
    canDirectEscPos: false,
  };
}

export async function requestAndroidUsbPrinterPermission(deviceName: string): Promise<{ ok: boolean; granted: boolean; error?: string }> {
  if (!isNativeCapacitor() || !Capacitor.isPluginAvailable('NativePrint')) {
    return { ok: false, granted: false, error: 'USB OTG permission is only available on Android app' };
  }
  const fn = (NativePrint as any).requestUsbPermission;
  if (typeof fn !== 'function') {
    return { ok: false, granted: false, error: 'USB permission bridge unavailable in this build' };
  }
  try {
    const res = await fn({ deviceName });
    return {
      ok: Boolean(res?.ok),
      granted: Boolean(res?.granted),
      error: res?.error,
    };
  } catch (err: any) {
    return { ok: false, granted: false, error: err?.message || String(err) };
  }
}

/**
 * Estimates exact rendered receipt height in mm so Electron & Android PrintManager
 * NEVER clip 50-item thermal receipts at a fixed 297mm A4 height and NEVER waste
 * paper on short 1-item receipts.
 */
export function measureElementHeightMm(el?: HTMLElement | null): number | undefined {
  if (!el) return undefined;
  const px = Math.max(el.scrollHeight || 0, Math.ceil(el.getBoundingClientRect().height || 0));
  if (px <= 0) return undefined;
  // Standard CSS reference pixel: 96px per inch = 25.4mm
  const mm = Math.ceil((px * 25.4) / 96);
  return Math.max(40, Math.min(3000, mm));
}

export function estimateHtmlHeightMm(html: string, format: UnifiedPrintFormat, bottomFeedMm = 8): number {
  if (format === 'a4') return 297;
  // Count table rows / stacked thermal item blocks for safe non-DOM estimation (e.g. DualInvoice iframe srcDoc)
  const trCount = (html.match(/<tr\b/gi) || []).length;
  const itemBlockCount = (html.match(/class="[^"]*\bthermal-item-block\b/gi) || []).length;
  const stmtRowCount = (html.match(/class="[^"]*\bthermal-stmt-row\b/gi) || []).length;
  const lineCount = Math.max(trCount, itemBlockCount, stmtRowCount);
  const perRowMm = format === 'thermal58' ? 11.5 : 10.5;
  const baseHeaderFooterMm = format === 'thermal58' ? 115 : 120;
  return Math.max(90, Math.min(3000, Math.ceil(baseHeaderFooterMm + lineCount * perRowMm + bottomFeedMm)));
}

export async function runThermalTestPrint(params: {
  settings?: Partial<SystemSettings> | null;
  printerSettings?: ThermalPrinterSettings;
  printerName?: string;
  connectionLabel?: string;
  lang?: 'ar' | 'en';
}): Promise<DispatchPrintResult> {
  const globalCfg = resolveGlobalPrintConfig(params.settings, 'customer');
  const cfg = params.printerSettings || globalCfg.thermal;
  const html = buildThermalTestReceiptHtml({
    companyName: params.settings?.companyName || globalCfg.company.companyName || undefined,
    settings: cfg,
    printerName: params.printerName || cfg.defaultPrinterName || cfg.targetModel,
    connectionLabel: params.connectionLabel,
    lang: params.lang,
    marginTopMm: globalCfg.marginTopMm,
    marginBottomMm: globalCfg.marginBottomMm,
    fontSizePx: globalCfg.layout.fontSizePx,
    footerText: globalCfg.visibility.footerText || undefined,
    showLogo: globalCfg.visibility.showLogo,
    logoSizePx: globalCfg.logoSizePx,
  });
  const format: UnifiedPrintFormat = cfg.paperWidthMm <= 60 ? 'thermal58' : 'thermal80';
  return dispatchStandaloneHtmlPrint({
    html,
    jobName: `TEJARTY-TEST-${cfg.paperWidthMm}MM`,
    format,
    deviceName: params.printerName || cfg.defaultPrinterName || undefined,
    silent: Boolean((params.printerName || cfg.defaultPrinterName) && cfg.silentPrint),
    copies: 1,
    printableWidthMm: cfg.printableWidthMm,
    contentHeightMm: 165 + cfg.bottomFeedMm,
    autoCut: cfg.autoCut,
    bottomFeedMm: cfg.bottomFeedMm,
  });
}
