import { Capacitor, registerPlugin } from '@capacitor/core';
import { isNativeCapacitor, isWindowsDesktopApp, saveAndShareDocument } from '../services/native';

export type UnifiedPrintFormat = 'a4' | 'thermal80' | 'thermal58';

interface NativePrintPluginInterface {
  printPdfDocument?(options: { pageWidthMm?: number; pdfBase64: string; jobName: string; format?: UnifiedPrintFormat; copies?: number; contentHeightMm?: number }): Promise<{ ok: boolean; status?: string; error?: string }>;
  printHtmlDocument(options: {
    html: string;
    jobName: string;
    format?: UnifiedPrintFormat;
    copies?: number;
    printableWidthMm?: number;
    contentHeightMm?: number;
    autoCut?: boolean;
  }): Promise<{ ok: boolean; status?: string; error?: string }>;
  listPrinters?(): Promise<{ ok: boolean; printers?: any[]; error?: string }>;
  requestUsbPermission?(options: { deviceName: string }): Promise<{ ok: boolean; granted?: boolean; error?: string }>;
  printRawEscPos?(options: { deviceName: string; bytesBase64: string }): Promise<{ ok: boolean; error?: string }>;
}

export const NativePrint = registerPlugin<NativePrintPluginInterface>('NativePrint');

export interface DispatchPrintResult {
  ok: boolean;
  confirmationLevel: 'spooler_accepted' | 'os_dialog_dispatched' | 'share_sheet_opened' | 'raw_usb_sent' | 'failed';
  usedFallback?: boolean;
  error?: string;
}

const imageDataUrlCache = new Map<string, string>();

/**
 * Checks whether an HTML string contains real visible content (text or images)
 * so empty or style-only documents are NEVER sent to a printer.
 */
export function hasPrintableContent(html: string): boolean {
  if (!html || typeof html !== 'string') return false;
  const trimmed = html.trim();
  if (!trimmed) return false;
  const withoutHead = trimmed
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '');
  if (/<img\b[^>]*\bsrc\s*=\s*["'][^"']+["']/i.test(withoutHead)) {
    return true;
  }
  const plainText = withoutHead
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plainText.length > 0;
}

/**
 * Resolves a relative image URL against the current origin (if HTTP/HTTPS).
 * Returns null on capacitor:// or file:// when origin cannot be fetched directly.
 */
function resolveFetchableUrl(src: string): string | null {
  const clean = String(src || '').trim();
  if (!clean) return null;
  if (clean.startsWith('data:')) return clean;
  if (clean.startsWith('blob:')) return clean;
  if (/^https?:\/\//i.test(clean)) return clean;
  if (typeof window === 'undefined') return null;
  try {
    return new URL(clean, window.location.href).href;
  } catch {
    return null;
  }
}

/**
 * Converts a blob into a base64 data URL.
 */
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Failed to encode image as data URL'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader error'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Converts a loaded HTMLImageElement or URL into an inline data URL (cached in memory).
 * Ensures logos and product thumbnails render inside Electron file:// temp HTML,
 * sandboxed iframes, and Android WebView.loadDataWithBaseURL(null, ...).
 */
export async function resolveImageToDataUrl(
  rawSrc: string,
  imgEl?: HTMLImageElement | null
): Promise<string | null> {
  const clean = String(rawSrc || '').trim();
  if (!clean) return null;
  if (clean.startsWith('data:')) return clean;

  const absolute = resolveFetchableUrl(clean);
  if (!absolute) return null;

  const cached = imageDataUrlCache.get(absolute);
  if (cached) return cached;

  // Fast path: draw already-loaded same-origin image to canvas
  if (imgEl && imgEl.complete && imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0) {
    try {
      const canvas = document.createElement('canvas');
      canvas.width = imgEl.naturalWidth;
      canvas.height = imgEl.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(imgEl, 0, 0);
        const dataUrl = canvas.toDataURL('image/png');
        if (dataUrl && dataUrl.startsWith('data:image/')) {
          imageDataUrlCache.set(absolute, dataUrl);
          return dataUrl;
        }
      }
    } catch {
      // Cross-origin tainted canvas falls through to fetch attempt
    }
  }

  // Fallback path: fetch image bytes and convert to data URL
  if (typeof fetch === 'function') {
    try {
      const isSameOrigin =
        typeof window !== 'undefined' &&
        (absolute.startsWith(window.location.origin) ||
          clean.startsWith('/') ||
          clean.startsWith('./'));
      // Fetch cross-origin images in CORS mode as well. Leaving a remote URL
      // inside SVG foreignObject taints the canvas and makes toDataURL throw.
      // Cross-origin servers must explicitly allow CORS for their image bytes
      // to be embedded; never use no-cors because its opaque response is unreadable.
      const res = await fetch(absolute, {
        mode: 'cors',
        credentials: isSameOrigin ? 'same-origin' : 'omit',
      });
      if (res.ok) {
        const blob = await res.blob();
        if (blob.size > 0 && blob.size <= 5 * 1024 * 1024 && /^image\//i.test(blob.type)) {
          const dataUrl = await blobToDataUrl(blob);
          if (dataUrl.startsWith('data:image/')) {
            imageDataUrlCache.set(absolute, dataUrl);
            return dataUrl;
          }
        }
      }
    } catch {
      // Keep original URL if offline/unreachable
    }
  }

  return absolute;
}

/**
 * Replaces same-origin <img src="..."> URLs inside a standalone HTML document
 * with cached base64 data URLs so Electron temp files and Android WebView always render them.
 */
export async function inlineHtmlImages(html: string): Promise<string> {
  if (!html || typeof window === 'undefined') return html;
  const imgSrcRegex = /(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"']+)\2/gi;
  const matches = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = imgSrcRegex.exec(html)) !== null) {
    const src = m[3];
    if (src && !src.startsWith('data:')) {
      matches.add(src);
    }
  }
  if (matches.size === 0) return html;

  const replacements = new Map<string, string>();
  const unavailable: string[] = [];
  await Promise.all(
    Array.from(matches).map(async (raw) => {
      const decoded = raw.replace(/&amp;/g, '&');
      const resolved = await resolveImageToDataUrl(decoded);
      if (resolved && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(resolved)) {
        replacements.set(raw, resolved);
      } else if (/^https?:\/\//i.test(decoded)) {
        unavailable.push(decoded);
      } else if (resolved && /^data:image\/svg\+xml/i.test(resolved)) {
        unavailable.push(decoded);
      }
    })
  );

  if (unavailable.length > 0) {
    throw new Error(`Invoice image export blocked: ${unavailable.length} image(s) could not be embedded safely. Check image access/CORS and retry.`);
  }
  if (replacements.size === 0) return html;
  return html.replace(imgSrcRegex, (full, prefix: string, quote: string, src: string) => {
    const next = replacements.get(src);
    return next ? `${prefix}${quote}${next}${quote}` : full;
  });
}

/**
 * Final DOM-level resource isolation for SVG/Canvas invoice rasterization.
 * CSS and SVG can load images independently of <img>; every non-data visual
 * resource is removed before the document is serialized into foreignObject.
 */
