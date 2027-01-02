import { getAppPlatform } from './native';
import type { SystemSettings } from '../types';
import {
  buildCustomerConsolidatedHtml,
  buildRepPreparationHtml,
  type DualInvoiceBundle,
  type DualPrintFormat,
} from '../utils/dualInvoicePrint';
import {
  dispatchStandaloneHtmlPrint,
  hasPrintableContent,
} from '../utils/wysiwygPrint';
import { resolveGlobalPrintConfig } from '../utils/globalPrintConfig';

export type PrintDocRole = 'rep' | 'customer';
export type SingleDocPrintState = 'idle' | 'printing' | 'sent' | 'failed';

export interface SingleDocPrintResult {
  role: PrintDocRole;
  status: 'sent' | 'failed';
  platform: 'windows-desktop' | 'android' | 'ios' | 'web';
  confirmationLevel: 'spooler_accepted' | 'os_dialog_dispatched' | 'share_sheet_opened' | 'raw_usb_sent' | 'failed';
  error?: string;
  at: string;
}

export interface DualPrintExecutionResult {
  invoiceId: string;
  invoiceNumber: string;
  locked?: boolean;
  rep: SingleDocPrintResult;
  customer: SingleDocPrintResult;
  allSent: boolean;
}

export interface DualPrintLogEntry {
  id: string;
  invoiceId: string;
  invoiceNumber: string;
  mode: 'dual' | 'reprint_rep' | 'reprint_customer';
  format: DualPrintFormat;
  platform: 'windows-desktop' | 'android' | 'ios' | 'web';
  rep?: SingleDocPrintResult;
  customer?: SingleDocPrintResult;
  at: string;
}

export interface AvailablePrinterInfo {
  name: string;
  displayName?: string;
  isDefault?: boolean;
  portName?: string;
  driverName?: string;
  status?: string;
  isXprinter?: boolean;
  isXpQ805k?: boolean;
  isUsb?: boolean;
  connectionType?: string;
}

const PRINT_LOG_STORAGE_KEY = 'tejarty_dual_print_log_v1';
const MAX_LOG_ENTRIES = 100;

// In-memory lock preventing concurrent duplicate print requests for the same invoice
const activePrintLocks = new Set<string>();

export function isInvoiceDualPrintLocked(invoiceId: string): boolean {
  return activePrintLocks.has(String(invoiceId || ''));
}

export let cachedDualPrintHistory: DualPrintLogEntry[] = [];
let dualPrintHistoryHydration: Promise<void> | null = null;
let dualPrintHistoryQueue: Promise<void> = Promise.resolve();
let dualPrintHistoryMutationVersion = 0;

function mergeDualPrintHistory(primary: DualPrintLogEntry[], secondary: DualPrintLogEntry[]): DualPrintLogEntry[] {
  const byId = new Map<string, DualPrintLogEntry>();
  for (const entry of [...primary, ...secondary]) {
    if (entry && typeof entry.id === 'string') byId.set(entry.id, entry);
  }
  return [...byId.values()]
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))
    .slice(0, MAX_LOG_ENTRIES);
}

async function persistDualPrintHistory(entries: DualPrintLogEntry[]): Promise<void> {
  const { setKV } = await import('./localDb');
  await setKV('print_history', PRINT_LOG_STORAGE_KEY, entries.slice(0, MAX_LOG_ENTRIES));
}

async function hydrateDualPrintHistory(): Promise<void> {
  if (dualPrintHistoryHydration) return dualPrintHistoryHydration;
  dualPrintHistoryHydration = (async () => {
    const { getKV } = await import('./localDb');
    const saved = await getKV<DualPrintLogEntry[]>('print_history', PRINT_LOG_STORAGE_KEY);
    if (Array.isArray(saved)) {
      cachedDualPrintHistory = mergeDualPrintHistory(saved, cachedDualPrintHistory);
      return;
    }
    let legacy: DualPrintLogEntry[] = [];
    try {
      const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PRINT_LOG_STORAGE_KEY) : null;
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed)) legacy = parsed.slice(0, MAX_LOG_ENTRIES);
    } catch {
      // Keep malformed legacy data untouched for recovery.
    }
    if (legacy.length) {
      const merged = mergeDualPrintHistory(legacy, cachedDualPrintHistory);
      await persistDualPrintHistory(merged);
      const verified = await getKV<DualPrintLogEntry[]>('print_history', PRINT_LOG_STORAGE_KEY);
      if (!Array.isArray(verified) || JSON.stringify(verified) !== JSON.stringify(merged)) {
        throw new Error('SQLite print history migration read-back did not match; legacy source was retained.');
      }
      cachedDualPrintHistory = verified;
      try { localStorage.removeItem(PRINT_LOG_STORAGE_KEY); } catch { /* best-effort cleanup */ }
    }
  })().catch((error) => {
    dualPrintHistoryHydration = null;
    throw error;
  });
  return dualPrintHistoryHydration;
}

