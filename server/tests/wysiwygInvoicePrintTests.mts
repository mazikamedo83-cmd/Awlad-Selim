import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  buildCustomerConsolidatedHtml,
} from '../../src/utils/dualInvoicePrint.ts';
import {
  executeOneClickDualPrint,
  reprintSingleDualDocument,
} from '../../src/services/dualPrintService.ts';
import {
  hasPrintableContent,
} from '../../src/utils/wysiwygPrint.ts';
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
  address: 'القاهرة - مدينة نصر',
  currency: 'ج.م',
  invoiceNotes: 'شكراً لتعاملكم مع تجارتي ستور',
  extraSettings: {
    invoiceTemplate: {
      showLogo: true,
      showPreviousBalance: true,
      showRemainingBalance: true,
      showSignatureBoxes: true,
      footerText: 'شكراً لتعاملكم مع تجارتي ستور',
    },
  },
};

function makeSalesInvoice(overrides: Partial<Invoice> = {}): Invoice {
  return {
    id: 'inv-sale-1',
    invoiceNumber: 'INV-2026-1001',
    type: 'sales',
    date: '2026-12-22',
    customerId: 'cust-1',
    customerName: 'سوبر ماركت النور',
    customerPhone: '01012345678',
    representativeId: 'rep-1',
    representativeName: 'أحمد علي',
    warehouseId: 'wh-1',
    warehouseName: 'المخزن الرئيسي',
    paymentType: 'partial',
    paymentMethod: 'cash',
    cashboxId: 'cb-1',
    saleChannel: 'wholesale',
    status: 'confirmed',
    items: [
      {
        productId: 'p-1',
        productName: 'زيت طعام 1 لتر',
        unit: 'كرتونة',
        quantity: 2,
        unitPrice: 500,
        discount: 20,
        total: 980,
        brand: 'عافية',
      },
      {
        productId: 'p-2',
        productName: 'سكر أبيض 1 كجم',
        unit: 'شوال',
        quantity: 3,
        unitPrice: 300,
        discount: 0,
        total: 900,
        brand: 'الأسرة',
      },
    ],
    subtotal: 1900,
    discountTotal: 40,
    taxTotal: 0,
    grandTotal: 1860,
    paidAmount: 1000,
    remainingAmount: 860,
    notes: 'التسليم صباحاً',
    ...overrides,
  } as Invoice;
}

console.log('=== WYSIWYG Invoice Printing Verification Suite ===');

// Scenario 1: Sales invoice preview -> print uses EXACT same HTML bit-for-bit
await test('1. Sales invoice dual print dispatches EXACT preRenderedHtml from preview without rebuilding', async () => {
  const invoice = makeSalesInvoice();
  const bundle = buildDualInvoiceDocuments(invoice, {
    lang: 'ar',
    currencyLabel: 'ج.م',
    groupBy: 'company',
  });
  const previewRepHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' });
  const previewCustHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });

  const captured: Array<{ role: string; html: string }> = [];
  const res = await executeOneClickDualPrint(bundle, {
    format: 'a4',
    lang: 'ar',
    settings,
    preRenderedHtml: { rep: previewRepHtml, customer: previewCustHtml },
    customDispatcher: async ({ role, html, jobName }) => {
      captured.push({ role, html });
      assert.ok(hasPrintableContent(html), `Dispatched ${jobName} must contain visible content`);
      return {
        role,
        status: 'sent',
        platform: 'windows-desktop',
        confirmationLevel: 'spooler_accepted',
        at: new Date().toISOString(),
      };
    },
  });

  assert.equal(res.allSent, true);
  assert.equal(captured.length, 2);
  assert.equal(captured[0].html, previewRepHtml, 'Rep print HTML must match preview HTML bit-for-bit');
  assert.equal(captured[1].html, previewCustHtml, 'Customer print HTML must match preview HTML bit-for-bit');
  assert.ok(captured[0].html.includes('INV-2026-1001'));
  assert.ok(captured[0].html.includes('سوبر ماركت النور'));
  assert.ok(captured[0].html.includes('زيت طعام 1 لتر'));
  assert.ok(captured[0].html.includes('1860.00'));
  assert.ok(captured[1].html.includes('INV-2026-1001'));
  assert.ok(captured[1].html.includes('1860.00'));
  assert.ok(captured[0].html.includes('tejarty-store-logo.png'));
  for (const html of [captured[0].html, captured[1].html]) {
    assert.equal(html.includes('نوع البيع:'), false, 'Sale type label must not appear in invoice header');
    assert.ok(/class="meta-pair(?:\s|\")/.test(html), 'Invoice customer/phone and date/time pairs must render together');
  }

});

