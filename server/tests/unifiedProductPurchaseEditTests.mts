import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..', '..');

// Isolate media directories while exercising the PostgreSQL store path.
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'tejarty-unified-prod-'));
process.env.DATA_DIR = TMP_DIR;
process.env.TEJARTY_DATA_DIR = TMP_DIR;
process.env.AWLAD_DATA_DIR = TMP_DIR;
process.env.MEDIA_DIR = path.join(TMP_DIR, 'media');
process.env.TAXONOMY_MEDIA_DIR = path.join(TMP_DIR, 'media');
process.env.NODE_ENV = 'test';
process.env.DATABASE_URL = '';
delete process.env.STORAGE_MODE;
delete process.env.DB_MODE;
delete process.env.USE_POSTGRES;
const { newDb } = await import('pg-mem');
const { setInjectedPool, initializeSchema } = await import('../db/postgres.js');
const { resetPgModeCache } = await import('../db/stores/mode.js');
const MemPool = newDb({ autoCreateForeignKeyIndices: true }).adapters.createPg().Pool;
const memPool = new MemPool();
const pgPool = {
  query: (sql: string, params?: any[]) => memPool.query(sql, params),
  async connect() { const client = await memPool.connect(); return { query: (sql: string, params?: any[]) => client.query(sql, params), release: () => client.release() }; },
  async end() { await memPool.end(); },
};
setInjectedPool(pgPool);
resetPgModeCache();
const schemaResult = await initializeSchema();
if (!schemaResult?.success) throw new Error('Unified product edit PostgreSQL schema initialization failed: ' + JSON.stringify(schemaResult));
const {
  createProductGroup, updateProductGroup, createCategory, updateCategory,
  createProduct, updateProduct, listCategories, listProducts,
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

const adminActor = {
  id: 'USR-ADMIN',
  fullName: 'مدير النظام',
  role: 'admin',
  permissions: {},
};

const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

let passed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`  [PASS] ${name}`);
}

