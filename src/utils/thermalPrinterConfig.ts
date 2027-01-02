import type { SystemSettings, ThermalConnectionType, ThermalPrinterSettings } from '../types';

export const XPRINTER_TARGET_MODEL = 'Xprinter XP-Q805K';
// XP-Q805K is the configured target; XP-Q808K remains a compatible 80mm / 576-dot (72mm) profile.
export const XPRINTER_COMPATIBLE_MODELS = ['XP-Q805K', 'XP-Q808K'] as const;
export const XPRINTER_PRINT_WIDTH_MM_80 = 72; // 576 dots @ 203 DPI
export const XPRINTER_PRINT_WIDTH_MM_58 = 48; // 384 dots @ 203 DPI
export const XPRINTER_DPI = 203;
export const XPRINTER_DOTS_80 = 576;
export const XPRINTER_DOTS_58 = 384;

export const LOCAL_PRINTER_SETTINGS_KEY = 'tejarty_printer_settings_v1';

export const DEFAULT_THERMAL_PRINTER_SETTINGS: ThermalPrinterSettings = {
  targetModel: XPRINTER_TARGET_MODEL,
  defaultPrinterName: '',
  paperWidthMm: 80,
  printableWidthMm: XPRINTER_PRINT_WIDTH_MM_80,
  fontScale: 1,
  density: 2,
  copies: 1,
  autoCut: true,
  bottomFeedMm: 8,
  transportMode: 'auto',
  useArabicRasterForEscPos: true,
  silentPrint: true,
  dpi: XPRINTER_DPI,
  updatedAt: undefined,
};

export interface DetectedPrinterInfo {
  name: string;
  displayName: string;
  isDefault: boolean;
  portName?: string;
  driverName?: string;
  status?: string;
  connectionType: ThermalConnectionType;
  isXprinter: boolean;
  isXpQ805k: boolean;
  isUsb: boolean;
  isVirtual: boolean;
  hasPermission?: boolean;
  vendorId?: number;
  productId?: number;
  platform: 'windows-desktop' | 'android' | 'ios' | 'web';
}

export function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeThermalPrinterSettings(
  raw?: Partial<ThermalPrinterSettings> | null
): ThermalPrinterSettings {
  const rawPaper = Number(raw?.paperWidthMm);
  const paperWidthMm = Number.isFinite(rawPaper) && rawPaper > 0
    ? Math.round(clampNumber(rawPaper, 20, 420, 80) * 10) / 10
    : 80;
  // Allow user to set printable width freely (e.g. 55mm on 80mm paper!) up to nominal paper width.
  // Never force an artificial minimum like 60mm that reverts 55 back to 60 or 72.
  const minPrintable = 20;
  const maxPrintable = Math.max(minPrintable, paperWidthMm);
  const defaultPrintable =
    paperWidthMm <= 60 ? XPRINTER_PRINT_WIDTH_MM_58 : paperWidthMm >= 180 ? Math.min(190, paperWidthMm - 20) : XPRINTER_PRINT_WIDTH_MM_80;

  const densityRaw = Math.round(clampNumber(raw?.density, 1, 4, 2));
  const density = (densityRaw >= 1 && densityRaw <= 4 ? densityRaw : 2) as 1 | 2 | 3 | 4;

  const transportMode =
    raw?.transportMode === 'driver' || raw?.transportMode === 'escpos_raster'
      ? raw.transportMode
      : 'auto';

  const rawPrintable = Number(raw?.printableWidthMm);
  const printableWidthMm = Number.isFinite(rawPrintable) && rawPrintable > 0
    ? Math.round(clampNumber(rawPrintable, minPrintable, maxPrintable, defaultPrintable) * 10) / 10
    : defaultPrintable;

  return {
    targetModel: typeof raw?.targetModel === 'string' && raw.targetModel.trim()
      ? raw.targetModel.trim()
      : XPRINTER_TARGET_MODEL,
    defaultPrinterName: typeof raw?.defaultPrinterName === 'string' ? raw.defaultPrinterName.trim() : '',
    paperWidthMm,
    printableWidthMm,
    fontScale: Math.round(clampNumber(raw?.fontScale, 0.6, 2.0, 1) * 100) / 100,
    density,
    copies: Math.round(clampNumber(raw?.copies, 1, 20, 1)),
    autoCut: raw?.autoCut !== false,
    bottomFeedMm: Math.round(clampNumber(raw?.bottomFeedMm, 0, 50, 8) * 10) / 10,
    transportMode,
    useArabicRasterForEscPos: raw?.useArabicRasterForEscPos !== false,
    silentPrint: raw?.silentPrint !== false,
    dpi: Math.round(clampNumber(raw?.dpi, 120, 600, XPRINTER_DPI)),
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : undefined,
  };
}

