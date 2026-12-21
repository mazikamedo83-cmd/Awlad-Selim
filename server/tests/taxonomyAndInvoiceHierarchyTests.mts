import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

// Isolate JSON ledger & media directories inside a temporary directory
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-tax-inv-'));
process.env.STORAGE_MODE = 'json';
process.env.JSON_DB_PATH = path.join(TMP_DIR, 'db.json');
process.env.DATA_DIR = TMP_DIR;
process.env.TEJARTY_DATA_DIR = TMP_DIR;
process.env.AWLAD_DATA_DIR = TMP_DIR;
process.env.MEDIA_DIR = path.join(TMP_DIR, 'media');
process.env.TAXONOMY_MEDIA_DIR = path.join(TMP_DIR, 'media');

const {
  resolveTaxonomyImageInput,
  findStoredTaxonomyImageFile,
  deleteStoredTaxonomyImageFiles,
}: any = await import('../utils/taxonomyMedia.js');
const { hasGranularPermission }: any = await import('../db/stores/mode.js');
const {
  createProductGroup,
  updateProductGroup,
  deleteProductGroup,
  reorderProductGroups,
  listProductGroups,
  createCategory,
  updateCategory,
  deleteCategory,
  reorderProductCategories,
  listCategories,
  createProduct,
  listProducts,
}: any = await import('../db/stores/catalogStore.js');

const VALID_PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41,
  0x54, 0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00,
  0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d,
  0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e,
  0x44, 0xae, 0x42, 0x60, 0x82,
]);
const VALID_PNG_DATA_URL = `data:image/png;base64,${VALID_PNG_BYTES.toString('base64')}`;
const FAKE_PNG_DATA_URL = `data:image/png;base64,${Buffer.from('<svg>not a png</svg>').toString('base64')}`;

const adminActor = {
  id: 'USR-ADMIN',
  fullName: 'مدير النظام',
  role: 'admin',
  permissions: {},
};

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    console.error(`  [FAIL] ${name}`);
    console.error(err);
    throw err;
  }
}