export function getDualPrintHistory(invoiceId?: string): DualPrintLogEntry[] {
  void hydrateDualPrintHistory().catch((error) => console.error('[TEJARTY] SQLite print history read failed:', error));
  const entries = cachedDualPrintHistory;
  return invoiceId ? entries.filter((entry) => entry.invoiceId === invoiceId) : entries.slice();
}

function appendDualPrintLog(entry: DualPrintLogEntry): void {
  dualPrintHistoryMutationVersion += 1;
  cachedDualPrintHistory = [entry, ...cachedDualPrintHistory].slice(0, MAX_LOG_ENTRIES);
  const snapshot = cachedDualPrintHistory.slice();
  dualPrintHistoryQueue = dualPrintHistoryQueue.then(async () => {
    await hydrateDualPrintHistory();
    await persistDualPrintHistory(snapshot);
  }).catch((error) => {
    // Printing must not be blocked, but history is never redirected to a JSON fallback.
    console.error('[TEJARTY] SQLite print history persistence failed:', error);
  });
}

export async function listDesktopPrinters(): Promise<AvailablePrinterInfo[]> {
  try {
    const bridge = typeof window !== 'undefined' ? (window as any).tejartyDesktop || (window as any).awladDesktop : null;
    if (bridge && typeof bridge.getPrinters === 'function') {
      const res = await bridge.getPrinters();
      if (Array.isArray(res?.printers)) return res.printers;
    }
  } catch {
    // ignore
  }
  return [];
}

async function dispatchOneDocument(params: {
  role: PrintDocRole;
  html: string;
  jobName: string;
  format: DualPrintFormat;
  deviceName?: string;
  silent?: boolean;
  copies?: number;
  printableWidthMm?: number;
  autoCut?: boolean;
  bottomFeedMm?: number;
}): Promise<SingleDocPrintResult> {
  const platform = getAppPlatform();
  const at = new Date().toISOString();
  try {
    if (!hasPrintableContent(params.html)) {
      return {
        role: params.role,
        status: 'failed',
        platform,
        confirmationLevel: 'failed',
        error: 'Printable invoice HTML is empty',
        at,
      };
    }

    const trCount = (params.html.match(/<tr\b/gi) || []).length;
    const itemBlockCount = (params.html.match(/class="[^"]*\bthermal-item-block\b/gi) || []).length;
    const estRows = Math.max(trCount, itemBlockCount);
    const estHeightMm =
      params.format === 'a4'
        ? 297
        : Math.max(95, Math.min(3000, Math.ceil(125 + estRows * (params.format === 'thermal58' ? 11.5 : 10.5) + (params.bottomFeedMm ?? 8))));

    const outcome = await dispatchStandaloneHtmlPrint({
      html: params.html,
      jobName: params.jobName,
      format: params.format,
      deviceName: params.deviceName,
      silent: params.silent,
      copies: params.copies,
      printableWidthMm: params.printableWidthMm,
      contentHeightMm: estHeightMm,
      autoCut: params.autoCut,
      bottomFeedMm: params.bottomFeedMm,
    });

    return {
      role: params.role,
      status: outcome.ok ? 'sent' : 'failed',
      platform,
      confirmationLevel: outcome.confirmationLevel,
      error: outcome.error,
      at,
    };
  } catch (err: any) {
    return {
      role: params.role,
      status: 'failed',
      platform,
      confirmationLevel: 'failed',
      error: err?.message || String(err),
      at,
    };
  }
}

export interface DualPrintOptions {
  format?: DualPrintFormat;
  lang?: 'ar' | 'en';
  deviceName?: string;
  silent?: boolean;
  copies?: number;
  printableWidthMm?: number;
  autoCut?: boolean;
  bottomFeedMm?: number;
  settings?: Partial<SystemSettings> | null;
  /** Exact HTML strings currently shown in Print Preview so printed output matches bit-for-bit */
  preRenderedHtml?: { rep?: string; customer?: string };
  onStatusChange?: (role: PrintDocRole, state: SingleDocPrintState, result?: SingleDocPrintResult) => void;
  /** Injectable dispatcher for automated testing */
  customDispatcher?: (params: {
    role: PrintDocRole;
    html: string;
    jobName: string;
    format: DualPrintFormat;
    deviceName?: string;
    silent?: boolean;
    copies?: number;
    printableWidthMm?: number;
    autoCut?: boolean;
    bottomFeedMm?: number;
  }) => Promise<SingleDocPrintResult>;
}