let cachedLocalPrinterSettings: Partial<ThermalPrinterSettings> | null = null;
let localPrinterSettingsHydration: Promise<void> | null = null;
let localPrinterSettingsMutationVersion = 0;

export async function hydrateLocalPrinterSettings(): Promise<void> {
  if (localPrinterSettingsHydration) return localPrinterSettingsHydration;
  const hydrationVersion = localPrinterSettingsMutationVersion;
  localPrinterSettingsHydration = (async () => {
    const { getKV, setKV } = await import('../services/localDb');
    const stored = await getKV<Partial<ThermalPrinterSettings>>('printer_settings', LOCAL_PRINTER_SETTINGS_KEY);
    if (stored && typeof stored === 'object') {
      if (hydrationVersion === localPrinterSettingsMutationVersion) cachedLocalPrinterSettings = stored;
      return;
    }
    // Legacy localStorage is import-only and is removed only after SQLite commits.
    let legacy: Partial<ThermalPrinterSettings> | null = null;
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(LOCAL_PRINTER_SETTINGS_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) legacy = parsed;
    } catch {
      // Leave malformed legacy settings untouched for recovery.
    }
    if (legacy && hydrationVersion === localPrinterSettingsMutationVersion) {
      await setKV('printer_settings', LOCAL_PRINTER_SETTINGS_KEY, legacy);
      const verified = await getKV<Partial<ThermalPrinterSettings>>('printer_settings', LOCAL_PRINTER_SETTINGS_KEY);
      if (!verified || JSON.stringify(verified) !== JSON.stringify(legacy)) {
        throw new Error('SQLite printer settings migration read-back did not match; legacy source was retained.');
      }
      if (hydrationVersion === localPrinterSettingsMutationVersion) cachedLocalPrinterSettings = verified;
      try { localStorage.removeItem(LOCAL_PRINTER_SETTINGS_KEY); } catch { /* best-effort cleanup */ }
    }
  })().catch((error) => {
    localPrinterSettingsHydration = null;
    throw error;
  });
  return localPrinterSettingsHydration;
}

export function loadLocalPrinterSettings(): Partial<ThermalPrinterSettings> | null {
  void hydrateLocalPrinterSettings().catch((error) => {
    console.error('[TEJARTY] SQLite printer settings read failed:', error);
  });
  return cachedLocalPrinterSettings ? { ...cachedLocalPrinterSettings } : null;
}

export function saveLocalPrinterSettings(next: ThermalPrinterSettings): void {
  const normalized = {
    ...normalizeThermalPrinterSettings(next),
    updatedAt: next.updatedAt || new Date().toISOString(),
  };
  localPrinterSettingsMutationVersion += 1;
  cachedLocalPrinterSettings = normalized;
  void (async () => {
    const { setKV } = await import('../services/localDb');
    const { getKV, setKV } = await import('../services/localDb');
    await setKV('printer_settings', LOCAL_PRINTER_SETTINGS_KEY, normalized);
    const verified = await getKV<Partial<ThermalPrinterSettings>>('printer_settings', LOCAL_PRINTER_SETTINGS_KEY);
    if (!verified || JSON.stringify(verified) !== JSON.stringify(normalized)) {
      throw new Error('SQLite printer settings read-back did not match; legacy source was retained.');
    }
    try { localStorage.removeItem(LOCAL_PRINTER_SETTINGS_KEY); } catch { /* legacy cleanup */ }
  })().catch((error) => {
    console.error('[TEJARTY] SQLite printer settings persistence failed:', error);
  });
}

/**
 * Resolves effective thermal printer configuration:
 * 1. Central PostgreSQL system settings (`settings.extraSettings.thermalPrinter`) — PRIMARY source of truth
 * 2. Device-local SQLite cache — used when central settings are absent (e.g. offline cold start)
 * 3. Xprinter XP-Q805K 80mm / 72mm clean-install defaults.
 * Legacy localStorage is imported asynchronously into SQLite only; it is never an active fallback.
 */
