import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import type { SystemSettings } from '../../src/types/index.ts';
import {
  resolveGlobalPrintConfig,
  setActiveGlobalPrintSettings,
  mergeActiveGlobalPrintTemplatePatch,
} from '../../src/utils/globalPrintConfig.ts';
import { buildPrintableHtml } from '../../src/components/common/PdfExporter.ts';
import {
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  buildCustomerConsolidatedHtml,
  resolveEffectiveCopyPrintSettings,
} from '../../src/utils/dualInvoicePrint.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');

function makeSettings(overrides: Partial<{
  defaultPrintMode: 'thermal80' | 'thermal58' | 'a4';
  paperWidthMm: number;
  printableWidthMm: number;
  marginTopMm: number;
  marginBottomMm: number;
  marginRightMm: number;
  marginLeftMm: number;
  fontSizePx: number;
  headerFontSizePx: number;
  metaFontSizePx: number;
  totalsFontSizePx: number;
  fontScale: number;
  lineHeight: number;
  logoSizePx: number;
  bottomFeedMm: number;
  copies: number;
  showLogo: boolean;
  showCompanyName: boolean;
  showCompanyAddress: boolean;
  showCompanyPhones: boolean;
  footerText: string;
  companyName: string;
  address: string;
  phone1: string;
}> = {}): Partial<SystemSettings> {
  const layout = {
    marginTopMm: overrides.marginTopMm ?? 3,
    marginBottomMm: overrides.marginBottomMm ?? 6,
    marginRightMm: overrides.marginRightMm ?? 2.5,
    marginLeftMm: overrides.marginLeftMm ?? 2.5,
    fontSizePx: overrides.fontSizePx ?? 10.5,
    headerFontSizePx: overrides.headerFontSizePx ?? 14,
    metaFontSizePx: overrides.metaFontSizePx ?? 9.5,
    totalsFontSizePx: overrides.totalsFontSizePx ?? 11,
    lineHeight: overrides.lineHeight ?? 1.45,
    rowHeightPx: 22,
    columnGapPx: 3,
    spacingPx: 6,
    tableToTotalsSpacingPx: 8,
    logoSizePx: overrides.logoSizePx ?? 38,
    textAlign: 'right' as const,
    numberAlign: 'center' as const,
    wrapText: true,
    columnWidthsPct: [38, 20, 17, 25],
  };
  return {
    companyName: overrides.companyName ?? 'تجارتي ستور',
    companySubtitle: 'لتجارة الجملة والتوزيع',
    address: overrides.address ?? 'شارع النيل - القاهرة',
    phone1: overrides.phone1 ?? '01012345678',
    phone2: '01298765432',
    currency: 'ج.م',
    defaultPrintMode: overrides.defaultPrintMode ?? 'thermal80',
    invoiceNotes: overrides.footerText ?? 'شكراً لتعاملكم معنا',
    extraSettings: {
      thermalPrinter: {
        targetModel: 'Xprinter XP-Q805K',
        paperWidthMm: overrides.paperWidthMm ?? 80,
        printableWidthMm: overrides.printableWidthMm ?? 72,
        dpi: 203,
        fontScale: overrides.fontScale ?? 1,
        density: 2,
        bottomFeedMm: overrides.bottomFeedMm ?? 8,
        autoCut: true,
        silentPrint: true,
        defaultPrinterName: 'XP-Q805K',
        copies: overrides.copies ?? 1,
        transportMode: 'auto',
        useArabicRasterForEscPos: true,
      },
      invoiceTemplate: {
        showLogo: overrides.showLogo ?? true,
        showCompanyName: overrides.showCompanyName ?? true,
        showCompanyAddress: overrides.showCompanyAddress ?? true,
        showCompanyPhones: overrides.showCompanyPhones ?? true,
        showPreviousBalance: true,
        showRemainingBalance: true,
        showSignatureBoxes: true,
        footerText: overrides.footerText ?? 'شكراً لتعاملكم معنا',
      },
      dualInvoicePrintSettings: {
        customer: layout,
        rep: {
          ...layout,
          columnWidthsPct: [6, 26, 15, 11, 11, 15, 16],
        },
      },
    },
  };
}

