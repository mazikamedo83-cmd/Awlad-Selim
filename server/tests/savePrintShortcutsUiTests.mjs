import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const rootDir = process.cwd();
const srcDir = path.join(rootDir, 'src');

const readFile = (relPath) => fs.readFileSync(path.join(rootDir, relPath), 'utf8').replace(/\r\n/g, '\n');

function walkFiles(dirPath) {
  const out = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

console.log('\n=== Save/Print Separation, Direct-Action Shortcuts & Cross-Platform Modal/UI Audit ===');

test('1. Zero combined Save & Print button labels exist anywhere in src/', () => {
  const forbiddenPatterns = [
    /حفظ وطباعة/,
    /Save\s*&\s*Print/i,
    /Save\s+and\s+Print/i,
    /Save\s+Draft\s*&\s*Print/i,
    /حفظ مسودة وطباعة/,
  ];
  const files = walkFiles(srcDir);
  const violations = [];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    for (const pattern of forbiddenPatterns) {
      if (pattern.test(content)) {
        violations.push(`${path.relative(rootDir, file)} matched ${pattern}`);
      }
    }
  }
  assert.deepEqual(violations, [], `Found forbidden combined Save & Print labels:\n${violations.join('\n')}`);
});

test('2. DocumentActionFooter enforces independent Save, saved-only Print, anti-duplicate lock, saved doc banner, and RBAC reasons', () => {
  const footer = readFile('src/components/common/DocumentActionFooter.tsx');

  assert.ok(footer.includes('const hasSavedCleanDoc = Boolean(savedDoc && !isDirtyAfterSave);'), 'Must require clean saved snapshot before printing');
  assert.ok(footer.includes('const blockRepeatSave = hasSavedCleanDoc && !(allowSaveWhenSavedDraft && savedDoc?.isDraft);'), 'Must block duplicate repeat saves of unchanged saved doc');
  assert.ok(footer.includes('const saveBlocked = isSaving || !canSave || saveDisabled || blockRepeatSave;'), 'Save button must block while saving, lacking permission, disabled, or already saved cleanly');
  assert.ok(footer.includes('const printBlocked = isSaving || !hasSavedCleanDoc || !canPrint;'), 'Print button must remain disabled until clean save & RBAC print permission');
  assert.ok(footer.includes('data-saved-doc-banner="true"'), 'Must render saved document number & status banner');
  assert.ok(footer.includes('data-doc-save-btn="true"'), 'Must expose data-doc-save-btn');
  assert.ok(footer.includes('data-doc-print-btn="true"'), 'Must expose data-doc-print-btn');
  assert.ok(footer.includes('!canSave && saveDisabledReason'), 'Must explain save permission block');
});

test('3. Modal.tsx & design-system.css enforce responsive 92dvh flex layout, scrollable body, and safe-area sticky footer', () => {
  const modal = readFile('src/components/common/Modal.tsx');
  const css = readFile('src/styles/design-system.css');

  assert.ok(modal.includes('max-h-[92dvh] flex flex-col'), 'Modal must constrain height to 92dvh flex column');
  assert.ok(modal.includes('shrink-0 flex items-center justify-between'), 'Modal header must stay sticky via shrink-0');
  assert.ok(modal.includes('flex-1 min-h-0 overflow-y-auto'), 'Modal body must scroll cleanly inside flex container');
  assert.ok(modal.includes('shrink-0 border-t') && modal.includes('--awlad-safe-bottom'), 'Modal footer must stay sticky with safe-area bottom spacing');
  assert.ok(css.includes('--awlad-safe-bottom: env(safe-area-inset-bottom, 0px);'), 'design-system.css must define safe-area bottom var');

  // Verify zero legacy max-h-[90vh] raw modals remain in src/
  const files = walkFiles(srcDir);
  const old90vh = [];
  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    if (content.includes('max-h-[90vh]')) {
      old90vh.push(path.relative(rootDir, file));
    }
  }
  assert.deepEqual(old90vh, [], `Legacy max-h-[90vh] modals remain in: ${old90vh.join(', ')}`);
});