// Scenario 1b: Single reprint also sends EXACT preRenderedHtml
await test('1b. Single copy reprint sends exact preRenderedHtml without rebuilding', async () => {
  const invoice = makeSalesInvoice();
  const bundle = buildDualInvoiceDocuments(invoice, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const previewCustHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });

  let dispatchedHtml = '';
  const res = await reprintSingleDualDocument(bundle, 'customer', {
    format: 'thermal80',
    lang: 'ar',
    settings,
    preRenderedHtml: { customer: previewCustHtml },
    customDispatcher: async ({ role, html }) => {
      dispatchedHtml = html;
      return {
        role,
        status: 'sent',
        platform: 'android',
        confirmationLevel: 'os_dialog_dispatched',
        at: new Date().toISOString(),
      };
    },
  });
  assert.equal(res.status, 'sent');
  assert.equal(dispatchedHtml, previewCustHtml);
  assert.ok(dispatchedHtml.includes('size: auto'));
  assert.ok(!dispatchedHtml.includes('80mm auto'), 'Thermal HTML must not emit an invalid fixed-width/auto-height CSS page size');
});

// Scenario 2: Purchase invoice preview & print wiring
await test('2. Purchase invoice forwards subtotal, discountTotal, paymentType, and line discounts into unified WYSIWYG PrintDocumentModal', () => {
  const purchaseSrc = fs.readFileSync(path.join(root, 'src/components/modules/purchases/PurchaseInvoicesView.tsx'), 'utf8');
  assert.ok(purchaseSrc.includes('subtotal: inv.subtotal'), 'Purchase printData must include subtotal');
  assert.ok(purchaseSrc.includes('discountTotal: inv.discountTotal'), 'Purchase printData must include discountTotal');
  assert.ok(purchaseSrc.includes('paymentType:'), 'Purchase printData must include paymentType');
  assert.ok(purchaseSrc.includes('discount: it.discount'), 'Purchase printData items must include line discount');

  const printDocSrc = fs.readFileSync(path.join(root, 'src/components/common/PrintDocument.tsx'), 'utf8');
  assert.ok(printDocSrc.includes('previewSheetRef'), 'PrintDocumentModal must capture preview DOM via ref');
  assert.ok(printDocSrc.includes('captureElementAsStandaloneHtml'), 'PrintDocumentModal must capture exact preview HTML');
  assert.ok(printDocSrc.includes('dispatchStandaloneHtmlPrint'), 'PrintDocumentModal must dispatch captured preview HTML');
  assert.ok(!printDocSrc.includes('window.print()'), 'PrintDocumentModal must not rely on trapped window.print()');
  assert.ok(!printDocSrc.includes('buildPdfPayload'), 'PrintDocumentModal must not maintain a divergent print/PDF template');
});

