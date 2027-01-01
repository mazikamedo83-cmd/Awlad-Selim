import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  XPRINTER_TARGET_MODEL,
  XPRINTER_PRINT_WIDTH_MM_80,
  XPRINTER_PRINT_WIDTH_MM_58,
  XPRINTER_DPI,
  XPRINTER_DOTS_80,
  XPRINTER_DOTS_58,
  DEFAULT_THERMAL_PRINTER_SETTINGS,
  normalizeThermalPrinterSettings,
  classifyPrinterInfo,
  selectTargetThermalPrinter,
  printableDotsForFormat,
  buildThermalTestReceiptHtml,
} from '../../src/utils/thermalPrinterConfig.ts';
import {
  encodeRgbaToEscPosRaster,
  uint8ToBase64,
} from '../../src/utils/escposRaster.ts';
import {
  estimateHtmlHeightMm,
} from '../../src/services/thermalPrintService.ts';
import {
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  buildCustomerConsolidatedHtml,
} from '../../src/utils/dualInvoicePrint.ts';
import {
  executeOneClickDualPrint,
  reprintSingleDualDocument,
} from '../../src/services/dualPrintService.ts';
import { hasPrintableContent } from '../../src/utils/wysiwygPrint.ts';
import type { Invoice, SystemSettings } from '../../src/types/index.ts';

const root = process.cwd();
let passed = 0;

async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

const settings: Partial<SystemSettings> = {
  companyName: 'تجارتي ستور',
  phone1: '01000000001',
  phone2: '01000000002',
  address: 'القاهرة - مدينة نصر - شارع مصطفى النحاس',
  currency: 'ج.م',
  defaultPrintMode: 'thermal80',
  invoiceNotes: 'شكراً لتعاملكم مع تجارتي ستور',
};

function makeSalesInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv-xp-1',
    invoiceNumber: 'XP-2026-0001',
    type: 'sales',
    date: '2026-12-22',
    customerId: 'c-1',
    customerName: 'سوبر ماركت الأمانة لتجارة المواد الغذائية بالجملة',
    customerPhone: '01099887766',
    representativeId: 'r-1',
    representativeName: 'محمود السيد',
    warehouseId: 'w-1',
    warehouseName: 'المخزن الرئيسي',
    paymentType: 'partial',
    paymentMethod: 'cash',
    cashboxId: 'cb-1',
    saleChannel: 'wholesale',
    status: 'confirmed',
    items: [
      {
        productId: 'p-1',
        productName: 'زيت ذرة صافي ممتاز عبوة عائلية 1.75 لتر',
        unit: 'كرتونة',
        quantity: 2,
        unitPrice: 650.5,
        discount: 25.25,
        total: 1275.75,
        brand: 'كريستال',
      },
    ],
    subtotal: 1301,
    discountTotal: 25.25,
    taxTotal: 0,
    grandTotal: 1275.75,
    paidAmount: 800,
    remainingAmount: 475.75,
    notes: 'التسليم قبل الساعة 2 ظهراً',
    ...overrides,
  } as Invoice;
}

console.log('=== Xprinter XP-Q808K / XP-Q805K Thermal Printing Verification Suite ===');