test('4. Direct-action shortcuts exist in ShortcutsContext, Header (Windows/Web), and StaffMobileShell (Android/Mobile) without auto-saving', () => {
  const shortcuts = readFile('src/context/ShortcutsContext.tsx');
  const header = readFile('src/components/layout/Header.tsx');
  const staffShell = readFile('src/components/modules/mobile/StaffMobileShell.tsx');

  for (const actionId of [
    'action:new_sale_invoice',
    'action:new_purchase_invoice',
    'action:new_sales_return',
    'action:new_purchase_return',
    'action:new_stock_transfer',
    'action:new_damaged_stock',
    'action:new_customer',
    'action:add_product',
    'action:add_expense',
    'action:save_invoice',
    'action:print_document',
  ]) {
    assert.ok(shortcuts.includes(actionId), `ShortcutsContext missing ${actionId}`);
  }

  // Triggering a direct-action shortcut opens target screen / queues pending modal, never mutating DB
  assert.ok(shortcuts.includes('pendingActionsRef.current.add(actionId);'), 'ShortcutsContext must queue pending UI action for unopened target pages');
  assert.ok(shortcuts.includes("hasPermission(def.permission)"), 'ShortcutsContext must RBAC-filter shortcut catalog');

  assert.ok(header.includes("triggerAction('action:new_sale_invoice')"), 'Header must route New Sale shortcut directly');
  assert.ok(header.includes("triggerAction('action:new_purchase_invoice')"), 'Header must route New Purchase shortcut directly');
  assert.ok(header.includes("triggerAction('action:new_stock_transfer')"), 'Header must route Stock Transfer shortcut directly');
  assert.ok(header.includes("triggerAction('action:add_expense')"), 'Header must route Expense shortcut directly');

  assert.ok(staffShell.includes("shortcuts.triggerAction('action:new_sale_invoice')"), 'StaffMobileShell must route Sales Invoice shortcut directly');
  assert.ok(staffShell.includes("shortcuts.triggerAction('action:new_sales_return')"), 'StaffMobileShell must route Sales Return shortcut directly');
  assert.ok(staffShell.includes("shortcuts.triggerAction('action:new_purchase_invoice')"), 'StaffMobileShell must route Purchase Invoice shortcut directly');
  assert.ok(staffShell.includes("shortcuts.triggerAction('action:new_purchase_return')"), 'StaffMobileShell must route Purchase Return shortcut directly');
  assert.ok(staffShell.includes("shortcuts.triggerAction('action:new_damaged_stock')"), 'StaffMobileShell must route Damaged Stock shortcut directly');
});

test('5. All major desktop and mobile document modules wire DocumentActionFooter & RBAC Print checks cleanly', () => {
  const desktopModules = [
    'src/components/modules/sales/NewSaleInvoiceModal.tsx',
    'src/components/modules/sales/SalesInvoicesView.tsx',
    'src/components/modules/purchases/PurchaseInvoicesView.tsx',
    'src/components/modules/returns/ReturnsView.tsx',
    'src/components/modules/finance/CashOperationModal.tsx',
    'src/components/modules/finance/FinanceView.tsx',
    'src/components/modules/cheques/ChequesView.tsx',
    'src/components/modules/personal/PersonalAccountsView.tsx',
    'src/components/modules/inventory/StockTransfersView.tsx',
    'src/components/modules/inventory/StockCountView.tsx',
    'src/components/modules/inventory/InventoryView.tsx',
    'src/components/modules/customers/CustomersView.tsx',
    'src/components/modules/suppliers/SuppliersView.tsx',
    'src/components/modules/representatives/RepTransferView.tsx',
    'src/components/modules/employees/EmployeesView.tsx',
    'src/components/modules/orders/CustomerRepOrdersView.tsx',
  ];

  for (const rel of desktopModules) {
    const content = readFile(rel);
    assert.ok(content.includes('DocumentActionFooter'), `${rel} must use unified DocumentActionFooter`);
  }

  for (const rel of [
    'src/components/modules/mobile/RepPortal.tsx',
    'src/components/modules/mobile/MobileAddProductModal.tsx',
  ]) {
    const content = readFile(rel);
    assert.ok(content.includes('DocumentActionFooter'), `${rel} mobile module must use DocumentActionFooter`);
  }

  const mobilePortal = readFile('src/components/modules/mobile/MobilePortal.tsx');
  assert.ok(mobilePortal.includes('max-h-[92dvh] flex flex-col overflow-hidden'), 'MobilePortal modal must use responsive 92dvh flex layout');

  const customerPortal = readFile('src/components/modules/mobile/CustomerPortal.tsx');
  assert.ok(customerPortal.includes("hasPermission('canPrint')"), 'CustomerPortal must check canPrint RBAC permission');

  const repPortal = readFile('src/components/modules/mobile/RepPortal.tsx');
  assert.ok(repPortal.includes("const canPrintDoc = isAdmin || hasPermission('canPrint');"), 'RepPortal must enforce canPrint RBAC flag');
  assert.ok(repPortal.includes('disabled={!canPrintDoc}'), 'RepPortal inline print actions must respect canPrintDoc');
  assert.ok(!repPortal.includes('andPrint'), 'RepPortal must have zero coupled andPrint parameters');
  assert.ok(!/bg-emerald-(600|700)/.test(repPortal), 'RepPortal primary CTA buttons must follow AWLAD SELIM Navy palette instead of emerald-600/700');
});

console.log(`\n[Save/Print & Shortcuts UI Audit] ${passed} checks passed.\n`);