// Scenario 3: Many items (45 items) all appear in print output
await test('3. Invoice with 45 items renders every item into printable output without truncation', () => {
  const items = Array.from({ length: 45 }, (_, i) => ({
    productId: `p-${i + 1}`,
    productName: `صنف غذائي رقم ${i + 1}`,
    barcode: `622000${String(i + 1).padStart(4, '0')}`,
    unit: 'كرتونة',
    unitFactor: 1,
    quantity: i + 1,
    unitPrice: 100,
    purchasePriceAtTime: 80,
    discount: 0,
    total: (i + 1) * 100,
    brand: i % 2 === 0 ? 'شركة ألفا' : 'شركة بيتا',
  }));
  const subtotal = items.reduce((s, x) => s + x.total, 0);
  const inv = makeSalesInvoice({
    invoiceNumber: 'INV-MANY-45',
    items,
    subtotal,
    discountTotal: 0,
    grandTotal: subtotal,
    paidAmount: subtotal,
    remainingAmount: 0,
    paymentType: 'cash',
  });
  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(hasPrintableContent(repHtml));
  for (let i = 1; i <= 45; i++) {
    assert.ok(repHtml.includes(`صنف غذائي رقم ${i}`), `Missing item #${i} in print output`);
  }
  assert.ok(repHtml.includes('thead { display: table-header-group; }'));
  assert.ok(repHtml.includes('tr { page-break-inside: avoid; break-inside: avoid; }'));
});

// Scenario 4: Invoice with discount shows subtotal, discount, and net total accurately
await test('4. Invoice with line-level and invoice-level discount matches preview totals exactly', () => {
  const inv = makeSalesInvoice({
    invoiceNumber: 'INV-DISC-1',
    subtotal: 2000,
    discountTotal: 250,
    grandTotal: 1750,
    paidAmount: 1000,
    remainingAmount: 750,
  });
  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' });
  const custHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'a4', lang: 'ar' });

  for (const html of [repHtml, custHtml]) {
    assert.ok(html.includes('2000.00'), 'Subtotal must appear');
    assert.ok(html.includes('250.00'), 'Discount must appear as a positive magnitude');
    assert.ok(html.includes('1750.00'), 'Net total must appear');
    assert.ok(html.includes('1000.00'), 'Paid amount must appear');
    assert.ok(html.includes('750.00'), 'Remaining amount must appear');
  }
});

// Scenario 5: Multi-page invoice (90 items) & CSS pagination safety
await test('5. Multi-page invoice (90 items) includes complete data and unclipped print CSS rules', () => {
  const items = Array.from({ length: 90 }, (_, i) => ({
    productId: `mp-${i + 1}`,
    productName: `منتج متعدد الصفحات #${i + 1}`,
    barcode: `622100${String(i + 1).padStart(4, '0')}`,
    unit: 'علبة',
    unitFactor: 1,
    quantity: 2,
    unitPrice: 50,
    purchasePriceAtTime: 40,
    discount: 0,
    total: 100,
    brand: `مصنع ${(i % 5) + 1}`,
  }));
  const inv = makeSalesInvoice({
    invoiceNumber: 'INV-MULTI-90',
    items,
    subtotal: 9000,
    discountTotal: 0,
    grandTotal: 9000,
    paidAmount: 9000,
    remainingAmount: 0,
    paymentType: 'cash',
  });
  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'a4', lang: 'ar' });
  assert.ok(repHtml.includes('منتج متعدد الصفحات #1'));
  assert.ok(repHtml.includes('منتج متعدد الصفحات #90'));
  assert.ok(repHtml.includes('height: auto !important; overflow: visible !important;'));
  assert.ok(repHtml.includes('print-color-adjust: exact'));

  const indexCss = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8').replace(/\r\n/g, '\n');
  const printStart = indexCss.indexOf('@media print');
  assert.ok(printStart !== -1, 'src/index.css must define an @media print block');
  const printOpenBrace = indexCss.indexOf('{', printStart);
  assert.ok(printOpenBrace !== -1, '@media print block must open with {');
  let depth = 0;
  let printEnd = -1;
  for (let i = printOpenBrace; i < indexCss.length; i++) {
    if (indexCss[i] === '{') depth++;
    else if (indexCss[i] === '}') {
      depth--;
      if (depth === 0) {
        printEnd = i;
        break;
      }
    }
  }
  assert.ok(printEnd > printOpenBrace, '@media print block must have balanced braces');
  const printCss = indexCss.slice(printOpenBrace + 1, printEnd).replace(/\/\*[\s\S]*?\*\//g, '');

  const rootRuleMatch = printCss.match(/html\s*,\s*body\s*,\s*#root\s*\{([^}]*)\}/);
  assert.ok(rootRuleMatch, '@media print must style html, body, and #root together');
  const rootDecls = rootRuleMatch[1];
  assert.match(rootDecls, /overflow\s*:\s*visible\s*!important/i, 'print root rule must set overflow: visible !important');
  assert.match(rootDecls, /min-height\s*:\s*0\s*!important/i, 'print root rule must set min-height: 0 !important');
  assert.match(rootDecls, /height\s*:\s*auto\s*!important/i, 'print root rule must set height: auto !important');

  assert.match(printCss, /\.thermal-80\s*\{[^}]*page\s*:\s*thermal80\s*;/i, '.thermal-80 must declare page: thermal80');
  assert.match(printCss, /@page\s+thermal80\s*\{[^}]*size\s*:\s*auto\s*;/i, '@page thermal80 must leave roll dimensions to the native print bridge');
  assert.match(printCss, /\.thermal-58\s*\{[^}]*page\s*:\s*thermal58\s*;/i, '.thermal-58 must declare page: thermal58');
  assert.match(printCss, /@page\s+thermal58\s*\{[^}]*size\s*:\s*auto\s*;/i, '@page thermal58 must leave roll dimensions to the native print bridge');
  assert.doesNotMatch(
    printCss,
    /body\.tejarty-printing-doc\s*>\s*\*\s*\{[^}]*visibility\s*:\s*hidden/i,
    'Old visibility:hidden root trap must be removed'
  );
});


 // Scenario 5b: Windows 80mm USB Xprinter uses direct ESC/POS raster output