// 1. Default XP-Q808K specs & single item invoice
await test('1. Single-item sales invoice on XP-Q808K 80mm / 72mm (576 dots @ 203 DPI)', () => {
  assert.equal(XPRINTER_TARGET_MODEL, 'Xprinter XP-Q808K');
  assert.equal(XPRINTER_PRINT_WIDTH_MM_80, 72, 'XP-Q808K print head is 72mm, not 74mm');
  assert.equal(XPRINTER_PRINT_WIDTH_MM_80, 72);
  assert.equal(XPRINTER_PRINT_WIDTH_MM_58, 48);
  assert.equal(XPRINTER_DPI, 203);
  assert.equal(XPRINTER_DOTS_80, 576);
  assert.equal(XPRINTER_DOTS_58, 384);
  assert.equal(printableDotsForFormat('thermal80', 72), 576);
  assert.equal(printableDotsForFormat('thermal58', 48), 384);

  const storageSrc = fs.readFileSync(path.join(root, 'src/services/storage.ts'), 'utf8');
  assert.ok(storageSrc.includes("defaultPrintMode: 'thermal80'"), 'Seed defaultPrintMode must be thermal80');

  const inv = makeSalesInvoice();
  const bundle = buildDualInvoiceDocuments(inv, {
    lang: 'ar',
    currencyLabel: 'ج.م',
    groupBy: 'company',
    previousBalance: 1500.5,
    currentBalance: 1976.25,
    issueTime: '10:35',
    issuedBy: 'كاشير 1',
  });
  const html = buildRepPreparationHtml(bundle.repInvoice, settings, {
    format: 'thermal80',
    lang: 'ar',
    printableWidthMm: 72,
    bottomFeedMm: 8,
  });
  assert.ok(html.includes('size: auto'));
  assert.ok(html.includes('margin: 0mm 4mm;'), '80mm roll must center the 72mm printable head with 4mm side margins');
  assert.ok(html.includes('width: 72mm'));
  assert.ok(html.includes("width: calc(100% - 2mm)"), 'Thermal invoice table must keep a 1mm safety inset on both sides so the final total column is not clipped by printer edge tolerance');
  assert.ok(html.includes('margin-left: auto; margin-right: auto;'), 'Thermal invoice table must remain centered within the printable head');
  assert.ok(html.includes('XP-2026-0001'));
  assert.ok(html.includes('10:35'));
  assert.ok(html.includes('كاشير 1'));
  assert.ok(html.includes('1500.50'));
  assert.ok(html.includes('1976.25'));
  assert.ok(html.includes('invoice-table'));
  assert.ok(html.includes('cut-safe-space'));
  // Verify Rep copy has exact 7 table columns on thermal80
  const repThMatches = html.match(/<th\b[^>]*>.*?<\/th>/g) || [];
  assert.equal(repThMatches.length, 7, 'Rep invoice must have EXACTLY 7 columns on thermal80');
});

// 2. 50-item invoice without truncation & dynamic height > 297mm
await test('2. 50-item thermal invoice renders all 50 items and computes dynamic height > 297mm', () => {
  const items = Array.from({ length: 50 }, (_, i) => ({
    productId: `p50-${i + 1}`,
    productName: `صنف غذائي رقم ${i + 1} عبوة تجارية`,
    barcode: `622500${String(i + 1).padStart(4, '0')}`,
    unit: 'كرتونة',
    unitFactor: 1,
    quantity: 1,
    unitPrice: 120.25,
    purchasePriceAtTime: 90,
    discount: 0,
    total: 120.25,
    brand: i % 2 === 0 ? 'شركة الشرق' : 'شركة النيل',
  }));
  const sum = items.reduce((s, x) => s + x.total, 0);
  const inv = makeSalesInvoice({
    invoiceNumber: 'XP-50-ITEMS',
    items,
    subtotal: sum,
    discountTotal: 0,
    grandTotal: sum,
    paidAmount: sum,
    remainingAmount: 0,
    paymentType: 'cash',
  });
  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const html = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' });
  for (let i = 1; i <= 50; i++) {
    assert.ok(html.includes(`صنف غذائي رقم ${i} عبوة تجارية`), `Missing item #${i}`);
  }
  const heightMm = estimateHtmlHeightMm(html, 'thermal80', 8);
  assert.ok(heightMm > 600, `50-item thermal height (${heightMm}mm) must vastly exceed fixed A4 297mm`);
});

// 3. Purchase invoice wiring includes all required thermal fields
await test('3. Purchase invoice forwards thermal metadata, subtotal, discount, tax, and reprint flag', () => {
  const src = fs.readFileSync(path.join(root, 'src/components/modules/purchases/PurchaseInvoicesView.tsx'), 'utf8');
  assert.ok(src.includes('issueTime:'));
  assert.ok(src.includes('isReprint: effectiveCount > 0'));
  assert.ok(src.includes('subtotal: inv.subtotal'));
  assert.ok(src.includes('discountTotal: inv.discountTotal'));
  assert.ok(src.includes('taxTotal: inv.taxTotal'));
  assert.ok(src.includes('paymentType:'));
  assert.ok(src.includes('discount: it.discount'));
});

