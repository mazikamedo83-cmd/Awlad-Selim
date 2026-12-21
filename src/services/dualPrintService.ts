import { Capacitor, registerPlugin } from '@capacitor/core';
import { getAppPlatform, isNativeCapacitor, saveAndShareDocument } from './native';
import type { SystemSettings } from '../types';
import {
  buildCustomerConsolidatedHtml,
  buildRepPreparationHtml,
  type DualInvoiceBundle,
  type DualPrintFormat,
} from '../utils/dualInvoicePrint';

export type PrintDocRole = 'rep' | 'customer';
export type SingleDocPrintState = 'idle' | 'printing' | 'sent' | 'failed';

export interface SingleDocPrintResult {
  role: PrintDocRole;
  status: 'sent' | 'failed';
  platform: 'windows-desktop' | 'android' | 'ios' | 'web';
  confirmationLevel: 'spooler_accepted' | 'os_dialog_dispatched' | 'share_sheet_opened' | 'failed';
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
}

interface NativePrintPluginInterface {
  printHtmlDocument(options: {
    html: string;
    jobName: string;
    format?: DualPrintFormat;
  }): Promise<{ ok: boolean; status?: string; error?: string }>;
}

const NativePrint = registerPlugin<NativePrintPluginInterface>('NativePrint');

const PRINT_LOG_STORAGE_KEY = 'tejarty_dual_print_log_v1';
const MAX_LOG_ENTRIES = 100;

// In-memory lock preventing concurrent duplicate print requests for the same invoice
const activePrintLocks = new Set<string>();

export function isInvoiceDualPrintLocked(invoiceId: string): boolean {
  return activePrintLocks.has(String(invoiceId || ''));
}

export function getDualPrintHistory(invoiceId?: string): DualPrintLogEntry[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(PRINT_LOG_STORAGE_KEY);
    const list: DualPrintLogEntry[] = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(list)) return [];
    return invoiceId ? list.filter((e) => e.invoiceId === invoiceId) : list;
  } catch {
    return [];
  }
}

function appendDualPrintLog(entry: DualPrintLogEntry): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const prev = getDualPrintHistory();
    const next = [entry, ...prev].slice(0, MAX_LOG_ENTRIES);
    localStorage.setItem(PRINT_LOG_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Non-fatal: logging failure must never affect invoice/print flow
  }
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

async function dispatchHtmlOnElectron(params: {
  html: string;
  jobName: string;
  format: DualPrintFormat;
  deviceName?: string;
  silent?: boolean;
}): Promise<{ ok: boolean; confirmationLevel: SingleDocPrintResult['confirmationLevel']; error?: string }> {
  const bridge = (window as any).tejartyDesktop || (window as any).awladDesktop;
  if (!bridge || typeof bridge.printHtmlDocument !== 'function') {
    return dispatchHtmlOnWebIframe(params.html, params.jobName);
  }
  const res = await bridge.printHtmlDocument({
    html: params.html,
    jobName: params.jobName,
    format: params.format,
    deviceName: params.deviceName || undefined,
    silent: Boolean(params.silent),
  });
  if (res && res.ok) {
    return { ok: true, confirmationLevel: 'spooler_accepted' };
  }
  return {
    ok: false,
    confirmationLevel: 'failed',
    error: res?.error || 'Electron print job failed',
  };
}

async function dispatchHtmlOnCapacitor(params: {
  html: string;
  jobName: string;
  format: DualPrintFormat;
}): Promise<{ ok: boolean; confirmationLevel: SingleDocPrintResult['confirmationLevel']; error?: string }> {
  try {
    if (Capacitor.isPluginAvailable('NativePrint')) {
      const res = await NativePrint.printHtmlDocument({
        html: params.html,
        jobName: params.jobName,
        format: params.format,
      });
      if (res && res.ok) {
        return { ok: true, confirmationLevel: 'os_dialog_dispatched' };
      }
      return { ok: false, confirmationLevel: 'failed', error: res?.error || 'Android PrintManager failed' };
    }
  } catch (err: any) {
    return { ok: false, confirmationLevel: 'failed', error: err?.message || String(err) };
  }

  // Fallback for older Android APKs lacking NativePrintPlugin
  try {
    await saveAndShareDocument({
      filename: `${params.jobName.replace(/[^a-zA-Z0-9_-]+/g, '_')}_${Date.now()}.html`,
      content: params.html,
      mimeType: 'text/html;charset=utf-8',
      title: params.jobName,
    });
    return { ok: true, confirmationLevel: 'share_sheet_opened' };
  } catch (err: any) {
    return { ok: false, confirmationLevel: 'failed', error: err?.message || String(err) };
  }
}

