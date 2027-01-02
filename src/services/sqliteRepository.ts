import type {
  Cashbox,
  Customer,
  ExpenseIncomeRecord,
  FinancialTransaction,
  Invoice,
  InvoiceReturn,
  Product,
  ProductCategory,
  ProductGroup,
  ProductUnit,
  Representative,
  SendReceiveHistoryEntry,
  StockMovement,
  Supplier,
  SyncConflictRecord,
  SyncDispatchBatch,
  SyncQueueItem,
  Warehouse,
} from '../types';
import type { DatabaseState } from './storage';
import { getActiveSqliteDriver, type SqliteDiagnostics, type SqliteTransactionStep } from './sqliteDriver';

const TX_CHUNK_SIZE = 120;

function nowIso(): string {
  return new Date().toISOString();
}

function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new Error('Local SQLite contains malformed JSON data');
  }
}

async function runChunkedSteps(steps: SqliteTransactionStep[]): Promise<void> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip a local transaction.');
  if (steps.length === 0) return;

  // An invoice header, replacement of its item rows, and all new item rows
  // form one logical record. Never split that group across SQLite commits.
  const groups: SqliteTransactionStep[][] = [];
  for (let i = 0; i < steps.length;) {
    const isInvoiceHeader = /^INSERT\s+INTO\s+invoices\b/i.test(String(steps[i]?.sql || '').trim());
    if (!isInvoiceHeader) {
      groups.push([steps[i]]);
      i += 1;
      continue;
    }

    const group: SqliteTransactionStep[] = [steps[i++]];
    while (i < steps.length) {
      const nextSql = String(steps[i]?.sql || '').trim();
      const isInvoiceItemMutation =
        /^DELETE\s+FROM\s+invoice_items\b/i.test(nextSql) ||
        /^INSERT\s+INTO\s+invoice_items\b/i.test(nextSql);
      if (!isInvoiceItemMutation) break;
      group.push(steps[i++]);
    }
    if (group.length > TX_CHUNK_SIZE) {
      throw new Error(
        `Invoice snapshot group exceeds the safe SQLite transaction limit (${group.length} steps; maximum ${TX_CHUNK_SIZE})`
      );
    }
    groups.push(group);
  }

  let chunk: SqliteTransactionStep[] = [];
  for (const group of groups) {
    if (chunk.length > 0 && chunk.length + group.length > TX_CHUNK_SIZE) {
      await driver.runTransaction(chunk);
      chunk = [];
    }
    chunk.push(...group);
  }
  if (chunk.length > 0) await driver.runTransaction(chunk);
}