export function resolveEffectivePrinterSettings(
  settings?: Partial<SystemSettings> | null
): ThermalPrinterSettings {
  const globalCfg = settings?.extraSettings?.thermalPrinter;
  const localCfg = loadLocalPrinterSettings();
  if (globalCfg && typeof globalCfg === 'object' && Object.keys(globalCfg).length > 0) {
    return normalizeThermalPrinterSettings({
      ...DEFAULT_THERMAL_PRINTER_SETTINGS,
      ...globalCfg,
    });
  }
  if (localCfg && typeof localCfg === 'object') {
    return normalizeThermalPrinterSettings({
      ...DEFAULT_THERMAL_PRINTER_SETTINGS,
      ...localCfg,
    });
  }
  return normalizeThermalPrinterSettings(DEFAULT_THERMAL_PRINTER_SETTINGS);
}

export function mmToDots(mm: number, dpi = XPRINTER_DPI): number {
  return Math.max(8, Math.round((mm / 25.4) * dpi));
}

export function printableDotsForFormat(
  format: 'a4' | 'thermal80' | 'thermal58',
  printableWidthMm?: number,
  dpi = XPRINTER_DPI
): number {
  if (format === 'thermal58') {
    const raw = mmToDots(printableWidthMm || XPRINTER_PRINT_WIDTH_MM_58, dpi);
    return Math.min(XPRINTER_DOTS_58, Math.max(8, Math.round(raw / 8) * 8));
  }
  const raw = mmToDots(printableWidthMm || XPRINTER_PRINT_WIDTH_MM_80, dpi);
  return Math.min(XPRINTER_DOTS_80, Math.max(8, Math.round(raw / 8) * 8));
}

/**
 * Detects whether a printer entry represents the target Xprinter XP-Q808K / compatible XP-Q805K thermal unit
 * and accurately classifies its physical transport port without guessing LAN/BT.
 */
export function classifyPrinterInfo(
  raw: {
    name?: string;
    displayName?: string;
    portName?: string;
    driverName?: string;
    status?: string;
    isDefault?: boolean;
    connectionType?: string;
    hasPermission?: boolean;
    vendorId?: number;
    productId?: number;
  },
  platform: DetectedPrinterInfo['platform']
): DetectedPrinterInfo {
  const name = String(raw.name || '');
  const displayName = String(raw.displayName || name);
  const portName = String(raw.portName || '');
  const driverName = String(raw.driverName || '');
  const combined = `${name} ${displayName} ${driverName}`.toLowerCase();
  const portLower = portName.toLowerCase();

  // Legacy property retained for API compatibility; both Q808K and Q805K use the same 576-dot print head.
  const isXpQ805k = /xp[-_\s]?q?80[58]k|q80[58]k/i.test(combined);
  const isXprinter =
    isXpQ805k ||
    /xprinter|xp[-_\s]?q?808k?|xp[-_\s]?80|xp[-_\s]?58|pos[-_\s]?80|thermal/i.test(combined) ||
    raw.vendorId === 0x0483 ||
    raw.vendorId === 0x0416 ||
    raw.vendorId === 0x1fc9 ||
    raw.vendorId === 0x0fe6;

  const isVirtual = /microsoft print to pdf|xps document writer|onenote|fax|anydesk|foxit|pdf/i.test(
    `${combined} ${portLower}`
  );

  let connectionType: ThermalConnectionType = 'unknown';
  let isUsb = false;

  if (raw.connectionType === 'usb_otg' || platform === 'android') {
    if (raw.connectionType === 'usb_otg' || raw.vendorId !== undefined) {
      connectionType = 'usb_otg';
      isUsb = true;
    } else {
      connectionType = 'system';
    }
  } else if (isVirtual) {
    connectionType = 'virtual';
  } else if (/^usb\d*|dot4|cnusb/i.test(portLower) || /usb/i.test(portLower)) {
    connectionType = 'usb';
    isUsb = true;
  } else if (/^\d{1,3}(\.\d{1,3}){3}|^ip_|^tcp|^wsd|http/i.test(portLower)) {
    connectionType = 'lan';
  } else if (/bth|bluetooth|rfcomm/i.test(portLower)) {
    connectionType = 'bluetooth';
  } else if (portName) {
    connectionType = 'system';
  }

  return {
    name,
    displayName,
    isDefault: Boolean(raw.isDefault),
    portName: portName || undefined,
    driverName: driverName || undefined,
    status: raw.status ? String(raw.status) : undefined,
    connectionType,
    isXprinter,
    isXpQ805k,
    isUsb,
    isVirtual,
    hasPermission: raw.hasPermission,
    vendorId: raw.vendorId,
    productId: raw.productId,
    platform,
  };
}