try {
  let deptId = '';
  let catId = '';
  let prodId = '';

  await test('1. Department edit (name + image + clearImage) cascades name only without altering product prices', async () => {
    const grpRes = await createProductGroup(
      { name: 'الأجهزة الكهربائية', image: VALID_PNG_DATA_URL },
      adminActor
    );
    deptId = grpRes.id;
    assert.ok(deptId);
    assert.ok(grpRes.image);

    const catRes = await createCategory(
      { name: 'خلاطات', groupId: deptId, image: VALID_PNG_DATA_URL },
      adminActor
    );
    catId = catRes.id;
    assert.ok(catId);

    const prod = await createProduct(
      {
        name: 'خلاط ستانلس 1000 واط',
        groupId: deptId,
        categoryId: catId,
        category: 'خلاطات',
        baseUnit: 'قطعة',
        purchasePrice: 500,
        wholesaleSellingPrice: 650,
        retailSellingPrice: 750,
        sellingPrice: 750,
        image: VALID_PNG_DATA_URL,
      },
      adminActor
    );
    prodId = prod.id;
    assert.ok(prodId);

    // Update department name and clear its image
    const updatedGrp = await updateProductGroup(
      deptId,
      { name: 'أجهزة المطبخ', clearImage: true },
      adminActor
    );
    assert.equal(updatedGrp.name, 'أجهزة المطبخ');
    assert.equal(updatedGrp.image || '', '');

    const cats = await listCategories();
    const linkedCat = cats.find((c: any) => c.id === catId);
    assert.equal(linkedCat.groupName, 'أجهزة المطبخ');
    assert.ok(linkedCat.image, 'Group image must remain independent when department image is cleared');

    const prods = await listProducts();
    const linkedProd = prods.find((p: any) => p.id === prodId);
    assert.equal(linkedProd.groupName, 'أجهزة المطبخ');
    assert.equal(linkedProd.purchasePrice, 500, 'Purchase price must not change');
    assert.equal(linkedProd.wholesaleSellingPrice, 650, 'Wholesale price must not change');
    assert.equal(linkedProd.retailSellingPrice, 750, 'Retail price must not change');
    assert.ok(linkedProd.image, 'Product image must remain independent');
  });

  await test('2. Group edit (name + clearImage) cascades name only without altering product prices', async () => {
    const updatedCat = await updateCategory(
      catId,
      { name: 'خلاطات ومحضرات', clearImage: true },
      adminActor
    );
    assert.equal(updatedCat.name, 'خلاطات ومحضرات');
    assert.equal(updatedCat.image || '', '');

    const prods = await listProducts();
    const linkedProd = prods.find((p: any) => p.id === prodId);
    assert.equal(linkedProd.category, 'خلاطات ومحضرات');
    assert.equal(linkedProd.purchasePrice, 500);
    assert.equal(linkedProd.wholesaleSellingPrice, 650);
    assert.equal(linkedProd.retailSellingPrice, 750);
    assert.ok(linkedProd.image, 'Product image must remain independent when group image is cleared');
  });

  await test('3. Full product edit updates product card & clears image without altering historical invoices or stock movements', async () => {
    const pool = pgPool;
    await pool.query(`INSERT INTO warehouses (id, name, code, status) VALUES ('WH-HIST-1','مخزن الاختبار','WH-HIST-1','active')`);
    await pool.query(`INSERT INTO cashboxes (id, name, type, opening_balance, current_balance, is_default) VALUES ('CB-HIST-1','خزينة الاختبار','cashbox',0,0,FALSE)`);
    await pool.query(`INSERT INTO invoices (id, invoice_number, type, date, warehouse_id, warehouse_name, subtotal, grand_total, payment_type, payment_method, cashbox_id, status, created_by)
      VALUES ('INV-HIST-1','PUR-0001','purchase','2026-12-20','WH-HIST-1','مخزن الاختبار',1000,1000,'cash','cash','CB-HIST-1','confirmed','USR-ADMIN')`);
    await pool.query(`INSERT INTO invoice_items (id, invoice_id, product_id, product_name, unit, unit_factor, quantity, unit_price, purchase_price_at_time, discount, total)
      VALUES ('INV-HIST-ITEM-1','INV-HIST-1',$1,'خلاط ستانلس 1000 واط','قطعة',1,2,500,500,0,1000)`, [prodId]);
    await pool.query(`INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_after, created_by)
      VALUES ('MOV-HIST-1','MOV-HIST-1','2026-12-20',$1,'خلاط ستانلس 1000 واط','WH-HIST-1','مخزن الاختبار','purchase',2,'قطعة',1,500,2,'USR-ADMIN')`, [prodId]);

    const updated = await updateProduct(
      prodId,
      {
        name: 'خلاط ستانلس برو 1200 واط',
        baseUnit: 'كرتونة',
        purchasePrice: 620,
        wholesaleSellingPrice: 780,
        retailSellingPrice: 900,
        sellingPrice: 900,
        clearImage: true,
      },
      adminActor
    );

    assert.equal(updated.name, 'خلاط ستانلس برو 1200 واط');
    assert.equal(updated.baseUnit, 'كرتونة');
    assert.equal(updated.purchasePrice, 620);
    assert.equal(updated.wholesaleSellingPrice, 780);
    assert.equal(updated.retailSellingPrice, 900);
    assert.equal(updated.image || '', '');

    const [invoiceItem, stockMovement] = await Promise.all([
      pgPool.query('SELECT unit_price, total FROM invoice_items WHERE id = $1', ['INV-HIST-ITEM-1']),
      pgPool.query('SELECT unit_cost FROM stock_movements WHERE id = $1', ['MOV-HIST-1']),
    ]);
    assert.equal(Number(invoiceItem.rows[0]?.unit_price), 500, 'Historical invoice unit price must never change');
    assert.equal(Number(invoiceItem.rows[0]?.total), 1000, 'Historical invoice total must never change');
    assert.equal(Number(stockMovement.rows[0]?.unit_cost), 500, 'Historical stock movement unit cost must never change');
  });

  await test('4. Static unification contracts across QuickAddProductModal, EditableItemGrid, PurchaseInvoicesView, Mobile, Inventory & Dark Mode', () => {
    const quickAdd = read('src/components/common/QuickAddProductModal.tsx');
    assert.ok(quickAdd.includes('editProduct?: Product | null'));
    assert.ok(quickAdd.includes('onProductUpdated?:'));
    assert.ok(quickAdd.includes('<ConfirmDialog'));
    assert.ok(quickAdd.includes('zIndexClass="z-[140]"'));
    assert.ok(quickAdd.includes('setClearImage(Boolean(clearFlag))'));
    assert.ok(quickAdd.includes('setEditGroupClearImage(Boolean(clearFlag))'));
    assert.ok(quickAdd.includes('setEditCatClearImage(Boolean(clearFlag))'));
    assert.ok(quickAdd.includes('dark:text-white'));
    assert.ok(quickAdd.includes('resolveTaxonomyImage'));

    const taxSelect = read('src/components/common/SearchableTaxonomySelect.tsx');
    assert.ok(taxSelect.includes('dark:bg-[#10203D]'));
    assert.ok(taxSelect.includes('dark:text-white'));
    assert.ok(taxSelect.includes('dark:border-[#2A436E]'));

    const grid = read('src/components/common/EditableItemGrid.tsx');
    assert.ok(grid.includes('allowProductChange'));
    assert.ok(grid.includes('onReplaceRowProduct'));
    assert.ok(grid.includes('allowTotalEdit'));
    assert.ok(grid.includes('handleTotalInputChange'));
    assert.ok(grid.includes('onEditProductCard'));

    const purView = read('src/components/modules/purchases/PurchaseInvoicesView.tsx');
    assert.ok(purView.includes('allowProductChange'));
    assert.ok(purView.includes('allowTotalEdit'));
    assert.ok(purView.includes('onReplaceRowProduct'));
    assert.ok(purView.includes('onEditProductCard'));
    assert.ok(purView.includes('editProduct={editingProductForModal}'));
    assert.ok(purView.includes('onProductUpdated='));

    const mobileAdd = read('src/components/modules/mobile/MobileAddProductModal.tsx');
    assert.ok(mobileAdd.includes('<QuickAddProductModal'));
    assert.ok(mobileAdd.includes('onProductUpdated'));

    const invView = read('src/components/modules/inventory/InventoryView.tsx');
    assert.ok(invView.includes('<QuickAddProductModal'));
    assert.ok(invView.includes('editProduct={unifiedProductModal.editProduct}'));
    assert.ok(invView.includes('openAdvancedEdit'));

    const dataCtx = read('src/context/DataContext.tsx');
    assert.ok(dataCtx.includes('product: res?.product'));
  });

  console.log(`\nALL UNIFIED PRODUCT & PURCHASE EDIT TESTS PASSED (${passed} suites)`);
} finally {
  await pgPool.end();
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
}