export function buildOutboxUpsertStep(item: SyncQueueItem): SqliteTransactionStep[] {
  // Use one timestamp for both the persisted row and the conditional comparison.
  // Calling nowIso() twice can otherwise produce different millisecond values.
  const createdAt = item.createdAt || nowIso();
  const updatedAt = item.updatedAt || nowIso();
  const values = [
    item.operationId,
    item.userId,
    item.deviceId || '',
    item.operationType,
    item.entityType,
    item.entityId ?? null,
    item.localId ?? null,
    item.summaryAr || '',
    JSON.stringify(item.payload || {}),
    item.status,
    item.holdForDispatchBatch ? 1 : 0,
    item.dispatchBatchId ?? null,
    item.dispatchStage ?? null,
    Number(item.attempts || 0),
    item.lastError ?? null,
    item.conflictId ?? null,
    typeof item.nextRetryAt === 'number' ? item.nextRetryAt : null,
    createdAt,
    updatedAt,
  ];
  const updateSql = `UPDATE sync_outbox SET
      device_id = ?, operation_type = ?, entity_type = ?, entity_id = ?, local_id = ?,
      summary_ar = ?, payload_json = ?, status = ?, hold_for_dispatch_batch = ?,
      dispatch_batch_id = ?, dispatch_stage = ?, attempts = ?, last_error = ?,
      conflict_id = ?, next_retry_at = ?, created_at = ?, updated_at = ?
    WHERE operation_id = ? AND user_id = ?
      AND (
        COALESCE(updated_at, '') < ?
        OR (
          COALESCE(updated_at, '') = ?
          AND CASE status
            WHEN 'local' THEN 0
            WHEN 'pending' THEN 1
            WHEN 'syncing' THEN 2
            WHEN 'failed' THEN 3
            WHEN 'needs_review' THEN 4
            WHEN 'synced' THEN 5
            ELSE 0
          END < CASE ?
            WHEN 'local' THEN 0
            WHEN 'pending' THEN 1
            WHEN 'syncing' THEN 2
            WHEN 'failed' THEN 3
            WHEN 'needs_review' THEN 4
            WHEN 'synced' THEN 5
            ELSE 0
          END
        )
      )`;
  return [
    {
      kind: 'execute',
      // Conditional UPDATE followed by INSERT OR IGNORE avoids newer UPSERT syntax
      // while ensuring an older snapshot cannot overwrite a newer operation state.
      sql: updateSql,
      params: [
        ...values.slice(2, 19),
        item.operationId,
        item.userId,
        updatedAt,
        updatedAt,
        item.status,
      ],
    },
    {
      kind: 'execute',
      sql: `INSERT OR IGNORE INTO sync_outbox (
          operation_id, user_id, device_id, operation_type, entity_type, entity_id, local_id,
          summary_ar, payload_json, status, hold_for_dispatch_batch, dispatch_batch_id,
          dispatch_stage, attempts, last_error, conflict_id, next_retry_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: values,
    },
  ];
}

export function buildProductUpsertStep(product: Product): SqliteTransactionStep {
  const ts = product.updatedAt || product.createdAt || nowIso();
  return {
    kind: 'execute',
    sql: `INSERT INTO products (
        id, code, barcode, name, category_id, group_id, base_unit,
        purchase_price, selling_price, min_stock_level, status, stock_json,
        version, updated_at, deleted_at, sync_status, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        code = excluded.code,
        barcode = excluded.barcode,
        name = excluded.name,
        category_id = excluded.category_id,
        group_id = excluded.group_id,
        base_unit = excluded.base_unit,
        purchase_price = excluded.purchase_price,
        selling_price = excluded.selling_price,
        min_stock_level = excluded.min_stock_level,
        status = excluded.status,
        stock_json = excluded.stock_json,
        version = excluded.version,
        updated_at = excluded.updated_at,
        deleted_at = NULL,
        sync_status = excluded.sync_status,
        raw_json = excluded.raw_json`,
    params: [
      product.id,
      product.code || '',
      product.barcode || '',
      product.name || '',
      product.categoryId ?? null,
      product.groupId ?? null,
      product.baseUnit || 'قطعة',
      Number(product.purchasePrice || 0),
      Number(product.sellingPrice || 0),
      Number(product.minStockLevel || 0),
      product.status || 'active',
      JSON.stringify(product.stockPerWarehouse || {}),
      Number(product.version || 1),
      ts,
      (product as any).syncStatus || 'synced',
      JSON.stringify(product),
    ],
  };
}

export function buildCustomerUpsertStep(customer: Customer): SqliteTransactionStep {
  const ts = customer.updatedAt || customer.createdAt || nowIso();
  return {
    kind: 'execute',
    sql: `INSERT INTO customers (
        id, code, name, shop_name, phone, current_balance, opening_balance,
        status, version, updated_at, deleted_at, sync_status, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        code = excluded.code,
        name = excluded.name,
        shop_name = excluded.shop_name,
        phone = excluded.phone,
        current_balance = excluded.current_balance,
        opening_balance = excluded.opening_balance,
        status = excluded.status,
        version = excluded.version,
        updated_at = excluded.updated_at,
        deleted_at = NULL,
        sync_status = excluded.sync_status,
        raw_json = excluded.raw_json`,
    params: [
      customer.id,
      customer.code || '',
      customer.name || '',
      customer.shopName || '',
      customer.phone || '',
      Number(customer.currentBalance || 0),
      Number(customer.openingBalance || 0),
      customer.status || 'active',
      Number(customer.version || 1),
      ts,
      customer.syncStatus || 'synced',
      JSON.stringify(customer),
    ],
  };
}

export function buildSupplierUpsertStep(supplier: Supplier): SqliteTransactionStep {
  const ts = supplier.updatedAt || supplier.createdAt || nowIso();
  return {
    kind: 'execute',
    sql: `INSERT INTO suppliers (
        id, code, name, phone, current_balance, opening_balance,
        status, version, updated_at, deleted_at, sync_status, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        code = excluded.code,
        name = excluded.name,
        phone = excluded.phone,
        current_balance = excluded.current_balance,
        opening_balance = excluded.opening_balance,
        status = excluded.status,
        version = excluded.version,
        updated_at = excluded.updated_at,
        deleted_at = NULL,
        sync_status = excluded.sync_status,
        raw_json = excluded.raw_json`,
    params: [
      supplier.id,
      supplier.code || '',
      supplier.name || '',
      supplier.phone || '',
      Number(supplier.currentBalance || 0),
      Number(supplier.openingBalance || 0),
      supplier.status || 'active',
      Number(supplier.version || 1),
      ts,
      supplier.syncStatus || 'synced',
      JSON.stringify(supplier),
    ],
  };
}

export function buildCashboxUpsertStep(cashbox: Cashbox): SqliteTransactionStep {
  const ts = nowIso();
  return {
    kind: 'execute',
    sql: `INSERT INTO cashboxes (
        id, name, type, current_balance, is_default, version, updated_at, deleted_at, sync_status, raw_json
      ) VALUES (?, ?, ?, ?, ?, 1, ?, NULL, 'synced', ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        type = excluded.type,
        current_balance = excluded.current_balance,
        is_default = excluded.is_default,
        updated_at = excluded.updated_at,
        raw_json = excluded.raw_json`,
    params: [
      cashbox.id,
      cashbox.name || '',
      cashbox.type || 'cashbox',
      Number(cashbox.currentBalance || 0),
      cashbox.isDefault ? 1 : 0,
      ts,
      JSON.stringify(cashbox),
    ],
  };
}

export function buildWarehouseUpsertStep(warehouse: Warehouse): SqliteTransactionStep {
  const ts = nowIso();
  return {
    kind: 'execute',
    sql: `INSERT INTO warehouses (
        id, name, location, is_default, status, version, updated_at, deleted_at, sync_status, raw_json
      ) VALUES (?, ?, ?, ?, ?, 1, ?, NULL, 'synced', ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        location = excluded.location,
        is_default = excluded.is_default,
        status = excluded.status,
        updated_at = excluded.updated_at,
        raw_json = excluded.raw_json`,
    params: [
      warehouse.id,
      warehouse.name || '',
      warehouse.location || '',
      warehouse.isDefault ? 1 : 0,
      warehouse.status || 'active',
      ts,
      JSON.stringify(warehouse),
    ],
  };
}

export function buildInvoiceUpsertSteps(invoice: Invoice): SqliteTransactionStep[] {
  const ts = invoice.updatedAt || invoice.createdAt || nowIso();
  const steps: SqliteTransactionStep[] = [
    {
      kind: 'execute',
      sql: `INSERT INTO invoices (
          id, invoice_number, type, status, dispatch_status, date,
          customer_id, supplier_id, representative_id, warehouse_id, cashbox_id,
          grand_total, paid_amount, remaining_amount, payment_type,
          local_id, operation_id, version, created_at, updated_at, deleted_at, sync_status, raw_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          invoice_number = excluded.invoice_number,
          type = excluded.type,
          status = excluded.status,
          dispatch_status = excluded.dispatch_status,
          date = excluded.date,
          customer_id = excluded.customer_id,
          supplier_id = excluded.supplier_id,
          representative_id = excluded.representative_id,
          warehouse_id = excluded.warehouse_id,
          cashbox_id = excluded.cashbox_id,
          grand_total = excluded.grand_total,
          paid_amount = excluded.paid_amount,
          remaining_amount = excluded.remaining_amount,
          payment_type = excluded.payment_type,
          local_id = excluded.local_id,
          operation_id = excluded.operation_id,
          version = excluded.version,
          updated_at = excluded.updated_at,
          deleted_at = NULL,
          sync_status = excluded.sync_status,
          raw_json = excluded.raw_json`,
      params: [
        invoice.id,
        invoice.invoiceNumber || '',
        invoice.type || 'sales',
        invoice.status || 'confirmed',
        invoice.dispatchStatus ?? null,
        invoice.date || '',
        invoice.customerId ?? null,
        invoice.supplierId ?? null,
        invoice.representativeId ?? null,
        invoice.warehouseId ?? null,
        invoice.cashboxId ?? null,
        Number(invoice.grandTotal || 0),
        Number(invoice.paidAmount || 0),
        Number(invoice.remainingAmount || 0),
        invoice.paymentType || 'cash',
        invoice.localId ?? null,
        invoice.operationId ?? null,
        Number(invoice.version || 1),
        invoice.createdAt || ts,
        ts,
        invoice.syncStatus || 'synced',
        JSON.stringify(invoice),
      ],
    },
    {
      kind: 'execute',
      sql: `DELETE FROM invoice_items WHERE invoice_id = ?`,
      params: [invoice.id],
    },
  ];

  const items = Array.isArray(invoice.items) ? invoice.items : [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    steps.push({
      kind: 'execute',
      sql: `INSERT INTO invoice_items (
          id, invoice_id, product_id, product_name, unit, unit_factor, quantity, unit_price, discount, total
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        `${invoice.id}__${i}`,
        invoice.id,
        it.productId || '',
        it.productName || '',
        it.unit || '',
        Number(it.unitFactor || 1),
        Number(it.quantity || 0),
        Number(it.unitPrice || 0),
        Number(it.discount || 0),
        Number(it.total || 0),
      ],
    });
  }
  return steps;
}

export function buildFinancialTxUpsertStep(tx: FinancialTransaction): SqliteTransactionStep {
  const ts = tx.createdAt || nowIso();
  return {
    kind: 'execute',
    sql: `INSERT INTO financial_transactions (
        id, transaction_number, type, date, amount, cashbox_id, target_cashbox_id,
        party_id, related_doc_id, related_doc_type, created_at, updated_at, sync_status, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        transaction_number = excluded.transaction_number,
        type = excluded.type,
        date = excluded.date,
        amount = excluded.amount,
        cashbox_id = excluded.cashbox_id,
        target_cashbox_id = excluded.target_cashbox_id,
        party_id = excluded.party_id,
        related_doc_id = excluded.related_doc_id,
        related_doc_type = excluded.related_doc_type,
        updated_at = excluded.updated_at,
        sync_status = excluded.sync_status,
        raw_json = excluded.raw_json`,
    params: [
      tx.id,
      tx.transactionNumber || '',
      tx.type || '',
      tx.date || '',
      Number(tx.amount || 0),
      tx.cashboxId ?? null,
      tx.targetCashboxId ?? null,
      tx.partyId ?? null,
      tx.relatedDocId ?? null,
      tx.relatedDocType ?? null,
      tx.createdAt || ts,
      ts,
      (tx as any).syncStatus || 'synced',
      JSON.stringify(tx),
    ],
  };
}

export function buildStockMovementUpsertStep(mv: StockMovement): SqliteTransactionStep {
  const ts = mv.createdAt || nowIso();
  return {
    kind: 'execute',
    sql: `INSERT INTO stock_movements (
        id, movement_number, date, product_id, warehouse_id, movement_type,
        quantity, unit_factor, related_doc_id, created_at, sync_status, raw_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        movement_number = excluded.movement_number,
        date = excluded.date,
        product_id = excluded.product_id,
        warehouse_id = excluded.warehouse_id,
        movement_type = excluded.movement_type,
        quantity = excluded.quantity,
        unit_factor = excluded.unit_factor,
        related_doc_id = excluded.related_doc_id,
        sync_status = excluded.sync_status,
        raw_json = excluded.raw_json`,
    params: [
      mv.id,
      mv.referenceNumber || '',
      mv.date || '',
      mv.productId || '',
      mv.warehouseId ?? null,
      mv.type || 'adjustment',
      Number(mv.quantity || 0),
      Number((mv as any).unitFactor || 1),
      mv.referenceId ?? null,
      ts,
      (mv as any).syncStatus || 'synced',
      JSON.stringify(mv),
    ],
  };
}

export interface OfflineAtomicCommitPayload {
  operation: SyncQueueItem;
  products?: Product[];
  deletedProductIds?: string[];
  customers?: Customer[];
  suppliers?: Supplier[];
  cashboxes?: Cashbox[];
  warehouses?: Warehouse[];
  invoices?: Invoice[];
  deletedInvoiceIds?: string[];
  returns?: InvoiceReturn[];
  financialTransactions?: FinancialTransaction[];
  expenseIncomes?: ExpenseIncomeRecord[];
  stockMovements?: StockMovement[];
}

export async function commitOfflineOperationAndEntities(
  input: OfflineAtomicCommitPayload
): Promise<boolean> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip an atomic offline commit.');

  const steps: SqliteTransactionStep[] = [];
  if (input.operation) {
    steps.push(...buildOutboxUpsertStep(input.operation));
  }
  for (const p of input.products || []) {
    if (p?.id) steps.push(buildProductUpsertStep(p));
  }
  for (const pid of input.deletedProductIds || []) {
    if (pid) {
      steps.push({
        kind: 'execute',
        sql: `UPDATE products SET deleted_at = ?, updated_at = ? WHERE id = ?`,
        params: [nowIso(), nowIso(), pid],
      });
    }
  }
  for (const c of input.customers || []) {
    if (c?.id) steps.push(buildCustomerUpsertStep(c));
  }
  for (const s of input.suppliers || []) {
    if (s?.id) steps.push(buildSupplierUpsertStep(s));
  }
  for (const cb of input.cashboxes || []) {
    if (cb?.id) steps.push(buildCashboxUpsertStep(cb));
  }
  for (const w of input.warehouses || []) {
    if (w?.id) steps.push(buildWarehouseUpsertStep(w));
  }
  for (const inv of input.invoices || []) {
    if (inv?.id) steps.push(...buildInvoiceUpsertSteps(inv));
  }
  for (const invId of input.deletedInvoiceIds || []) {
    if (invId) {
      steps.push({
        kind: 'execute',
        sql: `DELETE FROM invoices WHERE id = ?`,
        params: [invId],
      });
    }
  }
  for (const ret of input.returns || []) {
    if (ret?.id) {
      const ts = ret.createdAt || nowIso();
      steps.push({
        kind: 'execute',
        sql: `INSERT INTO invoice_returns (
            id, return_number, type, original_invoice_id, party_id, date,
            grand_total, refund_type, created_at, updated_at, sync_status, raw_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET raw_json = excluded.raw_json, updated_at = excluded.updated_at`,
        params: [
          ret.id,
          ret.returnNumber || '',
          ret.type || 'sales_return',
          ret.originalInvoiceId ?? null,
          ret.partyId ?? null,
          ret.date || '',
          Number(ret.grandTotal || 0),
          ret.refundType || 'balance',
          ts,
          ts,
          ret.syncStatus || 'synced',
          JSON.stringify(ret),
        ],
      });
    }
  }
  for (const tx of input.financialTransactions || []) {
    if (tx?.id) steps.push(buildFinancialTxUpsertStep(tx));
  }
  for (const exp of input.expenseIncomes || []) {
    if (exp?.id) {
      const ts = exp.createdAt || nowIso();
      steps.push({
        kind: 'execute',
        sql: `INSERT INTO expense_incomes (
            id, record_number, type, category, amount, date, cashbox_id, created_at, updated_at, sync_status, raw_json
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET raw_json = excluded.raw_json, updated_at = excluded.updated_at`,
        params: [
          exp.id,
          exp.recordNumber || '',
          exp.type || 'expense',
          exp.category || '',
          Number(exp.amount || 0),
          exp.date || '',
          exp.cashboxId ?? null,
          ts,
          ts,
          (exp as any).syncStatus || 'synced',
          JSON.stringify(exp),
        ],
      });
    }
  }
  for (const mv of input.stockMovements || []) {
    if (mv?.id) steps.push(buildStockMovementUpsertStep(mv));
  }

  if (steps.length === 0) return true;
  await driver.runTransaction(steps);
  return true;
}

export async function syncSnapshotToNormalizedSqlite(dbState: Partial<DatabaseState>): Promise<boolean> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip local snapshot persistence.');
  if (!dbState) return false;

  const steps: SqliteTransactionStep[] = [];
  const ts = nowIso();

  for (const g of (dbState.productGroups || []) as ProductGroup[]) {
    if (!g?.id) continue;
    steps.push({
      kind: 'execute',
      sql: `INSERT INTO product_groups (id, name, description, status, version, updated_at, deleted_at, sync_status, raw_json)
            VALUES (?, ?, ?, ?, 1, ?, NULL, 'synced', ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, status = excluded.status, updated_at = excluded.updated_at, raw_json = excluded.raw_json`,
      params: [g.id, g.name || '', g.description || '', g.status || 'active', g.updatedAt || ts, JSON.stringify(g)],
    });
  }

  for (const cat of (dbState.categories || []) as ProductCategory[]) {
    if (!cat?.id) continue;
    steps.push({
      kind: 'execute',
      sql: `INSERT INTO categories (id, name, group_id, status, version, updated_at, deleted_at, sync_status, raw_json)
            VALUES (?, ?, ?, ?, 1, ?, NULL, 'synced', ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, group_id = excluded.group_id, status = excluded.status, updated_at = excluded.updated_at, raw_json = excluded.raw_json`,
      params: [cat.id, cat.name || '', cat.groupId ?? null, cat.status || 'active', cat.createdAt || ts, JSON.stringify(cat)],
    });
  }

  for (const unit of (dbState.productUnits || []) as ProductUnit[]) {
    if (!unit?.id) continue;
    steps.push({
      kind: 'execute',
      sql: `INSERT INTO product_units (id, name, short_code, status, version, updated_at, deleted_at, sync_status, raw_json)
            VALUES (?, ?, ?, 'active', 1, ?, NULL, 'synced', ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at, raw_json = excluded.raw_json`,
      params: [unit.id, unit.name || '', unit.barcode || '', ts, JSON.stringify(unit)],
    });
  }

  for (const w of (dbState.warehouses || []) as Warehouse[]) {
    if (w?.id) steps.push(buildWarehouseUpsertStep(w));
  }
  for (const p of (dbState.products || []) as Product[]) {
    if (p?.id) steps.push(buildProductUpsertStep(p));
  }
  for (const c of (dbState.customers || []) as Customer[]) {
    if (c?.id) steps.push(buildCustomerUpsertStep(c));
  }
  for (const s of (dbState.suppliers || []) as Supplier[]) {
    if (s?.id) steps.push(buildSupplierUpsertStep(s));
  }
  for (const r of (dbState.representatives || []) as Representative[]) {
    if (!r?.id) continue;
    steps.push({
      kind: 'execute',
      sql: `INSERT INTO representatives (id, user_id, name, phone, warehouse_id, current_balance, status, version, updated_at, deleted_at, sync_status, raw_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, NULL, 'synced', ?)
            ON CONFLICT(id) DO UPDATE SET name = excluded.name, current_balance = excluded.current_balance, updated_at = excluded.updated_at, raw_json = excluded.raw_json`,
      params: [
        r.id,
        r.userId ?? null,
        r.name || '',
        r.phone || '',
        r.warehouseId ?? null,
        Number(r.currentBalance || 0),
        r.status || 'active',
        ts,
        JSON.stringify(r),
      ],
    });
  }
  for (const cb of (dbState.cashboxes || []) as Cashbox[]) {
    if (cb?.id) steps.push(buildCashboxUpsertStep(cb));
  }
  for (const inv of (dbState.invoices || []) as Invoice[]) {
    if (inv?.id) steps.push(...buildInvoiceUpsertSteps(inv));
  }
  for (const tx of (dbState.financialTransactions || []) as FinancialTransaction[]) {
    if (tx?.id) steps.push(buildFinancialTxUpsertStep(tx));
  }
  for (const mv of (dbState.stockMovements || []) as StockMovement[]) {
    if (mv?.id) steps.push(buildStockMovementUpsertStep(mv));
  }

  await runChunkedSteps(steps);
  return true;
}

export async function listOutboxOperationsSqlite(userId: string): Promise<SyncQueueItem[]> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; cannot read the local sync queue.');
  if (!userId) return [];
  const rows = await driver.query(
    `SELECT * FROM sync_outbox WHERE user_id = ? ORDER BY created_at ASC, rowid ASC`,
    [userId]
  );
  return rows.map((r) => ({
    operationId: r.operation_id,
    userId: r.user_id,
    deviceId: r.device_id || '',
    operationType: r.operation_type,
    entityType: r.entity_type,
    entityId: r.entity_id ?? undefined,
    localId: r.local_id ?? undefined,
    summaryAr: r.summary_ar || '',
    payload: safeJsonParse<Record<string, any>>(r.payload_json, {}),
    status: r.status,
    holdForDispatchBatch: Boolean(r.hold_for_dispatch_batch),
    dispatchBatchId: r.dispatch_batch_id ?? undefined,
    dispatchStage: r.dispatch_stage ?? undefined,
    attempts: Number(r.attempts || 0),
    lastError: r.last_error ?? undefined,
    conflictId: r.conflict_id ?? undefined,
    nextRetryAt: typeof r.next_retry_at === 'number' ? r.next_retry_at : undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }));
}

export async function saveOutboxOperationsSqlite(userId: string, queue: SyncQueueItem[]): Promise<void> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip a local persistence operation.');
  if (!userId) return;

  const nonSyncedOrBatched = queue.filter((q) => q.status !== 'synced' || q.holdForDispatchBatch || q.dispatchBatchId);
  const recentRegularSynced = queue
    .filter((q) => q.status === 'synced' && !q.holdForDispatchBatch && !q.dispatchBatchId)
    .slice(-40);
  const kept = [...nonSyncedOrBatched, ...recentRegularSynced];
  const keptRegularSyncedIds = recentRegularSynced.map((q) => q.operationId);

  const steps: SqliteTransactionStep[] = [];
  // A caller may hold an older in-memory snapshot while a newer enqueue/update
  // has already reached SQLite. Never let that snapshot delete pending, retrying,
  // conflicted, or dispatch-held work. Only prune old, ordinary synced history.
  if (keptRegularSyncedIds.length > 0) {
    const placeholders = keptRegularSyncedIds.map(() => '?').join(', ');
    steps.push({
      kind: 'execute',
      sql: `DELETE FROM sync_outbox
        WHERE user_id = ? AND status = 'synced'
          AND COALESCE(hold_for_dispatch_batch, 0) = 0
          AND dispatch_batch_id IS NULL
          AND operation_id NOT IN (${placeholders})`,
      params: [userId, ...keptRegularSyncedIds],
    });
  } else {
    steps.push({
      kind: 'execute',
      sql: `DELETE FROM sync_outbox
        WHERE user_id = ? AND status = 'synced'
          AND COALESCE(hold_for_dispatch_batch, 0) = 0
          AND dispatch_batch_id IS NULL`,
      params: [userId],
    });
  }
  for (const item of kept) {
    steps.push(...buildOutboxUpsertStep({ ...item, userId }));
  }
  // Keep pruning and upserts atomic. Preserve all non-synced/held rows not
  // represented by this snapshot; explicit operation deletion remains targeted.
  await driver.runTransaction(steps);
}

export async function putOutboxOperationSqlite(item: SyncQueueItem): Promise<void> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip an outbox write.');
  if (!item?.operationId || !item?.userId) throw new Error('Outbox item is missing its operation or user identity.');
  await driver.runTransaction(buildOutboxUpsertStep(item));
}

