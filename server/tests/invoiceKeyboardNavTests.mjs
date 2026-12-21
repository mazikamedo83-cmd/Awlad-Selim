import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');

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

console.log('\n=== TEJARTY STORE Invoice Keyboard Navigation & Dashboard Shortcuts Tests ===');

test('1. ProductSearchSelect isolates ArrowDown/ArrowUp/Enter with preventDefault + stopPropagation', () => {
  const src = read('src/components/common/ProductSearchSelect.tsx');
  assert.ok(src.includes("if (!isOpen && (e.key === 'ArrowDown' || e.key === 'Enter'))"), 'Handles opening dropdown');
  const openBlock = src.slice(src.indexOf('const handleKeyDown'), src.indexOf('return (', src.indexOf('const handleKeyDown')));
  const arrowDownMatches = openBlock.match(/e\.stopPropagation\(\);/g) || [];
  assert.ok(arrowDownMatches.length >= 4, `Expected stopPropagation on open/ArrowDown/ArrowUp/Enter/Escape, got ${arrowDownMatches.length}`);
});

test('2. EditableItemGrid supports ArrowUp/ArrowDown row nav, RTL/LTR arrows, Enter advance, and guards unit select & contextMenu', () => {
  const src = read('src/components/common/EditableItemGrid.tsx');
  assert.ok(src.includes('if (contextMenu !== null) return;'), 'Must not hijack arrows while context menu is open');
  assert.ok(src.includes("if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && colName !== 'unit')"), 'Must preserve native unit <select> arrows');
  assert.ok(src.includes('focusSameColumnInRow(nextRowIdx, colName);'), 'Must jump between rows in same column');
  assert.ok(src.includes('focusAdjacentGridControl(e.currentTarget as HTMLElement, 1);'), 'Enter advances across qty/price/discount cells');
  assert.ok(src.includes('onGridAdvanceOut();'), 'Enter on last cell invokes onGridAdvanceOut to add next item');
});

test('3. Both NewSaleInvoiceModal and PurchaseInvoicesView wire onAddNewItem & onGridAdvanceOut to product search', () => {
  const sale = read('src/components/modules/sales/NewSaleInvoiceModal.tsx');
  const purchase = read('src/components/modules/purchases/PurchaseInvoicesView.tsx');
  assert.ok(sale.includes('onAddNewItem=') && sale.includes('onGridAdvanceOut='), 'NewSaleInvoiceModal must wire both onAddNewItem and onGridAdvanceOut');
  assert.ok(purchase.includes('onAddNewItem=') && purchase.includes('onGridAdvanceOut='), 'PurchaseInvoicesView must wire both onAddNewItem and onGridAdvanceOut');
});

test('4. DashboardView includes Add Product and Record Expense shortcuts with proper permissions', () => {
  const dash = read('src/components/modules/dashboard/DashboardView.tsx');
  assert.ok(dash.includes("id: 'add_product'") && dash.includes("t('إضافة صنف', 'Add Product')"), 'Dashboard must include إضافة صنف shortcut');
  assert.ok(dash.includes("action:add_product"), 'إضافة صنف must trigger action:add_product');
  assert.ok(dash.includes("id: 'add_expense'") && dash.includes("t('تسجيل مصروف', 'Record Expense')"), 'Dashboard must include تسجيل مصروف shortcut');
  assert.ok(dash.includes("action:add_expense"), 'تسجيل مصروف must trigger action:add_expense');
});

test('5. SettingsView shows honest manual-only sync runtime status and TS- default prefix', () => {
  const settings = read('src/components/modules/settings/SettingsView.tsx');
  assert.ok(settings.includes('data-testid="manual-sync-runtime-status"'), 'Must render explicit manual-only runtime status');
  assert.ok(settings.includes('يدوي فقط (متوقف في الخلفية)'), 'Must state manual-only runtime behavior clearly');
  assert.ok(!settings.includes("prefix: 'AS-'"), 'Must not use AS- default prefix');
  assert.ok(settings.includes("prefix: 'TS-'"), 'Must use TS- default prefix');
});

console.log(`\nALL INVOICE KEYBOARD NAV & DASHBOARD SHORTCUT TESTS PASSED: ${passed}`);
