import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  buildCustomerConsolidatedHtml,
  normalizeCopyPrintSettings,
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

await test('0. Mouse/touch designer offsets are preserved by normalization and rendered into the exact print HTML', () => {
  const customElements = [{
    id: 'drag-position-test',
    type: 'text' as const,
    text: 'موضع مخصص',
    placement: 'header' as const,
    offsetXPx: 135,
    offsetYPx: 90,
    widthPct: 40,
    visible: true,
  }];
  const normalized = normalizeCopyPrintSettings({ customElements }, 'rep');
  assert.equal(normalized.customElements?.[0]?.offsetXPx, 135);
  assert.equal(normalized.customElements?.[0]?.offsetYPx, 90);

  const dragSettings = {
    ...settings,
    extraSettings: {
      ...settings.extraSettings,
      dualInvoicePrintSettings: {
        rep: { ...normalized },
      },
    },
  } as Partial<SystemSettings>;
  const invoice = makeSalesInvoice();
  const bundle = buildDualInvoiceDocuments(invoice, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const html = buildRepPreparationHtml(bundle.repInvoice, dragSettings, { format: 'a4', lang: 'ar' });
  assert.ok(html.includes('transform:translate(135px, 90px)'), 'Dragged X/Y coordinates must be applied to printable HTML');
  assert.ok(html.includes('موضع مخصص'));
});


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
});

// Thermal roll safety: keep all generated content inside the XP-Q805K's physical print area.
await test('0b. Thermal 80mm print HTML reserves physical edge safety and constrains table/flex content', () => {
  const invoice = makeSalesInvoice();
  const bundle = buildDualInvoiceDocuments(invoice, { lang: 'ar', currencyLabel: 'ج.م', groupBy: 'company' });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, settings, { format: 'thermal80', lang: 'ar' });
  const customerHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, settings, { format: 'thermal80', lang: 'ar' });
  for (const html of [repHtml, customerHtml]) {
    assert.ok(html.includes('size: 80mm auto; margin: 0mm 4mm'), '80mm roll must use the rated 72mm printable width with 4mm paper margins');
    assert.ok(html.includes('width: 72mm; max-width: 72mm'), '80mm invoice body must use the full 72mm printable width');
    assert.ok(html.includes('table.invoice-table, table.invoice-table th, table.invoice-table td { min-width: 0; max-width: 100%; }'));
    assert.ok(html.includes('.prod-cell > div { flex: 1 1 0; min-width: 0; max-width: 100%; }'));
    assert.ok(html.includes('overflow-wrap: anywhere'));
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
  assert.ok(dispatchedHtml.includes('80mm auto'));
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
    assert.ok(html.includes('-250.00'), 'Discount must appear');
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
  assert.match(printCss, /@page\s+thermal80\s*\{[^}]*size\s*:\s*80mm\s+auto\s*;/i, '@page thermal80 must declare size: 80mm auto');
  assert.match(printCss, /\.thermal-58\s*\{[^}]*page\s*:\s*thermal58\s*;/i, '.thermal-58 must declare page: thermal58');
  assert.match(printCss, /@page\s+thermal58\s*\{[^}]*size\s*:\s*58mm\s+auto\s*;/i, '@page thermal58 must declare size: 58mm auto');
  assert.doesNotMatch(
    printCss,
    /body\.tejarty-printing-doc\s*>\s*\*\s*\{[^}]*visibility\s*:\s*hidden/i,
    'Old visibility:hidden root trap must be removed'
  );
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
  assert.ok(!wysiwygSrc.includes("width = '0'"), 'Web print iframe must never have width: 0');
  assert.ok(!wysiwygSrc.includes("height = '0'"), 'Web print iframe must never have height: 0');
  assert.ok(!wysiwygSrc.includes("opacity = '0'"), 'Web print iframe must never have opacity: 0');
  assert.ok(wysiwygSrc.includes("opacity = '1'"));
  assert.ok(wysiwygSrc.includes('waitForElementAssetsReady'));
  assert.ok(wysiwygSrc.includes('afterprint'));
  assert.ok(wysiwygSrc.includes('inlineHtmlImages'));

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

  const pdfExpSrc = fs.readFileSync(path.join(root, 'src/components/common/PdfExporter.ts'), 'utf8');
  assert.ok(pdfExpSrc.includes('dispatchStandaloneHtmlPrint'));
  assert.ok(!pdfExpSrc.includes("width = '0'"));
});

// Scenario 8: Invoice designer supports direct mouse/touch resizing without losing drag placement.
await test('8. Invoice designer exposes a pointer resize handle and persists width/height through the existing element model', () => {
  const designerSrc = fs.readFileSync(
    path.join(root, 'src/components/modules/settings/DualInvoiceLayoutSettingsPanel.tsx'),
    'utf8'
  );
  assert.ok(designerSrc.includes('beginElementResize'), 'Resize pointer handler must exist');
  assert.ok(designerSrc.includes('finishElementResize'), 'Resize completion handler must exist');
  assert.ok(designerSrc.includes('onPointerDown={(event) => beginElementResize(event, el)}'));
  assert.ok(designerSrc.includes('onPointerUp={finishElementResize}'));
  assert.ok(designerSrc.includes('MoveDiagonal2'), 'Visible diagonal resize affordance must exist');
  assert.ok(designerSrc.includes('updateDesignerElement(resize.id, { widthPct, heightPx })'));
  assert.ok(designerSrc.includes('Math.max(5, Math.min(100'), 'Width must be clamped to printable bounds');
  assert.ok(designerSrc.includes('Math.max(16, Math.min(800'), 'Height must be clamped to safe bounds');
});

console.log(`\nALL ${passed} WYSIWYG INVOICE PRINTING TESTS PASSED!`);