export async function deleteOutboxOperationSqlite(userId: string, operationId: string): Promise<void> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip an outbox deletion.');
  if (!userId || !operationId) return;
  await driver.execute(`DELETE FROM sync_outbox WHERE user_id = ? AND operation_id = ?`, [userId, operationId]);
}

export async function listConflictsSqlite(userId: string): Promise<SyncConflictRecord[]> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; cannot read the local sync queue.');
  if (!userId) return [];
  const rows = await driver.query(
    `SELECT raw_json FROM sync_conflicts WHERE user_id = ? ORDER BY created_at DESC`,
    [userId]
  );
  return rows
    .map((r) => safeJsonParse<SyncConflictRecord | null>(r.raw_json, null))
    .filter(Boolean) as SyncConflictRecord[];
}

export async function saveConflictsSqlite(userId: string, conflicts: SyncConflictRecord[]): Promise<void> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip a local persistence operation.');
  if (!userId) return;
  const steps: SqliteTransactionStep[] = [
    { kind: 'execute', sql: `DELETE FROM sync_conflicts WHERE user_id = ?`, params: [userId] },
    ...conflicts.map((c) => ({
      kind: 'execute' as const,
      sql: `INSERT INTO sync_conflicts (id, user_id, operation_id, operation_type, entity_type, entity_id, status, conflict_reason, created_at, raw_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        c.id,
        userId,
        c.operationId,
        c.operationType,
        c.entityType,
        c.entityId ?? null,
        c.status,
        c.conflictReason || '',
        c.createdAt || nowIso(),
        JSON.stringify(c),
      ],
    })),
  ];
  await driver.runTransaction(steps);
}

export async function listDispatchBatchesSqlite(userId: string): Promise<SyncDispatchBatch[]> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; cannot read the local sync queue.');
  if (!userId) return [];
  const rows = await driver.query(
    `SELECT raw_json FROM sync_dispatch_batches WHERE user_id = ? ORDER BY created_at DESC`,
    [userId]
  );
  return rows
    .map((r) => safeJsonParse<SyncDispatchBatch | null>(r.raw_json, null))
    .filter(Boolean) as SyncDispatchBatch[];
}

export async function saveDispatchBatchesSqlite(userId: string, batches: SyncDispatchBatch[]): Promise<void> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip a local persistence operation.');
  if (!userId) return;
  const steps: SqliteTransactionStep[] = [
    { kind: 'execute', sql: `DELETE FROM sync_dispatch_batches WHERE user_id = ?`, params: [userId] },
    ...batches.map((b) => ({
      kind: 'execute' as const,
      sql: `INSERT INTO sync_dispatch_batches (id, user_id, client_batch_uuid, batch_number, send_status, receipt_status, created_at, updated_at, raw_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        b.id,
        userId,
        b.clientBatchUuid ?? null,
        b.batchNumber || '',
        b.sendStatus || '',
        b.receiptStatus || '',
        b.createdAt || nowIso(),
        b.updatedAt || nowIso(),
        JSON.stringify(b),
      ],
    })),
  ];
  await driver.runTransaction(steps);
}