await test('5b. Windows thermal80 Xprinter uses only the exact WYSIWYG ESC/POS raster path', () => {
  const printSrc = fs.readFileSync(path.join(root, 'src/utils/wysiwygPrint.ts'), 'utf8');
  assert.ok(printSrc.includes('buildEscPosRasterFromJpeg'), 'Thermal USB path must encode the invoice as ESC/POS raster');
  assert.ok(printSrc.includes('WYSIWYG is the single source of truth'), 'Windows Xprinter must stop instead of using a divergent HTML fallback when rasterization fails');
  assert.ok(!printSrc.includes('Native 80mm HTML print fallback failed'), 'Thermal raster failure must never silently switch to a different layout path');
  const dualSrc = fs.readFileSync(path.join(root, 'src/utils/dualInvoicePrint.ts'), 'utf8');
  assert.ok(dualSrc.includes('width: 100%; max-width: 100%; min-width: 100%;') && dualSrc.includes('direction: rtl;'), 'Thermal print must preserve the full RTL invoice table width');
  const electronSrc = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
  assert.ok(electronSrc.includes('isXpQ808k'), 'Windows printer discovery must recognize XP-Q808K model names');
  assert.match(electronSrc, /while \(offset < bytes\.Length\)[\s\S]*?offset \+= writtenNow;/, 'RAW spooler must retry partial WritePrinter writes until the complete raster is sent');
  assert.match(electronSrc, /pageStarted && !EndPagePrinter\(hPrinter\)/, 'RAW spooler must detect EndPagePrinter failures');
  assert.match(electronSrc, /docStarted && !EndDocPrinter\(hPrinter\)/, 'RAW spooler must detect EndDocPrinter failures');
  assert.match(electronSrc, /!ClosePrinter\(hPrinter\)/, 'RAW spooler must detect ClosePrinter failures');
  assert.match(electronSrc, /StartDocPrinter failed:[\s\S]*?StartPagePrinter failed:/, 'RAW spooler must report document/page startup failures');
  assert.ok(printSrc.includes('effectiveWidthDots'), '80mm Xprinter raster width must follow the configured WYSIWYG printable width');
  assert.ok(printSrc.includes('Math.min(72'), '80mm Xprinter raster must never exceed the 72mm / 576-dot print head');
  assert.ok(printSrc.includes('desktopPrintBridge.printRawEscPos'), 'Windows must dispatch bytes through the native RAW spooler');
  assert.ok(printSrc.includes('selectedPrinter?.isXprinter && !selectedPrinter.isVirtual'), 'Direct ESC/POS must only target a detected physical Xprinter');
  assert.ok(printSrc.includes('normalizePrinterName'), 'Explicit printer matching must tolerate harmless whitespace and case differences');
  assert.ok(printSrc.includes('is not currently available'), 'An unavailable explicitly selected printer must fail clearly instead of silently falling back');
  assert.ok(printSrc.includes('direct 80mm ESC/POS printing was not sent'), 'A selected virtual/non-Xprinter device must not be silently treated as a RAW thermal job');
  assert.ok(printSrc.includes('confirmationLevel: \'raw_usb_sent\''), 'Successful direct RAW dispatch must be identified accurately');
  assert.ok(printSrc.includes('0x1d, 0x76, 0x30'), 'Raster output must use the ESC/POS GS v 0 command');
  assert.ok(printSrc.includes('0x1d, 0x56, 0x00'), 'Auto-cut must use the ESC/POS GS V command');
});