async function dispatchHtmlOnWebIframe(
  html: string,
  jobName: string
): Promise<{ ok: boolean; confirmationLevel: SingleDocPrintResult['confirmationLevel']; error?: string }> {
  if (typeof document === 'undefined') {
    return { ok: false, confirmationLevel: 'failed', error: 'Printing requires a browser/window environment' };
  }

  return new Promise((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('data-tejarty-print-job', jobName);
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '0';
    iframe.style.height = '0';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    document.body.appendChild(iframe);

    let finished = false;
    const finish = (ok: boolean, error?: string) => {
      if (finished) return;
      finished = true;
      window.setTimeout(() => {
        iframe.remove();
      }, 1500);
      resolve({
        ok,
        confirmationLevel: ok ? 'os_dialog_dispatched' : 'failed',
        error,
      });
    };

    try {
      const win = iframe.contentWindow;
      const doc = win?.document;
      if (!win || !doc) {
        finish(false, 'Unable to initialize print frame');
        return;
      }

      const handleAfterPrint = () => {
        finish(true);
      };
      win.addEventListener('afterprint', handleAfterPrint, { once: true });

      doc.open();
      doc.write(html);
      doc.close();

      let printed = false;
      const triggerPrint = () => {
        if (printed) return;
        printed = true;
        try {
          win.focus();
          win.print();
          // Resolve cleanly even if the browser doesn't emit afterprint synchronously
          window.setTimeout(() => finish(true), 800);
        } catch (err: any) {
          finish(false, err?.message || String(err));
        }
      };

      iframe.onload = triggerPrint;
      window.setTimeout(triggerPrint, 350);
    } catch (err: any) {
      finish(false, err?.message || String(err));
    }
  });
}

async function dispatchOneDocument(params: {
  role: PrintDocRole;
  html: string;
  jobName: string;
  format: DualPrintFormat;
  deviceName?: string;
  silent?: boolean;
}): Promise<SingleDocPrintResult> {
  const platform = getAppPlatform();
  const at = new Date().toISOString();
  try {
    let outcome: { ok: boolean; confirmationLevel: SingleDocPrintResult['confirmationLevel']; error?: string };
    if (isNativeCapacitor()) {
      outcome = await dispatchHtmlOnCapacitor({
        html: params.html,
        jobName: params.jobName,
        format: params.format,
      });
    } else if (platform === 'windows-desktop') {
      outcome = await dispatchHtmlOnElectron({
        html: params.html,
        jobName: params.jobName,
        format: params.format,
        deviceName: params.deviceName,
        silent: params.silent,
      });
    } else {
      outcome = await dispatchHtmlOnWebIframe(params.html, params.jobName);
    }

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
  settings?: Partial<SystemSettings> | null;
  onStatusChange?: (role: PrintDocRole, state: SingleDocPrintState, result?: SingleDocPrintResult) => void;
  /** Injectable dispatcher for automated testing */
  customDispatcher?: (params: {
    role: PrintDocRole;
    html: string;
    jobName: string;
    format: DualPrintFormat;
    deviceName?: string;
    silent?: boolean;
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
  const format: DualPrintFormat = options.format || 'a4';
  const lang: 'ar' | 'en' = options.lang === 'en' ? 'en' : 'ar';
  const platform = getAppPlatform();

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
    const repHtml = buildRepPreparationHtml(bundle.repInvoice, options.settings, { format, lang });
    const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, options.settings, { format, lang });

    // Step 1: Send Representative Preparation Invoice as standalone document
    options.onStatusChange?.('rep', 'printing');
    const repResult = await dispatch({
      role: 'rep',
      html: repHtml,
      jobName: `TEJARTY-REP-${invoiceNumber}`,
      format,
      deviceName: options.deviceName,
      silent: options.silent,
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
      deviceName: options.deviceName,
      silent: options.silent,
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
  const format: DualPrintFormat = options.format || 'a4';
  const lang: 'ar' | 'en' = options.lang === 'en' ? 'en' : 'ar';
  const platform = getAppPlatform();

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
        ? buildRepPreparationHtml(bundle.repInvoice, options.settings, { format, lang })
        : buildCustomerConsolidatedHtml(bundle.customerInvoice, options.settings, { format, lang });

    options.onStatusChange?.(role, 'printing');
    const result = await dispatch({
      role,
      html,
      jobName: `TEJARTY-${role === 'rep' ? 'REP' : 'CUSTOMER'}-${invoiceNumber}`,
      format,
      deviceName: options.deviceName,
      silent: options.silent,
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