export async function listSendReceiveHistorySqlite(userId: string): Promise<SendReceiveHistoryEntry[]> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; cannot read the local sync queue.');
  if (!userId) return [];
  const rows = await driver.query(
    `SELECT raw_json FROM send_receive_history WHERE user_id = ? ORDER BY finished_at DESC LIMIT 100`,
    [userId]
  );
  return rows
    .map((r) => safeJsonParse<SendReceiveHistoryEntry | null>(r.raw_json, null))
    .filter(Boolean) as SendReceiveHistoryEntry[];
}

export async function saveSendReceiveHistorySqlite(
  userId: string,
  entries: SendReceiveHistoryEntry[]
): Promise<void> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; refusing to skip a local persistence operation.');
  if (!userId) return;
  const normalized = [...(Array.isArray(entries) ? entries : [])]
    .filter((entry) => Boolean(entry?.id))
    .sort((a, b) => String(b.finishedAt || '').localeCompare(String(a.finishedAt || '')))
    .slice(0, 100);
  if (normalized.length === 0) return;
  const steps: SqliteTransactionStep[] = normalized.map((entry) => ({
    kind: 'execute',
    sql: `INSERT OR IGNORE INTO send_receive_history (id, user_id, entry_type, finished_at, raw_json)
      VALUES (?, ?, ?, ?, ?)`,
    params: [entry.id, userId, (entry as any).direction || '', entry.finishedAt || nowIso(), JSON.stringify(entry)],
  }));
  await driver.runTransaction(steps);
}