// Scenario 5c: invoice JPG sharing stays separate from print dispatch
await test('5c. Invoice JPG share actions export JPEG and invoke the native share bridge', () => {
  const printDocSrc = fs.readFileSync(path.join(root, 'src/components/common/PrintDocument.tsx'), 'utf8');
  const dualInvoiceSrc = fs.readFileSync(path.join(root, 'src/components/common/DualInvoicePrintModal.tsx'), 'utf8');
  const nativeSrc = fs.readFileSync(path.join(root, 'src/services/native.ts'), 'utf8');
  assert.match(printDocSrc, /handleShareInvoiceImage[\s\S]*?renderStandaloneHtmlToJpeg[\s\S]*?saveAndShareDocument[\s\S]*?mimeType:\s*'image\/jpeg'/);
  assert.match(dualInvoiceSrc, /handleShareActiveInvoiceJpeg[\s\S]*?renderStandaloneHtmlToJpeg[\s\S]*?saveAndShareDocument[\s\S]*?mimeType:\s*'image\/jpeg'/);
  assert.match(nativeSrc, /Share\.share\([\s\S]*?url:\s*written\.uri/);
});

// Scenario 6: Blank-page guards across Web iframe, Electron, and Android
await test('6. Blank-page guards verified on wysiwygPrint, Electron main.cjs, and Android NativePrintPlugin', () => {
  // hasPrintableContent must reject empty/whitespace/head-only/style-only/script-only documents
  assert.equal(hasPrintableContent(''), false);
  assert.equal(hasPrintableContent('   \n\t  '), false);
  assert.equal(hasPrintableContent('<html><head><title>Empty</title><style>body{color:red}</style></head><body>   </body></html>'), false);
  assert.equal(hasPrintableContent('<html><body><script>window.x=1;</script></body></html>'), false);
  assert.equal(hasPrintableContent('<html><body><h1>فاتورة</h1></body></html>'), true);
  assert.equal(hasPrintableContent('<html><body><img src="data:image/png;base64,AAAA" /></body></html>'), true);

  const wysiwygSrc = fs.readFileSync(path.join(root, 'src/utils/wysiwygPrint.ts'), 'utf8');
  assert.ok(wysiwygSrc.includes('renderStandaloneHtmlToJpeg'), 'Android fallback must rasterize invoice HTML to JPEG');
  assert.ok(wysiwygSrc.includes("mimeType: 'image/jpeg'"), 'Android invoice share must use the JPEG MIME type');
  assert.ok(wysiwygSrc.includes("'.jpg'"), 'Android invoice share must use a .jpg filename');
  assert.ok(!wysiwygSrc.includes("mimeType: 'text/html;charset=utf-8'"), 'Android invoice share must never fall back to sharing raw HTML');

  assert.ok(!wysiwygSrc.includes("width = '0'"), 'Web print iframe must never have width: 0');
  assert.ok(!wysiwygSrc.includes("height = '0'"), 'Web print iframe must never have height: 0');
  assert.ok(!wysiwygSrc.includes("opacity = '0'"), 'Web print iframe must never have opacity: 0');
  assert.ok(wysiwygSrc.includes("opacity = '1'"));
  assert.match(wysiwygSrc, /\.print-sheet\.a4-sheet\s*\{[^}]*width:\s*100%\s*!important;[^}]*max-width:\s*100%\s*!important;/s, 'A4 print sheet must fit inside printable page width');
  assert.ok(wysiwygSrc.includes('waitForElementAssetsReady'));
  assert.ok(wysiwygSrc.includes('afterprint'));
  assert.ok(wysiwygSrc.includes('inlineHtmlImages'));
  assert.ok(wysiwygSrc.includes('Invoice image export blocked'), 'Invoice image export must report unsafe/unavailable images instead of silently replacing them with transparent pixels');
  assert.ok(wysiwygSrc.includes('could not be embedded safely'), 'Invoice image export failure must explain the image embedding problem');
  assert.ok(wysiwygSrc.includes('data-export-omitted-canvas'), 'A tainted optional preview canvas must be isolated without aborting the complete invoice export');
  assert.ok(wysiwygSrc.includes('Final allow-list pass on the exact XHTML subtree'), 'Final SVG foreignObject content must receive a second resource allow-list pass');
  assert.ok(wysiwygSrc.includes("xhtmlRoot.querySelectorAll('*')"), 'Imported XHTML descendants must be sanitized before SVG serialization');
  assert.ok(wysiwygSrc.includes('sanitizeCssResources'), 'Imported CSS must have external resource URLs removed before rasterization');
  assert.ok(wysiwygSrc.includes("image.crossOrigin = 'anonymous'"), 'SVG raster image must opt into CORS before loading');
  assert.ok(wysiwygSrc.includes('تعذر تصدير صورة الفاتورة'), 'Canvas taint failures must be surfaced with an actionable invoice export error');
  assert.ok(wysiwygSrc.includes('Preview graphic omitted because its pixels are not exportable'), 'A tainted canvas fallback must be explicitly marked and must not copy unsafe pixels');
  assert.ok(wysiwygSrc.includes('canvas.replaceWith(placeholder)'), 'A tainted optional canvas must not throw and block invoice text/image export');
  assert.ok(
    wysiwygSrc.includes("const cloneElements = [clone, ...Array.from(clone.querySelectorAll('*'))]"),
    'Print sanitizer must inspect the captured root element as well as descendants'
  );
  assert.match(
    wysiwygSrc,
    /if \(params\.format !== 'a4'\)/,
    'A4 must use the paginated native HTML path until multi-page PDF generation is implemented'
  );

  const recordsSrc = fs.readFileSync(path.join(root, 'server/routes/records.js'), 'utf8');
  const invoiceHydrationAt = recordsSrc.indexOf("hydrateChildItemsBatch(pool, items, 'invoice_items', 'invoice_id')");
  const hydratedRedactionAt = recordsSrc.indexOf('items = items.map((item) => redactCostFieldsDeep(item))', invoiceHydrationAt);
  assert.ok(invoiceHydrationAt >= 0, 'Sales invoice API must hydrate persisted invoice_items');
  assert.ok(hydratedRedactionAt > invoiceHydrationAt, 'Cost redaction must run after invoice child rows are hydrated');

  const mainCjs = fs.readFileSync(path.join(root, 'electron/main.cjs'), 'utf8');
  assert.ok(mainCjs.includes('paintWhenInitiallyHidden: true'), 'Electron hidden print window must paint');
  assert.ok(mainCjs.includes("backgroundColor: '#ffffff'"));
  assert.ok(mainCjs.includes('javascript: false'));
  assert.ok(mainCjs.includes('sandbox: true'));
  assert.ok(mainCjs.includes('tejarty:print-active-document'));

  const javaPlugin = fs.readFileSync(
    path.join(root, 'android/app/src/main/java/com/tejartystore/app/NativePrintPlugin.java'),
    'utf8'
  );
  assert.ok(javaPlugin.includes('ACTIVE_PRINT_VIEWS'), 'Android must hold strong WebView ref while spooling');
  assert.ok(javaPlugin.includes('postVisualStateCallback'), 'Android must wait for visual frame commit');
  assert.ok(javaPlugin.includes('webView.layout('), 'Android must measure/lay out WebView at paper width');
  assert.ok(javaPlugin.includes('setLoadWithOverviewMode(false)'), 'Android thermal print must not scale through overview mode');
  assert.ok(javaPlugin.includes('setUseWideViewPort(false)'), 'Android thermal print must use the measured physical paper viewport');
  assert.ok(javaPlugin.includes('setJavaScriptEnabled(false)'));
  assert.ok(javaPlugin.includes('NO_MARGINS'));
});

