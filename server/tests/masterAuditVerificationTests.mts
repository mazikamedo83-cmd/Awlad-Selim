import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildCustomerConsolidatedHtml,
  buildDualInvoiceDocuments,
  buildRepPreparationHtml,
  DEFAULT_CUSTOMER_PRINT_SETTINGS,
  DEFAULT_REP_PRINT_SETTINGS,
} from '../../src/utils/dualInvoicePrint.ts';
import {
  normalizeThermalPrinterSettings,
} from '../../src/utils/thermalPrinterConfig.ts';
import { setActiveLanguageRuntime, translateSystemEntityName } from '../../src/i18n/translator.ts';
import type { Invoice, Product, ProductGroup } from '../../src/types/index.ts';

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

await test('1. Main Cashbox translation preserves الخزينة الرئيسية and supports الدرج', () => {
  setActiveLanguageRuntime('en');
  try {
    assert.equal(translateSystemEntityName('الخزينة الرئيسية'), 'Main Cashbox');
    assert.equal(translateSystemEntityName('الدرج'), 'Main Drawer');
  } finally {
    setActiveLanguageRuntime('ar');
  }
  assert.equal(translateSystemEntityName('الدرج'), 'الدرج');
  const authSrc = fs.readFileSync(path.resolve('server/db/stores/authStore.js'), 'utf8');
  const jsonSrc = fs.readFileSync(path.resolve('server/db/jsonLedger.js'), 'utf8');
  assert.ok(authSrc.includes("VALUES ('cb-main', 'الدرج'"), 'authStore bootstrap must name cb-main الدرج');
  assert.ok(jsonSrc.includes("name: 'الدرج'"), 'jsonLedger default seed must name cb-main الدرج');
});

await test('2. allowCustomerPriceView defaults to TRUE (not Boolean(undefined)) across marketing, invoices, and customers', () => {
  const mkt = fs.readFileSync(path.resolve('server/db/stores/marketingStore.js'), 'utf8');
  const invRoute = fs.readFileSync(path.resolve('server/routes/invoices.js'), 'utf8');
  const custRoute = fs.readFileSync(path.resolve('server/routes/customers.js'), 'utf8');
  assert.equal(mkt.includes('Boolean(mobileCfg.allowCustomerPriceView)'), false);
  assert.equal(invRoute.includes('Boolean(settings.mobileConfig?.allowCustomerPriceView)'), false);
  assert.equal(custRoute.includes('Boolean(settings.mobileConfig?.allowCustomerPriceView)'), false);
  assert.ok(mkt.includes('mobileCfg.allowCustomerPriceView !== false'));
  assert.ok(invRoute.includes('settings.mobileConfig?.allowCustomerPriceView !== false'));
  assert.ok(custRoute.includes('settings.mobileConfig?.allowCustomerPriceView !== false'));
  assert.ok(mkt.includes('db.settings?.mobileConfig || {}'), 'JSON mode must fallback to db.settings.mobileConfig');
});