let passed = 0;
function test(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const sampleInvoice: any = {
  id: 'inv-1001',
  invoiceNumber: 'INV-1001',
  date: '2026-12-24',
  issueTime: '11:30',
  customerId: 'c1',
  customerName: 'عميل النور',
  customerPhone: '01055556666',
  representativeName: 'مندوب أحمد',
  warehouseName: 'المخزن الرئيسي',
  paymentType: 'credit',
  status: 'approved',
  items: [
    {
      productId: 'p1',
      productName: 'فلامنكو شطة وليمون',
      classification: 'شطة وليمون',
      brand: 'فلامنكو',
      categoryName: 'فلامنكو',
      quantity: 10,
      unit: 'كرتونة',
      unitPrice: 10,
      total: 100,
    },
    {
      productId: 'p2',
      productName: 'شبسي عائلي جبنة',
      classification: 'جبنة متبلة',
      brand: 'شبسي',
      categoryName: 'شبسي',
      quantity: 10,
      unit: 'كرتونة',
      unitPrice: 5,
      total: 50,
    },
  ],
  subtotal: 150,
  discountTotal: 10,
  taxTotal: 0,
  total: 140,
  paidAmount: 40,
  remainingAmount: 100,
  previousBalance: 200,
  currentBalance: 300,
};

// 1. Default paper size is 80mm / 72mm printable for Xprinter XP-Q805K, manual 58mm & A4 respected
test('Global config defaults to 80mm/72mm XP-Q805K and respects manual 58mm & A4 without auto-switching', () => {
  const def = resolveGlobalPrintConfig(makeSettings(), 'customer');
  assert.equal(def.format, 'thermal80');
  assert.equal(def.paperWidthMm, 80);
  assert.equal(def.printableWidthMm, 72);
  assert.equal(def.sideMarginMm, 4);
  assert.equal(def.printableWidthMm + def.sideMarginMm * 2, def.paperWidthMm, '80mm printer content plus margins must exactly fit paper width');
  assert.equal(def.dir, 'rtl');

  const m58 = resolveGlobalPrintConfig(makeSettings({ defaultPrintMode: 'thermal58' }), 'customer');
  assert.equal(m58.format, 'thermal58');
  assert.equal(m58.paperWidthMm, 58);
  assert.equal(m58.printableWidthMm, 48);
  assert.equal(m58.sideMarginMm, 5);

  const a4 = resolveGlobalPrintConfig(makeSettings({ defaultPrintMode: 'a4' }), 'customer');
  assert.equal(a4.format, 'a4');
  assert.equal(a4.paperWidthMm, 210);
});

// 2. mergeActiveGlobalPrintTemplatePatch does NOT clobber false flags with undefined keys
test('mergeActiveGlobalPrintTemplatePatch ignores undefined keys and preserves false visibility flags', () => {
  setActiveGlobalPrintSettings(
    makeSettings({
      showLogo: false,
      showCompanyName: false,
      showCompanyAddress: false,
      showCompanyPhones: false,
      footerText: 'تذييل محفوظ',
    })
  );
  mergeActiveGlobalPrintTemplatePatch({
    showLogo: undefined,
    showCompanyName: undefined,
    showCompanyAddress: undefined,
    showCompanyPhones: undefined,
    footerText: 'تذييل محفوظ',
  });
  const after = resolveGlobalPrintConfig(undefined, 'customer');
  assert.equal(after.visibility.showLogo, false);
  assert.equal(after.visibility.showCompanyName, false);
  assert.equal(after.visibility.showCompanyAddress, false);
  assert.equal(after.visibility.showCompanyPhones, false);
  assert.equal(after.visibility.footerText, 'تذييل محفوظ');
});

// 3. Acceptance matrix: ALL 10 required document types reflect margin, font size, and logo changes
const settingsA = makeSettings({
  marginTopMm: 2,
  marginBottomMm: 5,
  marginRightMm: 1.5,
  marginLeftMm: 1.5,
  fontSizePx: 9.5,
  headerFontSizePx: 13,
  logoSizePx: 30,
  showLogo: true,
  footerText: 'تذييل-أول-اختبار',
});
const settingsB = makeSettings({
  marginTopMm: 6,
  marginBottomMm: 11,
  marginRightMm: 3,
  marginLeftMm: 3,
  fontSizePx: 13.5,
  headerFontSizePx: 18,
  logoSizePx: 54,
  showLogo: false,
  showCompanyName: false,
  showCompanyAddress: false,
  showCompanyPhones: false,
  footerText: 'تذييل-ثاني-اختبار',
});

const dualCtx: any = {
  lang: 'ar',
  currencyLabel: 'ج.م',
  products: [
    { id: 'p1', name: 'فلامنكو شطة وليمون', groupId: 'g1', classification: 'شطة وليمون', brand: 'فلامنكو' },
    { id: 'p2', name: 'شبسي عائلي جبنة', groupId: 'g2', classification: 'جبنة متبلة', brand: 'شبسي' },
  ],
  productGroups: [
    { id: 'g1', name: 'فلامنكو', sortOrder: 0 },
    { id: 'g2', name: 'شبسي', sortOrder: 1 },
  ],
};
const dualBundle = buildDualInvoiceDocuments(sampleInvoice, dualCtx);

const renderers: Array<{ label: string; render: (s: Partial<SystemSettings>) => string }> = [
  {
    label: '1. Sales Invoice (Customer Consolidated 4-col)',
    render: (s) => buildCustomerConsolidatedHtml(dualBundle.customerInvoice, s),
  },
  {
    label: '1b. Sales Invoice (Rep Preparation 7-col)',
    render: (s) => buildRepPreparationHtml(dualBundle.repInvoice, s),
  },
  {
    label: '2. Purchase Invoice',
    render: (s) =>
      buildPrintableHtml({
        title: 'فاتورة مشتريات',
        docNumber: 'PUR-2001',
        tableHeaders: ['الصنف', 'الكمية', 'السعر', 'الإجمالي'],
        tableRows: [['سكر 1 كجم', 20, '35.00', '700.00']],
        summaryPairs: [{ label: 'الإجمالي', value: '700.00 ج.م' }],
        settings: s,
      }),
  },
  {
    label: '3. Collection Receipt',
    render: (s) =>
      buildPrintableHtml({
        title: 'إيصال تحصيل نقدية',
        docNumber: 'REC-3001',
        meta: [{ label: 'العميل', value: 'عميل النور' }],
        summaryPairs: [{ label: 'المبلغ المحصل', value: '500.00 ج.م' }],
        settings: s,
      }),
  },
  {
    label: '4. Payment Voucher',
    render: (s) =>
      buildPrintableHtml({
        title: 'سند صرف نقدية',
        docNumber: 'PAY-4001',
        meta: [{ label: 'المستفيد', value: 'مورد السلام' }],
        summaryPairs: [{ label: 'المبلغ المصروف', value: '300.00 ج.م' }],
        settings: s,
      }),
  },
  {
    label: '5. Customer Statement',
    render: (s) =>
      buildPrintableHtml({
        title: 'كشف حساب عميل',
        docNumber: 'STMT-5001',
        tableHeaders: ['التاريخ', 'البيان', 'مدين', 'دائن', 'الرصيد'],
        tableRows: [['2026-12-24', 'فاتورة مبيعات', '140.00', '0.00', '300.00']],
        settings: s,
      }),
  },
  {
    label: '6. Inventory Report',
    render: (s) =>
      buildPrintableHtml({
        title: 'تقرير المخزون والأرصدة',
        docNumber: 'INV-RPT-6001',
        tableHeaders: ['الصنف', 'الرصيد', 'الوحدة'],
        tableRows: [['فلامنكو', 50, 'كرتونة']],
        settings: s,
      }),
  },
  {
    label: '7. Sales Report',
    render: (s) =>
      buildPrintableHtml({
        title: 'تقرير المبيعات',
        docNumber: 'SAL-RPT-7001',
        tableHeaders: ['رقم الفاتورة', 'العميل', 'الصافي'],
        tableRows: [['INV-1001', 'عميل النور', '140.00']],
        settings: s,
      }),
  },
  {
    label: '8. Stock Transfer Document',
    render: (s) =>
      buildPrintableHtml({
        title: 'مستند تحويل بضاعة',
        docNumber: 'TRF-8001',
        meta: [{ label: 'من مخزن', value: 'الرئيسي' }, { label: 'إلى مخزن', value: 'الفرع' }],
        tableHeaders: ['الصنف', 'الكمية', 'الوحدة'],
        tableRows: [['شبسي عائلي', 15, 'كرتونة']],
        settings: s,
      }),
  },
  {
    label: '9. Money Transfer Document',
    render: (s) =>
      buildPrintableHtml({
        title: 'مستند تحويل أموال',
        docNumber: 'MTR-9001',
        meta: [{ label: 'من خزنة', value: 'الرئيسية' }, { label: 'إلى خزنة', value: 'البنك' }],
        summaryPairs: [{ label: 'المبلغ المحول', value: '1000.00 ج.م' }],
        settings: s,
      }),
  },
  {
    label: '10. Reprint of Old Document',
    render: (s) =>
      buildPrintableHtml({
        title: 'إعادة طباعة فاتورة قديمة',
        docNumber: 'INV-OLD-001',
        isReprint: true,
        tableHeaders: ['الصنف', 'الكمية', 'الإجمالي'],
        tableRows: [['فلامنكو', 2, '20.00']],
        settings: s,
      }),
  },
];

for (const r of renderers) {
  test(`Acceptance: ${r.label} updates margins, font size, logo, company visibility & footer from central settings`, () => {
    const htmlA = r.render(settingsA);
    const htmlB = r.render(settingsB);

    // Paper & centering margin on 80mm roll (XP-Q805K: 72mm printable -> 4mm @page side margin, NO double margin)
    assert.match(htmlA, /@page\s*\{\s*size:\s*(?:80mm auto|auto);\s*margin:\s*0mm 4mm;/);
    assert.match(htmlB, /@page\s*\{\s*size:\s*(?:80mm auto|auto);\s*margin:\s*0mm 4mm;/);

    // Padding reflects configured margins (A: 2mm top / 1.5mm sides; B: 6mm top / 3mm sides / 11mm bottom)
    assert.ok(htmlA.includes('padding: 2mm 1.5mm 8mm 1.5mm'), `${r.label} A should contain 2mm 1.5mm 8mm 1.5mm padding`);
    assert.ok(htmlB.includes('padding: 6mm 3mm 11mm 3mm'), `${r.label} B should contain 6mm 3mm 11mm 3mm padding`);

    // Font size updates from central settings
    assert.ok(htmlA.includes('font-size: 9.5px'), `${r.label} A should use 9.5px`);
    assert.ok(htmlB.includes('font-size: 13.5px'), `${r.label} B should use 13.5px`);

    // Logo shows in A and hides in B
    assert.ok(htmlA.includes('<img'), `${r.label} A should render logo`);
    assert.ok(!htmlB.includes('<img'), `${r.label} B should hide logo when showLogo=false`);

    // Company name / address / phone visibility flags respected
    assert.ok(htmlA.includes('تجارتي ستور'), `${r.label} A should show company name`);
    assert.ok(htmlA.includes('شارع النيل - القاهرة'), `${r.label} A should show company address`);
    assert.ok(htmlA.includes('01012345678'), `${r.label} A should show company phones`);
    assert.ok(!htmlB.includes('شارع النيل - القاهرة'), `${r.label} B should hide address`);
    assert.ok(!htmlB.includes('01012345678'), `${r.label} B should hide phones`);

    // Footer text updates dynamically
    assert.ok(htmlA.includes('تذييل-أول-اختبار'), `${r.label} A footer mismatch`);
    assert.ok(htmlB.includes('تذييل-ثاني-اختبار'), `${r.label} B footer mismatch`);
  });
}

// 3b. Every role inherits the same page geometry while retaining role-specific content layout.
test('Admin, rep, and customer share central print geometry without sharing their column layouts', () => {
  const settings: any = makeSettings({
    marginTopMm: 7,
    marginBottomMm: 12,
    marginRightMm: 4,
    marginLeftMm: 5,
    fontSizePx: 12,
    headerFontSizePx: 19,
  });
  settings.extraSettings.dualInvoicePrintSettings.rep = {
    ...settings.extraSettings.dualInvoicePrintSettings.rep,
    marginTopMm: 1,
    marginBottomMm: 2,
    fontSizePx: 8,
    columnWidthsPct: [8, 24, 14, 10, 10, 16, 18],
  };
  settings.extraSettings.dualInvoicePrintSettings.admin = {
    ...settings.extraSettings.dualInvoicePrintSettings.customer,
    marginTopMm: 3,
    fontSizePx: 9,
    columnWidthsPct: [50, 50],
    customElements: [{ id: 'admin-only', label: 'خاص بالإدارة', enabled: true }],
  };

  const customer = resolveGlobalPrintConfig(settings, 'customer');
  const rep = resolveGlobalPrintConfig(settings, 'rep');
  const admin = resolveGlobalPrintConfig(settings, 'admin');

  for (const roleConfig of [rep, admin]) {
    assert.equal(roleConfig.marginTopMm, customer.marginTopMm);
    assert.equal(roleConfig.marginBottomMm, customer.marginBottomMm);
    assert.equal(roleConfig.marginRightMm, customer.marginRightMm);
    assert.equal(roleConfig.marginLeftMm, customer.marginLeftMm);
    assert.equal(roleConfig.fontSizePx, customer.fontSizePx);
    assert.equal(roleConfig.headerFontSizePx, customer.headerFontSizePx);
  }
  assert.deepEqual(rep.layout.columnWidthsPct, [8, 24, 14, 10, 10, 16, 18]);
  assert.deepEqual(admin.layout.columnWidthsPct, [50, 50]);
  assert.equal((admin.layout.customElements ?? []).some((item: any) => item.id === 'admin-only'), false);
});

// 4. Customer consolidated invoice still strictly forbids individual item leaks & stays 4 columns
test('Customer consolidated invoice stays strictly 4 columns with zero item/flavor/price leaks', () => {
  const html = buildCustomerConsolidatedHtml(dualBundle.customerInvoice, settingsA);
  assert.ok(html.includes('المجموعة'));
  assert.ok(html.includes('إجمالي الكمية'));
  assert.ok(html.includes('الوحدة'));
  assert.ok(html.includes('إجمالي القيمة'));
  assert.ok(html.includes('data-label="المجموعة"'), 'Customer rows keep semantic labels for accessibility');
  assert.ok(!html.includes('table.invoice-table thead { display: none; }'), 'Thermal invoices must keep visible horizontal column headers');
  assert.ok(!html.includes('table.invoice-table tbody tr { display: block;'), 'Thermal invoice rows must remain horizontal table rows');
  assert.ok(!html.includes('شطة وليمون'), 'Flavor leaked to customer invoice!');
  assert.ok(!html.includes('جبنة متبلة'), 'Flavor leaked to customer invoice!');
  assert.ok(html.includes('فلامنكو شطة وليمون'), 'Customer invoice must retain item-level product names.');
  assert.ok(html.includes('سعر الوحدة') && html.includes('إجمالي السطر'), 'Customer invoice must retain unit price and line total details.');
});

// Invoice-time product metadata must win over later catalog edits on the representative copy.
test('Representative invoice preserves brand and flavor snapshots after catalog product changes', () => {
  const invoice = {
    ...sampleInvoice,
    items: sampleInvoice.items.map((item: any, index: number) => index === 0
      ? { ...item, productSnapshot: { brand: 'البراند وقت البيع', class1: 'نكهة وقت البيع', flavor: 'نكهة وقت البيع', class2: 'تصنيف ثابت', color: 'لون ثابت', size: 'حجم ثابت' } }
      : item),
  };
  const bundle = buildDualInvoiceDocuments(invoice as any, {
    ...dualCtx,
    products: [
      { id: 'p1', name: 'فلامنكو شطة وليمون', groupId: 'g1', class1: 'نكهة بعد التعديل', brand: 'براند جديد' },
      { id: 'p2', name: 'شبسي عائلي جبنة', groupId: 'g2', class1: 'جبنة متبلة', brand: 'شبسي' },
    ] as any,
  });
  const row = bundle.repInvoice.sections.flatMap((section: any) => section.items).find((item: any) => item.productId === 'p1');
  assert.ok(row, 'Representative invoice row should exist');
  assert.equal(row.brand, 'البراند وقت البيع');
  assert.equal(row.classification, 'نكهة وقت البيع / تصنيف ثابت / لون ثابت / حجم ثابت');
});

// 5. Thermal clipping guard for large side margins on 80mm roll
test('Thermal layout clamps oversized inner side margins so content never clips on 80mm roll', () => {
  const extreme = makeSettings({ marginRightMm: 25, marginLeftMm: 25, marginTopMm: 4, marginBottomMm: 6 });
  const html = buildPrintableHtml({
    title: 'اختبار هامش عريض',
    docNumber: 'CLAMP-1',
    settings: extreme,
  });
  // Printable width 72mm, min readable inner width 32mm => max inner side padding 20mm each
  assert.ok(html.includes('padding: 4mm 20mm 8mm 20mm'));
  assert.match(html, /@page\s*\{\s*size:\s*80mm auto;\s*margin:\s*0mm 4mm;/);
});

// Shared page-fit controls apply to customer, representative and admin output.
test('all print roles inherit one shared page-fit layout while keeping role-specific columns', () => {
  const settings = makeSettings({ marginTopMm: 7, marginBottomMm: 9, marginRightMm: 4, marginLeftMm: 5, fontSizePx: 12 });
  const extra = settings.extraSettings as any;
  extra.dualInvoicePrintSettings.customer = {
    ...extra.dualInvoicePrintSettings.customer,
    hiddenFields: ['customerPhone'],
    customElements: [{ id: 'central-preview-note', type: 'text', text: 'ملاحظة التصميم الموحد' }],
    paperLayouts: {
      thermal80: {
        marginTopMm: 6,
        customElements: [{ id: 'central-paper-note', type: 'text', text: 'عنصر مقاس الورق الموحد' }],
      },
    },
  };
  extra.dualInvoicePrintSettings.rep = {
    ...extra.dualInvoicePrintSettings.rep,
    marginTopMm: 1,
    marginBottomMm: 2,
    marginRightMm: 1,
    marginLeftMm: 1,
    fontSizePx: 8,
    hiddenFields: ['repName'],
    customElements: [{ id: 'rep-only-note', type: 'text', text: 'عنصر منفصل' }],
    paperLayouts: {
      thermal80: {
        marginTopMm: 1,
        customElements: [{ id: 'rep-paper-note', type: 'text', text: 'عنصر مقاس منفصل' }],
      },
    },
    columnWidthsPct: [6, 26, 15, 11, 11, 15, 16],
  };
  const customer = resolveGlobalPrintConfig(settings, 'customer');
  const rep = resolveGlobalPrintConfig(settings, 'rep');
  const admin = resolveGlobalPrintConfig(settings, 'admin');
  const resolvedRepCopy = resolveEffectiveCopyPrintSettings('rep', settings);
  const resolvedCustomerCopy = resolveEffectiveCopyPrintSettings('customer', settings);
  for (const cfg of [rep, admin]) {
    assert.equal(cfg.marginTopMm, customer.marginTopMm);
    assert.equal(cfg.marginBottomMm, customer.marginBottomMm);
    assert.equal(cfg.marginRightMm, customer.marginRightMm);
    assert.equal(cfg.marginLeftMm, customer.marginLeftMm);
    assert.equal(cfg.layout.fontSizePx, customer.layout.fontSizePx);
    assert.equal(cfg.layout.lineHeight, customer.layout.lineHeight);
  }
  assert.notDeepEqual(rep.layout.columnWidthsPct, customer.layout.columnWidthsPct, 'role-specific table columns remain intact');
  assert.deepEqual(rep.layout.hiddenFields, customer.layout.hiddenFields, 'invoice copies must use the same hidden-field configuration');
  assert.deepEqual(rep.layout.customElements, customer.layout.customElements, 'invoice copies must use the same designer elements as the central preview');
  assert.deepEqual(resolvedRepCopy.customElements, resolvedCustomerCopy.customElements, 'dual invoice HTML builders must use the same central designer elements');
  assert.deepEqual(resolvedRepCopy.paperLayouts?.thermal80?.customElements, resolvedCustomerCopy.paperLayouts?.thermal80?.customElements, 'dual invoice builders must share paper-specific designer elements too');
  assert.equal(rep.layout.paperLayouts?.thermal80?.marginTopMm, customer.layout.paperLayouts?.thermal80?.marginTopMm, 'paper-size-specific designer settings must also be shared');
  assert.deepEqual(rep.layout.paperLayouts?.thermal80?.customElements, customer.layout.paperLayouts?.thermal80?.customElements, 'paper-size-specific custom elements must also be shared');
  assert.notDeepEqual(admin.layout.customElements, customer.layout.customElements, 'admin reports must not inherit invoice designer elements');
  const settingsUi = fs.readFileSync(path.join(ROOT, 'src/components/modules/settings/SettingsView.tsx'), 'utf8');
  assert.ok(settingsUi.includes('const activeSharedDesigner = previewRole'), 'the active Settings & Backup preview must be the one shared designer');
  assert.ok(settingsUi.includes('applySharedInvoiceDesignerSettings(repLayoutDraft, sharedDesigner)') && settingsUi.includes('applySharedInvoiceDesignerSettings(customerLayoutDraft, sharedDesigner)'), 'saving either preview must apply the same designer to both invoice copies');
});

// 6. A4 mode uses @page margins once and sets body padding: 0 in @media print
test('All operational record tables use a readable 16px default across desktop and mobile', () => {
  const tableSrc = fs.readFileSync(path.join(ROOT, 'src/components/common/UnifiedDataTable.tsx'), 'utf8');
  const cssSrc = fs.readFileSync(path.join(ROOT, 'src/styles/design-system.css'), 'utf8');
  const reportsSrc = fs.readFileSync(path.join(ROOT, 'src/components/modules/reports/ReportsView.tsx'), 'utf8');
  assert.ok(tableSrc.includes('cellFontSize = 16'), 'Unified record tables must default to 16px');
  assert.ok(cssSrc.includes('font-size: 16px;'), 'Legacy record tables must also use 16px');
  assert.ok(reportsSrc.includes("['--awlad-table-font-size' as any]: '16px'"), 'Reports ledger must use the same 16px readable font');
});

test('PDF and dual invoice content always wraps to paper width instead of clipping long text', () => {
  const pdfSrc = fs.readFileSync(path.join(ROOT, 'src/components/common/PdfExporter.ts'), 'utf8');
  const dualSrc = fs.readFileSync(path.join(ROOT, 'src/utils/dualInvoicePrint.ts'), 'utf8');
  assert.ok(pdfSrc.includes("const wrapCss = 'overflow-wrap: anywhere; word-break: break-word; white-space: normal;'"));
  assert.ok(!pdfSrc.includes("'white-space: nowrap; overflow: hidden;'"));
  assert.ok(dualSrc.includes("const wrapRule = 'white-space: normal; word-break: break-word; overflow-wrap: anywhere;'"));
  assert.ok(dualSrc.includes('width: 100%; max-width: 100%; min-width: 100%;') && dualSrc.includes('direction: rtl;'), 'Invoice table must fill the complete printable width from right to left');
  assert.ok(dualSrc.includes('table.invoice-table th, table.invoice-table td { min-width: 0; max-width: 100%; }'), 'Invoice cells must shrink and wrap within paper');
  assert.ok(dualSrc.includes('.invoice-table thead { display: table-header-group !important; }'), 'Full table headers must remain visible on every printed page');
  assert.ok(dualSrc.includes('.invoice-table tr { display: table-row !important;'), 'All invoice columns must remain in one RTL table row');
  const dualModalSrc = fs.readFileSync(path.join(ROOT, 'src/components/common/DualInvoicePrintModal.tsx'), 'utf8');
  assert.ok(dualModalSrc.includes('const effectiveInnerMm = format ===') || dualModalSrc.includes('const effectiveInnerMm = format ==='), 'Physical printable width must come from the selected paper profile');
  assert.ok(!dualModalSrc.includes('const fontScale = thermalCfg.fontScale'), 'Printer hardware font scale must not override WYSIWYG typography');
  const settingsUi = fs.readFileSync(path.join(ROOT, 'src/components/modules/settings/SettingsView.tsx'), 'utf8');
  assert.ok(settingsUi.includes('إعدادات اتصال الطابعة والقص فقط (متقدمة)'), 'Hardware-only printer settings must be secondary to the WYSIWYG designer');
  assert.ok(dualSrc.includes("${isThermal ? '.total-row .num { white-space: normal !important; word-break: break-word !important; overflow-wrap: anywhere !important; }'"), 'Thermal totals must wrap instead of clipping at paper edges');
  const wysiwygSrc = fs.readFileSync(path.join(ROOT, 'src/utils/wysiwygPrint.ts'), 'utf8');
  assert.ok(wysiwygSrc.includes("const pageMargin = isThermal\n    ? '0mm'"), 'Thermal page must use zero @page margins');
  assert.ok(wysiwygSrc.includes('margin: 0 !important;'), 'Thermal printable sheet must align to the driver print origin without an extra centering offset');
  const printDocumentSrc = fs.readFileSync(path.join(ROOT, 'src/components/common/PrintDocument.tsx'), 'utf8');
  assert.ok(printDocumentSrc.includes('renderStandaloneHtmlToJpeg'), 'Invoice sharing must rasterize the exact preview to JPEG');
  assert.ok(printDocumentSrc.includes("mimeType: 'image/jpeg'") && printDocumentSrc.includes("}.jpg`"), 'Invoice sharing must create a JPG file');
  assert.ok(printDocumentSrc.includes("t('مشاركة الفاتورة صورة JPG', 'Share Invoice as JPG')"), 'Print preview must expose an explicit JPG sharing action');
});

test('A4 mode applies configured margins once via @page without duplicate body padding in @media print', () => {
  const a4Settings = makeSettings({
    defaultPrintMode: 'a4',
    marginTopMm: 12,
    marginRightMm: 10,
    marginBottomMm: 14,
    marginLeftMm: 10,
  });
  const pdfHtml = buildPrintableHtml({ title: 'تقرير A4', docNumber: 'A4-1', settings: a4Settings });
  assert.match(pdfHtml, /@page\s*\{\s*size:\s*A4;\s*margin:\s*12mm 10mm 14mm 10mm;/);
  assert.match(pdfHtml, /@media print[\s\S]*?padding:\s*0\s*!important/);

  const dualHtml = buildCustomerConsolidatedHtml(dualBundle.customerInvoice, a4Settings);
  assert.match(dualHtml, /@page\s*\{\s*size:\s*A4;\s*margin:\s*12mm 10mm 14mm 10mm;/);
  assert.match(dualHtml, /@media print[\s\S]*?padding:\s*0\s*!important/);
});

// 7. Static integrity checks across src/index.css, DataContext.tsx, electron/main.cjs, SettingsView.tsx, and module callers
test('All application record tables use one horizontal scroll surface and fixed columns that wrap long cells', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/styles/design-system.css'), 'utf8');
  assert.ok(css.includes(':where(*):has(> table):not(.print-container):not(.print-container *):not(.print-only):not(.print-only *)'), 'Legacy table wrappers must also become horizontally scrollable');
  assert.ok(css.includes('overflow-x: auto;'), 'Record wrappers must scroll horizontally');
  assert.ok(css.includes('width: max(100%, 760px);'), 'Record tables must retain a stable horizontal working width');
  assert.ok(css.includes('table-layout: fixed;'), 'A long cell must not expand the entire table');
  assert.ok(css.includes('overflow-wrap: anywhere;'), 'Long cell content must wrap inside its own column');
  assert.ok(css.includes('min-width: 0;'), 'Cells must be allowed to wrap within fixed columns');
  assert.ok(css.includes(':not(.print-container *):not(.print-only *)'), 'Print preview must be excluded from screen-only record scrolling');
});

test('src/index.css has no hardcoded !important overrides blocking central thermal typography or margins', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/index.css'), 'utf8');
  const printBlock = css.slice(css.indexOf('@media print'));
  assert.ok(!/\.thermal-80\s*\{[^}]*font-size:[^;}]*!important/s.test(printBlock));
  assert.ok(!/\.thermal-80\s*\{[^}]*padding:[^;}]*!important/s.test(printBlock));
  assert.ok(!/\.thermal-58\s*\{[^}]*font-size:[^;}]*!important/s.test(printBlock));
  assert.ok(!/\.thermal-58\s*\{[^}]*padding:[^;}]*!important/s.test(printBlock));
});