// Scenario 7: DualInvoicePrintModal passes preRenderedHtml & refreshes key on format/tab change
await test('7. DualInvoicePrintModal wires exact preview HTML and format key cleanly', () => {
  const modalSrc = fs.readFileSync(path.join(root, 'src/components/common/DualInvoicePrintModal.tsx'), 'utf8');
  assert.ok(modalSrc.includes('preRenderedHtml: { rep: repHtml, customer: customerHtml }'));
  assert.ok(modalSrc.includes('key={`${activeTab}-${format}-${invoice.id}`}'));
  assert.ok(!modalSrc.includes('dual-group-by-company'), 'Company-grouping toggle must be removed');
  assert.ok(modalSrc.includes('tejarty:print-active-document'));
  assert.ok(modalSrc.includes('hasInvoiceItems'), 'Dual invoice modal must verify that invoice item details exist');
  assert.ok(modalSrc.includes('Printing was blocked because this invoice has no item details'), 'Totals-only invoices must not be printed');
  assert.ok(modalSrc.includes('disabled={isPrinting || !hasInvoiceItems}'), 'Single-copy print actions must be disabled when item details are missing');

  const printDocumentSrc = fs.readFileSync(path.join(root, 'src/components/common/PrintDocument.tsx'), 'utf8');
  assert.ok(printDocumentSrc.includes('Math.abs(Number(n || 0)).toFixed(2)'), 'PrintDocument money amounts must render as positive magnitudes');
  assert.ok(printDocumentSrc.includes('رصيد دائن للعميل'), 'PrintDocument must label customer credit');
  assert.ok(printDocumentSrc.includes('مديونية على العميل'), 'PrintDocument must label customer debt');
  assert.ok(printDocumentSrc.includes("t('ماعليكش حاجة', 'Nothing Due')"), 'Zero customer balance must say nothing is due');
  assert.ok(!printDocumentSrc.includes('-{fmtMoney(fin.discountTotal)}'), 'PrintDocument discounts must not render a minus sign');

  const excelExpSrc = fs.readFileSync(path.join(root, 'src/components/common/ExcelExporter.ts'), 'utf8');
  assert.ok(excelExpSrc.includes('Math.abs(cell).toString()'), 'CSV numeric cells must export as positive magnitudes');

  const pdfExpSrc = fs.readFileSync(path.join(root, 'src/components/common/PdfExporter.ts'), 'utf8');
  assert.ok(pdfExpSrc.includes('dispatchStandaloneHtmlPrint'));
  assert.ok(pdfExpSrc.includes('Math.abs(num).toLocaleString(locale)'), 'PDF numeric custom fields must render positive magnitudes');
  assert.ok(!pdfExpSrc.includes("width = '0'"));
});

console.log(`\nALL ${passed} WYSIWYG INVOICE PRINTING TESTS PASSED!`);