await test('3. Dual Invoice strictly enforces 4-column customer privacy (Group | Qty 20 | Unit | Total 300.00) while rep copy keeps full detail', () => {
  const groups: ProductGroup[] = [
    { id: 'grp-snacks', name: 'شيبسي وسناكس', sortOrder: 1, status: 'active' } as ProductGroup,
  ];
  const products: Product[] = [
    { id: 'p-flam', name: 'شيبسي فلامنجو حار', brand: 'شيبسي', groupId: 'grp-snacks', baseUnit: 'قطعة', purchasePrice: 10, sellingPrice: 15, stockPerWarehouse: {}, status: 'active' } as unknown as Product,
    { id: 'p-chip', name: 'شيبسي طماطم عائلي', brand: 'شيبسي', groupId: 'grp-snacks', baseUnit: 'قطعة', purchasePrice: 10, sellingPrice: 15, stockPerWarehouse: {}, status: 'active' } as unknown as Product,
  ];
  const inv: Invoice = {
    id: 'inv-dual-1',
    invoiceNumber: 'INV-2026-9991',
    type: 'sales',
    date: '2026-12-22',
    customerId: 'c-1',
    customerName: 'عميل تجارتي',
    warehouseId: 'wh-1',
    warehouseName: 'المستودع الرئيسي',
    subtotal: 300,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 300,
    paidAmount: 100,
    remainingAmount: 200,
    paymentType: 'partial',
    status: 'confirmed',
    items: [
      { productId: 'p-flam', productName: 'شيبسي فلامنجو حار', unit: 'قطعة', unitFactor: 1, quantity: 10, unitPrice: 15, discount: 0, total: 150 },
      { productId: 'p-chip', productName: 'شيبسي طماطم عائلي', unit: 'قطعة', unitFactor: 1, quantity: 10, unitPrice: 15, discount: 0, total: 150 },
    ],
  } as unknown as Invoice;

  const bundle = buildDualInvoiceDocuments(inv, {
    products,
    productGroups: groups,
    groupBy: 'department',
    lang: 'ar',
    currencyLabel: 'ج.م',
  });

  // Strict 4-column customer consolidated invoice must NEVER leak individual item names or unit prices
  const deptOnlyHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, null, { format: 'thermal80', lang: 'ar' });
  assert.equal(deptOnlyHtml.includes('شيبسي فلامنجو حار'), false, 'Customer invoice must preserve strict group-only privacy');
  assert.equal(deptOnlyHtml.includes('شيبسي طماطم عائلي'), false, 'Customer invoice must preserve strict group-only privacy');
  assert.ok(deptOnlyHtml.includes('شيبسي وسناكس'));
  assert.ok(deptOnlyHtml.includes('المجموعة'));
  assert.ok(deptOnlyHtml.includes('إجمالي الكمية'));
  assert.ok(deptOnlyHtml.includes('الوحدة'));
  assert.ok(deptOnlyHtml.includes('إجمالي القيمة'));
  assert.equal(bundle.customerInvoice.rows[0]?.totalQtyDisplay, 20);
  assert.ok(deptOnlyHtml.includes('300.00'));

  // Rep preparation copy keeps full item-level breakdown
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, null, { format: 'thermal80', lang: 'ar' });
  assert.ok(repHtml.includes('شيبسي فلامنجو حار'));
  assert.ok(repHtml.includes('شيبسي طماطم عائلي'));
  assert.ok(repHtml.includes('300.00'));
});

await test('4. Independent Rep vs Customer thermal printSettings visibly apply to generated HTML', () => {
  const cfg = normalizeThermalPrinterSettings({
    paperWidthMm: 80,
    printableWidthMm: 72,
  });

  const repSettings = {
    ...DEFAULT_REP_PRINT_SETTINGS,
    marginTopMm: 4.5,
    marginRightMm: 3,
    marginBottomMm: 14,
    marginLeftMm: 2.5,
    fontSizePx: 12.5,
    spacingPx: 14,
    tableToTotalsSpacingPx: 16,
    textAlign: 'center' as const,
  };

  const customerSettings = {
    ...DEFAULT_CUSTOMER_PRINT_SETTINGS,
    marginTopMm: 1,
    marginRightMm: 1,
    marginBottomMm: 7,
    marginLeftMm: 1,
    fontSizePx: 9.5,
    textAlign: 'right' as const,
  };

  const inv: Invoice = {
    id: 'inv-thm-1',
    invoiceNumber: 'INV-THM-1',
    type: 'sales',
    date: '2026-12-22',
    customerName: 'عميل حراري',
    warehouseId: 'wh-1',
    warehouseName: 'المستودع الرئيسي',
    subtotal: 150,
    discountTotal: 0,
    taxTotal: 0,
    grandTotal: 150,
    paidAmount: 150,
    remainingAmount: 0,
    paymentType: 'cash',
    status: 'confirmed',
    items: [
      { productId: 'p-1', productName: 'صنف حراري', unit: 'قطعة', unitFactor: 1, quantity: 10, unitPrice: 15, discount: 0, total: 150 },
    ],
  } as unknown as Invoice;

  const bundle = buildDualInvoiceDocuments(inv, { lang: 'ar', currencyLabel: 'ج.م' });
  const repHtml = buildRepPreparationHtml(bundle.repInvoice, null, {
    format: 'thermal80',
    lang: 'ar',
    printableWidthMm: cfg.printableWidthMm,
    printSettings: repSettings,
  });
  const custHtml = buildCustomerConsolidatedHtml(bundle.customerInvoice, null, {
    format: 'thermal80',
    lang: 'ar',
    printableWidthMm: cfg.printableWidthMm,
    printSettings: customerSettings,
  });

  assert.ok(repHtml.includes('padding: 4.5mm 3mm 14mm 2.5mm'), 'Rep layout margins must apply');
  assert.ok(repHtml.includes('font-size: 12.5px'), 'Rep layout font size must apply');
  assert.ok(repHtml.includes('text-align: center'), 'Rep layout alignment must apply');
  assert.ok(repHtml.includes('margin-bottom: 14px'), 'Rep header-to-table gap must apply');
  assert.ok(repHtml.includes('margin-top: 16px'), 'Rep table-to-totals gap must apply');

  assert.ok(custHtml.includes('padding: 1mm 1mm 7mm 1mm'), 'Customer layout margins must remain independent');
  assert.ok(custHtml.includes('font-size: 9.5px'), 'Customer layout font size must remain independent');
  assert.ok(custHtml.includes('text-align: right'), 'Customer layout alignment must remain independent');
});