/**
 * Selects the best compatible printer strictly according to rules:
 * 1. If the user explicitly selected a printer AND it is currently present -> use it.
 * 2. Otherwise, auto-select the target XP-Q805K or compatible XP-Q808K (preferring USB).
 * 3. Otherwise, auto-select any detected physical Xprinter thermal printer.
 * 4. If none found -> return null (NEVER silently pick an unrelated/virtual printer!).
 */
export function selectTargetThermalPrinter(
  printers: DetectedPrinterInfo[],
  preferredName?: string
): { printer: DetectedPrinterInfo | null; reason: 'user_selected' | 'auto_xp_q805k' | 'auto_xprinter' | 'not_found' } {
  const cleanPref = String(preferredName || '').trim().toLowerCase();
  if (cleanPref) {
    const exact = printers.find(
      (p) => p.name.toLowerCase() === cleanPref || p.displayName.toLowerCase() === cleanPref
    );
    if (exact) return { printer: exact, reason: 'user_selected' };
  }

  const xp805kUsb = printers.find((p) => p.isXpQ805k && p.isUsb && !p.isVirtual);
  if (xp805kUsb) return { printer: xp805kUsb, reason: 'auto_xp_q805k' };

  const xp805kAny = printers.find((p) => p.isXpQ805k && !p.isVirtual);
  if (xp805kAny) return { printer: xp805kAny, reason: 'auto_xp_q805k' };

  const otherXpUsb = printers.find((p) => p.isXprinter && p.isUsb && !p.isVirtual);
  if (otherXpUsb) return { printer: otherXpUsb, reason: 'auto_xprinter' };

  const otherXp = printers.find((p) => p.isXprinter && !p.isVirtual);
  if (otherXp) return { printer: otherXp, reason: 'auto_xprinter' };

  return { printer: null, reason: 'not_found' };
}

/**
 * Generates an official TEJARTY STORE diagnostic test receipt for Xprinter XP-Q805K / XP-Q808K
 * verifying 80mm paper / 72mm printable width (4mm side margins), connected Arabic shaping, mixed AR/EN,
 * decimal numbers, edge borders (no clipping), and auto-cutter bottom feed margin.
 */