function isolateRasterDocument(doc: Document): void {
  const transparentPixel = 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=';
  doc.querySelectorAll('link[rel~="stylesheet"], iframe, object, embed, video, audio, source').forEach((node) => node.remove());

  // SVG data URLs may contain nested remote resources, so do not embed them
  // in the export canvas even though their outer URL uses the data: scheme.
  // Snapshot origin-clean canvases. A cross-origin canvas cannot be read by
  // design; do not let an optional preview widget abort the entire invoice
  // export. Preserve its layout footprint with a neutral, explicitly marked
  // placeholder. Invoice text, totals, tables and embedded images continue
  // rendering normally, while unsafe pixels are never copied into the export.
  doc.querySelectorAll('canvas').forEach((node) => {
    const canvas = node as HTMLCanvasElement;
    let snapshot = '';
    try {
      snapshot = canvas.toDataURL('image/png');
    } catch {
      const placeholder = doc.createElement('div');
      placeholder.setAttribute('data-export-omitted-canvas', 'true');
      placeholder.setAttribute('aria-label', 'Preview graphic omitted because its pixels are not exportable');
      placeholder.style.width = Math.max(1, canvas.width || canvas.clientWidth || 1) + 'px';
      placeholder.style.height = Math.max(1, canvas.height || canvas.clientHeight || 1) + 'px';
      placeholder.style.background = '#ffffff';
      placeholder.style.display = 'inline-block';
      canvas.replaceWith(placeholder);
      return;
    }
    if (!snapshot.startsWith('data:image/png;base64,')) {
      const placeholder = doc.createElement('div');
      placeholder.setAttribute('data-export-omitted-canvas', 'true');
      placeholder.style.width = Math.max(1, canvas.width || 1) + 'px';
      placeholder.style.height = Math.max(1, canvas.height || 1) + 'px';
      placeholder.style.background = '#ffffff';
      placeholder.style.display = 'inline-block';
      canvas.replaceWith(placeholder);
      return;
    }
    const img = doc.createElement('img');
    img.setAttribute('src', snapshot);
    img.setAttribute('width', String(canvas.width || 1));
    img.setAttribute('height', String(canvas.height || 1));
    canvas.replaceWith(img);
  });

  doc.querySelectorAll('img').forEach((node) => {
    const img = node as HTMLImageElement;
    img.removeAttribute('srcset');
    img.removeAttribute('sizes');
    const src = (img.getAttribute('src') || '').trim();
    if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(src)) {
      img.setAttribute('src', transparentPixel);
    }
  });

  doc.querySelectorAll('*').forEach((node) => {
    const el = node as Element;
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const value = (attr.value || '').trim();
      if (name === 'style') {
        el.setAttribute('style', value
          .replace(/url\s*\(\s*(['"]?)(?!#)[^)]*\)/gi, 'none')
          .replace(/@import\s+[^;]+;?/gi, '')
          .replace(/(?:-webkit-)?image-set\s*\([^)]*\)/gi, 'none'));
        continue;
      }
      if (name === 'srcset' || name === 'imagesrcset') {
        el.removeAttribute(attr.name);
        continue;
      }
      if (['src', 'poster'].includes(name) && value &&
          !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(value)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (['href', 'xlink:href'].includes(name) && value &&
          !value.startsWith('#') &&
          !/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(value)) {
        el.removeAttribute(attr.name);
        continue;
      }
      // SVG presentation attributes can load remote paint servers and filters.
      if (/url\s*\(/i.test(value) && !/^url\(\s*#[^)]+\s*\)$/i.test(value)) {
        el.removeAttribute(attr.name);
      }
      if (name === 'background' && value && !value.startsWith('#')) {
        el.removeAttribute(attr.name);
      }
    }
  });
  doc.querySelectorAll('style').forEach((style) => {
    style.textContent = (style.textContent || '')
      .replace(/@import\s+[^;]+;?/gi, '')
      .replace(/url\s*\(\s*(['"]?)(?!#)[^)]*\)/gi, 'none')
      .replace(/(?:-webkit-)?image-set\s*\([^)]*\)/gi, 'none');
  });
}

/**
 * Collects all active stylesheets from the current document so a cloned preview
 * element retains 100% identical Tailwind, typography, borders, colors, and RTL layout.
 * Strips rules that hide body children during main-window printing.
 */
function collectActiveStylesCss(): string {
  if (typeof document === 'undefined') return '';
  const chunks: string[] = [];

  for (const sheet of Array.from(document.styleSheets)) {
    try {
      const rules = sheet.cssRules;
      if (!rules) continue;
      for (const rule of Array.from(rules)) {
        const text = rule.cssText || '';
        // Never carry over isolation hiding rules that blank out body children
        if (text.includes('tejarty-printing-doc')) continue;
        chunks.push(text);
      }
    } catch {
      // Cross-origin stylesheet: fall back to linking it if href is accessible
      if (sheet.href) {
        chunks.push(`/* external-stylesheet */`);
      }
    }
  }

  if (chunks.length > 0) {
    return chunks.join('\n');
  }

  // Fallback for environments where cssRules is restricted
  return Array.from(document.querySelectorAll('style'))
    .map((el) => el.textContent || '')
    .filter((txt) => !txt.includes('tejarty-printing-doc'))
    .join('\n');
}

function collectExternalStylesheetLinks(): string {
  if (typeof document === 'undefined') return '';
  const links: string[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      // If cssRules succeeded, rules are already inlined
      if (sheet.cssRules && sheet.cssRules.length > 0) continue;
    } catch {
      if (sheet.href && /^https?:\/\//i.test(sheet.href)) {
        const safeHref = sheet.href.replace(/"/g, '&quot;');
        links.push(`<link rel="stylesheet" href="${safeHref}" />`);
      }
    }
  }
  return links.join('\n');
}

function escapeHtmlAttr(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildPageSizeCss(
  format: UnifiedPrintFormat,
  dir: 'rtl' | 'ltr',
  opts: {
    paperWidthMm?: number;
    printableWidthMm?: number;
    marginTopMm?: number;
    marginBottomMm?: number;
    marginRightMm?: number;
    marginLeftMm?: number;
    bottomFeedMm?: number;
    fontScale?: number;
    fontSizePx?: number;
    lineHeight?: number;
    skipFontScaleMultiply?: boolean;
  } = {}
): string {
  const isThermal = format === 'thermal80' || format === 'thermal58';
  const defaultPaperMm = format === 'thermal58' ? 58 : 80;
  const paperMm = isThermal
    ? Math.max(42, Math.min(180, Number(opts.paperWidthMm || defaultPaperMm)))
    : 210;
  const defaultInnerMm = format === 'thermal58' ? 48 : 72; // XP-Q805K: 72mm / 576 dots @ 203 DPI
  const sheetMm = isThermal
    ? Math.max(30, Math.min(paperMm, Number(opts.printableWidthMm || defaultInnerMm)))
    : 210;
  const mTop = Number.isFinite(Number(opts.marginTopMm)) ? Math.max(0, Math.min(40, Number(opts.marginTopMm))) : isThermal ? 1.5 : 8;
  const mBottom = Number.isFinite(Number(opts.marginBottomMm)) ? Math.max(0, Math.min(50, Number(opts.marginBottomMm))) : isThermal ? 4 : 8;
  const mRight = Number.isFinite(Number(opts.marginRightMm)) ? Math.max(0, Math.min(40, Number(opts.marginRightMm))) : isThermal ? 1 : 8;
  const mLeft = Number.isFinite(Number(opts.marginLeftMm)) ? Math.max(0, Math.min(40, Number(opts.marginLeftMm))) : isThermal ? 1 : 8;
  const bottomFeedMm = isThermal ? Math.max(mBottom, Math.min(50, Number(opts.bottomFeedMm ?? 8))) : 0;
  const maxSafeInnerSideMm = isThermal ? Math.max(0, (sheetMm - 32) / 2) : mRight;
  const innerPadRightMm = isThermal ? Math.min(mRight, maxSafeInnerSideMm) : 0;
  const innerPadLeftMm = isThermal ? Math.min(mLeft, maxSafeInnerSideMm) : 0;
  const fontScale = opts.skipFontScaleMultiply
    ? 1
    : Number.isFinite(Number(opts.fontScale))
    ? Math.max(0.6, Math.min(2.0, Number(opts.fontScale)))
    : 1;
  const lineHeightRule = Number.isFinite(Number(opts.lineHeight))
    ? `line-height: ${Math.max(1, Math.min(2.4, Number(opts.lineHeight)))};`
    : '';
  const sheetFontSizeRule =
    Number.isFinite(Number(opts.fontSizePx)) && Number(opts.fontSizePx) > 0
      ? `${Math.round(Number(opts.fontSizePx) * fontScale * 10) / 10}px`
      : isThermal
      ? `${Math.round(fontScale * 100)}%`
      : 'inherit';
  // The native print bridge supplies the exact roll media dimensions (including
  // the measured dynamic receipt height). "80mm auto" is not a valid CSS page
  // size descriptor and is silently ignored by Chromium, which can fall back
  // to A4 and cause the thermal driver to scale/crop the receipt.
  const pageSize = isThermal ? 'auto' : 'A4';
  // Thermal media uses a zero-margin physical page and starts the fixed-width
  // printable sheet at the driver's print origin. On common 80mm thermal drivers,
  // the 72mm head width is left-origin aligned; centering it in the 80mm media adds
  // an extra 4mm offset and can clip the opposite edge.
  // Center the printable head area inside the nominal roll width. The XP-Q805K
  // uses 72mm of an 80mm roll (4mm each side); the 58mm profile similarly
  // reserves the difference between roll and printable width.
  const thermalSideMarginMm = isThermal ? Math.max(0, (paperMm - sheetMm) / 2) : 0;
  const pageMargin = isThermal
    ? `0mm ${thermalSideMarginMm}mm`
    : `${mTop}mm ${mRight}mm ${mBottom}mm ${mLeft}mm`;
  const sheetWidth = isThermal ? `${sheetMm}mm` : '100%';
  const sheetPadding = isThermal
    ? `${mTop}mm ${innerPadRightMm}mm ${bottomFeedMm}mm ${innerPadLeftMm}mm`
    : '0';

  return `
    @page {
      size: ${pageSize};
      margin: ${pageMargin};
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      height: auto !important;
      min-height: 0 !important;
      max-height: none !important;
      overflow: visible !important;
      background: #ffffff !important;
      color: #0f172a !important;
      color-scheme: light !important;
      direction: ${dir};
      --tejarty-font-scale: 1 !important;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .font-mono, .num {
      white-space: nowrap !important;
      word-break: keep-all !important;
      overflow-wrap: normal !important;
      direction: ltr !important;
      unicode-bidi: isolate !important;
    }
    .tejarty-wysiwyg-page-wrapper {
      display: block !important;
      width: 100% !important;
      height: auto !important;
      margin: 0 !important;
      padding: 0 !important;
      background: #ffffff !important;
      overflow: visible !important;
    }
    /* A4 preview nodes are 210mm wide on screen; fit the captured sheet to
       the printable page area after @page margins are applied. */
    .print-sheet.a4-sheet {
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
      margin-left: 0 !important;
      margin-right: 0 !important;
    }
    .tejarty-wysiwyg-sheet {
      width: ${sheetWidth} !important;
      max-width: ${sheetWidth} !important;
      min-height: 0 !important;
      height: auto !important;
      margin: 0 !important;
      padding: ${sheetPadding} !important;
      border: none !important;
      border-radius: 0 !important;
      box-shadow: none !important;
      overflow: visible !important;
      background: #ffffff !important;
      color: #000000 !important;
      font-size: ${sheetFontSizeRule};
      ${lineHeightRule}
      visibility: visible !important;
      opacity: 1 !important;
    }
    .no-print {
      display: none !important;
    }
    table {
      border-collapse: collapse;
    }
    thead {
      display: table-header-group;
    }
    tfoot {
      display: table-footer-group;
    }
    tr, img, .break-inside-avoid {
      page-break-inside: avoid;
      break-inside: avoid;
    }
    @media print {
      html, body {
        margin: 0 !important;
        padding: 0 !important;
        height: auto !important;
        overflow: visible !important;
        background: #ffffff !important;
      }
      .tejarty-wysiwyg-sheet {
        box-shadow: none !important;
        border: none !important;
        border-radius: 0 !important;
        min-height: 0 !important;
        padding: ${sheetPadding} !important;
      }
    }
  `;
}

/**
 * Waits for a document's fonts and images to finish loading and for layout to settle.
 * Uses deterministic browser APIs rather than arbitrary sleeps.
 */
export async function waitForElementAssetsReady(
  root: HTMLElement | Document,
  options: { timeoutMs?: number } = {}
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 2500;
  const doc = root instanceof Document ? root : root.ownerDocument || document;
  const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);

  if (doc.readyState !== 'complete') {
    await Promise.race([
      new Promise<void>((resolve) => {
        const done = () => resolve();
        doc.addEventListener('DOMContentLoaded', done, { once: true });
        win?.addEventListener('load', done, { once: true });
      }),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  if (doc.fonts && typeof doc.fonts.ready?.then === 'function') {
    await Promise.race([
      doc.fonts.ready.then(() => undefined).catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  const imgs = Array.from(root.querySelectorAll('img')) as HTMLImageElement[];
  if (imgs.length > 0) {
    await Promise.race([
      Promise.all(
        imgs.map(async (img) => {
          if (!img.complete) {
            await new Promise<void>((resolve) => {
              img.addEventListener('load', () => resolve(), { once: true });
              img.addEventListener('error', () => resolve(), { once: true });
            });
          }
          if (typeof img.decode === 'function' && img.naturalWidth > 0) {
            await img.decode().catch(() => undefined);
          }
        })
      ),
      new Promise<void>((resolve) => setTimeout(resolve, timeoutMs)),
    ]);
  }

  if (win && typeof win.requestAnimationFrame === 'function') {
    await new Promise<void>((resolve) => {
      win.requestAnimationFrame(() => win.requestAnimationFrame(() => resolve()));
    });
  }
}

export interface CapturePreviewOptions {
  format: UnifiedPrintFormat;
  dir: 'rtl' | 'ltr';
  lang: string;
  title: string;
  paperWidthMm?: number;
  printableWidthMm?: number;
  marginTopMm?: number;
  marginBottomMm?: number;
  marginRightMm?: number;
  marginLeftMm?: number;
  bottomFeedMm?: number;
  fontScale?: number;
  fontSizePx?: number;
  lineHeight?: number;
  skipFontScaleMultiply?: boolean;
}

/**
 * Captures the EXACT live React Print Preview sheet element as a standalone,
 * self-contained HTML5 document with active CSS, inlined images, and zero JS.
 * Guarantees 100% WYSIWYG parity between Print Preview and Print Output.
 */
export async function captureElementAsStandaloneHtml(
  element: HTMLElement,
  options: CapturePreviewOptions
): Promise<string> {
  if (!element) {
    throw new Error('Preview element is not mounted');
  }

  await waitForElementAssetsReady(element);

  const liveImgs = Array.from(element.querySelectorAll('img')) as HTMLImageElement[];
  const clone = element.cloneNode(true) as HTMLElement;

  // Strip any scripts, active embeds, inline event handlers, unsafe URLs, and non-print controls
  clone.querySelectorAll('script, iframe, object, embed, applet, .no-print').forEach((n) => n.remove());
  // Include the captured root itself: querySelectorAll('*') only returns descendants,
  // so event handlers or unsafe URLs on the root previously survived serialization.
  const cloneElements = [clone, ...Array.from(clone.querySelectorAll('*'))];
  for (const el of cloneElements) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = String(attr.value || '').trim();
      if (name === 'style' && /url\s*\(/i.test(val)) {
        const safeStyle = val.replace(
          /url\(\s*(['"]?)(https?:\/\/[^)'"]+)\1\s*\)/gi,
          (match, _quote: string, url: string) => {
            try {
              return new URL(url, window.location.href).origin === window.location.origin ? match : 'none';
            } catch {
              return 'none';
            }
          }
        );
        el.setAttribute(attr.name, safeStyle);
        continue;
      }
      if ((el.tagName.toLowerCase() === 'image' || el.tagName.toLowerCase() === 'use') &&
          (name === 'href' || name === 'xlink:href') && /^https?:\/\//i.test(val)) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (name.startsWith('on') || name === 'srcdoc') {
        el.removeAttribute(attr.name);
        continue;
      }
      if ((name === 'href' || name === 'src' || name === 'xlink:href' || name === 'action' || name === 'formaction') && val) {
        const lower = val.replace(/[\u0000-\u0020]+/g, '').toLowerCase();
        const isSafeDataImage = name === 'src' && /^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/i.test(lower);
        if (lower.startsWith('javascript:') || lower.startsWith('vbscript:') || (lower.startsWith('data:') && !isSafeDataImage)) {
          el.removeAttribute(attr.name);
        }
      }
    }
  }
  clone.classList.add('tejarty-wysiwyg-sheet');

  // Inline all images from the exact rendered preview so Electron/Android always show them
  const clonedImgs = Array.from(clone.querySelectorAll('img')) as HTMLImageElement[];
  await Promise.all(
    clonedImgs.map(async (imgClone, idx) => {
      const liveImg = liveImgs[idx];
      const rawSrc = liveImg?.currentSrc || imgClone.getAttribute('src') || '';
      if (!rawSrc) return;
      const inlined = await resolveImageToDataUrl(rawSrc, liveImg);
      // Never leave a network image URL in the standalone capture. A remote
      // image that rejects CORS makes the SVG foreignObject canvas tainted,
      // and the later canvas.toDataURL() then fails on both Electron and WebView.
      // Keep successfully embedded data/blob images; otherwise omit only the
      // unavailable image while preserving the invoice text and layout.
      const safeInline = inlined && /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(inlined);
      if (!safeInline) {
        const isRemote = /^https?:\/\//i.test(rawSrc);
        const label = (liveImg?.alt || imgClone.getAttribute('alt') || '').trim();
        throw new Error(
          isRemote
            ? `Invoice image export blocked: ${label ? `"${label}" ` : ''}could not be embedded safely. Check image access/CORS and retry.`
            : 'Invoice image export blocked: an image format could not be embedded safely.'
        );
      }
      imgClone.setAttribute('src', inlined);
      imgClone.removeAttribute('srcset');
      imgClone.removeAttribute('loading');
    })
  );

  // Preserve computed font-family on body in case Tailwind layers rely on CSS vars
  // Cross-origin CSS can introduce remote background images through url(),
  // which also taint the raster canvas even when every <img> was inlined.
  // Preserve same-origin/data/blob assets and neutralize remote CSS URLs.
  const stylesCss = collectActiveStylesCss().replace(
    /url\(\s*(['"]?)(https?:\/\/[^)'"]+)\1\s*\)/gi,
    (match, _quote: string, url: string) => {
      try {
        return typeof window !== 'undefined' && new URL(url, window.location.href).origin === window.location.origin
          ? match
          : 'none';
      } catch {
        return 'none';
      }
    }
  );
  // External stylesheets are intentionally not linked into the capture: their
  // inaccessible rules may load cross-origin images and poison canvas export.
  const externalLinks = '';
  const pageCss = buildPageSizeCss(options.format, options.dir, {
    paperWidthMm: options.paperWidthMm,
    printableWidthMm: options.printableWidthMm,
    marginTopMm: options.marginTopMm,
    marginBottomMm: options.marginBottomMm,
    marginRightMm: options.marginRightMm,
    marginLeftMm: options.marginLeftMm,
    bottomFeedMm: options.bottomFeedMm,
    fontScale: options.fontScale,
    fontSizePx: options.fontSizePx,
    lineHeight: options.lineHeight,
    skipFontScaleMultiply: options.skipFontScaleMultiply,
  });
  const safeTitle = escapeHtmlAttr(options.title || 'TEJARTY STORE');
  const safeLang = escapeHtmlAttr(options.lang || 'ar');
  const origin =
    typeof window !== 'undefined' &&
    /^https?:\/\//i.test(window.location.origin)
      ? window.location.origin
      : '';
  const baseTag = origin ? `<base href="${escapeHtmlAttr(origin)}/" />` : '';

  const html = `<!DOCTYPE html>
<html lang="${safeLang}" dir="${options.dir}" class="light">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="color-scheme" content="light" />
  <title>${safeTitle}</title>
  ${baseTag}
  ${externalLinks}
  <style>${stylesCss}</style>
  <style>${pageCss}</style>
</head>
<body class="bg-white text-slate-900 font-sans antialiased" dir="${options.dir}">
  <div class="tejarty-wysiwyg-page-wrapper" dir="${options.dir}">
    ${clone.outerHTML}
  </div>
</body>
</html>`;

  if (!hasPrintableContent(html)) {
    throw new Error('Captured invoice preview contains no printable content');
  }

  return html;
}

/**
 * Prints a standalone HTML document via a properly-sized off-screen iframe.
 * Avoids ALL classic blank-page bugs:
 * - Uses real page dimensions (never width:0 / height:0 / opacity:0).
 * - Attaches load handler before doc.write/close with a single-shot guard.
 * - Deterministically waits for readyState, fonts, images, and paint frames.
 * - Verifies body contains real printable content before invoking print().
 * - Cleans up on afterprint (with a 60s safety fallback instead of 1.5s).
 */
export async function printStandaloneHtmlOnWebIframe(
  html: string,
  jobName: string,
  options: { format?: UnifiedPrintFormat } = {}
): Promise<DispatchPrintResult> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { ok: false, confirmationLevel: 'failed', error: 'Printing requires a browser/window environment' };
  }
  if (!hasPrintableContent(html)) {
    return { ok: false, confirmationLevel: 'failed', error: 'Printable document is empty' };
  }

  const format: UnifiedPrintFormat = options.format || 'thermal80';
  const frameWidth = format === 'thermal58' ? '58mm' : format === 'thermal80' ? '80mm' : '210mm';
  const frameHeight = format === 'a4' ? '297mm' : '400mm';

  // Clean up any stale print frames from cancelled previous attempts
  document.querySelectorAll('iframe[data-tejarty-active-print="true"]').forEach((el) => el.remove());

  return new Promise<DispatchPrintResult>((resolve) => {
    const iframe = document.createElement('iframe');
    iframe.setAttribute('data-tejarty-active-print', 'true');
    iframe.setAttribute('data-tejarty-print-job', jobName);
    iframe.setAttribute('aria-hidden', 'true');
    iframe.style.position = 'fixed';
    iframe.style.left = '-10000px';
    iframe.style.top = '0';
    iframe.style.width = frameWidth;
    iframe.style.height = frameHeight;
    iframe.style.border = '0';
    iframe.style.opacity = '1';
    iframe.style.background = '#ffffff';
    iframe.style.pointerEvents = 'none';
    document.body.appendChild(iframe);

    let finished = false;
    let printTriggered = false;
    let cleanupTimer: number | null = null;

    const removeFrame = () => {
      if (cleanupTimer !== null) {
        window.clearTimeout(cleanupTimer);
        cleanupTimer = null;
      }
      iframe.remove();
    };

    const finish = (ok: boolean, error?: string, removeImmediately = false) => {
      if (finished) return;
      finished = true;
      if (removeImmediately) {
        removeFrame();
      } else {
        // Keep the iframe alive long enough for OS spooler / preview dialogs that read asynchronously
        cleanupTimer = window.setTimeout(removeFrame, 60000);
      }
      resolve({
        ok,
        confirmationLevel: ok ? 'os_dialog_dispatched' : 'failed',
        error,
      });
    };

    const runPrintWhenReady = async () => {
      if (printTriggered) return;
      printTriggered = true;
      try {
        const win = iframe.contentWindow;
        const doc = win?.document;
        if (!win || !doc || !doc.body) {
          finish(false, 'Unable to access print document frame', true);
          return;
        }

        await waitForElementAssetsReady(doc, { timeoutMs: 2500 });

        const hasBodyText = (doc.body.innerText || doc.body.textContent || '').trim().length > 0;
        const hasBodyImgs = doc.body.querySelectorAll('img').length > 0;
        if (!hasBodyText && !hasBodyImgs) {
          finish(false, 'Print frame rendered empty content', true);
          return;
        }

        win.addEventListener(
          'afterprint',
          () => {
            removeFrame();
            finish(true);
          },
          { once: true }
        );

        win.focus();
        win.print();

        // Fallback resolve for browsers/headless environments where afterprint does not fire
        window.setTimeout(() => {
          finish(true);
        }, 1200);
      } catch (err: any) {
        finish(false, err?.message || String(err), true);
      }
    };

    try {
      const win = iframe.contentWindow;
      const doc = win?.document;
      if (!win || !doc) {
        finish(false, 'Unable to initialize print frame', true);
        return;
      }

      // Attach load handler BEFORE writing content
      iframe.addEventListener(
        'load',
        () => {
          void runPrintWhenReady();
        },
        { once: true }
      );

      doc.open();
      doc.write(html);
      doc.close();

      // Safety trigger in case synchronous doc.write/close completes without dispatching load
      if (doc.readyState === 'complete') {
        void runPrintWhenReady();
      } else {
        window.setTimeout(() => {
          void runPrintWhenReady();
        }, 600);
      }
    } catch (err: any) {
      finish(false, err?.message || String(err), true);
    }
  });
}

/**
 * Rasterizes a standalone invoice document to a JPEG data URL for Android sharing.
 * The source document is laid out in a same-origin iframe and painted through SVG foreignObject.
 */
export async function renderStandaloneHtmlToJpeg(
  html: string,
  options: { printableWidthMm?: number; quality?: number } = {}
): Promise<string> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    throw new Error('Invoice image rendering requires a browser environment');
  }
  if (!hasPrintableContent(html)) throw new Error('Invoice document is empty');
  // The PDF/JPEG route must sanitize the source BEFORE it enters the SVG
  // foreignObject. Previously inlineHtmlImages() ran only in the legacy HTML
  // dispatcher, after PDF generation, so a remote logo/product image could
  // still taint the raster canvas on the primary thermal PDF path.
  const inlinedHtml = await inlineHtmlImages(html);
  const rasterSafeHtml = inlinedHtml
    .replace(/url\(\s*(['"]?)(?:https?:)?\/\/[^)]*?\1\s*\)/gi, 'none')
    .replace(/<link\b[^>]*rel\s*=\s*(['"])stylesheet\1[^>]*>/gi, '')
    .replace(/(<(?:image|use)\b[^>]*(?:href|xlink:href)\s*=\s*)(['"])(?:https?:)?\/\/[^'"]*\2/gi, '$1$2$2');
  // Match the CSS raster frame to the configured printable paper width.
  const widthPx = Math.max(150, Math.min(1600, Math.round((Number(options.printableWidthMm) || 72) * 96 / 25.4)));
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:' + widthPx + 'px;height:1000px;border:0;visibility:hidden;';
  document.body.appendChild(frame);
  try {
    const frameDoc = frame.contentDocument;
    if (!frameDoc) throw new Error('Unable to create invoice rendering document');
    frameDoc.open();
    frameDoc.write(rasterSafeHtml);
    frameDoc.close();
    // Do not rely on URL-string regexes alone: sanitize the parsed DOM after
    // HTML parsing, catching reordered attributes, srcset, SVG href and CSS.
    isolateRasterDocument(frameDoc);
    await waitForElementAssetsReady(frameDoc, { timeoutMs: 5000 });
    const body = frameDoc.body;
    const source = body.querySelector('.tejarty-wysiwyg-sheet') as HTMLElement | null;
    const target = source || body;
    const measuredWidth = Math.max(widthPx, Math.ceil(target.scrollWidth || target.getBoundingClientRect().width || widthPx));
    const measuredHeight = Math.ceil(target.scrollHeight || target.getBoundingClientRect().height);
    if (measuredHeight < 1) throw new Error('Invoice image has no visible height');
    if (measuredHeight > 18000 || measuredWidth * measuredHeight > 18000000) {
      throw new Error('Invoice is too long to share as one image; use print or PDF instead');
    }
    // Build the SVG as a real XML DOM instead of concatenating HTML into an SVG
    // string. Invoice markup contains HTML void tags (img/br/input, etc.) that are
    // legal in HTML but invalidate XML when inserted into foreignObject text; Chromium
    // then fires Image.onerror and the user sees "Unable to rasterize invoice preview".
    const bodyStyle = source ? null : frame.contentWindow?.getComputedStyle(body);
    const carriedBodyStyle = bodyStyle
      ? ';box-sizing:border-box;margin:0;padding:' + bodyStyle.paddingTop + ' ' + bodyStyle.paddingRight + ' ' + bodyStyle.paddingBottom + ' ' + bodyStyle.paddingLeft +
        ';font-size:' + bodyStyle.fontSize + ';line-height:' + bodyStyle.lineHeight + ';direction:' + bodyStyle.direction
      : '';
    const svgNs = 'http://www.w3.org/2000/svg';
    const xhtmlNs = 'http://www.w3.org/1999/xhtml';
    const svgNode = document.createElementNS(svgNs, 'svg');
    svgNode.setAttribute('width', String(measuredWidth));
    svgNode.setAttribute('height', String(measuredHeight));
    svgNode.setAttribute('viewBox', '0 0 ' + measuredWidth + ' ' + measuredHeight);
    const foreignObject = document.createElementNS(svgNs, 'foreignObject');
    foreignObject.setAttribute('x', '0');
    foreignObject.setAttribute('y', '0');
    foreignObject.setAttribute('width', '100%');
    foreignObject.setAttribute('height', '100%');
    const xhtmlRoot = frameDoc.createElementNS(xhtmlNs, 'div');
    xhtmlRoot.setAttribute('class', String(target.className || ''));
    xhtmlRoot.setAttribute('dir', String(target.getAttribute('dir') || 'rtl'));
    xhtmlRoot.setAttribute('style', String(target.getAttribute('style') || '') + carriedBodyStyle + ';width:' + measuredWidth + 'px;min-height:' + measuredHeight + 'px;background:#fff;color:#000;overflow:hidden');
    const styleNode = frameDoc.createElementNS(xhtmlNs, 'style');
    styleNode.textContent = Array.from(frameDoc.querySelectorAll('style')).map((node) => node.textContent || '').join('\n');
    xhtmlRoot.appendChild(styleNode);
    for (const child of Array.from(target.childNodes)) {
      xhtmlRoot.appendChild(document.importNode(child, true));
    }

    // A captured preview sheet gets its font and line height from html/body rules.
    // Rebuild those ancestors, otherwise the raster lays out with default fonts, no
    // longer matches the measured height, and the bottom of the invoice is cut off.
    let rasterRoot: Element = xhtmlRoot;
    for (let ancestor = source?.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const shell = frameDoc.createElementNS(xhtmlNs, ancestor.localName);
      for (const name of ['class', 'dir', 'lang', 'style']) {
        const value = ancestor.getAttribute(name);
        if (value !== null) shell.setAttribute(name, value);
      }
      shell.appendChild(rasterRoot);
      rasterRoot = shell;
    }

    // Final allow-list pass on the exact XHTML subtree that will be embedded in
    // the SVG. Sanitizing the source document alone is insufficient because
    // imported SVG/HTML descendants and CSS resource references can survive
    // serialization differently across Chromium and Android WebView versions.
    const isSafeRasterDataUrl = (value: string) =>
      /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,/i.test(value.trim());
    const sanitizeCssResources = (value: string) =>
      value
        .replace(/@import\s+[^;]+;?/gi, '')
        .replace(/url\s*\(\s*(['"]?)(?!#)[^)]*\)/gi, 'none')
        .replace(/(?:-webkit-)?image-set\s*\([^)]*\)/gi, 'none');
    // Include the XHTML root itself: querySelectorAll('*') only returns descendants,
    // so root-level style/src/href attributes must receive the same resource allow-list.
    [rasterRoot, ...Array.from(rasterRoot.querySelectorAll('*'))].forEach((element) => {
      for (const attribute of Array.from(element.attributes)) {
        const name = attribute.name.toLowerCase();
        const value = attribute.value.trim();
        if (name === 'style') {
          element.setAttribute(attribute.name, sanitizeCssResources(value));
        } else if (name === 'src' || name === 'poster') {
          if (!isSafeRasterDataUrl(value)) element.removeAttribute(attribute.name);
        } else if (name === 'srcset' || name === 'imagesrcset') {
          element.removeAttribute(attribute.name);
        } else if (name === 'href' || name === 'xlink:href') {
          if (!value.startsWith('#') && !isSafeRasterDataUrl(value)) {
            element.removeAttribute(attribute.name);
          }
        } else if (name === 'background' && value && !value.startsWith('#')) {
          element.removeAttribute(attribute.name);
        }
      }
    });
    rasterRoot.querySelectorAll('style').forEach((style) => {
      style.textContent = sanitizeCssResources(style.textContent || '');
    });
    foreignObject.appendChild(rasterRoot);
    svgNode.appendChild(foreignObject);
    const svg = new XMLSerializer().serializeToString(svgNode);
    // Use a data URL so Chromium can rasterize the sanitized foreignObject SVG.
    const svgUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      await new Promise<void>((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error('تعذر تحويل معاينة الفاتورة إلى صورة. تم منع أي موارد خارجية غير آمنة؛ راجع شعار المنشأة أو صور الأصناف ثم أعد المحاولة.'));
        image.src = svgUrl;
      });
      const canvas = document.createElement('canvas');
      // Rasterize up to the thermal head's 576-dot width for sharper text.
      const scale = Math.max(1, Math.min(576 / measuredWidth, Math.sqrt(18000000 / (measuredWidth * measuredHeight))));
      canvas.width = Math.round(measuredWidth * scale);
      canvas.height = Math.round(measuredHeight * scale);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('JPEG canvas is unavailable');
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      let dataUrl: string;
      try {
        dataUrl = canvas.toDataURL('image/jpeg', Math.max(0.65, Math.min(0.95, Number(options.quality) || 0.88)));
      } catch (error) {
        throw new Error('تعذر تصدير صورة الفاتورة لأن عنصرًا بصريًا خارجيًا ما زال يلوث لوحة الرسم. تم عزل روابط الصور والخلفيات قبل التحويل؛ أعد المحاولة بعد تحديث صور الفاتورة. تفاصيل المتصفح: ' + (error instanceof Error ? error.message : String(error)));
      }
      if (!dataUrl.startsWith('data:image/jpeg;base64,')) throw new Error('Invoice JPEG encoding failed');
      return dataUrl.slice('data:image/jpeg;base64,'.length);
    }
  } finally {
    frame.remove();
  }
}

/**
 * Unified cross-platform print dispatcher:
 * - Android Capacitor: NativePrint (Android PrintManager) with exact paper size
 * - Windows Electron: IPC awlad:print-html-document (paintWhenInitiallyHidden + printBackground)
 * - Web / Browser: Properly sized off-screen iframe with deterministic readiness checks
 */


/**
 * Encodes a sanitized invoice JPEG as ESC/POS GS v 0 raster bytes.
 * Arabic shaping and RTL are already rendered by Chromium; the printer receives
 * a monochrome 576-dot bitmap, avoiding printer-codepage limitations.
 */
export async function buildEscPosRasterFromJpeg(
  jpegBase64: string,
  options: { widthDots?: number; threshold?: number; autoCut?: boolean } = {}
): Promise<Uint8Array> {
  if (typeof document === 'undefined') throw new Error('ESC/POS raster encoding requires a browser environment');
  const widthDots = Math.max(384, Math.min(576, Math.floor(options.widthDots || 576)));
  const threshold = Math.max(0, Math.min(255, Math.floor(options.threshold ?? 180)));
  const image = new Image();
  image.decoding = 'sync';
  image.src = 'data:image/jpeg;base64,' + String(jpegBase64 || '').replace(/^data:image\/jpeg;base64,/i, '');
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Unable to decode invoice image for ESC/POS'));
  });
  if (!image.naturalWidth || !image.naturalHeight) throw new Error('Invoice raster image has invalid dimensions');
  const sideSafeDots = 12; // ~1.5mm per side: printers rarely align to the exact dot.
  const drawWidthDots = widthDots - sideSafeDots * 2;
  const heightDots = Math.ceil(image.naturalHeight * drawWidthDots / image.naturalWidth);
  const rowBytes = Math.ceil(widthDots / 8);
  if (heightDots < 1 || heightDots > 65535 || rowBytes * heightDots > 12 * 1024 * 1024) {
    throw new Error('Invoice is too long for one ESC/POS raster job');
  }
  const canvas = document.createElement('canvas');
  canvas.width = widthDots;
  canvas.height = heightDots;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('Unable to initialize ESC/POS raster surface');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, widthDots, heightDots);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, sideSafeDots, 0, drawWidthDots, heightDots);
  const pixels = context.getImageData(0, 0, widthDots, heightDots).data;
  const raster = new Uint8Array(rowBytes * heightDots);
  for (let y = 0; y < heightDots; y++) {
    for (let x = 0; x < widthDots; x++) {
      const p = (y * widthDots + x) * 4;
      const luminance = (pixels[p] * 299 + pixels[p + 1] * 587 + pixels[p + 2] * 114) / 1000;
      if (pixels[p + 3] > 16 && luminance < threshold) {
        raster[y * rowBytes + (x >> 3)] |= 0x80 >> (x & 7);
      }
    }
  }
  const header = new Uint8Array([0x1b, 0x40, 0x1d, 0x76, 0x30, 0x00,
    rowBytes & 0xff, (rowBytes >> 8) & 0xff, heightDots & 0xff, (heightDots >> 8) & 0xff]);
  const trailer = options.autoCut === false
    ? new Uint8Array([0x1b, 0x64, 0x03])
    : new Uint8Array([0x1b, 0x64, 0x03, 0x1d, 0x56, 0x00]);
  const output = new Uint8Array(header.length + raster.length + trailer.length);
  output.set(header, 0);
  output.set(raster, header.length);
  output.set(trailer, header.length + raster.length);
  return output;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + 0x8000)));
  }
  return btoa(binary);
}

/** Creates a valid PDF file embedding the exact Chromium-rendered invoice image. */
export function buildInvoicePdfFromJpeg(jpegBase64: string, pixelWidth: number, pixelHeight: number, paperWidthMm: number): string {
  const clean = String(jpegBase64 || '').replace(/^data:image\/jpeg;base64,/i, '').trim();
  if (!clean || !Number.isFinite(pixelWidth) || !Number.isFinite(pixelHeight) || pixelWidth < 1 || pixelHeight < 1 || pixelWidth * pixelHeight > 18000000) {
    throw new Error('Invalid invoice image dimensions or data');
  }
  const binary = atob(clean);
  const jpeg = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) jpeg[i] = binary.charCodeAt(i);
  const widthPt = Math.max(1, paperWidthMm * 72 / 25.4);
  const heightPt = Math.max(1, pixelHeight * widthPt / pixelWidth);
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [0];
  let length = 0;
  const push = (part: Uint8Array | string) => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part;
    chunks.push(bytes);
    length += bytes.length;
  };
  const object = (id: number, body: string) => {
    offsets[id] = length;
    push(id + ' 0 obj\n' + body + '\nendobj\n');
  };
  push('%PDF-1.4\n%TEJARTY\n');
  object(1, '<< /Type /Catalog /Pages 2 0 R >>');
  object(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + widthPt.toFixed(3) + ' ' + heightPt.toFixed(3) + '] /Resources << /XObject << /Invoice 4 0 R >> >> /Contents 5 0 R >>');
  offsets[4] = length;
  push('4 0 obj\n<< /Type /XObject /Subtype /Image /Width ' + pixelWidth + ' /Height ' + pixelHeight + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>\nstream\n');
  push(jpeg);
  push('\nendstream\nendobj\n');
  // Thermal drivers clip at the head edges, so inset the image on receipt-sized pages.
  const insetPt = paperWidthMm <= 80 ? 2 * 72 / 25.4 : 0;
  const drawScale = (widthPt - insetPt * 2) / widthPt;
  const draw = encoder.encode('q\n' + (widthPt * drawScale).toFixed(3) + ' 0 0 ' + (heightPt * drawScale).toFixed(3) + ' ' + insetPt.toFixed(3) + ' ' + (heightPt * (1 - drawScale)).toFixed(3) + ' cm\n/Invoice Do\nQ\n');
  offsets[5] = length;
  push('5 0 obj\n<< /Length ' + draw.length + ' >>\nstream\n');
  push(draw);
  push('endstream\nendobj\n');
  const xrefOffset = length;
  push('xref\n0 6\n0000000000 65535 f \n');
  for (let id = 1; id <= 5; id++) push(String(offsets[id]).padStart(10, '0') + ' 00000 n \n');
  push('trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xrefOffset + '\n%%EOF');
  const pdf = new Uint8Array(length);
  let cursor = 0;
  for (const chunk of chunks) {
    pdf.set(chunk, cursor);
    cursor += chunk.length;
  }
  let result = '';
  const step = 0x8000;
  for (let i = 0; i < pdf.length; i += step) {
    result += String.fromCharCode(...pdf.subarray(i, Math.min(pdf.length, i + step)));
  }
  return btoa(result);
}

export async function renderStandaloneHtmlToPdf(html: string, options: { printableWidthMm?: number; quality?: number } = {}): Promise<{ base64: string; widthPx: number; heightPx: number; paperWidthMm: number }> {
  const paperWidthMm = Math.max(40, Math.min(210, Number(options.printableWidthMm) || 72));
  const jpegBase64 = await renderStandaloneHtmlToJpeg(html, options);
  const widthPx = Math.max(320, Math.min(1600, Math.round(paperWidthMm * 96 / 25.4)));
  const binary = atob(jpegBase64);
  let width = 0, height = 0;
  if (binary.length > 4 && binary.charCodeAt(0) === 0xff && binary.charCodeAt(1) === 0xd8) {
    let p = 2;
    while (p < binary.length - 9) {
      if (binary.charCodeAt(p++) !== 0xff) continue;
      const marker = binary.charCodeAt(p++); const size = (binary.charCodeAt(p) << 8) | binary.charCodeAt(p + 1);
      if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
        height = (binary.charCodeAt(p + 3) << 8) | binary.charCodeAt(p + 4);
        width = (binary.charCodeAt(p + 5) << 8) | binary.charCodeAt(p + 6); break;
      }
      p += Math.max(2, size);
    }
  }
  if (!width || !height) throw new Error('Unable to read rendered invoice dimensions');
  return { base64: buildInvoicePdfFromJpeg(jpegBase64, width, height, paperWidthMm), widthPx: width, heightPx: height, paperWidthMm };
}

export async function dispatchStandaloneHtmlPrint(params: {
  html: string;
  jobName: string;
  format: UnifiedPrintFormat;
  deviceName?: string;
  silent?: boolean;
  copies?: number;
  printableWidthMm?: number;
  contentHeightMm?: number;
  autoCut?: boolean;
  bottomFeedMm?: number;
}): Promise<DispatchPrintResult> {
  if (!hasPrintableContent(params.html)) {
    return { ok: false, confirmationLevel: 'failed', error: 'Printable document is empty' };
  }

  const copies = Math.max(1, Math.min(20, Math.floor(Number(params.copies || 1))));

  // Preferred Windows path for Xprinter 80mm devices (any port): send a 576-dot
  // monochrome raster directly to the RAW spooler, bypassing PDF/driver scaling.
  const desktopPrintBridge = typeof window !== 'undefined'
    ? (window as any).tejartyDesktop || (window as any).awladDesktop
    : null;
  if (params.format === 'thermal80' && isWindowsDesktopApp() &&
      desktopPrintBridge && typeof desktopPrintBridge.getPrinters === 'function' &&
      typeof desktopPrintBridge.printRawEscPos === 'function') {
    try {
      const printerList = await desktopPrintBridge.getPrinters();
      const availablePrinters = Array.isArray(printerList?.printers) ? printerList.printers : [];
      const normalizePrinterName = (value: unknown) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
      const selectedPrinter = params.deviceName
        ? availablePrinters.find((printer: any) => normalizePrinterName(printer.name) === normalizePrinterName(params.deviceName))
        : availablePrinters.find((printer: any) => printer.isDefault && printer.isXprinter && !printer.isVirtual) ||
          availablePrinters.find((printer: any) => printer.isXprinter && !printer.isVirtual);
      // If the user explicitly selected a printer, never silently downgrade to
      // PDF/driver printing when that exact device is missing or is not a
      // thermal Xprinter. Report the mismatch so the user can correct the selection.
      if (params.deviceName && !selectedPrinter) {
        return { ok: false, confirmationLevel: 'failed', error: `Selected printer "${params.deviceName}" is not currently available. Reconnect it or select an available printer.` };
      }
      if (params.deviceName && selectedPrinter && (!selectedPrinter.isXprinter || selectedPrinter.isVirtual)) {
        return { ok: false, confirmationLevel: 'failed', error: `Selected printer "${selectedPrinter.name}" is not a detected Xprinter; direct 80mm ESC/POS printing was not sent.` };
      }
      // The port name is not checked: RAW spooling works for USB, shared and
      // network queues alike, and port detection can fail on some PCs.
      if (selectedPrinter?.isXprinter && !selectedPrinter.isVirtual) {
        let payload: string;
        // WYSIWYG is the single source of truth. Never fall back to a
        // separately laid-out HTML/driver path: it can silently crop columns
        // or change wrapping compared with the preview. A rasterization error
        // stops the job before any bytes reach the printer.
        // Match the raster width to the WYSIWYG printable width; never exceed the XP-Q805K head.
        const effectivePrintableWidthMm = Math.min(72, Math.max(20, Number(params.printableWidthMm) || 72));
        const effectiveWidthDots = Math.min(576, Math.max(8,
          Math.round(((effectivePrintableWidthMm / 25.4) * 203) / 8) * 8
        ));
        const jpegBase64 = await renderStandaloneHtmlToJpeg(params.html, {
          printableWidthMm: effectivePrintableWidthMm,
          quality: 0.98,
        });
        const rasterBytes = await buildEscPosRasterFromJpeg(jpegBase64, {
          widthDots: effectiveWidthDots,
          autoCut: params.autoCut !== false,
        });
        payload = bytesToBase64(rasterBytes);
        for (let copy = 0; copy < copies; copy++) {
          const rawResult = await desktopPrintBridge.printRawEscPos({
            deviceName: String(selectedPrinter.name),
            bytesBase64: payload,
          });
          if (!rawResult?.ok) {
            return { ok: false, confirmationLevel: 'failed', error: rawResult?.error || 'Xprinter rejected the ESC/POS RAW job' };
          }
        }
        return { ok: true, confirmationLevel: 'raw_usb_sent' };
      }
      // If no matching Xprinter is detected, retain the existing PDF path.
    } catch (error: any) {
      return { ok: false, confirmationLevel: 'failed', error: error?.message || String(error) };
    }
  }
  // Android 80mm USB Xprinter: use the same 576-dot ESC/POS raster path as
  // Windows instead of routing through Android PrintManager/PDF. Permission is
  // requested only as part of the user's explicit print action.
  if (params.format === 'thermal80' && isNativeCapacitor() &&
      Capacitor.getPlatform() === 'android' &&
      Capacitor.isPluginAvailable('NativePrint') &&
      typeof NativePrint.listPrinters === 'function' &&
      typeof NativePrint.printRawEscPos === 'function') {
    try {
      const discovery = await NativePrint.listPrinters();
      const printers = Array.isArray(discovery?.printers) ? discovery.printers : [];
      const normalize = (value: unknown) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
      const selected = params.deviceName
        ? printers.find((printer: any) => normalize(printer.name) === normalize(params.deviceName))
        : printers.find((printer: any) => /xprinter|xp[- ]?q?808|xp[- ]?q?805/i.test(String(printer.displayName || printer.name || '')));
      if (params.deviceName && !selected) {
        return { ok: false, confirmationLevel: 'failed', error: 'الطابعة المحددة غير متصلة عبر USB OTG. وصل الطابعة ثم أعد المحاولة.' };
      }
      if (selected) {
        if (!selected.hasPermission) {
          if (typeof NativePrint.requestUsbPermission !== 'function') {
            return { ok: false, confirmationLevel: 'failed', error: 'إذن USB للطابعة غير متاح في هذا الإصدار من التطبيق.' };
          }
          const permission = await NativePrint.requestUsbPermission({ deviceName: String(selected.name) });
          if (!permission?.granted) {
            return { ok: false, confirmationLevel: 'failed', error: permission?.error || 'لم يتم منح إذن USB للطابعة.' };
          }
        }
        // Match the raster width to the WYSIWYG printable width; never exceed the XP-Q805K head.
        const effectivePrintableWidthMm = Math.min(72, Math.max(20, Number(params.printableWidthMm) || 72));
        const effectiveWidthDots = Math.min(576, Math.max(8,
          Math.round(((effectivePrintableWidthMm / 25.4) * 203) / 8) * 8
        ));
        const jpegBase64 = await renderStandaloneHtmlToJpeg(params.html, {
          printableWidthMm: effectivePrintableWidthMm,
          quality: 0.98,
        });
        const rasterBytes = await buildEscPosRasterFromJpeg(jpegBase64, {
          widthDots: effectiveWidthDots,
          autoCut: params.autoCut !== false,
        });
        const payload = bytesToBase64(rasterBytes);
        for (let copy = 0; copy < copies; copy++) {
          const rawResult = await NativePrint.printRawEscPos({
            deviceName: String(selected.name),
            bytesBase64: payload,
          });
          if (!rawResult?.ok) {
            return { ok: false, confirmationLevel: 'failed', error: rawResult?.error || 'فشل إرسال بيانات ESC/POS إلى الطابعة.' };
          }
        }
        return { ok: true, confirmationLevel: 'raw_usb_sent' };
      }
      // No USB printer attached: retain the Android PDF/PrintManager route.
    } catch (error: any) {
      return { ok: false, confirmationLevel: 'failed', error: error?.message || String(error) };
    }
  }

  // Thermal receipts use the exact measured roll height in a single-page PDF.
  // A4 remains on the native HTML print path until paginated PDF generation is
  // available; sending one very tall PDF page to an A4 driver can scale or clip it.
  if (params.format !== 'a4') {
    const pdfPaperWidth = Math.max(40, Number(params.printableWidthMm) || (params.format === 'thermal58' ? 48 : 72));
    const pdfDocument = await renderStandaloneHtmlToPdf(params.html, { printableWidthMm: pdfPaperWidth, quality: 0.94 });
    const pdfHeightMm = Math.max(80, Math.min(3000, Math.ceil(pdfDocument.heightPx / pdfDocument.widthPx * pdfPaperWidth)));
    // PDF is the primary print payload on supported native platforms; HTML remains a compatibility fallback.
    if (isNativeCapacitor() && Capacitor.isPluginAvailable('NativePrint') && NativePrint.printPdfDocument) {
      const pdfResult = await NativePrint.printPdfDocument({ pdfBase64: pdfDocument.base64, jobName: params.jobName, format: params.format, copies, contentHeightMm: pdfHeightMm });
      if (pdfResult?.ok) return { ok: true, confirmationLevel: 'os_dialog_dispatched' };
      return { ok: false, confirmationLevel: 'failed', error: pdfResult?.error || 'Android PDF print failed' };
    }
    const pdfDesktopBridge = typeof window !== 'undefined' ? (window as any).tejartyDesktop || (window as any).awladDesktop : null;
    if (pdfDesktopBridge && typeof pdfDesktopBridge.printPdfDocument === 'function') {
      const pdfResult = await pdfDesktopBridge.printPdfDocument({ pdfBase64: pdfDocument.base64, jobName: params.jobName, format: params.format, deviceName: params.deviceName, silent: Boolean(params.silent), copies, contentHeightMm: pdfHeightMm, pageWidthMm: pdfPaperWidth });
      if (pdfResult?.ok) return { ok: true, confirmationLevel: 'spooler_accepted' };
      return { ok: false, confirmationLevel: 'failed', error: pdfResult?.error || 'Windows PDF print failed' };
    }
  }
  // Inline logo and same-origin images for legacy HTML-only runtimes.
  // Inline logo and same-origin images so Electron temp HTML and Android WebView never drop them
  const readyHtml = await inlineHtmlImages(params.html);

  if (isNativeCapacitor()) {
    try {
      if (Capacitor.isPluginAvailable('NativePrint')) {
        const res = await NativePrint.printHtmlDocument({
          html: readyHtml,
          jobName: params.jobName,
          format: params.format,
          copies,
          printableWidthMm: params.printableWidthMm,
          contentHeightMm: params.contentHeightMm,
          autoCut: params.autoCut,
        });
        if (res && res.ok) {
          return { ok: true, confirmationLevel: 'os_dialog_dispatched' };
        }
        return {
          ok: false,
          confirmationLevel: 'failed',
          error: res?.error || 'Android PrintManager failed',
        };
      }
    } catch (err: any) {
      return { ok: false, confirmationLevel: 'failed', error: err?.message || String(err) };
    }

    try {
      const jpegBase64 = await renderStandaloneHtmlToJpeg(readyHtml, {
        printableWidthMm: params.printableWidthMm,
      });
      const shared = await saveAndShareDocument({
        filename: params.jobName.replace(/[^a-zA-Z0-9_-]+/g, '_') + '_' + Date.now() + '.jpg',
        content: jpegBase64,
        mimeType: 'image/jpeg',
        title: params.jobName,
        isBase64: true,
      });
      if (!shared.ok) throw new Error(shared.error || 'تعذرت مشاركة صورة الفاتورة');
      return { ok: true, confirmationLevel: 'share_sheet_opened', usedFallback: true };

    } catch (err: any) {
      return { ok: false, confirmationLevel: 'failed', error: err?.message || String(err) };
    }
  }

  const desktopBridge =
    typeof window !== 'undefined'
      ? (window as any).tejartyDesktop || (window as any).awladDesktop
      : null;

  if (isWindowsDesktopApp() || (desktopBridge && typeof desktopBridge.printHtmlDocument === 'function')) {
    if (desktopBridge && typeof desktopBridge.printHtmlDocument === 'function') {
      try {
        const res = await desktopBridge.printHtmlDocument({
          html: readyHtml,
          jobName: params.jobName,
          format: params.format,
          deviceName: params.deviceName || undefined,
          silent: Boolean(params.silent),
          copies,
          printableWidthMm: params.printableWidthMm,
          contentHeightMm: params.contentHeightMm,
          autoCut: params.autoCut,
          bottomFeedMm: params.bottomFeedMm,
        });
        if (res && res.ok) {
          return { ok: true, confirmationLevel: 'spooler_accepted' };
        }
        return {
          ok: false,
          confirmationLevel: 'failed',
          error: res?.error || 'Electron print job failed',
        };
      } catch (err: any) {
        return { ok: false, confirmationLevel: 'failed', error: err?.message || String(err) };
      }
    }
  }

  return printStandaloneHtmlOnWebIframe(readyHtml, params.jobName, { format: params.format });
}