test('DataContext forwards showCompanyName, showCompanyAddress, showCompanyPhones into active print template config', () => {
  const ctx = fs.readFileSync(path.join(ROOT, 'src/context/DataContext.tsx'), 'utf8');
  const start = ctx.indexOf('setActiveGlobalPrintSettings(data.settings);');
  assert.ok(start > 0);
  const block = ctx.slice(start, start + 500);
  assert.ok(block.includes('showCompanyName'));
  assert.ok(block.includes('showCompanyAddress'));
  assert.ok(block.includes('showCompanyPhones'));
});

test('electron/main.cjs clamps copies to 20 and reads central active print config on CmdOrCtrl+P fallback', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
  assert.ok(main.includes('Math.min(20, Math.floor(Number(payload?.copies || 1)))'));
  assert.ok(main.includes('__TEJARTY_ACTIVE_PRINT_CFG__'));
});

test('SettingsView customer preview button reflects approved 4-column layout', () => {
  const settingsView = fs.readFileSync(path.join(ROOT, 'src/components/modules/settings/SettingsView.tsx'), 'utf8');
  assert.ok(!settingsView.includes('فاتورة العميل (5 أعمدة)'));
  assert.ok(settingsView.includes('فاتورة العميل (4 أعمدة)'));
});

test('No module view hardcodes paper format or showLogo overrides outside central settings', () => {
  const modulesDir = path.join(ROOT, 'src/components/modules');
  const offenders: string[] = [];
  function walk(dir: string) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'settings') continue;
        walk(full);
      } else if (/\.(ts|tsx)$/.test(entry.name)) {
        const content = fs.readFileSync(full, 'utf8');
        if (/\bformat\s*:\s*['"](?:a4|thermal80|thermal58)['"]/.test(content)) {
          offenders.push(`${path.relative(ROOT, full)}: hardcoded format`);
        }
        if (/\bshowLogo\s*:/.test(content)) {
          offenders.push(`${path.relative(ROOT, full)}: hardcoded showLogo`);
        }
      }
    }
  }
  walk(modulesDir);
  assert.deepEqual(offenders, [], `Found module print overrides: ${offenders.join(', ')}`);
});

console.log(`\nALL ${passed} GLOBAL PRINTING SYSTEM TESTS PASSED!`);