export function buildThermalTestReceiptHtml(params: {
  companyName?: string;
  settings: ThermalPrinterSettings;
  printerName?: string;
  connectionLabel?: string;
  lang?: 'ar' | 'en';
  marginTopMm?: number;
  marginBottomMm?: number;
  fontSizePx?: number;
  footerText?: string;
  showLogo?: boolean;
  logoSizePx?: number;
}): string {
  const lang = params.lang === 'en' ? 'en' : 'ar';
  const dir = lang === 'en' ? 'ltr' : 'rtl';
  const cfg = normalizeThermalPrinterSettings(params.settings);
  const paperMm = cfg.paperWidthMm;
  const innerMm = cfg.printableWidthMm;
  const sideMarginMm = Math.max(0, Math.round(((paperMm - innerMm) / 2) * 10) / 10);
  const scale = cfg.fontScale;
  const baseFontPx = params.fontSizePx !== undefined ? params.fontSizePx : 11;
  const padTopMm = params.marginTopMm !== undefined ? params.marginTopMm : 2;
  const padBottomMm = Math.max(
    4,
    params.marginBottomMm !== undefined ? params.marginBottomMm : cfg.bottomFeedMm
  );
  const nowStr = new Date().toLocaleString(lang === 'en' ? 'en-US' : 'ar-EG');
  const title = (params.companyName || 'تجارتي ستور').replace(/</g, '&lt;');
  const printerLabel = (params.printerName || cfg.targetModel).replace(/</g, '&lt;');
  const connLabel = (params.connectionLabel || 'USB / Driver').replace(/</g, '&lt;');
  const footerNote = params.footerText ? params.footerText.replace(/</g, '&lt;') : '';
  const logoHtml =
    params.showLogo && typeof params.logoSizePx === 'number'
      ? `<img src="/official-logo.png" alt="Logo" style="max-height:${params.logoSizePx}px;margin:0 auto 4px;display:block;object-fit:contain;" onerror="this.style.display='none'" />`
      : '';

  return `<!DOCTYPE html>
<html lang="${lang}" dir="${dir}">
<head>
  <meta charset="UTF-8" />
  <title>TEJARTY STORE Thermal Test</title>
  <style>
    /* Native Windows/Android print bridges set the roll width and dynamic height.
       Keep CSS page size automatic: "<width> auto" is invalid CSS and Chromium
       may silently fall back to A4, scaling the receipt and clipping its sides. */
    @page { size: auto; margin: 0mm ${sideMarginMm}mm; }
    * { box-sizing: border-box; font-family: 'Cairo', 'Segoe UI', Tahoma, Arial, sans-serif; }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: #ffffff !important;
      color: #000000 !important;
      direction: ${dir};
      width: 100%;
      height: auto !important;
      overflow: visible !important;
    }
    .sheet {
      width: ${innerMm}mm;
      max-width: ${innerMm}mm;
      margin: 0 auto;
      padding: ${padTopMm}mm 1mm ${padBottomMm}mm 1mm;
      border-left: 2px solid #000;
      border-right: 2px solid #000;
      font-size: ${Math.round(baseFontPx * scale * 10) / 10}px;
      line-height: 1.45;
    }
    .hdr { text-align: center; border-bottom: 2px solid #000; padding-bottom: 5px; margin-bottom: 6px; }
    .hdr h1 { margin: 0; font-size: ${Math.round(16 * scale)}px; font-weight: 900; }
    .hdr p { margin: 2px 0 0; font-size: ${Math.round(10 * scale)}px; font-weight: 700; }
    .row { display: flex; justify-content: space-between; gap: 6px; padding: 2px 0; border-bottom: 1px dashed #666; }
    .num { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; direction: ltr; unicode-bidi: isolate; font-weight: 800; white-space: nowrap; word-break: keep-all; overflow-wrap: normal; }
    .box { border: 1.5px solid #000; padding: 5px; margin: 6px 0; text-align: center; }
    .ruler { display: flex; justify-content: space-between; font-size: 9px; font-weight: 900; border-top: 2px solid #000; padding-top: 2px; margin-top: 6px; }
    .cut-line { text-align: center; margin-top: 8px; padding-top: 5px; border-top: 1px dashed #000; font-size: 9.5px; font-weight: 800; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="hdr">
      ${logoHtml}
      <h1>${title}</h1>
      <p>TEJARTY STORE — اختبار الطابعة الحرارية</p>
    </div>
    ${footerNote ? `<div style="text-align:center;font-size:${Math.round(9 * scale)}px;margin-bottom:4px;">${footerNote}</div>` : ''}
    <div class="row"><span>الطابعة:</span><strong>${printerLabel}</strong></div>
    <div class="row"><span>الاتصال:</span><strong>${connLabel}</strong></div>
    <div class="row"><span>مقاس الورق:</span><span class="num">${paperMm}mm / ${innerMm}mm</span></div>
    <div class="row"><span>الدقة / الكثافة:</span><span class="num">${cfg.dpi} DPI / L${cfg.density}</span></div>
    <div class="row"><span>القص التلقائي:</span><strong>${cfg.autoCut ? 'مفعّل' : 'معطّل'}</strong></div>
    <div class="row"><span>النسخ / التغذية:</span><span class="num">${cfg.copies}x / +${cfg.bottomFeedMm}mm</span></div>
    <div class="row"><span>الوقت:</span><span class="num">${nowStr}</span></div>

    <div class="box">
      <strong>فحص اللغة العربية المتصلة و RTL</strong>
      <div>بسم الله — فاتورة مبيعات معتمدة تجارتي ستور</div>
      <div>أبجد هوز حطي كلمن سعفص قرشت ثخذ ضظغ</div>
      <div style="margin-top:3px;">نص مختلط: Xprinter XP-Q805K · 80mm USB</div>
      <div class="num" style="margin-top:3px;">12,345.75 EGP | 0.50 | 100.00</div>
    </div>

    <div class="ruler">
      <span>| 0</span>
      <span>${Math.round(innerMm / 2)}mm</span>
      <span>${innerMm}mm |</span>
    </div>
    <div style="font-size:9px; text-align:center; margin-top:2px;">يجب ظهور الخطين الرأسيين يمينًا ويسارًا كاملين بدون قص</div>

    <div class="cut-line">
      ✂ — نهاية إيصال الاختبار (قبل القص التلقائي) — ✂
    </div>
  </div>
</body>
</html>`;
}