export async function appendSendReceiveHistorySqlite(
  userId: string,
  entry: SendReceiveHistoryEntry
): Promise<SendReceiveHistoryEntry[]> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; cannot update send/receive history.');
  if (!userId || !entry?.id) return [];
  const params = [entry.id, userId, (entry as any).direction || '', entry.finishedAt || nowIso(), JSON.stringify(entry)];
  // Android devices may ship SQLite older than 3.24, which does not support
  // INSERT ... ON CONFLICT DO UPDATE. Keep this write atomic and portable.
  await driver.runTransaction([
    {
      kind: 'execute',
      sql: `UPDATE send_receive_history
        SET user_id = ?, entry_type = ?, finished_at = ?, raw_json = ?
        WHERE id = ?`,
      params: [userId, (entry as any).direction || '', entry.finishedAt || nowIso(), JSON.stringify(entry), entry.id],
    },
    {
      kind: 'execute',
      sql: `INSERT OR IGNORE INTO send_receive_history (id, user_id, entry_type, finished_at, raw_json)
        VALUES (?, ?, ?, ?, ?)`,
      params,
    },
  ]);
  return listSendReceiveHistorySqlite(userId);
}

export async function searchProductsLocal(
  query: string,
  options?: { categoryId?: string; groupId?: string; status?: string; limit?: number }
): Promise<Product[]> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; local query was not executed.');
  const clauses: string[] = ['deleted_at IS NULL'];
  const params: any[] = [];
  const cleanQ = String(query || '').trim();
  if (cleanQ) {
    clauses.push('(name LIKE ? OR code LIKE ? OR barcode LIKE ?)');
    const pat = `%${cleanQ}%`;
    params.push(pat, pat, pat);
  }
  if (options?.categoryId && options.categoryId !== 'all') {
    clauses.push('category_id = ?');
    params.push(options.categoryId);
  }
  if (options?.groupId && options.groupId !== 'all') {
    clauses.push('group_id = ?');
    params.push(options.groupId);
  }
  if (options?.status && options.status !== 'all') {
    clauses.push('status = ?');
    params.push(options.status);
  }
  const limit = Math.max(1, Math.min(500, Number(options?.limit || 200)));
  params.push(limit);
  const rows = await driver.query(
    `SELECT raw_json FROM products WHERE ${clauses.join(' AND ')} ORDER BY name ASC LIMIT ?`,
    params
  );
  return rows.map((r) => safeJsonParse<Product | null>(r.raw_json, null)).filter(Boolean) as Product[];
}