/**
 * Executes ONE-CLICK sequential dual printing:
 * Document 1: Representative Preparation Invoice (standalone)
 * Document 2: Customer Consolidated Invoice (standalone)
 * Zero mutation to invoice, inventory, cashbox, or accounting records.
 */
export async function executeOneClickDualPrint(
  bundle: DualInvoiceBundle,
  options: DualPrintOptions = {}
): Promise<DualPrintExecutionResult> {
  const invoiceId = bundle.repInvoice.invoiceId;
  const invoiceNumber = bundle.repInvoice.invoiceNumber;
  const repGlobal = resolveGlobalPrintConfig(options.settings, 'rep', { formatOverride: options.format });
  const custGlobal = resolveGlobalPrintConfig(options.settings, 'customer', { formatOverride: options.format });
  const format: DualPrintFormat = options.format || repGlobal.format;
  const lang: 'ar' | 'en' = options.lang === 'en' ? 'en' : 'ar';
  const platform = getAppPlatform();
  const isThermal = format !== 'a4';
  const effectiveDeviceName = options.deviceName ?? (repGlobal.defaultPrinterName || undefined);
  const effectiveSilent = options.silent ?? Boolean(effectiveDeviceName && repGlobal.silentPrint);
  const effectiveCopies = options.copies ?? repGlobal.copies;
  const effectivePrintableWidth = options.printableWidthMm ?? (isThermal ? repGlobal.printableWidthMm : undefined);
  const effectiveAutoCut = options.autoCut ?? (isThermal ? repGlobal.autoCut : false);
  const effectiveBottomFeed = options.bottomFeedMm ?? (isThermal ? repGlobal.bottomFeedMm : undefined);

  if (activePrintLocks.has(invoiceId)) {
    const lockedRes: SingleDocPrintResult = {
      role: 'rep',
      status: 'failed',
      platform,
      confirmationLevel: 'failed',
      error: lang === 'en' ? 'Print job already in progress for this invoice' : 'عملية طباعة قيد التنفيذ بالفعل لهذه الفاتورة',
      at: new Date().toISOString(),
    };
    return {
      invoiceId,
      invoiceNumber,
      locked: true,
      rep: lockedRes,
      customer: { ...lockedRes, role: 'customer' },
      allSent: false,
    };
  }

  activePrintLocks.add(invoiceId);
  const dispatch = options.customDispatcher || dispatchOneDocument;

  try {
    const repHtml =
      options.preRenderedHtml?.rep ||
      buildRepPreparationHtml(bundle.repInvoice, options.settings, {
        format,
        lang,
        paperWidthMm: isThermal ? repGlobal.paperWidthMm : undefined,
        printableWidthMm: effectivePrintableWidth,
        bottomFeedMm: effectiveBottomFeed,
        fontScale: isThermal ? repGlobal.fontScale : undefined,
        printSettings: repGlobal.layout,
      });
    const customerHtml =
      options.preRenderedHtml?.customer ||
      buildCustomerConsolidatedHtml(bundle.customerInvoice, options.settings, {
        format,
        lang,
        paperWidthMm: isThermal ? custGlobal.paperWidthMm : undefined,
        printableWidthMm: effectivePrintableWidth,
        bottomFeedMm: effectiveBottomFeed,
        fontScale: isThermal ? custGlobal.fontScale : undefined,
        printSettings: custGlobal.layout,
      });

    // Step 1: Send Representative Preparation Invoice as standalone document
    options.onStatusChange?.('rep', 'printing');
    const repResult = await dispatch({
      role: 'rep',
      html: repHtml,
      jobName: `TEJARTY-REP-${invoiceNumber}`,
      format,
      deviceName: effectiveDeviceName,
      silent: effectiveSilent,
      copies: effectiveCopies,
      printableWidthMm: effectivePrintableWidth,
      autoCut: effectiveAutoCut,
      bottomFeedMm: effectiveBottomFeed,
    });
    options.onStatusChange?.('rep', repResult.status, repResult);

    // Step 2: Send Customer Consolidated Invoice as a separate standalone document
    // (Proceed even if Document 1 failed so both outcomes are recorded independently!)
    options.onStatusChange?.('customer', 'printing');
    const customerResult = await dispatch({
      role: 'customer',
      html: customerHtml,
      jobName: `TEJARTY-CUSTOMER-${invoiceNumber}`,
      format,
      deviceName: effectiveDeviceName,
      silent: effectiveSilent,
      copies: effectiveCopies,
      printableWidthMm: effectivePrintableWidth,
      autoCut: effectiveAutoCut,
      bottomFeedMm: effectiveBottomFeed,
    });
    options.onStatusChange?.('customer', customerResult.status, customerResult);

    appendDualPrintLog({
      id: `PRN-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      invoiceId,
      invoiceNumber,
      mode: 'dual',
      format,
      platform,
      rep: repResult,
      customer: customerResult,
      at: new Date().toISOString(),
    });

    return {
      invoiceId,
      invoiceNumber,
      rep: repResult,
      customer: customerResult,
      allSent: repResult.status === 'sent' && customerResult.status === 'sent',
    };
  } finally {
    activePrintLocks.delete(invoiceId);
  }
}

/**
 * Reprints ONLY one specific document (Rep Preparation OR Customer Consolidated).
 * Useful when one document succeeded and the other failed.
 * Zero mutation to invoice, inventory, cashbox, or accounting records.
 */
export async function reprintSingleDualDocument(
  bundle: DualInvoiceBundle,
  role: PrintDocRole,
  options: DualPrintOptions = {}
): Promise<SingleDocPrintResult> {
  const invoiceId = bundle.repInvoice.invoiceId;
  const invoiceNumber = bundle.repInvoice.invoiceNumber;
  const roleGlobal = resolveGlobalPrintConfig(options.settings, role, { formatOverride: options.format });
  const format: DualPrintFormat = options.format || roleGlobal.format;
  const lang: 'ar' | 'en' = options.lang === 'en' ? 'en' : 'ar';
  const platform = getAppPlatform();
  const isThermal = format !== 'a4';
  const effectiveDeviceName = options.deviceName ?? (roleGlobal.defaultPrinterName || undefined);
  const effectiveSilent = options.silent ?? Boolean(effectiveDeviceName && roleGlobal.silentPrint);
  const effectiveCopies = options.copies ?? roleGlobal.copies;
  const effectivePrintableWidth = options.printableWidthMm ?? (isThermal ? roleGlobal.printableWidthMm : undefined);
  const effectiveAutoCut = options.autoCut ?? (isThermal ? roleGlobal.autoCut : false);
  const effectiveBottomFeed = options.bottomFeedMm ?? (isThermal ? roleGlobal.bottomFeedMm : undefined);

  if (activePrintLocks.has(invoiceId)) {
    return {
      role,
      status: 'failed',
      platform,
      confirmationLevel: 'failed',
      error: lang === 'en' ? 'Print job already in progress for this invoice' : 'عملية طباعة قيد التنفيذ بالفعل لهذه الفاتورة',
      at: new Date().toISOString(),
    };
  }

  activePrintLocks.add(invoiceId);
  const dispatch = options.customDispatcher || dispatchOneDocument;

  try {
    const html =
      role === 'rep'
        ? options.preRenderedHtml?.rep ||
          buildRepPreparationHtml(bundle.repInvoice, options.settings, {
            format,
            lang,
            paperWidthMm: isThermal ? roleGlobal.paperWidthMm : undefined,
            printableWidthMm: effectivePrintableWidth,
            bottomFeedMm: effectiveBottomFeed,
            fontScale: isThermal ? roleGlobal.fontScale : undefined,
            printSettings: roleGlobal.layout,
          })
        : options.preRenderedHtml?.customer ||
          buildCustomerConsolidatedHtml(bundle.customerInvoice, options.settings, {
            format,
            lang,
            paperWidthMm: isThermal ? roleGlobal.paperWidthMm : undefined,
            printableWidthMm: effectivePrintableWidth,
            bottomFeedMm: effectiveBottomFeed,
            fontScale: isThermal ? roleGlobal.fontScale : undefined,
            printSettings: roleGlobal.layout,
          });

    options.onStatusChange?.(role, 'printing');
    const result = await dispatch({
      role,
      html,
      jobName: `TEJARTY-${role === 'rep' ? 'REP' : 'CUSTOMER'}-${invoiceNumber}`,
      format,
      deviceName: effectiveDeviceName,
      silent: effectiveSilent,
      copies: effectiveCopies,
      printableWidthMm: effectivePrintableWidth,
      autoCut: effectiveAutoCut,
      bottomFeedMm: effectiveBottomFeed,
    });
    options.onStatusChange?.(role, result.status, result);

    appendDualPrintLog({
      id: `PRN-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      invoiceId,
      invoiceNumber,
      mode: role === 'rep' ? 'reprint_rep' : 'reprint_customer',
      format,
      platform,
      [role]: result,
      at: new Date().toISOString(),
    });

    return result;
  } finally {
    activePrintLocks.delete(invoiceId);
  }
}