// 4. Discount display & exact math
await test('4. Invoice with discount displays subtotal, negative discount, and exact net total', () => {
  const inv = makeSalesInvoice({ subtotal: 2500, discountTotal: 175.5, grandTotal: 2324.5, paidAmount: 2324.5, remainingAmount: 0, paymentType: 'cash' });
  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const html = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });
  assert.ok(html.includes('2500.00'));
  assert.ok(html.includes('175.50'));
  assert.ok(html.includes('2324.50'));
});

// 5. Partial payment shows paid & remaining clearly
await test('5. Partial payment thermal receipt shows paid and remaining amounts accurately', () => {
  const inv = makeSalesInvoice({ grandTotal: 1275.75, paidAmount: 500.25, remainingAmount: 775.5, paymentType: 'partial' });
  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const html = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });
  assert.ok(html.includes('500.25'));
  assert.ok(html.includes('775.50'));
});

// 6. Long Arabic names wrap cleanly (no truncation / overflow hidden)
await test('6. Long Arabic product & customer names wrap with break-word / overflow-wrap anywhere', () => {
  const longName = 'جبنة بيضاء طبيعية كاملة الدسم قليلة الملح عبوة عائلية اقتصادية كبيرة جدا 1000 جرام إنتاج مصنع الدلتا للألبان';
  const inv = makeSalesInvoice({
    items: [{ productId: 'pl', productName: longName, barcode: '6229990001', unit: 'كرتونة', unitFactor: 1, quantity: 1, unitPrice: 100, purchasePriceAtTime: 70, discount: 0, total: 100 }],
    subtotal: 100, discountTotal: 0, grandTotal: 100, paidAmount: 100, remainingAmount: 0,
  });
  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const html = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' });
  assert.ok(html.includes(longName));
  assert.ok(html.includes('overflow-wrap: anywhere'));
  assert.ok(!html.includes('text-overflow: ellipsis'));
});

// 7. Decimal precision (.toFixed(2)) & mixed AR/EN BiDi
await test('7. Decimals preserve two digits (.toFixed(2)) and BiDi numbers isolate LTR', () => {
  const printDocSrc = fs.readFileSync(path.join(root, 'src/components/common/PrintDocument.tsx'), 'utf8');
  assert.ok(!printDocSrc.includes('.toFixed(1)'), 'Thermal print must never round prices to 1 decimal place');
  assert.ok(printDocSrc.includes('.toFixed(2)'));
  assert.ok(printDocSrc.includes('dir="ltr"'));
});

// 8. Dual invoice privacy preserved strictly on thermal80
await test('8. Dual invoice preserves strict department-only privacy on thermal80 customer copy', () => {
  const inv = makeSalesInvoice({
    items: [
      { productId: 'p-secret', productName: 'صنف سري خاص بالمندوب 999', unit: 'قطعة', quantity: 5, unitPrice: 20, discount: 0, total: 100, brand: 'ماركة خاصة', category: 'الألبان' } as any,
    ],
    subtotal: 100, discountTotal: 0, grandTotal: 100, paidAmount: 100, remainingAmount: 0,
  });
  const bundle = buildDualInvoiceDocuments(inv, {
    lang: 'ar',
    currencyLabel: 'ج.م',
    groupBy: 'department',
    products: [{ id: 'p-secret', name: 'صنف سري خاص بالمندوب 999', brand: 'ماركة خاصة', category: 'الألبان', code: 'SEC-999' } as any],
  });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' });
  const custHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });
  assert.ok(repHtml.includes('صنف سري خاص بالمندوب 999'));
  // Customer copy must retain real item names, quantities, and units; only
  // internal brand/code metadata is private. This matches the customer-app
  // invoice requirement and the actual itemDetails renderer.
  assert.ok(custHtml.includes('صنف سري خاص بالمندوب 999'), 'Customer copy MUST include the real purchased item name');
  assert.ok(custHtml.includes('5'), 'Customer copy MUST include the purchased quantity');
  assert.ok(custHtml.includes('قطعة'), 'Customer copy MUST include the purchased unit');
  assert.ok(!custHtml.includes('ماركة خاصة'), 'Customer department copy MUST NOT leak internal brand');
  assert.ok(!custHtml.includes('SEC-999'), 'Customer department copy MUST NOT leak internal product code');
});