await test('5. Auto personal cashbox in JSON mode is idempotent, linked to employee/user, and preserved on deactivation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-master-audit-'));
  const prevTejartyDir = process.env.TEJARTY_DATA_DIR;
  const prevAwladDir = process.env.AWLAD_DATA_DIR;
  const prevDbUrl = process.env.DATABASE_URL;
  process.env.TEJARTY_DATA_DIR = tmpDir;
  process.env.AWLAD_DATA_DIR = tmpDir;
  delete process.env.DATABASE_URL;
  try {
    const { readJsonDatabase, writeJsonDatabase } = await import('../db/jsonLedger.js');
    const { createAdminUser, addEmployee, updateEmployee } = await import('../db/stores/inventoryAdminStore.js');

    const db0 = readJsonDatabase();
    assert.equal(db0.cashboxes.find((c: { id: string }) => c.id === 'cb-main')?.name, 'الدرج');
    writeJsonDatabase(db0);

    const adminActor: any = { id: 'usr-admin', fullName: 'المدير العام', username: 'admin', role: 'admin', permissions: { canManageUsers: true } };
    const createdUser = await createAdminUser(
      {
        username: 'emp_test_1',
        fullName: 'أحمد الموظف',
        password: 'Password123!',
        role: 'sales',
        isActive: true,
      },
      adminActor
    );
    const createdEmp = await addEmployee(
      {
        name: 'أحمد الموظف',
        jobTitle: 'مبيعات',
        phone: '01012345678',
        userId: createdUser.id,
        status: 'active',
      },
      adminActor
    );

    const db1 = readJsonDatabase();
    const empCashboxes1 = db1.cashboxes.filter(
      (c: { employeeId?: string; subtype?: string }) =>
        c.employeeId === createdEmp.id && c.subtype === 'employee_cashbox'
    );
    assert.equal(empCashboxes1.length, 1, 'Exactly one personal employee_cashbox must exist');
    assert.equal(empCashboxes1[0].isPrimary, false, 'Personal employee_cashbox must never be primary');
    assert.equal(empCashboxes1[0].responsibleUserId, createdUser.id, 'Personal employee_cashbox must link to userId');

    // Deactivate -> cashbox must NOT be deleted
    await updateEmployee(createdEmp.id, { status: 'inactive' }, adminActor);
    const db2 = readJsonDatabase();
    const empCashboxes2 = db2.cashboxes.filter(
      (c: { employeeId?: string; subtype?: string }) =>
        c.employeeId === createdEmp.id && c.subtype === 'employee_cashbox'
    );
    assert.equal(empCashboxes2.length, 1, 'Deactivating employee must preserve personal cashbox');

    // Reactivate -> must NOT duplicate
    await updateEmployee(createdEmp.id, { status: 'active' }, adminActor);
    const db3 = readJsonDatabase();
    const empCashboxes3 = db3.cashboxes.filter(
      (c: { employeeId?: string; subtype?: string }) =>
        c.employeeId === createdEmp.id && c.subtype === 'employee_cashbox'
    );
    assert.equal(empCashboxes3.length, 1, 'Reactivating employee must never duplicate personal cashbox');
  } finally {
    if (prevTejartyDir === undefined) delete process.env.TEJARTY_DATA_DIR;
    else process.env.TEJARTY_DATA_DIR = prevTejartyDir;
    if (prevAwladDir === undefined) delete process.env.AWLAD_DATA_DIR;
    else process.env.AWLAD_DATA_DIR = prevAwladDir;
    if (prevDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDbUrl;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

console.log(`\nALL ${passed} MASTER AUDIT VERIFICATION TESTS PASSED`);