export async function searchCustomersLocal(
  query: string,
  options?: { status?: string; limit?: number }
): Promise<Customer[]> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; local query was not executed.');
  const clauses: string[] = ['deleted_at IS NULL'];
  const params: any[] = [];
  const cleanQ = String(query || '').trim();
  if (cleanQ) {
    clauses.push('(name LIKE ? OR phone LIKE ? OR code LIKE ? OR shop_name LIKE ?)');
    const pat = `%${cleanQ}%`;
    params.push(pat, pat, pat, pat);
  }
  if (options?.status && options.status !== 'all') {
    clauses.push('status = ?');
    params.push(options.status);
  }
  const limit = Math.max(1, Math.min(500, Number(options?.limit || 200)));
  params.push(limit);
  const rows = await driver.query(
    `SELECT raw_json FROM customers WHERE ${clauses.join(' AND ')} ORDER BY name ASC LIMIT ?`,
    params
  );
  return rows.map((r) => safeJsonParse<Customer | null>(r.raw_json, null)).filter(Boolean) as Customer[];
}

export async function queryInvoicesLocal(options?: {
  type?: 'sales' | 'purchase' | 'quote';
  status?: string;
  customerId?: string;
  supplierId?: string;
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
}): Promise<Invoice[]> {
  const driver = getActiveSqliteDriver();
  if (!driver) throw new Error('SQLite offline storage is unavailable; local query was not executed.');
  const clauses: string[] = ['deleted_at IS NULL'];
  const params: any[] = [];
  if (options?.type) {
    clauses.push('type = ?');
    params.push(options.type);
  }
  if (options?.status && options.status !== 'all') {
    clauses.push('status = ?');
    params.push(options.status);
  }
  if (options?.customerId) {
    clauses.push('customer_id = ?');
    params.push(options.customerId);
  }
  if (options?.supplierId) {
    clauses.push('supplier_id = ?');
    params.push(options.supplierId);
  }
  if (options?.dateFrom) {
    clauses.push('date >= ?');
    params.push(options.dateFrom);
  }
  if (options?.dateTo) {
    clauses.push('date <= ?');
    params.push(options.dateTo);
  }
  const limit = Math.max(1, Math.min(1000, Number(options?.limit || 300)));
  params.push(limit);
  const rows = await driver.query(
    `SELECT raw_json FROM invoices WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT ?`,
    params
  );
  return rows.map((r) => safeJsonParse<Invoice | null>(r.raw_json, null)).filter(Boolean) as Invoice[];
}

export async function getLocalSqliteDiagnostics(): Promise<SqliteDiagnostics> {
  const driver = getActiveSqliteDriver();
  if (!driver) {
    throw new Error('SQLite offline storage is unavailable; IndexedDB is not an operational database fallback.');
  }
  return driver.getDiagnostics();
}