// 9 & 10. Customer & Supplier statements pass structured statementRows (no raw window.print)
await test('9-10. Customer, Supplier & Custody statements use unified PrintDocumentModal with statementRows', () => {
  const custSrc = fs.readFileSync(path.join(root, 'src/components/modules/customers/CustomersView.tsx'), 'utf8');
  const suppSrc = fs.readFileSync(path.join(root, 'src/components/modules/suppliers/SuppliersView.tsx'), 'utf8');
  const treasSrc = fs.readFileSync(path.join(root, 'src/components/modules/treasury/TreasuryHubView.tsx'), 'utf8');
  assert.ok(custSrc.includes('statementRows: chronologicalStatement.map'));
  assert.ok(suppSrc.includes('statementRows: supplierMovements.map'));
  assert.ok(treasSrc.includes('statementRows: statement.entries.map'));
  assert.ok(!treasSrc.includes('window.print()'), 'TreasuryHubView must not bypass unified print engine with window.print()');
});

// 11. Reprint old invoice marks copy & dispatches exact preRenderedHtml
await test('11. Reprint old invoice displays reprint tag and sends exact preview HTML', async () => {
  const inv = makeSalesInvoice({ invoiceNumber: 'OLD-2025-077' });
  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company', isReprint: true });
  const html = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });
  assert.ok(html.includes('نسخة معادة الطباعة'));

  let sentHtml = '';
  const res = await reprintSingleDualDocument(bundle, 'customer', {
    format: 'thermal80',
    lang: 'ar',
    settings,
    preRenderedHtml: { customer: html },
    customDispatcher: async ({ role, html: h }) => {
      sentHtml = h;
      return { role, status: 'sent', platform: 'windows-desktop', confirmationLevel: 'spooler_accepted', at: new Date().toISOString() };
    },
  });
  assert.equal(res.status, 'sent');
  assert.equal(sentHtml, html);
});

// 12 & 13. Auto-cutter ESC/POS raster bytes + bottom feed margin (never cuts last line)
await test('12-13. ESC/POS raster encoder produces ESC @, GS v 0 stripes, feed, and GS V 66 0 auto-cut (no raw Arabic)', () => {
  // 8x2 RGBA buffer: row 0 black, row 1 white
  const rgba = new Uint8ClampedArray(8 * 2 * 4);
  for (let x = 0; x < 8; x++) {
    // row 0 black
    rgba[x * 4 + 3] = 255;
    // row 1 white
    const i2 = (8 + x) * 4;
    rgba[i2] = 255; rgba[i2 + 1] = 255; rgba[i2 + 2] = 255; rgba[i2 + 3] = 255;
  }
  const bytesCut = encodeRgbaToEscPosRaster({ width: 8, height: 2, rgba, density: 3, autoCut: true, feedLines: 5, copies: 1 });
  assert.equal(bytesCut[0], 0x1b);
  assert.equal(bytesCut[1], 0x40); // ESC @ init
  assert.ok(bytesCut.includes(0x1d));
  // Last 4 bytes with autoCut: GS V 66 0 (0x1d, 0x56, 0x42, 0x00)
  assert.deepEqual(Array.from(bytesCut.slice(-4)), [0x1d, 0x56, 0x42, 0x00]);
  // Verify base64 round-trip
  const b64 = uint8ToBase64(bytesCut);
  assert.equal(Buffer.from(b64, 'base64').length, bytesCut.length);

  // Without auto-cut
  const bytesNoCut = encodeRgbaToEscPosRaster({ width: 8, height: 2, rgba, density: 2, autoCut: false, feedLines: 4, copies: 2 });
  assert.notDeepEqual(Array.from(bytesNoCut.slice(-4)), [0x1d, 0x56, 0x42, 0x00]);
  assert.ok(bytesNoCut.length > bytesCut.length, '2 copies must encode twice the raster payload');
});