try {
  await test('1. Taxonomy media persists independently, rejects spoofed magic bytes, and deletes cleanly', () => {
    const grpUrl = resolveTaxonomyImageInput('groups', 'GRP-TEST-1', { image: VALID_PNG_DATA_URL }, null);
    assert.ok(grpUrl && grpUrl.startsWith('/api/products/groups/GRP-TEST-1/image?v='), `Unexpected group image URL: ${grpUrl}`);

    const catUrl = resolveTaxonomyImageInput('categories', 'CAT-TEST-1', { image: VALID_PNG_DATA_URL }, null);
    assert.ok(catUrl && catUrl.startsWith('/api/products/categories/CAT-TEST-1/image?v='), `Unexpected category image URL: ${catUrl}`);

    assert.ok(findStoredTaxonomyImageFile('groups', 'GRP-TEST-1'), 'Group image file must exist on disk');
    assert.ok(findStoredTaxonomyImageFile('categories', 'CAT-TEST-1'), 'Category image file must exist on disk');
    assert.equal(findStoredTaxonomyImageFile('groups', '../escape'), null, 'Path traversal must be rejected');

    assert.throws(
      () => resolveTaxonomyImageInput('groups', 'GRP-BAD', { image: FAKE_PNG_DATA_URL }, null),
      'Spoofed non-PNG image bytes must be rejected'
    );

    const cleared = resolveTaxonomyImageInput('groups', 'GRP-TEST-1', { clearImage: true }, grpUrl);
    assert.equal(cleared, null);
    assert.equal(findStoredTaxonomyImageFile('groups', 'GRP-TEST-1'), null, 'Cleared image must be deleted from disk');

    deleteStoredTaxonomyImageFiles('categories', 'CAT-TEST-1');
    assert.equal(findStoredTaxonomyImageFile('categories', 'CAT-TEST-1'), null, 'Deleted category image must be removed');
  });

  await test('2. Schema v28 migration adds independent image, sort_order, and updated_at columns + indexes', () => {
    const schema = read('server/db/schema.sql');
    const pg = read('server/db/postgres.js');
    assert.ok(schema.includes('ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS image TEXT;'));
    assert.ok(schema.includes('ALTER TABLE product_groups ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;'));
    assert.ok(schema.includes('ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS image TEXT;'));
    assert.ok(schema.includes('ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS sort_order INT NOT NULL DEFAULT 0;'));
    assert.ok(schema.includes('ALTER TABLE product_categories ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();'));
    assert.ok(schema.includes('idx_product_groups_sort_order'));
    assert.ok(schema.includes('idx_product_categories_group_sort'));
    assert.ok(pg.includes('09f_v28_taxonomy_images_and_sort_order'));
  });

  await test('3. Granular RBAC helper is backward-compatible when undefined and strictly denies when false', () => {
    assert.equal(hasGranularPermission({ role: 'admin', permissions: { canManageCategories: false } }, 'canManageCategories', 'canManageInventory'), true);
    assert.equal(hasGranularPermission({ role: 'employee', permissions: { canManageInventory: true } }, 'canManageCategories', 'canManageInventory'), true);
    assert.equal(hasGranularPermission({ role: 'employee', permissions: { canManageInventory: true, canManageCategories: false } }, 'canManageCategories', 'canManageInventory'), false);
    assert.equal(hasGranularPermission({ role: 'employee', permissions: { canManageInventory: false, canManageCategories: true } }, 'canManageCategories', 'canManageInventory'), true);
    assert.equal(hasGranularPermission({ role: 'employee', permissions: { canView: true, canViewCustomerPriceHistory: false } }, 'canViewCustomerPriceHistory', 'canView'), false);
    assert.equal(hasGranularPermission({ role: 'employee', permissions: { canDelete: true, canCancelInvoice: false } }, 'canCancelInvoice', 'canDelete'), false);
  });

  await test('4. Hierarchy CRUD, independent images, duplicate prevention, reorder, move cascade, and delete protection', async () => {
    const g1 = await createProductGroup({ name: 'مشروبات', image: VALID_PNG_DATA_URL }, adminActor);
    const g2 = await createProductGroup({ name: 'مخبوزات' }, adminActor);
    assert.ok(g1.image && g1.image.includes(`/api/products/groups/${g1.id}/image`), 'Dept 1 must store its own image');
    assert.ok(!g2.image, 'Dept 2 must NOT auto-inherit any image');

    // Duplicate prevention
    await assert.rejects(() => createProductGroup({ name: 'مشروبات' }, adminActor));

    // Manual reordering
    await reorderProductGroups([g2.id, g1.id], adminActor);
    const groupsAfterReorder = await listProductGroups();
    assert.deepEqual(groupsAfterReorder.map((g: any) => g.id), [g2.id, g1.id]);

    // Level 2 group under g1 with its own image
    const c1 = await createCategory({ name: 'عصائر', groupId: g1.id, image: VALID_PNG_DATA_URL }, adminActor);
    const c2 = await createCategory({ name: 'مياه', groupId: g1.id }, adminActor);
    assert.ok(c1.image && c1.image.includes(`/api/products/categories/${c1.id}/image`));
    assert.ok(!c2.image);

    await reorderProductCategories([c2.id, c1.id], adminActor);
    const catsAfterReorder = await listCategories();
    assert.deepEqual(catsAfterReorder.map((c: any) => c.id), [c2.id, c1.id]);

    // Product linked to g1 / c1 (one single record, independent wholesale & retail prices, shared stock)
    const prod = await createProduct(
      {
        code: 'SKU-T1',
        name: 'عصير تفاح 1 لتر',
        groupId: g1.id,
        categoryId: c1.id,
        baseUnit: 'عبوة',
        purchasePrice: 12,
        sellingPrice: 15,
        wholesaleSellingPrice: 15,
        retailSellingPrice: 20,
        stockPerWarehouse: { 'WH-MAIN': 10 },
      },
      adminActor
    );
    assert.equal(prod.groupId, g1.id);
    assert.equal(prod.categoryId, c1.id);
    assert.equal(prod.wholesaleSellingPrice, 15);
    assert.equal(prod.retailSellingPrice, 20);

    // Move Level 2 group from g1 to g2 -> linked product must cascade safely!
    await updateCategory(c1.id, { groupId: g2.id }, adminActor);
    const prodsAfterMove = await listProducts();
    const movedProd = prodsAfterMove.find((p: any) => p.id === prod.id);
    assert.equal(movedProd.groupId, g2.id, 'Product groupId must cascade when group moves');
    assert.equal(movedProd.groupName, 'مخبوزات', 'Product groupName must cascade when group moves');

    // Block deletion when linked children or products exist
    await assert.rejects(() => deleteCategory(c1.id, adminActor), 'Category with linked product cannot be deleted');
    await assert.rejects(() => deleteProductGroup(g2.id, adminActor), 'Department with linked group/product cannot be deleted');

    // Deleting image via canChangeTaxonomyImages: false must be rejected
    const restrictedActor = {
      id: 'USR-REST',
      fullName: 'موظف مقيد',
      role: 'employee',
      permissions: { canManageInventory: true, canManageCategories: true, canChangeTaxonomyImages: false },
    };
    await assert.rejects(
      () => updateProductGroup(g1.id, { clearImage: true }, restrictedActor),
      'User with canChangeTaxonomyImages=false must be blocked from changing department image'
    );
  });

  await test('5. UI contracts: CustomerLastPricesBar (date, price, qty, unit, invoice # - no barcode), CustomerPortal 3-col cards, QuickAdd purchase/sale modes, NewSale RBAC', () => {
    const bar = read('src/components/common/CustomerLastPricesBar.tsx');
    assert.ok(bar.includes('التاريخ') && bar.includes('سعر الوحدة'), 'CustomerLastPricesBar must show Date & Unit Price headers');
    assert.ok(bar.includes('الكمية') && bar.includes('الوحدة') && bar.includes('رقم الفاتورة'), 'CustomerLastPricesBar must show Qty, Unit & Invoice # headers');
    assert.ok(bar.includes('entry.quantity'), 'CustomerLastPricesBar must display quantity');
    assert.ok(bar.includes('entry.unit'), 'CustomerLastPricesBar must display unit');
    assert.ok(bar.includes('entry.invoiceNumber'), 'CustomerLastPricesBar must display invoice number');
    assert.ok(!bar.includes('entry.barcode') && !bar.includes('الباركود'), 'CustomerLastPricesBar must NOT display barcode');

    const portal = read('src/components/modules/mobile/CustomerPortal.tsx');
    assert.ok(portal.includes('grid-cols-3'), 'CustomerPortal must use 3-column grid');
    assert.ok(portal.includes('rounded-2xl'), 'CustomerPortal must use rounded white cards');
    assert.ok(portal.includes('g.status !== \'suspended\''), 'CustomerPortal must hide suspended departments');
    assert.ok(portal.includes('c.status !== \'suspended\''), 'CustomerPortal must hide suspended groups');
    assert.ok(portal.includes('ov?.imageUrl || cat.image || \'\''), 'CustomerPortal must use independent group image without product fallback');

    const quickAdd = read('src/components/common/QuickAddProductModal.tsx');
    assert.ok(quickAdd.includes("mode?: 'default' | 'purchase' | 'sale'"));
    assert.ok(quickAdd.includes('onPurchaseProductCreated'));
    assert.ok(quickAdd.includes('livePurchaseLineTotal'));
    assert.ok(quickAdd.includes("const effectiveAllowOpeningStock = mode === 'default' && allowOpeningStock;"));

    const salesModal = read('src/components/modules/sales/NewSaleInvoiceModal.tsx');
    assert.ok(salesModal.includes('mode="sale"'), 'Sales invoice QuickAdd must use mode="sale"');
    assert.ok(salesModal.includes('allowOpeningStock={false}'), 'Sales invoice QuickAdd must forbid opening stock');
    assert.ok(salesModal.includes('allowDiscountEdit={canApplyDiscount}'), 'Sales invoice must gate discounts by canApplyDiscount');
    assert.ok(salesModal.includes('canViewPriceHistory &&'), 'Sales invoice must gate customer price history bar');

    const purchaseView = read('src/components/modules/purchases/PurchaseInvoicesView.tsx');
    assert.ok(purchaseView.includes('mode="purchase"'));
    assert.ok(purchaseView.includes('onPurchaseProductCreated'));
    assert.ok(purchaseView.includes('setItems((prev) => [...prev, newLine])'));
  });

  await test('6. Server route & invoice store enforce granular RBAC guards in PG and JSON modes', () => {
    const prodRoutes = read('server/routes/products.js');
    const invRoutes = read('server/routes/invoices.js');
    const custRoutes = read('server/routes/customers.js');
    const invStore = read('server/db/stores/invoicesStore.js');

    assert.ok(prodRoutes.includes("requireManageCategories"), 'products routes must guard taxonomy writes');
    assert.ok(prodRoutes.includes("GET /groups/:id/image") || prodRoutes.includes("'/groups/:id/image'"));
    assert.ok(prodRoutes.includes("'/categories/:id/image'"));
    assert.ok(prodRoutes.includes("'/groups/reorder'"));
    assert.ok(prodRoutes.includes("'/categories/reorder'"));
    assert.ok(invRoutes.includes("'canCancelInvoice'"), 'invoices cancel route must enforce canCancelInvoice');
    assert.ok(custRoutes.includes("'canViewCustomerPriceHistory'"), 'customers price history route must enforce canViewCustomerPriceHistory');
    assert.ok(invStore.includes('assertSalesPricingPermissionsPgTx'));
    assert.ok(invStore.includes('assertSalesPricingPermissionsJsonTx'));
    assert.ok(invStore.includes('FORBIDDEN_DISCOUNT'));
    assert.ok(invStore.includes('FORBIDDEN_EDIT_SALE_PRICE'));
  });

  console.log(`\nALL TAXONOMY & INVOICE HIERARCHY TESTS PASSED: ${passed}`);
} finally {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