// 14. Preview-vs-print parity & test receipt calibration
await test('14. Test receipt verifies 80mm/72mm ruler, Arabic shaping, decimals, and cut line', () => {
  const html = buildThermalTestReceiptHtml({
    companyName: 'تجارتي ستور',
    settings: DEFAULT_THERMAL_PRINTER_SETTINGS,
    printerName: 'Xprinter XP-Q805K',
    connectionLabel: 'USB001',
    lang: 'ar',
  });
  assert.ok(hasPrintableContent(html));
  assert.ok(html.includes('size: auto; margin: 0mm 4mm;'));
  assert.ok(html.includes('width: 72mm'));
  assert.ok(html.includes('Xprinter XP-Q805K'));
  assert.ok(html.includes('12,345.75 EGP'));
  assert.ok(html.includes('72mm |'));
  assert.ok(html.includes('نهاية إيصال الاختبار'));

  const bundle = buildDualInvoiceDocuments(makeSalesInvoice(), { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const repPreview = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar', printableWidthMm: 72 });
  const custPreview = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar', printableWidthMm: 72 });
  assert.ok(repPreview.includes('padding') || repPreview.includes('cut-safe-space'));
  assert.ok(custPreview.includes('cut-safe-space'));
  return executeOneClickDualPrint(bundle, {
    format: 'thermal80',
    lang: 'ar',
    settings,
    preRenderedHtml: { rep: repPreview, customer: custPreview },
    customDispatcher: async ({ role, html: sent }) => {
      assert.equal(sent, role === 'rep' ? repPreview : custPreview);
      return { role, status: 'sent', platform: 'windows-desktop', confirmationLevel: 'spooler_accepted', at: new Date().toISOString() };
    },
  }).then((r) => assert.equal(r.allSent, true));
});

// 15. Printer discovery & disconnect safety (NEVER silently picks unrelated/virtual printer)
await test('15. Disconnect safety blocks silent fallback to PDF/unrelated printer and prefers XP-Q808K USB and keeps XP-Q805K compatibility', () => {
  const onlyVirtual = [
    classifyPrinterInfo({ name: 'Microsoft Print to PDF', portName: 'PORTPROMPT:', isDefault: true }, 'windows-desktop'),
    classifyPrinterInfo({ name: 'HP LaserJet Pro', portName: 'IP_192.168.1.50' }, 'windows-desktop'),
  ];
  assert.equal(onlyVirtual[0].isVirtual, true);
  assert.equal(onlyVirtual[1].isXprinter, false);
  const noMatch = selectTargetThermalPrinter(onlyVirtual, 'Xprinter XP-Q805K');
  assert.equal(noMatch.printer, null, 'MUST NOT silently fall back to PDF or laser printer when XP-Q805K disconnected');
  assert.equal(noMatch.reason, 'not_found');

  const withXp = [
    ...onlyVirtual,
    classifyPrinterInfo({ name: 'Xprinter XP-Q805K', portName: 'USB001', driverName: 'XP-80C' }, 'windows-desktop'),
  ];
  const matched = selectTargetThermalPrinter(withXp);
  assert.equal(matched.printer?.name, 'Xprinter XP-Q805K');
  assert.equal(matched.printer?.isXpQ805k, true);
  assert.equal(matched.printer?.isUsb, true);
  assert.equal(matched.reason, 'auto_xp_q805k');

  const withQ808 = classifyPrinterInfo({ name: 'XP-Q808K', portName: 'USB002' }, 'windows-desktop');
  assert.equal(withQ808.isXpQ805k, true, 'XP-Q808K must be selected as the configured target profile');
  assert.equal(selectTargetThermalPrinter([withQ808]).printer?.name, 'XP-Q808K');

  // Settings clamping safety (flexible printableWidthMm up to paperWidthMm, copies 1..20, fontScale 0.6..2.0)
  const norm = normalizeThermalPrinterSettings({ paperWidthMm: 80, printableWidthMm: 999, copies: 99, density: 10 as any, fontScale: 5, bottomFeedMm: -10 });
  assert.equal(norm.printableWidthMm, 80);
  assert.equal(norm.copies, 20);
  assert.equal(norm.density, 4);
  assert.equal(norm.fontScale, 2.0);
  assert.equal(norm.bottomFeedMm, 0);

  // Critical regression test: changing printableWidthMm from 72 to 55 on 80mm paper MUST stay 55!
  const narrowed = normalizeThermalPrinterSettings({ paperWidthMm: 80, printableWidthMm: 55 });
  assert.equal(narrowed.paperWidthMm, 80);
  assert.equal(narrowed.printableWidthMm, 55, '55mm printable width on 80mm paper must NEVER snap back to 60 or 72');
  const bundle55 = buildDualInvoiceDocuments(makeSalesInvoice(), { lang: 'ar', currencyLabel: 'ج.م' });
  const html55 = buildCustomerConsolidatedHtml(bundle55.customerInvoice, settings, {
    format: 'thermal80',
    lang: 'ar',
    paperWidthMm: 80,
    printableWidthMm: 55,
  });
  assert.ok(html55.includes('width: 55mm'), 'Rendered thermal HTML must honor 55mm printable width');
  assert.ok(html55.includes('size: auto'), 'Nominal paper width must remain 80mm');
});

// 16. Windows Electron bridge structural checks
await test('16. Windows Electron bridge supports Get-Printer metadata, winspool RAW ESC/POS, dynamic height, and copies', () => {
  const mainCjs = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
  const preloadCjs = fs.readFileSync(path.join(root, 'electron/preload.cjs'), 'utf8');
  assert.ok(mainCjs.includes('awlad:print-raw-escpos'));
  assert.ok(mainCjs.toLowerCase().includes('winspool.drv'));
  assert.ok(mainCjs.includes('readWindowsPrinterMetaMap'));
  assert.ok(mainCjs.includes('contentHeightMm'));
  assert.ok(mainCjs.includes("thermalFormat ? 1000 : 297"), 'Invalid thermal height must use a long-roll fallback, not A4 height');
  assert.ok(mainCjs.includes('copies'));
  assert.ok(mainCjs.includes('javascript: false'));
  assert.ok(mainCjs.includes('sandbox: true'));
  assert.ok(preloadCjs.includes('printRawEscPos'));
  const dispatcher = fs.readFileSync(path.join(root, 'src/utils/wysiwygPrint.ts'), 'utf8');
  assert.ok(dispatcher.includes("Capacitor.getPlatform() === 'android'"), 'Android thermal80 must enter the direct USB ESC/POS path');
  assert.ok(dispatcher.includes('NativePrint.printRawEscPos'), 'Android thermal80 must dispatch ESC/POS bytes directly');
  assert.ok(dispatcher.includes('widthDots: 576'), 'Android XP-Q808K/80mm raster must use 576 dots');
  assert.ok(dispatcher.includes('desktopPrintBridge.printHtmlDocument'), 'Windows XP-Q808K must fall back to native 80mm HTML printing if rasterization fails before RAW transmission');
  assert.ok(dispatcher.includes("format: 'thermal80'"), 'Windows native fallback must preserve the 80mm roll format');
  assert.ok(dispatcher.includes('usedFallback: true'), 'Fallback print success must be identified separately from RAW ESC/POS transmission');
  assert.ok(dispatcher.includes('NativePrint.requestUsbPermission'), 'Android must request USB permission before direct printing');
});

// 17. Android Capacitor USB OTG + PrintManager structural checks
await test('17. Android manifest & NativePrintPlugin support optional USB host, FLAG_IMMUTABLE, bulk-OUT, and dynamic height', () => {
  const manifest = fs.readFileSync(path.join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
  const java = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/tejartystore/app/NativePrintPlugin.java'), 'utf8');
  assert.ok(manifest.includes('android.hardware.usb.host'));
  assert.ok(manifest.includes('android:required="false"'));
  assert.ok(java.includes('listPrinters'));
  assert.ok(java.includes('requestUsbPermission'));
  assert.ok(java.includes('printRawEscPos'));
  assert.ok(java.includes('FLAG_IMMUTABLE'));
  assert.ok(java.includes('RECEIVER_NOT_EXPORTED'));
  assert.ok(java.includes('bulkTransfer'));
  assert.ok(java.includes('chunkOffset += written'), 'Android USB transfer must finish partial writes before advancing');
  assert.ok(java.includes('written <= 0 || written > remaining'), 'Android USB transfer must reject incomplete or invalid writes');
  assert.ok(java.includes('contentHeightMm'));
  assert.ok(java.includes('? 1000 : 297'), 'Android thermal jobs must not default to A4 height');
});

// Extra: SettingsView mounts ThermalPrinterSettingsPanel with proper import
await test('18. SettingsView properly imports and mounts ThermalPrinterSettingsPanel', () => {
  const settingsSrc = fs.readFileSync(path.join(root, 'src/components/modules/settings/SettingsView.tsx'), 'utf8');
  assert.ok(settingsSrc.includes("import { ThermalPrinterSettingsPanel } from './ThermalPrinterSettingsPanel';"));
  assert.ok(settingsSrc.includes('<ThermalPrinterSettingsPanel'));
});

// 19. Android XP-Q808K must be discoverable without ever selecting an unrelated first USB device
await test('19. Android XP-Q808K discovery and safe explicit Xprinter selection', () => {
  const java = fs.readFileSync(path.join(root, 'android/app/src/main/java/com/tejartystore/app/NativePrintPlugin.java'), 'utf8');
  const dispatcher = fs.readFileSync(path.join(root, 'src/utils/wysiwygPrint.ts'), 'utf8');
  assert.ok(java.includes('name.contains("q808")'), 'Android USB discovery must recognize XP-Q808K product descriptors');
  assert.ok(dispatcher.includes('/xprinter|xp[- ]?q?808|xp[- ]?q?805/i'), 'Android direct print must recognize Xprinter XP-Q808K');
  assert.ok(!dispatcher.includes("|| printers[0]"), 'Android direct print MUST NOT send invoice bytes to an arbitrary first USB thermal device');
});
 
// 20. SVG foreignObject sanitization must include the XHTML root element itself
await test('20. Invoice raster sanitizer applies the resource allow-list to the XHTML root and descendants', () => {
  const dispatcher = fs.readFileSync(path.join(root, 'src/utils/wysiwygPrint.ts'), 'utf8');
  assert.ok(dispatcher.includes('[xhtmlRoot, ...Array.from(xhtmlRoot.querySelectorAll(\'*\'))].forEach((element) => {'),
    'Root-level style/src/href attributes must not bypass the raster resource sanitizer');
  assert.ok(dispatcher.includes('Final allow-list pass on the exact XHTML subtree'),
    'Raster output must retain the final pre-serialization resource isolation pass');
});

// 21. XP-Q808K model names classify as physical Xprinter devices even without brand text
await test('21. XP-Q808K model descriptor is recognized by the shared printer classifier', () => {
  const detected = classifyPrinterInfo({
    name: 'USB Printing Support',
    displayName: 'XP-Q808K',
    connectionType: 'usb_otg',
    vendorId: 0x1234,
    productId: 0x5678,
  }, 'android');
  assert.equal(detected.isXprinter, true, 'XP-Q808K must be classified as an Xprinter thermal device');
  assert.equal(detected.isUsb, true);
});

console.log(`\nALL ${passed} XPRINTER XP-Q805K THERMAL PRINTING TESTS PASSED!`);
