import { getPool, withTransaction } from '../postgres.js';
import { withJsonTransaction, nextJsonSequence, readJsonDatabase } from '../jsonLedger.js';
import { generateServerId } from '../../utils/crypto.js';
import {
  AppError,
  nowIso,
  todayIso,
  round2,
  round3,
  sanitizeInvoiceForRepresentative,
  redactInvoiceForCustomer,
  isRepOwnerOfInvoice,
  buildPgInPredicate,
  canViewCashboxBalances,
} from '../../utils/errors.js';
import {
  isPgMode,
  mapPgInvoiceRow,
  mapPgCustomerRow,
  mapPgProductRow,
  mapPgPurchaseReturnRequestRow,
  mapPgSalesReturnRequestRow,
  hasGranularPerm,
} from './mode.js';
import { recordAuditLog } from './authStore.js';
import {
  buildScopedIdemKey,
  findPgIdempotency,
  savePgIdempotency,
  findJsonIdempotency,
  saveJsonIdempotency,
} from '../../utils/idempotency.js';
import {
  getRepresentativeByUserId,
  getCustomerById,
  getSystemSettingsSafe,
  findProductDuplicateMatchInList,
  generateUniqueProductCodePgTx,
  generateUniqueProductCodeJsonTx,
  resolveProductUnitPgTx,
  resolveProductUnitJsonTx,
  normalizeArabicProductText,
  syncCustomerPriceHistoryCachePgTx,
  syncCustomerPriceHistoryCacheJsonTx,
} from './catalogStore.js';
import { resolveActorIdentityPgTx, resolveActorIdentityJsonTx } from '../identityManager.js';
import {
  evaluateBackInStockTransitionsPgTx,
  evaluateBackInStockTransitionsJsonTx,
  emitBackInStockEvents,
} from './stockAvailabilityStore.js';
import {
  withInventoryLock,
  aggregateRequestedBaseQtyByProduct,
  validateSalesAvailabilityPgTx,
  validateSalesAvailabilityJsonTx,
} from '../../utils/stockAvailabilityGuard.js';
import {
  updateOfferRedemptionsForInvoiceStatusPgTx,
  updateOfferRedemptionsForInvoiceStatusJsonTx,
} from './marketingStore.js';
import {
  resolveEffectiveMinOrderPgTx,
  resolveEffectiveMinOrderJsonTx,
  evaluateMinOrderCheck,
} from './minOrderStore.js';

async function nextFinTxNoPg(client) {
  const seqRes = await client.query(`SELECT nextval('seq_fin_tx_no') AS n`);
  return `TRX-${String(Number(seqRes.rows[0]?.n || 1)).padStart(6, '0')}`;
}

function nextFinTxNoJson(db) {
  const seqNum = nextJsonSequence(db, 'finTxNo', db.financialTransactions, 'transactionNumber', /^TRX-(\d+)$/i);
  return `TRX-${String(seqNum).padStart(6, '0')}`;
}
import { ensureRepCustodyCashboxPg, ensureRepCustodyCashboxJson } from './treasuryStore.js';
import { resolveProductImageInput } from '../../utils/productMedia.js';
import { resolveTaxonomyImageInput } from '../../utils/taxonomyMedia.js';

export { isRepOwnerOfInvoice };

function safeStockMap(raw) {
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
}

async function resolveOptionalRepTransferPg(client, rawId, rawNumber) {
  const idVal = String(rawId || '').trim();
  const numVal = String(rawNumber || '').trim();
  if (!idVal && !numVal) return { id: null, number: null };
  let row = null;
  if (idVal) {
    row = (await client.query(`SELECT id, request_number FROM rep_item_transfers WHERE id = $1 LIMIT 1`, [idVal])).rows[0] || null;
  } else if (numVal) {
    row = (await client.query(`SELECT id, request_number FROM rep_item_transfers WHERE request_number = $1 LIMIT 1`, [numVal])).rows[0] || null;
  }
  if (!row) {
    throw new AppError(404, 'أمر التحويل المرتبط غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
  }
  return { id: row.id, number: row.request_number || numVal || null };
}

function resolveOptionalRepTransferJson(db, rawId, rawNumber) {
  const idVal = String(rawId || '').trim();
  const numVal = String(rawNumber || '').trim();
  if (!idVal && !numVal) return { id: null, number: null };
  const list = Array.isArray(db.repItemTransfers) ? db.repItemTransfers : [];
  const row = idVal
    ? list.find((r) => r.id === idVal)
    : list.find((r) => String(r.requestNumber || '').trim() === numVal);
  if (!row) {
    throw new AppError(404, 'أمر التحويل المرتبط غير موجود', 'TRANSFER_ORDER_NOT_FOUND');
  }
  return { id: row.id, number: row.requestNumber || numVal || null };
}

function assertCustomerCreditPolicy({ customerName = '', allowCredit = true, creditLimit = null, currentBalance = 0, additionalDebt = 0 }) {
  const debtDelta = round2(additionalDebt);
  if (debtDelta <= 0.009) return;
  if (allowCredit === false) {
    throw new AppError(
      403,
      `لا يُسمح بالبيع الآجل للعميل (${customerName || 'المحدد'})؛ البيع نقدي فقط.`,
      'CUSTOMER_CREDIT_DISABLED'
    );
  }
  const limitNum = creditLimit !== null && creditLimit !== undefined ? Number(creditLimit) : 0;
  if (Number.isFinite(limitNum) && limitNum > 0) {
    const projectedBalance = round2(Number(currentBalance || 0) + debtDelta);
    if (projectedBalance > round2(limitNum) + 0.009) {
      throw new AppError(
        409,
        `الرصيد الجديد للعميل (${projectedBalance.toFixed(2)}) يتجاوز حد الائتمان المسموح (${round2(limitNum).toFixed(2)}).`,
        'CUSTOMER_CREDIT_LIMIT_EXCEEDED'
      );
    }
  }
}

function hasTreasuryAuthority(actor) {
  if (!actor || actor.role === 'representative' || actor.role === 'customer') return false;
  return (
    actor.role === 'admin' ||
    Boolean(actor.permissions?.canManageCashboxes || actor.permissions?.canManageAccounts)
  );
}

function assertReturnCashboxAvailable(cashbox) {
  if (!cashbox) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
  const archived = Boolean(cashbox.is_archived ?? cashbox.isArchived);
  const status = String(cashbox.status || 'active').toLowerCase();
  const subtype = String(cashbox.subtype || '').toLowerCase();
  const id = String(cashbox.id || '');
  if (archived || status !== 'active' || subtype === 'in_transit' || id === 'cb-in-transit') {
    throw new AppError(409, 'لا يمكن تنفيذ المرتجع على خزينة موقوفة أو مؤرشفة أو حساب تحويلات معلّق', 'CASHBOX_NOT_AVAILABLE');
  }
  return cashbox;
}

async function assertSalesPricingPermissionsPgTx(client, actor, saleChannel, totals) {
  if (!actor || actor.role === 'admin') return;
  const perms = actor.permissions || {};
  const denyDiscount = perms.canApplyDiscount === false;
  const denyPriceEdit = perms.canEditSalePrice === false;
  if (!denyDiscount && !denyPriceEdit) return;

  if (denyDiscount) {
    const hasLineDiscount = (totals.items || []).some((it) => Number(it.discount || 0) > 0.009);
    const hasCartDiscount = Number(totals.discountTotal || 0) > 0.009;
    if (hasLineDiscount || hasCartDiscount) {
      throw new AppError(403, 'ليس لديك صلاحية منح خصم في فواتير البيع', 'FORBIDDEN_DISCOUNT');
    }
  }

  if (denyPriceEdit) {
    const pids = Array.from(new Set((totals.items || []).map((it) => String(it.productId || '').trim()).filter(Boolean)));
    if (pids.length > 0) {
      const pRes = await client.query(
        `SELECT id, name, base_unit, selling_price, wholesale_selling_price, retail_selling_price FROM products WHERE id = ANY($1::varchar[])`,
        [pids]
      );
      const uRes = await client.query(
        `SELECT product_id, name, conversion_factor, selling_price, wholesale_selling_price, retail_selling_price FROM product_units WHERE product_id = ANY($1::varchar[])`,
        [pids]
      );
      const pMap = new Map(pRes.rows.map((r) => [r.id, r]));
      const uMap = new Map();
      for (const ur of uRes.rows) {
        const list = uMap.get(ur.product_id) || [];
        list.push(ur);
        uMap.set(ur.product_id, list);
      }
      const channel = saleChannel === 'retail' ? 'retail' : 'wholesale';
      for (const it of totals.items || []) {
        if (it.isFreeGift) continue;
        const p = pMap.get(it.productId);
        if (!p) continue;
        let expected =
          channel === 'retail'
            ? Number(p.retail_selling_price || p.selling_price || 0)
            : Number(p.wholesale_selling_price || p.selling_price || 0);
        if (it.unit && it.unit !== p.base_unit) {
          const matched = (uMap.get(it.productId) || []).find((u) => u.name === it.unit);
          if (matched) {
            const unitChannelPrice =
              channel === 'retail'
                ? Number(matched.retail_selling_price || matched.selling_price || 0)
                : Number(matched.wholesale_selling_price || matched.selling_price || 0);
            expected = unitChannelPrice > 0
              ? unitChannelPrice
              : expected * Math.max(0.001, Number(matched.conversion_factor || it.unitFactor || 1));
          } else {
            expected = expected * Math.max(0.001, Number(it.unitFactor || 1));
          }
        }
        const expectedRounded = round2(expected);
        const actualRounded = round2(it.unitPrice);
        if (expectedRounded > 0 && Math.abs(actualRounded - expectedRounded) > 0.01) {
          throw new AppError(
            403,
            `ليس لديك صلاحية تعديل سعر بيع الصنف (${p.name}) داخل الفاتورة.`,
            'FORBIDDEN_EDIT_SALE_PRICE'
          );
        }
      }
    }
  }
}

function assertSalesPricingPermissionsJsonTx(db, actor, saleChannel, totals) {
  if (!actor || actor.role === 'admin') return;
  const perms = actor.permissions || {};
  const denyDiscount = perms.canApplyDiscount === false;
  const denyPriceEdit = perms.canEditSalePrice === false;
  if (!denyDiscount && !denyPriceEdit) return;

  if (denyDiscount) {
    const hasLineDiscount = (totals.items || []).some((it) => Number(it.discount || 0) > 0.009);
    const hasCartDiscount = Number(totals.discountTotal || 0) > 0.009;
    if (hasLineDiscount || hasCartDiscount) {
      throw new AppError(403, 'ليس لديك صلاحية منح خصم في فواتير البيع', 'FORBIDDEN_DISCOUNT');
    }
  }

  if (denyPriceEdit) {
    const channel = saleChannel === 'retail' ? 'retail' : 'wholesale';
    for (const it of totals.items || []) {
      if (it.isFreeGift) continue;
      const p = (db.products || []).find((row) => row.id === it.productId);
      if (!p) continue;
      let expected =
        channel === 'retail'
          ? Number(p.retailSellingPrice || p.sellingPrice || 0)
          : Number(p.wholesaleSellingPrice || p.sellingPrice || 0);
      if (it.unit && it.unit !== p.baseUnit) {
        const matched = (p.units || []).find((u) => u.name === it.unit);
        if (matched) {
          const unitChannelPrice =
            channel === 'retail'
              ? Number(matched.retailSellingPrice || matched.sellingPrice || 0)
              : Number(matched.wholesaleSellingPrice || matched.sellingPrice || 0);
          expected = unitChannelPrice > 0
            ? unitChannelPrice
            : expected * Math.max(0.001, Number(matched.conversionFactor || it.unitFactor || 1));
        } else {
          expected = expected * Math.max(0.001, Number(it.unitFactor || 1));
        }
      }
      const expectedRounded = round2(expected);
      const actualRounded = round2(it.unitPrice);
      if (expectedRounded > 0 && Math.abs(actualRounded - expectedRounded) > 0.01) {
        throw new AppError(
          403,
          `ليس لديك صلاحية تعديل سعر بيع الصنف (${p.name}) داخل الفاتورة.`,
          'FORBIDDEN_EDIT_SALE_PRICE'
        );
      }
    }
  }
}

function recomputeInvoiceTotals(payload, existingItems = []) {
  const items = Array.isArray(payload.items) ? payload.items : existingItems;
  if (!items || items.length === 0) {
    throw new AppError(400, 'الفاتورة يجب أن تحتوي على صنف واحد على الأقل', 'EMPTY_INVOICE_ITEMS');
  }
  let subtotal = 0;
  const normalizedItems = items.map((it) => {
    const rawQty = Number(it.quantity);
    if (!Number.isFinite(rawQty) || rawQty <= 0) {
      throw new AppError(400, `كمية الصنف (${it.productName || it.productId}) يجب أن تكون رقمًا أكبر من صفر`, 'INVALID_QUANTITY');
    }
    const qty = round3(rawQty);
    if (qty <= 0) throw new AppError(400, `كمية الصنف (${it.productName || it.productId}) يجب أن تكون أكبر من صفر`, 'INVALID_QUANTITY');

    const rawUnitPrice = Number(it.unitPrice);
    if (!Number.isFinite(rawUnitPrice) || rawUnitPrice < 0) {
      throw new AppError(400, `سعر الصنف (${it.productName || it.productId}) غير صالح`, 'INVALID_UNIT_PRICE');
    }
    const unitPrice = round2(rawUnitPrice);

    const rawDiscount = it.discount === undefined || it.discount === null || it.discount === '' ? 0 : Number(it.discount);
    if (!Number.isFinite(rawDiscount) || rawDiscount < 0) {
      throw new AppError(400, `خصم الصنف (${it.productName || it.productId}) غير صالح`, 'INVALID_ITEM_DISCOUNT');
    }
    const discount = round2(rawDiscount);
    const rawUnitFactor = it.unitFactor === undefined || it.unitFactor === null || it.unitFactor === '' ? 1 : Number(it.unitFactor);
    if (!Number.isFinite(rawUnitFactor) || rawUnitFactor <= 0) {
      throw new AppError(400, `معامل تحويل الوحدة للصنف (${it.productName || it.productId}) غير صالح`, 'INVALID_UNIT_FACTOR');
    }
    const unitFactor = rawUnitFactor;
    const grossLineTotal = round2(qty * unitPrice);
    if (discount > grossLineTotal + 0.009) {
      throw new AppError(400, `خصم الصنف (${it.productName || it.productId}) أكبر من إجمالي قيمته`, 'ITEM_DISCOUNT_EXCEEDS_LINE_TOTAL');
    }
    const lineTotal = round2(Math.max(0, grossLineTotal - discount));
    subtotal = round2(subtotal + qty * unitPrice);
    return {
      productId: it.productId,
      productCode: it.productCode || '',
      productName: it.productName || '',
      barcode: it.barcode || '',
      groupId: it.groupId || undefined,
      groupName: it.groupName || '',
      categoryId: it.categoryId || undefined,
      categoryName: it.categoryName || '',
      // Preserve invoice-time metadata through server-side total normalization.
      // The catalog may change while an offline invoice is waiting to sync.
      productSnapshot: it.productSnapshot && typeof it.productSnapshot === 'object' && !Array.isArray(it.productSnapshot)
        ? { ...it.productSnapshot }
        : undefined,
      unit: it.unit || 'قطعة',
      unitFactor,
      quantity: qty,
      unitPrice,
      regularUnitPrice:
        it.regularUnitPrice !== undefined && it.regularUnitPrice !== null
          ? round2(it.regularUnitPrice)
          : unitPrice,
      purchasePriceAtTime: round2(it.purchasePriceAtTime || 0),
      discount,
      offerDiscount: round2(it.offerDiscount || 0),
      appliedOfferId: it.appliedOfferId || undefined,
      isFreeGift: Boolean(it.isFreeGift),
      giftSourceOfferId: it.giftSourceOfferId || undefined,
      total: lineTotal,
    };
  });

  const itemDiscounts = round2(normalizedItems.reduce((s, i) => s + i.discount, 0));
  const rawCartOfferDiscount = payload.cartOfferDiscount === undefined || payload.cartOfferDiscount === null || payload.cartOfferDiscount === '' ? 0 : Number(payload.cartOfferDiscount);
  if (!Number.isFinite(rawCartOfferDiscount) || rawCartOfferDiscount < 0) {
    throw new AppError(400, 'خصم العرض على الفاتورة غير صالح', 'INVALID_CART_OFFER_DISCOUNT');
  }
  const cartOfferDiscount = round2(rawCartOfferDiscount);
  const rawDiscountTotal = payload.discountTotal === undefined || payload.discountTotal === null
    ? itemDiscounts + cartOfferDiscount
    : Number(payload.discountTotal);
  if (!Number.isFinite(rawDiscountTotal) || rawDiscountTotal < 0) {
    throw new AppError(400, 'إجمالي الخصومات غير صالح', 'INVALID_DISCOUNT_TOTAL');
  }
  const discountTotal = round2(rawDiscountTotal);
  if (discountTotal > subtotal + 0.009) {
    throw new AppError(400, 'إجمالي الخصومات لا يمكن أن يتجاوز إجمالي الأصناف', 'DISCOUNT_EXCEEDS_SUBTOTAL');
  }
  const rawTaxTotal = payload.taxTotal === undefined || payload.taxTotal === null || payload.taxTotal === '' ? 0 : Number(payload.taxTotal);
  if (!Number.isFinite(rawTaxTotal) || rawTaxTotal < 0) {
    throw new AppError(400, 'قيمة الضريبة غير صالحة', 'INVALID_TAX_TOTAL');
  }
  const taxTotal = round2(rawTaxTotal);
  const grandTotal = round2(subtotal - discountTotal + taxTotal);
  const rawAdvanceInput = payload.appliedAdvanceAmount === undefined || payload.appliedAdvanceAmount === null || payload.appliedAdvanceAmount === '' ? 0 : Number(payload.appliedAdvanceAmount);
  if (!Number.isFinite(rawAdvanceInput) || rawAdvanceInput < 0) {
    throw new AppError(400, 'قيمة الرصيد المقدم غير صالحة', 'INVALID_APPLIED_ADVANCE');
  }
  const rawAppliedAdvance = round2(rawAdvanceInput);

  let paidAmount;
  let appliedAdvanceAmount;
  const paidInput = payload.paidAtInvoice !== undefined
    ? payload.paidAtInvoice
    : (payload.paidAmount ?? (payload.paymentType === 'cash' ? grandTotal : 0));
  const rawPaidInput = paidInput === undefined || paidInput === null || paidInput === '' ? 0 : Number(paidInput);
  if (!Number.isFinite(rawPaidInput) || rawPaidInput < 0) {
    throw new AppError(400, 'قيمة المبلغ المدفوع غير صالحة', 'INVALID_PAID_AMOUNT');
  }
  const normalizedPaidInput = round2(rawPaidInput);
  if (rawAppliedAdvance > 0) {
    if (payload.paidAtInvoice !== undefined) {
      const cashAtInvoice = normalizedPaidInput;
      appliedAdvanceAmount = round2(Math.min(Math.max(0, grandTotal - cashAtInvoice), rawAppliedAdvance));
      paidAmount = round2(Math.min(grandTotal, cashAtInvoice + appliedAdvanceAmount));
    } else {
      paidAmount = Math.min(grandTotal, normalizedPaidInput);
      appliedAdvanceAmount = round2(Math.min(paidAmount, rawAppliedAdvance));
    }
  } else {
    appliedAdvanceAmount = 0;
    paidAmount = Math.min(grandTotal, normalizedPaidInput);
  }

  const remainingAmount = round2(Math.max(0, grandTotal - paidAmount));
  const paymentType = remainingAmount <= 0 ? 'cash' : paidAmount > 0 ? 'partial' : 'credit';

  return {
    items: normalizedItems,
    subtotal,
    discountTotal,
    cartOfferDiscount,
    taxTotal,
    grandTotal,
    paidAmount,
    appliedAdvanceAmount,
    remainingAmount,
    paymentType,
  };
}

// Shared transactional helper inside PostgreSQL transaction when an invoice transitions to 'confirmed'
export async function applyConfirmedEffectsPgTx(client, invoice, actor, options = {}) {
  const now = nowIso();
  const stRes = await client.query(`SELECT allow_negative_stock FROM system_settings LIMIT 1`);
  const allowNegative = Boolean(stRes.rows[0]?.allow_negative_stock) && Boolean(actor?.permissions?.canAllowNegativeInventory);

  const whRes = await client.query(`SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1`, [invoice.warehouseId]);
  if (!whRes.rows[0]) throw new AppError(404, 'المستودع غير موجود', 'WAREHOUSE_NOT_FOUND');
  const warehouseName = whRes.rows[0].name;

  const effActorCtx = await resolveActorIdentityPgTx(client, actor);
  if (invoice.type === 'quote') {
    return;
  }

  if (invoice.type === 'sales') {
    for (const item of invoice.items) {
      const pRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [item.productId]);
      const prod = pRes.rows[0];
      if (!prod) throw new AppError(404, `الصنف غير موجود (${item.productName})`, 'PRODUCT_NOT_FOUND');

      const stockMap = { ...(prod.stock_per_warehouse || {}) };
      const currentQty = Number(stockMap[invoice.warehouseId] || 0);
      const baseQty = round3(item.quantity * (item.unitFactor || 1));
      if (currentQty < baseQty && !allowNegative) {
        throw new AppError(
          409,
          `الرصيد المتاح من (${prod.name}) في ${warehouseName} هو ${currentQty}، وهو أقل من المطلوب (${baseQty})`,
          'INSUFFICIENT_STOCK'
        );
      }
      const nextQty = round3(currentQty - baseQty);
      stockMap[invoice.warehouseId] = nextQty;
      await client.query(`UPDATE products SET stock_per_warehouse = $1, updated_at = $2 WHERE id = $3`, [
        JSON.stringify(stockMap),
        now,
        prod.id,
      ]);

      const mvId = generateServerId('SM');
      await client.query(
        `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'sale', $8, $9, $10, $11, $12, $13, 'sales', $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
        [
          mvId,
          mvId,
          invoice.date,
          prod.id,
          prod.name,
          invoice.warehouseId,
          warehouseName,
          baseQty,
          item.unit,
          item.unitFactor || 1,
          item.purchasePriceAtTime || Number(prod.purchase_price || 0),
          currentQty,
          nextQty,
          invoice.id,
          invoice.invoiceNumber,
          item.isFreeGift
            ? `بند هدية مجانية ضمن فاتورة مبيعات رقم ${invoice.invoiceNumber}`
            : `فاتورة مبيعات رقم ${invoice.invoiceNumber}`,
          actor.fullName,
          actor.id || null,
          effActorCtx.actorIdentityId || null,
          effActorCtx.actorEmployeeId || null,
          effActorCtx.actingRole || actor.role || null,
          now,
        ]
      );
    }

    const appliedAdv = round2(Math.max(0, Number(invoice.appliedAdvanceAmount || 0)));
    const cashAtInvoice = round2(Math.max(0, Number(invoice.paidAmount || 0) - appliedAdv));
    const customerBalanceDelta = round2(Number(invoice.remainingAmount || 0) + appliedAdv);

    if (invoice.customerId) {
      const cRes = await client.query(`SELECT * FROM customers WHERE id = $1 FOR UPDATE`, [invoice.customerId]);
      if (cRes.rows[0]) {
        const cust = cRes.rows[0];
        assertCustomerCreditPolicy({
          customerName: cust.name || invoice.customerName,
          allowCredit: cust.allow_credit !== false,
          creditLimit: cust.credit_limit,
          currentBalance: Number(cust.current_balance || 0),
          additionalDebt: customerBalanceDelta,
        });
        const nextBalance = round2(Number(cust.current_balance || 0) + customerBalanceDelta);
        await client.query(`UPDATE customers SET current_balance = $1, updated_at = $2 WHERE id = $3`, [
          nextBalance,
          now,
          cust.id,
        ]);
      }
    }

    if (cashAtInvoice > 0) {
      const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [invoice.cashboxId]);
      if (!cbRes.rows[0]) throw new AppError(404, 'الخزينة غير موجودة', 'CASHBOX_NOT_FOUND');
      const nextCb = round2(Number(cbRes.rows[0].current_balance || 0) + cashAtInvoice);
      await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextCb, invoice.cashboxId]);

      const txId = generateServerId('FT');
      const txNo = await nextFinTxNoPg(client);
      await client.query(
        `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, linked_rep_transfer_id, linked_rep_transfer_number, description, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
         VALUES ($1, $2, $3, 'customer_payment', $4, $5, $6, $7, 'مبيعات نقدية', $8, $9, 'sales', $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)`,
        [
          txId,
          txNo,
          invoice.date,
          cashAtInvoice,
          cbRes.rows[0].id,
          cbRes.rows[0].name,
          nextCb,
          invoice.customerId || null,
          invoice.customerName || '',
          invoice.id,
          invoice.invoiceNumber,
          invoice.linkedRepTransferId || null,
          invoice.linkedRepTransferNumber || null,
          `تحصيل دفعة مبيعات فاتورة رقم ${invoice.invoiceNumber}`,
          actor.fullName,
          actor.id || null,
          effActorCtx.actorIdentityId || null,
          effActorCtx.actorEmployeeId || null,
          effActorCtx.actingRole || actor.role || null,
          now,
        ]
      );
    }

    if (invoice.representativeId && cashAtInvoice > 0) {
      const repRes = await client.query(`SELECT * FROM representatives WHERE id = $1 FOR UPDATE`, [invoice.representativeId]);
      if (repRes.rows[0]) {
        const nextRep = round2(Number(repRes.rows[0].current_balance || 0) + cashAtInvoice);
        await client.query(`UPDATE representatives SET current_balance = $1 WHERE id = $2`, [nextRep, invoice.representativeId]);
      }
    }

    if (invoice.linkedRepTransferId) {
      await client.query(
        `UPDATE rep_item_transfers SET invoice_id = $1, invoice_number = $2 WHERE id = $3`,
        [invoice.id, invoice.invoiceNumber, invoice.linkedRepTransferId]
      );
    }
  } else if (invoice.type === 'purchase') {
    for (const item of invoice.items) {
      const pRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [item.productId]);
      const prod = pRes.rows[0];
      if (!prod) throw new AppError(404, `الصنف غير موجود (${item.productName})`, 'PRODUCT_NOT_FOUND');

      const stockMap = { ...(prod.stock_per_warehouse || {}) };
      const currentQty = Number(stockMap[invoice.warehouseId] || 0);
      const baseQty = round3(item.quantity * (item.unitFactor || 1));
      const nextQty = round3(currentQty + baseQty);
      stockMap[invoice.warehouseId] = nextQty;
      const baseItemCost = round2(item.unitPrice / Math.max(0.001, item.unitFactor || 1)) || Number(prod.purchase_price || 0);

      await client.query(
        `UPDATE products SET stock_per_warehouse = $1, purchase_price = $2, updated_at = $3 WHERE id = $4`,
        [JSON.stringify(stockMap), baseItemCost, now, prod.id]
      );

      const mvId = generateServerId('SM');
      await client.query(
        `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'purchase', $8, $9, $10, $11, $12, $13, 'purchase', $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
        [
          mvId,
          mvId,
          invoice.date,
          prod.id,
          prod.name,
          invoice.warehouseId,
          warehouseName,
          baseQty,
          item.unit,
          item.unitFactor || 1,
          baseItemCost,
          currentQty,
          nextQty,
          invoice.id,
          invoice.invoiceNumber,
          `فاتورة مشتريات رقم ${invoice.invoiceNumber}`,
          actor.fullName,
          actor.id || null,
          effActorCtx.actorIdentityId || null,
          effActorCtx.actorEmployeeId || null,
          effActorCtx.actingRole || actor.role || null,
          now,
        ]
      );
    }

    if (invoice.supplierId) {
      const sRes = await client.query(`SELECT * FROM suppliers WHERE id = $1 FOR UPDATE`, [invoice.supplierId]);
      if (sRes.rows[0]) {
        const nextSupp = round2(Number(sRes.rows[0].current_balance || 0) + Number(invoice.remainingAmount || 0));
        await client.query(`UPDATE suppliers SET current_balance = $1 WHERE id = $2`, [nextSupp, invoice.supplierId]);
      }
    }

    if (invoice.paidAmount > 0) {
      const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [invoice.cashboxId]);
      if (!cbRes.rows[0]) throw new AppError(404, 'الخزينة غير موجودة', 'CASHBOX_NOT_FOUND');
      const nextCb = round2(Number(cbRes.rows[0].current_balance || 0) - Number(invoice.paidAmount || 0));
      await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextCb, invoice.cashboxId]);

      const txId = generateServerId('FT');
      const txNo = await nextFinTxNoPg(client);
      await client.query(
        `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, description, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
         VALUES ($1, $2, $3, 'supplier_payment', $4, $5, $6, $7, 'مشتريات نقدية', $8, $9, 'purchase', $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
        [
          txId,
          txNo,
          invoice.date,
          invoice.paidAmount,
          cbRes.rows[0].id,
          cbRes.rows[0].name,
          nextCb,
          invoice.supplierId || null,
          invoice.supplierName || '',
          invoice.id,
          invoice.invoiceNumber,
          `سداد دفعة مشتريات فاتورة رقم ${invoice.invoiceNumber}`,
          actor.fullName,
          actor.id || null,
          effActorCtx.actorIdentityId || null,
          effActorCtx.actorEmployeeId || null,
          effActorCtx.actingRole || actor.role || null,
          now,
        ]
      );
    }
    return evaluateBackInStockTransitionsPgTx(client, {
      productIds: (invoice.items || []).map((it) => it.productId),
      triggerSource: 'purchase_invoice',
      triggerDocId: invoice.id,
      triggerDocNumber: invoice.invoiceNumber,
      actor,
    });
  }
  return { updatedRequests: [], createdNotifications: [] };
}

export function applyConfirmedEffectsJsonTx(db, invoice, actor) {
  const now = nowIso();
  const allowNegative = Boolean(db.settings?.allowNegativeStock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
  const wh = db.warehouses.find((w) => w.id === invoice.warehouseId);
  if (!wh) throw new AppError(404, 'المستودع غير موجود', 'WAREHOUSE_NOT_FOUND');

  const effActorCtxJson = resolveActorIdentityJsonTx(db, actor);
  if (invoice.type === 'quote') {
    return;
  }

  if (invoice.type === 'sales') {
    if (!allowNegative) {
      for (const item of invoice.items) {
        const prod = db.products.find((p) => p.id === item.productId);
        if (!prod) throw new AppError(404, `الصنف غير موجود (${item.productName})`, 'PRODUCT_NOT_FOUND');
        const avail = Number(prod.stockPerWarehouse?.[invoice.warehouseId] || 0);
        const req = round3(item.quantity * (item.unitFactor || 1));
        if (avail < req) {
          throw new AppError(
            409,
            `الرصيد المتاح من (${prod.name}) في ${wh.name} هو ${avail}، وهو أقل من المطلوب (${req})`,
            'INSUFFICIENT_STOCK'
          );
        }
      }
    }

    for (const item of invoice.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      const baseQty = round3(item.quantity * (item.unitFactor || 1));
      const curQty = Number(prod.stockPerWarehouse?.[invoice.warehouseId] || 0);
      const nextQty = round3(curQty - baseQty);
      prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [invoice.warehouseId]: nextQty };

      const mvId = generateServerId('SM');
      db.stockMovements.unshift({
        id: mvId,
        movementNumber: mvId,
        date: invoice.date,
        type: 'sale',
        productId: prod.id,
        productName: prod.name,
        warehouseId: invoice.warehouseId,
        warehouseName: wh.name,
        quantity: baseQty,
        unit: item.unit || prod.baseUnit,
        unitFactor: Number(item.unitFactor || 1),
        unitCost: item.purchasePriceAtTime || prod.purchasePrice || 0,
        balanceBefore: curQty,
        balanceAfter: nextQty,
        relatedDocType: 'sales',
        referenceId: invoice.id,
        referenceNumber: invoice.invoiceNumber,
        notes: item.isFreeGift
          ? `بند هدية مجانية ضمن فاتورة مبيعات رقم ${invoice.invoiceNumber}`
          : `فاتورة مبيعات رقم ${invoice.invoiceNumber}`,
        createdBy: actor.fullName,
        createdByUserId: actor.id,
        actorIdentityId: effActorCtxJson.actorIdentityId || undefined,
        actorEmployeeId: effActorCtxJson.actorEmployeeId || undefined,
        actingRole: effActorCtxJson.actingRole || actor.role || undefined,
        createdAt: now,
      });
    }

    const appliedAdv = round2(Math.max(0, Number(invoice.appliedAdvanceAmount || 0)));
    const cashAtInvoice = round2(Math.max(0, Number(invoice.paidAmount || 0) - appliedAdv));
    const customerBalanceDelta = round2(Number(invoice.remainingAmount || 0) + appliedAdv);

    if (invoice.customerId) {
      const cust = db.customers.find((c) => c.id === invoice.customerId);
      if (cust) {
        assertCustomerCreditPolicy({
          customerName: cust.name || invoice.customerName,
          allowCredit: cust.allowCredit !== false,
          creditLimit: cust.creditLimit,
          currentBalance: Number(cust.currentBalance || 0),
          additionalDebt: customerBalanceDelta,
        });
        cust.currentBalance = round2(Number(cust.currentBalance || 0) + customerBalanceDelta);
      }
    }

    if (cashAtInvoice > 0) {
      const cb = db.cashboxes.find((c) => c.id === invoice.cashboxId);
      if (!cb) throw new AppError(404, 'الخزينة غير موجودة', 'CASHBOX_NOT_FOUND');
      cb.currentBalance = round2(Number(cb.currentBalance || 0) + cashAtInvoice);
      db.financialTransactions.unshift({
        id: generateServerId('FT'),
        transactionNumber: nextFinTxNoJson(db),
        date: invoice.date,
        type: 'customer_payment',
        cashboxId: cb.id,
        cashboxName: cb.name,
        balanceAfter: cb.currentBalance,
        amount: cashAtInvoice,
        category: 'مبيعات نقدية',
        relatedDocType: 'sales',
        relatedDocId: invoice.id,
        relatedDocNumber: invoice.invoiceNumber,
        linkedRepTransferId: invoice.linkedRepTransferId || undefined,
        linkedRepTransferNumber: invoice.linkedRepTransferNumber || undefined,
        relatedEntityId: invoice.customerId,
        partyId: invoice.customerId,
        partyName: invoice.customerName,
        description: `تحصيل دفعة مبيعات فاتورة رقم ${invoice.invoiceNumber}`,
        createdBy: actor.fullName,
        createdByUserId: actor.id,
        actorIdentityId: effActorCtxJson.actorIdentityId || undefined,
        actorEmployeeId: effActorCtxJson.actorEmployeeId || undefined,
        actingRole: effActorCtxJson.actingRole || actor.role || undefined,
        createdAt: now,
      });
    }

    if (invoice.representativeId && cashAtInvoice > 0) {
      const rep = db.representatives.find((r) => r.id === invoice.representativeId);
      if (rep) rep.currentBalance = round2(Number(rep.currentBalance || 0) + cashAtInvoice);
    }

    if (invoice.linkedRepTransferId) {
      const rit = db.repItemTransfers.find((x) => x.id === invoice.linkedRepTransferId);
      if (rit) {
        rit.invoiceId = invoice.id;
        rit.invoiceNumber = invoice.invoiceNumber;
      }
    }
  } else if (invoice.type === 'purchase') {
    for (const item of invoice.items) {
      const prod = db.products.find((p) => p.id === item.productId);
      if (!prod) throw new AppError(404, `الصنف غير موجود (${item.productName})`, 'PRODUCT_NOT_FOUND');
      const baseQty = round3(item.quantity * (item.unitFactor || 1));
      const curQty = Number(prod.stockPerWarehouse?.[invoice.warehouseId] || 0);
      const nextQty = round3(curQty + baseQty);
      prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [invoice.warehouseId]: nextQty };
      const baseItemCost = round2(item.unitPrice / Math.max(0.001, item.unitFactor || 1)) || prod.purchasePrice;
      prod.purchasePrice = baseItemCost;

      const mvId = generateServerId('SM');
      db.stockMovements.unshift({
        id: mvId,
        movementNumber: mvId,
        date: invoice.date,
        type: 'purchase',
        productId: prod.id,
        productName: prod.name,
        warehouseId: invoice.warehouseId,
        warehouseName: wh.name,
        quantity: baseQty,
        unit: item.unit || prod.baseUnit,
        unitFactor: Number(item.unitFactor || 1),
        unitCost: baseItemCost,
        balanceBefore: curQty,
        balanceAfter: nextQty,
        relatedDocType: 'purchase',
        referenceId: invoice.id,
        referenceNumber: invoice.invoiceNumber,
        notes: `فاتورة مشتريات رقم ${invoice.invoiceNumber}`,
        createdBy: actor.fullName,
        createdByUserId: actor.id,
        actorIdentityId: effActorCtxJson.actorIdentityId || undefined,
        actorEmployeeId: effActorCtxJson.actorEmployeeId || undefined,
        actingRole: effActorCtxJson.actingRole || actor.role || undefined,
        createdAt: now,
      });
    }

    if (invoice.supplierId) {
      const supp = db.suppliers.find((s) => s.id === invoice.supplierId);
      if (supp) supp.currentBalance = round2(Number(supp.currentBalance || 0) + Number(invoice.remainingAmount || 0));
    }

    if (invoice.paidAmount > 0) {
      const cb = db.cashboxes.find((c) => c.id === invoice.cashboxId);
      if (!cb) throw new AppError(404, 'الخزينة غير موجودة', 'CASHBOX_NOT_FOUND');
      cb.currentBalance = round2(Number(cb.currentBalance || 0) - Number(invoice.paidAmount || 0));
      db.financialTransactions.unshift({
        id: generateServerId('FT'),
        transactionNumber: nextFinTxNoJson(db),
        date: invoice.date,
        type: 'supplier_payment',
        cashboxId: cb.id,
        cashboxName: cb.name,
        balanceAfter: cb.currentBalance,
        amount: invoice.paidAmount,
        category: 'مشتريات نقدية',
        relatedDocType: 'purchase',
        relatedDocId: invoice.id,
        relatedDocNumber: invoice.invoiceNumber,
        partyId: invoice.supplierId,
        partyName: invoice.supplierName,
        description: `سداد دفعة مشتريات فاتورة رقم ${invoice.invoiceNumber}`,
        createdBy: actor.fullName,
        createdByUserId: actor.id,
        actorIdentityId: effActorCtxJson.actorIdentityId || undefined,
        actorEmployeeId: effActorCtxJson.actorEmployeeId || undefined,
        actingRole: effActorCtxJson.actingRole || actor.role || undefined,
        createdAt: now,
      });
    }
    return evaluateBackInStockTransitionsJsonTx(db, {
      productIds: (invoice.items || []).map((it) => it.productId),
      triggerSource: 'purchase_invoice',
      triggerDocId: invoice.id,
      triggerDocNumber: invoice.invoiceNumber,
      actor,
    });
  }
  return { updatedRequests: [], createdNotifications: [] };
}

async function resolvePurchaseItemsWithInlineProductsPgTx(client, rawItems = [], now) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return rawItems;
  const needsInline = rawItems.some((it) => it && !it.productId && it.newProduct);
  if (!needsInline) return rawItems;

  const pRes = await client.query(`SELECT * FROM products`);
  const uRes = await client.query(`SELECT * FROM product_units`);
  const unitsByProd = new Map();
  for (const u of uRes.rows) {
    const list = unitsByProd.get(u.product_id) || [];
    list.push(u);
    unitsByProd.set(u.product_id, list);
  }
  const catalogList = pRes.rows.map((p) => mapPgProductRow(p, unitsByProd.get(p.id) || []));

  const resolved = [];
  for (const item of rawItems) {
    if (item.productId || !item.newProduct) {
      resolved.push(item);
      continue;
    }
    const np = item.newProduct || {};
    const name = String(np.name || item.productName || '').trim();
    if (!name) {
      throw new AppError(400, 'اسم الصنف الجديد مطلوب عند إضافته داخل الفاتورة', 'INVALID_PRODUCT_NAME');
    }
    const candidate = {
      name,
      barcode: String(np.barcode || item.barcode || '').trim(),
      code: String(np.code || '').trim(),
      category: String(np.category || 'عام').trim() || 'عام',
      categoryId: String(np.categoryId || '').trim() || undefined,
      groupId: String(np.groupId || '').trim() || undefined,
      groupName: String(np.groupName || '').trim(),
      baseUnit: String(np.baseUnit || item.unit || 'قطعة').trim() || 'قطعة',
    };
    const dupCheck = findProductDuplicateMatchInList(catalogList, candidate);
    if (dupCheck.exactMatch) {
      const ex = dupCheck.exactMatch;
      resolved.push({
        ...item,
        productId: ex.id,
        productName: ex.name,
        barcode: ex.barcode || candidate.barcode || '',
        groupId: ex.groupId || undefined,
        groupName: ex.groupName || '',
        categoryId: ex.categoryId || undefined,
        categoryName: ex.category || '',
        unit: item.unit || ex.baseUnit || candidate.baseUnit,
        unitFactor: Number(item.unitFactor || 1),
        purchasePriceAtTime: round2(item.unitPrice ?? ex.purchasePrice ?? 0),
        newProduct: undefined,
      });
      continue;
    }

    let resolvedCatId = candidate.categoryId || null;
    let resolvedCatName = candidate.category;
    let resolvedGroupId = candidate.groupId || null;
    let resolvedGroupName = candidate.groupName || '';
    if (resolvedCatId) {
      const cRow = (await client.query(`SELECT id, name, group_id, group_name FROM product_categories WHERE id = $1 LIMIT 1`, [resolvedCatId])).rows[0];
      if (cRow) {
        resolvedCatName = cRow.name;
        if (!resolvedGroupId && cRow.group_id) resolvedGroupId = cRow.group_id;
        if (!resolvedGroupName && cRow.group_name) resolvedGroupName = cRow.group_name;
      }
    }
    if (!resolvedGroupId && resolvedGroupName) {
      const targetGrpNorm = normalizeArabicProductText(resolvedGroupName);
      const allGrps = (await client.query(`SELECT id, name, normalized_name FROM product_groups`)).rows || [];
      const existGrp = allGrps.find(
        (g) =>
          (g.normalized_name && g.normalized_name === targetGrpNorm) ||
          normalizeArabicProductText(g.name) === targetGrpNorm
      );
      if (existGrp) {
        resolvedGroupId = existGrp.id;
        resolvedGroupName = existGrp.name;
      } else {
        const newGrpId = generateServerId('GRP');
        const grpImg = resolveTaxonomyImageInput('groups', newGrpId, { image: np.groupImage }, null) || null;
        const maxGrpSortRes = await client.query(`SELECT COALESCE(MAX(sort_order), -1) AS m FROM product_groups`);
        const nextGrpSort = Number(maxGrpSortRes.rows[0]?.m ?? -1) + 1;
        await client.query(
          `INSERT INTO product_groups (id, name, normalized_name, description, status, image, sort_order, created_at, updated_at)
           VALUES ($1, $2, $3, '', 'active', $4, $5, $6, $6)`,
          [newGrpId, resolvedGroupName, targetGrpNorm, grpImg, nextGrpSort, now]
        );
        resolvedGroupId = newGrpId;
      }
    }
    if (resolvedGroupId) {
      const gRow = (await client.query(`SELECT id, name FROM product_groups WHERE id = $1 LIMIT 1`, [resolvedGroupId])).rows[0];
      if (gRow) resolvedGroupName = gRow.name;
    }
    if (!resolvedCatId && resolvedCatName && resolvedCatName !== 'عام') {
      const targetCatNorm = normalizeArabicProductText(resolvedCatName);
      const targetGroupKey = String(resolvedGroupId || '');
      const allCats = (await client.query(`SELECT id, name, normalized_name, group_id FROM product_categories`)).rows || [];
      const existCat = allCats.find(
        (c) =>
          String(c.group_id || '') === targetGroupKey &&
          ((c.normalized_name && c.normalized_name === targetCatNorm) ||
            normalizeArabicProductText(c.name) === targetCatNorm)
      );
      if (existCat) {
        resolvedCatId = existCat.id;
        resolvedCatName = existCat.name;
      } else {
        const newCatId = generateServerId('CAT');
        const catImg = resolveTaxonomyImageInput('categories', newCatId, { image: np.categoryImage }, null) || null;
        const maxCatSortRes = await client.query(
          `SELECT COALESCE(MAX(sort_order), -1) AS m FROM product_categories WHERE group_id = $1`,
          [targetGroupKey]
        );
        const nextCatSort = Number(maxCatSortRes.rows[0]?.m ?? -1) + 1;
        await client.query(
          `INSERT INTO product_categories (id, name, normalized_name, description, group_id, group_name, status, image, sort_order, created_at, updated_at)
           VALUES ($1, $2, $3, '', $4, $5, 'active', $6, $7, $8, $8)`,
          [newCatId, resolvedCatName, targetCatNorm, targetGroupKey, resolvedGroupName || '', catImg, nextCatSort, now]
        );
        resolvedCatId = newCatId;
      }
    }

    const resolvedUnit = await resolveProductUnitPgTx(client, {
      unitId: np.unitId,
      baseUnit: candidate.baseUnit,
    }, null);

    const newProdId = generateServerId('PRD');
    let finalCode = candidate.code || (await generateUniqueProductCodePgTx(client));
    if (candidate.code && catalogList.some((p) => String(p.code || '').trim().toLowerCase() === candidate.code.toLowerCase())) {
      if (np.codeAutoGenerated) {
        finalCode = await generateUniqueProductCodePgTx(client);
      } else {
        throw new AppError(409, 'كود الصنف مستخدم مسبقًا', 'DUPLICATE_PRODUCT_CODE');
      }
    }
    const purchasePrice = round2(np.purchasePrice ?? (Number(item.unitPrice || 0) / Math.max(0.001, Number(item.unitFactor || 1))));
    const sellingPrice = round2(np.sellingPrice ?? np.wholesaleSellingPrice ?? np.retailSellingPrice ?? 0);
    const wholesaleSellingPrice =
      np.wholesaleSellingPrice !== undefined && np.wholesaleSellingPrice !== null && np.wholesaleSellingPrice !== ''
        ? round2(Math.max(0, Number(np.wholesaleSellingPrice)))
        : null;
    const retailSellingPrice =
      np.retailSellingPrice !== undefined && np.retailSellingPrice !== null && np.retailSellingPrice !== ''
        ? round2(Math.max(0, Number(np.retailSellingPrice)))
        : null;
    const wholesaleVisible = np.wholesaleVisible !== false && np.showInWholesale !== false;
    const retailVisible = np.retailVisible !== false && np.showInRetail !== false;
    const cleanClass1 = String(np.class1 || '').trim() || null;
    const cleanClass2 = String(np.class2 || '').trim() || null;
    const resolvedInlineImage = resolveProductImageInput(newProdId, np, null) || null;
    const inlineUnits = Array.isArray(np.units)
      ? np.units
          .filter((u) => u && String(u.name || '').trim())
          .map((u, idx) => ({
            id: u.id || `${newProdId}-U-${idx + 1}`,
            name: String(u.name).trim(),
            conversionFactor: Math.max(0.001, Number(u.conversionFactor || 1)),
            barcode: String(u.barcode || '').trim(),
            purchasePrice: round2(Math.max(0, Number(u.purchasePrice ?? 0))),
            sellingPrice: round2(Math.max(0, Number(u.sellingPrice ?? 0))),
            wholesaleSellingPrice:
              u.wholesaleSellingPrice !== undefined && u.wholesaleSellingPrice !== null && u.wholesaleSellingPrice !== ''
                ? round2(Math.max(0, Number(u.wholesaleSellingPrice)))
                : null,
            retailSellingPrice:
              u.retailSellingPrice !== undefined && u.retailSellingPrice !== null && u.retailSellingPrice !== ''
                ? round2(Math.max(0, Number(u.retailSellingPrice)))
                : null,
          }))
      : [];

    await client.query(
      `INSERT INTO products (id, code, barcode, name, category, category_id, group_id, group_name, base_unit, unit_id, class1, class2, purchase_price, selling_price, wholesale_selling_price, retail_selling_price, wholesale_visible, retail_visible, show_in_wholesale, show_in_retail, min_stock_level, stock_per_warehouse, image, notes, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, '{}'::jsonb, $22, $23, 'active', $24)`,
      [
        newProdId,
        finalCode,
        candidate.barcode,
        name,
        resolvedCatName,
        resolvedCatId,
        resolvedGroupId,
        resolvedGroupName,
        resolvedUnit.baseUnit,
        resolvedUnit.unitId,
        cleanClass1,
        cleanClass2,
        purchasePrice,
        sellingPrice,
        wholesaleSellingPrice,
        retailSellingPrice,
        wholesaleVisible,
        retailVisible,
        wholesaleVisible,
        retailVisible,
        round2(np.minStockLevel || 0),
        resolvedInlineImage,
        String(np.notes || '').trim(),
        now,
      ]
    );
    for (const u of inlineUnits) {
      await client.query(
        `INSERT INTO product_units (id, product_id, name, conversion_factor, barcode, purchase_price, selling_price, wholesale_selling_price, retail_selling_price)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          u.id,
          newProdId,
          u.name,
          u.conversionFactor,
          u.barcode,
          u.purchasePrice,
          u.sellingPrice,
          u.wholesaleSellingPrice,
          u.retailSellingPrice,
        ]
      );
    }

    const createdObj = {
      id: newProdId,
      code: finalCode,
      barcode: candidate.barcode,
      name,
      category: resolvedCatName,
      categoryId: resolvedCatId || undefined,
      groupId: resolvedGroupId || undefined,
      groupName: resolvedGroupName,
      class1: cleanClass1 || undefined,
      class2: cleanClass2 || undefined,
      baseUnit: resolvedUnit.baseUnit,
      unitId: resolvedUnit.unitId || undefined,
      units: inlineUnits.map((u) => ({
        ...u,
        ...(u.wholesaleSellingPrice !== null ? { wholesaleSellingPrice: u.wholesaleSellingPrice } : {}),
        ...(u.retailSellingPrice !== null ? { retailSellingPrice: u.retailSellingPrice } : {}),
      })),
      purchasePrice,
      sellingPrice,
      ...(wholesaleSellingPrice !== null ? { wholesaleSellingPrice } : {}),
      ...(retailSellingPrice !== null ? { retailSellingPrice } : {}),
      wholesaleVisible,
      retailVisible,
      showInWholesale: wholesaleVisible,
      showInRetail: retailVisible,
      ...(resolvedInlineImage ? { image: resolvedInlineImage } : {}),
      stockPerWarehouse: {},
      status: 'active',
    };
    catalogList.push(createdObj);

    resolved.push({
      ...item,
      productId: newProdId,
      productName: name,
      barcode: candidate.barcode,
      groupId: resolvedGroupId || undefined,
      groupName: resolvedGroupName,
      categoryId: resolvedCatId || undefined,
      categoryName: resolvedCatName,
      unit: item.unit || resolvedUnit.baseUnit,
      unitFactor: Number(item.unitFactor || 1),
      purchasePriceAtTime: round2(item.unitPrice ?? purchasePrice),
      newProduct: undefined,
    });
  }
  return resolved;
}

function resolvePurchaseItemsWithInlineProductsJsonTx(db, rawItems = [], now) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return rawItems;
  const needsInline = rawItems.some((it) => it && !it.productId && it.newProduct);
  if (!needsInline) return rawItems;

  const resolved = [];
  for (const item of rawItems) {
    if (item.productId || !item.newProduct) {
      resolved.push(item);
      continue;
    }
    const np = item.newProduct || {};
    const name = String(np.name || item.productName || '').trim();
    if (!name) {
      throw new AppError(400, 'اسم الصنف الجديد مطلوب عند إضافته داخل الفاتورة', 'INVALID_PRODUCT_NAME');
    }
    const candidate = {
      name,
      barcode: String(np.barcode || item.barcode || '').trim(),
      code: String(np.code || '').trim(),
      category: String(np.category || 'عام').trim() || 'عام',
      categoryId: String(np.categoryId || '').trim() || undefined,
      groupId: String(np.groupId || '').trim() || undefined,
      groupName: String(np.groupName || '').trim(),
      baseUnit: String(np.baseUnit || item.unit || 'قطعة').trim() || 'قطعة',
    };
    const dupCheck = findProductDuplicateMatchInList(db.products, candidate);
    if (dupCheck.exactMatch) {
      const ex = dupCheck.exactMatch;
      resolved.push({
        ...item,
        productId: ex.id,
        productName: ex.name,
        barcode: ex.barcode || candidate.barcode || '',
        groupId: ex.groupId || undefined,
        groupName: ex.groupName || '',
        categoryId: ex.categoryId || undefined,
        categoryName: ex.category || '',
        unit: item.unit || ex.baseUnit || candidate.baseUnit,
        unitFactor: Number(item.unitFactor || 1),
        purchasePriceAtTime: round2(item.unitPrice ?? ex.purchasePrice ?? 0),
        newProduct: undefined,
      });
      continue;
    }

    let resolvedCatId = candidate.categoryId || undefined;
    let resolvedCatName = candidate.category;
    let resolvedGroupId = candidate.groupId || undefined;
    let resolvedGroupName = candidate.groupName || '';
    if (resolvedCatId) {
      const catObj = (db.categories || []).find((c) => c.id === resolvedCatId);
      if (catObj) {
        resolvedCatName = catObj.name;
        if (!resolvedGroupId && catObj.groupId) resolvedGroupId = catObj.groupId;
        if (!resolvedGroupName && catObj.groupName) resolvedGroupName = catObj.groupName;
      }
    }
    if (!resolvedGroupId && resolvedGroupName) {
      if (!Array.isArray(db.productGroups)) db.productGroups = [];
      const targetGrpNorm = normalizeArabicProductText(resolvedGroupName);
      const existGrp = db.productGroups.find((g) => normalizeArabicProductText(g.name) === targetGrpNorm);
      if (existGrp) {
        resolvedGroupId = existGrp.id;
        resolvedGroupName = existGrp.name;
      } else {
        const newGrpId = generateServerId('GRP');
        const grpImg = resolveTaxonomyImageInput('groups', newGrpId, { image: np.groupImage }, null) || null;
        const maxGrpSort = db.productGroups.reduce((m, g) => Math.max(m, Number.isFinite(Number(g.sortOrder)) ? Number(g.sortOrder) : -1), -1);
        db.productGroups.push({
          id: newGrpId,
          name: resolvedGroupName,
          description: '',
          ...(grpImg ? { image: grpImg } : {}),
          sortOrder: maxGrpSort + 1,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        resolvedGroupId = newGrpId;
      }
    }
    if (resolvedGroupId) {
      const grpObj = (db.productGroups || []).find((g) => g.id === resolvedGroupId);
      if (grpObj) resolvedGroupName = grpObj.name;
    }
    if (!resolvedCatId && resolvedCatName && resolvedCatName !== 'عام') {
      if (!Array.isArray(db.categories)) db.categories = [];
      const targetCatNorm = normalizeArabicProductText(resolvedCatName);
      const targetGroupKey = String(resolvedGroupId || '');
      const existCat = db.categories.find(
        (c) => String(c.groupId || '') === targetGroupKey && normalizeArabicProductText(c.name) === targetCatNorm
      );
      if (existCat) {
        resolvedCatId = existCat.id;
        resolvedCatName = existCat.name;
      } else {
        const newCatId = generateServerId('CAT');
        const catImg = resolveTaxonomyImageInput('categories', newCatId, { image: np.categoryImage }, null) || null;
        const maxCatSort = db.categories
          .filter((c) => String(c.groupId || '') === targetGroupKey)
          .reduce((m, c) => Math.max(m, Number.isFinite(Number(c.sortOrder)) ? Number(c.sortOrder) : -1), -1);
        db.categories.push({
          id: newCatId,
          name: resolvedCatName,
          ...(targetGroupKey ? { groupId: targetGroupKey } : {}),
          groupName: resolvedGroupName || '',
          description: '',
          ...(catImg ? { image: catImg } : {}),
          sortOrder: maxCatSort + 1,
          status: 'active',
          createdAt: now,
          updatedAt: now,
        });
        resolvedCatId = newCatId;
      }
    }

    const resolvedUnit = resolveProductUnitJsonTx(db, {
      unitId: np.unitId,
      baseUnit: candidate.baseUnit,
    }, null);

    const newProdId = generateServerId('PRD');
    let finalCode = candidate.code || generateUniqueProductCodeJsonTx(db);
    if (candidate.code && (db.products || []).some((p) => String(p.code || '').trim().toLowerCase() === candidate.code.toLowerCase())) {
      if (np.codeAutoGenerated) {
        finalCode = generateUniqueProductCodeJsonTx(db);
      } else {
        throw new AppError(409, 'كود الصنف مستخدم مسبقًا', 'DUPLICATE_PRODUCT_CODE');
      }
    }
    const purchasePrice = round2(np.purchasePrice ?? (Number(item.unitPrice || 0) / Math.max(0.001, Number(item.unitFactor || 1))));
    const sellingPrice = round2(np.sellingPrice ?? np.wholesaleSellingPrice ?? np.retailSellingPrice ?? 0);
    const wholesaleSellingPrice =
      np.wholesaleSellingPrice !== undefined && np.wholesaleSellingPrice !== null && np.wholesaleSellingPrice !== ''
        ? round2(Math.max(0, Number(np.wholesaleSellingPrice)))
        : undefined;
    const retailSellingPrice =
      np.retailSellingPrice !== undefined && np.retailSellingPrice !== null && np.retailSellingPrice !== ''
        ? round2(Math.max(0, Number(np.retailSellingPrice)))
        : undefined;
    const wholesaleVisible = np.wholesaleVisible !== false && np.showInWholesale !== false;
    const retailVisible = np.retailVisible !== false && np.showInRetail !== false;
    const resolvedInlineImage = resolveProductImageInput(newProdId, np, undefined) || undefined;
    const inlineUnits = Array.isArray(np.units)
      ? np.units
          .filter((u) => u && String(u.name || '').trim())
          .map((u, idx) => ({
            id: u.id || `${newProdId}-U-${idx + 1}`,
            name: String(u.name).trim(),
            conversionFactor: Math.max(0.001, Number(u.conversionFactor || 1)),
            barcode: String(u.barcode || '').trim(),
            purchasePrice: round2(Math.max(0, Number(u.purchasePrice ?? 0))),
            sellingPrice: round2(Math.max(0, Number(u.sellingPrice ?? 0))),
            ...(u.wholesaleSellingPrice !== undefined && u.wholesaleSellingPrice !== null && u.wholesaleSellingPrice !== ''
              ? { wholesaleSellingPrice: round2(Math.max(0, Number(u.wholesaleSellingPrice))) }
              : {}),
            ...(u.retailSellingPrice !== undefined && u.retailSellingPrice !== null && u.retailSellingPrice !== ''
              ? { retailSellingPrice: round2(Math.max(0, Number(u.retailSellingPrice))) }
              : {}),
          }))
      : [];

    const newProd = {
      id: newProdId,
      code: finalCode,
      barcode: candidate.barcode,
      name,
      category: resolvedCatName,
      categoryId: resolvedCatId,
      groupId: resolvedGroupId,
      groupName: resolvedGroupName,
      class1: String(np.class1 || '').trim() || undefined,
      class2: String(np.class2 || '').trim() || undefined,
      baseUnit: resolvedUnit.baseUnit,
      ...(resolvedUnit.unitId ? { unitId: resolvedUnit.unitId } : {}),
      units: inlineUnits,
      purchasePrice,
      sellingPrice,
      ...(wholesaleSellingPrice !== undefined ? { wholesaleSellingPrice } : {}),
      ...(retailSellingPrice !== undefined ? { retailSellingPrice } : {}),
      wholesaleVisible,
      retailVisible,
      showInWholesale: wholesaleVisible,
      showInRetail: retailVisible,
      minStockLevel: round2(np.minStockLevel || 0),
      ...(resolvedInlineImage ? { image: resolvedInlineImage } : {}),
      stockPerWarehouse: {},
      notes: String(np.notes || '').trim(),
      status: 'active',
      createdAt: now,
    };
    db.products.unshift(newProd);

    resolved.push({
      ...item,
      productId: newProdId,
      productName: name,
      barcode: candidate.barcode,
      groupId: resolvedGroupId,
      groupName: resolvedGroupName,
      categoryId: resolvedCatId,
      categoryName: resolvedCatName,
      unit: item.unit || resolvedUnit.baseUnit,
      unitFactor: Number(item.unitFactor || 1),
      purchasePriceAtTime: round2(item.unitPrice ?? purchasePrice),
      newProduct: undefined,
    });
  }
  return resolved;
}

export async function createInvoiceInsidePgTx(client, type, payload, actor) {
  const now = nowIso();
  const status = payload.status === 'draft' ? 'draft' : 'confirmed';
  const resolvedItems =
    type === 'purchase'
      ? await resolvePurchaseItemsWithInlineProductsPgTx(client, payload.items, now)
      : payload.items;
  // New invoices are tax-free by business rule; legacy invoice edits retain their stored historical tax values.
  const totals = recomputeInvoiceTotals({ ...payload, taxTotal: 0, items: resolvedItems });
  if (type === 'sales') {
    await assertSalesPricingPermissionsPgTx(client, actor, payload.saleChannel, totals);
    if (status === 'confirmed' && payload.customerId) {
      const minInfo = await resolveEffectiveMinOrderPgTx(client, payload.customerId, { lock: true });
      if (
        minInfo &&
        minInfo.isEnabled !== false &&
        minInfo.applies === true &&
        minInfo.source === 'customer_override' &&
        Number(minInfo.effectiveMinAmount || 0) > 0
      ) {
        // صافي الفاتورة = إجمالي الأصناف − الخصم اليدوي (بدون الرصيد السابق)
        const netAfterManualDiscount = round2(Math.max(0, totals.subtotal - totals.discountTotal));
        const check = evaluateMinOrderCheck(netAfterManualDiscount, minInfo);
        if (!check.allowed) {
          throw new AppError(
            400,
            `لا يمكن اعتماد فاتورة البيع: صافي الفاتورة (${check.currentOrderTotal} ج.م) أقل من الحد الأدنى المطلوب للعميل (${check.minOrderAmount} ج.م). قيمة النقص: ${check.remainingAmount} ج.م.`,
            'MIN_ORDER_NOT_MET',
            check
          );
        }
      }
    }
  }
  const seqName =
    type === 'sales'
      ? 'seq_sales_invoice_no'
      : type === 'quote'
      ? 'seq_quote_no'
      : 'seq_purchase_invoice_no';
  const seqRes = await client.query(`SELECT nextval('${seqName}') AS n`);
  const num = Number(seqRes.rows[0]?.n || 1);
  const year = new Date().getFullYear();
  const prefix = type === 'sales' ? 'INV' : type === 'quote' ? 'QT' : 'PUR';
  const invoiceNumber = `${prefix}-${year}-${String(num).padStart(4, '0')}`;
  const invoiceId = generateServerId(prefix);
  const reviewStatus =
    payload.reviewStatus ||
    (type === 'sales' && status === 'confirmed' && actor?.role === 'representative'
      ? 'needs_review'
      : 'not_required');

  let warehouseId = payload.warehouseId;
  if (!warehouseId) {
    const defWh = await client.query(`SELECT id, name FROM warehouses WHERE is_default = TRUE LIMIT 1`);
    const anyWh = defWh.rows[0] || (await client.query(`SELECT id, name FROM warehouses LIMIT 1`)).rows[0];
    if (!anyWh) throw new AppError(400, 'لا يوجد مستودع متاح', 'WAREHOUSE_REQUIRED');
    warehouseId = anyWh.id;
  }
  const whRow = (await client.query(`SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1`, [warehouseId])).rows[0];
  if (!whRow) throw new AppError(404, 'المستودع غير موجود', 'WAREHOUSE_NOT_FOUND');

  if (type === 'sales') {
    const stRes = await client.query(`SELECT allow_negative_stock FROM system_settings LIMIT 1`);
    const allowNeg = Boolean(stRes.rows[0]?.allow_negative_stock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
    await validateSalesAvailabilityPgTx(client, {
      requestedBaseByProd: aggregateRequestedBaseQtyByProduct(totals.items),
      targetWarehouseId: whRow.id,
      mode: 'invoice',
      invoiceStatus: status,
      excludeOrderId: payload.linkedCustomerOrderId || null,
      allowNegative: allowNeg,
    });
  }

  let cashboxId = actor?.role === 'representative' ? undefined : payload.cashboxId;
  if (!cashboxId) {
    const defCb = await client.query(`SELECT id FROM cashboxes WHERE COALESCE(is_archived, FALSE) = FALSE AND COALESCE(status, 'active') = 'active' AND COALESCE(subtype, '') NOT IN ('in_transit', 'rep_cashbox', 'employee_cashbox') ORDER BY COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, created_at ASC LIMIT 1`);
    const anyCb = defCb.rows[0] || (await client.query(`SELECT id FROM cashboxes WHERE COALESCE(is_archived, FALSE) = FALSE AND COALESCE(status, 'active') = 'active' ORDER BY COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, created_at ASC LIMIT 1`)).rows[0];
    if (!anyCb) throw new AppError(400, 'لا توجد خزينة متاحة', 'CASHBOX_REQUIRED');
    cashboxId = anyCb.id;
  } else {
    const cbExists = (await client.query(`SELECT id FROM cashboxes WHERE id = $1 LIMIT 1`, [cashboxId])).rows[0];
    if (!cbExists) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
  }

  let customerName = payload.customerName || '';
  let snapshotSalesRouteId = payload.salesRouteId || null;
  let snapshotSalesRouteName = payload.salesRouteName || null;
  if (type === 'sales' && payload.customerId) {
    const cRow = (await client.query(`SELECT name, sales_route_id FROM customers WHERE id = $1 LIMIT 1`, [payload.customerId])).rows[0];
    if (!cRow) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    customerName = cRow.name;
    if (!snapshotSalesRouteId && cRow.sales_route_id) {
      snapshotSalesRouteId = cRow.sales_route_id;
    }
    if (snapshotSalesRouteId && !snapshotSalesRouteName) {
      const srRow = (await client.query(`SELECT name FROM sales_routes WHERE id = $1 LIMIT 1`, [snapshotSalesRouteId])).rows[0];
      snapshotSalesRouteName = srRow?.name || null;
    }
  }
  let supplierName = payload.supplierName || '';
  if (type === 'purchase' && payload.supplierId) {
    const sRow = (await client.query(`SELECT name FROM suppliers WHERE id = $1 LIMIT 1`, [payload.supplierId])).rows[0];
    if (!sRow) throw new AppError(404, 'المورد غير موجود', 'SUPPLIER_NOT_FOUND');
    supplierName = sRow.name;
  }

  const invDate = payload.date || todayIso();
  const isPurchaseDispatch = type === 'purchase';
  const sendNow = isPurchaseDispatch && status === 'draft' && Boolean(payload.sendNow);
  const dispatchStatus = isPurchaseDispatch
    ? status === 'confirmed'
      ? 'confirmed'
      : sendNow
      ? 'sent'
      : 'draft'
    : status === 'confirmed'
    ? 'confirmed'
    : 'draft';
  const sentBy = sendNow ? actor.fullName : null;
  const sentByUserId = sendNow ? actor.id : null;
  const sentAt = sendNow ? now : null;
  const recipientUserId = sendNow ? (payload.recipientUserId || null) : null;
  const recipientName = sendNow ? (String(payload.recipientName || '').trim() || 'الإدارة / المشتريات') : null;
  const dispatchHistory = [];
  if (isPurchaseDispatch) {
    dispatchHistory.push({
      id: generateServerId('DSP'),
      action: 'created',
      at: now,
      by: actor.fullName,
      byUserId: actor.id,
      notes: payload.notes ? String(payload.notes).trim() : '',
    });
    if (sendNow) {
      dispatchHistory.push({
        id: generateServerId('DSP'),
        action: 'sent',
        at: now,
        by: actor.fullName,
        byUserId: actor.id,
        recipientUserId: recipientUserId || undefined,
        recipientName: recipientName || undefined,
        notes: payload.dispatchNotes ? String(payload.dispatchNotes).trim() : '',
      });
    } else if (status === 'confirmed') {
      dispatchHistory.push({
        id: generateServerId('DSP'),
        action: 'confirmed',
        at: now,
        by: actor.fullName,
        byUserId: actor.id,
        notes: 'إنشاء واعتماد مباشر',
      });
    }
  }

  const saleChannel = payload.saleChannel === 'retail' ? 'retail' : 'wholesale';
  const offerDiscountTotal = round2(Math.max(0, Number(payload.offerDiscountTotal || 0)));
  const cartOfferId = payload.cartOfferId ? String(payload.cartOfferId).trim() : null;
  const cartOfferDiscount = totals.cartOfferDiscount;
  const appliedOfferIds = Array.isArray(payload.appliedOfferIds) ? payload.appliedOfferIds : [];
  const appliedOffersSnapshot = Array.isArray(payload.appliedOffersSnapshot) ? payload.appliedOffersSnapshot : [];

  const actorIdCtx = await resolveActorIdentityPgTx(client, actor);
  await client.query(
    `INSERT INTO invoices (id, invoice_number, type, date, customer_id, customer_name, sales_route_id, sales_route_name, supplier_id, supplier_name, representative_id, representative_name, warehouse_id, warehouse_name, subtotal, discount_total, tax_total, grand_total, paid_amount, applied_advance_amount, remaining_amount, payment_type, payment_method, cashbox_id, status, notes, linked_rep_transfer_id, linked_rep_transfer_number, linked_customer_order_id, returned_quantity_by_item, idempotency_key, origin_device_id, sync_status, review_status, dispatch_status, sent_by, sent_by_user_id, sent_at, recipient_user_id, recipient_name, dispatch_history, version, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at, sale_channel, offer_discount_total, cart_offer_id, cart_offer_discount, applied_offer_ids, applied_offers_snapshot)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,'{}'::jsonb,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,1,$41,$42,$43,$44,$45,$46,$47,$48,$49,$50,$51,$52)`,
    [
      invoiceId,
      invoiceNumber,
      type,
      invDate,
      payload.customerId || null,
      customerName || null,
      snapshotSalesRouteId || null,
      snapshotSalesRouteName || '',
      payload.supplierId || null,
      supplierName || null,
      payload.representativeId || null,
      payload.representativeName || null,
      whRow.id,
      whRow.name,
      totals.subtotal,
      totals.discountTotal,
      totals.taxTotal,
      totals.grandTotal,
      totals.paidAmount,
      totals.appliedAdvanceAmount,
      totals.remainingAmount,
      totals.paymentType,
      payload.paymentMethod || 'cash',
      cashboxId,
      status,
      payload.notes || '',
      payload.linkedRepTransferId || null,
      payload.linkedRepTransferNumber || null,
      payload.linkedCustomerOrderId || null,
      payload.idempotencyKey || null,
      payload.originDeviceId || null,
      payload.syncStatus || 'synced',
      reviewStatus,
      dispatchStatus,
      sentBy,
      sentByUserId,
      sentAt,
      recipientUserId,
      recipientName,
      JSON.stringify(dispatchHistory),
      actor.fullName,
      actor.id || null,
      actorIdCtx.actorIdentityId || null,
      actorIdCtx.actorEmployeeId || null,
      actorIdCtx.actingRole || actor.role || null,
      now,
      saleChannel,
      offerDiscountTotal,
      cartOfferId,
      cartOfferDiscount,
      JSON.stringify(appliedOfferIds),
      JSON.stringify(appliedOffersSnapshot),
    ]
  );

  for (let i = 0; i < totals.items.length; i++) {
    const it = totals.items[i];
    const pRow = (await client.query(`SELECT name, barcode, purchase_price, group_id, group_name, category_id, category, brand, class1, class2, color, size FROM products WHERE id = $1 LIMIT 1`, [it.productId])).rows[0];
    if (!pRow) throw new AppError(404, `الصنف غير موجود (${it.productName || it.productId})`, 'PRODUCT_NOT_FOUND');
    it.productName = it.productName || pRow.name;
    it.barcode = it.barcode || pRow.barcode || '';
    it.groupId = it.groupId || pRow.group_id || undefined;
    it.groupName = it.groupName || pRow.group_name || '';
    it.categoryId = it.categoryId || pRow.category_id || undefined;
    it.categoryName = it.categoryName || pRow.category || '';
    // Preserve the immutable line snapshot created on the originating device.
    // The current catalog row may have changed before a queued/offline invoice is received.
    const suppliedSnapshot = it.productSnapshot && typeof it.productSnapshot === 'object'
      ? it.productSnapshot
      : {};
    it.productSnapshot = {
      brand: String(suppliedSnapshot.brand ?? pRow.brand ?? ''),
      class1: String(suppliedSnapshot.class1 ?? pRow.class1 ?? ''),
      class2: String(suppliedSnapshot.class2 ?? pRow.class2 ?? ''),
      color: String(suppliedSnapshot.color ?? pRow.color ?? ''),
      size: String(suppliedSnapshot.size ?? pRow.size ?? ''),
      flavor: String(suppliedSnapshot.flavor ?? suppliedSnapshot.class1 ?? pRow.class1 ?? ''),
    };
    const dbCost = Number(pRow.purchase_price || 0);
    it.purchasePriceAtTime = (actor?.role === 'representative' && type !== 'purchase')
      ? dbCost
      : (it.purchasePriceAtTime || dbCost);

    await client.query(
      `INSERT INTO invoice_items (id, invoice_id, product_id, product_name, barcode, group_id, group_name, category_id, category_name, unit, unit_factor, quantity, unit_price, purchase_price_at_time, discount, total, regular_unit_price, offer_discount, applied_offer_id, is_free_gift, gift_source_offer_id, product_snapshot)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [
        `${invoiceId}-ITM-${i + 1}`,
        invoiceId,
        it.productId,
        it.productName,
        it.barcode,
        it.groupId || null,
        it.groupName || '',
        it.categoryId || null,
        it.categoryName || '',
        it.unit,
        it.unitFactor,
        it.quantity,
        it.unitPrice,
        it.purchasePriceAtTime,
        it.discount,
        it.total,
        it.regularUnitPrice ?? it.unitPrice,
        it.offerDiscount || 0,
        it.appliedOfferId || null,
        Boolean(it.isFreeGift),
        it.giftSourceOfferId || null,
        JSON.stringify(it.productSnapshot),
      ]
    );
  }

  const invoiceObj = {
    id: invoiceId,
    invoiceNumber,
    type,
    date: invDate,
    customerId: payload.customerId || undefined,
    customerName: customerName || undefined,
    salesRouteId: snapshotSalesRouteId || undefined,
    salesRouteName: snapshotSalesRouteName || undefined,
    supplierId: payload.supplierId || undefined,
    supplierName: supplierName || undefined,
    representativeId: payload.representativeId || undefined,
    representativeName: payload.representativeName || undefined,
    isRepPurchase: type === 'purchase' && Boolean(payload.isRepPurchase || actor?.role === 'representative' || payload.representativeId),
    warehouseId: whRow.id,
    warehouseName: whRow.name,
    items: totals.items,
    subtotal: totals.subtotal,
    discountTotal: totals.discountTotal,
    taxTotal: totals.taxTotal,
    grandTotal: totals.grandTotal,
    paidAmount: totals.paidAmount,
    appliedAdvanceAmount: totals.appliedAdvanceAmount,
    remainingAmount: totals.remainingAmount,
    paymentType: totals.paymentType,
    paymentMethod: payload.paymentMethod || 'cash',
    cashboxId,
    saleChannel,
    offerDiscountTotal,
    cartOfferId: cartOfferId || undefined,
    cartOfferDiscount,
    appliedOfferIds,
    appliedOffersSnapshot,
    status,
    notes: payload.notes || '',
    payments: [],
    linkedRepTransferId: payload.linkedRepTransferId || undefined,
    linkedRepTransferNumber: payload.linkedRepTransferNumber || undefined,
    linkedCustomerOrderId: payload.linkedCustomerOrderId || undefined,
    returnedQuantityByItem: {},
    originDeviceId: payload.originDeviceId || undefined,
    syncStatus: payload.syncStatus || 'synced',
    reviewStatus,
    dispatchStatus,
    sentBy: sentBy || undefined,
    sentByUserId: sentByUserId || undefined,
    sentAt: sentAt || undefined,
    recipientUserId: recipientUserId || undefined,
    recipientName: recipientName || undefined,
    dispatchHistory,
    editHistory: [],
    version: 1,
    createdBy: actor.fullName,
    createdByUserId: actor.id,
    actorIdentityId: actorIdCtx.actorIdentityId || undefined,
    actorEmployeeId: actorIdCtx.actorEmployeeId || undefined,
    actingRole: actorIdCtx.actingRole || actor.role || undefined,
    createdAt: now,
  };

  let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
  if (status === 'confirmed') {
    backInStockTransition = await applyConfirmedEffectsPgTx(client, invoiceObj, actor);
    if (type === 'sales' && invoiceObj.customerId) {
      await syncCustomerPriceHistoryCachePgTx(client, invoiceObj.customerId, now);
    }
  }

  return { ...invoiceObj, _backInStockTransition: backInStockTransition };
}

export function createInvoiceInsideJsonTx(db, type, payload, actor) {
  const now = nowIso();
  const status = payload.status === 'draft' ? 'draft' : 'confirmed';
  const resolvedItems =
    type === 'purchase'
      ? resolvePurchaseItemsWithInlineProductsJsonTx(db, payload.items, now)
      : payload.items;
  // New invoices are tax-free by business rule; legacy invoice edits retain their stored historical tax values.
  const totals = recomputeInvoiceTotals({ ...payload, taxTotal: 0, items: resolvedItems });
  const seqKey = type === 'sales' ? 'salesInvoiceNo' : type === 'quote' ? 'quoteNo' : 'purchaseInvoiceNo';
  const prefix = type === 'sales' ? 'INV' : type === 'quote' ? 'QT' : 'PUR';
  const num = nextJsonSequence(db, seqKey, db.invoices.filter((i) => i.type === type), 'invoiceNumber', /(\d+)$/);
  const year = new Date().getFullYear();
  const invoiceNumber = `${prefix}-${year}-${String(num).padStart(4, '0')}`;
  const invoiceId = generateServerId(prefix);
  const reviewStatus =
    payload.reviewStatus ||
    (type === 'sales' && status === 'confirmed' && actor?.role === 'representative'
      ? 'needs_review'
      : 'not_required');

  const wh = (payload.warehouseId ? db.warehouses.find((w) => w.id === payload.warehouseId) : null) || db.warehouses.find((w) => w.isDefault) || db.warehouses[0];
  if (!wh) throw new AppError(400, 'لا يوجد مستودع متاح', 'WAREHOUSE_REQUIRED');
  if (type === 'sales') {
    assertSalesPricingPermissionsJsonTx(db, actor, payload.saleChannel, totals);
    if (status === 'confirmed' && payload.customerId) {
      const minInfo = resolveEffectiveMinOrderJsonTx(db, payload.customerId);
      if (
        minInfo &&
        minInfo.isEnabled !== false &&
        minInfo.applies === true &&
        minInfo.source === 'customer_override' &&
        Number(minInfo.effectiveMinAmount || 0) > 0
      ) {
        // صافي الفاتورة = إجمالي الأصناف − الخصم اليدوي (بدون الرصيد السابق)
        const netAfterManualDiscount = round2(Math.max(0, totals.subtotal - totals.discountTotal));
        const check = evaluateMinOrderCheck(netAfterManualDiscount, minInfo);
        if (!check.allowed) {
          throw new AppError(
            400,
            `لا يمكن اعتماد فاتورة البيع: صافي الفاتورة (${check.currentOrderTotal} ج.م) أقل من الحد الأدنى المطلوب للعميل (${check.minOrderAmount} ج.م). قيمة النقص: ${check.remainingAmount} ج.م.`,
            'MIN_ORDER_NOT_MET',
            check
          );
        }
      }
    }
    const allowNeg = Boolean(db.settings?.allowNegativeStock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
    validateSalesAvailabilityJsonTx(db, {
      requestedBaseByProd: aggregateRequestedBaseQtyByProduct(totals.items),
      targetWarehouseId: wh.id,
      mode: 'invoice',
      invoiceStatus: status,
      excludeOrderId: payload.linkedCustomerOrderId || null,
      allowNegative: allowNeg,
    });
  }
  const requestedCashboxId = actor?.role === 'representative' ? undefined : payload.cashboxId;
  const activeCbs = (db.cashboxes || []).filter((c) => !c.isArchived && (c.status || 'active') === 'active');
  const activeCompanyCbs = activeCbs.filter((c) => !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(c.subtype || '')));
  const cb = requestedCashboxId
    ? db.cashboxes.find((c) => c.id === requestedCashboxId)
    : activeCompanyCbs.find((c) => c.isPrimary) || activeCompanyCbs.find((c) => c.isDefault) || activeCompanyCbs[0] || activeCbs.find((c) => c.isPrimary || c.isDefault) || activeCbs[0] || db.cashboxes[0];
  if (!cb) {
    throw new AppError(
      requestedCashboxId ? 404 : 400,
      requestedCashboxId ? 'الخزينة المحددة غير موجودة' : 'لا توجد خزينة متاحة',
      requestedCashboxId ? 'CASHBOX_NOT_FOUND' : 'CASHBOX_REQUIRED'
    );
  }

  let customerName = payload.customerName || '';
  let snapshotSalesRouteIdJson = payload.salesRouteId || undefined;
  let snapshotSalesRouteNameJson = payload.salesRouteName || undefined;
  if (type === 'sales' && payload.customerId) {
    const cust = db.customers.find((c) => c.id === payload.customerId);
    if (!cust) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    customerName = cust.name;
    if (!snapshotSalesRouteIdJson && cust.salesRouteId) {
      snapshotSalesRouteIdJson = cust.salesRouteId;
    }
    if (snapshotSalesRouteIdJson && !snapshotSalesRouteNameJson) {
      snapshotSalesRouteNameJson = (db.salesRoutes || []).find((r) => r && r.id === snapshotSalesRouteIdJson)?.name || undefined;
    }
  }
  let supplierName = payload.supplierName || '';
  if (type === 'purchase' && payload.supplierId) {
    const supp = db.suppliers.find((s) => s.id === payload.supplierId);
    if (!supp) throw new AppError(404, 'المورد غير موجود', 'SUPPLIER_NOT_FOUND');
    supplierName = supp.name;
  }

  const enrichedItems = totals.items.map((it) => {
    const prod = db.products.find((p) => p.id === it.productId);
    if (!prod) throw new AppError(404, `الصنف غير موجود (${it.productName || it.productId})`, 'PRODUCT_NOT_FOUND');
    const dbCost = Number(prod.purchasePrice || 0);
    return {
      ...it,
      productName: it.productName || prod.name,
      barcode: it.barcode || prod.barcode || '',
      groupId: it.groupId || prod.groupId || undefined,
      groupName: it.groupName || prod.groupName || '',
      categoryId: it.categoryId || prod.categoryId || undefined,
      categoryName: it.categoryName || prod.category || '',
      purchasePriceAtTime: (actor?.role === 'representative' && type !== 'purchase')
        ? dbCost
        : (it.purchasePriceAtTime || dbCost),
    };
  });

  const isPurchaseDispatch = type === 'purchase';
  const sendNow = isPurchaseDispatch && status === 'draft' && Boolean(payload.sendNow);
  const dispatchStatus = isPurchaseDispatch
    ? status === 'confirmed'
      ? 'confirmed'
      : sendNow
      ? 'sent'
      : 'draft'
    : status === 'confirmed'
    ? 'confirmed'
    : 'draft';
  const sentBy = sendNow ? actor.fullName : undefined;
  const sentByUserId = sendNow ? actor.id : undefined;
  const sentAt = sendNow ? now : undefined;
  const recipientUserId = sendNow ? (payload.recipientUserId || undefined) : undefined;
  const recipientName = sendNow ? (String(payload.recipientName || '').trim() || 'الإدارة / المشتريات') : undefined;
  const dispatchHistory = [];
  if (isPurchaseDispatch) {
    dispatchHistory.push({
      id: generateServerId('DSP'),
      action: 'created',
      at: now,
      by: actor.fullName,
      byUserId: actor.id,
      notes: payload.notes ? String(payload.notes).trim() : '',
    });
    if (sendNow) {
      dispatchHistory.push({
        id: generateServerId('DSP'),
        action: 'sent',
        at: now,
        by: actor.fullName,
        byUserId: actor.id,
        recipientUserId,
        recipientName,
        notes: payload.dispatchNotes ? String(payload.dispatchNotes).trim() : '',
      });
    } else if (status === 'confirmed') {
      dispatchHistory.push({
        id: generateServerId('DSP'),
        action: 'confirmed',
        at: now,
        by: actor.fullName,
        byUserId: actor.id,
        notes: 'إنشاء واعتماد مباشر',
      });
    }
  }

  const saleChannel = payload.saleChannel === 'retail' ? 'retail' : 'wholesale';
  const offerDiscountTotal = round2(Math.max(0, Number(payload.offerDiscountTotal || 0)));
  const cartOfferId = payload.cartOfferId ? String(payload.cartOfferId).trim() : undefined;
  const cartOfferDiscount = totals.cartOfferDiscount;
  const appliedOfferIds = Array.isArray(payload.appliedOfferIds) ? payload.appliedOfferIds : [];
  const appliedOffersSnapshot = Array.isArray(payload.appliedOffersSnapshot) ? payload.appliedOffersSnapshot : [];

  const actorIdCtxJson = resolveActorIdentityJsonTx(db, actor);
  const newInvoice = {
    id: invoiceId,
    invoiceNumber,
    type,
    date: payload.date || todayIso(),
    customerId: payload.customerId || undefined,
    customerName: customerName || undefined,
    salesRouteId: snapshotSalesRouteIdJson,
    salesRouteName: snapshotSalesRouteNameJson,
    supplierId: payload.supplierId || undefined,
    supplierName: supplierName || undefined,
    representativeId: payload.representativeId || undefined,
    representativeName: payload.representativeName || undefined,
    isRepPurchase: type === 'purchase' && Boolean(payload.isRepPurchase || actor?.role === 'representative' || payload.representativeId),
    warehouseId: wh.id,
    warehouseName: wh.name,
    items: enrichedItems,
    subtotal: totals.subtotal,
    discountTotal: totals.discountTotal,
    taxTotal: totals.taxTotal,
    grandTotal: totals.grandTotal,
    paidAmount: totals.paidAmount,
    appliedAdvanceAmount: totals.appliedAdvanceAmount,
    remainingAmount: totals.remainingAmount,
    paymentType: totals.paymentType,
    paymentMethod: payload.paymentMethod || 'cash',
    cashboxId: cb.id,
    saleChannel,
    offerDiscountTotal,
    cartOfferId,
    cartOfferDiscount,
    appliedOfferIds,
    appliedOffersSnapshot,
    status,
    notes: payload.notes || '',
    payments: [],
    linkedRepTransferId: payload.linkedRepTransferId || undefined,
    linkedRepTransferNumber: payload.linkedRepTransferNumber || undefined,
    linkedCustomerOrderId: payload.linkedCustomerOrderId || undefined,
    returnedQuantityByItem: {},
    originDeviceId: payload.originDeviceId || undefined,
    syncStatus: payload.syncStatus || 'synced',
    reviewStatus,
    dispatchStatus,
    sentBy,
    sentByUserId,
    sentAt,
    recipientUserId,
    recipientName,
    dispatchHistory,
    editHistory: [],
    version: 1,
    createdBy: actor.fullName,
    createdByUserId: actor.id,
    actorIdentityId: actorIdCtxJson.actorIdentityId,
    actorEmployeeId: actorIdCtxJson.actorEmployeeId,
    actingRole: actorIdCtxJson.actingRole,
    createdAt: now,
  };

  let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
  if (status === 'confirmed') {
    backInStockTransition = applyConfirmedEffectsJsonTx(db, newInvoice, actor);
  }

  db.invoices.unshift(newInvoice);
  if (status === 'confirmed' && type === 'sales' && newInvoice.customerId) {
    syncCustomerPriceHistoryCacheJsonTx(db, newInvoice.customerId);
  }
  return { ...newInvoice, _backInStockTransition: backInStockTransition };
}

export async function createSalesInvoice(payload, actor, idempotencyKey = '') {
  let enrichedPayload = { ...(payload || {}) };
  // A customer-order conversion must never create a totals-only sales invoice.
  // The order's item snapshot must be supplied by the conversion caller; reject
  // incomplete payloads rather than silently losing the products on the invoice.
  if (enrichedPayload.linkedCustomerOrderId && (!Array.isArray(enrichedPayload.items) || enrichedPayload.items.length === 0)) {
    throw new AppError(
      400,
      'لا يمكن تحويل طلب العميل إلى فاتورة بدون تفاصيل الأصناف. أعد تحميل الطلب ثم حاول مرة أخرى.',
      'CUSTOMER_ORDER_ITEMS_REQUIRED'
    );
  }
  if (actor?.role === 'representative') {
    const settings = await getSystemSettingsSafe();
    if (settings.mobileConfig?.enableRepApp === false) {
      throw new AppError(403, 'بوابة المناديب متوقفة حاليًا من إعدادات الإدارة', 'REP_APP_DISABLED');
    }
    const rep = await getRepresentativeByUserId(actor.id);
    if (!rep) {
      throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    }
    if (!enrichedPayload.customerId) {
      throw new AppError(400, 'يجب تحديد عميل معين لإصدار الفاتورة', 'CUSTOMER_REQUIRED');
    }
    const customer = await getCustomerById(enrichedPayload.customerId);
    if (!customer) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    enrichedPayload.representativeId = rep.id;
    enrichedPayload.representativeName = rep.name;
    if (!enrichedPayload.warehouseId && rep.warehouseId) {
      enrichedPayload.warehouseId = rep.warehouseId;
    }
  }

  const endpoint = 'POST /api/invoices/sales';
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);
  const lockProductIds = (enrichedPayload.items || []).map((i) => i?.productId).filter(Boolean);
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');

  const out = await withInventoryLock(lockProductIds, async () =>
    (await isPgMode())
      ? await withTransaction(async (client) => {
          const dup = await findPgIdempotency(client, scopedIdem);
          if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice };
          const invoice = await createInvoiceInsidePgTx(client, 'sales', enrichedPayload, actor);
          await savePgIdempotency(client, scopedIdem, actor, endpoint, { invoice });
          return { deduplicated: false, invoice };
        })
      : await withJsonTransaction((db) => {
          const dup = findJsonIdempotency(scopedIdem);
          if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice };
          const invoice = createInvoiceInsideJsonTx(db, 'sales', enrichedPayload, actor);
          saveJsonIdempotency(scopedIdem, { invoice });
          return { deduplicated: false, invoice };
        })
  );

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: out.invoice.status === 'draft' ? `إنشاء مسودة فاتورة مبيعات (${out.invoice.invoiceNumber})` : `إصدار فاتورة مبيعات (${out.invoice.invoiceNumber})`,
      module: 'المبيعات',
      recordId: out.invoice.id,
    });
  }
  return actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice;
}

export async function createPurchaseInvoice(payload, actor, idempotencyKey = '') {
  let enrichedPayload = { ...(payload || {}) };
  const isRep = actor?.role === 'representative';
  const canFullPurchaseConfirm = actor?.role === 'admin' || Boolean(actor?.permissions?.canManagePurchases);

  if (!canFullPurchaseConfirm) {
    if (!isRep && !actor?.permissions?.canCreatePurchase) {
      throw new AppError(403, 'ليس لديك صلاحية إنشاء فواتير الشراء', 'FORBIDDEN_PERMISSION');
    }
    if (enrichedPayload.status === 'confirmed') {
      throw new AppError(
        403,
        'غير مصرح لك باعتماد فاتورة الشراء أو ترحيل المخزون مباشرة؛ يتم حفظها كمسودة أو إرسالها للإدارة للاستلام والاعتماد.',
        'FORBIDDEN_PURCHASE_CONFIRM'
      );
    }
    enrichedPayload.status = 'draft';
  }

  if (isRep) {
    const settings = await getSystemSettingsSafe();
    if (settings.mobileConfig?.enableRepApp === false) {
      throw new AppError(403, 'بوابة المناديب متوقفة حاليًا من إعدادات الإدارة', 'REP_APP_DISABLED');
    }
    const rep = await getRepresentativeByUserId(actor.id);
    if (!rep) {
      throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    }
    enrichedPayload.representativeId = rep.id;
    enrichedPayload.representativeName = rep.name;
    if (!enrichedPayload.warehouseId && rep.warehouseId) {
      enrichedPayload.warehouseId = rep.warehouseId;
    }
  }

  const endpoint = 'POST /api/invoices/purchase';
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');

  const out = (await isPgMode())
    ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice };
        const rawInv = await createInvoiceInsidePgTx(client, 'purchase', enrichedPayload, actor);
        const { _backInStockTransition: backInStockTransition, ...invoice } = rawInv;
        await savePgIdempotency(client, scopedIdem, actor, endpoint, { invoice });
        return { deduplicated: false, invoice, backInStockTransition };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice };
        const rawInv = createInvoiceInsideJsonTx(db, 'purchase', enrichedPayload, actor);
        const { _backInStockTransition: backInStockTransition, ...invoice } = rawInv;
        saveJsonIdempotency(scopedIdem, { invoice });
        return { deduplicated: false, invoice, backInStockTransition };
      });

  if (!out.deduplicated) {
    emitBackInStockEvents(out.backInStockTransition, actor);
    const actionLabel =
      out.invoice.status === 'draft'
        ? out.invoice.dispatchStatus === 'sent'
          ? `إنشاء وإرسال فاتورة شراء (${out.invoice.invoiceNumber}) للإدارة للاستلام`
          : `إنشاء مسودة فاتورة مشتريات (${out.invoice.invoiceNumber})`
        : `إصدار فاتورة مشتريات (${out.invoice.invoiceNumber})`;
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: actionLabel,
      module: 'المشتريات',
      recordId: out.invoice.id,
    });
  }
  return out.invoice;
}

export async function sendPurchaseInvoice(invoiceId, payload = {}, actor, idempotencyKey = '') {
  const perms = actor?.permissions || {};
  const isRep = actor?.role === 'representative';
  const canSendPurchase =
    actor?.role === 'admin' ||
    Boolean(perms.canManagePurchases || perms.canCreatePurchase || perms.canSend);
  if (!canSendPurchase || actor?.role === 'customer') {
    throw new AppError(403, 'ليس لديك صلاحية إرسال فواتير الشراء', 'FORBIDDEN_PERMISSION');
  }
  const repActor = isRep ? await getRepresentativeByUserId(actor.id) : null;
  if (isRep && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  const now = nowIso();
  const recipientUserId = payload.recipientUserId ? String(payload.recipientUserId).trim() : null;
  const recipientName = String(payload.recipientName || '').trim() || 'الإدارة / المشتريات';
  const sendNotes = String(payload.notes || '').trim();
  const endpoint = `POST /api/invoices/purchase/${invoiceId}/send`;
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');

  const out = (await isPgMode())
    ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice };

        const inv = await fetchFullInvoicePg(client, invoiceId);
        if (!inv) throw new AppError(404, 'فاتورة الشراء غير موجودة', 'INVOICE_NOT_FOUND');
        if (inv.type !== 'purchase') throw new AppError(400, 'المستند المحدد ليس فاتورة شراء', 'NOT_PURCHASE_INVOICE');
        if (isRep && !isRepOwnerOfInvoice(inv, actor, repActor)) {
          throw new AppError(403, 'غير مصرح لك بإرسال فاتورة شراء تخص مندوبًا آخر', 'FORBIDDEN_INVOICE_ACCESS');
        }
        if (inv.status !== 'draft') {
          throw new AppError(409, 'لا يمكن إرسال فاتورة شراء معتمدة أو ملغاة', 'INVALID_INVOICE_STATUS');
        }
        if (inv.dispatchStatus === 'sent') {
          throw new AppError(409, 'تم إرسال هذه الفاتورة بالفعل وهي بانتظار الاستلام من الإدارة', 'ALREADY_SENT');
        }
        if (inv.dispatchStatus === 'received') {
          throw new AppError(409, 'تم استلام الفاتورة بالفعل من الإدارة ولا يمكن إعادة إرسالها', 'ALREADY_RECEIVED');
        }

        const isResend = inv.dispatchStatus === 'rejected';
        const nextHistory = [
          ...(Array.isArray(inv.dispatchHistory) ? inv.dispatchHistory : []),
          {
            id: generateServerId('DSP'),
            action: isResend ? 'resent' : 'sent',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            recipientUserId: recipientUserId || undefined,
            recipientName,
            notes: sendNotes || undefined,
          },
        ];

        await client.query(
          `UPDATE invoices SET
            dispatch_status = 'sent',
            sent_by = $1,
            sent_by_user_id = $2,
            sent_at = $3,
            recipient_user_id = $4,
            recipient_name = $5,
            rejected_by = NULL,
            rejected_by_user_id = NULL,
            rejected_at = NULL,
            rejection_reason = '',
            dispatch_history = $6,
            version = COALESCE(version, 1) + 1,
            updated_at = $3
           WHERE id = $7`,
          [actor.fullName, actor.id, now, recipientUserId, recipientName, JSON.stringify(nextHistory), invoiceId]
        );

        const updatedInv = await fetchFullInvoicePg(client, invoiceId);
        await savePgIdempotency(client, scopedIdem, actor, endpoint, { invoice: updatedInv });
        return { deduplicated: false, invoice: updatedInv, isResend };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice };

        const inv = db.invoices.find((i) => i.id === invoiceId);
        if (!inv) throw new AppError(404, 'فاتورة الشراء غير موجودة', 'INVOICE_NOT_FOUND');
        if (inv.type !== 'purchase') throw new AppError(400, 'المستند المحدد ليس فاتورة شراء', 'NOT_PURCHASE_INVOICE');
        if (isRep && !isRepOwnerOfInvoice(inv, actor, repActor)) {
          throw new AppError(403, 'غير مصرح لك بإرسال فاتورة شراء تخص مندوبًا آخر', 'FORBIDDEN_INVOICE_ACCESS');
        }
        if (inv.status !== 'draft') {
          throw new AppError(409, 'لا يمكن إرسال فاتورة شراء معتمدة أو ملغاة', 'INVALID_INVOICE_STATUS');
        }
        if (inv.dispatchStatus === 'sent') {
          throw new AppError(409, 'تم إرسال هذه الفاتورة بالفعل وهي بانتظار الاستلام من الإدارة', 'ALREADY_SENT');
        }
        if (inv.dispatchStatus === 'received') {
          throw new AppError(409, 'تم استلام الفاتورة بالفعل من الإدارة ولا يمكن إعادة إرسالها', 'ALREADY_RECEIVED');
        }

        const isResend = inv.dispatchStatus === 'rejected';
        inv.dispatchStatus = 'sent';
        inv.sentBy = actor.fullName;
        inv.sentByUserId = actor.id;
        inv.sentAt = now;
        inv.recipientUserId = recipientUserId || undefined;
        inv.recipientName = recipientName;
        inv.rejectedBy = undefined;
        inv.rejectedByUserId = undefined;
        inv.rejectedAt = undefined;
        inv.rejectionReason = undefined;
        inv.dispatchHistory = [
          ...(Array.isArray(inv.dispatchHistory) ? inv.dispatchHistory : []),
          {
            id: generateServerId('DSP'),
            action: isResend ? 'resent' : 'sent',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            recipientUserId: recipientUserId || undefined,
            recipientName,
            notes: sendNotes || undefined,
          },
        ];
        inv.version = Number(inv.version || 1) + 1;
        inv.updatedAt = now;

        saveJsonIdempotency(scopedIdem, { invoice: inv });
        return { deduplicated: false, invoice: inv, isResend };
      });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `${out.isResend ? 'إعادة إرسال' : 'إرسال'} فاتورة شراء (${out.invoice.invoiceNumber}) إلى (${recipientName})`,
      module: 'المشتريات',
      recordId: invoiceId,
      notes: sendNotes,
    });
  }
  return out.invoice;
}

export async function receivePurchaseInvoice(invoiceId, payload = {}, actor, idempotencyKey = '') {
  const perms = actor?.permissions || {};
  if (actor?.role === 'representative' || actor?.role === 'customer') {
    throw new AppError(403, 'غير مصرح للمندوب أو العميل باستلام فواتير الشراء الواردة', 'FORBIDDEN_RECEIVE_PURCHASE');
  }
  const confirmNow = Boolean(payload?.confirmNow);
  if (confirmNow) {
    if (actor?.role !== 'admin' && !perms.canManagePurchases && !perms.canApprove) {
      throw new AppError(403, 'ليس لديك صلاحية اعتماد وترحيل فواتير الشراء', 'FORBIDDEN_PERMISSION');
    }
  } else if (actor?.role !== 'admin' && !perms.canManagePurchases && !perms.canApprove && !perms.canReceive) {
    throw new AppError(403, 'ليس لديك صلاحية استلام فواتير الشراء', 'FORBIDDEN_PERMISSION');
  }

  const now = nowIso();
  const receiveNotes = String(payload?.notes || '').trim();
  const overrideWarehouseId = payload?.warehouseId ? String(payload.warehouseId).trim() : '';
  const overrideCashboxId = payload?.cashboxId ? String(payload.cashboxId).trim() : '';
  const endpoint = `POST /api/invoices/purchase/${invoiceId}/receive`;
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');

  const out = (await isPgMode())
    ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice, confirmedNow: Boolean(dup.confirmedNow) };

        const inv = await fetchFullInvoicePg(client, invoiceId);
        if (!inv) throw new AppError(404, 'فاتورة الشراء غير موجودة', 'INVOICE_NOT_FOUND');
        if (inv.type !== 'purchase') throw new AppError(400, 'المستند المحدد ليس فاتورة شراء', 'NOT_PURCHASE_INVOICE');
        if (inv.status === 'confirmed') throw new AppError(409, 'تم اعتماد وترحيل الفاتورة مسبقًا', 'ALREADY_CONFIRMED');
        if (inv.status !== 'draft') throw new AppError(409, 'لا يمكن استلام فاتورة شراء ملغاة', 'INVALID_INVOICE_STATUS');
        if (inv.dispatchStatus === 'received' && !confirmNow) {
          throw new AppError(409, 'تم استلام هذه الفاتورة مسبقًا', 'ALREADY_RECEIVED');
        }
        if (inv.dispatchStatus !== 'sent' && !(confirmNow && inv.dispatchStatus === 'received')) {
          throw new AppError(409, 'لا يمكن استلام الفاتورة إلا بعد إرسالها من المندوب', 'PURCHASE_NOT_SENT');
        }

        let targetWarehouseId = inv.warehouseId;
        let targetWarehouseName = inv.warehouseName;
        if (overrideWarehouseId) {
          const whRow = (await client.query(`SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1`, [overrideWarehouseId])).rows[0];
          if (!whRow) throw new AppError(404, 'المستودع غير موجود', 'WAREHOUSE_NOT_FOUND');
          targetWarehouseId = whRow.id;
          targetWarehouseName = whRow.name;
        }

        let targetCashboxId = inv.cashboxId;
        if (overrideCashboxId && overrideCashboxId !== String(inv.cashboxId || '').trim()) {
          if (!hasTreasuryAuthority(actor)) {
            throw new AppError(
              403,
              'تغيير الخزينة المرتبطة بفاتورة الشراء مقتصر على الإدارة أو مسؤول الخزائن والحسابات',
              'FORBIDDEN_CASHBOX_OVERRIDE'
            );
          }
          const cbRow = (await client.query(`SELECT id FROM cashboxes WHERE id = $1 LIMIT 1`, [overrideCashboxId])).rows[0];
          if (!cbRow) throw new AppError(404, 'الخزينة غير موجودة', 'CASHBOX_NOT_FOUND');
          targetCashboxId = cbRow.id;
        }

        const nextHistory = [...(Array.isArray(inv.dispatchHistory) ? inv.dispatchHistory : [])];
        if (inv.dispatchStatus !== 'received') {
          nextHistory.push({
            id: generateServerId('DSP'),
            action: 'received',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            notes: receiveNotes || (confirmNow ? 'تم الاستلام والاعتماد المباشر' : 'تم الاستلام وبانتظار المراجعة والاعتماد'),
          });
        }

        let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
        if (confirmNow) {
          const invToConfirm = {
            ...inv,
            warehouseId: targetWarehouseId,
            warehouseName: targetWarehouseName,
            cashboxId: targetCashboxId,
          };
          backInStockTransition = await applyConfirmedEffectsPgTx(client, invToConfirm, actor);
          nextHistory.push({
            id: generateServerId('DSP'),
            action: 'confirmed',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            notes: receiveNotes || 'استلام واعتماد وترحيل للمخزون والحسابات',
          });
          await client.query(
            `UPDATE invoices SET
              status = 'confirmed',
              dispatch_status = 'confirmed',
              warehouse_id = $1,
              warehouse_name = $2,
              cashbox_id = $3,
              received_by = COALESCE(received_by, $4),
              received_by_user_id = COALESCE(received_by_user_id, $5),
              received_at = COALESCE(received_at, $6),
              dispatch_history = $7,
              version = COALESCE(version, 1) + 1,
              updated_at = $6
             WHERE id = $8`,
            [
              targetWarehouseId,
              targetWarehouseName,
              targetCashboxId,
              actor.fullName,
              actor.id,
              now,
              JSON.stringify(nextHistory),
              invoiceId,
            ]
          );
        } else {
          await client.query(
            `UPDATE invoices SET
              dispatch_status = 'received',
              warehouse_id = $1,
              warehouse_name = $2,
              cashbox_id = $3,
              received_by = $4,
              received_by_user_id = $5,
              received_at = $6,
              dispatch_history = $7,
              version = COALESCE(version, 1) + 1,
              updated_at = $6
             WHERE id = $8`,
            [
              targetWarehouseId,
              targetWarehouseName,
              targetCashboxId,
              actor.fullName,
              actor.id,
              now,
              JSON.stringify(nextHistory),
              invoiceId,
            ]
          );
        }

        const updatedInv = await fetchFullInvoicePg(client, invoiceId);
        await savePgIdempotency(client, scopedIdem, actor, endpoint, { invoice: updatedInv, confirmedNow: confirmNow });
        return { deduplicated: false, invoice: updatedInv, confirmedNow: confirmNow, backInStockTransition };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice, confirmedNow: Boolean(dup.confirmedNow) };

        const inv = db.invoices.find((i) => i.id === invoiceId);
        if (!inv) throw new AppError(404, 'فاتورة الشراء غير موجودة', 'INVOICE_NOT_FOUND');
        if (inv.type !== 'purchase') throw new AppError(400, 'المستند المحدد ليس فاتورة شراء', 'NOT_PURCHASE_INVOICE');
        if (inv.status === 'confirmed') throw new AppError(409, 'تم اعتماد وترحيل الفاتورة مسبقًا', 'ALREADY_CONFIRMED');
        if (inv.status !== 'draft') throw new AppError(409, 'لا يمكن استلام فاتورة شراء ملغاة', 'INVALID_INVOICE_STATUS');
        if (inv.dispatchStatus === 'received' && !confirmNow) {
          throw new AppError(409, 'تم استلام هذه الفاتورة مسبقًا', 'ALREADY_RECEIVED');
        }
        if (inv.dispatchStatus !== 'sent' && !(confirmNow && inv.dispatchStatus === 'received')) {
          throw new AppError(409, 'لا يمكن استلام الفاتورة إلا بعد إرسالها من المندوب', 'PURCHASE_NOT_SENT');
        }

        if (overrideWarehouseId) {
          const wh = (db.warehouses || []).find((w) => w.id === overrideWarehouseId);
          if (!wh) throw new AppError(404, 'المستودع غير موجود', 'WAREHOUSE_NOT_FOUND');
          inv.warehouseId = wh.id;
          inv.warehouseName = wh.name;
        }
        if (overrideCashboxId && overrideCashboxId !== String(inv.cashboxId || '').trim()) {
          if (!hasTreasuryAuthority(actor)) {
            throw new AppError(
              403,
              'تغيير الخزينة المرتبطة بفاتورة الشراء مقتصر على الإدارة أو مسؤول الخزائن والحسابات',
              'FORBIDDEN_CASHBOX_OVERRIDE'
            );
          }
          const cb = (db.cashboxes || []).find((c) => c.id === overrideCashboxId);
          if (!cb) throw new AppError(404, 'الخزينة غير موجودة', 'CASHBOX_NOT_FOUND');
          inv.cashboxId = cb.id;
        }

        const wasReceived = inv.dispatchStatus === 'received';
        const nextHistory = [...(Array.isArray(inv.dispatchHistory) ? inv.dispatchHistory : [])];
        if (!wasReceived) {
          nextHistory.push({
            id: generateServerId('DSP'),
            action: 'received',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            notes: receiveNotes || (confirmNow ? 'تم الاستلام والاعتماد المباشر' : 'تم الاستلام وبانتظار المراجعة والاعتماد'),
          });
        }
        if (!inv.receivedBy) inv.receivedBy = actor.fullName;
        if (!inv.receivedByUserId) inv.receivedByUserId = actor.id;
        if (!inv.receivedAt) inv.receivedAt = now;

        let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
        if (confirmNow) {
          backInStockTransition = applyConfirmedEffectsJsonTx(db, inv, actor);
          inv.status = 'confirmed';
          inv.dispatchStatus = 'confirmed';
          nextHistory.push({
            id: generateServerId('DSP'),
            action: 'confirmed',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            notes: receiveNotes || 'استلام واعتماد وترحيل للمخزون والحسابات',
          });
        } else {
          inv.dispatchStatus = 'received';
        }

        inv.dispatchHistory = nextHistory;
        inv.version = Number(inv.version || 1) + 1;
        inv.updatedAt = now;

        saveJsonIdempotency(scopedIdem, { invoice: inv, confirmedNow: confirmNow });
        return { deduplicated: false, invoice: inv, confirmedNow: confirmNow, backInStockTransition };
      });

  if (!out.deduplicated) {
    emitBackInStockEvents(out.backInStockTransition, actor);
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: out.confirmedNow
        ? `استلام واعتماد فاتورة شراء من المندوب (${out.invoice.invoiceNumber}) وترحيل المخزون`
        : `استلام فاتورة شراء من المندوب (${out.invoice.invoiceNumber}) دون ترحيل مخزني`,
      module: 'المشتريات',
      recordId: invoiceId,
      notes: receiveNotes,
    });
  }
  return out.invoice;
}

export async function rejectPurchaseInvoice(invoiceId, payload = {}, actor) {
  const perms = actor?.permissions || {};
  if (actor?.role === 'representative' || actor?.role === 'customer') {
    throw new AppError(403, 'غير مصرح للمندوب أو العميل برفض فواتير الشراء', 'FORBIDDEN_REJECT_PURCHASE');
  }
  if (actor?.role !== 'admin' && !perms.canManagePurchases && !perms.canApprove && !perms.canReceive) {
    throw new AppError(403, 'ليس لديك صلاحية رفض فواتير الشراء', 'FORBIDDEN_PERMISSION');
  }

  const cleanReason = String(payload.reason || '').trim();
  if (!cleanReason) {
    throw new AppError(400, 'يرجى إدخال سبب رفض فاتورة الشراء', 'REJECTION_REASON_REQUIRED');
  }
  const now = nowIso();
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');

  const updated = (await isPgMode())
    ? await withTransaction(async (client) => {
        const inv = await fetchFullInvoicePg(client, invoiceId);
        if (!inv) throw new AppError(404, 'فاتورة الشراء غير موجودة', 'INVOICE_NOT_FOUND');
        if (inv.type !== 'purchase') throw new AppError(400, 'المستند المحدد ليس فاتورة شراء', 'NOT_PURCHASE_INVOICE');
        if (inv.status === 'confirmed') {
          throw new AppError(409, 'لا يمكن رفض فاتورة شراء تم اعتمادها وترحيلها بالفعل', 'ALREADY_CONFIRMED');
        }
        if (inv.status !== 'draft') {
          throw new AppError(409, 'لا يمكن رفض فاتورة ملغاة', 'INVALID_INVOICE_STATUS');
        }
        if (!['sent', 'received'].includes(inv.dispatchStatus)) {
          throw new AppError(409, 'لا يمكن رفض الفاتورة في حالتها الحالية', 'INVALID_DISPATCH_STATUS');
        }

        const nextHistory = [
          ...(Array.isArray(inv.dispatchHistory) ? inv.dispatchHistory : []),
          {
            id: generateServerId('DSP'),
            action: 'rejected',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            reason: cleanReason,
          },
        ];

        await client.query(
          `UPDATE invoices SET
            dispatch_status = 'rejected',
            rejected_by = $1,
            rejected_by_user_id = $2,
            rejected_at = $3,
            rejection_reason = $4,
            dispatch_history = $5,
            version = COALESCE(version, 1) + 1,
            updated_at = $3
           WHERE id = $6`,
          [actor.fullName, actor.id, now, cleanReason, JSON.stringify(nextHistory), invoiceId]
        );
        return fetchFullInvoicePg(client, invoiceId);
      })
    : await withJsonTransaction((db) => {
        const inv = db.invoices.find((i) => i.id === invoiceId);
        if (!inv) throw new AppError(404, 'فاتورة الشراء غير موجودة', 'INVOICE_NOT_FOUND');
        if (inv.type !== 'purchase') throw new AppError(400, 'المستند المحدد ليس فاتورة شراء', 'NOT_PURCHASE_INVOICE');
        if (inv.status === 'confirmed') {
          throw new AppError(409, 'لا يمكن رفض فاتورة شراء تم اعتمادها وترحيلها بالفعل', 'ALREADY_CONFIRMED');
        }
        if (inv.status !== 'draft') {
          throw new AppError(409, 'لا يمكن رفض فاتورة ملغاة', 'INVALID_INVOICE_STATUS');
        }
        if (!['sent', 'received'].includes(inv.dispatchStatus)) {
          throw new AppError(409, 'لا يمكن رفض الفاتورة في حالتها الحالية', 'INVALID_DISPATCH_STATUS');
        }

        inv.dispatchStatus = 'rejected';
        inv.rejectedBy = actor.fullName;
        inv.rejectedByUserId = actor.id;
        inv.rejectedAt = now;
        inv.rejectionReason = cleanReason;
        inv.dispatchHistory = [
          ...(Array.isArray(inv.dispatchHistory) ? inv.dispatchHistory : []),
          {
            id: generateServerId('DSP'),
            action: 'rejected',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            reason: cleanReason,
          },
        ];
        inv.version = Number(inv.version || 1) + 1;
        inv.updatedAt = now;
        return inv;
      });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `رفض فاتورة شراء (${updated.invoiceNumber}) — السبب: ${cleanReason}`,
    module: 'المشتريات',
    recordId: invoiceId,
    notes: cleanReason,
  });
  return updated;
}

export async function createSalesQuote(payload, actor, idempotencyKey = '') {
  let enrichedPayload = { ...(payload || {}), status: 'confirmed', paymentType: 'credit', paidAmount: 0 };
  if (actor?.role === 'representative') {
    const rep = await getRepresentativeByUserId(actor.id);
    if (!rep) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    if (enrichedPayload.customerId) {
      const cust = await getCustomerById(enrichedPayload.customerId);
      if (!cust) throw new AppError(404, 'العميل غير موجود', 'CUSTOMER_NOT_FOUND');
    }
    enrichedPayload.representativeId = rep.id;
    enrichedPayload.representativeName = rep.name;
    if (!enrichedPayload.warehouseId && rep.warehouseId) enrichedPayload.warehouseId = rep.warehouseId;
  }

  const endpoint = 'POST /api/invoices/quotes';
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const out = (await isPgMode())
    ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice };
        const quote = await createInvoiceInsidePgTx(client, 'quote', enrichedPayload, actor);
        await savePgIdempotency(client, scopedIdem, actor, endpoint, { invoice: quote });
        return { deduplicated: false, invoice: quote };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.invoice) return { deduplicated: true, invoice: dup.invoice };
        const quote = createInvoiceInsideJsonTx(db, 'quote', enrichedPayload, actor);
        saveJsonIdempotency(scopedIdem, { invoice: quote });
        return { deduplicated: false, invoice: quote };
      });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إصدار عرض سعر (${out.invoice.invoiceNumber}) بدون تأثير على المخزون أو الحسابات`,
      module: 'المبيعات',
      recordId: out.invoice.id,
    });
  }
  return actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice;
}

export async function convertQuoteToInvoice(quoteId, overrides = {}, actor, idempotencyKey = '') {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بتحويل عروض الأسعار إلى فواتير', 'FORBIDDEN');
  }
  if (!hasGranularPerm(actor, 'canConvertQuote')) {
    throw new AppError(403, 'ليس لديك صلاحية تحويل عروض الأسعار إلى فواتير مبيعات', 'FORBIDDEN_CONVERT_QUOTE');
  }
  const safeOverrides = overrides && typeof overrides === 'object' ? { ...overrides } : {};
  delete safeOverrides.createdBy;
  delete safeOverrides.createdByUserId;
  delete safeOverrides.sentBy;
  delete safeOverrides.sentByUserId;
  delete safeOverrides.approvedBy;
  delete safeOverrides.approvedByUserId;

  const endpoint = `POST /api/invoices/quotes/${quoteId}/convert`;
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);
  const now = nowIso();
  const repActor = actor?.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor?.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }
  const overrideCashboxId =
    safeOverrides.cashboxId !== undefined && safeOverrides.cashboxId !== null && String(safeOverrides.cashboxId).trim() !== ''
      ? String(safeOverrides.cashboxId).trim()
      : null;
  if (overrideCashboxId && !repActor && !hasTreasuryAuthority(actor)) {
    throw new AppError(403, 'ليس لديك صلاحية اختيار الخزينة عند تحويل عرض السعر', 'FORBIDDEN_TREASURY_PERMISSION');
  }
  if (!repActor && !hasTreasuryAuthority(actor) && (Number(safeOverrides.paidAmount || 0) > 0 || safeOverrides.paymentType === 'cash')) {
    throw new AppError(
      403,
      'تحصيل النقدية أو تحويل عرض السعر كفاتورة نقدية مخصص للإدارة ومسؤولي الخزائن والحسابات فقط',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }

  let quoteLockPids = (Array.isArray(safeOverrides.items) ? safeOverrides.items : []).map((it) => it?.productId).filter(Boolean);
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const qItemRows = (await getPool().query(`SELECT product_id FROM invoice_items WHERE invoice_id = $1`, [quoteId])).rows;
    quoteLockPids = [...quoteLockPids, ...qItemRows.map((r) => r.product_id).filter(Boolean)];
  } else {
    const snap = readJsonDatabase();
    const preQ = (snap.invoices || []).find((i) => i.id === quoteId);
    quoteLockPids = [...quoteLockPids, ...(preQ?.items || []).map((it) => it?.productId).filter(Boolean)];
  }

  const out = await withInventoryLock(quoteLockPids, async () =>
    (await isPgMode())
      ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.invoice) return { deduplicated: true, ...dup };
        const quote = await fetchFullInvoicePg(client, quoteId);
        if (!quote) throw new AppError(404, 'عرض السعر غير موجود', 'QUOTE_NOT_FOUND');
        if (quote.type !== 'quote') throw new AppError(400, 'المستند المحدد ليس عرض سعر', 'NOT_A_QUOTE');
        if (quote.status === 'cancelled') throw new AppError(409, 'عرض السعر ملغى', 'QUOTE_CANCELLED');
        if (quote.notes && String(quote.notes).includes('[تم التحويل للفاتورة')) {
          throw new AppError(409, 'تم تحويل عرض السعر إلى فاتورة مسبقًا', 'QUOTE_ALREADY_CONVERTED');
        }
        if (repActor && !isRepOwnerOfInvoice(quote, actor, repActor)) {
          throw new AppError(403, 'غير مصرح للمندوب بتحويل عرض سعر لا يخصه', 'FORBIDDEN_INVOICE_ACCESS');
        }

        const overrideCustomerId =
          safeOverrides.customerId !== undefined && safeOverrides.customerId !== null && String(safeOverrides.customerId).trim() !== ''
            ? String(safeOverrides.customerId).trim()
            : null;
        const overrideCustomerName =
          safeOverrides.customerName !== undefined && safeOverrides.customerName !== null && String(safeOverrides.customerName).trim() !== ''
            ? String(safeOverrides.customerName).trim()
            : null;
        const isCustomerOverride =
          (overrideCustomerId && overrideCustomerId !== String(quote.customerId || '').trim()) ||
          (!overrideCustomerId && overrideCustomerName && overrideCustomerName !== String(quote.customerName || '').trim());

        if (isCustomerOverride && actor?.role !== 'admin') {
          throw new AppError(403, 'لا يمكن تغيير العميل المرتبط بعرض السعر عند التحويل؛ الصلاحية للإدارة فقط', 'FORBIDDEN_QUOTE_CUSTOMER_OVERRIDE');
        }

        let targetCustomerId = quote.customerId;
        let targetCustomerName = quote.customerName;
        let customerChangeAudit = '';
        if (isCustomerOverride && actor?.role === 'admin') {
          if (overrideCustomerId) {
            const cRow = (await client.query(`SELECT id, name FROM customers WHERE id = $1 LIMIT 1`, [overrideCustomerId])).rows[0];
            if (!cRow) throw new AppError(404, 'العميل المستهدف غير موجود', 'CUSTOMER_NOT_FOUND');
            targetCustomerId = cRow.id;
            targetCustomerName = cRow.name;
          } else {
            targetCustomerName = overrideCustomerName;
          }
          customerChangeAudit = ` — تغيير العميل من (${quote.customerName || quote.customerId || 'غير محدد'}) إلى (${targetCustomerName || targetCustomerId})`;
        }

        let targetRepId = repActor ? repActor.id : quote.representativeId;
        let targetRepName = repActor ? repActor.name : quote.representativeName;
        let repChangeAudit = '';
        if (!repActor) {
          const reqRepId =
            safeOverrides.representativeId !== undefined && safeOverrides.representativeId !== null
              ? String(safeOverrides.representativeId).trim()
              : '';
          const reqRepName =
            safeOverrides.representativeName !== undefined && safeOverrides.representativeName !== null
              ? String(safeOverrides.representativeName).trim()
              : '';
          const baseRepId = String(quote.representativeId || '').trim();
          const baseRepName = String(quote.representativeName || '').trim();
          const isRepOverride =
            (reqRepId !== '' && reqRepId !== baseRepId) ||
            (reqRepId === '' && reqRepName !== '' && reqRepName !== baseRepName);
          if (isRepOverride && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
            throw new AppError(
              403,
              'لا يمكن تغيير أو تعيين المندوب المرتبط بعرض السعر عند التحويل؛ الصلاحية للإدارة أو مسؤول المناديب فقط',
              'FORBIDDEN_QUOTE_REP_OVERRIDE'
            );
          }
          if (reqRepId !== '') {
            const repRow = (await client.query(`SELECT id, name FROM representatives WHERE id = $1 LIMIT 1`, [reqRepId])).rows[0];
            if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
            targetRepId = repRow.id;
            targetRepName = repRow.name;
          } else if (isRepOverride && reqRepName !== '') {
            const repRow = (await client.query(`SELECT id, name FROM representatives WHERE name = $1 LIMIT 1`, [reqRepName])).rows[0];
            if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
            targetRepId = repRow.id;
            targetRepName = repRow.name;
          }
          if (targetRepId !== baseRepId || (targetRepName || '') !== baseRepName) {
            repChangeAudit = ` — تغيير المندوب من (${baseRepName || baseRepId || 'غير محدد'}) إلى (${targetRepName || targetRepId})`;
          }
        }

        const invoicePayload = {
          customerId: targetCustomerId,
          customerName: targetCustomerName,
          representativeId: targetRepId,
          representativeName: targetRepName,
          warehouseId: repActor ? quote.warehouseId : (safeOverrides.warehouseId || quote.warehouseId),
          cashboxId: repActor ? undefined : (hasTreasuryAuthority(actor) ? (overrideCashboxId || quote.cashboxId) : quote.cashboxId),
          paymentType: safeOverrides.paymentType || 'credit',
          paymentMethod: safeOverrides.paymentMethod || 'cash',
          paidAmount: safeOverrides.paidAmount ?? 0,
          discountTotal: repActor ? quote.discountTotal : (safeOverrides.discountTotal ?? quote.discountTotal),
          taxTotal: repActor ? quote.taxTotal : (safeOverrides.taxTotal ?? quote.taxTotal),
          date: safeOverrides.date || todayIso(),
          status: safeOverrides.status === 'draft' ? 'draft' : 'confirmed',
          items: repActor ? quote.items : (safeOverrides.items || quote.items),
          notes: safeOverrides.notes || `فاتورة محولة من عرض السعر رقم ${quote.invoiceNumber}`,
        };
        const createdInv = await createInvoiceInsidePgTx(client, 'sales', invoicePayload, actor);
        const invoice = {
          ...createdInv,
          convertedFromQuoteId: quote.id,
          convertedFromQuoteNumber: quote.invoiceNumber,
        };
        await client.query(
          `UPDATE invoices SET notes = $1, updated_at = $2 WHERE id = $3`,
          [`${quote.notes ? quote.notes + ' ' : ''}[تم التحويل للفاتورة ${invoice.invoiceNumber}]`.trim(), now, quoteId]
        );
        const resultPayload = { invoice, quoteId, customerChangeAudit: `${customerChangeAudit}${repChangeAudit}` };
        await savePgIdempotency(client, scopedIdem, actor, endpoint, resultPayload);
        return { deduplicated: false, ...resultPayload };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.invoice) return { deduplicated: true, ...dup };
        const quote = db.invoices.find((i) => i.id === quoteId);
        if (!quote) throw new AppError(404, 'عرض السعر غير موجود', 'QUOTE_NOT_FOUND');
        if (quote.type !== 'quote') throw new AppError(400, 'المستند المحدد ليس عرض سعر', 'NOT_A_QUOTE');
        if (quote.status === 'cancelled') throw new AppError(409, 'عرض السعر ملغى', 'QUOTE_CANCELLED');
        if (quote.notes && String(quote.notes).includes('[تم التحويل للفاتورة')) {
          throw new AppError(409, 'تم تحويل عرض السعر إلى فاتورة مسبقًا', 'QUOTE_ALREADY_CONVERTED');
        }
        if (repActor && !isRepOwnerOfInvoice(quote, actor, repActor)) {
          throw new AppError(403, 'غير مصرح للمندوب بتحويل عرض سعر لا يخصه', 'FORBIDDEN_INVOICE_ACCESS');
        }

        const overrideCustomerId =
          safeOverrides.customerId !== undefined && safeOverrides.customerId !== null && String(safeOverrides.customerId).trim() !== ''
            ? String(safeOverrides.customerId).trim()
            : null;
        const overrideCustomerName =
          safeOverrides.customerName !== undefined && safeOverrides.customerName !== null && String(safeOverrides.customerName).trim() !== ''
            ? String(safeOverrides.customerName).trim()
            : null;
        const isCustomerOverride =
          (overrideCustomerId && overrideCustomerId !== String(quote.customerId || '').trim()) ||
          (!overrideCustomerId && overrideCustomerName && overrideCustomerName !== String(quote.customerName || '').trim());

        if (isCustomerOverride && actor?.role !== 'admin') {
          throw new AppError(403, 'لا يمكن تغيير العميل المرتبط بعرض السعر عند التحويل؛ الصلاحية للإدارة فقط', 'FORBIDDEN_QUOTE_CUSTOMER_OVERRIDE');
        }

        let targetCustomerId = quote.customerId;
        let targetCustomerName = quote.customerName;
        let customerChangeAudit = '';
        if (isCustomerOverride && actor?.role === 'admin') {
          if (overrideCustomerId) {
            const cust = db.customers.find((c) => c.id === overrideCustomerId);
            if (!cust) throw new AppError(404, 'العميل المستهدف غير موجود', 'CUSTOMER_NOT_FOUND');
            targetCustomerId = cust.id;
            targetCustomerName = cust.name;
          } else {
            targetCustomerName = overrideCustomerName;
          }
          customerChangeAudit = ` — تغيير العميل من (${quote.customerName || quote.customerId || 'غير محدد'}) إلى (${targetCustomerName || targetCustomerId})`;
        }

        let targetRepId = repActor ? repActor.id : quote.representativeId;
        let targetRepName = repActor ? repActor.name : quote.representativeName;
        let repChangeAudit = '';
        if (!repActor) {
          const reqRepId =
            safeOverrides.representativeId !== undefined && safeOverrides.representativeId !== null
              ? String(safeOverrides.representativeId).trim()
              : '';
          const reqRepName =
            safeOverrides.representativeName !== undefined && safeOverrides.representativeName !== null
              ? String(safeOverrides.representativeName).trim()
              : '';
          const baseRepId = String(quote.representativeId || '').trim();
          const baseRepName = String(quote.representativeName || '').trim();
          const isRepOverride =
            (reqRepId !== '' && reqRepId !== baseRepId) ||
            (reqRepId === '' && reqRepName !== '' && reqRepName !== baseRepName);
          if (isRepOverride && actor.role !== 'admin' && !actor.permissions?.canManageReps) {
            throw new AppError(
              403,
              'لا يمكن تغيير أو تعيين المندوب المرتبط بعرض السعر عند التحويل؛ الصلاحية للإدارة أو مسؤول المناديب فقط',
              'FORBIDDEN_QUOTE_REP_OVERRIDE'
            );
          }
          if (reqRepId !== '') {
            const repRow = (db.representatives || []).find((r) => r.id === reqRepId);
            if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
            targetRepId = repRow.id;
            targetRepName = repRow.name;
          } else if (isRepOverride && reqRepName !== '') {
            const repRow = (db.representatives || []).find((r) => r.name === reqRepName);
            if (!repRow) throw new AppError(404, 'المندوب المستهدف غير موجود', 'REPRESENTATIVE_NOT_FOUND');
            targetRepId = repRow.id;
            targetRepName = repRow.name;
          }
          if (targetRepId !== baseRepId || (targetRepName || '') !== baseRepName) {
            repChangeAudit = ` — تغيير المندوب من (${baseRepName || baseRepId || 'غير محدد'}) إلى (${targetRepName || targetRepId})`;
          }
        }

        const invoicePayload = {
          customerId: targetCustomerId,
          customerName: targetCustomerName,
          representativeId: targetRepId,
          representativeName: targetRepName,
          warehouseId: repActor ? quote.warehouseId : (safeOverrides.warehouseId || quote.warehouseId),
          cashboxId: repActor ? undefined : (hasTreasuryAuthority(actor) ? (overrideCashboxId || quote.cashboxId) : quote.cashboxId),
          paymentType: safeOverrides.paymentType || 'credit',
          paymentMethod: safeOverrides.paymentMethod || 'cash',
          paidAmount: safeOverrides.paidAmount ?? 0,
          discountTotal: repActor ? quote.discountTotal : (safeOverrides.discountTotal ?? quote.discountTotal),
          taxTotal: repActor ? quote.taxTotal : (safeOverrides.taxTotal ?? quote.taxTotal),
          date: safeOverrides.date || todayIso(),
          status: safeOverrides.status === 'draft' ? 'draft' : 'confirmed',
          items: repActor ? quote.items : (safeOverrides.items || quote.items),
          notes: safeOverrides.notes || `فاتورة محولة من عرض السعر رقم ${quote.invoiceNumber}`,
        };
        const createdInv = createInvoiceInsideJsonTx(db, 'sales', invoicePayload, actor);
        createdInv.convertedFromQuoteId = quote.id;
        createdInv.convertedFromQuoteNumber = quote.invoiceNumber;
        quote.notes = `${quote.notes ? quote.notes + ' ' : ''}[تم التحويل للفاتورة ${createdInv.invoiceNumber}]`.trim();
        quote.updatedAt = now;
        const resultPayload = { invoice: createdInv, quoteId, customerChangeAudit: `${customerChangeAudit}${repChangeAudit}` };
        saveJsonIdempotency(scopedIdem, resultPayload);
        return { deduplicated: false, ...resultPayload };
      })
  );

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تحويل عرض السعر إلى فاتورة مبيعات (${out.invoice.invoiceNumber})${out.customerChangeAudit || ''}`,
      module: 'المبيعات',
      recordId: out.invoice.id,
    });
  }
  return actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice;
}

async function fetchFullInvoicePg(client, invoiceId) {
  const invRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
  if (!invRes.rows[0]) return null;
  const itemsRes = await client.query(`SELECT * FROM invoice_items WHERE invoice_id = $1`, [invoiceId]);
  const paysRes = await client.query(`SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at ASC`, [invoiceId]);
  return mapPgInvoiceRow(invRes.rows[0], itemsRes.rows, paysRes.rows);
}

export async function confirmDraftInvoice(invoiceId, actor, payload = {}) {
  const now = nowIso();
  const repActor = actor?.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor?.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }
  const overrideCashboxId =
    actor?.role !== 'representative' && payload?.cashboxId ? String(payload.cashboxId).trim() : '';

  let confirmLockPids = [];
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const preRows = (await getPool().query(`SELECT product_id FROM invoice_items WHERE invoice_id = $1`, [invoiceId])).rows;
    confirmLockPids = preRows.map((r) => r.product_id).filter(Boolean);
  } else {
    const snap = readJsonDatabase();
    const preInv = (snap.invoices || []).find((i) => i.id === invoiceId);
    confirmLockPids = (preInv?.items || []).map((it) => it?.productId).filter(Boolean);
  }

  let confirmedInvoice;
  if (await isPgMode()) {
    confirmedInvoice = await withInventoryLock(confirmLockPids, () => withTransaction(async (client) => {
      const inv = await fetchFullInvoicePg(client, invoiceId);
      if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
      if (inv.status === 'confirmed') throw new AppError(409, 'تم اعتماد هذه الفاتورة مسبقًا (ممنوع تكرار خصم المخزون)', 'ALREADY_CONFIRMED');
      if (inv.status !== 'draft') throw new AppError(409, 'لا يمكن اعتماد فاتورة ملغاة', 'INVALID_INVOICE_STATUS');

      if (inv.type === 'purchase') {
        if (actor?.role === 'representative' || actor?.role === 'customer') {
          throw new AppError(
            403,
            'غير مصرح للمندوب باعتماد فاتورة الشراء أو ترحيل المخزون؛ يتم الاعتماد من الإدارة أو قسم المشتريات فقط.',
            'FORBIDDEN_PURCHASE_CONFIRM'
          );
        }
        if (actor?.role !== 'admin' && !actor?.permissions?.canManagePurchases && !actor?.permissions?.canApprove) {
          throw new AppError(403, 'ليس لديك صلاحية اعتماد وترحيل فواتير الشراء', 'FORBIDDEN_PERMISSION');
        }
        if (inv.dispatchStatus === 'rejected') {
          throw new AppError(409, 'لا يمكن اعتماد فاتورة شراء مرفوضة؛ يجب تعديلها وإعادة إرسالها أولاً', 'INVOICE_REJECTED');
        }
      } else if (inv.type === 'sales') {
        if (actor?.role !== 'admin' && !actor?.permissions?.canManageSales) {
          throw new AppError(403, 'ليس لديك صلاحية اعتماد فواتير المبيعات', 'FORBIDDEN_PERMISSION');
        }
      }

      if (repActor && !isRepOwnerOfInvoice(inv, actor, repActor)) {
        throw new AppError(403, 'غير مصرح لك باعتماد فاتورة لا تخصك', 'FORBIDDEN_INVOICE_ACCESS');
      }

      if (inv.linkedRepTransferId) {
        const ritRes = await client.query('SELECT status FROM rep_item_transfers WHERE id = $1 LIMIT 1', [inv.linkedRepTransferId]);
        const rit = ritRes.rows[0];
        if (rit && !['executed', 'received'].includes(rit.status)) {
          throw new AppError(
            409,
            'لا يمكن اعتماد المسودة قبل تنفيذ طلب تحويل الأصناف المرتبط بها من الإدارة أولاً.',
            'LINKED_TRANSFER_NOT_EXECUTED'
          );
        }
      }

      if (inv.type === 'sales') {
        if (inv.customerId) {
          const minInfo = await resolveEffectiveMinOrderPgTx(client, inv.customerId, { lock: true });
          if (
            minInfo &&
            minInfo.isEnabled !== false &&
            minInfo.applies === true &&
            minInfo.source === 'customer_override' &&
            Number(minInfo.effectiveMinAmount || 0) > 0
          ) {
            const netAfterManualDiscount = round2(Math.max(0, Number(inv.subtotal || 0) - Number(inv.discountTotal || 0)));
            const check = evaluateMinOrderCheck(netAfterManualDiscount, minInfo);
            if (!check.allowed) {
              throw new AppError(
                400,
                `لا يمكن اعتماد فاتورة البيع: صافي الفاتورة (${check.currentOrderTotal} ج.م) أقل من الحد الأدنى المطلوب للعميل (${check.minOrderAmount} ج.م). قيمة النقص: ${check.remainingAmount} ج.م.`,
                'MIN_ORDER_NOT_MET',
                check
              );
            }
          }
        }
        const stRes = await client.query(`SELECT allow_negative_stock FROM system_settings LIMIT 1`);
        const allowNeg = Boolean(stRes.rows[0]?.allow_negative_stock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
        await validateSalesAvailabilityPgTx(client, {
          requestedBaseByProd: aggregateRequestedBaseQtyByProduct(inv.items),
          targetWarehouseId: inv.warehouseId,
          mode: 'invoice',
          invoiceStatus: 'confirmed',
          excludeInvoiceId: inv.id,
          excludeOrderId: inv.linkedCustomerOrderId || null,
          allowNegative: allowNeg,
        });
      }

      if (overrideCashboxId) {
        if (
          actor?.role !== 'admin' &&
          !actor?.permissions?.canManageCashboxes &&
          !actor?.permissions?.canManageAccounts &&
          !actor?.permissions?.canManagePurchases &&
          !actor?.permissions?.canApprove
        ) {
          throw new AppError(403, 'ليس لديك صلاحية تحديد الخزينة عند الاعتماد', 'FORBIDDEN_PERMISSION');
        }
        const cbRow = (await client.query('SELECT id FROM cashboxes WHERE id = $1 LIMIT 1', [overrideCashboxId])).rows[0];
        if (!cbRow) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
        inv.cashboxId = cbRow.id;
      }

      const backInStockTransition = await applyConfirmedEffectsPgTx(client, inv, actor);
      const nextReviewStatus =
        inv.type === 'sales' && actor?.role === 'representative'
          ? 'needs_review'
          : inv.reviewStatus || 'not_required';
      if (inv.type === 'purchase') {
        const nextHistory = [
          ...(Array.isArray(inv.dispatchHistory) ? inv.dispatchHistory : []),
          {
            id: generateServerId('DSP'),
            action: 'confirmed',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            notes: 'اعتماد وترحيل للمخزون والحسابات',
          },
        ];
        await client.query(
          `UPDATE invoices SET
            status = 'confirmed',
            dispatch_status = 'confirmed',
            cashbox_id = COALESCE($7, cashbox_id),
            received_by = COALESCE(received_by, $1),
            received_by_user_id = COALESCE(received_by_user_id, $2),
            received_at = COALESCE(received_at, $3),
            dispatch_history = $4,
            review_status = $5,
            version = COALESCE(version, 1) + 1,
            updated_at = $3
           WHERE id = $6`,
          [actor.fullName, actor.id, now, JSON.stringify(nextHistory), nextReviewStatus, invoiceId, overrideCashboxId || null]
        );
      } else {
        await client.query(
          `UPDATE invoices SET status = 'confirmed', cashbox_id = COALESCE($4, cashbox_id), review_status = $1, updated_at = $2 WHERE id = $3`,
          [nextReviewStatus, now, invoiceId, overrideCashboxId || null]
        );
      }
      if (inv.type === 'sales' && inv.customerId) {
        await syncCustomerPriceHistoryCachePgTx(client, inv.customerId, now);
      }
      if (inv.linkedCustomerOrderId && Number(inv.appliedAdvanceAmount || 0) > 0) {
        await client.query(
          `UPDATE order_advance_payments SET status = 'applied', applied_invoice_id = $1 WHERE order_id = $2 AND status = 'active'`,
          [invoiceId, inv.linkedCustomerOrderId]
        );
      }
      await updateOfferRedemptionsForInvoiceStatusPgTx(client, invoiceId, 'applied', {
        linkedOrderId: inv.linkedCustomerOrderId || null,
        now,
      });
      const fetched = await fetchFullInvoicePg(client, invoiceId);
      return { ...fetched, _backInStockTransition: backInStockTransition };
    }));
  } else {
    confirmedInvoice = await withInventoryLock(confirmLockPids, () => withJsonTransaction(async (db) => {
      const inv = db.invoices.find((i) => i.id === invoiceId);
      if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
      if (inv.status === 'confirmed') throw new AppError(409, 'تم اعتماد هذه الفاتورة مسبقًا (ممنوع تكرار خصم المخزون)', 'ALREADY_CONFIRMED');
      if (inv.status !== 'draft') throw new AppError(409, 'لا يمكن اعتماد فاتورة ملغاة', 'INVALID_INVOICE_STATUS');

      if (inv.type === 'purchase') {
        if (actor?.role === 'representative' || actor?.role === 'customer') {
          throw new AppError(
            403,
            'غير مصرح للمندوب باعتماد فاتورة الشراء أو ترحيل المخزون؛ يتم الاعتماد من الإدارة أو قسم المشتريات فقط.',
            'FORBIDDEN_PURCHASE_CONFIRM'
          );
        }
        if (actor?.role !== 'admin' && !actor?.permissions?.canManagePurchases && !actor?.permissions?.canApprove) {
          throw new AppError(403, 'ليس لديك صلاحية اعتماد وترحيل فواتير الشراء', 'FORBIDDEN_PERMISSION');
        }
        if (inv.dispatchStatus === 'rejected') {
          throw new AppError(409, 'لا يمكن اعتماد فاتورة شراء مرفوضة؛ يجب تعديلها وإعادة إرسالها أولاً', 'INVOICE_REJECTED');
        }
      } else if (inv.type === 'sales') {
        if (actor?.role !== 'admin' && !actor?.permissions?.canManageSales) {
          throw new AppError(403, 'ليس لديك صلاحية اعتماد فواتير المبيعات', 'FORBIDDEN_PERMISSION');
        }
      }

      if (repActor && !isRepOwnerOfInvoice(inv, actor, repActor)) {
        throw new AppError(403, 'غير مصرح لك باعتماد فاتورة لا تخصك', 'FORBIDDEN_INVOICE_ACCESS');
      }

      if (inv.linkedRepTransferId) {
        const rit = (db.repItemTransfers || []).find((x) => x.id === inv.linkedRepTransferId);
        if (rit && !['executed', 'received'].includes(rit.status)) {
          throw new AppError(
            409,
            'لا يمكن اعتماد المسودة قبل تنفيذ طلب تحويل الأصناف المرتبط بها من الإدارة أولاً.',
            'LINKED_TRANSFER_NOT_EXECUTED'
          );
        }
      }

      if (inv.type === 'sales') {
        if (inv.customerId) {
          const minInfo = resolveEffectiveMinOrderJsonTx(db, inv.customerId);
          if (
            minInfo &&
            minInfo.isEnabled !== false &&
            minInfo.applies === true &&
            minInfo.source === 'customer_override' &&
            Number(minInfo.effectiveMinAmount || 0) > 0
          ) {
            const netAfterManualDiscount = round2(Math.max(0, Number(inv.subtotal || 0) - Number(inv.discountTotal || 0)));
            const check = evaluateMinOrderCheck(netAfterManualDiscount, minInfo);
            if (!check.allowed) {
              throw new AppError(
                400,
                `لا يمكن اعتماد فاتورة البيع: صافي الفاتورة (${check.currentOrderTotal} ج.م) أقل من الحد الأدنى المطلوب للعميل (${check.minOrderAmount} ج.م). قيمة النقص: ${check.remainingAmount} ج.م.`,
                'MIN_ORDER_NOT_MET',
                check
              );
            }
          }
        }
        const allowNeg = Boolean(db.settings?.allowNegativeStock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
        validateSalesAvailabilityJsonTx(db, {
          requestedBaseByProd: aggregateRequestedBaseQtyByProduct(inv.items),
          targetWarehouseId: inv.warehouseId,
          mode: 'invoice',
          invoiceStatus: 'confirmed',
          excludeInvoiceId: inv.id,
          excludeOrderId: inv.linkedCustomerOrderId || null,
          allowNegative: allowNeg,
        });
      }

      if (overrideCashboxId) {
        if (
          actor?.role !== 'admin' &&
          !actor?.permissions?.canManageCashboxes &&
          !actor?.permissions?.canManageAccounts &&
          !actor?.permissions?.canManagePurchases &&
          !actor?.permissions?.canApprove
        ) {
          throw new AppError(403, 'ليس لديك صلاحية تحديد الخزينة عند الاعتماد', 'FORBIDDEN_PERMISSION');
        }
        const cb = (db.cashboxes || []).find((c) => c.id === overrideCashboxId);
        if (!cb) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
        inv.cashboxId = cb.id;
      }

      const backInStockTransition = applyConfirmedEffectsJsonTx(db, inv, actor);
      inv.status = 'confirmed';
      if (inv.type === 'purchase') {
        inv.dispatchStatus = 'confirmed';
        if (!inv.receivedBy) inv.receivedBy = actor.fullName;
        if (!inv.receivedByUserId) inv.receivedByUserId = actor.id;
        if (!inv.receivedAt) inv.receivedAt = now;
        inv.dispatchHistory = [
          ...(Array.isArray(inv.dispatchHistory) ? inv.dispatchHistory : []),
          {
            id: generateServerId('DSP'),
            action: 'confirmed',
            at: now,
            by: actor.fullName,
            byUserId: actor.id,
            notes: 'اعتماد وترحيل للمخزون والحسابات',
          },
        ];
        inv.version = Number(inv.version || 1) + 1;
      }
      if (inv.type === 'sales' && actor?.role === 'representative') {
        inv.reviewStatus = 'needs_review';
      }
      inv.updatedAt = now;
      if (inv.type === 'sales' && inv.customerId) {
        syncCustomerPriceHistoryCacheJsonTx(db, inv.customerId);
      }
      if (inv.linkedCustomerOrderId && Number(inv.appliedAdvanceAmount || 0) > 0) {
        for (const adv of db.orderAdvancePayments || []) {
          if (adv.orderId === inv.linkedCustomerOrderId && adv.status === 'active') {
            adv.status = 'applied';
            adv.appliedInvoiceId = inv.id;
          }
        }
      }
      updateOfferRedemptionsForInvoiceStatusJsonTx(db, invoiceId, 'applied', {
        linkedOrderId: inv.linkedCustomerOrderId || null,
        now,
      });
      return { ...inv, _backInStockTransition: backInStockTransition };
    }));
  }

  const { _backInStockTransition: backInStockTransition, ...cleanConfirmedInvoice } = confirmedInvoice;
  emitBackInStockEvents(backInStockTransition, actor);

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `اعتماد فاتورة وخصم/تحديث المخزون (${cleanConfirmedInvoice.invoiceNumber})`,
    module: cleanConfirmedInvoice.type === 'sales' ? 'المبيعات' : 'المشتريات',
    recordId: cleanConfirmedInvoice.id,
  });
  return actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(cleanConfirmedInvoice) : cleanConfirmedInvoice;
}

const SALES_EDIT_GRANULAR_KEYS = [
  'canEditInvoiceQty',
  'canEditInvoicePrice',
  'canEditInvoiceDiscount',
  'canEditInvoiceNotes',
  'canEditInvoiceItems',
];

const PURCHASE_EDIT_GRANULAR_KEYS = [
  'canEditPurchaseQty',
  'canEditPurchasePrice',
  'canEditPurchaseDiscount',
  'canEditPurchaseNotes',
  'canEditPurchaseItems',
];

function hasAnyGranularInvoiceEdit(actor, isPurchase = false) {
  if (!actor || actor.role === 'customer') return false;
  if (actor.role === 'admin') return true;
  const p = actor.permissions || {};
  const keys = isPurchase ? PURCHASE_EDIT_GRANULAR_KEYS : SALES_EDIT_GRANULAR_KEYS;
  return keys.some((k) => p[k] === true);
}

function canEditInvoiceField(actor, permKey, isPurchase = false) {
  if (!actor || actor.role === 'customer') return false;
  if (actor.role === 'admin') return true;
  const p = actor.permissions || {};
  if (typeof p[permKey] === 'boolean') return p[permKey];
  if (isPurchase) {
    return Boolean(p.canEdit) && (Boolean(p.canManagePurchases) || Boolean(p.canCreatePurchase) || actor.role === 'representative');
  }
  return Boolean(p.canEdit) && Boolean(p.canManageSales);
}

function assertGranularInvoiceEditPermissions(actor, inv, totals, updates, isPurchase = false) {
  if (!actor || actor.role === 'admin') return;
  if (
    isPurchase &&
    actor.role === 'representative' &&
    inv?.status === 'draft' &&
    ['draft', 'rejected'].includes(inv?.dispatchStatus) &&
    Boolean(actor.permissions?.canCreatePurchase) &&
    Boolean(actor.permissions?.canEdit)
  ) {
    return;
  }
  const oldItems = Array.isArray(inv?.items) ? inv.items : [];
  const newItems = Array.isArray(totals?.items) ? totals.items : [];

  let itemsChanged = oldItems.length !== newItems.length;
  let qtyChanged = false;
  let priceChanged = false;
  let discountChanged = Math.abs(Number(totals?.discountTotal || 0) - Number(inv?.discountTotal || 0)) > 0.0001;
  const notesChanged =
    updates?.notes !== undefined &&
    String(updates.notes ?? '').trim() !== String(inv?.notes ?? '').trim();

  if (!itemsChanged) {
    for (let i = 0; i < oldItems.length; i++) {
      const o = oldItems[i];
      const n = newItems[i];
      if (
        String(o.productId || '') !== String(n.productId || '') ||
        String(o.unit || '') !== String(n.unit || '') ||
        Math.abs(Number(o.unitFactor || 1) - Number(n.unitFactor || 1)) > 0.0001
      ) {
        itemsChanged = true;
        break;
      }
      if (Math.abs(Number(o.quantity || 0) - Number(n.quantity || 0)) > 0.0001) qtyChanged = true;
      if (Math.abs(Number(o.unitPrice || 0) - Number(n.unitPrice || 0)) > 0.0001) priceChanged = true;
      if (Math.abs(Number(o.discount || 0) - Number(n.discount || 0)) > 0.0001) discountChanged = true;
    }
  }

  const itemsKey = isPurchase ? 'canEditPurchaseItems' : 'canEditInvoiceItems';
  const priceKey = isPurchase ? 'canEditPurchasePrice' : 'canEditInvoicePrice';
  const discountKey = isPurchase ? 'canEditPurchaseDiscount' : 'canEditInvoiceDiscount';
  const notesKey = isPurchase ? 'canEditPurchaseNotes' : 'canEditInvoiceNotes';
  const qtyKey = isPurchase ? 'canEditPurchaseQty' : 'canEditInvoiceQty';

  if (itemsChanged && !canEditInvoiceField(actor, itemsKey, isPurchase)) {
    throw new AppError(403, 'ليس لديك صلاحية إضافة أو حذف أو تغيير أصناف الفاتورة', 'FORBIDDEN_EDIT_ITEMS');
  }
  if (priceChanged && !canEditInvoiceField(actor, priceKey, isPurchase)) {
    throw new AppError(403, 'ليس لديك صلاحية تعديل أسعار الفاتورة', 'FORBIDDEN_EDIT_PRICE');
  }
  if (discountChanged && !canEditInvoiceField(actor, discountKey, isPurchase)) {
    throw new AppError(403, 'ليس لديك صلاحية تعديل خصومات الفاتورة', 'FORBIDDEN_EDIT_DISCOUNT');
  }
  if (notesChanged && !canEditInvoiceField(actor, notesKey, isPurchase)) {
    throw new AppError(403, 'ليس لديك صلاحية تعديل ملاحظات الفاتورة', 'FORBIDDEN_EDIT_NOTES');
  }
  if (qtyChanged && !canEditInvoiceField(actor, qtyKey, isPurchase)) {
    throw new AppError(403, 'ليس لديك صلاحية تعديل كميات الفاتورة', 'FORBIDDEN_EDIT_QTY');
  }
}

export async function editSalesInvoice(invoiceId, updates, actor) {
  const canLegacySalesEdit = Boolean(actor?.permissions?.canManageSales) && Boolean(actor?.permissions?.canEdit);
  if (actor?.role !== 'admin' && !canLegacySalesEdit && !hasAnyGranularInvoiceEdit(actor, false)) {
    throw new AppError(403, 'ليس لديك صلاحية تعديل فواتير المبيعات', 'FORBIDDEN_PERMISSION');
  }
  const now = nowIso();
  const cleanReason = String(updates?.reason || '').trim();
  const repActor = actor?.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor?.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  let editLockPids = (Array.isArray(updates?.items) ? updates.items : []).map((it) => it?.productId).filter(Boolean);
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const preRows = (await getPool().query(`SELECT product_id FROM invoice_items WHERE invoice_id = $1`, [invoiceId])).rows;
    editLockPids = [...editLockPids, ...preRows.map((r) => r.product_id).filter(Boolean)];
  } else {
    const snap = readJsonDatabase();
    const preInv = (snap.invoices || []).find((i) => i.id === invoiceId);
    editLockPids = [...editLockPids, ...(preInv?.items || []).map((it) => it?.productId).filter(Boolean)];
  }

  if (await isPgMode()) {
    const out = await withInventoryLock(editLockPids, () => withTransaction(async (client) => {
      const inv = await fetchFullInvoicePg(client, invoiceId);
      if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
      if (inv.type === 'purchase') {
        throw new AppError(400, 'يرجى استخدام مسار تعديل فواتير المشتريات', 'WRONG_INVOICE_TYPE');
      }
      if (inv.status === 'cancelled') throw new AppError(409, 'لا يمكن تعديل فاتورة ملغاة', 'INVOICE_CANCELLED');
      if (
        !updates?.ignoreVersionCheck &&
        updates?.baseVersion !== undefined &&
        Number(inv.version || 1) !== Number(updates.baseVersion)
      ) {
        throw new AppError(
          409,
          `تم تعديل الفاتورة (${inv.invoiceNumber}) لإصدار أحدث (${inv.version}) على الخادم.`,
          'VERSION_CONFLICT',
          { serverSnapshot: inv }
        );
      }

      if (repActor && !isRepOwnerOfInvoice(inv, actor, repActor)) {
        throw new AppError(403, 'غير مصرح لك بتعديل فاتورة لمندوب آخر', 'FORBIDDEN_INVOICE_ACCESS');
      }

      const stRes = await client.query(`SELECT allow_negative_stock FROM system_settings LIMIT 1`);
      const allowNeg = Boolean(stRes.rows[0]?.allow_negative_stock) && Boolean(actor?.permissions?.canAllowNegativeInventory);

      const newItemsRaw = updates.items || inv.items;
      const totals = recomputeInvoiceTotals(
        {
          items: newItemsRaw,
          discountTotal: updates.discountTotal ?? inv.discountTotal,
          paidAmount: inv.paidAmount,
          taxTotal: inv.taxTotal || 0,
          appliedAdvanceAmount: inv.appliedAdvanceAmount || 0,
        },
        inv.items
      );
      assertGranularInvoiceEditPermissions(actor, inv, totals, updates, false);
      if (inv.type === 'sales') {
        await assertSalesPricingPermissionsPgTx(client, actor, inv.saleChannel || updates.saleChannel, totals);
        if (inv.status === 'confirmed' && inv.customerId) {
          const minInfo = await resolveEffectiveMinOrderPgTx(client, inv.customerId, { lock: true });
          if (minInfo?.isEnabled !== false && minInfo?.applies === true && minInfo?.source === 'customer_override' && Number(minInfo.effectiveMinAmount || 0) > 0) {
            const netAfterManualDiscount = round2(Math.max(0, totals.subtotal - totals.discountTotal));
            const check = evaluateMinOrderCheck(netAfterManualDiscount, minInfo);
            if (!check.allowed) {
              throw new AppError(400, `لا يمكن تعديل الفاتورة: صافيها بعد الخصم (${check.currentOrderTotal} ج.م) أقل من الحد الأدنى للعميل (${check.minOrderAmount} ج.م).`, 'MIN_ORDER_NOT_MET', check);
            }
          }
        }
      }

      if (totals.grandTotal < round2(Number(inv.paidAmount || 0)) - 0.01) {
        throw new AppError(
          400,
          `إجمالي الفاتورة المعدّل (${totals.grandTotal}) لا يمكن أن يكون أقل من المبلغ المدفوع مسبقاً (${inv.paidAmount})`,
          'GRAND_TOTAL_BELOW_PAID'
        );
      }

      // Enforce returnedQuantityByItem lower bound
      const newQtyByProduct = new Map();
      for (const it of totals.items) {
        newQtyByProduct.set(it.productId, round3((newQtyByProduct.get(it.productId) || 0) + Number(it.quantity || 0)));
      }
      for (const [pid, retQtyRaw] of Object.entries(inv.returnedQuantityByItem || {})) {
        const retQty = round3(retQtyRaw);
        if (retQty <= 0) continue;
        const newQty = Number(newQtyByProduct.get(pid) || 0);
        if (newQty + 0.0001 < retQty) {
          throw new AppError(
            400,
            `لا يمكن تقليل كمية الصنف عن الكمية المرتجعة مسبقاً (${retQty})`,
            'BELOW_RETURNED_QUANTITY'
          );
        }
      }

      const beforeSnapshot = {
        date: inv.date,
        items: inv.items,
        subtotal: inv.subtotal,
        discountTotal: inv.discountTotal,
        grandTotal: inv.grandTotal,
        paidAmount: inv.paidAmount,
        remainingAmount: inv.remainingAmount,
        paymentType: inv.paymentType,
        notes: inv.notes || '',
      };

      let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
      const returnedToStockProductIds = [];
      if (inv.status === 'draft' && inv.type === 'sales') {
        await validateSalesAvailabilityPgTx(client, {
          requestedBaseByProd: aggregateRequestedBaseQtyByProduct(totals.items),
          targetWarehouseId: inv.warehouseId,
          mode: 'invoice',
          invoiceStatus: 'draft',
          excludeInvoiceId: inv.id,
          excludeOrderId: inv.linkedCustomerOrderId || null,
          allowNegative: allowNeg,
        });
      }
      if (inv.status === 'confirmed' && inv.type !== 'quote') {
        const oldBaseByProd = new Map();
        const newBaseByProd = new Map();
        const metaByProd = new Map();

        for (const oldItem of inv.items) {
          const baseQty = round3(oldItem.quantity * (oldItem.unitFactor || 1));
          oldBaseByProd.set(oldItem.productId, round3((oldBaseByProd.get(oldItem.productId) || 0) + baseQty));
          metaByProd.set(oldItem.productId, oldItem);
        }
        for (const newItem of totals.items) {
          const baseQty = round3(newItem.quantity * (newItem.unitFactor || 1));
          newBaseByProd.set(newItem.productId, round3((newBaseByProd.get(newItem.productId) || 0) + baseQty));
          metaByProd.set(newItem.productId, newItem);
        }

        const deltaOutByProd = new Map();
        for (const [pid, newBase] of newBaseByProd.entries()) {
          const oldBase = Number(oldBaseByProd.get(pid) || 0);
          const deltaOut = round3(newBase - oldBase);
          if (deltaOut > 0) {
            deltaOutByProd.set(pid, deltaOut);
          }
        }
        if (deltaOutByProd.size > 0 && inv.type === 'sales') {
          await validateSalesAvailabilityPgTx(client, {
            requestedBaseByProd: deltaOutByProd,
            targetWarehouseId: inv.warehouseId,
            mode: 'invoice',
            invoiceStatus: 'confirmed',
            excludeInvoiceId: inv.id,
            allowNegative: allowNeg,
          });
        }

        const whRes = await client.query(`SELECT name FROM warehouses WHERE id = $1 LIMIT 1`, [inv.warehouseId]);
        const warehouseName = whRes.rows[0]?.name || inv.warehouseName || '';
        const allPids = new Set([...oldBaseByProd.keys(), ...newBaseByProd.keys()]);

        for (const pid of allPids) {
          const oldBase = Number(oldBaseByProd.get(pid) || 0);
          const newBase = Number(newBaseByProd.get(pid) || 0);
          const deltaOut = round3(newBase - oldBase);
          const pRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [pid]);
          const prod = pRes.rows[0];
          if (!prod) {
            if (newBase > 0) throw new AppError(404, `الصنف غير موجود (${metaByProd.get(pid)?.productName || pid})`, 'PRODUCT_NOT_FOUND');
            continue;
          }
          if (deltaOut === 0) continue;
          if (deltaOut < 0) returnedToStockProductIds.push(prod.id);

          const stockMap = { ...(prod.stock_per_warehouse || {}) };
          const curQty = Number(stockMap[inv.warehouseId] || 0);
          const nextQty = round3(curQty - deltaOut);
          if (deltaOut > 0 && nextQty < 0 && !allowNeg) {
            throw new AppError(409, `الرصيد المتاح من (${prod.name}) لا يكفي للتعديل (المتاح: ${curQty}، المطلوب زيادة: ${deltaOut})`, 'INSUFFICIENT_STOCK');
          }
          stockMap[inv.warehouseId] = nextQty;
          await client.query(`UPDATE products SET stock_per_warehouse = $1, updated_at = $2 WHERE id = $3`, [JSON.stringify(stockMap), now, prod.id]);

          const mvId = generateServerId('SM');
          const refItem = metaByProd.get(pid);
          const editSaleActorCtx = await resolveActorIdentityPgTx(client, actor);
          await client.query(
            `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'sale_edit',$8,$9,1,$10,$11,$12,'sales',$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
            [
              mvId,
              mvId,
              updates.date || inv.date,
              prod.id,
              prod.name,
              inv.warehouseId,
              warehouseName,
              Math.abs(deltaOut),
              prod.base_unit || refItem?.unit || 'قطعة',
              Number(refItem?.purchasePriceAtTime || prod.purchase_price || 0),
              curQty,
              nextQty,
              inv.id,
              inv.invoiceNumber,
              `تعديل فاتورة مبيعات رقم ${inv.invoiceNumber} (${deltaOut > 0 ? 'خصم فرق ' : 'رد فرق '}${Math.abs(deltaOut)})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
              actor.fullName,
              actor.id || null,
              editSaleActorCtx.actorIdentityId || null,
              editSaleActorCtx.actorEmployeeId || null,
              editSaleActorCtx.actingRole || actor.role || null,
              now,
            ]
          );
        }

        const diff = round2(totals.grandTotal - inv.grandTotal);
        if (inv.customerId && diff !== 0) {
          const cRes = await client.query(`SELECT name, current_balance, credit_limit, allow_credit FROM customers WHERE id = $1 FOR UPDATE`, [inv.customerId]);
          if (cRes.rows[0]) {
            if (diff > 0) {
              assertCustomerCreditPolicy({
                customerName: cRes.rows[0].name || inv.customerName,
                allowCredit: cRes.rows[0].allow_credit !== false,
                creditLimit: cRes.rows[0].credit_limit,
                currentBalance: Number(cRes.rows[0].current_balance || 0),
                additionalDebt: diff,
              });
            }
            await client.query(`UPDATE customers SET current_balance = $1, updated_at = $2 WHERE id = $3`, [
              round2(Number(cRes.rows[0].current_balance || 0) + diff),
              now,
              inv.customerId,
            ]);
          }
        }
      }

      const afterSnapshot = {
        date: updates.date || inv.date,
        items: totals.items,
        subtotal: totals.subtotal,
        discountTotal: totals.discountTotal,
        grandTotal: totals.grandTotal,
        paidAmount: inv.paidAmount,
        remainingAmount: totals.remainingAmount,
        paymentType: totals.paymentType,
        notes: updates.notes !== undefined ? updates.notes : (inv.notes || ''),
      };
      const editEntry = {
        id: generateServerId('EDT'),
        editedAt: now,
        editedBy: actor.fullName,
        editedByUserId: actor.id,
        reason: cleanReason || undefined,
        before: beforeSnapshot,
        after: afterSnapshot,
      };
      const nextEditHistory = [...(Array.isArray(inv.editHistory) ? inv.editHistory : []), editEntry];

      await client.query(
        `UPDATE invoices SET date = $1, subtotal = $2, discount_total = $3, grand_total = $4, remaining_amount = $5, payment_type = $6, notes = $7, edited_by = $8, edited_at = $9, edit_history = $10, version = COALESCE(version, 1) + 1, updated_at = $9 WHERE id = $11`,
        [
          afterSnapshot.date,
          totals.subtotal,
          totals.discountTotal,
          totals.grandTotal,
          totals.remainingAmount,
          totals.paymentType,
          afterSnapshot.notes,
          actor.fullName,
          now,
          JSON.stringify(nextEditHistory),
          invoiceId,
        ]
      );
      await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [invoiceId]);
      const oldCostByProduct = new Map((inv.items || []).map((o) => [o.productId, Number(o.purchasePriceAtTime || 0)]));
      for (let idx = 0; idx < totals.items.length; idx++) {
        const it = totals.items[idx];
        const pMeta = (await client.query(`SELECT purchase_price, group_id, group_name, category_id, category, brand, class1, class2, color, size FROM products WHERE id = $1 LIMIT 1`, [it.productId])).rows[0];
        let resolvedCost = Number(it.purchasePriceAtTime || 0);
        if (repActor || resolvedCost <= 0) {
          const priorCost = oldCostByProduct.get(it.productId) || 0;
          if (priorCost > 0) {
            resolvedCost = priorCost;
          } else {
            resolvedCost = Number(pMeta?.purchase_price || 0);
          }
          it.purchasePriceAtTime = resolvedCost;
        }
        const snapGroupId = it.groupId || pMeta?.group_id || null;
        const snapGroupName = it.groupName || pMeta?.group_name || '';
        const snapCatId = it.categoryId || pMeta?.category_id || null;
        const snapCatName = it.categoryName || pMeta?.category || '';
        const existingSnapshot = it.productSnapshot && typeof it.productSnapshot === 'object' && !Array.isArray(it.productSnapshot)
          ? it.productSnapshot
          : null;
        it.productSnapshot = existingSnapshot || {
          brand: pMeta?.brand || '',
          class1: pMeta?.class1 || '',
          class2: pMeta?.class2 || '',
          color: pMeta?.color || '',
          size: pMeta?.size || '',
          flavor: pMeta?.class1 || '',
        };
        await client.query(
          `INSERT INTO invoice_items (id, invoice_id, product_id, product_name, barcode, group_id, group_name, category_id, category_name, unit, unit_factor, quantity, unit_price, purchase_price_at_time, discount, total, regular_unit_price, offer_discount, applied_offer_id, is_free_gift, gift_source_offer_id, product_snapshot)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
          [
            `${invoiceId}-ITM-${idx + 1}`,
            invoiceId,
            it.productId,
            it.productName,
            it.barcode,
            snapGroupId,
            snapGroupName,
            snapCatId,
            snapCatName,
            it.unit,
            it.unitFactor,
            it.quantity,
            it.unitPrice,
            it.purchasePriceAtTime,
            it.discount,
            it.total,
            it.regularUnitPrice ?? it.unitPrice,
            it.offerDiscount || 0,
            it.appliedOfferId || null,
            Boolean(it.isFreeGift),
            it.giftSourceOfferId || null,
            JSON.stringify({ brand: pMeta?.brand || '', class1: pMeta?.class1 || '', class2: pMeta?.class2 || '', color: pMeta?.color || '', size: pMeta?.size || '', flavor: pMeta?.class1 || '' }),
          ]
        );
      }

      if (returnedToStockProductIds.length > 0) {
        backInStockTransition = await evaluateBackInStockTransitionsPgTx(client, {
          productIds: returnedToStockProductIds,
          triggerSource: 'sales_invoice_edit',
          triggerDocId: inv.id,
          triggerDocNumber: inv.invoiceNumber,
          actor,
        });
      }
      if (inv.customerId && inv.status === 'confirmed') {
        await syncCustomerPriceHistoryCachePgTx(client, inv.customerId, now);
      }
      const updatedInv = await fetchFullInvoicePg(client, invoiceId);
      return { updatedInv, beforeSnapshot, afterSnapshot, backInStockTransition };
    }));

    emitBackInStockEvents(out.backInStockTransition, actor);
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تعديل فاتورة مبيعات (${out.updatedInv.invoiceNumber})`,
      module: 'المبيعات',
      recordId: invoiceId,
      oldValues: out.beforeSnapshot,
      newValues: out.afterSnapshot,
      notes: cleanReason || 'تعديل فاتورة مبيعات',
    });
    return repActor ? sanitizeInvoiceForRepresentative(out.updatedInv) : out.updatedInv;
  }

  const out = await withInventoryLock(editLockPids, () => withJsonTransaction(async (db) => {
    const inv = db.invoices.find((i) => i.id === invoiceId);
    if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
    if (inv.type === 'purchase') {
      throw new AppError(400, 'يرجى استخدام مسار تعديل فواتير المشتريات', 'WRONG_INVOICE_TYPE');
    }
    if (inv.status === 'cancelled') throw new AppError(409, 'لا يمكن تعديل فاتورة ملغاة', 'INVOICE_CANCELLED');
    if (
      !updates?.ignoreVersionCheck &&
      updates?.baseVersion !== undefined &&
      Number(inv.version || 1) !== Number(updates.baseVersion)
    ) {
      throw new AppError(
        409,
        `تم تعديل الفاتورة (${inv.invoiceNumber}) لإصدار أحدث (${inv.version}) على الخادم.`,
        'VERSION_CONFLICT',
        { serverSnapshot: inv }
      );
    }

    if (repActor && !isRepOwnerOfInvoice(inv, actor, repActor)) {
      throw new AppError(403, 'غير مصرح لك بتعديل فاتورة لمندوب آخر', 'FORBIDDEN_INVOICE_ACCESS');
    }

    const allowNeg = Boolean(db.settings?.allowNegativeStock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
    const totals = recomputeInvoiceTotals(
      {
        items: updates.items || inv.items,
        discountTotal: updates.discountTotal ?? inv.discountTotal,
        paidAmount: inv.paidAmount,
        taxTotal: inv.taxTotal || 0,
        appliedAdvanceAmount: inv.appliedAdvanceAmount || 0,
      },
      inv.items
    );
    assertGranularInvoiceEditPermissions(actor, inv, totals, updates, false);
    if (inv.type === 'sales' && inv.status === 'confirmed' && inv.customerId) {
      const minInfo = resolveEffectiveMinOrderJsonTx(db, inv.customerId);
      if (minInfo?.isEnabled !== false && minInfo?.applies === true && minInfo?.source === 'customer_override' && Number(minInfo.effectiveMinAmount || 0) > 0) {
        const netAfterManualDiscount = round2(Math.max(0, totals.subtotal - totals.discountTotal));
        const check = evaluateMinOrderCheck(netAfterManualDiscount, minInfo);
        if (!check.allowed) {
          throw new AppError(400, `لا يمكن تعديل الفاتورة: صافيها بعد الخصم (${check.currentOrderTotal} ج.م) أقل من الحد الأدنى للعميل (${check.minOrderAmount} ج.م).`, 'MIN_ORDER_NOT_MET', check);
        }
      }
    }
    const oldCostByProd = new Map((inv.items || []).map((o) => [o.productId, Number(o.purchasePriceAtTime || 0)]));
    for (const it of totals.items) {
      const prod = (db.products || []).find((p) => p.id === it.productId);
      if (prod) {
        if (!it.groupId && prod.groupId) it.groupId = prod.groupId;
        if (!it.groupName && prod.groupName) it.groupName = prod.groupName;
        if (!it.categoryId && prod.categoryId) it.categoryId = prod.categoryId;
        if (!it.categoryName && prod.category) it.categoryName = prod.category;
      }
      if (repActor || Number(it.purchasePriceAtTime || 0) <= 0) {
        const prior = oldCostByProd.get(it.productId) || 0;
        if (prior > 0) {
          it.purchasePriceAtTime = prior;
        } else {
          it.purchasePriceAtTime = Number(prod?.purchasePrice || 0);
        }
      }
    }

    if (totals.grandTotal < round2(Number(inv.paidAmount || 0)) - 0.01) {
      throw new AppError(
        400,
        `إجمالي الفاتورة المعدّل (${totals.grandTotal}) لا يمكن أن يكون أقل من المبلغ المدفوع مسبقاً (${inv.paidAmount})`,
        'GRAND_TOTAL_BELOW_PAID'
      );
    }

    const newQtyByProduct = new Map();
    for (const it of totals.items) {
      newQtyByProduct.set(it.productId, round3((newQtyByProduct.get(it.productId) || 0) + Number(it.quantity || 0)));
    }
    for (const [pid, retQtyRaw] of Object.entries(inv.returnedQuantityByItem || {})) {
      const retQty = round3(retQtyRaw);
      if (retQty <= 0) continue;
      const newQty = Number(newQtyByProduct.get(pid) || 0);
      if (newQty + 0.0001 < retQty) {
        throw new AppError(
          400,
          `لا يمكن تقليل كمية الصنف عن الكمية المرتجعة مسبقاً (${retQty})`,
          'BELOW_RETURNED_QUANTITY'
        );
      }
    }

    const beforeSnapshot = {
      date: inv.date,
      items: inv.items,
      subtotal: inv.subtotal,
      discountTotal: inv.discountTotal,
      grandTotal: inv.grandTotal,
      paidAmount: inv.paidAmount,
      remainingAmount: inv.remainingAmount,
      paymentType: inv.paymentType,
      notes: inv.notes || '',
    };

    let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
    const returnedToStockProductIds = [];
    if (inv.status === 'draft' && inv.type === 'sales') {
      validateSalesAvailabilityJsonTx(db, {
        requestedBaseByProd: aggregateRequestedBaseQtyByProduct(totals.items),
        targetWarehouseId: inv.warehouseId,
        mode: 'invoice',
        invoiceStatus: 'draft',
        excludeInvoiceId: inv.id,
        excludeOrderId: inv.linkedCustomerOrderId || null,
        allowNegative: allowNeg,
      });
    }
    if (inv.status === 'confirmed' && inv.type !== 'quote') {
      const oldBaseByProd = new Map();
      const newBaseByProd = new Map();
      const metaByProd = new Map();

      for (const oldItem of inv.items) {
        const baseQty = round3(oldItem.quantity * (oldItem.unitFactor || 1));
        oldBaseByProd.set(oldItem.productId, round3((oldBaseByProd.get(oldItem.productId) || 0) + baseQty));
        metaByProd.set(oldItem.productId, oldItem);
      }
      for (const newItem of totals.items) {
        const baseQty = round3(newItem.quantity * (newItem.unitFactor || 1));
        newBaseByProd.set(newItem.productId, round3((newBaseByProd.get(newItem.productId) || 0) + baseQty));
        metaByProd.set(newItem.productId, newItem);
      }

      const deltaOutByProd = new Map();
      for (const [pid, newBase] of newBaseByProd.entries()) {
        const oldBase = Number(oldBaseByProd.get(pid) || 0);
        const deltaOut = round3(newBase - oldBase);
        if (deltaOut > 0) {
          deltaOutByProd.set(pid, deltaOut);
        }
      }
      if (deltaOutByProd.size > 0 && inv.type === 'sales') {
        validateSalesAvailabilityJsonTx(db, {
          requestedBaseByProd: deltaOutByProd,
          targetWarehouseId: inv.warehouseId,
          mode: 'invoice',
          invoiceStatus: 'confirmed',
          excludeInvoiceId: inv.id,
          allowNegative: allowNeg,
        });
      }

      const whName = db.warehouses.find((w) => w.id === inv.warehouseId)?.name || inv.warehouseName || '';
      const allPids = new Set([...oldBaseByProd.keys(), ...newBaseByProd.keys()]);

      for (const pid of allPids) {
        const oldBase = Number(oldBaseByProd.get(pid) || 0);
        const newBase = Number(newBaseByProd.get(pid) || 0);
        const deltaOut = round3(newBase - oldBase);
        const prod = db.products.find((p) => p.id === pid);
        if (!prod) {
          if (newBase > 0) throw new AppError(404, `الصنف غير موجود (${metaByProd.get(pid)?.productName || pid})`, 'PRODUCT_NOT_FOUND');
          continue;
        }
        if (deltaOut === 0) continue;
        if (deltaOut < 0) returnedToStockProductIds.push(prod.id);

        const curQty = Number(prod.stockPerWarehouse?.[inv.warehouseId] || 0);
        const nextQty = round3(curQty - deltaOut);
        if (deltaOut > 0 && nextQty < 0 && !allowNeg) {
          throw new AppError(409, `الرصيد المتاح من (${prod.name}) لا يكفي للتعديل (المتاح: ${curQty}، المطلوب زيادة: ${deltaOut})`, 'INSUFFICIENT_STOCK');
        }
        prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [inv.warehouseId]: nextQty };

        const mvId = generateServerId('SM');
        const refItem = metaByProd.get(pid);
        const editSaleActorCtxJson = resolveActorIdentityJsonTx(db, actor);
        db.stockMovements.unshift({
          id: mvId,
          movementNumber: mvId,
          date: updates.date || inv.date,
          type: 'sale_edit',
          productId: prod.id,
          productName: prod.name,
          warehouseId: inv.warehouseId,
          warehouseName: whName,
          quantity: Math.abs(deltaOut),
          unit: prod.baseUnit || refItem?.unit || 'قطعة',
          unitFactor: 1,
          unitCost: Number(refItem?.purchasePriceAtTime || prod.purchasePrice || 0),
          balanceBefore: curQty,
          balanceAfter: nextQty,
          relatedDocType: 'sales',
          referenceId: inv.id,
          referenceNumber: inv.invoiceNumber,
          notes: `تعديل فاتورة مبيعات رقم ${inv.invoiceNumber} (${deltaOut > 0 ? 'خصم فرق ' : 'رد فرق '}${Math.abs(deltaOut)})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
          createdBy: actor.fullName,
          createdByUserId: actor.id,
          actorIdentityId: editSaleActorCtxJson.actorIdentityId || undefined,
          actorEmployeeId: editSaleActorCtxJson.actorEmployeeId || undefined,
          actingRole: editSaleActorCtxJson.actingRole || actor.role || undefined,
          createdAt: now,
        });
      }

      const diff = round2(totals.grandTotal - inv.grandTotal);
      if (inv.customerId && diff !== 0) {
        const cust = db.customers.find((c) => c.id === inv.customerId);
        if (cust) {
          if (diff > 0) {
            assertCustomerCreditPolicy({
              customerName: cust.name || inv.customerName,
              allowCredit: cust.allowCredit !== false,
              creditLimit: cust.creditLimit,
              currentBalance: Number(cust.currentBalance || 0),
              additionalDebt: diff,
            });
          }
          cust.currentBalance = round2(Number(cust.currentBalance || 0) + diff);
        }
      }
    }

    const afterSnapshot = {
      date: updates.date || inv.date,
      items: totals.items,
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      grandTotal: totals.grandTotal,
      paidAmount: inv.paidAmount,
      remainingAmount: totals.remainingAmount,
      paymentType: totals.paymentType,
      notes: updates.notes !== undefined ? updates.notes : (inv.notes || ''),
    };
    const editEntry = {
      id: generateServerId('EDT'),
      editedAt: now,
      editedBy: actor.fullName,
      editedByUserId: actor.id,
      reason: cleanReason || undefined,
      before: beforeSnapshot,
      after: afterSnapshot,
    };

    inv.date = afterSnapshot.date;
    inv.items = totals.items;
    inv.subtotal = totals.subtotal;
    inv.discountTotal = totals.discountTotal;
    inv.grandTotal = totals.grandTotal;
    inv.remainingAmount = totals.remainingAmount;
    inv.paymentType = totals.paymentType;
    inv.editedBy = actor.fullName;
    inv.editedAt = now;
    inv.editHistory = [...(Array.isArray(inv.editHistory) ? inv.editHistory : []), editEntry];
    inv.version = Number(inv.version || 1) + 1;
    inv.updatedAt = now;
    inv.notes = afterSnapshot.notes;
    if (returnedToStockProductIds.length > 0) {
      backInStockTransition = evaluateBackInStockTransitionsJsonTx(db, {
        productIds: returnedToStockProductIds,
        triggerSource: 'sales_invoice_edit',
        triggerDocId: inv.id,
        triggerDocNumber: inv.invoiceNumber,
        actor,
      });
    }
    if (inv.customerId && inv.status === 'confirmed') {
      syncCustomerPriceHistoryCacheJsonTx(db, inv.customerId);
    }
    return { updatedInv: inv, beforeSnapshot, afterSnapshot, backInStockTransition };
  }));

  emitBackInStockEvents(out.backInStockTransition, actor);
  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `تعديل فاتورة مبيعات (${out.updatedInv.invoiceNumber})`,
    module: 'المبيعات',
    recordId: invoiceId,
    oldValues: out.beforeSnapshot,
    newValues: out.afterSnapshot,
    notes: cleanReason || 'تعديل فاتورة مبيعات',
  });
  return repActor ? sanitizeInvoiceForRepresentative(out.updatedInv) : out.updatedInv;
}

export async function editPurchaseInvoice(invoiceId, updates, actor) {
  const canFullPurchaseEdit =
    actor?.role === 'admin' ||
    (Boolean(actor?.permissions?.canManagePurchases) &&
      (Boolean(actor?.permissions?.canEdit) || hasAnyGranularInvoiceEdit(actor, true))) ||
    hasAnyGranularInvoiceEdit(actor, true);
  const canRepDraftEdit =
    (actor?.role === 'representative' || Boolean(actor?.permissions?.canCreatePurchase)) &&
    (Boolean(actor?.permissions?.canEdit) || hasAnyGranularInvoiceEdit(actor, true));
  if (!canFullPurchaseEdit && !canRepDraftEdit) {
    throw new AppError(403, 'ليس لديك صلاحية تعديل فواتير المشتريات', 'FORBIDDEN_PERMISSION');
  }
  const repActor = actor?.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor?.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }
  const now = nowIso();
  const cleanReason = String(updates?.reason || '').trim();

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      const inv = await fetchFullInvoicePg(client, invoiceId);
      if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
      if (inv.type !== 'purchase') {
        throw new AppError(400, 'هذه الفاتورة ليست فاتورة مشتريات', 'NOT_PURCHASE_INVOICE');
      }
      if (!canFullPurchaseEdit) {
        if (repActor && !isRepOwnerOfInvoice(inv, actor, repActor)) {
          throw new AppError(403, 'غير مصرح لك بتعديل فاتورة شراء لا تخصك', 'FORBIDDEN_INVOICE_ACCESS');
        }
        if (inv.status !== 'draft' || !['draft', 'rejected'].includes(inv.dispatchStatus)) {
          throw new AppError(
            409,
            'لا يمكن تعديل فاتورة الشراء بعد استلامها أو اعتمادها من الإدارة',
            'CANNOT_EDIT_AFTER_RECEIPT'
          );
        }
      }
      if (inv.status === 'cancelled') throw new AppError(409, 'لا يمكن تعديل فاتورة مشتريات ملغاة', 'INVOICE_CANCELLED');
      if (
        !updates?.ignoreVersionCheck &&
        updates?.baseVersion !== undefined &&
        Number(inv.version || 1) !== Number(updates.baseVersion)
      ) {
        throw new AppError(
          409,
          `تم تعديل فاتورة المشتريات (${inv.invoiceNumber}) لإصدار أحدث (${inv.version}) على الخادم.`,
          'VERSION_CONFLICT',
          { serverSnapshot: inv }
        );
      }

      const nextWarehouseId = updates.warehouseId !== undefined ? (updates.warehouseId || inv.warehouseId) : inv.warehouseId;
      const nextSupplierId = updates.supplierId !== undefined ? (updates.supplierId || null) : inv.supplierId;
      const hasReturns = Object.values(inv.returnedQuantityByItem || {}).some((q) => round3(q) > 0);
      if (hasReturns && (nextWarehouseId !== inv.warehouseId || (nextSupplierId || null) !== (inv.supplierId || null))) {
        throw new AppError(
          409,
          'لا يمكن تغيير المورد أو المستودع لفاتورة مشتريات مسجل عليها مرتجعات سابقة',
          'CANNOT_CHANGE_PARTY_OR_WAREHOUSE_AFTER_RETURN'
        );
      }

      const whNewRes = await client.query(`SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1`, [nextWarehouseId]);
      if (!whNewRes.rows[0]) throw new AppError(404, 'المستودع غير موجود', 'WAREHOUSE_NOT_FOUND');
      const nextWarehouseName = whNewRes.rows[0].name;

      let nextSupplierName = inv.supplierName || '';
      if (nextSupplierId) {
        const sNewRes = await client.query(`SELECT id, name FROM suppliers WHERE id = $1 FOR UPDATE`, [nextSupplierId]);
        if (!sNewRes.rows[0]) throw new AppError(404, 'المورد غير موجود', 'SUPPLIER_NOT_FOUND');
        nextSupplierName = sNewRes.rows[0].name;
      } else {
        nextSupplierName = 'مورد نقدي';
      }

      const stRes = await client.query(`SELECT allow_negative_stock FROM system_settings LIMIT 1`);
      const allowNeg = Boolean(stRes.rows[0]?.allow_negative_stock) && Boolean(actor?.permissions?.canAllowNegativeInventory);

      const resolvedItemsRaw = updates.items
        ? await resolvePurchaseItemsWithInlineProductsPgTx(client, updates.items, now)
        : inv.items;

      const nextDraftPaidAmount = inv.status === 'draft' && updates.paidAmount !== undefined
        ? round2(Math.max(0, Number(updates.paidAmount || 0)))
        : round2(Number(inv.paidAmount || 0));

      const totals = recomputeInvoiceTotals(
        {
          items: resolvedItemsRaw,
          discountTotal: updates.discountTotal ?? inv.discountTotal,
          paidAmount: nextDraftPaidAmount,
          taxTotal: inv.taxTotal || 0,
          appliedAdvanceAmount: 0,
        },
        inv.items
      );
      assertGranularInvoiceEditPermissions(actor, inv, totals, updates, true);

      if (totals.grandTotal < nextDraftPaidAmount - 0.01) {
        throw new AppError(
          400,
          `إجمالي فاتورة المشتريات المعدّل (${totals.grandTotal}) لا يمكن أن يكون أقل من المبلغ المدفوع (${nextDraftPaidAmount})`,
          'GRAND_TOTAL_BELOW_PAID'
        );
      }

      const origFactorByProduct = new Map();
      for (const origIt of inv.items || []) {
        if (!origFactorByProduct.has(origIt.productId)) {
          origFactorByProduct.set(origIt.productId, Math.max(0.001, Number(origIt.unitFactor || 1)));
        }
      }
      const newBaseByProduct = new Map();
      const newFactorByProduct = new Map();
      for (const it of totals.items) {
        const uf = Math.max(0.001, Number(it.unitFactor || 1));
        newBaseByProduct.set(it.productId, round3((newBaseByProduct.get(it.productId) || 0) + Number(it.quantity || 0) * uf));
        if (!newFactorByProduct.has(it.productId)) newFactorByProduct.set(it.productId, uf);
      }
      const nextReturnedMap = { ...(inv.returnedQuantityByItem || {}) };
      for (const [pid, retQtyRaw] of Object.entries(inv.returnedQuantityByItem || {})) {
        const retQty = round3(retQtyRaw);
        if (retQty <= 0) continue;
        const origFactor = origFactorByProduct.get(pid) || 1;
        const retBase = round3(retQty * origFactor);
        const newBase = Number(newBaseByProduct.get(pid) || 0);
        if (newBase + 0.0001 < retBase) {
          throw new AppError(
            400,
            `لا يمكن تقليل كمية الصنف عن الكمية المرتجعة مسبقاً (${retQty})`,
            'BELOW_RETURNED_QUANTITY'
          );
        }
        const newFactor = newFactorByProduct.get(pid) || origFactor;
        if (Math.abs(newFactor - origFactor) > 0.0001) {
          nextReturnedMap[pid] = round3(retBase / newFactor);
        }
      }

      const beforeSnapshot = {
        date: inv.date,
        supplierId: inv.supplierId,
        supplierName: inv.supplierName,
        warehouseId: inv.warehouseId,
        warehouseName: inv.warehouseName,
        items: inv.items,
        subtotal: inv.subtotal,
        discountTotal: inv.discountTotal,
        grandTotal: inv.grandTotal,
        paidAmount: inv.paidAmount,
        remainingAmount: inv.remainingAmount,
        paymentType: inv.paymentType,
        notes: inv.notes || '',
      };

      let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
      const increasedProductIds = [];
      if (inv.status === 'confirmed') {
        const oldBaseByProd = new Map();
        const newBaseByProd = new Map();
        const metaByProd = new Map();

        for (const oldItem of inv.items) {
          const baseQty = round3(oldItem.quantity * (oldItem.unitFactor || 1));
          oldBaseByProd.set(oldItem.productId, round3((oldBaseByProd.get(oldItem.productId) || 0) + baseQty));
          metaByProd.set(oldItem.productId, oldItem);
        }
        for (const newItem of totals.items) {
          const baseQty = round3(newItem.quantity * (newItem.unitFactor || 1));
          newBaseByProd.set(newItem.productId, round3((newBaseByProd.get(newItem.productId) || 0) + baseQty));
          metaByProd.set(newItem.productId, newItem);
        }

        const whOldRes = await client.query(`SELECT name FROM warehouses WHERE id = $1 LIMIT 1`, [inv.warehouseId]);
        const oldWarehouseName = whOldRes.rows[0]?.name || inv.warehouseName || '';
        const allPids = new Set([...oldBaseByProd.keys(), ...newBaseByProd.keys()]);
        const sameWarehouse = nextWarehouseId === inv.warehouseId;

        for (const pid of allPids) {
          const oldBase = Number(oldBaseByProd.get(pid) || 0);
          const newBase = Number(newBaseByProd.get(pid) || 0);
          const pRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [pid]);
          const prod = pRes.rows[0];
          if (!prod) {
            if (newBase > 0) throw new AppError(404, `الصنف غير موجود (${metaByProd.get(pid)?.productName || pid})`, 'PRODUCT_NOT_FOUND');
            continue;
          }

          const stockMap = { ...(prod.stock_per_warehouse || {}) };
          const refItem = metaByProd.get(pid);
          const newCostPrice = newBase > 0 && Number(refItem?.unitPrice || 0) > 0
            ? round2(Number(refItem.unitPrice) / Math.max(0.001, Number(refItem.unitFactor || 1)))
            : Number(prod.purchase_price || 0);

          if (sameWarehouse) {
            const deltaIn = round3(newBase - oldBase);
            if (deltaIn > 0) increasedProductIds.push(prod.id);
            if (deltaIn !== 0) {
              const curQty = Number(stockMap[inv.warehouseId] || 0);
              const nextQty = round3(curQty + deltaIn);
              if (nextQty < 0 && !allowNeg) {
                throw new AppError(
                  409,
                  `لا يمكن تخفيض كمية (${prod.name}) لأن الرصيد المتاح بالمخزن (${curQty}) لا يكفي لصرف الفرق (${Math.abs(deltaIn)})`,
                  'INSUFFICIENT_STOCK'
                );
              }
              stockMap[inv.warehouseId] = nextQty;
              await client.query(`UPDATE products SET stock_per_warehouse = $1, purchase_price = $2, updated_at = $3 WHERE id = $4`, [
                JSON.stringify(stockMap),
                newCostPrice,
                now,
                prod.id,
              ]);

              const mvId = generateServerId('SM');
              const editPurActorCtx = await resolveActorIdentityPgTx(client, actor);
              await client.query(
                `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,'purchase_edit',$8,$9,1,$10,$11,$12,'purchase',$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
                [
                  mvId,
                  mvId,
                  updates.date || inv.date,
                  prod.id,
                  prod.name,
                  inv.warehouseId,
                  oldWarehouseName,
                  Math.abs(deltaIn),
                  prod.base_unit || refItem?.unit || 'قطعة',
                  newCostPrice,
                  curQty,
                  nextQty,
                  inv.id,
                  inv.invoiceNumber,
                  `تعديل فاتورة مشتريات رقم ${inv.invoiceNumber} (${deltaIn > 0 ? 'إضافة فرق ' : 'خصم فرق '}${Math.abs(deltaIn)})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
                  actor.fullName,
                  actor.id || null,
                  editPurActorCtx.actorIdentityId || null,
                  editPurActorCtx.actorEmployeeId || null,
                  editPurActorCtx.actingRole || actor.role || null,
                  now,
                ]
              );
            } else if (newCostPrice !== Number(prod.purchase_price || 0)) {
              await client.query(`UPDATE products SET purchase_price = $1, updated_at = $2 WHERE id = $3`, [newCostPrice, now, prod.id]);
            }
          } else {
            const editPurActorCtx = await resolveActorIdentityPgTx(client, actor);
            if (oldBase > 0) {
              const curOldQty = Number(stockMap[inv.warehouseId] || 0);
              const nextOldQty = round3(curOldQty - oldBase);
              if (nextOldQty < 0 && !allowNeg) {
                throw new AppError(
                  409,
                  `لا يمكن نقل فاتورة المشتريات من (${oldWarehouseName}) لأن رصيد (${prod.name}) المتاح (${curOldQty}) أقل من كمية الفاتورة (${oldBase})`,
                  'INSUFFICIENT_STOCK'
                );
              }
              stockMap[inv.warehouseId] = nextOldQty;
              const mvOutId = generateServerId('SM');
              await client.query(
                `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,'purchase_edit',$8,$9,1,$10,$11,$12,'purchase',$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
                [
                  mvOutId,
                  mvOutId,
                  updates.date || inv.date,
                  prod.id,
                  prod.name,
                  inv.warehouseId,
                  oldWarehouseName,
                  oldBase,
                  prod.base_unit || refItem?.unit || 'قطعة',
                  newCostPrice,
                  curOldQty,
                  nextOldQty,
                  inv.id,
                  inv.invoiceNumber,
                  `نقل مخزون فاتورة مشتريات رقم ${inv.invoiceNumber} من (${oldWarehouseName}) إلى (${nextWarehouseName})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
                  actor.fullName,
                  actor.id || null,
                  editPurActorCtx.actorIdentityId || null,
                  editPurActorCtx.actorEmployeeId || null,
                  editPurActorCtx.actingRole || actor.role || null,
                  now,
                ]
              );
            }
            if (newBase > 0) {
              increasedProductIds.push(prod.id);
              const curNewQty = Number(stockMap[nextWarehouseId] || 0);
              const nextNewQty = round3(curNewQty + newBase);
              stockMap[nextWarehouseId] = nextNewQty;
              const mvInId = generateServerId('SM');
              await client.query(
                `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,'purchase_edit',$8,$9,1,$10,$11,$12,'purchase',$13,$14,$15,$16,$17,$18,$19,$20,$21)`,
                [
                  mvInId,
                  mvInId,
                  updates.date || inv.date,
                  prod.id,
                  prod.name,
                  nextWarehouseId,
                  nextWarehouseName,
                  newBase,
                  prod.base_unit || refItem?.unit || 'قطعة',
                  newCostPrice,
                  curNewQty,
                  nextNewQty,
                  inv.id,
                  inv.invoiceNumber,
                  `إضافة مخزون فاتورة مشتريات معدلة رقم ${inv.invoiceNumber} إلى (${nextWarehouseName})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
                  actor.fullName,
                  actor.id || null,
                  editPurActorCtx.actorIdentityId || null,
                  editPurActorCtx.actorEmployeeId || null,
                  editPurActorCtx.actingRole || actor.role || null,
                  now,
                ]
              );
            }
            await client.query(`UPDATE products SET stock_per_warehouse = $1, purchase_price = $2, updated_at = $3 WHERE id = $4`, [
              JSON.stringify(stockMap),
              newCostPrice,
              now,
              prod.id,
            ]);
          }
        }

        const oldRem = round2(Number(inv.remainingAmount || 0));
        const newRem = round2(Number(totals.remainingAmount || 0));
        if ((inv.supplierId || null) === (nextSupplierId || null)) {
          const diffRem = round2(newRem - oldRem);
          if (nextSupplierId && diffRem !== 0) {
            const sRes = await client.query(`SELECT current_balance FROM suppliers WHERE id = $1 FOR UPDATE`, [nextSupplierId]);
            if (sRes.rows[0]) {
              await client.query(`UPDATE suppliers SET current_balance = $1 WHERE id = $2`, [
                round2(Number(sRes.rows[0].current_balance || 0) + diffRem),
                nextSupplierId,
              ]);
            }
          }
        } else {
          if (inv.supplierId && oldRem !== 0) {
            const oldSRes = await client.query(`SELECT current_balance FROM suppliers WHERE id = $1 FOR UPDATE`, [inv.supplierId]);
            if (oldSRes.rows[0]) {
              await client.query(`UPDATE suppliers SET current_balance = $1 WHERE id = $2`, [
                round2(Number(oldSRes.rows[0].current_balance || 0) - oldRem),
                inv.supplierId,
              ]);
            }
          }
          if (nextSupplierId && newRem !== 0) {
            const newSRes = await client.query(`SELECT current_balance FROM suppliers WHERE id = $1 FOR UPDATE`, [nextSupplierId]);
            if (newSRes.rows[0]) {
              await client.query(`UPDATE suppliers SET current_balance = $1 WHERE id = $2`, [
                round2(Number(newSRes.rows[0].current_balance || 0) + newRem),
                nextSupplierId,
              ]);
            }
          }
        }
      }

      const itemsWithCost = totals.items.map((it) => ({
        ...it,
        purchasePriceAtTime: round2(Number(it.unitPrice || 0) / Math.max(0.001, Number(it.unitFactor || 1))),
      }));

      const afterSnapshot = {
        date: updates.date || inv.date,
        supplierId: nextSupplierId,
        supplierName: nextSupplierName,
        warehouseId: nextWarehouseId,
        warehouseName: nextWarehouseName,
        items: itemsWithCost,
        subtotal: totals.subtotal,
        discountTotal: totals.discountTotal,
        grandTotal: totals.grandTotal,
        paidAmount: totals.paidAmount,
        remainingAmount: totals.remainingAmount,
        paymentType: totals.paymentType,
        notes: updates.notes !== undefined ? updates.notes : (inv.notes || ''),
      };
      const editEntry = {
        id: generateServerId('EDT'),
        editedAt: now,
        editedBy: actor.fullName,
        editedByUserId: actor.id,
        reason: cleanReason || undefined,
        before: beforeSnapshot,
        after: afterSnapshot,
      };
      const nextEditHistory = [...(Array.isArray(inv.editHistory) ? inv.editHistory : []), editEntry];

      await client.query(
        `UPDATE invoices SET date = $1, supplier_id = $2, supplier_name = $3, warehouse_id = $4, warehouse_name = $5, subtotal = $6, discount_total = $7, grand_total = $8, paid_amount = $9, remaining_amount = $10, payment_type = $11, notes = $12, edited_by = $13, edited_at = $14, edit_history = $15, returned_quantity_by_item = $16, version = COALESCE(version, 1) + 1, updated_at = $14 WHERE id = $17`,
        [
          afterSnapshot.date,
          nextSupplierId,
          nextSupplierName,
          nextWarehouseId,
          nextWarehouseName,
          totals.subtotal,
          totals.discountTotal,
          totals.grandTotal,
          totals.paidAmount,
          totals.remainingAmount,
          totals.paymentType,
          afterSnapshot.notes,
          actor.fullName,
          now,
          JSON.stringify(nextEditHistory),
          JSON.stringify(nextReturnedMap),
          invoiceId,
        ]
      );
      await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [invoiceId]);
      for (let idx = 0; idx < itemsWithCost.length; idx++) {
        const it = itemsWithCost[idx];
        const pMeta = (await client.query(`SELECT group_id, group_name, category_id, category, brand, class1, class2, color, size FROM products WHERE id = $1 LIMIT 1`, [it.productId])).rows[0];
        const snapGroupId = it.groupId || pMeta?.group_id || null;
        const snapGroupName = it.groupName || pMeta?.group_name || '';
        const snapCatId = it.categoryId || pMeta?.category_id || null;
        const snapCatName = it.categoryName || pMeta?.category || '';
        await client.query(
          `INSERT INTO invoice_items (id, invoice_id, product_id, product_name, barcode, group_id, group_name, category_id, category_name, unit, unit_factor, quantity, unit_price, purchase_price_at_time, discount, total)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
          [`${invoiceId}-ITM-${idx + 1}`, invoiceId, it.productId, it.productName, it.barcode, snapGroupId, snapGroupName, snapCatId, snapCatName, it.unit, it.unitFactor, it.quantity, it.unitPrice, it.purchasePriceAtTime, it.discount, it.total]
        );
      }

      if (increasedProductIds.length > 0) {
        backInStockTransition = await evaluateBackInStockTransitionsPgTx(client, {
          productIds: increasedProductIds,
          triggerSource: 'purchase_invoice_edit',
          triggerDocId: inv.id,
          triggerDocNumber: inv.invoiceNumber,
          actor,
        });
      }

      const updatedInv = await fetchFullInvoicePg(client, invoiceId);
      return { updatedInv, beforeSnapshot, afterSnapshot, backInStockTransition };
    });

    emitBackInStockEvents(out.backInStockTransition, actor);
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تعديل فاتورة مشتريات (${out.updatedInv.invoiceNumber})`,
      module: 'المشتريات',
      recordId: invoiceId,
      oldValues: out.beforeSnapshot,
      newValues: out.afterSnapshot,
      notes: cleanReason || 'تعديل فاتورة مشتريات',
    });
    return out.updatedInv;
  }

  const out = await withJsonTransaction(async (db) => {
    const inv = db.invoices.find((i) => i.id === invoiceId);
    if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
    if (inv.type !== 'purchase') {
      throw new AppError(400, 'هذه الفاتورة ليست فاتورة مشتريات', 'NOT_PURCHASE_INVOICE');
    }
    if (!canFullPurchaseEdit) {
      if (repActor && !isRepOwnerOfInvoice(inv, actor, repActor)) {
        throw new AppError(403, 'غير مصرح لك بتعديل فاتورة شراء لا تخصك', 'FORBIDDEN_INVOICE_ACCESS');
      }
      if (inv.status !== 'draft' || !['draft', 'rejected'].includes(inv.dispatchStatus)) {
        throw new AppError(
          409,
          'لا يمكن تعديل فاتورة الشراء بعد استلامها أو اعتمادها من الإدارة',
          'CANNOT_EDIT_AFTER_RECEIPT'
        );
      }
    }
    if (inv.status === 'cancelled') throw new AppError(409, 'لا يمكن تعديل فاتورة مشتريات ملغاة', 'INVOICE_CANCELLED');
    if (
      !updates?.ignoreVersionCheck &&
      updates?.baseVersion !== undefined &&
      Number(inv.version || 1) !== Number(updates.baseVersion)
    ) {
      throw new AppError(
        409,
        `تم تعديل فاتورة المشتريات (${inv.invoiceNumber}) لإصدار أحدث (${inv.version}) على الخادم.`,
        'VERSION_CONFLICT',
        { serverSnapshot: inv }
      );
    }

    const nextWarehouseId = updates.warehouseId !== undefined ? (updates.warehouseId || inv.warehouseId) : inv.warehouseId;
    const nextSupplierId = updates.supplierId !== undefined ? (updates.supplierId || undefined) : inv.supplierId;
    const hasReturns = Object.values(inv.returnedQuantityByItem || {}).some((q) => round3(q) > 0);
    if (hasReturns && (nextWarehouseId !== inv.warehouseId || (nextSupplierId || null) !== (inv.supplierId || null))) {
      throw new AppError(
        409,
        'لا يمكن تغيير المورد أو المستودع لفاتورة مشتريات مسجل عليها مرتجعات سابقة',
        'CANNOT_CHANGE_PARTY_OR_WAREHOUSE_AFTER_RETURN'
      );
    }

    const whNew = db.warehouses.find((w) => w.id === nextWarehouseId);
    if (!whNew) throw new AppError(404, 'المستودع غير موجود', 'WAREHOUSE_NOT_FOUND');
    const nextWarehouseName = whNew.name;

    let nextSupplierName = inv.supplierName || '';
    if (nextSupplierId) {
      const sNew = db.suppliers.find((s) => s.id === nextSupplierId);
      if (!sNew) throw new AppError(404, 'المورد غير موجود', 'SUPPLIER_NOT_FOUND');
      nextSupplierName = sNew.name;
    } else {
      nextSupplierName = 'مورد نقدي';
    }

    const allowNeg = Boolean(db.settings?.allowNegativeStock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
    const resolvedItemsRaw = updates.items
      ? resolvePurchaseItemsWithInlineProductsJsonTx(db, updates.items, now)
      : inv.items;

    const nextDraftPaidAmount = inv.status === 'draft' && updates.paidAmount !== undefined
      ? round2(Math.max(0, Number(updates.paidAmount || 0)))
      : round2(Number(inv.paidAmount || 0));

    const totals = recomputeInvoiceTotals(
      {
        items: resolvedItemsRaw,
        discountTotal: updates.discountTotal ?? inv.discountTotal,
        paidAmount: nextDraftPaidAmount,
        taxTotal: inv.taxTotal || 0,
        appliedAdvanceAmount: 0,
      },
      inv.items
    );
    assertGranularInvoiceEditPermissions(actor, inv, totals, updates, true);

    if (totals.grandTotal < nextDraftPaidAmount - 0.01) {
      throw new AppError(
        400,
        `إجمالي فاتورة المشتريات المعدّل (${totals.grandTotal}) لا يمكن أن يكون أقل من المبلغ المدفوع (${nextDraftPaidAmount})`,
        'GRAND_TOTAL_BELOW_PAID'
      );
    }

    const origFactorByProduct = new Map();
    for (const origIt of inv.items || []) {
      if (!origFactorByProduct.has(origIt.productId)) {
        origFactorByProduct.set(origIt.productId, Math.max(0.001, Number(origIt.unitFactor || 1)));
      }
    }
    const newBaseByProduct = new Map();
    const newFactorByProduct = new Map();
    for (const it of totals.items) {
      const uf = Math.max(0.001, Number(it.unitFactor || 1));
      newBaseByProduct.set(it.productId, round3((newBaseByProduct.get(it.productId) || 0) + Number(it.quantity || 0) * uf));
      if (!newFactorByProduct.has(it.productId)) newFactorByProduct.set(it.productId, uf);
    }
    const nextReturnedMap = { ...(inv.returnedQuantityByItem || {}) };
    for (const [pid, retQtyRaw] of Object.entries(inv.returnedQuantityByItem || {})) {
      const retQty = round3(retQtyRaw);
      if (retQty <= 0) continue;
      const origFactor = origFactorByProduct.get(pid) || 1;
      const retBase = round3(retQty * origFactor);
      const newBase = Number(newBaseByProduct.get(pid) || 0);
      if (newBase + 0.0001 < retBase) {
        throw new AppError(
          400,
          `لا يمكن تقليل كمية الصنف عن الكمية المرتجعة مسبقاً (${retQty})`,
          'BELOW_RETURNED_QUANTITY'
        );
      }
      const newFactor = newFactorByProduct.get(pid) || origFactor;
      if (Math.abs(newFactor - origFactor) > 0.0001) {
        nextReturnedMap[pid] = round3(retBase / newFactor);
      }
    }

    const beforeSnapshot = {
      date: inv.date,
      supplierId: inv.supplierId,
      supplierName: inv.supplierName,
      warehouseId: inv.warehouseId,
      warehouseName: inv.warehouseName,
      items: inv.items,
      subtotal: inv.subtotal,
      discountTotal: inv.discountTotal,
      grandTotal: inv.grandTotal,
      paidAmount: inv.paidAmount,
      remainingAmount: inv.remainingAmount,
      paymentType: inv.paymentType,
      notes: inv.notes || '',
    };

    let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
    const increasedProductIds = [];
    if (inv.status === 'confirmed') {
      const oldBaseByProd = new Map();
      const newBaseByProd = new Map();
      const metaByProd = new Map();

      for (const oldItem of inv.items) {
        const baseQty = round3(oldItem.quantity * (oldItem.unitFactor || 1));
        oldBaseByProd.set(oldItem.productId, round3((oldBaseByProd.get(oldItem.productId) || 0) + baseQty));
        metaByProd.set(oldItem.productId, oldItem);
      }
      for (const newItem of totals.items) {
        const baseQty = round3(newItem.quantity * (newItem.unitFactor || 1));
        newBaseByProd.set(newItem.productId, round3((newBaseByProd.get(newItem.productId) || 0) + baseQty));
        metaByProd.set(newItem.productId, newItem);
      }

      const oldWarehouseName = db.warehouses.find((w) => w.id === inv.warehouseId)?.name || inv.warehouseName || '';
      const allPids = new Set([...oldBaseByProd.keys(), ...newBaseByProd.keys()]);
      const sameWarehouse = nextWarehouseId === inv.warehouseId;

      for (const pid of allPids) {
        const oldBase = Number(oldBaseByProd.get(pid) || 0);
        const newBase = Number(newBaseByProd.get(pid) || 0);
        const prod = db.products.find((p) => p.id === pid);
        if (!prod) {
          if (newBase > 0) throw new AppError(404, `الصنف غير موجود (${metaByProd.get(pid)?.productName || pid})`, 'PRODUCT_NOT_FOUND');
          continue;
        }

        const refItem = metaByProd.get(pid);
        const newCostPrice = newBase > 0 && Number(refItem?.unitPrice || 0) > 0
          ? round2(Number(refItem.unitPrice) / Math.max(0.001, Number(refItem.unitFactor || 1)))
          : Number(prod.purchasePrice || 0);

        const editPurActorCtxJson = resolveActorIdentityJsonTx(db, actor);
        if (sameWarehouse) {
          const deltaIn = round3(newBase - oldBase);
          if (deltaIn > 0) increasedProductIds.push(prod.id);
          if (deltaIn !== 0) {
            const curQty = Number(prod.stockPerWarehouse?.[inv.warehouseId] || 0);
            const nextQty = round3(curQty + deltaIn);
            if (nextQty < 0 && !allowNeg) {
              throw new AppError(
                409,
                `لا يمكن تخفيض كمية (${prod.name}) لأن الرصيد المتاح بالمخزن (${curQty}) لا يكفي لصرف الفرق (${Math.abs(deltaIn)})`,
                'INSUFFICIENT_STOCK'
              );
            }
            prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [inv.warehouseId]: nextQty };
            prod.purchasePrice = newCostPrice;
            const mvId = generateServerId('SM');
            db.stockMovements.unshift({
              id: mvId,
              movementNumber: mvId,
              date: updates.date || inv.date,
              type: 'purchase_edit',
              productId: prod.id,
              productName: prod.name,
              warehouseId: inv.warehouseId,
              warehouseName: oldWarehouseName,
              quantity: Math.abs(deltaIn),
              unit: prod.baseUnit || refItem?.unit || 'قطعة',
              unitFactor: 1,
              unitCost: newCostPrice,
              balanceBefore: curQty,
              balanceAfter: nextQty,
              relatedDocType: 'purchase',
              referenceId: inv.id,
              referenceNumber: inv.invoiceNumber,
              notes: `تعديل فاتورة مشتريات رقم ${inv.invoiceNumber} (${deltaIn > 0 ? 'إضافة فرق ' : 'خصم فرق '}${Math.abs(deltaIn)})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
              createdBy: actor.fullName,
              createdByUserId: actor.id,
              actorIdentityId: editPurActorCtxJson.actorIdentityId || undefined,
              actorEmployeeId: editPurActorCtxJson.actorEmployeeId || undefined,
              actingRole: editPurActorCtxJson.actingRole || actor.role || undefined,
              createdAt: now,
            });
          } else {
            prod.purchasePrice = newCostPrice;
          }
        } else {
          if (oldBase > 0) {
            const curOldQty = Number(prod.stockPerWarehouse?.[inv.warehouseId] || 0);
            const nextOldQty = round3(curOldQty - oldBase);
            if (nextOldQty < 0 && !allowNeg) {
              throw new AppError(
                409,
                `لا يمكن نقل فاتورة المشتريات من (${oldWarehouseName}) لأن رصيد (${prod.name}) المتاح (${curOldQty}) أقل من كمية الفاتورة (${oldBase})`,
                'INSUFFICIENT_STOCK'
              );
            }
            prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [inv.warehouseId]: nextOldQty };
            const mvOutId = generateServerId('SM');
            db.stockMovements.unshift({
              id: mvOutId,
              movementNumber: mvOutId,
              date: updates.date || inv.date,
              type: 'purchase_edit',
              productId: prod.id,
              productName: prod.name,
              warehouseId: inv.warehouseId,
              warehouseName: oldWarehouseName,
              quantity: oldBase,
              unit: prod.baseUnit || refItem?.unit || 'قطعة',
              unitFactor: 1,
              unitCost: newCostPrice,
              balanceBefore: curOldQty,
              balanceAfter: nextOldQty,
              relatedDocType: 'purchase',
              referenceId: inv.id,
              referenceNumber: inv.invoiceNumber,
              notes: `نقل مخزون فاتورة مشتريات رقم ${inv.invoiceNumber} من (${oldWarehouseName}) إلى (${nextWarehouseName})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
              createdBy: actor.fullName,
              createdByUserId: actor.id,
              actorIdentityId: editPurActorCtxJson.actorIdentityId || undefined,
              actorEmployeeId: editPurActorCtxJson.actorEmployeeId || undefined,
              actingRole: editPurActorCtxJson.actingRole || actor.role || undefined,
              createdAt: now,
            });
          }
          if (newBase > 0) {
            increasedProductIds.push(prod.id);
            const curNewQty = Number(prod.stockPerWarehouse?.[nextWarehouseId] || 0);
            const nextNewQty = round3(curNewQty + newBase);
            prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [nextWarehouseId]: nextNewQty };
            const mvInId = generateServerId('SM');
            db.stockMovements.unshift({
              id: mvInId,
              movementNumber: mvInId,
              date: updates.date || inv.date,
              type: 'purchase_edit',
              productId: prod.id,
              productName: prod.name,
              warehouseId: nextWarehouseId,
              warehouseName: nextWarehouseName,
              quantity: newBase,
              unit: prod.baseUnit || refItem?.unit || 'قطعة',
              unitFactor: 1,
              unitCost: newCostPrice,
              balanceBefore: curNewQty,
              balanceAfter: nextNewQty,
              relatedDocType: 'purchase',
              referenceId: inv.id,
              referenceNumber: inv.invoiceNumber,
              notes: `إضافة مخزون فاتورة مشتريات معدلة رقم ${inv.invoiceNumber} إلى (${nextWarehouseName})${cleanReason ? ` - السبب: ${cleanReason}` : ''}`,
              createdBy: actor.fullName,
              createdByUserId: actor.id,
              actorIdentityId: editPurActorCtxJson.actorIdentityId || undefined,
              actorEmployeeId: editPurActorCtxJson.actorEmployeeId || undefined,
              actingRole: editPurActorCtxJson.actingRole || actor.role || undefined,
              createdAt: now,
            });
          }
          prod.purchasePrice = newCostPrice;
        }
      }

      const oldRem = round2(Number(inv.remainingAmount || 0));
      const newRem = round2(Number(totals.remainingAmount || 0));
      if ((inv.supplierId || null) === (nextSupplierId || null)) {
        const diffRem = round2(newRem - oldRem);
        if (nextSupplierId && diffRem !== 0) {
          const supp = db.suppliers.find((s) => s.id === nextSupplierId);
          if (supp) supp.currentBalance = round2(Number(supp.currentBalance || 0) + diffRem);
        }
      } else {
        if (inv.supplierId && oldRem !== 0) {
          const oldSupp = db.suppliers.find((s) => s.id === inv.supplierId);
          if (oldSupp) oldSupp.currentBalance = round2(Number(oldSupp.currentBalance || 0) - oldRem);
        }
        if (nextSupplierId && newRem !== 0) {
          const newSupp = db.suppliers.find((s) => s.id === nextSupplierId);
          if (newSupp) newSupp.currentBalance = round2(Number(newSupp.currentBalance || 0) + newRem);
        }
      }
    }

    const itemsWithCost = totals.items.map((it) => {
      const prod = (db.products || []).find((p) => p.id === it.productId);
      return {
        ...it,
        groupId: it.groupId || prod?.groupId || undefined,
        groupName: it.groupName || prod?.groupName || '',
        categoryId: it.categoryId || prod?.categoryId || undefined,
        categoryName: it.categoryName || prod?.category || '',
        purchasePriceAtTime: round2(Number(it.unitPrice || 0) / Math.max(0.001, Number(it.unitFactor || 1))),
      };
    });

    const afterSnapshot = {
      date: updates.date || inv.date,
      supplierId: nextSupplierId,
      supplierName: nextSupplierName,
      warehouseId: nextWarehouseId,
      warehouseName: nextWarehouseName,
      items: itemsWithCost,
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      grandTotal: totals.grandTotal,
      paidAmount: totals.paidAmount,
      remainingAmount: totals.remainingAmount,
      paymentType: totals.paymentType,
      notes: updates.notes !== undefined ? updates.notes : (inv.notes || ''),
    };
    const editEntry = {
      id: generateServerId('EDT'),
      editedAt: now,
      editedBy: actor.fullName,
      editedByUserId: actor.id,
      reason: cleanReason || undefined,
      before: beforeSnapshot,
      after: afterSnapshot,
    };

    inv.date = afterSnapshot.date;
    inv.supplierId = nextSupplierId;
    inv.supplierName = nextSupplierName;
    inv.warehouseId = nextWarehouseId;
    inv.warehouseName = nextWarehouseName;
    inv.items = itemsWithCost;
    inv.subtotal = totals.subtotal;
    inv.discountTotal = totals.discountTotal;
    inv.grandTotal = totals.grandTotal;
    inv.paidAmount = totals.paidAmount;
    inv.remainingAmount = totals.remainingAmount;
    inv.paymentType = totals.paymentType;
    inv.editedBy = actor.fullName;
    inv.editedAt = now;
    inv.editHistory = [...(Array.isArray(inv.editHistory) ? inv.editHistory : []), editEntry];
    inv.returnedQuantityByItem = nextReturnedMap;
    inv.version = Number(inv.version || 1) + 1;
    inv.updatedAt = now;
    if (increasedProductIds.length > 0) {
      backInStockTransition = evaluateBackInStockTransitionsJsonTx(db, {
        productIds: increasedProductIds,
        triggerSource: 'purchase_invoice_edit',
        triggerDocId: inv.id,
        triggerDocNumber: inv.invoiceNumber,
        actor,
      });
    }
    inv.notes = afterSnapshot.notes;
    return { updatedInv: inv, beforeSnapshot, afterSnapshot, backInStockTransition };
  });

  emitBackInStockEvents(out.backInStockTransition, actor);
  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `تعديل فاتورة مشتريات (${out.updatedInv.invoiceNumber})`,
    module: 'المشتريات',
    recordId: invoiceId,
    oldValues: out.beforeSnapshot,
    newValues: out.afterSnapshot,
    notes: cleanReason || 'تعديل فاتورة مشتريات',
  });
  return out.updatedInv;
}

export async function editInvoice(invoiceId, updates, actor) {
  let invType = null;
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const res = await getPool().query(`SELECT type FROM invoices WHERE id = $1 LIMIT 1`, [invoiceId]);
    if (!res.rows[0]) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
    invType = res.rows[0].type;
  } else {
    const db = readJsonDatabase();
    const inv = db.invoices.find((i) => i.id === invoiceId);
    if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
    invType = inv.type;
  }
  if (invType === 'purchase') {
    return editPurchaseInvoice(invoiceId, updates, actor);
  }
  return editSalesInvoice(invoiceId, updates, actor);
}

export async function deleteDraftPurchaseInvoice(invoiceId, actor) {
  const canFullPurchaseManage =
    actor?.role === 'admin' || Boolean(actor?.permissions?.canManagePurchases);
  const canRepDraftDelete =
    actor?.role === 'representative' || Boolean(actor?.permissions?.canCreatePurchase);
  if (!canFullPurchaseManage && !canRepDraftDelete) {
    throw new AppError(403, 'ليس لديك صلاحية حذف مسودة فاتورة الشراء', 'FORBIDDEN_PERMISSION');
  }
  const repActor = actor?.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor?.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const deleted = await withTransaction(async (client) => {
      const inv = await fetchFullInvoicePg(client, invoiceId);
      if (!inv) throw new AppError(404, 'فاتورة الشراء غير موجودة', 'INVOICE_NOT_FOUND');
      if (inv.type !== 'purchase') {
        throw new AppError(400, 'هذا المستند ليس فاتورة مشتريات', 'NOT_PURCHASE_INVOICE');
      }
      const dispatchSt = inv.dispatchStatus || 'draft';
      if (inv.status !== 'draft' || !['draft', 'rejected'].includes(dispatchSt)) {
        throw new AppError(
          409,
          'لا يمكن حذف فاتورة الشراء بعد إرسالها أو استلامها أو اعتمادها',
          'CANNOT_DELETE_AFTER_DISPATCH'
        );
      }
      if (!canFullPurchaseManage) {
        if (!isRepOwnerOfInvoice(inv, actor, repActor)) {
          throw new AppError(403, 'غير مصرح لك بحذف مسودة فاتورة شراء لا تخصك', 'FORBIDDEN_INVOICE_ACCESS');
        }
      }

      await client.query(`DELETE FROM invoice_items WHERE invoice_id = $1`, [invoiceId]);
      await client.query(`DELETE FROM invoice_payments WHERE invoice_id = $1`, [invoiceId]);
      await client.query(`DELETE FROM invoices WHERE id = $1`, [invoiceId]);
      return inv;
    });

    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `حذف مسودة فاتورة مشتريات (${deleted.invoiceNumber})`,
      module: 'المشتريات',
      recordId: invoiceId,
      oldValues: { invoiceNumber: deleted.invoiceNumber, grandTotal: deleted.grandTotal, dispatchStatus: deleted.dispatchStatus },
    });
    return { ok: true, id: invoiceId, invoiceNumber: deleted.invoiceNumber };
  }

  const deleted = await withJsonTransaction(async (db) => {
    const inv = db.invoices.find((i) => i.id === invoiceId);
    if (!inv) throw new AppError(404, 'فاتورة الشراء غير موجودة', 'INVOICE_NOT_FOUND');
    if (inv.type !== 'purchase') {
      throw new AppError(400, 'هذا المستند ليس فاتورة مشتريات', 'NOT_PURCHASE_INVOICE');
    }
    const dispatchSt = inv.dispatchStatus || 'draft';
    if (inv.status !== 'draft' || !['draft', 'rejected'].includes(dispatchSt)) {
      throw new AppError(
        409,
        'لا يمكن حذف فاتورة الشراء بعد إرسالها أو استلامها أو اعتمادها',
        'CANNOT_DELETE_AFTER_DISPATCH'
      );
    }
    if (!canFullPurchaseManage) {
      if (!isRepOwnerOfInvoice(inv, actor, repActor)) {
        throw new AppError(403, 'غير مصرح لك بحذف مسودة فاتورة شراء لا تخصك', 'FORBIDDEN_INVOICE_ACCESS');
      }
    }
    db.invoices = db.invoices.filter((i) => i.id !== invoiceId);
    return inv;
  });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `حذف مسودة فاتورة مشتريات (${deleted.invoiceNumber})`,
    module: 'المشتريات',
    recordId: invoiceId,
    oldValues: { invoiceNumber: deleted.invoiceNumber, grandTotal: deleted.grandTotal, dispatchStatus: deleted.dispatchStatus },
  });
  return { ok: true, id: invoiceId, invoiceNumber: deleted.invoiceNumber };
}

export async function cancelInvoice(invoiceId, reason = '', actor) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بإلغاء الفواتير', 'FORBIDDEN');
  }
  const now = nowIso();
  const cleanReason = String(reason || 'إلغاء الفاتورة').trim();
  const repActor = actor?.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor?.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      const cur = await fetchFullInvoicePg(client, invoiceId);
      if (!cur) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
      if (repActor) {
        if (!isRepOwnerOfInvoice(cur, actor, repActor)) {
          throw new AppError(403, 'غير مصرح للمندوب بإلغاء فاتورة لا تخصه', 'FORBIDDEN_INVOICE_ACCESS');
        }
        if (cur.type === 'purchase' && cur.status === 'confirmed') {
          throw new AppError(403, 'لا يمكن للمندوب إلغاء فاتورة شراء معتمدة؛ يرجى مراجعة الإدارة', 'FORBIDDEN_REP_CANCEL_PURCHASE');
        }
      }
      if (cur.status === 'cancelled') throw new AppError(409, 'الفاتورة ملغاة بالفعل', 'ALREADY_CANCELLED');

      const retRes = await client.query(
        `SELECT grand_total, refund_type FROM invoice_returns WHERE original_invoice_id = $1`,
        [invoiceId]
      );
      let totalBalanceReturns = 0;
      let totalCashReturns = 0;
      for (const r of retRes.rows || []) {
        const gt = round2(Number(r.grand_total || 0));
        if ((r.refund_type || 'balance') === 'cash') totalCashReturns = round2(totalCashReturns + gt);
        else totalBalanceReturns = round2(totalBalanceReturns + gt);
      }

      const beforeSnapshot = {
        status: cur.status,
        grandTotal: cur.grandTotal,
        paidAmount: cur.paidAmount,
        remainingAmount: cur.remainingAmount,
        appliedAdvanceAmount: cur.appliedAdvanceAmount || 0,
        returnedQuantityByItem: cur.returnedQuantityByItem || {},
      };

      if (cur.status === 'confirmed' && cur.type !== 'quote') {
        const cancelActorCtx = await resolveActorIdentityPgTx(client, actor);
        const whRes = await client.query(`SELECT name FROM warehouses WHERE id = $1 LIMIT 1`, [cur.warehouseId]);
        const warehouseName = whRes.rows[0]?.name || cur.warehouseName || '';
        const retLeft = { ...(cur.returnedQuantityByItem || {}) };
        const movementType = cur.type === 'sales' ? 'sale_cancel' : 'purchase_cancel';

        for (const item of cur.items) {
          const prevRet = Number(retLeft[item.productId] || 0);
          const usedRet = Math.min(Number(item.quantity || 0), Math.max(0, prevRet));
          retLeft[item.productId] = round3(prevRet - usedRet);
          const unreturnedQty = round3(Number(item.quantity || 0) - usedRet);
          const baseQty = round3(unreturnedQty * Number(item.unitFactor || 1));
          if (baseQty <= 0) continue;

          const pRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [item.productId]);
          const prod = pRes.rows[0];
          if (prod) {
            const stockMap = { ...(prod.stock_per_warehouse || {}) };
            const curQty = Number(stockMap[cur.warehouseId] || 0);
            const nextQty = cur.type === 'sales' ? round3(curQty + baseQty) : round3(curQty - baseQty);
            stockMap[cur.warehouseId] = nextQty;
            await client.query(`UPDATE products SET stock_per_warehouse = $1, updated_at = $2 WHERE id = $3`, [JSON.stringify(stockMap), now, item.productId]);

            const mvId = generateServerId('SM');
            await client.query(
              `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
              [
                mvId,
                mvId,
                todayIso(),
                prod.id,
                prod.name,
                cur.warehouseId,
                warehouseName,
                movementType,
                baseQty,
                item.unit || prod.base_unit || 'قطعة',
                Number(item.unitFactor || 1),
                Number(item.purchasePriceAtTime || prod.purchase_price || 0),
                curQty,
                nextQty,
                cur.type,
                cur.id,
                cur.invoiceNumber,
                `عكس مخزون إلغاء فاتورة رقم ${cur.invoiceNumber} - ${cleanReason}`,
                actor.fullName,
                actor.id || null,
                cancelActorCtx.actorIdentityId || null,
                cancelActorCtx.actorEmployeeId || null,
                cancelActorCtx.actingRole || actor.role || null,
                now,
              ]
            );
          }
        }

        const appliedAdv = cur.type === 'sales' ? round2(Number(cur.appliedAdvanceAmount || 0)) : 0;
        const remainingToReverse = round2(Number(cur.remainingAmount || 0) - totalBalanceReturns);
        const cashToReverse = round2(Number(cur.paidAmount || 0) - appliedAdv - totalCashReturns);

        if (cur.customerId) {
          const cRes = await client.query(`SELECT current_balance FROM customers WHERE id = $1 FOR UPDATE`, [cur.customerId]);
          if (cRes.rows[0]) {
            await client.query(`UPDATE customers SET current_balance = $1, updated_at = $2 WHERE id = $3`, [
              round2(Number(cRes.rows[0].current_balance || 0) - remainingToReverse - appliedAdv),
              now,
              cur.customerId,
            ]);
          }
        }
        if (cur.supplierId) {
          const sRes = await client.query(`SELECT current_balance FROM suppliers WHERE id = $1 FOR UPDATE`, [cur.supplierId]);
          if (sRes.rows[0]) {
            await client.query(`UPDATE suppliers SET current_balance = $1 WHERE id = $2`, [
              round2(Number(sRes.rows[0].current_balance || 0) - remainingToReverse),
              cur.supplierId,
            ]);
          }
        }

        if (cashToReverse !== 0 && cur.cashboxId) {
          const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [cur.cashboxId]);
          if (cbRes.rows[0]) {
            const deltaCb = cur.type === 'sales' ? -cashToReverse : cashToReverse;
            const nextCb = round2(Number(cbRes.rows[0].current_balance || 0) + deltaCb);
            await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextCb, cur.cashboxId]);

            const txId = generateServerId('FT');
            const txNo = `TRX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`;
            await client.query(
              `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_type, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, description, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
              [
                txId,
                txNo,
                todayIso(),
                deltaCb < 0 ? 'withdrawal' : 'deposit',
                round2(Math.abs(deltaCb)),
                cbRes.rows[0].id,
                cbRes.rows[0].name,
                nextCb,
                cur.type === 'sales' ? 'إلغاء فاتورة مبيعات' : 'إلغاء فاتورة مشتريات',
                cur.type === 'sales' ? 'customer' : 'supplier',
                cur.customerId || cur.supplierId || null,
                cur.customerName || cur.supplierName || '',
                cur.type,
                cur.id,
                cur.invoiceNumber,
                `تسوية خزينة لإلغاء فاتورة رقم ${cur.invoiceNumber}`,
                cleanReason,
                actor.fullName,
                actor.id || null,
                cancelActorCtx.actorIdentityId || null,
                cancelActorCtx.actorEmployeeId || null,
                cancelActorCtx.actingRole || actor.role || null,
                now,
              ]
            );
          }
        }

        const subsequentPaymentsSum = round2((cur.payments || []).reduce((s, p) => s + Number(p.amount || 0), 0));
        const repCashToReverse = round2(Math.max(0, cashToReverse - subsequentPaymentsSum));
        if (cur.type === 'sales' && cur.representativeId && repCashToReverse > 0) {
          const repRes = await client.query(`SELECT current_balance FROM representatives WHERE id = $1 FOR UPDATE`, [cur.representativeId]);
          if (repRes.rows[0]) {
            await client.query(`UPDATE representatives SET current_balance = $1 WHERE id = $2`, [
              round2(Number(repRes.rows[0].current_balance || 0) - repCashToReverse),
              cur.representativeId,
            ]);
          }
        }

        if (appliedAdv > 0) {
          await client.query(
            `UPDATE order_advance_payments SET status = 'active', applied_invoice_id = NULL WHERE applied_invoice_id = $1`,
            [invoiceId]
          );
        }
      }

      const nextNotes = `${cur.notes || ''} [تم الإلغاء: ${cleanReason}]`.trim();
      await client.query(
        `UPDATE invoices SET status = 'cancelled', notes = $1, cancelled_by = $2, cancelled_at = $3, cancel_reason = $4, version = COALESCE(version, 1) + 1, updated_at = $3 WHERE id = $5`,
        [nextNotes, actor.fullName, now, cleanReason, invoiceId]
      );
      let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
      if (cur.type === 'sales' && cur.status === 'confirmed') {
        backInStockTransition = await evaluateBackInStockTransitionsPgTx(client, {
          productIds: (cur.items || []).map((it) => it.productId),
          triggerSource: 'sales_invoice_cancel',
          triggerDocId: cur.id,
          triggerDocNumber: cur.invoiceNumber,
          actor,
        });
      }
      if (cur.type === 'sales' && cur.customerId) {
        await syncCustomerPriceHistoryCachePgTx(client, cur.customerId, now);
      }
      if (cur.type === 'sales') {
        await updateOfferRedemptionsForInvoiceStatusPgTx(client, invoiceId, 'cancelled', {
          linkedOrderId: cur.linkedCustomerOrderId || null,
          now,
        });
      }
      const updatedInv = await fetchFullInvoicePg(client, invoiceId);
      return {
        updatedInv,
        beforeSnapshot,
        backInStockTransition,
        newValues: {
          status: 'cancelled',
          cancelReason: cleanReason,
          cancelledBy: actor.fullName,
          cancelledAt: now,
          totalBalanceReturns,
          totalCashReturns,
        },
      };
    });

    emitBackInStockEvents(out.backInStockTransition, actor);
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `إلغاء فاتورة (${out.updatedInv.invoiceNumber})`,
      module: out.updatedInv.type === 'sales' ? 'المبيعات' : out.updatedInv.type === 'quote' ? 'عروض الأسعار' : 'المشتريات',
      recordId: invoiceId,
      oldValues: out.beforeSnapshot,
      newValues: out.newValues,
      notes: cleanReason,
    });
    return actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(out.updatedInv) : out.updatedInv;
  }

  const out = await withJsonTransaction(async (db) => {
    const cur = db.invoices.find((i) => i.id === invoiceId);
    if (!cur) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
    if (repActor) {
      if (!isRepOwnerOfInvoice(cur, actor, repActor)) {
        throw new AppError(403, 'غير مصرح للمندوب بإلغاء فاتورة لا تخصه', 'FORBIDDEN_INVOICE_ACCESS');
      }
      if (cur.type === 'purchase' && cur.status === 'confirmed') {
        throw new AppError(403, 'لا يمكن للمندوب إلغاء فاتورة شراء معتمدة؛ يرجى مراجعة الإدارة', 'FORBIDDEN_REP_CANCEL_PURCHASE');
      }
    }
    if (cur.status === 'cancelled') throw new AppError(409, 'الفاتورة ملغاة بالفعل', 'ALREADY_CANCELLED');

    const priorReturns = (db.invoiceReturns || []).filter((r) => r.originalInvoiceId === invoiceId);
    let totalBalanceReturns = 0;
    let totalCashReturns = 0;
    for (const r of priorReturns) {
      const gt = round2(Number(r.grandTotal || 0));
      if ((r.refundType || 'balance') === 'cash') totalCashReturns = round2(totalCashReturns + gt);
      else totalBalanceReturns = round2(totalBalanceReturns + gt);
    }

    const beforeSnapshot = {
      status: cur.status,
      grandTotal: cur.grandTotal,
      paidAmount: cur.paidAmount,
      remainingAmount: cur.remainingAmount,
      appliedAdvanceAmount: cur.appliedAdvanceAmount || 0,
      returnedQuantityByItem: cur.returnedQuantityByItem || {},
    };

    if (cur.status === 'confirmed' && cur.type !== 'quote') {
      const cancelActorCtxJson = resolveActorIdentityJsonTx(db, actor);
      const whName = db.warehouses.find((w) => w.id === cur.warehouseId)?.name || cur.warehouseName || '';
      const retLeft = { ...(cur.returnedQuantityByItem || {}) };
      const movementType = cur.type === 'sales' ? 'sale_cancel' : 'purchase_cancel';

      for (const item of cur.items) {
        const prevRet = Number(retLeft[item.productId] || 0);
        const usedRet = Math.min(Number(item.quantity || 0), Math.max(0, prevRet));
        retLeft[item.productId] = round3(prevRet - usedRet);
        const unreturnedQty = round3(Number(item.quantity || 0) - usedRet);
        const baseQty = round3(unreturnedQty * Number(item.unitFactor || 1));
        if (baseQty <= 0) continue;

        const prod = db.products.find((p) => p.id === item.productId);
        if (prod) {
          const curQty = Number(prod.stockPerWarehouse?.[cur.warehouseId] || 0);
          const nextQty = cur.type === 'sales' ? round3(curQty + baseQty) : round3(curQty - baseQty);
          prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [cur.warehouseId]: nextQty };

          const mvId = generateServerId('SM');
          db.stockMovements.unshift({
            id: mvId,
            movementNumber: mvId,
            date: todayIso(),
            type: movementType,
            productId: prod.id,
            productName: prod.name,
            warehouseId: cur.warehouseId,
            warehouseName: whName,
            quantity: baseQty,
            unit: item.unit || prod.baseUnit || 'قطعة',
            unitFactor: Number(item.unitFactor || 1),
            unitCost: Number(item.purchasePriceAtTime || prod.purchasePrice || 0),
            balanceBefore: curQty,
            balanceAfter: nextQty,
            relatedDocType: cur.type,
            referenceId: cur.id,
            referenceNumber: cur.invoiceNumber,
            notes: `عكس مخزون إلغاء فاتورة رقم ${cur.invoiceNumber} - ${cleanReason}`,
            createdBy: actor.fullName,
            createdByUserId: actor.id,
            actorIdentityId: cancelActorCtxJson.actorIdentityId || undefined,
            actorEmployeeId: cancelActorCtxJson.actorEmployeeId || undefined,
            actingRole: cancelActorCtxJson.actingRole || actor.role || undefined,
            createdAt: now,
          });
        }
      }

      const appliedAdv = cur.type === 'sales' ? round2(Number(cur.appliedAdvanceAmount || 0)) : 0;
      const remainingToReverse = round2(Number(cur.remainingAmount || 0) - totalBalanceReturns);
      const cashToReverse = round2(Number(cur.paidAmount || 0) - appliedAdv - totalCashReturns);

      if (cur.customerId) {
        const cust = db.customers.find((c) => c.id === cur.customerId);
        if (cust) cust.currentBalance = round2(Number(cust.currentBalance || 0) - remainingToReverse - appliedAdv);
      }
      if (cur.supplierId) {
        const supp = db.suppliers.find((s) => s.id === cur.supplierId);
        if (supp) supp.currentBalance = round2(Number(supp.currentBalance || 0) - remainingToReverse);
      }
      if (cashToReverse !== 0 && cur.cashboxId) {
        const cb = db.cashboxes.find((c) => c.id === cur.cashboxId);
        if (cb) {
          const deltaCb = cur.type === 'sales' ? -cashToReverse : cashToReverse;
          const nextCb = round2(Number(cb.currentBalance || 0) + deltaCb);
          cb.currentBalance = nextCb;

          db.financialTransactions.unshift({
            id: generateServerId('FT'),
            transactionNumber: `TRX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
            date: todayIso(),
            type: deltaCb < 0 ? 'withdrawal' : 'deposit',
            cashboxId: cb.id,
            cashboxName: cb.name,
            balanceAfter: nextCb,
            amount: round2(Math.abs(deltaCb)),
            category: cur.type === 'sales' ? 'إلغاء فاتورة مبيعات' : 'إلغاء فاتورة مشتريات',
            relatedEntityType: cur.type === 'sales' ? 'customer' : 'supplier',
            relatedEntityId: cur.customerId || cur.supplierId || undefined,
            relatedEntityName: cur.customerName || cur.supplierName || '',
            relatedDocType: cur.type,
            relatedDocId: cur.id,
            relatedDocNumber: cur.invoiceNumber,
            partyId: cur.customerId || cur.supplierId,
            partyName: cur.customerName || cur.supplierName,
            description: `تسوية خزينة لإلغاء فاتورة رقم ${cur.invoiceNumber}`,
            notes: cleanReason,
            createdBy: actor.fullName,
            createdByUserId: actor.id,
            actorIdentityId: cancelActorCtxJson.actorIdentityId || undefined,
            actorEmployeeId: cancelActorCtxJson.actorEmployeeId || undefined,
            actingRole: cancelActorCtxJson.actingRole || actor.role || undefined,
            createdAt: now,
          });
        }
      }
      const subsequentPaymentsSumJson = round2((cur.payments || []).reduce((s, p) => s + Number(p.amount || 0), 0));
      const repCashToReverseJson = round2(Math.max(0, cashToReverse - subsequentPaymentsSumJson));
      if (cur.type === 'sales' && cur.representativeId && repCashToReverseJson > 0) {
        const rep = db.representatives.find((r) => r.id === cur.representativeId);
        if (rep) rep.currentBalance = round2(Number(rep.currentBalance || 0) - repCashToReverseJson);
      }
      if (appliedAdv > 0) {
        for (const oap of db.orderAdvancePayments || []) {
          if (oap.appliedInvoiceId === invoiceId) {
            oap.status = 'active';
            oap.appliedInvoiceId = undefined;
          }
        }
      }
    }

    let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
    if (cur.type === 'sales' && cur.status === 'confirmed') {
      backInStockTransition = evaluateBackInStockTransitionsJsonTx(db, {
        productIds: (cur.items || []).map((it) => it.productId),
        triggerSource: 'sales_invoice_cancel',
        triggerDocId: cur.id,
        triggerDocNumber: cur.invoiceNumber,
        actor,
      });
    }
    cur.status = 'cancelled';
    cur.cancelledBy = actor.fullName;
    cur.cancelledAt = now;
    cur.cancelReason = cleanReason;
    cur.version = Number(cur.version || 1) + 1;
    cur.updatedAt = now;
    cur.notes = `${cur.notes || ''} [تم الإلغاء: ${cleanReason}]`.trim();
    if (cur.type === 'sales' && cur.customerId) {
      syncCustomerPriceHistoryCacheJsonTx(db, cur.customerId);
    }
    if (cur.type === 'sales') {
      updateOfferRedemptionsForInvoiceStatusJsonTx(db, invoiceId, 'cancelled', {
        linkedOrderId: cur.linkedCustomerOrderId || null,
        now,
      });
    }
    return {
      updatedInv: cur,
      beforeSnapshot,
      backInStockTransition,
      newValues: {
        status: 'cancelled',
        cancelReason: cleanReason,
        cancelledBy: actor.fullName,
        cancelledAt: now,
        totalBalanceReturns,
        totalCashReturns,
      },
    };
  });

  emitBackInStockEvents(out.backInStockTransition, actor);
  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `إلغاء فاتورة (${out.updatedInv.invoiceNumber})`,
    module: out.updatedInv.type === 'sales' ? 'المبيعات' : out.updatedInv.type === 'quote' ? 'عروض الأسعار' : 'المشتريات',
    recordId: invoiceId,
    oldValues: out.beforeSnapshot,
    newValues: out.newValues,
    notes: cleanReason,
  });
  return actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(out.updatedInv) : out.updatedInv;
}

export async function markInvoiceReviewed(invoiceId, { notes = '' } = {}, actor) {
  if (actor?.role === 'representative' || actor?.role === 'customer') {
    throw new AppError(403, 'غير مصرح للمندوب أو العميل بتأكيد مراجعة الفاتورة', 'FORBIDDEN_REVIEW');
  }
  const now = nowIso();
  const cleanNotes = String(notes || '').trim();

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const updated = (await isPgMode())
    ? await withTransaction(async (client) => {
        const cur = await fetchFullInvoicePg(client, invoiceId);
        if (!cur) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
        if (cur.reviewStatus === 'reviewed') {
          return cur;
        }
        await client.query(
          `UPDATE invoices SET review_status = 'reviewed', reviewed_by = $1, reviewed_at = $2, review_notes = $3, updated_at = $2 WHERE id = $4`,
          [actor.fullName, now, cleanNotes, invoiceId]
        );
        return fetchFullInvoicePg(client, invoiceId);
      })
    : await withJsonTransaction((db) => {
        const cur = db.invoices.find((i) => i.id === invoiceId);
        if (!cur) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
        if (cur.reviewStatus === 'reviewed') {
          return cur;
        }
        cur.reviewStatus = 'reviewed';
        cur.reviewedBy = actor.fullName;
        cur.reviewedAt = now;
        cur.reviewNotes = cleanNotes;
        cur.updatedAt = now;
        return cur;
      });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `تأكيد مراجعة فاتورة المندوب (${updated.invoiceNumber}) دون إعادة تسجيل المبيعات`,
    module: 'المبيعات',
    recordId: invoiceId,
    notes: cleanNotes,
  });
  return updated;
}

function assertInvoicePaymentAuthorized({ invType, invRepId, invSentByUserId, invCreatedBy, invCreatedByUserId }, actor, repProfile) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بتسجيل دفعات على الفواتير', 'FORBIDDEN');
  }
  const perms = actor.permissions || {};
  if (actor.role === 'representative') {
    const isOwn = isRepOwnerOfInvoice(
      {
        representativeId: invRepId,
        sentByUserId: invSentByUserId,
        createdBy: invCreatedBy,
        createdByUserId: invCreatedByUserId,
      },
      actor,
      repProfile
    );
    if (invType === 'sales') {
      if (!perms.canManageSales) {
        throw new AppError(403, 'ليس لديك صلاحية تحصيل دفعات فواتير المبيعات', 'FORBIDDEN_PERMISSION');
      }
      if (!isOwn) {
        throw new AppError(403, 'غير مصرح للمندوب بتسجيل دفعة على فاتورة مبيعات لمندوب آخر', 'FORBIDDEN_REP_INVOICE_ACCESS');
      }
      return;
    }
    if (invType === 'purchase') {
      if (!perms.canCreatePurchase && !perms.canManagePurchases) {
        throw new AppError(403, 'ليس لديك صلاحية إدارة أو سداد فواتير المشتريات', 'FORBIDDEN_PERMISSION');
      }
      if (!isOwn) {
        throw new AppError(403, 'غير مصرح للمندوب بسداد فاتورة مشتريات لا تخصه', 'FORBIDDEN_REP_INVOICE_ACCESS');
      }
      return;
    }
    throw new AppError(403, 'نوع الفاتورة غير مصرح به لتسجيل الدفع', 'FORBIDDEN_PERMISSION');
  }
  if (actor.role === 'admin' || perms.canManageAccounts) return;
  if (invType === 'sales' && perms.canManageSales) return;
  if (invType === 'purchase' && perms.canManagePurchases) return;
  throw new AppError(403, 'ليس لديك صلاحية تسجيل دفعات على هذه الفاتورة', 'FORBIDDEN_PERMISSION');
}

export async function addInvoicePaymentPgTx(client, invoiceId, paymentData, actor, idempotencyKey = '', options = {}) {
  const rawAmount = Number(paymentData?.amount);
  const amount = Number.isFinite(rawAmount) ? round2(rawAmount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'مبلغ الدفعة يجب أن يكون رقماً صالحاً أكبر من الصفر', 'INVALID_AMOUNT');
  }
  const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();
  const actorCreatedBy = actorName.slice(0, 64);
  const now = nowIso();
  const payDate = paymentData.date || todayIso();
  const payId = generateServerId('PAY');
  const endpoint = `POST /api/invoices/${invoiceId}/payments`;
  const scopedIdem = idempotencyKey ? buildScopedIdemKey(endpoint, actor, idempotencyKey) : '';

  if (scopedIdem) {
    const dup = await findPgIdempotency(client, scopedIdem);
    if (dup?.invoice) {
      return {
        deduplicated: true,
        invoice: actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(dup.invoice) : dup.invoice,
      };
    }
  }

  const invRes = await client.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [invoiceId]);
  const inv = invRes.rows[0];
  if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');

  let repProfile = null;
  if (actor?.role === 'representative') {
    const repRow = (await client.query(`SELECT id FROM representatives WHERE user_id = $1 LIMIT 1`, [actor.id])).rows[0];
    repProfile = repRow ? { id: repRow.id } : null;
  }
  assertInvoicePaymentAuthorized(
    {
      invType: inv.type,
      invRepId: inv.representative_id,
      invSentByUserId: inv.sent_by_user_id,
      invCreatedBy: inv.created_by,
      invCreatedByUserId: inv.created_by_user_id,
    },
    actor,
    repProfile
  );

  if (inv.status !== 'confirmed') throw new AppError(409, 'لا يمكن تسجيل دفعة إلا على فاتورة معتمدة', 'INVOICE_NOT_CONFIRMED');
  const isSales = inv.type === 'sales';
  const remNow = round2(Number(inv.remaining_amount || 0));
  if (remNow <= 0.01) {
    throw new AppError(409, 'تم سداد قيمة هذه الفاتورة بالكامل مسبقاً', 'INVOICE_ALREADY_PAID');
  }
  if (!isSales && amount > remNow + 0.01) {
    throw new AppError(400, `قيمة الدفعة (${amount}) تتجاوز المتبقي (${inv.remaining_amount})`, 'EXCEEDS_REMAINING');
  }
  if (isSales && amount > remNow + 0.01 && !inv.customer_id) {
    throw new AppError(400, `قيمة الدفعة (${amount}) تتجاوز المتبقي (${inv.remaining_amount}) ولا يوجد عميل مسجل لإضافة الزيادة لرصيده الدائن`, 'EXCEEDS_REMAINING');
  }

  let cashboxId = actor?.role === 'representative' ? undefined : paymentData.cashboxId;
  if (actor?.role === 'representative') {
    if (!repProfile?.id) throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
    const custody = await ensureRepCustodyCashboxPg(client, repProfile.id);
    cashboxId = custody?.id;
  } else if (!cashboxId) {
    const defCb = await client.query(
      `SELECT id FROM cashboxes
       WHERE COALESCE(is_archived, FALSE) = FALSE
         AND COALESCE(status, 'active') = 'active'
         AND id <> 'cb-in-transit'
         AND COALESCE(subtype, 'main_cashbox') NOT IN ('in_transit', 'rep_cashbox', 'employee_cashbox')
       ORDER BY COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, created_at ASC, id ASC
       LIMIT 1`
    );
    cashboxId = defCb.rows[0]?.id;
  }
  if (!cashboxId) throw new AppError(400, 'لا توجد خزينة متاحة لتسجيل الدفعة', 'CASHBOX_REQUIRED');
  const cbRes = await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [cashboxId]);
  if (!cbRes.rows[0]) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
  if (
    cbRes.rows[0].is_archived ||
    String(cbRes.rows[0].status || 'active').toLowerCase() !== 'active' ||
    ['in_transit'].includes(String(cbRes.rows[0].subtype || '').toLowerCase()) ||
    cbRes.rows[0].id === 'cb-in-transit'
  ) {
    throw new AppError(409, 'لا يمكن تسجيل دفعة على خزينة موقوفة أو مؤرشفة أو حساب تحويلات معلّق', 'CASHBOX_NOT_AVAILABLE');
  }

  const invoiceApplied = isSales ? round2(Math.min(amount, remNow)) : amount;
  const overpaymentSurplus = isSales && amount > remNow + 0.01 ? round2(amount - invoiceApplied) : 0;

  const newPaid = round2(Number(inv.paid_amount || 0) + invoiceApplied);
  const newRem = round2(Math.max(0, Number(inv.grand_total || 0) - newPaid));
  const newPayType = newRem <= 0.01 ? 'cash' : 'partial';

  const payTransferLink =
    paymentData?.linkedRepTransferId || paymentData?.linkedRepTransferNumber
      ? await resolveOptionalRepTransferPg(client, paymentData.linkedRepTransferId, paymentData.linkedRepTransferNumber)
      : { id: inv.linked_rep_transfer_id || null, number: inv.linked_rep_transfer_number || null };

  const payActorCtx = await resolveActorIdentityPgTx(client, actor);
  await client.query(
    `UPDATE invoices SET paid_amount = $1, remaining_amount = $2, payment_type = $3, updated_at = $4 WHERE id = $5`,
    [newPaid, newRem, newPayType, now, invoiceId]
  );
  const collectionLocation = actor?.role === 'representative' ? 'rep' : 'branch';
  await client.query(
    `INSERT INTO invoice_payments (id, invoice_id, invoice_number, amount, date, payment_method, cashbox_id, cashbox_name, notes, collection_location, linked_rep_transfer_id, linked_rep_transfer_number, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
    [
      payId,
      invoiceId,
      inv.invoice_number,
      invoiceApplied,
      payDate,
      paymentData.paymentMethod || 'cash',
      cbRes.rows[0].id,
      cbRes.rows[0].name,
      paymentData.notes || 'سداد دفعة على الفاتورة',
      collectionLocation,
      payTransferLink.id,
      payTransferLink.number,
      actorCreatedBy,
      actor?.id || null,
      payActorCtx.actorIdentityId || null,
      payActorCtx.actorEmployeeId || null,
      (payActorCtx.actingRole || actor.role) ? String(payActorCtx.actingRole || actor.role).slice(0, 32) : null,
      now,
    ]
  );

  if (isSales && inv.customer_id) {
    const cRes = await client.query(`SELECT current_balance FROM customers WHERE id = $1 FOR UPDATE`, [inv.customer_id]);
    if (cRes.rows[0]) {
      await client.query(`UPDATE customers SET current_balance = $1, updated_at = $2 WHERE id = $3`, [
        round2(Number(cRes.rows[0].current_balance || 0) - amount),
        now,
        inv.customer_id,
      ]);
    }
  } else if (!isSales && inv.supplier_id) {
    const sRes = await client.query(`SELECT current_balance FROM suppliers WHERE id = $1 FOR UPDATE`, [inv.supplier_id]);
    if (sRes.rows[0]) {
      await client.query(`UPDATE suppliers SET current_balance = $1 WHERE id = $2`, [
        round2(Number(sRes.rows[0].current_balance || 0) - amount),
        inv.supplier_id,
      ]);
    }
  }

  const prevCb = round2(Number(cbRes.rows[0].current_balance || 0));
  const afterAppliedCb = isSales ? round2(prevCb + invoiceApplied) : round2(prevCb - invoiceApplied);
  const nextCb = isSales ? round2(prevCb + amount) : afterAppliedCb;
  await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextCb, cbRes.rows[0].id]);

  const txNo = await nextFinTxNoPg(client);
  await client.query(
    `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_type, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, linked_rep_transfer_id, linked_rep_transfer_number, description, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
    [
      generateServerId('FT'),
      txNo,
      payDate,
      isSales ? 'customer_payment' : 'supplier_payment',
      invoiceApplied,
      cbRes.rows[0].id,
      cbRes.rows[0].name,
      afterAppliedCb,
      isSales ? 'تحصيل دفعة مبيعات' : 'سداد دفعة مشتريات',
      isSales ? 'customer' : 'supplier',
      isSales ? inv.customer_id : inv.supplier_id,
      isSales ? inv.customer_name : inv.supplier_name,
      inv.type,
      inv.id,
      inv.invoice_number,
      payTransferLink.id,
      payTransferLink.number,
      `دفعة مسجلة على الفاتورة رقم ${inv.invoice_number} (${cbRes.rows[0].name})`,
      paymentData.notes || '',
      actorCreatedBy,
      actor?.id || null,
      payActorCtx.actorIdentityId || null,
      payActorCtx.actorEmployeeId || null,
      (payActorCtx.actingRole || actor?.role) ? String(payActorCtx.actingRole || actor?.role).slice(0, 32) : null,
      now,
    ]
  );

  if (overpaymentSurplus > 0.009) {
    const surplusTxNo = await nextFinTxNoPg(client);
    await client.query(
      `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_type, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, linked_rep_transfer_id, linked_rep_transfer_number, description, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
       VALUES ($1,$2,$3,'customer_payment',$4,$5,$6,$7,$8,'customer',$9,$10,'customer_credit',$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
      [
        generateServerId('FT'),
        surplusTxNo,
        payDate,
        overpaymentSurplus,
        cbRes.rows[0].id,
        cbRes.rows[0].name,
        nextCb,
        'رصيد دائن للعميل (زيادة تحصيل)',
        inv.customer_id,
        inv.customer_name,
        inv.id,
        inv.invoice_number,
        payTransferLink.id,
        payTransferLink.number,
        `إضافة زيادة التحصيل عن الفاتورة رقم ${inv.invoice_number} إلى رصيد العميل الدائن (${cbRes.rows[0].name})`,
        paymentData.notes || '',
        actorCreatedBy,
        actor?.id || null,
        payActorCtx.actorIdentityId || null,
        payActorCtx.actorEmployeeId || null,
        (payActorCtx.actingRole || actor?.role) ? String(payActorCtx.actingRole || actor?.role).slice(0, 32) : null,
        now,
      ]
    );
  }

  const updatedInv = await fetchFullInvoicePg(client, invoiceId);
  if (!options.skipAuditLog) {
    await recordAuditLog({
      userId: actor?.id || null,
      userName: actorName,
      action: overpaymentSurplus > 0.009
        ? `تسجيل دفعة (${invoiceApplied}) على فاتورة ${updatedInv.invoiceNumber} + إضافة زيادة تحصيل (${overpaymentSurplus}) إلى رصيد العميل الدائن`
        : `تسجيل دفعة (${invoiceApplied}) على فاتورة ${updatedInv.invoiceNumber}`,
      module: 'المالية',
      recordId: invoiceId,
      oldValues: {
        paidAmount: round2(Number(inv.paid_amount || 0)),
        remainingAmount: round2(Number(inv.remaining_amount || 0)),
        paymentType: inv.payment_type || null,
      },
      newValues: {
        paymentId: payId,
        transactionNumber: txNo,
        amount,
        invoiceApplied,
        overpaymentSurplus,
        paidAmount: newPaid,
        remainingAmount: newRem,
        paymentType: newPayType,
        cashboxId: cbRes.rows[0].id,
        cashboxName: cbRes.rows[0].name,
      },
      client,
    });
  }
  const outResult = {
    invoice: updatedInv,
    overpaymentSurplus,
    customerCreditAdded: overpaymentSurplus,
  };
  if (scopedIdem) {
    await savePgIdempotency(client, scopedIdem, actor, endpoint, outResult);
  }
  return { deduplicated: false, ...outResult };
}

export function addInvoicePaymentJsonTx(db, invoiceId, paymentData, actor, idempotencyKey = '') {
  const rawAmount = Number(paymentData?.amount);
  const amount = Number.isFinite(rawAmount) ? round2(rawAmount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'مبلغ الدفعة يجب أن يكون رقماً صالحاً أكبر من الصفر', 'INVALID_AMOUNT');
  }
  const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();
  const actorCreatedBy = actorName.slice(0, 64);
  const now = nowIso();
  const payDate = paymentData.date || todayIso();
  const payId = generateServerId('PAY');
  const endpoint = `POST /api/invoices/${invoiceId}/payments`;
  const scopedIdem = idempotencyKey ? buildScopedIdemKey(endpoint, actor, idempotencyKey) : '';

  if (scopedIdem) {
    const dup = findJsonIdempotency(scopedIdem);
    if (dup?.invoice) {
      return {
        deduplicated: true,
        invoice: actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(dup.invoice) : dup.invoice,
      };
    }
  }

  const inv = db.invoices.find((i) => i.id === invoiceId);
  if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
  const repProfile =
    actor?.role === 'representative'
      ? (db.representatives || []).find((r) => r.userId === actor.id) || null
      : null;
  assertInvoicePaymentAuthorized(
    {
      invType: inv.type,
      invRepId: inv.representativeId,
      invSentByUserId: inv.sentByUserId,
      invCreatedBy: inv.createdBy,
      invCreatedByUserId: inv.createdByUserId,
    },
    actor,
    repProfile
  );
  if (inv.status !== 'confirmed') throw new AppError(409, 'لا يمكن تسجيل دفعة إلا على فاتورة معتمدة', 'INVOICE_NOT_CONFIRMED');
  const isSales = inv.type === 'sales';
  const remNow = round2(Number(inv.remainingAmount || 0));
  if (remNow <= 0.01) {
    throw new AppError(409, 'تم سداد قيمة هذه الفاتورة بالكامل مسبقاً', 'INVOICE_ALREADY_PAID');
  }
  if (!isSales && amount > remNow + 0.01) {
    throw new AppError(400, `قيمة الدفعة (${amount}) تتجاوز المتبقي (${inv.remainingAmount})`, 'EXCEEDS_REMAINING');
  }
  if (isSales && amount > remNow + 0.01 && !inv.customerId) {
    throw new AppError(400, `قيمة الدفعة (${amount}) تتجاوز المتبقي (${inv.remainingAmount}) ولا يوجد عميل مسجل لإضافة الزيادة لرصيده الدائن`, 'EXCEEDS_REMAINING');
  }

  const eligibleCbs = (db.cashboxes || []).filter(
    (c) =>
      !c.isArchived &&
      (c.status || 'active') === 'active' &&
      c.id !== 'cb-in-transit' &&
      !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(c.subtype || '').toLowerCase())
  );
  const cb = actor?.role === 'representative'
    ? ensureRepCustodyCashboxJson(db, repProfile.id)
    : paymentData.cashboxId
      ? db.cashboxes.find((c) => c.id === paymentData.cashboxId)
      : eligibleCbs.find((c) => c.isPrimary) ||
        eligibleCbs.find((c) => c.isDefault) ||
        eligibleCbs[0] ||
        null;
  if (!cb) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
  if (
    cb.isArchived ||
    String(cb.status || 'active').toLowerCase() !== 'active' ||
    ['in_transit'].includes(String(cb.subtype || '').toLowerCase()) ||
    cb.id === 'cb-in-transit'
  ) {
    throw new AppError(409, 'لا يمكن تسجيل دفعة على خزينة موقوفة أو مؤرشفة أو حساب تحويلات معلّق', 'CASHBOX_NOT_AVAILABLE');
  }

  const invoiceApplied = isSales ? round2(Math.min(amount, remNow)) : amount;
  const overpaymentSurplus = isSales && amount > remNow + 0.01 ? round2(amount - invoiceApplied) : 0;

  const payTransferLinkJson =
    paymentData?.linkedRepTransferId || paymentData?.linkedRepTransferNumber
      ? resolveOptionalRepTransferJson(db, paymentData.linkedRepTransferId, paymentData.linkedRepTransferNumber)
      : { id: inv.linkedRepTransferId || null, number: inv.linkedRepTransferNumber || null };

  const payActorCtxJson = resolveActorIdentityJsonTx(db, actor);
  const collectionLocation = actor?.role === 'representative' ? 'rep' : 'branch';
  const newPayment = {
    id: payId,
    invoiceId: inv.id,
    invoiceNumber: inv.invoiceNumber,
    amount: invoiceApplied,
    date: payDate,
    paymentMethod: paymentData.paymentMethod || 'cash',
    cashboxId: cb.id,
    cashboxName: cb.name,
    notes: paymentData.notes || 'سداد دفعة على الفاتورة',
    collectionLocation,
    ...(payTransferLinkJson.id ? { linkedRepTransferId: payTransferLinkJson.id, linkedRepTransferNumber: payTransferLinkJson.number || undefined } : {}),
    createdBy: actorCreatedBy,
    createdByUserId: actor?.id,
    actorIdentityId: payActorCtxJson.actorIdentityId,
    actorEmployeeId: payActorCtxJson.actorEmployeeId,
    actingRole: payActorCtxJson.actingRole,
    createdAt: now,
  };

  inv.paidAmount = round2(Number(inv.paidAmount || 0) + invoiceApplied);
  inv.remainingAmount = round2(Math.max(0, Number(inv.grandTotal || 0) - inv.paidAmount));
  inv.paymentType = inv.remainingAmount <= 0.01 ? 'cash' : 'partial';
  inv.updatedAt = now;
  inv.payments = [...(inv.payments || []), newPayment];

  if (isSales && inv.customerId) {
    const cust = db.customers.find((c) => c.id === inv.customerId);
    if (cust) {
      cust.currentBalance = round2(Number(cust.currentBalance || 0) - amount);
      cust.updatedAt = now;
    }
  } else if (!isSales && inv.supplierId) {
    const supp = db.suppliers.find((s) => s.id === inv.supplierId);
    if (supp) supp.currentBalance = round2(Number(supp.currentBalance || 0) - amount);
  }

  const prevCb = round2(Number(cb.currentBalance || 0));
  const afterAppliedCb = isSales ? round2(prevCb + invoiceApplied) : round2(prevCb - invoiceApplied);
  cb.currentBalance = isSales ? round2(prevCb + amount) : afterAppliedCb;

  db.financialTransactions.unshift({
    id: generateServerId('FT'),
    transactionNumber: nextFinTxNoJson(db),
    date: payDate,
    type: isSales ? 'customer_payment' : 'supplier_payment',
    cashboxId: cb.id,
    cashboxName: cb.name,
    balanceAfter: afterAppliedCb,
    amount: invoiceApplied,
    category: isSales ? 'تحصيل دفعة مبيعات' : 'سداد دفعة مشتريات',
    relatedDocType: inv.type,
    relatedDocId: inv.id,
    relatedDocNumber: inv.invoiceNumber,
    ...(payTransferLinkJson.id ? { linkedRepTransferId: payTransferLinkJson.id, linkedRepTransferNumber: payTransferLinkJson.number || undefined } : {}),
    relatedEntityId: isSales ? inv.customerId : inv.supplierId,
    partyId: isSales ? inv.customerId : inv.supplierId,
    partyName: isSales ? inv.customerName : inv.supplierName,
    description: `دفعة مسجلة على الفاتورة رقم ${inv.invoiceNumber} (${cb.name})`,
    notes: paymentData.notes || '',
    createdBy: actorCreatedBy,
    createdByUserId: actor?.id,
    actorIdentityId: payActorCtxJson.actorIdentityId,
    actorEmployeeId: payActorCtxJson.actorEmployeeId,
    actingRole: payActorCtxJson.actingRole,
    createdAt: now,
  });

  if (overpaymentSurplus > 0.009) {
    db.financialTransactions.unshift({
      id: generateServerId('FT'),
      transactionNumber: nextFinTxNoJson(db),
      date: payDate,
      type: 'customer_payment',
      cashboxId: cb.id,
      cashboxName: cb.name,
      balanceAfter: cb.currentBalance,
      amount: overpaymentSurplus,
      category: 'رصيد دائن للعميل (زيادة تحصيل)',
      relatedDocType: 'customer_credit',
      relatedDocId: inv.id,
      relatedDocNumber: inv.invoiceNumber,
      ...(payTransferLinkJson.id ? { linkedRepTransferId: payTransferLinkJson.id, linkedRepTransferNumber: payTransferLinkJson.number || undefined } : {}),
      relatedEntityId: inv.customerId,
      partyId: inv.customerId,
      partyName: inv.customerName,
      description: `إضافة زيادة التحصيل عن الفاتورة رقم ${inv.invoiceNumber} إلى رصيد العميل الدائن (${cb.name})`,
      notes: paymentData.notes || '',
      createdBy: actorCreatedBy,
      createdByUserId: actor?.id,
      actorIdentityId: payActorCtxJson.actorIdentityId,
      actorEmployeeId: payActorCtxJson.actorEmployeeId,
      actingRole: payActorCtxJson.actingRole,
      createdAt: now,
    });
  }

  const outResult = {
    invoice: inv,
    overpaymentSurplus,
    customerCreditAdded: overpaymentSurplus,
  };
  if (scopedIdem) {
    saveJsonIdempotency(scopedIdem, outResult);
  }
  return { deduplicated: false, ...outResult };
}

export async function addInvoicePayment(invoiceId, paymentData, actor, idempotencyKey = '') {
  const rawAmount = Number(paymentData?.amount);
  const amount = Number.isFinite(rawAmount) ? round2(rawAmount) : NaN;
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new AppError(400, 'مبلغ الدفعة يجب أن يكون رقماً صالحاً أكبر من الصفر', 'INVALID_AMOUNT');
  }
  const actorName = String(actor?.fullName || actor?.username || 'مستخدم النظام').trim();

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const out = await withTransaction((client) =>
      addInvoicePaymentPgTx(client, invoiceId, paymentData, actor, idempotencyKey)
    );
    return actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice;
  }

  const out = await withJsonTransaction((db) =>
    addInvoicePaymentJsonTx(db, invoiceId, paymentData, actor, idempotencyKey)
  );

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor?.id || null,
      userName: actorName,
      action: `تسجيل دفعة (${amount}) على فاتورة ${out.invoice.invoiceNumber}`,
      module: 'المالية',
      recordId: invoiceId,
    });
  }
  return actor?.role === 'representative' ? sanitizeInvoiceForRepresentative(out.invoice) : out.invoice;
}

export async function createInvoiceReturn(returnData, actor, idempotencyKey = '') {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بتنفيذ المرتجعات', 'FORBIDDEN');
  }
  if (!returnData?.originalInvoiceId) {
    throw new AppError(400, 'يجب تحديد الفاتورة الأصلية المرتبطة بالمرتجع', 'ORIGINAL_INVOICE_REQUIRED');
  }
  if (!Array.isArray(returnData.items) || returnData.items.length === 0) {
    throw new AppError(400, 'يجب تحديد صنف واحد على الأقل للمرتجع', 'EMPTY_RETURN');
  }
  if (returnData.type !== 'sales_return' && returnData.type !== 'purchase_return') {
    throw new AppError(400, 'نوع المرتجع غير صالح', 'INVALID_RETURN_TYPE');
  }
  const now = nowIso();
  const retDate = returnData.date || todayIso();
  const isSalesReturn = returnData.type === 'sales_return';
  const refundType = returnData.refundType === 'cash' ? 'cash' : 'balance';

  if (actor.role === 'representative' && !isSalesReturn) {
    throw new AppError(
      403,
      'لا يمكن للمندوب تنفيذ مرتجع مشتريات مباشر؛ يرجى رفع طلب مرتجع مشتريات لاعتماد الإدارة',
      'FORBIDDEN_REP_DIRECT_PURCHASE_RETURN'
    );
  }
  if (actor.role === 'representative' && isSalesReturn && refundType === 'cash') {
    throw new AppError(
      403,
      'لا يمكن للمندوب تنفيذ مرتجع مبيعات نقدي مباشرة من الخزينة؛ يرجى رفع طلب مرتجع مبيعات نقدي لاعتماد الخزينة/الإدارة',
      'FORBIDDEN_REP_CASH_RETURN'
    );
  }
  const requestedCashboxIdRaw =
    returnData?.cashboxId !== undefined && returnData?.cashboxId !== null
      ? String(returnData.cashboxId).trim()
      : '';
  if (actor.role === 'representative' && requestedCashboxIdRaw !== '') {
    throw new AppError(
      403,
      'غير مصرح للمندوب باختيار خزينة أو تمرير معرف خزينة في المرتجعات',
      'FORBIDDEN_REP_CASHBOX_SELECTION'
    );
  }
  if (refundType === 'cash' && !hasTreasuryAuthority(actor)) {
    throw new AppError(
      403,
      'صرف أو تحصيل النقدية في المرتجعات مخصص للإدارة ومسؤولي الخزائن والحسابات فقط',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }
  if (refundType !== 'cash' && requestedCashboxIdRaw !== '' && !hasTreasuryAuthority(actor)) {
    throw new AppError(
      403,
      'غير مصرح بتحديد خزينة لغير مسؤولي الخزينة والإدارة',
      'FORBIDDEN_TREASURY_PERMISSION'
    );
  }

  const repActor = actor.role === 'representative' ? await getRepresentativeByUserId(actor.id) : null;
  if (actor.role === 'representative' && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  const retId = generateServerId('RET');
  const endpoint = 'POST /api/invoices/returns';
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      const dup = await findPgIdempotency(client, scopedIdem);
      if (dup?.invoiceReturn) return { deduplicated: true, invoiceReturn: dup.invoiceReturn };

      const orig = await fetchFullInvoicePg(client, returnData.originalInvoiceId);
      if (!orig) throw new AppError(404, 'الفاتورة الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
      if (isSalesReturn && orig.type !== 'sales') {
        throw new AppError(400, 'المستند الأصلي ليس فاتورة مبيعات', 'INVALID_ORIGINAL_INVOICE_TYPE');
      }
      if (!isSalesReturn && orig.type !== 'purchase') {
        throw new AppError(400, 'المستند الأصلي ليس فاتورة مشتريات', 'INVALID_ORIGINAL_INVOICE_TYPE');
      }
      if (repActor && !isRepOwnerOfInvoice(orig, actor, repActor)) {
        throw new AppError(403, 'غير مصرح للمندوب بإنشاء مرتجع لفاتورة لا تخصه', 'FORBIDDEN_REP_INVOICE_ACCESS');
      }
      if (orig.status !== 'confirmed') throw new AppError(409, 'لا يمكن عمل مرتجع لفاتورة مسودة أو ملغاة', 'INVALID_INVOICE_STATUS');
      if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
        throw new AppError(400, 'بيانات الفاتورة الأصلية غير مكتملة (المستودع أو الأصناف غير محددة)', 'INVALID_ORIGINAL_INVOICE_DATA');
      }

      const rawAuthPartyId = isSalesReturn ? String(orig.customerId || '').trim() : String(orig.supplierId || '').trim();
      const rawAuthPartyName = isSalesReturn ? String(orig.customerName || '').trim() : String(orig.supplierName || '').trim();
      if (!rawAuthPartyId && !rawAuthPartyName) {
        throw new AppError(400, 'بيانات الطرف في الفاتورة الأصلية غير مكتملة ولا يمكن استبدالها ببيانات مرسلة', 'ORIGINAL_PARTY_REQUIRED');
      }
      const reqPartyIdRaw = String(returnData?.partyId || '').trim();
      if (
        actor.role !== 'admin' &&
        reqPartyIdRaw !== '' &&
        reqPartyIdRaw !== 'general' &&
        rawAuthPartyId &&
        reqPartyIdRaw !== rawAuthPartyId
      ) {
        throw new AppError(403, 'غير مصرح بتعديل الطرف المرتبط بالمرتجع عن الطرف المسجل بالفاتورة الأصلية', 'FORBIDDEN_PARTY_OVERRIDE');
      }
      if (refundType === 'balance' && (!rawAuthPartyId || rawAuthPartyId === 'general')) {
        throw new AppError(400, 'الفاتورة الأصلية غير مربوطة بطرف مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
      }
      const authoritativePartyId = rawAuthPartyId || (isSalesReturn ? 'general' : '');
      const authoritativePartyName = rawAuthPartyName || (isSalesReturn ? 'عميل نقدي' : '');

      const pendingItemsRes = isSalesReturn
        ? await client.query(
            `SELECT sri.product_id, sri.quantity
             FROM sales_return_request_items sri
             JOIN sales_return_requests sr ON sr.id = sri.request_id
             WHERE sr.original_invoice_id = $1 AND sr.status = 'pending'`,
            [orig.id]
          )
        : await client.query(
            `SELECT pri.product_id, pri.quantity
             FROM purchase_return_request_items pri
             JOIN purchase_return_requests pr ON pr.id = pri.request_id
             WHERE pr.original_invoice_id = $1 AND pr.status = 'pending'`,
            [orig.id]
          );
      const pendingByProd = new Map();
      for (const row of pendingItemsRes.rows) {
        pendingByProd.set(row.product_id, round3((pendingByProd.get(row.product_id) || 0) + Number(row.quantity || 0)));
      }

      const returnedMap = { ...(orig.returnedQuantityByItem || {}) };
      const normalizedItems = [];
      let grandTotal = 0;

      for (const item of returnData.items) {
        const origItem = orig.items.find((it) => it.productId === item.productId);
        if (!origItem) throw new AppError(400, `الصنف ${item.productName || item.productId} غير موجود بالفاتورة الأصلية`, 'ITEM_NOT_IN_INVOICE');
        const qty = round3(item.quantity);
        if (!Number.isFinite(qty) || qty <= 0) throw new AppError(400, 'كمية المرتجع يجب أن تكون أكبر من صفر', 'INVALID_QUANTITY');
        const prevRet = Number(returnedMap[item.productId] || 0);
        const pendingQty = Number(pendingByProd.get(item.productId) || 0);
        if (prevRet + pendingQty + qty > origItem.quantity + 0.0001) {
          throw new AppError(
            400,
            `الكمية المرتجعة للصنف (${origItem.productName}) تتجاوز المتاح (${round3(Math.max(0, origItem.quantity - prevRet - pendingQty))})`,
            'EXCEEDS_RETURNABLE'
          );
        }
        returnedMap[item.productId] = round3(prevRet + qty);

        let unitPrice = round2(origItem.unitPrice);
        if (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '') {
          const requestedPrice = round2(item.unitPrice);
          if (!Number.isFinite(requestedPrice) || requestedPrice <= 0) {
            throw new AppError(400, 'سعر المرتجع يجب أن يكون أكبر من صفر', 'INVALID_RETURN_PRICE');
          }
          if (requestedPrice > round2(origItem.unitPrice) + 0.01) {
            throw new AppError(
              400,
              `سعر المرتجع للصنف (${origItem.productName}) يتجاوز سعر البيع/الشراء الأصلي (${origItem.unitPrice})`,
              'RETURN_PRICE_EXCEEDS_ORIGINAL'
            );
          }
          unitPrice = requestedPrice;
        }
        const lineTotal = round2(qty * unitPrice);
        grandTotal = round2(grandTotal + lineTotal);
        normalizedItems.push({
          productId: item.productId,
          productName: origItem.productName || item.productName,
          groupId: origItem.groupId || undefined,
          groupName: origItem.groupName || '',
          categoryId: origItem.categoryId || undefined,
          categoryName: origItem.categoryName || '',
          unit: origItem.unit || item.unit,
          unitFactor: Number(origItem.unitFactor || item.unitFactor || 1),
          quantity: qty,
          unitPrice,
          total: lineTotal,
        });
      }

      const prevRetValRes = await client.query(
        `SELECT COALESCE(SUM(grand_total), 0) AS prev_total FROM invoice_returns WHERE original_invoice_id = $1`,
        [orig.id]
      );
      const prevReturnedVal = round2(Number(prevRetValRes.rows[0]?.prev_total || 0));
      if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
        throw new AppError(400, 'إجمالي قيمة المرتجعات يتجاوز إجمالي الفاتورة الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
      }

      let resolvedCashboxId = null;
      let resolvedCbRow = null;
      if (refundType === 'cash') {
        const reqCbId = returnData.cashboxId ? String(returnData.cashboxId).trim() : null;
        if (reqCbId) {
          resolvedCbRow = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [reqCbId])).rows[0];
          if (!resolvedCbRow) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
        } else {
          const defCb = (await client.query(
            `SELECT id FROM cashboxes
             WHERE COALESCE(is_archived, FALSE) = FALSE
               AND COALESCE(status, 'active') = 'active'
               AND id <> 'cb-in-transit'
               AND COALESCE(subtype, 'main_cashbox') NOT IN ('in_transit', 'rep_cashbox', 'employee_cashbox')
             ORDER BY COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, created_at ASC, id ASC
             LIMIT 1`
          )).rows[0];
          if (!defCb) throw new AppError(400, 'لا توجد خزينة متاحة للتسوية النقدية', 'CASHBOX_REQUIRED');
          resolvedCbRow = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [defCb.id])).rows[0];
        }
        assertReturnCashboxAvailable(resolvedCbRow);
        resolvedCashboxId = resolvedCbRow.id;
        if (isSalesReturn) {
          const currentCbBal = round2(Number(resolvedCbRow.current_balance || 0));
          if (currentCbBal < grandTotal) {
            throw new AppError(
              409,
              `رصيد الخزينة (${resolvedCbRow.name || resolvedCbRow.id}) الحالي (${currentCbBal}) لا يكفي لصرف مرتجع المبيعات النقدي بقيمة (${grandTotal})`,
              'INSUFFICIENT_CASHBOX'
            );
          }
        }
      }

      const whId = repActor ? orig.warehouseId : (returnData.warehouseId || orig.warehouseId);
      const whRow = (await client.query(`SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1`, [whId])).rows[0];
      if (!whRow && returnData.warehouseId && !repActor) {
        throw new AppError(404, 'المستودع المحدد غير موجود', 'WAREHOUSE_NOT_FOUND');
      }
      const whName = whRow?.name || orig.warehouseName;

      const seqName = isSalesReturn ? 'seq_sales_return_no' : 'seq_purchase_return_no';
      const seqNum = Number((await client.query(`SELECT nextval('${seqName}') AS n`)).rows[0]?.n || 1);
      const returnNumber = `${isSalesReturn ? 'RET-SAL' : 'RET-PUR'}-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;

      const retTransferLink =
        returnData?.linkedRepTransferId || returnData?.linkedRepTransferNumber
          ? await resolveOptionalRepTransferPg(client, returnData.linkedRepTransferId, returnData.linkedRepTransferNumber)
          : { id: orig.linkedRepTransferId || null, number: orig.linkedRepTransferNumber || null };

      const retActorCtx = await resolveActorIdentityPgTx(client, actor);
      await client.query(
        `INSERT INTO invoice_returns (id, return_number, type, original_invoice_id, original_invoice_number, date, party_id, party_name, warehouse_id, warehouse_name, grand_total, refund_type, cashbox_id, linked_rep_transfer_id, linked_rep_transfer_number, related_doc_type, related_doc_id, related_doc_number, reason, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
        [
          retId,
          returnNumber,
          returnData.type,
          orig.id,
          orig.invoiceNumber,
          retDate,
          authoritativePartyId || 'general',
          authoritativePartyName || '',
          whId,
          whName,
          grandTotal,
          refundType,
          resolvedCashboxId,
          retTransferLink.id,
          retTransferLink.number,
          orig.type || (returnData.type === 'sales_return' ? 'sales' : 'purchase'),
          orig.id,
          orig.invoiceNumber,
          returnData.reason || 'مرتجع فاتورة',
          returnData.notes || '',
          actor.fullName,
          actor.id || null,
          retActorCtx.actorIdentityId || null,
          retActorCtx.actorEmployeeId || null,
          retActorCtx.actingRole || actor.role || null,
          now,
        ]
      );

      const stRes = await client.query(`SELECT allow_negative_stock FROM system_settings LIMIT 1`);
      const allowNeg = Boolean(stRes.rows[0]?.allow_negative_stock) && Boolean(actor?.permissions?.canAllowNegativeInventory);

      for (let i = 0; i < normalizedItems.length; i++) {
        const it = normalizedItems[i];
        const pMetaRes = !it.categoryName
          ? (await client.query(`SELECT group_id, group_name, category_id, category FROM products WHERE id = $1 LIMIT 1`, [it.productId])).rows[0]
          : null;
        it.groupId = it.groupId || pMetaRes?.group_id || undefined;
        it.groupName = it.groupName || pMetaRes?.group_name || '';
        it.categoryId = it.categoryId || pMetaRes?.category_id || undefined;
        it.categoryName = it.categoryName || pMetaRes?.category || '';
        await client.query(
          `INSERT INTO invoice_return_items (id, return_id, product_id, product_name, group_id, group_name, category_id, category_name, unit, unit_factor, quantity, unit_price, total)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [`${retId}-RITM-${i + 1}`, retId, it.productId, it.productName, it.groupId || null, it.groupName || '', it.categoryId || null, it.categoryName || '', it.unit, it.unitFactor, it.quantity, it.unitPrice, it.total]
        );

        const pRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [it.productId]);
        if (pRes.rows[0]) {
          const stockMap = safeStockMap(pRes.rows[0].stock_per_warehouse);
          const curQty = Number(stockMap[whId] || 0);
          const baseQty = round3(it.quantity * it.unitFactor);
          const nextQty = isSalesReturn ? round3(curQty + baseQty) : round3(curQty - baseQty);
          if (!isSalesReturn && nextQty < 0 && !allowNeg) {
            throw new AppError(
              409,
              `لا يمكن خصم مرتجع المشتريات من (${pRes.rows[0].name}): الرصيد المتاح (${curQty}) أقل من المطلوب (${baseQty})`,
              'INSUFFICIENT_STOCK'
            );
          }
          stockMap[whId] = nextQty;
          await client.query(`UPDATE products SET stock_per_warehouse = $1, updated_at = $2 WHERE id = $3`, [JSON.stringify(stockMap), now, it.productId]);

          const mvId = generateServerId('SM');
          await client.query(
            `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)`,
            [
              mvId,
              mvId,
              retDate,
              it.productId,
              it.productName,
              whId,
              whName,
              isSalesReturn ? 'sale_return' : 'purchase_return',
              baseQty,
              it.unit,
              it.unitFactor,
              it.unitPrice,
              curQty,
              nextQty,
              returnData.type,
              retId,
              returnNumber,
              `سند مرتجع رقم ${returnNumber} - السبب: ${returnData.reason || ''}`,
              actor.fullName,
              actor.id || null,
              retActorCtx.actorIdentityId || null,
              retActorCtx.actorEmployeeId || null,
              retActorCtx.actingRole || actor.role || null,
              now,
            ]
          );
        }
      }

      if (refundType === 'balance') {
        if (isSalesReturn && authoritativePartyId) {
          const cRes = await client.query(`SELECT current_balance FROM customers WHERE id = $1 FOR UPDATE`, [authoritativePartyId]);
          if (cRes.rows[0]) {
            await client.query(`UPDATE customers SET current_balance = $1 WHERE id = $2`, [
              round2(Number(cRes.rows[0].current_balance || 0) - grandTotal),
              authoritativePartyId,
            ]);
          }
        } else if (!isSalesReturn && authoritativePartyId) {
          const sRes = await client.query(`SELECT current_balance FROM suppliers WHERE id = $1 FOR UPDATE`, [authoritativePartyId]);
          if (sRes.rows[0]) {
            await client.query(`UPDATE suppliers SET current_balance = $1 WHERE id = $2`, [
              round2(Number(sRes.rows[0].current_balance || 0) - grandTotal),
              authoritativePartyId,
            ]);
          }
        }
      } else if (refundType === 'cash' && resolvedCbRow) {
        let nextCb;
        if (isSalesReturn) {
          const debitRes = await client.query(
            `UPDATE cashboxes SET current_balance = current_balance - $1 WHERE id = $2 AND current_balance >= $1 RETURNING current_balance`,
            [grandTotal, resolvedCbRow.id]
          );
          if (debitRes.rowCount === 0) {
            throw new AppError(
              409,
              `رصيد الخزينة (${resolvedCbRow.name || resolvedCbRow.id}) لا يكفي لصرف مرتجع المبيعات النقدي بقيمة (${grandTotal})`,
              'INSUFFICIENT_CASHBOX'
            );
          }
          nextCb = round2(Number(debitRes.rows[0]?.current_balance || 0));
        } else {
          const creditRes = await client.query(
            `UPDATE cashboxes SET current_balance = current_balance + $1 WHERE id = $2 RETURNING current_balance`,
            [grandTotal, resolvedCbRow.id]
          );
          nextCb = round2(Number(creditRes.rows[0]?.current_balance || 0));
        }
        const txId = generateServerId('FT');
        await client.query(
          `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, linked_rep_transfer_id, linked_rep_transfer_number, description, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23)`,
          [
            txId,
            `TRX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
            retDate,
            isSalesReturn ? 'sales_return_refund' : 'income',
            grandTotal,
            resolvedCbRow.id,
            resolvedCbRow.name,
            nextCb,
            isSalesReturn ? 'رد قيمة مرتجع مبيعات نقدي' : 'استرداد قيمة مرتجع مشتريات نقدي',
            authoritativePartyId || null,
            authoritativePartyName || '',
            returnData.type,
            retId,
            returnNumber,
            retTransferLink.id,
            retTransferLink.number,
            `تسوية نقدية لمرتجع رقم ${returnNumber}`,
            actor.fullName,
            actor.id || null,
            retActorCtx.actorIdentityId || null,
            retActorCtx.actorEmployeeId || null,
            retActorCtx.actingRole || actor.role || null,
            now,
          ]
        );
      }

      await client.query(`UPDATE invoices SET returned_quantity_by_item = $1, updated_at = $2 WHERE id = $3`, [
        JSON.stringify(returnedMap),
        now,
        orig.id,
      ]);
      if (isSalesReturn && orig.customerId) {
        await syncCustomerPriceHistoryCachePgTx(client, orig.customerId, now);
      }

      let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
      if (isSalesReturn) {
        backInStockTransition = await evaluateBackInStockTransitionsPgTx(client, {
          productIds: normalizedItems.map((it) => it.productId),
          triggerSource: 'sales_return',
          triggerDocId: retId,
          triggerDocNumber: returnNumber,
          actor,
        });
      }

      const createdReturn = {
        id: retId,
        returnNumber,
        type: returnData.type,
        originalInvoiceId: orig.id,
        originalInvoiceNumber: orig.invoiceNumber,
        relatedDocType: orig.type || (isSalesReturn ? 'sales' : 'purchase'),
        relatedDocId: orig.id,
        relatedDocNumber: orig.invoiceNumber,
        date: retDate,
        partyId: authoritativePartyId || 'general',
        partyName: authoritativePartyName || '',
        warehouseId: whId,
        warehouseName: whName,
        ...(orig.representativeId || repActor?.id ? { representativeId: orig.representativeId || repActor?.id } : {}),
        ...(orig.representativeName || repActor?.name ? { representativeName: orig.representativeName || repActor?.name } : {}),
        ...(retTransferLink.id ? { linkedRepTransferId: retTransferLink.id, linkedRepTransferNumber: retTransferLink.number || undefined } : {}),
        items: normalizedItems,
        grandTotal,
        refundType,
        cashboxId: resolvedCashboxId || undefined,
        reason: returnData.reason || '',
        notes: returnData.notes || '',
        createdBy: actor.fullName,
        createdByUserId: actor.id,
        createdAt: now,
      };
      await savePgIdempotency(client, scopedIdem, actor, endpoint, { invoiceReturn: createdReturn });
      return { deduplicated: false, invoiceReturn: createdReturn, backInStockTransition };
    });

    if (!out.deduplicated) {
      emitBackInStockEvents(out.backInStockTransition, actor);
      await recordAuditLog({ userId: actor.id, userName: actor.fullName, action: `إنشاء سند مرتجع (${out.invoiceReturn.returnNumber})`, module: 'المرتجعات', recordId: out.invoiceReturn.id });
    }
    if (!canViewCashboxBalances(actor) && out.invoiceReturn?.cashboxId !== undefined) {
      const sanitized = { ...out.invoiceReturn };
      delete sanitized.cashboxId;
      return sanitized;
    }
    return out.invoiceReturn;
  }

  const out = await withJsonTransaction(async (db) => {
    const dup = findJsonIdempotency(scopedIdem);
    if (dup?.invoiceReturn) return { deduplicated: true, invoiceReturn: dup.invoiceReturn };

    const orig = db.invoices.find((i) => i.id === returnData.originalInvoiceId);
    if (!orig) throw new AppError(404, 'الفاتورة الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
    if (isSalesReturn && orig.type !== 'sales') {
      throw new AppError(400, 'المستند الأصلي ليس فاتورة مبيعات', 'INVALID_ORIGINAL_INVOICE_TYPE');
    }
    if (!isSalesReturn && orig.type !== 'purchase') {
      throw new AppError(400, 'المستند الأصلي ليس فاتورة مشتريات', 'INVALID_ORIGINAL_INVOICE_TYPE');
    }
    if (repActor && !isRepOwnerOfInvoice(orig, actor, repActor)) {
      throw new AppError(403, 'غير مصرح للمندوب بإنشاء مرتجع لفاتورة لا تخصه', 'FORBIDDEN_REP_INVOICE_ACCESS');
    }
    if (orig.status !== 'confirmed') throw new AppError(409, 'لا يمكن عمل مرتجع لفاتورة مسودة أو ملغاة', 'INVALID_INVOICE_STATUS');
    if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
      throw new AppError(400, 'بيانات الفاتورة الأصلية غير مكتملة (المستودع أو الأصناف غير محددة)', 'INVALID_ORIGINAL_INVOICE_DATA');
    }

    const rawAuthPartyId = isSalesReturn ? String(orig.customerId || '').trim() : String(orig.supplierId || '').trim();
    const rawAuthPartyName = isSalesReturn ? String(orig.customerName || '').trim() : String(orig.supplierName || '').trim();
    if (!rawAuthPartyId && !rawAuthPartyName) {
      throw new AppError(400, 'بيانات الطرف في الفاتورة الأصلية غير مكتملة ولا يمكن استبدالها ببيانات مرسلة', 'ORIGINAL_PARTY_REQUIRED');
    }
    const reqPartyIdRaw = String(returnData?.partyId || '').trim();
    if (
      actor.role !== 'admin' &&
      reqPartyIdRaw !== '' &&
      reqPartyIdRaw !== 'general' &&
      rawAuthPartyId &&
      reqPartyIdRaw !== rawAuthPartyId
    ) {
      throw new AppError(403, 'غير مصرح بتعديل الطرف المرتبط بالمرتجع عن الطرف المسجل بالفاتورة الأصلية', 'FORBIDDEN_PARTY_OVERRIDE');
    }
    if (refundType === 'balance' && (!rawAuthPartyId || rawAuthPartyId === 'general')) {
      throw new AppError(400, 'الفاتورة الأصلية غير مربوطة بطرف مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
    }
    const authoritativePartyId = rawAuthPartyId || (isSalesReturn ? 'general' : '');
    const authoritativePartyName = rawAuthPartyName || (isSalesReturn ? 'عميل نقدي' : '');

    const pendingList = isSalesReturn ? (db.salesReturnRequests || []) : (db.purchaseReturnRequests || []);
    const pendingByProd = new Map();
    for (const r of pendingList) {
      if (r.originalInvoiceId === orig.id && r.status === 'pending') {
        for (const it of r.items || []) {
          pendingByProd.set(it.productId, round3((pendingByProd.get(it.productId) || 0) + Number(it.quantity || 0)));
        }
      }
    }

    const returnedMap = { ...(orig.returnedQuantityByItem || {}) };
    const normalizedItems = [];
    let grandTotal = 0;

    for (const item of returnData.items) {
      const origItem = orig.items.find((it) => it.productId === item.productId);
      if (!origItem) throw new AppError(400, `الصنف ${item.productName || item.productId} غير موجود بالفاتورة الأصلية`, 'ITEM_NOT_IN_INVOICE');
      const qty = round3(item.quantity);
      if (!Number.isFinite(qty) || qty <= 0) throw new AppError(400, 'كمية المرتجع يجب أن تكون أكبر من صفر', 'INVALID_QUANTITY');
      const prevRet = Number(returnedMap[item.productId] || 0);
      const pendingQty = Number(pendingByProd.get(item.productId) || 0);
      if (prevRet + pendingQty + qty > origItem.quantity + 0.0001) {
        throw new AppError(
          400,
          `الكمية المرتجعة للصنف (${origItem.productName}) تتجاوز المتاح (${round3(Math.max(0, origItem.quantity - prevRet - pendingQty))})`,
          'EXCEEDS_RETURNABLE'
        );
      }
      returnedMap[item.productId] = round3(prevRet + qty);

      let unitPrice = round2(origItem.unitPrice);
      if (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '') {
        const requestedPrice = round2(item.unitPrice);
        if (!Number.isFinite(requestedPrice) || requestedPrice <= 0) {
          throw new AppError(400, 'سعر المرتجع يجب أن يكون أكبر من صفر', 'INVALID_RETURN_PRICE');
        }
        if (requestedPrice > round2(origItem.unitPrice) + 0.01) {
          throw new AppError(
            400,
            `سعر المرتجع للصنف (${origItem.productName}) يتجاوز سعر البيع/الشراء الأصلي (${origItem.unitPrice})`,
            'RETURN_PRICE_EXCEEDS_ORIGINAL'
          );
        }
        unitPrice = requestedPrice;
      }
      const lineTotal = round2(qty * unitPrice);
      grandTotal = round2(grandTotal + lineTotal);
      const retProd = (db.products || []).find((p) => p.id === item.productId);
      normalizedItems.push({
        productId: item.productId,
        productName: origItem.productName || item.productName,
        groupId: origItem.groupId || retProd?.groupId || undefined,
        groupName: origItem.groupName || retProd?.groupName || '',
        categoryId: origItem.categoryId || retProd?.categoryId || undefined,
        categoryName: origItem.categoryName || retProd?.category || '',
        unit: origItem.unit || item.unit,
        unitFactor: Number(origItem.unitFactor || item.unitFactor || 1),
        quantity: qty,
        unitPrice,
        total: lineTotal,
      });
    }

    const prevReturnedVal = (db.invoiceReturns || [])
      .filter((r) => r.originalInvoiceId === orig.id)
      .reduce((s, r) => round2(s + Number(r.grandTotal || 0)), 0);
    if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
      throw new AppError(400, 'إجمالي قيمة المرتجعات يتجاوز إجمالي الفاتورة الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
    }

    let cb = null;
    if (refundType === 'cash') {
      const reqCbId = returnData.cashboxId ? String(returnData.cashboxId).trim() : null;
      const eligibleCbs = (db.cashboxes || []).filter(
        (c) =>
          !c.isArchived &&
          (c.status || 'active') === 'active' &&
          c.id !== 'cb-in-transit' &&
          !['in_transit', 'rep_cashbox', 'employee_cashbox'].includes(String(c.subtype || '').toLowerCase())
      );
      cb = reqCbId
        ? db.cashboxes.find((c) => c.id === reqCbId)
        : eligibleCbs.find((c) => c.isPrimary) ||
          eligibleCbs.find((c) => c.isDefault) ||
          eligibleCbs[0] ||
          null;
      if (!cb) {
        throw new AppError(reqCbId ? 404 : 400, reqCbId ? 'الخزينة المحددة غير موجودة' : 'لا توجد خزينة متاحة للتسوية النقدية', reqCbId ? 'CASHBOX_NOT_FOUND' : 'CASHBOX_REQUIRED');
      }
      assertReturnCashboxAvailable(cb);
      if (isSalesReturn) {
        const currentCbBal = round2(Number(cb.currentBalance || 0));
        if (currentCbBal < grandTotal) {
          throw new AppError(
            409,
            `رصيد الخزينة (${cb.name || cb.id}) الحالي (${currentCbBal}) لا يكفي لصرف مرتجع المبيعات النقدي بقيمة (${grandTotal})`,
            'INSUFFICIENT_CASHBOX'
          );
        }
      }
    }

    const whId = repActor ? orig.warehouseId : (returnData.warehouseId || orig.warehouseId);
    const whFound = db.warehouses.find((w) => w.id === whId);
    if (!whFound && returnData.warehouseId && !repActor) {
      throw new AppError(404, 'المستودع المحدد غير موجود', 'WAREHOUSE_NOT_FOUND');
    }
    const whName = whFound?.name || orig.warehouseName;

    const seqKey = isSalesReturn ? 'salesReturnNo' : 'purchaseReturnNo';
    const seqNum = nextJsonSequence(db, seqKey, db.invoiceReturns.filter((r) => r.type === returnData.type), 'returnNumber', /(\d+)$/);
    const returnNumber = `${isSalesReturn ? 'RET-SAL' : 'RET-PUR'}-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;

    const allowNeg = Boolean(db.settings?.allowNegativeStock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
    const retJsonActorCtx = resolveActorIdentityJsonTx(db, actor);
    for (const it of normalizedItems) {
      const prod = db.products.find((p) => p.id === it.productId);
      if (prod) {
        const curQty = Number(prod.stockPerWarehouse?.[whId] || 0);
        const baseQty = round3(it.quantity * it.unitFactor);
        const nextQty = isSalesReturn ? round3(curQty + baseQty) : round3(curQty - baseQty);
        if (!isSalesReturn && nextQty < 0 && !allowNeg) {
          throw new AppError(
            409,
            `لا يمكن خصم مرتجع المشتريات من (${prod.name}): الرصيد المتاح (${curQty}) أقل من المطلوب (${baseQty})`,
            'INSUFFICIENT_STOCK'
          );
        }
        prod.stockPerWarehouse[whId] = nextQty;
        const mvId = generateServerId('SM');
        db.stockMovements.unshift({
          id: mvId,
          movementNumber: mvId,
          date: retDate,
          type: isSalesReturn ? 'sale_return' : 'purchase_return',
          productId: prod.id,
          productName: prod.name,
          warehouseId: whId,
          warehouseName: whName,
          quantity: baseQty,
          unit: it.unit || prod.baseUnit,
          unitFactor: Number(it.unitFactor || 1),
          unitCost: it.unitPrice,
          balanceBefore: curQty,
          balanceAfter: nextQty,
          relatedDocType: isSalesReturn ? 'sales_return' : 'purchase_return',
          referenceId: retId,
          referenceNumber: returnNumber,
          notes: `سند مرتجع رقم ${returnNumber} - السبب: ${returnData.reason || ''}`,
          createdBy: actor.fullName,
          createdByUserId: actor.id,
          actorIdentityId: retJsonActorCtx.actorIdentityId || undefined,
          actorEmployeeId: retJsonActorCtx.actorEmployeeId || undefined,
          actingRole: retJsonActorCtx.actingRole || actor.role || undefined,
          createdAt: now,
        });
      }
    }

    const retTransferLinkJson =
      returnData?.linkedRepTransferId || returnData?.linkedRepTransferNumber
        ? resolveOptionalRepTransferJson(db, returnData.linkedRepTransferId, returnData.linkedRepTransferNumber)
        : { id: orig.linkedRepTransferId || null, number: orig.linkedRepTransferNumber || null };

    if (refundType === 'balance') {
      if (isSalesReturn && authoritativePartyId) {
        const cust = db.customers.find((c) => c.id === authoritativePartyId);
        if (cust) cust.currentBalance = round2(Number(cust.currentBalance || 0) - grandTotal);
      } else if (!isSalesReturn && authoritativePartyId) {
        const supp = db.suppliers.find((s) => s.id === authoritativePartyId);
        if (supp) supp.currentBalance = round2(Number(supp.currentBalance || 0) - grandTotal);
      }
    } else if (refundType === 'cash' && cb) {
      cb.currentBalance = isSalesReturn
        ? round2(Number(cb.currentBalance || 0) - grandTotal)
        : round2(Number(cb.currentBalance || 0) + grandTotal);
      db.financialTransactions.unshift({
        id: generateServerId('FT'),
        transactionNumber: `TRX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
        date: retDate,
        type: isSalesReturn ? 'sales_return_refund' : 'income',
        cashboxId: cb.id,
        cashboxName: cb.name,
        balanceAfter: cb.currentBalance,
        amount: grandTotal,
        category: isSalesReturn ? 'رد قيمة مرتجع مبيعات نقدي' : 'استرداد قيمة مرتجع مشتريات نقدي',
        relatedDocType: returnData.type,
        relatedDocId: retId,
        relatedDocNumber: returnNumber,
        ...(retTransferLinkJson.id ? { linkedRepTransferId: retTransferLinkJson.id, linkedRepTransferNumber: retTransferLinkJson.number || undefined } : {}),
        partyId: authoritativePartyId,
        partyName: authoritativePartyName,
        description: `تسوية نقدية لمرتجع رقم ${returnNumber}`,
        createdBy: actor.fullName,
        createdByUserId: actor.id,
        actorIdentityId: retJsonActorCtx.actorIdentityId || undefined,
        actorEmployeeId: retJsonActorCtx.actorEmployeeId || undefined,
        actingRole: retJsonActorCtx.actingRole || actor.role || undefined,
        createdAt: now,
      });
    }

    orig.returnedQuantityByItem = returnedMap;
    const newRet = {
      id: retId,
      returnNumber,
      type: returnData.type,
      originalInvoiceId: orig.id,
      originalInvoiceNumber: orig.invoiceNumber,
      relatedDocType: orig.type || (isSalesReturn ? 'sales' : 'purchase'),
      relatedDocId: orig.id,
      relatedDocNumber: orig.invoiceNumber,
      date: retDate,
      partyId: authoritativePartyId || 'general',
      partyName: authoritativePartyName || '',
      warehouseId: whId,
      warehouseName: whName,
      ...(orig.representativeId || repActor?.id ? { representativeId: orig.representativeId || repActor?.id } : {}),
      ...(orig.representativeName || repActor?.name ? { representativeName: orig.representativeName || repActor?.name } : {}),
      ...(retTransferLinkJson.id ? { linkedRepTransferId: retTransferLinkJson.id, linkedRepTransferNumber: retTransferLinkJson.number || undefined } : {}),
      items: normalizedItems,
      grandTotal,
      refundType,
      cashboxId: cb?.id || undefined,
      reason: returnData.reason || '',
      notes: returnData.notes || '',
      createdBy: actor.fullName,
      createdByUserId: actor.id,
      actorIdentityId: retJsonActorCtx.actorIdentityId || undefined,
      actorEmployeeId: retJsonActorCtx.actorEmployeeId || undefined,
      actingRole: retJsonActorCtx.actingRole || actor.role || undefined,
      createdAt: now,
    };
    db.invoiceReturns.unshift(newRet);
    let backInStockTransition = { updatedRequests: [], createdNotifications: [] };
    if (isSalesReturn) {
      backInStockTransition = evaluateBackInStockTransitionsJsonTx(db, {
        productIds: normalizedItems.map((it) => it.productId),
        triggerSource: 'sales_return',
        triggerDocId: retId,
        triggerDocNumber: returnNumber,
        actor,
      });
    }
    if (isSalesReturn && orig.customerId) {
      syncCustomerPriceHistoryCacheJsonTx(db, orig.customerId);
    }
    saveJsonIdempotency(scopedIdem, { invoiceReturn: newRet });
    return { deduplicated: false, invoiceReturn: newRet, backInStockTransition };
  });

  if (!out.deduplicated) {
    emitBackInStockEvents(out.backInStockTransition, actor);
    await recordAuditLog({ userId: actor.id, userName: actor.fullName, action: `إنشاء سند مرتجع (${out.invoiceReturn.returnNumber})`, module: 'المرتجعات', recordId: out.invoiceReturn.id });
  }
  if (!canViewCashboxBalances(actor) && out.invoiceReturn?.cashboxId !== undefined) {
    const sanitized = { ...out.invoiceReturn };
    delete sanitized.cashboxId;
    return sanitized;
  }
  return out.invoiceReturn;
}

export async function listPurchaseReturnRequests(actor = null) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بعرض طلبات مرتجع المشتريات', 'FORBIDDEN');
  }
  const isRep = actor.role === 'representative';
  const canPurchasePerm = Boolean(actor.permissions?.canCreatePurchase || actor.permissions?.canManagePurchases || actor.permissions?.canApprove);
  if (actor.role !== 'admin' && !canPurchasePerm) {
    return [];
  }
  const repActor = isRep ? await getRepresentativeByUserId(actor.id) : null;

  const redactCashbox = !canViewCashboxBalances(actor);
  let list = [];
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const pool = getPool();
    let reqRes;
    if (isRep) {
      const clauses = ['requested_by_user_id = $1'];
      const params = [actor.id];
      if (repActor?.id) {
        params.push(repActor.id);
        clauses.push(`representative_id = $${params.length}`);
      }
      reqRes = await pool.query(
        `SELECT * FROM purchase_return_requests WHERE (${clauses.join(' OR ')}) ORDER BY created_at DESC`,
        params
      );
    } else {
      reqRes = await pool.query(`SELECT * FROM purchase_return_requests ORDER BY created_at DESC`);
    }
    if (reqRes.rows.length === 0) return [];
    const reqIds = reqRes.rows.map((r) => r.id);
    const prrParams = [];
    const prrPred = buildPgInPredicate('request_id', reqIds, prrParams);
    const itemsRes = await pool.query(
      `SELECT * FROM purchase_return_request_items WHERE ${prrPred}`,
      prrParams
    );
    const itemsMap = new Map();
    for (const it of itemsRes.rows) {
      const listArr = itemsMap.get(it.request_id) || [];
      listArr.push(it);
      itemsMap.set(it.request_id, listArr);
    }
    list = reqRes.rows.map((r) => mapPgPurchaseReturnRequestRow(r, itemsMap.get(r.id) || []));
  } else {
    const db = readJsonDatabase();
    const all = Array.isArray(db.purchaseReturnRequests) ? db.purchaseReturnRequests : [];
    list = isRep
      ? all.filter(
          (r) =>
            r.requestedByUserId === actor.id ||
            (repActor?.id && r.representativeId === repActor.id)
        )
      : all;
  }

  if (redactCashbox) {
    return list.map((r) => {
      const copy = { ...r };
      delete copy.cashboxId;
      return copy;
    });
  }
  return list;
}

export async function createPurchaseReturnRequest(payload, actor, idempotencyKey = '') {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بإنشاء طلبات مرتجع مشتريات', 'FORBIDDEN');
  }
  const isRep = actor.role === 'representative';
  if (actor.role !== 'admin' && !actor.permissions?.canCreatePurchase && !actor.permissions?.canManagePurchases) {
    throw new AppError(403, 'ليس لديك صلاحية إنشاء طلب مرتجع مشتريات', 'FORBIDDEN_PERMISSION');
  }
  const reqCashboxRaw =
    payload?.cashboxId !== undefined && payload?.cashboxId !== null ? String(payload.cashboxId).trim() : '';
  if (isRep && reqCashboxRaw !== '') {
    throw new AppError(403, 'غير مصرح للمندوب باختيار خزينة في طلب مرتجع المشتريات؛ تحدد الخزينة عند اعتماد الإدارة', 'FORBIDDEN_REP_CASHBOX_SELECTION');
  }
  if (!hasTreasuryAuthority(actor) && reqCashboxRaw !== '') {
    throw new AppError(403, 'غير مصرح بتحديد خزينة في طلب مرتجع المشتريات لغير مسؤولي الخزينة والإدارة', 'FORBIDDEN_TREASURY_PERMISSION');
  }
  const repActor = isRep ? await getRepresentativeByUserId(actor.id) : null;
  if (isRep && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  const originalInvoiceId = String(payload?.originalInvoiceId || '').trim();
  if (!originalInvoiceId) {
    throw new AppError(400, 'يجب تحديد فاتورة الشراء الأصلية', 'ORIGINAL_INVOICE_REQUIRED');
  }
  if (!Array.isArray(payload?.items) || payload.items.length === 0) {
    throw new AppError(400, 'يجب تحديد صنف واحد على الأقل في طلب المرتجع', 'EMPTY_RETURN_REQUEST');
  }
  const cleanReason = String(payload?.reason || '').trim();
  if (!cleanReason) {
    throw new AppError(400, 'يرجى كتابة سبب طلب مرتجع المشتريات', 'REASON_REQUIRED');
  }
  const refundType = payload?.refundType === 'cash' ? 'cash' : 'balance';
  const reqDate = payload?.date || todayIso();
  const cleanNotes = String(payload?.notes || '').trim();
  const now = nowIso();
  const reqId = generateServerId('PRR');
  const endpoint = 'POST /api/invoices/purchase-return-requests';
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const out = (await isPgMode())
    ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.request) return { deduplicated: true, request: dup.request };

        const orig = await fetchFullInvoicePg(client, originalInvoiceId);
        if (!orig) throw new AppError(404, 'فاتورة الشراء الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
        if (orig.type !== 'purchase') {
          throw new AppError(400, 'المستند المحدد ليس فاتورة مشتريات', 'INVALID_ORIGINAL_INVOICE_TYPE');
        }
        if (orig.status !== 'confirmed') {
          throw new AppError(409, 'لا يمكن تقديم طلب مرتجع إلا لفاتورة شراء معتمدة', 'INVALID_INVOICE_STATUS');
        }
        if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
          throw new AppError(400, 'بيانات فاتورة الشراء الأصلية غير مكتملة', 'INVALID_ORIGINAL_INVOICE_DATA');
        }
        if (!String(orig.supplierId || '').trim() && !String(orig.supplierName || '').trim()) {
          throw new AppError(400, 'بيانات المورد في فاتورة الشراء الأصلية غير مكتملة', 'ORIGINAL_PARTY_REQUIRED');
        }
        if (refundType === 'balance' && (!orig.supplierId || orig.supplierId === 'general')) {
          throw new AppError(400, 'فاتورة الشراء الأصلية غير مربوطة بمورد مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
        }
        if (isRep && !isRepOwnerOfInvoice(orig, actor, repActor)) {
          throw new AppError(403, 'غير مصرح للمندوب بتقديم طلب مرتجع لفاتورة شراء لا تخصه', 'FORBIDDEN_INVOICE_ACCESS');
        }

        const pendingItemsRes = await client.query(
          `SELECT pri.product_id, pri.quantity
           FROM purchase_return_request_items pri
           JOIN purchase_return_requests pr ON pr.id = pri.request_id
           WHERE pr.original_invoice_id = $1 AND pr.status = 'pending'`,
          [orig.id]
        );
        const pendingByProd = new Map();
        for (const row of pendingItemsRes.rows) {
          pendingByProd.set(row.product_id, round3((pendingByProd.get(row.product_id) || 0) + Number(row.quantity || 0)));
        }

        const returnedMap = orig.returnedQuantityByItem || {};
        const requestedByProd = new Map();
        const normalizedItems = [];
        let grandTotal = 0;

        for (const item of payload.items) {
          const origItem = orig.items.find((it) => it.productId === item.productId);
          if (!origItem) {
            throw new AppError(400, `الصنف ${item.productName || item.productId} غير موجود بفاتورة الشراء الأصلية`, 'ITEM_NOT_IN_INVOICE');
          }
          const qty = round3(item.quantity);
          if (qty <= 0) throw new AppError(400, 'كمية المرتجع المطلوبة يجب أن تكون أكبر من صفر', 'INVALID_QUANTITY');

          const alreadyCommitted = round3(Number(returnedMap[item.productId] || 0));
          const pendingQty = round3(Number(pendingByProd.get(item.productId) || 0));
          const batchQty = round3((requestedByProd.get(item.productId) || 0) + qty);
          if (alreadyCommitted + pendingQty + batchQty > origItem.quantity + 0.0001) {
            const avail = round3(Math.max(0, origItem.quantity - alreadyCommitted - pendingQty));
            throw new AppError(
              400,
              `الكمية المطلوبة للصنف (${origItem.productName}) تتجاوز المتاح للإرجاع (${avail}) بعد احتساب المرتجعات والطلبات المعلقة`,
              'EXCEEDS_RETURNABLE'
            );
          }
          requestedByProd.set(item.productId, batchQty);
          let unitPrice = round2(origItem.unitPrice);
          if (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '') {
            const reqPrice = round2(item.unitPrice);
            if (!Number.isFinite(reqPrice) || reqPrice <= 0) {
              throw new AppError(400, 'سعر المرتجع يجب أن يكون أكبر من صفر', 'INVALID_RETURN_PRICE');
            }
            if (reqPrice > round2(origItem.unitPrice) + 0.01) {
              throw new AppError(400, `سعر المرتجع للصنف (${origItem.productName}) يتجاوز السعر الأصلي (${origItem.unitPrice})`, 'RETURN_PRICE_EXCEEDS_ORIGINAL');
            }
            unitPrice = reqPrice;
          }
          const lineTotal = round2(qty * unitPrice);
          grandTotal = round2(grandTotal + lineTotal);
          normalizedItems.push({
            productId: item.productId,
            productName: origItem.productName || item.productName,
            unit: origItem.unit || item.unit,
            unitFactor: Number(origItem.unitFactor || item.unitFactor || 1),
            quantity: qty,
            unitPrice,
            total: lineTotal,
          });
        }

        const prevRetValRes = await client.query(
          `SELECT COALESCE(SUM(grand_total), 0) AS prev_total FROM invoice_returns WHERE original_invoice_id = $1`,
          [orig.id]
        );
        const prevReturnedVal = round2(Number(prevRetValRes.rows[0]?.prev_total || 0));
        if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
          throw new AppError(400, 'إجمالي قيمة المرتجع يتجاوز إجمالي فاتورة الشراء الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
        }

        const seqNum = Number((await client.query(`SELECT nextval('seq_purchase_return_req_no') AS n`)).rows[0]?.n || 1);
        const requestNumber = `PRR-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;
        const storedCashboxId = hasTreasuryAuthority(actor) && refundType === 'cash' ? (reqCashboxRaw || null) : null;

        const prrLink =
          payload?.linkedRepTransferId || payload?.linkedRepTransferNumber
            ? await resolveOptionalRepTransferPg(client, payload.linkedRepTransferId, payload.linkedRepTransferNumber)
            : { id: orig.linkedRepTransferId || null, number: orig.linkedRepTransferNumber || null };

        await client.query(
          `INSERT INTO purchase_return_requests (id, request_number, date, original_invoice_id, original_invoice_number, supplier_id, supplier_name, warehouse_id, warehouse_name, representative_id, representative_name, requested_by_user_id, requested_by_name, grand_total, refund_type, cashbox_id, linked_rep_transfer_id, linked_rep_transfer_number, reason, notes, status, idempotency_key, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'pending',$21,$22,$22)`,
          [
            reqId,
            requestNumber,
            reqDate,
            orig.id,
            orig.invoiceNumber,
            orig.supplierId || 'general',
            orig.supplierName || 'مورد نقدي',
            orig.warehouseId,
            orig.warehouseName,
            orig.representativeId || repActor?.id || null,
            orig.representativeName || repActor?.name || '',
            actor.id,
            actor.fullName,
            grandTotal,
            refundType,
            storedCashboxId,
            prrLink.id,
            prrLink.number,
            cleanReason,
            cleanNotes,
            scopedIdem || null,
            now,
          ]
        );

        for (let i = 0; i < normalizedItems.length; i++) {
          const it = normalizedItems[i];
          await client.query(
            `INSERT INTO purchase_return_request_items (id, request_id, product_id, product_name, unit, unit_factor, quantity, unit_price, total)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [`${reqId}-ITM-${i + 1}`, reqId, it.productId, it.productName, it.unit, it.unitFactor, it.quantity, it.unitPrice, it.total]
          );
        }

        const created = {
          id: reqId,
          requestNumber,
          date: reqDate,
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          supplierId: orig.supplierId || 'general',
          supplierName: orig.supplierName || 'مورد نقدي',
          warehouseId: orig.warehouseId,
          warehouseName: orig.warehouseName,
          representativeId: orig.representativeId || repActor?.id || undefined,
          representativeName: orig.representativeName || repActor?.name || undefined,
          ...(prrLink.id ? { linkedRepTransferId: prrLink.id, linkedRepTransferNumber: prrLink.number || undefined } : {}),
          requestedByUserId: actor.id,
          requestedByName: actor.fullName,
          items: normalizedItems,
          grandTotal,
          refundType,
          cashboxId: storedCashboxId || undefined,
          reason: cleanReason,
          notes: cleanNotes,
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        };
        await savePgIdempotency(client, scopedIdem, actor, endpoint, { request: created });
        return { deduplicated: false, request: created };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.request) return { deduplicated: true, request: dup.request };

        const orig = db.invoices.find((i) => i.id === originalInvoiceId);
        if (!orig) throw new AppError(404, 'فاتورة الشراء الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
        if (orig.type !== 'purchase') {
          throw new AppError(400, 'المستند المحدد ليس فاتورة مشتريات', 'INVALID_ORIGINAL_INVOICE_TYPE');
        }
        if (orig.status !== 'confirmed') {
          throw new AppError(409, 'لا يمكن تقديم طلب مرتجع إلا لفاتورة شراء معتمدة', 'INVALID_INVOICE_STATUS');
        }
        if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
          throw new AppError(400, 'بيانات فاتورة الشراء الأصلية غير مكتملة', 'INVALID_ORIGINAL_INVOICE_DATA');
        }
        if (!String(orig.supplierId || '').trim() && !String(orig.supplierName || '').trim()) {
          throw new AppError(400, 'بيانات المورد في فاتورة الشراء الأصلية غير مكتملة', 'ORIGINAL_PARTY_REQUIRED');
        }
        if (refundType === 'balance' && (!orig.supplierId || orig.supplierId === 'general')) {
          throw new AppError(400, 'فاتورة الشراء الأصلية غير مربوطة بمورد مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
        }
        if (isRep && !isRepOwnerOfInvoice(orig, actor, repActor)) {
          throw new AppError(403, 'غير مصرح للمندوب بتقديم طلب مرتجع لفاتورة شراء لا تخصه', 'FORBIDDEN_INVOICE_ACCESS');
        }

        if (!Array.isArray(db.purchaseReturnRequests)) db.purchaseReturnRequests = [];
        const pendingByProd = new Map();
        for (const r of db.purchaseReturnRequests) {
          if (r.originalInvoiceId === orig.id && r.status === 'pending') {
            for (const it of r.items || []) {
              pendingByProd.set(it.productId, round3((pendingByProd.get(it.productId) || 0) + Number(it.quantity || 0)));
            }
          }
        }

        const returnedMap = orig.returnedQuantityByItem || {};
        const requestedByProd = new Map();
        const normalizedItems = [];
        let grandTotal = 0;

        for (const item of payload.items) {
          const origItem = orig.items.find((it) => it.productId === item.productId);
          if (!origItem) {
            throw new AppError(400, `الصنف ${item.productName || item.productId} غير موجود بفاتورة الشراء الأصلية`, 'ITEM_NOT_IN_INVOICE');
          }
          const qty = round3(item.quantity);
          if (qty <= 0) throw new AppError(400, 'كمية المرتجع المطلوبة يجب أن تكون أكبر من صفر', 'INVALID_QUANTITY');

          const alreadyCommitted = round3(Number(returnedMap[item.productId] || 0));
          const pendingQty = round3(Number(pendingByProd.get(item.productId) || 0));
          const batchQty = round3((requestedByProd.get(item.productId) || 0) + qty);
          if (alreadyCommitted + pendingQty + batchQty > origItem.quantity + 0.0001) {
            const avail = round3(Math.max(0, origItem.quantity - alreadyCommitted - pendingQty));
            throw new AppError(
              400,
              `الكمية المطلوبة للصنف (${origItem.productName}) تتجاوز المتاح للإرجاع (${avail}) بعد احتساب المرتجعات والطلبات المعلقة`,
              'EXCEEDS_RETURNABLE'
            );
          }
          requestedByProd.set(item.productId, batchQty);
          let unitPrice = round2(origItem.unitPrice);
          if (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '') {
            const reqPrice = round2(item.unitPrice);
            if (!Number.isFinite(reqPrice) || reqPrice <= 0) {
              throw new AppError(400, 'سعر المرتجع يجب أن يكون أكبر من صفر', 'INVALID_RETURN_PRICE');
            }
            if (reqPrice > round2(origItem.unitPrice) + 0.01) {
              throw new AppError(400, `سعر المرتجع للصنف (${origItem.productName}) يتجاوز السعر الأصلي (${origItem.unitPrice})`, 'RETURN_PRICE_EXCEEDS_ORIGINAL');
            }
            unitPrice = reqPrice;
          }
          const lineTotal = round2(qty * unitPrice);
          grandTotal = round2(grandTotal + lineTotal);
          normalizedItems.push({
            productId: item.productId,
            productName: origItem.productName || item.productName,
            unit: origItem.unit || item.unit,
            unitFactor: Number(origItem.unitFactor || item.unitFactor || 1),
            quantity: qty,
            unitPrice,
            total: lineTotal,
          });
        }

        const prevReturnedVal = (db.invoiceReturns || [])
          .filter((r) => r.originalInvoiceId === orig.id)
          .reduce((s, r) => round2(s + Number(r.grandTotal || 0)), 0);
        if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
          throw new AppError(400, 'إجمالي قيمة المرتجع يتجاوز إجمالي فاتورة الشراء الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
        }

        const prrLinkJson =
          payload?.linkedRepTransferId || payload?.linkedRepTransferNumber
            ? resolveOptionalRepTransferJson(db, payload.linkedRepTransferId, payload.linkedRepTransferNumber)
            : { id: orig.linkedRepTransferId || null, number: orig.linkedRepTransferNumber || null };

        const seqNum = nextJsonSequence(db, 'purchaseReturnReqNo', db.purchaseReturnRequests, 'requestNumber', /(\d+)$/);
        const requestNumber = `PRR-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;
        const created = {
          id: reqId,
          requestNumber,
          date: reqDate,
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          supplierId: orig.supplierId || 'general',
          supplierName: orig.supplierName || 'مورد نقدي',
          warehouseId: orig.warehouseId,
          warehouseName: orig.warehouseName,
          representativeId: orig.representativeId || repActor?.id || undefined,
          representativeName: orig.representativeName || repActor?.name || undefined,
          ...(prrLinkJson.id ? { linkedRepTransferId: prrLinkJson.id, linkedRepTransferNumber: prrLinkJson.number || undefined } : {}),
          requestedByUserId: actor.id,
          requestedByName: actor.fullName,
          items: normalizedItems,
          grandTotal,
          refundType,
          cashboxId: hasTreasuryAuthority(actor) && refundType === 'cash' ? (reqCashboxRaw || undefined) : undefined,
          reason: cleanReason,
          notes: cleanNotes,
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        };
        db.purchaseReturnRequests.unshift(created);
        saveJsonIdempotency(scopedIdem, { request: created });
        return { deduplicated: false, request: created };
      });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تقديم طلب مرتجع مشتريات (${out.request.requestNumber}) للفاتورة ${out.request.originalInvoiceNumber}`,
      module: 'المشتريات',
      recordId: out.request.id,
      notes: cleanReason,
    });
  }
  if (!canViewCashboxBalances(actor) && out.request?.cashboxId !== undefined) {
    const sanitized = { ...out.request };
    delete sanitized.cashboxId;
    return sanitized;
  }
  return out.request;
}

export async function approvePurchaseReturnRequest(requestId, payload = {}, actor, idempotencyKey = '') {
  if (!actor || actor.role === 'representative' || actor.role === 'customer') {
    throw new AppError(403, 'اعتماد طلبات مرتجع المشتريات مخصص للإدارة ومسؤولي المشتريات فقط', 'FORBIDDEN_APPROVE_RETURN_REQUEST');
  }
  if (actor.role !== 'admin' && !actor.permissions?.canManagePurchases && !actor.permissions?.canApprove) {
    throw new AppError(403, 'ليس لديك صلاحية اعتماد طلبات مرتجع المشتريات', 'FORBIDDEN_PERMISSION');
  }
  const now = nowIso();
  const retDate = payload?.date || todayIso();
  const approveNotes = String(payload?.notes || '').trim();
  const endpoint = `POST /api/invoices/purchase-return-requests/${requestId}/approve`;
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const out = (await isPgMode())
    ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.request) return { deduplicated: true, ...dup };

        const reqRow = (await client.query(`SELECT * FROM purchase_return_requests WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
        if (!reqRow) throw new AppError(404, 'طلب مرتجع المشتريات غير موجود', 'RETURN_REQUEST_NOT_FOUND');
        if (reqRow.status !== 'pending') {
          throw new AppError(409, `تمت معالجة هذا الطلب مسبقًا (${reqRow.status})`, 'REQUEST_ALREADY_PROCESSED');
        }
        const reqItemRows = (
          await client.query(`SELECT * FROM purchase_return_request_items WHERE request_id = $1`, [requestId])
        ).rows;
        const reqObj = mapPgPurchaseReturnRequestRow(reqRow, reqItemRows);

        const orig = await fetchFullInvoicePg(client, reqObj.originalInvoiceId);
        if (!orig) throw new AppError(404, 'فاتورة الشراء الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
        if (orig.type !== 'purchase' || orig.status !== 'confirmed') {
          throw new AppError(409, 'فاتورة الشراء الأصلية غير صالحة لترحيل المرتجع', 'INVALID_INVOICE_STATUS');
        }
        if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
          throw new AppError(400, 'بيانات فاتورة الشراء الأصلية غير مكتملة', 'INVALID_ORIGINAL_INVOICE_DATA');
        }
        if (!String(orig.supplierId || '').trim() && !String(orig.supplierName || '').trim()) {
          throw new AppError(400, 'بيانات المورد في فاتورة الشراء الأصلية غير مكتملة', 'ORIGINAL_PARTY_REQUIRED');
        }

        const returnedMap = { ...(orig.returnedQuantityByItem || {}) };
        let grandTotal = 0;
        const normalizedItems = [];
        for (const it of reqObj.items) {
          const origItem = orig.items.find((o) => o.productId === it.productId);
          if (!origItem) throw new AppError(400, `الصنف ${it.productName} غير موجود بالفاتورة الأصلية`, 'ITEM_NOT_IN_INVOICE');
          const prevRet = Number(returnedMap[it.productId] || 0);
          if (prevRet + it.quantity > origItem.quantity + 0.0001) {
            throw new AppError(
              409,
              `الكمية المطلوبة للصنف (${origItem.productName}) تتجاوز المتاح للإرجاع (${round3(origItem.quantity - prevRet)})`,
              'EXCEEDS_RETURNABLE'
            );
          }
          returnedMap[it.productId] = round3(prevRet + it.quantity);
          const lineTotal = round2(it.quantity * it.unitPrice);
          grandTotal = round2(grandTotal + lineTotal);
          normalizedItems.push({
            ...it,
            groupId: origItem.groupId || undefined,
            groupName: origItem.groupName || '',
            categoryId: origItem.categoryId || undefined,
            categoryName: origItem.categoryName || '',
            total: lineTotal,
          });
        }

        const stRes = await client.query(`SELECT allow_negative_stock FROM system_settings LIMIT 1`);
        const allowNeg = Boolean(stRes.rows[0]?.allow_negative_stock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
        const refundType = (payload?.refundType || reqObj.refundType) === 'cash' ? 'cash' : 'balance';
        if (refundType === 'cash' && !hasTreasuryAuthority(actor)) {
          throw new AppError(403, 'اعتماد المرتجعات النقدية مخصص للإدارة ومسؤولي الخزائن والحسابات فقط', 'FORBIDDEN_TREASURY_PERMISSION');
        }
        if (refundType === 'balance' && (!orig.supplierId || orig.supplierId === 'general')) {
          throw new AppError(400, 'فاتورة الشراء الأصلية غير مربوطة بمورد مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
        }
        const prevRetValRes = await client.query(
          `SELECT COALESCE(SUM(grand_total), 0) AS prev_total FROM invoice_returns WHERE original_invoice_id = $1`,
          [orig.id]
        );
        const prevReturnedVal = round2(Number(prevRetValRes.rows[0]?.prev_total || 0));
        if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
          throw new AppError(409, 'إجمالي قيمة المرتجع يتجاوز إجمالي الفاتورة الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
        }
        let cashboxId = refundType === 'cash' ? (payload?.cashboxId || reqObj.cashboxId || orig.cashboxId || null) : null;
        let lockedCbRow = null;
        if (refundType === 'cash') {
          if (cashboxId) {
            lockedCbRow = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [cashboxId])).rows[0];
          } else {
            const defCb = (await client.query(`SELECT id FROM cashboxes WHERE COALESCE(is_archived, FALSE) = FALSE AND COALESCE(status, 'active') = 'active' AND COALESCE(subtype, '') NOT IN ('in_transit', 'rep_cashbox', 'employee_cashbox') ORDER BY COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, created_at ASC LIMIT 1`)).rows[0];
            if (defCb?.id) {
              lockedCbRow = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [defCb.id])).rows[0];
            }
          }
          if (!lockedCbRow) {
            throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
          }
          assertReturnCashboxAvailable(lockedCbRow);
          cashboxId = lockedCbRow.id;
        }

        const retId = generateServerId('RET');
        const seqNum = Number((await client.query(`SELECT nextval('seq_purchase_return_no') AS n`)).rows[0]?.n || 1);
        const returnNumber = `RET-PUR-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;
        const whId = orig.warehouseId || reqObj.warehouseId;
        const whRow = (await client.query(`SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1`, [whId])).rows[0];
        const whName = whRow?.name || orig.warehouseName;

        const prLink = {
          id: reqRow.linked_rep_transfer_id || orig.linkedRepTransferId || null,
          number: reqRow.linked_rep_transfer_number || orig.linkedRepTransferNumber || null,
        };
        const prActorCtx = await resolveActorIdentityPgTx(client, actor);
        await client.query(
          `INSERT INTO invoice_returns (id, return_number, type, original_invoice_id, original_invoice_number, date, party_id, party_name, warehouse_id, warehouse_name, grand_total, refund_type, cashbox_id, linked_rep_transfer_id, linked_rep_transfer_number, related_doc_type, related_doc_id, related_doc_number, reason, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
           VALUES ($1,$2,'purchase_return',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          [
            retId,
            returnNumber,
            orig.id,
            orig.invoiceNumber,
            retDate,
            orig.supplierId || reqObj.supplierId || 'general',
            orig.supplierName || reqObj.supplierName || '',
            whId,
            whName,
            grandTotal,
            refundType,
            cashboxId,
            prLink.id,
            prLink.number,
            'purchase',
            orig.id,
            orig.invoiceNumber,
            reqObj.reason,
            approveNotes ? `${reqObj.notes ? reqObj.notes + ' | ' : ''}اعتماد: ${approveNotes}` : (reqObj.notes || `معتمد من طلب ${reqObj.requestNumber}`),
            actor.fullName,
            actor.id || null,
            prActorCtx.actorIdentityId || null,
            prActorCtx.actorEmployeeId || null,
            prActorCtx.actingRole || actor.role || null,
            now,
          ]
        );

        for (let i = 0; i < normalizedItems.length; i++) {
          const it = normalizedItems[i];
          const pMetaRes = !it.categoryName
            ? (await client.query(`SELECT group_id, group_name, category_id, category FROM products WHERE id = $1 LIMIT 1`, [it.productId])).rows[0]
            : null;
          it.groupId = it.groupId || pMetaRes?.group_id || undefined;
          it.groupName = it.groupName || pMetaRes?.group_name || '';
          it.categoryId = it.categoryId || pMetaRes?.category_id || undefined;
          it.categoryName = it.categoryName || pMetaRes?.category || '';
          await client.query(
            `INSERT INTO invoice_return_items (id, return_id, product_id, product_name, group_id, group_name, category_id, category_name, unit, unit_factor, quantity, unit_price, total)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [`${retId}-RITM-${i + 1}`, retId, it.productId, it.productName, it.groupId || null, it.groupName || '', it.categoryId || null, it.categoryName || '', it.unit, it.unitFactor, it.quantity, it.unitPrice, it.total]
          );

          const pRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [it.productId]);
          if (pRes.rows[0]) {
            const stockMap = safeStockMap(pRes.rows[0].stock_per_warehouse);
            const curQty = Number(stockMap[whId] || 0);
            const baseQty = round3(it.quantity * it.unitFactor);
            const nextQty = round3(curQty - baseQty);
            if (nextQty < 0 && !allowNeg) {
              throw new AppError(
                409,
                `لا يمكن خصم مرتجع المشتريات من (${pRes.rows[0].name}): الرصيد المتاح (${curQty}) أقل من المطلوب (${baseQty})`,
                'INSUFFICIENT_STOCK'
              );
            }
            stockMap[whId] = nextQty;
            await client.query(`UPDATE products SET stock_per_warehouse = $1, updated_at = $2 WHERE id = $3`, [JSON.stringify(stockMap), now, it.productId]);

            const mvId = generateServerId('SM');
            await client.query(
              `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'purchase_return',$8,$9,$10,$11,$12,$13,'purchase_return',$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
              [
                mvId,
                mvId,
                retDate,
                it.productId,
                it.productName,
                whId,
                whName,
                baseQty,
                it.unit,
                it.unitFactor,
                it.unitPrice,
                curQty,
                nextQty,
                retId,
                returnNumber,
                `اعتماد طلب مرتجع مشتريات ${reqObj.requestNumber} (${returnNumber}) - السبب: ${reqObj.reason}`,
                actor.fullName,
                actor.id || null,
                prActorCtx.actorIdentityId || null,
                prActorCtx.actorEmployeeId || null,
                prActorCtx.actingRole || actor.role || null,
                now,
              ]
            );
          }
        }

        if (refundType === 'balance') {
          if (orig.supplierId) {
            const sRes = await client.query(`SELECT current_balance FROM suppliers WHERE id = $1 FOR UPDATE`, [orig.supplierId]);
            if (sRes.rows[0]) {
              await client.query(`UPDATE suppliers SET current_balance = $1 WHERE id = $2`, [
                round2(Number(sRes.rows[0].current_balance || 0) - grandTotal),
                orig.supplierId,
              ]);
            }
          }
        } else if (refundType === 'cash' && lockedCbRow) {
          const nextCb = round2(Number(lockedCbRow.current_balance || 0) + grandTotal);
          await client.query(`UPDATE cashboxes SET current_balance = $1 WHERE id = $2`, [nextCb, lockedCbRow.id]);
          const txId = generateServerId('FT');
          await client.query(
            `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, linked_rep_transfer_id, linked_rep_transfer_number, description, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
             VALUES ($1,$2,$3,'income',$4,$5,$6,$7,'استرداد قيمة مرتجع مشتريات نقدي',$8,$9,'purchase_return',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
            [
              txId,
              `TRX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
              retDate,
              grandTotal,
              lockedCbRow.id,
              lockedCbRow.name,
              nextCb,
              orig.supplierId || null,
              orig.supplierName || '',
              retId,
              returnNumber,
              prLink.id,
              prLink.number,
              `تسوية نقدية لاعتماد طلب مرتجع مشتريات ${reqObj.requestNumber} (${returnNumber})`,
              actor.fullName,
              actor.id || null,
              prActorCtx.actorIdentityId || null,
              prActorCtx.actorEmployeeId || null,
              prActorCtx.actingRole || actor.role || null,
              now,
            ]
          );
        }

        await client.query(`UPDATE invoices SET returned_quantity_by_item = $1, updated_at = $2 WHERE id = $3`, [
          JSON.stringify(returnedMap),
          now,
          orig.id,
        ]);

        await client.query(
          `UPDATE purchase_return_requests SET
            status = 'approved',
            refund_type = $1,
            cashbox_id = $2,
            reviewed_by_user_id = $3,
            reviewed_by_name = $4,
            reviewed_at = $5,
            approved_return_id = $6,
            approved_return_number = $7,
            notes = CASE WHEN $8 <> '' THEN $8 ELSE notes END,
            updated_at = $5
           WHERE id = $9`,
          [refundType, cashboxId, actor.id, actor.fullName, now, retId, returnNumber, approveNotes, requestId]
        );

        const updatedReqRow = (await client.query(`SELECT * FROM purchase_return_requests WHERE id = $1`, [requestId])).rows[0];
        const updatedReq = mapPgPurchaseReturnRequestRow(updatedReqRow, reqItemRows);
        const createdReturn = {
          id: retId,
          returnNumber,
          type: 'purchase_return',
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          relatedDocType: 'purchase',
          relatedDocId: orig.id,
          relatedDocNumber: orig.invoiceNumber,
          date: retDate,
          partyId: orig.supplierId || 'general',
          partyName: orig.supplierName || '',
          warehouseId: whId,
          warehouseName: whName,
          ...(orig.representativeId || reqObj.representativeId ? { representativeId: orig.representativeId || reqObj.representativeId } : {}),
          ...(orig.representativeName || reqObj.representativeName ? { representativeName: orig.representativeName || reqObj.representativeName } : {}),
          ...(reqObj.requestedByUserId ? { requestedByUserId: reqObj.requestedByUserId, requestedByName: reqObj.requestedByName } : {}),
          approvedByUserId: actor.id,
          approvedByName: actor.fullName,
          items: normalizedItems,
          grandTotal,
          refundType,
          cashboxId: cashboxId || undefined,
          reason: reqObj.reason,
          notes: approveNotes || reqObj.notes || '',
          createdBy: actor.fullName,
          createdByUserId: actor.id,
          createdAt: now,
        };
        const resultPayload = { request: updatedReq, invoiceReturn: createdReturn };
        await savePgIdempotency(client, scopedIdem, actor, endpoint, resultPayload);
        return { deduplicated: false, ...resultPayload };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.request) return { deduplicated: true, ...dup };

        if (!Array.isArray(db.purchaseReturnRequests)) db.purchaseReturnRequests = [];
        const reqObj = db.purchaseReturnRequests.find((r) => r.id === requestId);
        if (!reqObj) throw new AppError(404, 'طلب مرتجع المشتريات غير موجود', 'RETURN_REQUEST_NOT_FOUND');
        if (reqObj.status !== 'pending') {
          throw new AppError(409, `تمت معالجة هذا الطلب مسبقًا (${reqObj.status})`, 'REQUEST_ALREADY_PROCESSED');
        }

        const orig = db.invoices.find((i) => i.id === reqObj.originalInvoiceId);
        if (!orig) throw new AppError(404, 'فاتورة الشراء الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
        if (orig.type !== 'purchase' || orig.status !== 'confirmed') {
          throw new AppError(409, 'فاتورة الشراء الأصلية غير صالحة لترحيل المرتجع', 'INVALID_INVOICE_STATUS');
        }
        if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
          throw new AppError(400, 'بيانات فاتورة الشراء الأصلية غير مكتملة', 'INVALID_ORIGINAL_INVOICE_DATA');
        }
        if (!String(orig.supplierId || '').trim() && !String(orig.supplierName || '').trim()) {
          throw new AppError(400, 'بيانات المورد في فاتورة الشراء الأصلية غير مكتملة', 'ORIGINAL_PARTY_REQUIRED');
        }

        const returnedMap = { ...(orig.returnedQuantityByItem || {}) };
        let grandTotal = 0;
        const normalizedItems = [];
        for (const it of reqObj.items) {
          const origItem = orig.items.find((o) => o.productId === it.productId);
          if (!origItem) throw new AppError(400, `الصنف ${it.productName} غير موجود بالفاتورة الأصلية`, 'ITEM_NOT_IN_INVOICE');
          const prevRet = Number(returnedMap[it.productId] || 0);
          if (prevRet + it.quantity > origItem.quantity + 0.0001) {
            throw new AppError(
              409,
              `الكمية المطلوبة للصنف (${origItem.productName}) تتجاوز المتاح للإرجاع (${round3(origItem.quantity - prevRet)})`,
              'EXCEEDS_RETURNABLE'
            );
          }
          returnedMap[it.productId] = round3(prevRet + it.quantity);
          const lineTotal = round2(it.quantity * it.unitPrice);
          grandTotal = round2(grandTotal + lineTotal);
          const retProd = (db.products || []).find((p) => p.id === it.productId);
          normalizedItems.push({
            ...it,
            groupId: origItem.groupId || retProd?.groupId || undefined,
            groupName: origItem.groupName || retProd?.groupName || '',
            categoryId: origItem.categoryId || retProd?.categoryId || undefined,
            categoryName: origItem.categoryName || retProd?.category || '',
            total: lineTotal,
          });
        }

        const allowNeg = Boolean(db.settings?.allowNegativeStock) && Boolean(actor?.permissions?.canAllowNegativeInventory);
        const refundType = (payload?.refundType || reqObj.refundType) === 'cash' ? 'cash' : 'balance';
        if (refundType === 'cash' && !hasTreasuryAuthority(actor)) {
          throw new AppError(403, 'اعتماد المرتجعات النقدية مخصص للإدارة ومسؤولي الخزائن والحسابات فقط', 'FORBIDDEN_TREASURY_PERMISSION');
        }
        if (refundType === 'balance' && (!orig.supplierId || orig.supplierId === 'general')) {
          throw new AppError(400, 'فاتورة الشراء الأصلية غير مربوطة بمورد مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
        }
        const prevReturnedVal = (db.invoiceReturns || [])
          .filter((r) => r.originalInvoiceId === orig.id)
          .reduce((s, r) => round2(s + Number(r.grandTotal || 0)), 0);
        if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
          throw new AppError(409, 'إجمالي قيمة المرتجع يتجاوز إجمالي الفاتورة الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
        }
        let cb = null;
        if (refundType === 'cash') {
          const explicitCbId = payload?.cashboxId || reqObj.cashboxId || orig.cashboxId || null;
          cb = explicitCbId
            ? db.cashboxes.find((c) => c.id === explicitCbId)
            : (db.cashboxes || []).find((c) => !c.isArchived && (c.status || 'active') === 'active' && c.isPrimary) ||
              (db.cashboxes || []).find((c) => !c.isArchived && (c.status || 'active') === 'active' && c.isDefault) ||
              (db.cashboxes || []).find((c) => !c.isArchived && (c.status || 'active') === 'active') ||
              db.cashboxes[0];
          assertReturnCashboxAvailable(cb);
        }

        const whId = orig.warehouseId || reqObj.warehouseId;
        const whName = db.warehouses.find((w) => w.id === whId)?.name || orig.warehouseName;
        const retId = generateServerId('RET');
        const seqNum = nextJsonSequence(db, 'purchaseReturnNo', db.invoiceReturns.filter((r) => r.type === 'purchase_return'), 'returnNumber', /(\d+)$/);
        const returnNumber = `RET-PUR-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;

        const prActorCtxJson = resolveActorIdentityJsonTx(db, actor);
        for (const it of normalizedItems) {
          const prod = db.products.find((p) => p.id === it.productId);
          if (prod) {
            const curQty = Number(prod.stockPerWarehouse?.[whId] || 0);
            const baseQty = round3(it.quantity * it.unitFactor);
            const nextQty = round3(curQty - baseQty);
            if (nextQty < 0 && !allowNeg) {
              throw new AppError(
                409,
                `لا يمكن خصم مرتجع المشتريات من (${prod.name}): الرصيد المتاح (${curQty}) أقل من المطلوب (${baseQty})`,
                'INSUFFICIENT_STOCK'
              );
            }
            prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [whId]: nextQty };
            const mvId = generateServerId('SM');
            db.stockMovements.unshift({
              id: mvId,
              movementNumber: mvId,
              date: retDate,
              type: 'purchase_return',
              productId: prod.id,
              productName: prod.name,
              warehouseId: whId,
              warehouseName: whName,
              quantity: baseQty,
              unit: it.unit || prod.baseUnit,
              unitFactor: Number(it.unitFactor || 1),
              unitCost: it.unitPrice,
              balanceBefore: curQty,
              balanceAfter: nextQty,
              relatedDocType: 'purchase_return',
              referenceId: retId,
              referenceNumber: returnNumber,
              notes: `اعتماد طلب مرتجع مشتريات ${reqObj.requestNumber} (${returnNumber}) - السبب: ${reqObj.reason}`,
              createdBy: actor.fullName,
              createdByUserId: actor.id,
              actorIdentityId: prActorCtxJson.actorIdentityId || undefined,
              actorEmployeeId: prActorCtxJson.actorEmployeeId || undefined,
              actingRole: prActorCtxJson.actingRole || actor.role || undefined,
              createdAt: now,
            });
          }
        }

        const prLinkJson = {
          id: reqObj.linkedRepTransferId || orig.linkedRepTransferId || null,
          number: reqObj.linkedRepTransferNumber || orig.linkedRepTransferNumber || null,
        };
        if (refundType === 'balance') {
          if (orig.supplierId) {
            const supp = db.suppliers.find((s) => s.id === orig.supplierId);
            if (supp) supp.currentBalance = round2(Number(supp.currentBalance || 0) - grandTotal);
          }
        } else if (refundType === 'cash' && cb) {
          cb.currentBalance = round2(Number(cb.currentBalance || 0) + grandTotal);
          db.financialTransactions.unshift({
            id: generateServerId('FT'),
            transactionNumber: `TRX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
            date: retDate,
            type: 'income',
            cashboxId: cb.id,
            cashboxName: cb.name,
            balanceAfter: cb.currentBalance,
            amount: grandTotal,
            category: 'استرداد قيمة مرتجع مشتريات نقدي',
            relatedDocType: 'purchase_return',
            relatedDocId: retId,
            relatedDocNumber: returnNumber,
            ...(prLinkJson.id ? { linkedRepTransferId: prLinkJson.id, linkedRepTransferNumber: prLinkJson.number || undefined } : {}),
            partyId: orig.supplierId,
            partyName: orig.supplierName,
            description: `تسوية نقدية لاعتماد طلب مرتجع مشتريات ${reqObj.requestNumber} (${returnNumber})`,
            createdBy: actor.fullName,
            createdByUserId: actor.id,
            actorIdentityId: prActorCtxJson.actorIdentityId || undefined,
            actorEmployeeId: prActorCtxJson.actorEmployeeId || undefined,
            actingRole: prActorCtxJson.actingRole || actor.role || undefined,
            createdAt: now,
          });
        }

        orig.returnedQuantityByItem = returnedMap;
        const createdReturn = {
          id: retId,
          returnNumber,
          type: 'purchase_return',
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          relatedDocType: 'purchase',
          relatedDocId: orig.id,
          relatedDocNumber: orig.invoiceNumber,
          date: retDate,
          partyId: orig.supplierId || 'general',
          partyName: orig.supplierName || '',
          warehouseId: whId,
          warehouseName: whName,
          ...(orig.representativeId || reqObj.representativeId ? { representativeId: orig.representativeId || reqObj.representativeId } : {}),
          ...(orig.representativeName || reqObj.representativeName ? { representativeName: orig.representativeName || reqObj.representativeName } : {}),
          ...(prLinkJson.id ? { linkedRepTransferId: prLinkJson.id, linkedRepTransferNumber: prLinkJson.number || undefined } : {}),
          ...(reqObj.requestedByUserId ? { requestedByUserId: reqObj.requestedByUserId, requestedByName: reqObj.requestedByName } : {}),
          approvedByUserId: actor.id,
          approvedByName: actor.fullName,
          items: normalizedItems,
          grandTotal,
          refundType,
          cashboxId: cb?.id || undefined,
          reason: reqObj.reason,
          notes: approveNotes || reqObj.notes || '',
          createdBy: actor.fullName,
          createdByUserId: actor.id,
          actorIdentityId: prActorCtxJson.actorIdentityId || undefined,
          actorEmployeeId: prActorCtxJson.actorEmployeeId || undefined,
          actingRole: prActorCtxJson.actingRole || actor.role || undefined,
          createdAt: now,
        };
        db.invoiceReturns.unshift(createdReturn);

        reqObj.status = 'approved';
        reqObj.refundType = refundType;
        reqObj.cashboxId = cb?.id || undefined;
        reqObj.reviewedByUserId = actor.id;
        reqObj.reviewedByName = actor.fullName;
        reqObj.reviewedAt = now;
        reqObj.approvedReturnId = retId;
        reqObj.approvedReturnNumber = returnNumber;
        if (approveNotes) reqObj.notes = approveNotes;
        reqObj.updatedAt = now;

        const resultPayload = { request: reqObj, invoiceReturn: createdReturn };
        saveJsonIdempotency(scopedIdem, resultPayload);
        return { deduplicated: false, ...resultPayload };
      });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `اعتماد طلب مرتجع مشتريات (${out.request.requestNumber}) وإنشاء المرتجع (${out.invoiceReturn.returnNumber})`,
      module: 'المشتريات',
      recordId: out.request.id,
      notes: approveNotes || out.request.reason,
    });
  }
  return out;
}

export async function rejectPurchaseReturnRequest(requestId, payload = {}, actor) {
  if (!actor || actor.role === 'representative' || actor.role === 'customer') {
    throw new AppError(403, 'رفض طلبات مرتجع المشتريات مخصص للإدارة ومسؤولي المشتريات فقط', 'FORBIDDEN_REJECT_RETURN_REQUEST');
  }
  if (actor.role !== 'admin' && !actor.permissions?.canManagePurchases && !actor.permissions?.canApprove) {
    throw new AppError(403, 'ليس لديك صلاحية رفض طلبات مرتجع المشتريات', 'FORBIDDEN_PERMISSION');
  }
  const cleanReason = String(payload?.reason || payload?.rejectionReason || '').trim();
  if (!cleanReason) {
    throw new AppError(400, 'يرجى كتابة سبب رفض طلب مرتجع المشتريات', 'REJECTION_REASON_REQUIRED');
  }
  const now = nowIso();

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const updated = (await isPgMode())
    ? await withTransaction(async (client) => {
        const reqRow = (await client.query(`SELECT * FROM purchase_return_requests WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
        if (!reqRow) throw new AppError(404, 'طلب مرتجع المشتريات غير موجود', 'RETURN_REQUEST_NOT_FOUND');
        if (reqRow.status !== 'pending') {
          throw new AppError(409, `تمت معالجة هذا الطلب مسبقًا (${reqRow.status})`, 'REQUEST_ALREADY_PROCESSED');
        }
        await client.query(
          `UPDATE purchase_return_requests SET
            status = 'rejected',
            rejection_reason = $1,
            reviewed_by_user_id = $2,
            reviewed_by_name = $3,
            reviewed_at = $4,
            updated_at = $4
           WHERE id = $5`,
          [cleanReason, actor.id, actor.fullName, now, requestId]
        );
        const updatedRow = (await client.query(`SELECT * FROM purchase_return_requests WHERE id = $1`, [requestId])).rows[0];
        const itemsRows = (await client.query(`SELECT * FROM purchase_return_request_items WHERE request_id = $1`, [requestId])).rows;
        return mapPgPurchaseReturnRequestRow(updatedRow, itemsRows);
      })
    : await withJsonTransaction((db) => {
        const reqObj = (db.purchaseReturnRequests || []).find((r) => r.id === requestId);
        if (!reqObj) throw new AppError(404, 'طلب مرتجع المشتريات غير موجود', 'RETURN_REQUEST_NOT_FOUND');
        if (reqObj.status !== 'pending') {
          throw new AppError(409, `تمت معالجة هذا الطلب مسبقًا (${reqObj.status})`, 'REQUEST_ALREADY_PROCESSED');
        }
        reqObj.status = 'rejected';
        reqObj.rejectionReason = cleanReason;
        reqObj.reviewedByUserId = actor.id;
        reqObj.reviewedByName = actor.fullName;
        reqObj.reviewedAt = now;
        reqObj.updatedAt = now;
        return reqObj;
      });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `رفض طلب مرتجع مشتريات (${updated.requestNumber}) — السبب: ${cleanReason}`,
    module: 'المشتريات',
    recordId: updated.id,
    notes: cleanReason,
  });
  return { request: updated };
}

export async function listSalesReturnRequests(actor = null) {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بعرض طلبات مرتجع المبيعات', 'FORBIDDEN');
  }
  const isRep = actor.role === 'representative';
  const canViewSalesRetReq = Boolean(
    actor.role === 'admin' ||
    actor.permissions?.canManageSales ||
    actor.permissions?.canApprove ||
    actor.permissions?.canManageCashboxes ||
    actor.permissions?.canManageAccounts
  );
  if (!canViewSalesRetReq) {
    return [];
  }
  const repActor = isRep ? await getRepresentativeByUserId(actor.id) : null;
  const redactCashbox = !canViewCashboxBalances(actor);

  let list = [];
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const pool = getPool();
    let reqRes;
    if (isRep) {
      const clauses = ['requested_by_user_id = $1'];
      const params = [actor.id];
      if (repActor?.id) {
        params.push(repActor.id);
        clauses.push(`representative_id = $${params.length}`);
      }
      reqRes = await pool.query(
        `SELECT * FROM sales_return_requests WHERE (${clauses.join(' OR ')}) ORDER BY created_at DESC`,
        params
      );
    } else {
      reqRes = await pool.query(`SELECT * FROM sales_return_requests ORDER BY created_at DESC`);
    }
    if (reqRes.rows.length === 0) return [];
    const reqIds = reqRes.rows.map((r) => r.id);
    const srrParams = [];
    const srrPred = buildPgInPredicate('request_id', reqIds, srrParams);
    const itemsRes = await pool.query(
      `SELECT * FROM sales_return_request_items WHERE ${srrPred}`,
      srrParams
    );
    const itemsMap = new Map();
    for (const it of itemsRes.rows) {
      const arr = itemsMap.get(it.request_id) || [];
      arr.push(it);
      itemsMap.set(it.request_id, arr);
    }
    list = reqRes.rows.map((r) => mapPgSalesReturnRequestRow(r, itemsMap.get(r.id) || []));
  } else {
    const db = readJsonDatabase();
    const all = Array.isArray(db.salesReturnRequests) ? db.salesReturnRequests : [];
    list = isRep
      ? all.filter((r) => r.requestedByUserId === actor.id || (repActor?.id && r.representativeId === repActor.id))
      : all;
  }

  if (redactCashbox) {
    return list.map((r) => {
      const copy = { ...r };
      delete copy.cashboxId;
      return copy;
    });
  }
  return list;
}

export async function createSalesReturnRequest(payload, actor, idempotencyKey = '') {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح للعملاء بإنشاء طلبات مرتجع مبيعات', 'FORBIDDEN');
  }
  const isRep = actor.role === 'representative';
  if (actor.role !== 'admin' && !actor.permissions?.canManageSales) {
    throw new AppError(403, 'ليس لديك صلاحية إنشاء طلب مرتجع مبيعات', 'FORBIDDEN_PERMISSION');
  }
  const reqCashboxRaw =
    payload?.cashboxId !== undefined && payload?.cashboxId !== null ? String(payload.cashboxId).trim() : '';
  if (isRep && reqCashboxRaw !== '') {
    throw new AppError(403, 'غير مصرح للمندوب باختيار خزينة في طلب مرتجع المبيعات؛ تحدد الخزينة عند اعتماد الخزينة/الإدارة', 'FORBIDDEN_REP_CASHBOX_SELECTION');
  }
  if (!hasTreasuryAuthority(actor) && reqCashboxRaw !== '') {
    throw new AppError(403, 'غير مصرح بتحديد خزينة في طلب مرتجع المبيعات لغير مسؤولي الخزينة والإدارة', 'FORBIDDEN_TREASURY_PERMISSION');
  }
  const repActor = isRep ? await getRepresentativeByUserId(actor.id) : null;
  if (isRep && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  const originalInvoiceId = String(payload?.originalInvoiceId || '').trim();
  if (!originalInvoiceId) {
    throw new AppError(400, 'يجب تحديد فاتورة المبيعات الأصلية', 'ORIGINAL_INVOICE_REQUIRED');
  }
  if (!Array.isArray(payload?.items) || payload.items.length === 0) {
    throw new AppError(400, 'يجب تحديد صنف واحد على الأقل في طلب المرتجع', 'EMPTY_RETURN_REQUEST');
  }
  const cleanReason = String(payload?.reason || '').trim();
  if (!cleanReason) {
    throw new AppError(400, 'يرجى كتابة سبب طلب مرتجع المبيعات', 'REASON_REQUIRED');
  }
  const refundType = payload?.refundType === 'balance' ? 'balance' : 'cash';
  const reqDate = payload?.date || todayIso();
  const cleanNotes = String(payload?.notes || '').trim();
  const now = nowIso();
  const reqId = generateServerId('SRR');
  const endpoint = 'POST /api/invoices/sales-return-requests';
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const out = (await isPgMode())
    ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.request) return { deduplicated: true, request: dup.request };

        const orig = await fetchFullInvoicePg(client, originalInvoiceId);
        if (!orig) throw new AppError(404, 'فاتورة المبيعات الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
        if (orig.type !== 'sales') {
          throw new AppError(400, 'المستند المحدد ليس فاتورة مبيعات', 'INVALID_ORIGINAL_INVOICE_TYPE');
        }
        if (orig.status !== 'confirmed') {
          throw new AppError(409, 'لا يمكن تقديم طلب مرتجع إلا لفاتورة مبيعات معتمدة', 'INVALID_INVOICE_STATUS');
        }
        if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
          throw new AppError(400, 'بيانات فاتورة المبيعات الأصلية غير مكتملة', 'INVALID_ORIGINAL_INVOICE_DATA');
        }
        if (!String(orig.customerId || '').trim() && !String(orig.customerName || '').trim()) {
          throw new AppError(400, 'بيانات العميل في فاتورة المبيعات الأصلية غير مكتملة', 'ORIGINAL_PARTY_REQUIRED');
        }
        if (isRep && !isRepOwnerOfInvoice(orig, actor, repActor)) {
          throw new AppError(403, 'غير مصرح للمندوب بتقديم طلب مرتجع لفاتورة مبيعات لا تخصه', 'FORBIDDEN_INVOICE_ACCESS');
        }
        if (refundType === 'balance' && (!orig.customerId || orig.customerId === 'general')) {
          throw new AppError(400, 'الفاتورة الأصلية غير مربوطة بعميل مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
        }

        const pendingItemsRes = await client.query(
          `SELECT sri.product_id, sri.quantity
           FROM sales_return_request_items sri
           JOIN sales_return_requests sr ON sr.id = sri.request_id
           WHERE sr.original_invoice_id = $1 AND sr.status = 'pending'`,
          [orig.id]
        );
        const pendingByProd = new Map();
        for (const row of pendingItemsRes.rows) {
          pendingByProd.set(row.product_id, round3((pendingByProd.get(row.product_id) || 0) + Number(row.quantity || 0)));
        }

        const returnedMap = orig.returnedQuantityByItem || {};
        const requestedByProd = new Map();
        const normalizedItems = [];
        let grandTotal = 0;

        for (const item of payload.items) {
          const origItem = orig.items.find((it) => it.productId === item.productId);
          if (!origItem) {
            throw new AppError(400, `الصنف ${item.productName || item.productId} غير موجود بفاتورة المبيعات الأصلية`, 'ITEM_NOT_IN_INVOICE');
          }
          const qty = round3(item.quantity);
          if (!Number.isFinite(qty) || qty <= 0) {
            throw new AppError(400, 'كمية المرتجع المطلوبة يجب أن تكون أكبر من صفر', 'INVALID_QUANTITY');
          }

          const alreadyCommitted = round3(Number(returnedMap[item.productId] || 0));
          const pendingQty = round3(Number(pendingByProd.get(item.productId) || 0));
          const batchQty = round3((requestedByProd.get(item.productId) || 0) + qty);
          if (alreadyCommitted + pendingQty + batchQty > origItem.quantity + 0.0001) {
            const avail = round3(Math.max(0, origItem.quantity - alreadyCommitted - pendingQty));
            throw new AppError(
              400,
              `الكمية المطلوبة للصنف (${origItem.productName}) تتجاوز المتاح للإرجاع (${avail}) بعد احتساب المرتجعات والطلبات المعلقة`,
              'EXCEEDS_RETURNABLE'
            );
          }
          requestedByProd.set(item.productId, batchQty);

          let unitPrice = round2(origItem.unitPrice);
          if (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '') {
            const reqPrice = round2(item.unitPrice);
            if (!Number.isFinite(reqPrice) || reqPrice <= 0) {
              throw new AppError(400, 'سعر المرتجع يجب أن يكون أكبر من صفر', 'INVALID_RETURN_PRICE');
            }
            if (reqPrice > round2(origItem.unitPrice) + 0.01) {
              throw new AppError(400, `سعر المرتجع للصنف (${origItem.productName}) يتجاوز سعر البيع الأصلي (${origItem.unitPrice})`, 'RETURN_PRICE_EXCEEDS_ORIGINAL');
            }
            unitPrice = reqPrice;
          }
          const lineTotal = round2(qty * unitPrice);
          grandTotal = round2(grandTotal + lineTotal);
          normalizedItems.push({
            productId: item.productId,
            productName: origItem.productName || item.productName,
            unit: origItem.unit || item.unit,
            unitFactor: Number(origItem.unitFactor || item.unitFactor || 1),
            quantity: qty,
            unitPrice,
            total: lineTotal,
          });
        }

        const prevRetValRes = await client.query(
          `SELECT COALESCE(SUM(grand_total), 0) AS prev_total FROM invoice_returns WHERE original_invoice_id = $1`,
          [orig.id]
        );
        const prevReturnedVal = round2(Number(prevRetValRes.rows[0]?.prev_total || 0));
        if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
          throw new AppError(400, 'إجمالي قيمة طلب المرتجع يتجاوز إجمالي الفاتورة الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
        }

        const seqNum = Number((await client.query(`SELECT nextval('seq_sales_return_req_no') AS n`)).rows[0]?.n || 1);
        const requestNumber = `SRR-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;
        const storedCashboxId = hasTreasuryAuthority(actor) && refundType === 'cash' ? (reqCashboxRaw || null) : null;

        const srrLink =
          payload?.linkedRepTransferId || payload?.linkedRepTransferNumber
            ? await resolveOptionalRepTransferPg(client, payload.linkedRepTransferId, payload.linkedRepTransferNumber)
            : { id: orig.linkedRepTransferId || null, number: orig.linkedRepTransferNumber || null };

        await client.query(
          `INSERT INTO sales_return_requests (id, request_number, date, original_invoice_id, original_invoice_number, customer_id, customer_name, warehouse_id, warehouse_name, representative_id, representative_name, requested_by_user_id, requested_by_name, grand_total, refund_type, cashbox_id, linked_rep_transfer_id, linked_rep_transfer_number, reason, notes, status, idempotency_key, created_at, updated_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,'pending',$21,$22,$22)`,
          [
            reqId,
            requestNumber,
            reqDate,
            orig.id,
            orig.invoiceNumber,
            orig.customerId || 'general',
            orig.customerName || 'عميل نقدي',
            orig.warehouseId,
            orig.warehouseName,
            orig.representativeId || repActor?.id || null,
            orig.representativeName || repActor?.name || '',
            actor.id,
            actor.fullName,
            grandTotal,
            refundType,
            storedCashboxId,
            srrLink.id,
            srrLink.number,
            cleanReason,
            cleanNotes,
            scopedIdem || null,
            now,
          ]
        );

        for (let i = 0; i < normalizedItems.length; i++) {
          const it = normalizedItems[i];
          await client.query(
            `INSERT INTO sales_return_request_items (id, request_id, product_id, product_name, unit, unit_factor, quantity, unit_price, total)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
            [`${reqId}-ITM-${i + 1}`, reqId, it.productId, it.productName, it.unit, it.unitFactor, it.quantity, it.unitPrice, it.total]
          );
        }

        const created = {
          id: reqId,
          requestNumber,
          date: reqDate,
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          customerId: orig.customerId || 'general',
          customerName: orig.customerName || 'عميل نقدي',
          warehouseId: orig.warehouseId,
          warehouseName: orig.warehouseName,
          representativeId: orig.representativeId || repActor?.id || undefined,
          representativeName: orig.representativeName || repActor?.name || undefined,
          ...(srrLink.id ? { linkedRepTransferId: srrLink.id, linkedRepTransferNumber: srrLink.number || undefined } : {}),
          requestedByUserId: actor.id,
          requestedByName: actor.fullName,
          items: normalizedItems,
          grandTotal,
          refundType,
          ...(storedCashboxId ? { cashboxId: storedCashboxId } : {}),
          reason: cleanReason,
          notes: cleanNotes,
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        };
        await savePgIdempotency(client, scopedIdem, actor, endpoint, { request: created });
        return { deduplicated: false, request: created };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.request) return { deduplicated: true, request: dup.request };

        const orig = db.invoices.find((i) => i.id === originalInvoiceId);
        if (!orig) throw new AppError(404, 'فاتورة المبيعات الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
        if (orig.type !== 'sales') {
          throw new AppError(400, 'المستند المحدد ليس فاتورة مبيعات', 'INVALID_ORIGINAL_INVOICE_TYPE');
        }
        if (orig.status !== 'confirmed') {
          throw new AppError(409, 'لا يمكن تقديم طلب مرتجع إلا لفاتورة مبيعات معتمدة', 'INVALID_INVOICE_STATUS');
        }
        if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
          throw new AppError(400, 'بيانات فاتورة المبيعات الأصلية غير مكتملة', 'INVALID_ORIGINAL_INVOICE_DATA');
        }
        if (!String(orig.customerId || '').trim() && !String(orig.customerName || '').trim()) {
          throw new AppError(400, 'بيانات العميل في فاتورة المبيعات الأصلية غير مكتملة', 'ORIGINAL_PARTY_REQUIRED');
        }
        if (isRep && !isRepOwnerOfInvoice(orig, actor, repActor)) {
          throw new AppError(403, 'غير مصرح للمندوب بتقديم طلب مرتجع لفاتورة مبيعات لا تخصه', 'FORBIDDEN_INVOICE_ACCESS');
        }
        if (refundType === 'balance' && (!orig.customerId || orig.customerId === 'general')) {
          throw new AppError(400, 'الفاتورة الأصلية غير مربوطة بعميل مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
        }

        if (!Array.isArray(db.salesReturnRequests)) db.salesReturnRequests = [];
        const pendingByProd = new Map();
        for (const r of db.salesReturnRequests) {
          if (r.originalInvoiceId === orig.id && r.status === 'pending') {
            for (const it of r.items || []) {
              pendingByProd.set(it.productId, round3((pendingByProd.get(it.productId) || 0) + Number(it.quantity || 0)));
            }
          }
        }

        const returnedMap = orig.returnedQuantityByItem || {};
        const requestedByProd = new Map();
        const normalizedItems = [];
        let grandTotal = 0;

        for (const item of payload.items) {
          const origItem = orig.items.find((it) => it.productId === item.productId);
          if (!origItem) {
            throw new AppError(400, `الصنف ${item.productName || item.productId} غير موجود بفاتورة المبيعات الأصلية`, 'ITEM_NOT_IN_INVOICE');
          }
          const qty = round3(item.quantity);
          if (!Number.isFinite(qty) || qty <= 0) {
            throw new AppError(400, 'كمية المرتجع المطلوبة يجب أن تكون أكبر من صفر', 'INVALID_QUANTITY');
          }

          const alreadyCommitted = round3(Number(returnedMap[item.productId] || 0));
          const pendingQty = round3(Number(pendingByProd.get(item.productId) || 0));
          const batchQty = round3((requestedByProd.get(item.productId) || 0) + qty);
          if (alreadyCommitted + pendingQty + batchQty > origItem.quantity + 0.0001) {
            const avail = round3(Math.max(0, origItem.quantity - alreadyCommitted - pendingQty));
            throw new AppError(
              400,
              `الكمية المطلوبة للصنف (${origItem.productName}) تتجاوز المتاح للإرجاع (${avail}) بعد احتساب المرتجعات والطلبات المعلقة`,
              'EXCEEDS_RETURNABLE'
            );
          }
          requestedByProd.set(item.productId, batchQty);

          let unitPrice = round2(origItem.unitPrice);
          if (item.unitPrice !== undefined && item.unitPrice !== null && item.unitPrice !== '') {
            const reqPrice = round2(item.unitPrice);
            if (!Number.isFinite(reqPrice) || reqPrice <= 0) {
              throw new AppError(400, 'سعر المرتجع يجب أن يكون أكبر من صفر', 'INVALID_RETURN_PRICE');
            }
            if (reqPrice > round2(origItem.unitPrice) + 0.01) {
              throw new AppError(400, `سعر المرتجع للصنف (${origItem.productName}) يتجاوز سعر البيع الأصلي (${origItem.unitPrice})`, 'RETURN_PRICE_EXCEEDS_ORIGINAL');
            }
            unitPrice = reqPrice;
          }
          const lineTotal = round2(qty * unitPrice);
          grandTotal = round2(grandTotal + lineTotal);
          normalizedItems.push({
            productId: item.productId,
            productName: origItem.productName || item.productName,
            unit: origItem.unit || item.unit,
            unitFactor: Number(origItem.unitFactor || item.unitFactor || 1),
            quantity: qty,
            unitPrice,
            total: lineTotal,
          });
        }

        const prevReturnedVal = (db.invoiceReturns || [])
          .filter((r) => r.originalInvoiceId === orig.id)
          .reduce((s, r) => round2(s + Number(r.grandTotal || 0)), 0);
        if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
          throw new AppError(400, 'إجمالي قيمة طلب المرتجع يتجاوز إجمالي الفاتورة الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
        }

        const srrLinkJson =
          payload?.linkedRepTransferId || payload?.linkedRepTransferNumber
            ? resolveOptionalRepTransferJson(db, payload.linkedRepTransferId, payload.linkedRepTransferNumber)
            : { id: orig.linkedRepTransferId || null, number: orig.linkedRepTransferNumber || null };

        const seqNum = nextJsonSequence(db, 'salesReturnReqNo', db.salesReturnRequests, 'requestNumber', /(\d+)$/);
        const requestNumber = `SRR-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;
        const storedCashboxId = hasTreasuryAuthority(actor) && refundType === 'cash' ? (reqCashboxRaw || undefined) : undefined;
        const created = {
          id: reqId,
          requestNumber,
          date: reqDate,
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          customerId: orig.customerId || 'general',
          customerName: orig.customerName || 'عميل نقدي',
          warehouseId: orig.warehouseId,
          warehouseName: orig.warehouseName,
          representativeId: orig.representativeId || repActor?.id || undefined,
          representativeName: orig.representativeName || repActor?.name || undefined,
          ...(srrLinkJson.id ? { linkedRepTransferId: srrLinkJson.id, linkedRepTransferNumber: srrLinkJson.number || undefined } : {}),
          requestedByUserId: actor.id,
          requestedByName: actor.fullName,
          items: normalizedItems,
          grandTotal,
          refundType,
          ...(storedCashboxId ? { cashboxId: storedCashboxId } : {}),
          reason: cleanReason,
          notes: cleanNotes,
          status: 'pending',
          createdAt: now,
          updatedAt: now,
        };
        db.salesReturnRequests.unshift(created);
        saveJsonIdempotency(scopedIdem, { request: created });
        return { deduplicated: false, request: created };
      });

  if (!out.deduplicated) {
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `تقديم طلب مرتجع مبيعات (${out.request.requestNumber}) للفاتورة ${out.request.originalInvoiceNumber}`,
      module: 'المبيعات',
      recordId: out.request.id,
      notes: cleanReason,
    });
  }
  if (!canViewCashboxBalances(actor) && out.request?.cashboxId !== undefined) {
    const sanitized = { ...out.request };
    delete sanitized.cashboxId;
    return sanitized;
  }
  return out.request;
}

export async function approveSalesReturnRequest(requestId, payload = {}, actor, idempotencyKey = '') {
  if (!actor || actor.role === 'customer') {
    throw new AppError(403, 'غير مصرح لك باعتماد طلب مرتجع المبيعات', 'FORBIDDEN_APPROVE_RETURN_REQUEST');
  }
  const isRepApprover = actor.role === 'representative';
  if (
    !isRepApprover &&
    actor.role !== 'admin' &&
    !actor.permissions?.canManageSales &&
    !actor.permissions?.canApprove &&
    !hasTreasuryAuthority(actor)
  ) {
    throw new AppError(403, 'ليس لديك صلاحية اعتماد طلبات مرتجع المبيعات', 'FORBIDDEN_PERMISSION');
  }
  const repActor = isRepApprover ? await getRepresentativeByUserId(actor.id) : null;
  if (isRepApprover && !repActor) {
    throw new AppError(403, 'حساب المندوب غير مربوط بملف مندوب مسجل', 'REP_PROFILE_REQUIRED');
  }

  const now = nowIso();
  const retDate = payload?.date || todayIso();
  const approveNotes = String(payload?.notes || '').trim();
  const endpoint = `POST /api/invoices/sales-return-requests/${requestId}/approve`;
  const scopedIdem = buildScopedIdemKey(endpoint, actor, idempotencyKey);

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const out = (await isPgMode())
    ? await withTransaction(async (client) => {
        const dup = await findPgIdempotency(client, scopedIdem);
        if (dup?.request) return { deduplicated: true, ...dup };

        const reqRow = (await client.query(`SELECT * FROM sales_return_requests WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
        if (!reqRow) throw new AppError(404, 'طلب مرتجع المبيعات غير موجود', 'RETURN_REQUEST_NOT_FOUND');
        if (reqRow.status !== 'pending') {
          throw new AppError(409, `تمت معالجة هذا الطلب مسبقًا (${reqRow.status})`, 'REQUEST_ALREADY_PROCESSED');
        }
        const reqItemRows = (
          await client.query(`SELECT * FROM sales_return_request_items WHERE request_id = $1`, [requestId])
        ).rows;
        const reqObj = mapPgSalesReturnRequestRow(reqRow, reqItemRows);
        if (isRepApprover && (!reqObj.representativeId || reqObj.representativeId !== repActor.id)) {
          throw new AppError(403, 'يمكن للمندوب اعتماد طلبات مرتجعات فواتيره هو فقط', 'FORBIDDEN_RETURN_OWNERSHIP');
        }

        const orig = await fetchFullInvoicePg(client, reqObj.originalInvoiceId);
        if (!orig) throw new AppError(404, 'فاتورة المبيعات الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
        if (orig.type !== 'sales' || orig.status !== 'confirmed') {
          throw new AppError(409, 'فاتورة المبيعات الأصلية غير صالحة لترحيل المرتجع', 'INVALID_INVOICE_STATUS');
        }
        if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
          throw new AppError(400, 'بيانات فاتورة المبيعات الأصلية غير مكتملة', 'INVALID_ORIGINAL_INVOICE_DATA');
        }
        if (!String(orig.customerId || '').trim() && !String(orig.customerName || '').trim()) {
          throw new AppError(400, 'بيانات العميل في فاتورة المبيعات الأصلية غير مكتملة', 'ORIGINAL_PARTY_REQUIRED');
        }
        if (isRepApprover && !isRepOwnerOfInvoice(orig, actor, repActor)) {
          throw new AppError(403, 'يمكن للمندوب اعتماد مرتجع فاتورة تخصه فقط', 'FORBIDDEN_INVOICE_ACCESS');
        }

        // Representatives may approve only their own sales-return requests, as a customer-balance
        // credit. Cash refunds remain restricted to treasury-authorized staff.
        const refundType = isRepApprover
          ? 'balance'
          : ((payload?.refundType || reqObj.refundType) === 'cash' ? 'cash' : 'balance');
        if (refundType === 'cash' && !hasTreasuryAuthority(actor)) {
          throw new AppError(403, 'اعتماد المرتجعات النقدية مخصص للإدارة ومسؤولي الخزائن والحسابات فقط', 'FORBIDDEN_TREASURY_PERMISSION');
        }
        if (refundType === 'balance' && (!orig.customerId || orig.customerId === 'general')) {
          throw new AppError(400, 'الفاتورة الأصلية غير مربوطة بعميل مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
        }

        const returnedMap = { ...(orig.returnedQuantityByItem || {}) };
        let grandTotal = 0;
        const normalizedItems = [];
        for (const it of reqObj.items) {
          const origItem = orig.items.find((o) => o.productId === it.productId);
          if (!origItem) throw new AppError(400, `الصنف ${it.productName} غير موجود بالفاتورة الأصلية`, 'ITEM_NOT_IN_INVOICE');
          const prevRet = Number(returnedMap[it.productId] || 0);
          if (prevRet + it.quantity > origItem.quantity + 0.0001) {
            throw new AppError(
              409,
              `الكمية المطلوبة للصنف (${origItem.productName}) تتجاوز المتاح للإرجاع (${round3(origItem.quantity - prevRet)})`,
              'EXCEEDS_RETURNABLE'
            );
          }
          returnedMap[it.productId] = round3(prevRet + it.quantity);
          const lineTotal = round2(it.quantity * it.unitPrice);
          grandTotal = round2(grandTotal + lineTotal);
          normalizedItems.push({
            ...it,
            groupId: origItem.groupId || undefined,
            groupName: origItem.groupName || '',
            categoryId: origItem.categoryId || undefined,
            categoryName: origItem.categoryName || '',
            total: lineTotal,
          });
        }

        const prevRetValRes = await client.query(
          `SELECT COALESCE(SUM(grand_total), 0) AS prev_total FROM invoice_returns WHERE original_invoice_id = $1`,
          [orig.id]
        );
        const prevReturnedVal = round2(Number(prevRetValRes.rows[0]?.prev_total || 0));
        if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
          throw new AppError(409, 'إجمالي قيمة المرتجع يتجاوز إجمالي الفاتورة الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
        }

        let cashboxId = null;
        let cbRow = null;
        if (refundType === 'cash') {
          const explicitCbId = payload?.cashboxId || reqObj.cashboxId || null;
          if (explicitCbId) {
            cbRow = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [explicitCbId])).rows[0];
            if (!cbRow) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
          } else {
            const defCb = (await client.query(`SELECT id FROM cashboxes WHERE COALESCE(is_archived, FALSE) = FALSE AND COALESCE(status, 'active') = 'active' AND COALESCE(subtype, '') NOT IN ('in_transit', 'rep_cashbox', 'employee_cashbox') ORDER BY COALESCE(is_primary, FALSE) DESC, COALESCE(is_default, FALSE) DESC, created_at ASC LIMIT 1`)).rows[0];
            if (!defCb) throw new AppError(404, 'لا توجد خزينة متاحة للتسوية النقدية', 'CASHBOX_NOT_FOUND');
            cbRow = (await client.query(`SELECT * FROM cashboxes WHERE id = $1 FOR UPDATE`, [defCb.id])).rows[0];
          }
          assertReturnCashboxAvailable(cbRow);
          cashboxId = cbRow.id;
          const currentCbBal = round2(Number(cbRow.current_balance || 0));
          if (currentCbBal < grandTotal) {
            throw new AppError(
              409,
              `رصيد الخزينة (${cbRow.name || cbRow.id}) الحالي (${currentCbBal}) لا يكفي لصرف مرتجع المبيعات النقدي بقيمة (${grandTotal})`,
              'INSUFFICIENT_CASHBOX'
            );
          }
        }

        const retId = generateServerId('RET');
        const seqNum = Number((await client.query(`SELECT nextval('seq_sales_return_no') AS n`)).rows[0]?.n || 1);
        const returnNumber = `RET-SAL-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;
        const whId = orig.warehouseId || reqObj.warehouseId;
        const whRow = (await client.query(`SELECT id, name FROM warehouses WHERE id = $1 LIMIT 1`, [whId])).rows[0];
        const whName = whRow?.name || orig.warehouseName;

        const srLink = {
          id: reqRow.linked_rep_transfer_id || orig.linkedRepTransferId || null,
          number: reqRow.linked_rep_transfer_number || orig.linkedRepTransferNumber || null,
        };
        const srActorCtx = await resolveActorIdentityPgTx(client, actor);
        await client.query(
          `INSERT INTO invoice_returns (id, return_number, type, original_invoice_id, original_invoice_number, date, party_id, party_name, warehouse_id, warehouse_name, grand_total, refund_type, cashbox_id, linked_rep_transfer_id, linked_rep_transfer_number, related_doc_type, related_doc_id, related_doc_number, reason, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
           VALUES ($1,$2,'sales_return',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25)`,
          [
            retId,
            returnNumber,
            orig.id,
            orig.invoiceNumber,
            retDate,
            orig.customerId || reqObj.customerId || 'general',
            orig.customerName || reqObj.customerName || '',
            whId,
            whName,
            grandTotal,
            refundType,
            cashboxId,
            srLink.id,
            srLink.number,
            'sales',
            orig.id,
            orig.invoiceNumber,
            reqObj.reason,
            approveNotes ? `${reqObj.notes ? reqObj.notes + ' | ' : ''}اعتماد: ${approveNotes}` : (reqObj.notes || `معتمد من طلب ${reqObj.requestNumber}`),
            actor.fullName,
            actor.id || null,
            srActorCtx.actorIdentityId || null,
            srActorCtx.actorEmployeeId || null,
            srActorCtx.actingRole || actor.role || null,
            now,
          ]
        );

        for (let i = 0; i < normalizedItems.length; i++) {
          const it = normalizedItems[i];
          const pMetaRes = !it.categoryName
            ? (await client.query(`SELECT group_id, group_name, category_id, category FROM products WHERE id = $1 LIMIT 1`, [it.productId])).rows[0]
            : null;
          it.groupId = it.groupId || pMetaRes?.group_id || undefined;
          it.groupName = it.groupName || pMetaRes?.group_name || '';
          it.categoryId = it.categoryId || pMetaRes?.category_id || undefined;
          it.categoryName = it.categoryName || pMetaRes?.category || '';
          await client.query(
            `INSERT INTO invoice_return_items (id, return_id, product_id, product_name, group_id, group_name, category_id, category_name, unit, unit_factor, quantity, unit_price, total)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
            [`${retId}-RITM-${i + 1}`, retId, it.productId, it.productName, it.groupId || null, it.groupName || '', it.categoryId || null, it.categoryName || '', it.unit, it.unitFactor, it.quantity, it.unitPrice, it.total]
          );

          const pRes = await client.query(`SELECT * FROM products WHERE id = $1 FOR UPDATE`, [it.productId]);
          if (pRes.rows[0]) {
            const stockMap = safeStockMap(pRes.rows[0].stock_per_warehouse);
            const curQty = Number(stockMap[whId] || 0);
            const baseQty = round3(it.quantity * it.unitFactor);
            const nextQty = round3(curQty + baseQty);
            stockMap[whId] = nextQty;
            await client.query(`UPDATE products SET stock_per_warehouse = $1, updated_at = $2 WHERE id = $3`, [JSON.stringify(stockMap), now, it.productId]);

            const mvId = generateServerId('SM');
            await client.query(
              `INSERT INTO stock_movements (id, movement_number, date, product_id, product_name, warehouse_id, warehouse_name, movement_type, quantity, unit, unit_factor, unit_cost, balance_before, balance_after, related_doc_type, related_doc_id, related_doc_number, notes, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,'sale_return',$8,$9,$10,$11,$12,$13,'sales_return',$14,$15,$16,$17,$18,$19,$20,$21,$22)`,
              [
                mvId,
                mvId,
                retDate,
                it.productId,
                it.productName,
                whId,
                whName,
                baseQty,
                it.unit,
                it.unitFactor,
                it.unitPrice,
                curQty,
                nextQty,
                retId,
                returnNumber,
                `اعتماد طلب مرتجع مبيعات ${reqObj.requestNumber} (${returnNumber}) - السبب: ${reqObj.reason}`,
                actor.fullName,
                actor.id || null,
                srActorCtx.actorIdentityId || null,
                srActorCtx.actorEmployeeId || null,
                srActorCtx.actingRole || actor.role || null,
                now,
              ]
            );
          }
        }

        if (refundType === 'balance') {
          if (orig.customerId) {
            const cRes = await client.query(`SELECT current_balance FROM customers WHERE id = $1 FOR UPDATE`, [orig.customerId]);
            if (cRes.rows[0]) {
              await client.query(`UPDATE customers SET current_balance = $1 WHERE id = $2`, [
                round2(Number(cRes.rows[0].current_balance || 0) - grandTotal),
                orig.customerId,
              ]);
            }
          }
        } else if (refundType === 'cash' && cbRow) {
          const debitRes = await client.query(
            `UPDATE cashboxes SET current_balance = current_balance - $1 WHERE id = $2 AND current_balance >= $1 RETURNING current_balance`,
            [grandTotal, cbRow.id]
          );
          if (debitRes.rowCount === 0) {
            throw new AppError(
              409,
              `رصيد الخزينة (${cbRow.name || cbRow.id}) لا يكفي لصرف مرتجع المبيعات النقدي بقيمة (${grandTotal})`,
              'INSUFFICIENT_CASHBOX'
            );
          }
          const nextCb = round2(Number(debitRes.rows[0]?.current_balance || 0));
          const txId = generateServerId('FT');
          await client.query(
            `INSERT INTO financial_transactions (id, transaction_number, date, type, amount, cashbox_id, cashbox_name, balance_after, category, related_entity_id, related_entity_name, related_doc_type, related_doc_id, related_doc_number, linked_rep_transfer_id, linked_rep_transfer_number, description, created_by, created_by_user_id, actor_identity_id, actor_employee_id, acting_role, created_at)
             VALUES ($1,$2,$3,'sales_return_refund',$4,$5,$6,$7,'رد قيمة مرتجع مبيعات نقدي',$8,$9,'sales_return',$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
            [
              txId,
              `TRX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
              retDate,
              grandTotal,
              cbRow.id,
              cbRow.name,
              nextCb,
              orig.customerId || null,
              orig.customerName || '',
              retId,
              returnNumber,
              srLink.id,
              srLink.number,
              `تسوية نقدية لاعتماد طلب مرتجع مبيعات ${reqObj.requestNumber} (${returnNumber})`,
              actor.fullName,
              actor.id || null,
              srActorCtx.actorIdentityId || null,
              srActorCtx.actorEmployeeId || null,
              srActorCtx.actingRole || actor.role || null,
              now,
            ]
          );
        }

        await client.query(`UPDATE invoices SET returned_quantity_by_item = $1, updated_at = $2 WHERE id = $3`, [
          JSON.stringify(returnedMap),
          now,
          orig.id,
        ]);
        if (orig.customerId) {
          await syncCustomerPriceHistoryCachePgTx(client, orig.customerId, now);
        }

        await client.query(
          `UPDATE sales_return_requests SET
            status = 'approved',
            refund_type = $1,
            cashbox_id = $2,
            reviewed_by_user_id = $3,
            reviewed_by_name = $4,
            reviewed_at = $5,
            approved_return_id = $6,
            approved_return_number = $7,
            notes = CASE WHEN $8 <> '' THEN $8 ELSE notes END,
            updated_at = $5
           WHERE id = $9`,
          [refundType, cashboxId, actor.id, actor.fullName, now, retId, returnNumber, approveNotes, requestId]
        );

        const updatedReqRow = (await client.query(`SELECT * FROM sales_return_requests WHERE id = $1`, [requestId])).rows[0];
        const updatedReq = mapPgSalesReturnRequestRow(updatedReqRow, reqItemRows);
        const createdReturn = {
          id: retId,
          returnNumber,
          type: 'sales_return',
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          relatedDocType: 'sales',
          relatedDocId: orig.id,
          relatedDocNumber: orig.invoiceNumber,
          date: retDate,
          partyId: orig.customerId || 'general',
          partyName: orig.customerName || 'عميل نقدي',
          warehouseId: whId,
          warehouseName: whName,
          ...(orig.representativeId || reqObj.representativeId ? { representativeId: orig.representativeId || reqObj.representativeId } : {}),
          ...(orig.representativeName || reqObj.representativeName ? { representativeName: orig.representativeName || reqObj.representativeName } : {}),
          ...(srLink.id ? { linkedRepTransferId: srLink.id, linkedRepTransferNumber: srLink.number || undefined } : {}),
          ...(reqObj.requestedByUserId ? { requestedByUserId: reqObj.requestedByUserId, requestedByName: reqObj.requestedByName } : {}),
          approvedByUserId: actor.id,
          approvedByName: actor.fullName,
          items: normalizedItems,
          grandTotal,
          refundType,
          cashboxId: cashboxId || undefined,
          reason: reqObj.reason,
          notes: approveNotes || reqObj.notes || '',
          createdBy: actor.fullName,
          createdByUserId: actor.id,
          createdAt: now,
        };
        const backInStockTransition = await evaluateBackInStockTransitionsPgTx(client, {
          productIds: normalizedItems.map((it) => it.productId),
          triggerSource: 'sales_return_approved',
          triggerDocId: retId,
          triggerDocNumber: returnNumber,
          actor,
        });
        const resultPayload = { request: updatedReq, invoiceReturn: createdReturn };
        await savePgIdempotency(client, scopedIdem, actor, endpoint, resultPayload);
        return { deduplicated: false, ...resultPayload, backInStockTransition };
      })
    : await withJsonTransaction((db) => {
        const dup = findJsonIdempotency(scopedIdem);
        if (dup?.request) return { deduplicated: true, ...dup };

        if (!Array.isArray(db.salesReturnRequests)) db.salesReturnRequests = [];
        const reqObj = db.salesReturnRequests.find((r) => r.id === requestId);
        if (!reqObj) throw new AppError(404, 'طلب مرتجع المبيعات غير موجود', 'RETURN_REQUEST_NOT_FOUND');
        if (reqObj.status !== 'pending') {
          throw new AppError(409, `تمت معالجة هذا الطلب مسبقًا (${reqObj.status})`, 'REQUEST_ALREADY_PROCESSED');
        }
        if (isRepApprover && (!repActor?.id || reqObj.representativeId !== repActor.id)) {
          throw new AppError(403, 'يمكن للمندوب اعتماد طلبات مرتجعات فواتيره هو فقط', 'FORBIDDEN_RETURN_OWNERSHIP');
        }

        const orig = db.invoices.find((i) => i.id === reqObj.originalInvoiceId);
        if (!orig) throw new AppError(404, 'فاتورة المبيعات الأصلية غير موجودة', 'INVOICE_NOT_FOUND');
        if (orig.type !== 'sales' || orig.status !== 'confirmed') {
          throw new AppError(409, 'فاتورة المبيعات الأصلية غير صالحة لترحيل المرتجع', 'INVALID_INVOICE_STATUS');
        }
        if (!orig.warehouseId || !Array.isArray(orig.items) || orig.items.length === 0) {
          throw new AppError(400, 'بيانات فاتورة المبيعات الأصلية غير مكتملة', 'INVALID_ORIGINAL_INVOICE_DATA');
        }
        if (!String(orig.customerId || '').trim() && !String(orig.customerName || '').trim()) {
          throw new AppError(400, 'بيانات العميل في فاتورة المبيعات الأصلية غير مكتملة', 'ORIGINAL_PARTY_REQUIRED');
        }
        if (isRepApprover && !isRepOwnerOfInvoice(orig, actor, repActor)) {
          throw new AppError(403, 'يمكن للمندوب اعتماد مرتجع فاتورة تخصه فقط', 'FORBIDDEN_INVOICE_ACCESS');
        }

        // Match PostgreSQL policy: representative approvals are always customer-balance credits.
        const refundType = isRepApprover
          ? 'balance'
          : ((payload?.refundType || reqObj.refundType) === 'cash' ? 'cash' : 'balance');
        if (refundType === 'cash' && !hasTreasuryAuthority(actor)) {
          throw new AppError(403, 'اعتماد المرتجعات النقدية مخصص للإدارة ومسؤولي الخزائن والحسابات فقط', 'FORBIDDEN_TREASURY_PERMISSION');
        }
        if (refundType === 'balance' && (!orig.customerId || orig.customerId === 'general')) {
          throw new AppError(400, 'الفاتورة الأصلية غير مربوطة بعميل مسجل لعمل مرتجع على الرصيد', 'ORIGINAL_PARTY_REQUIRED');
        }

        const returnedMap = { ...(orig.returnedQuantityByItem || {}) };
        let grandTotal = 0;
        const normalizedItems = [];
        for (const it of reqObj.items) {
          const origItem = orig.items.find((o) => o.productId === it.productId);
          if (!origItem) throw new AppError(400, `الصنف ${it.productName} غير موجود بالفاتورة الأصلية`, 'ITEM_NOT_IN_INVOICE');
          const prevRet = Number(returnedMap[it.productId] || 0);
          if (prevRet + it.quantity > origItem.quantity + 0.0001) {
            throw new AppError(
              409,
              `الكمية المطلوبة للصنف (${origItem.productName}) تتجاوز المتاح للإرجاع (${round3(origItem.quantity - prevRet)})`,
              'EXCEEDS_RETURNABLE'
            );
          }
          returnedMap[it.productId] = round3(prevRet + it.quantity);
          const lineTotal = round2(it.quantity * it.unitPrice);
          grandTotal = round2(grandTotal + lineTotal);
          const retProd = (db.products || []).find((p) => p.id === it.productId);
          normalizedItems.push({
            ...it,
            groupId: origItem.groupId || retProd?.groupId || undefined,
            groupName: origItem.groupName || retProd?.groupName || '',
            categoryId: origItem.categoryId || retProd?.categoryId || undefined,
            categoryName: origItem.categoryName || retProd?.category || '',
            total: lineTotal,
          });
        }

        const prevReturnedVal = (db.invoiceReturns || [])
          .filter((r) => r.originalInvoiceId === orig.id)
          .reduce((s, r) => round2(s + Number(r.grandTotal || 0)), 0);
        if (round2(prevReturnedVal + grandTotal) > round2(orig.grandTotal) + 0.01) {
          throw new AppError(409, 'إجمالي قيمة المرتجع يتجاوز إجمالي الفاتورة الأصلية', 'RETURN_VALUE_EXCEEDS_INVOICE');
        }

        let cb = null;
        if (refundType === 'cash') {
          const explicitCbId = payload?.cashboxId || reqObj.cashboxId || null;
          cb = explicitCbId
            ? db.cashboxes.find((c) => c.id === explicitCbId)
            : (db.cashboxes || []).find((c) => !c.isArchived && (c.status || 'active') === 'active' && c.isPrimary) ||
              (db.cashboxes || []).find((c) => !c.isArchived && (c.status || 'active') === 'active' && c.isDefault) ||
              (db.cashboxes || []).find((c) => !c.isArchived && (c.status || 'active') === 'active') ||
              db.cashboxes[0];
          if (!cb) throw new AppError(404, 'الخزينة المحددة غير موجودة', 'CASHBOX_NOT_FOUND');
          assertReturnCashboxAvailable(cb);
          const currentCbBal = round2(Number(cb.currentBalance || 0));
          if (currentCbBal < grandTotal) {
            throw new AppError(
              409,
              `رصيد الخزينة (${cb.name || cb.id}) الحالي (${currentCbBal}) لا يكفي لصرف مرتجع المبيعات النقدي بقيمة (${grandTotal})`,
              'INSUFFICIENT_CASHBOX'
            );
          }
        }

        const whId = orig.warehouseId || reqObj.warehouseId;
        const whName = db.warehouses.find((w) => w.id === whId)?.name || orig.warehouseName;
        const retId = generateServerId('RET');
        const seqNum = nextJsonSequence(db, 'salesReturnNo', db.invoiceReturns.filter((r) => r.type === 'sales_return'), 'returnNumber', /(\d+)$/);
        const returnNumber = `RET-SAL-${new Date().getFullYear()}-${String(seqNum).padStart(4, '0')}`;

        const srActorCtxJson = resolveActorIdentityJsonTx(db, actor);
        for (const it of normalizedItems) {
          const prod = db.products.find((p) => p.id === it.productId);
          if (prod) {
            const curQty = Number(prod.stockPerWarehouse?.[whId] || 0);
            const baseQty = round3(it.quantity * it.unitFactor);
            const nextQty = round3(curQty + baseQty);
            prod.stockPerWarehouse = { ...(prod.stockPerWarehouse || {}), [whId]: nextQty };
            const mvId = generateServerId('SM');
            db.stockMovements.unshift({
              id: mvId,
              movementNumber: mvId,
              date: retDate,
              type: 'sale_return',
              productId: prod.id,
              productName: prod.name,
              warehouseId: whId,
              warehouseName: whName,
              quantity: baseQty,
              unit: it.unit || prod.baseUnit,
              unitFactor: Number(it.unitFactor || 1),
              unitCost: it.unitPrice,
              balanceBefore: curQty,
              balanceAfter: nextQty,
              relatedDocType: 'sales_return',
              referenceId: retId,
              referenceNumber: returnNumber,
              notes: `اعتماد طلب مرتجع مبيعات ${reqObj.requestNumber} (${returnNumber}) - السبب: ${reqObj.reason}`,
              createdBy: actor.fullName,
              createdByUserId: actor.id,
              actorIdentityId: srActorCtxJson.actorIdentityId || undefined,
              actorEmployeeId: srActorCtxJson.actorEmployeeId || undefined,
              actingRole: srActorCtxJson.actingRole || actor.role || undefined,
              createdAt: now,
            });
          }
        }

        const srLinkJson = {
          id: reqObj.linkedRepTransferId || orig.linkedRepTransferId || null,
          number: reqObj.linkedRepTransferNumber || orig.linkedRepTransferNumber || null,
        };
        if (refundType === 'balance') {
          if (orig.customerId) {
            const cust = db.customers.find((c) => c.id === orig.customerId);
            if (cust) cust.currentBalance = round2(Number(cust.currentBalance || 0) - grandTotal);
          }
        } else if (refundType === 'cash' && cb) {
          cb.currentBalance = round2(Number(cb.currentBalance || 0) - grandTotal);
          db.financialTransactions.unshift({
            id: generateServerId('FT'),
            transactionNumber: `TRX-${Date.now().toString().slice(-6)}-${Math.floor(Math.random() * 90 + 10)}`,
            date: retDate,
            type: 'sales_return_refund',
            cashboxId: cb.id,
            cashboxName: cb.name,
            balanceAfter: cb.currentBalance,
            amount: grandTotal,
            category: 'رد قيمة مرتجع مبيعات نقدي',
            relatedDocType: 'sales_return',
            relatedDocId: retId,
            relatedDocNumber: returnNumber,
            ...(srLinkJson.id ? { linkedRepTransferId: srLinkJson.id, linkedRepTransferNumber: srLinkJson.number || undefined } : {}),
            partyId: orig.customerId,
            partyName: orig.customerName,
            description: `تسوية نقدية لاعتماد طلب مرتجع مبيعات ${reqObj.requestNumber} (${returnNumber})`,
            createdBy: actor.fullName,
            createdByUserId: actor.id,
            actorIdentityId: srActorCtxJson.actorIdentityId || undefined,
            actorEmployeeId: srActorCtxJson.actorEmployeeId || undefined,
            actingRole: srActorCtxJson.actingRole || actor.role || undefined,
            createdAt: now,
          });
        }

        orig.returnedQuantityByItem = returnedMap;
        const createdReturn = {
          id: retId,
          returnNumber,
          type: 'sales_return',
          originalInvoiceId: orig.id,
          originalInvoiceNumber: orig.invoiceNumber,
          relatedDocType: 'sales',
          relatedDocId: orig.id,
          relatedDocNumber: orig.invoiceNumber,
          date: retDate,
          partyId: orig.customerId || 'general',
          partyName: orig.customerName || 'عميل نقدي',
          warehouseId: whId,
          warehouseName: whName,
          ...(orig.representativeId || reqObj.representativeId ? { representativeId: orig.representativeId || reqObj.representativeId } : {}),
          ...(orig.representativeName || reqObj.representativeName ? { representativeName: orig.representativeName || reqObj.representativeName } : {}),
          ...(srLinkJson.id ? { linkedRepTransferId: srLinkJson.id, linkedRepTransferNumber: srLinkJson.number || undefined } : {}),
          ...(reqObj.requestedByUserId ? { requestedByUserId: reqObj.requestedByUserId, requestedByName: reqObj.requestedByName } : {}),
          approvedByUserId: actor.id,
          approvedByName: actor.fullName,
          items: normalizedItems,
          grandTotal,
          refundType,
          cashboxId: cb?.id || undefined,
          reason: reqObj.reason,
          notes: approveNotes || reqObj.notes || '',
          createdBy: actor.fullName,
          createdByUserId: actor.id,
          actorIdentityId: srActorCtxJson.actorIdentityId || undefined,
          actorEmployeeId: srActorCtxJson.actorEmployeeId || undefined,
          actingRole: srActorCtxJson.actingRole || actor.role || undefined,
          createdAt: now,
        };
        db.invoiceReturns.unshift(createdReturn);
        if (orig.customerId) {
          syncCustomerPriceHistoryCacheJsonTx(db, orig.customerId);
        }

        reqObj.status = 'approved';
        reqObj.refundType = refundType;
        reqObj.cashboxId = cb?.id || undefined;
        reqObj.reviewedByUserId = actor.id;
        reqObj.reviewedByName = actor.fullName;
        reqObj.reviewedAt = now;
        reqObj.approvedReturnId = retId;
        reqObj.approvedReturnNumber = returnNumber;
        if (approveNotes) reqObj.notes = approveNotes;
        reqObj.updatedAt = now;

        const backInStockTransition = evaluateBackInStockTransitionsJsonTx(db, {
          productIds: normalizedItems.map((it) => it.productId),
          triggerSource: 'sales_return_approved',
          triggerDocId: retId,
          triggerDocNumber: returnNumber,
          actor,
        });

        const resultPayload = { request: reqObj, invoiceReturn: createdReturn };
        saveJsonIdempotency(scopedIdem, resultPayload);
        return { deduplicated: false, ...resultPayload, backInStockTransition };
      });

  if (!out.deduplicated) {
    emitBackInStockEvents(out.backInStockTransition, actor);
    await recordAuditLog({
      userId: actor.id,
      userName: actor.fullName,
      action: `اعتماد طلب مرتجع مبيعات (${out.request.requestNumber}) وإنشاء المرتجع (${out.invoiceReturn.returnNumber})`,
      module: 'المبيعات',
      recordId: out.request.id,
      notes: approveNotes || out.request.reason,
    });
  }
  return out;
}

export async function rejectSalesReturnRequest(requestId, payload = {}, actor) {
  if (!actor || actor.role === 'representative' || actor.role === 'customer') {
    throw new AppError(403, 'رفض طلبات مرتجع المبيعات مخصص للإدارة ومسؤولي المبيعات والخزينة فقط', 'FORBIDDEN_REJECT_RETURN_REQUEST');
  }
  if (
    actor.role !== 'admin' &&
    !actor.permissions?.canManageSales &&
    !actor.permissions?.canApprove &&
    !hasTreasuryAuthority(actor)
  ) {
    throw new AppError(403, 'ليس لديك صلاحية رفض طلبات مرتجع المبيعات', 'FORBIDDEN_PERMISSION');
  }
  const cleanReason = String(payload?.reason || payload?.rejectionReason || '').trim();
  if (!cleanReason) {
    throw new AppError(400, 'يرجى كتابة سبب رفض طلب مرتجع المبيعات', 'REJECTION_REASON_REQUIRED');
  }
  const now = nowIso();

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  const updated = (await isPgMode())
    ? await withTransaction(async (client) => {
        const reqRow = (await client.query(`SELECT * FROM sales_return_requests WHERE id = $1 FOR UPDATE`, [requestId])).rows[0];
        if (!reqRow) throw new AppError(404, 'طلب مرتجع المبيعات غير موجود', 'RETURN_REQUEST_NOT_FOUND');
        if (reqRow.status !== 'pending') {
          throw new AppError(409, `تمت معالجة هذا الطلب مسبقًا (${reqRow.status})`, 'REQUEST_ALREADY_PROCESSED');
        }
        await client.query(
          `UPDATE sales_return_requests SET
            status = 'rejected',
            rejection_reason = $1,
            reviewed_by_user_id = $2,
            reviewed_by_name = $3,
            reviewed_at = $4,
            updated_at = $4
           WHERE id = $5`,
          [cleanReason, actor.id, actor.fullName, now, requestId]
        );
        const updatedRow = (await client.query(`SELECT * FROM sales_return_requests WHERE id = $1`, [requestId])).rows[0];
        const itemsRows = (await client.query(`SELECT * FROM sales_return_request_items WHERE request_id = $1`, [requestId])).rows;
        return mapPgSalesReturnRequestRow(updatedRow, itemsRows);
      })
    : await withJsonTransaction((db) => {
        const reqObj = (db.salesReturnRequests || []).find((r) => r.id === requestId);
        if (!reqObj) throw new AppError(404, 'طلب مرتجع المبيعات غير موجود', 'RETURN_REQUEST_NOT_FOUND');
        if (reqObj.status !== 'pending') {
          throw new AppError(409, `تمت معالجة هذا الطلب مسبقًا (${reqObj.status})`, 'REQUEST_ALREADY_PROCESSED');
        }
        reqObj.status = 'rejected';
        reqObj.rejectionReason = cleanReason;
        reqObj.reviewedByUserId = actor.id;
        reqObj.reviewedByName = actor.fullName;
        reqObj.reviewedAt = now;
        reqObj.updatedAt = now;
        return reqObj;
      });

  await recordAuditLog({
    userId: actor.id,
    userName: actor.fullName,
    action: `رفض طلب مرتجع مبيعات (${updated.requestNumber}) — السبب: ${cleanReason}`,
    module: 'المبيعات',
    recordId: updated.id,
    notes: cleanReason,
  });
  return { request: updated };
}

export async function listInvoices(actor = null, filters = {}) {
  let allInvoices = [];
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const pool = getPool();
    const invRes = await pool.query(`SELECT * FROM invoices ORDER BY created_at DESC`);
    const itemRes = await pool.query(`SELECT * FROM invoice_items`);
    const payRes = await pool.query(`SELECT * FROM invoice_payments ORDER BY created_at ASC`);
    const itemsMap = new Map();
    for (const it of itemRes.rows) {
      const list = itemsMap.get(it.invoice_id) || [];
      list.push(it);
      itemsMap.set(it.invoice_id, list);
    }
    const paysMap = new Map();
    for (const p of payRes.rows) {
      const list = paysMap.get(p.invoice_id) || [];
      list.push(p);
      paysMap.set(p.invoice_id, list);
    }
    allInvoices = invRes.rows.map((r) => mapPgInvoiceRow(r, itemsMap.get(r.id) || [], paysMap.get(r.id) || []));
  } else {
    allInvoices = readJsonDatabase().invoices;
  }

  if (actor?.role === 'customer') {
    if (!filters.customerId) return [];
    return allInvoices
      .filter((inv) => inv.customerId === filters.customerId && inv.type === 'sales' && inv.status !== 'draft')
      .map((inv) => redactInvoiceForCustomer(inv, { allowPriceView: filters.allowPriceView !== false }));
  }

  if (actor?.role === 'representative') {
    const rep = await getRepresentativeByUserId(actor.id);
    const canPurchase = Boolean(actor.permissions?.canCreatePurchase || actor.permissions?.canManagePurchases);
    const visible = allInvoices.filter((inv) => {
      if (inv.type === 'sales' || inv.type === 'quote') {
        return isRepOwnerOfInvoice(inv, actor, rep);
      }
      if (inv.type === 'purchase') {
        if (!canPurchase) return false;
        return isRepOwnerOfInvoice(inv, actor, rep);
      }
      return false;
    });
    return visible.map(sanitizeInvoiceForRepresentative);
  }

  return allInvoices;
}

export async function getInvoiceById(invoiceId, actor = null, { customerProfile = null, allowPriceView = true } = {}) {
  const id = String(invoiceId || '').trim();
  if (!id) throw new AppError(400, 'معرف الفاتورة مطلوب', 'INVALID_INVOICE_ID');
  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');

  let invoice = null;
  if (await isPgMode()) {
    const pool = getPool();
    const invRes = await pool.query(`SELECT * FROM invoices WHERE id = $1 LIMIT 1`, [id]);
    const row = invRes.rows[0];
    if (row) {
      const [itemRes, payRes] = await Promise.all([
        pool.query(`SELECT * FROM invoice_items WHERE invoice_id = $1`, [id]),
        pool.query(`SELECT * FROM invoice_payments WHERE invoice_id = $1 ORDER BY created_at ASC`, [id]),
      ]);
      invoice = mapPgInvoiceRow(row, itemRes.rows, payRes.rows);
    }
  } else {
    const db = readJsonDatabase();
    invoice = (db.invoices || []).find((inv) => inv.id === id) || null;
  }

  if (!invoice) {
    throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
  }

  if (actor?.role === 'customer') {
    const custId = customerProfile?.id || '';
    if (!custId || invoice.customerId !== custId || invoice.type !== 'sales' || invoice.status === 'draft') {
      throw new AppError(403, 'غير مصرح لك بعرض هذه الفاتورة', 'FORBIDDEN_INVOICE_ACCESS');
    }
    return redactInvoiceForCustomer(invoice, { allowPriceView });
  }

  if (actor?.role === 'representative') {
    const rep = await getRepresentativeByUserId(actor.id);
    if (invoice.type === 'purchase') {
      const canPurchase = Boolean(actor.permissions?.canCreatePurchase || actor.permissions?.canManagePurchases);
      if (!canPurchase || !isRepOwnerOfInvoice(invoice, actor, rep)) {
        throw new AppError(403, 'غير مصرح لك بعرض هذه الفاتورة', 'FORBIDDEN_INVOICE_ACCESS');
      }
    } else if (!isRepOwnerOfInvoice(invoice, actor, rep)) {
      throw new AppError(403, 'غير مصرح لك بعرض هذه الفاتورة', 'FORBIDDEN_INVOICE_ACCESS');
    }
    return sanitizeInvoiceForRepresentative(invoice);
  }

  return invoice;
}

export async function recordInvoicePrint(invoiceId, actor = null, { customerProfile = null } = {}) {
  const id = String(invoiceId || '').trim();
  if (!id) throw new AppError(400, 'معرف الفاتورة مطلوب', 'INVALID_INVOICE_ID');
  if (!actor) throw new AppError(401, 'يجب تسجيل الدخول أولاً', 'UNAUTHORIZED');

  // Verify access first (enforces customer/rep ownership scoping and existence)
  const existing = await getInvoiceById(id, actor, { customerProfile });
  const isAdmin = actor.role === 'admin';
  const perms = actor.permissions || {};

  const checkPrintAuth = (currentCount) => {
    if (isAdmin) return { isReprint: currentCount >= 1 };
    if (currentCount >= 1) {
      if (actor.role === 'customer' || !hasGranularPerm(actor, 'canReprint')) {
        throw new AppError(403, 'ليس لديك صلاحية إعادة طباعة الفاتورة', 'FORBIDDEN_REPRINT');
      }
      return { isReprint: true };
    }
    const canFirstPrint = perms.canPrint === true;
    if (!canFirstPrint) {
      throw new AppError(403, 'ليس لديك صلاحية طباعة الفاتورة', 'FORBIDDEN_PRINT');
    }
    return { isReprint: false };
  };

  if (await isPgMode()) {
    const out = await withTransaction(async (client) => {
      const invRes = await client.query(`SELECT id, print_count FROM invoices WHERE id = $1 FOR UPDATE`, [id]);
      const row = invRes.rows[0];
      if (!row) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
      const currentCount = Number(row.print_count || 0);
      const { isReprint } = checkPrintAuth(currentCount);
      const nextCount = currentCount + 1;
      await client.query(`UPDATE invoices SET print_count = $1, updated_at = $2 WHERE id = $3`, [
        nextCount,
        nowIso(),
        id,
      ]);
      return { printCount: nextCount, isReprint };
    });
    return {
      invoiceId: existing.id,
      invoiceNumber: existing.invoiceNumber,
      printCount: out.printCount,
      isReprint: out.isReprint,
    };
  }

  const out = await withJsonTransaction(async (db) => {
    const inv = (db.invoices || []).find((i) => i.id === id);
    if (!inv) throw new AppError(404, 'الفاتورة غير موجودة', 'INVOICE_NOT_FOUND');
    const currentCount = Number(inv.printCount || 0);
    const { isReprint } = checkPrintAuth(currentCount);
    const nextCount = currentCount + 1;
    inv.printCount = nextCount;
    inv.updatedAt = nowIso();
    return { printCount: nextCount, isReprint };
  });

  return {
    invoiceId: existing.id,
    invoiceNumber: existing.invoiceNumber,
    printCount: out.printCount,
    isReprint: out.isReprint,
  };
}

export async function getLegacyOwnershipDiagnostics() {
  let users = [];
  let invoices = [];
  let returns = [];
  let transactions = [];

  if (!(await isPgMode())) throw new AppError(503, 'قاعدة البيانات المركزية غير متاحة', 'POSTGRESQL_REQUIRED');
  if (await isPgMode()) {
    const pool = getPool();
    const [uRes, iRes, rRes, fRes] = await Promise.all([
      pool.query(`SELECT id, full_name, username, role, is_active FROM users`),
      pool.query(
        `SELECT id, invoice_number, type, date, status, customer_id, supplier_id, representative_id, created_by_user_id, sent_by_user_id, created_by, grand_total
         FROM invoices
         WHERE created_by_user_id IS NULL AND representative_id IS NULL AND sent_by_user_id IS NULL
         ORDER BY created_at DESC LIMIT 200`
      ),
      pool.query(
        `SELECT id, return_number, type, date, original_invoice_id, created_by_user_id, created_by, grand_total
         FROM invoice_returns
         WHERE created_by_user_id IS NULL
         ORDER BY created_at DESC LIMIT 200`
      ),
      pool.query(
        `SELECT id, transaction_number, type, date, related_doc_id, created_by_user_id, created_by, amount
         FROM financial_transactions
         WHERE created_by_user_id IS NULL
         ORDER BY created_at DESC LIMIT 200`
      ),
    ]);
    users = uRes.rows.map((u) => ({
      id: u.id,
      fullName: u.full_name,
      username: u.username,
      role: u.role,
      isActive: Boolean(u.is_active),
    }));
    invoices = iRes.rows.map((i) => ({
      id: i.id,
      invoiceNumber: i.invoice_number,
      type: i.type,
      date: i.date,
      status: i.status,
      customerId: i.customer_id || undefined,
      supplierId: i.supplier_id || undefined,
      createdBy: i.created_by || '',
      grandTotal: Number(i.grand_total || 0),
    }));
    returns = rRes.rows.map((r) => ({
      id: r.id,
      returnNumber: r.return_number,
      type: r.type,
      date: r.date,
      originalInvoiceId: r.original_invoice_id || undefined,
      relatedDocType: r.related_doc_type || undefined,
      relatedDocId: r.related_doc_id || undefined,
      relatedDocNumber: r.related_doc_number || undefined,
      createdBy: r.created_by || '',
      grandTotal: Number(r.grand_total || 0),
    }));
    transactions = fRes.rows.map((t) => ({
      id: t.id,
      transactionNumber: t.transaction_number,
      type: t.type,
      date: t.date,
      relatedDocId: t.related_doc_id || undefined,
      createdBy: t.created_by || '',
      amount: Number(t.amount || 0),
    }));
  } else {
    const db = readJsonDatabase();
    users = (db.users || []).map((u) => ({
      id: u.id,
      fullName: u.fullName,
      username: u.username,
      role: u.role,
      isActive: u.isActive !== false,
    }));
    invoices = (db.invoices || [])
      .filter((i) => !i.createdByUserId && !i.representativeId && !i.sentByUserId)
      .slice(0, 200)
      .map((i) => ({
        id: i.id,
        invoiceNumber: i.invoiceNumber,
        type: i.type,
        date: i.date,
        status: i.status,
        customerId: i.customerId || undefined,
        supplierId: i.supplierId || undefined,
        createdBy: i.createdBy || '',
        grandTotal: Number(i.grandTotal || 0),
      }));
    returns = (db.invoiceReturns || [])
      .filter((r) => !r.createdByUserId)
      .slice(0, 200)
      .map((r) => ({
        id: r.id,
        returnNumber: r.returnNumber,
        type: r.type,
        date: r.date,
        originalInvoiceId: r.originalInvoiceId || undefined,
        relatedDocType: r.relatedDocType || undefined,
        relatedDocId: r.relatedDocId || undefined,
        relatedDocNumber: r.relatedDocNumber || undefined,
        createdBy: r.createdBy || '',
        grandTotal: Number(r.grandTotal || 0),
      }));
    transactions = (db.financialTransactions || [])
      .filter((t) => !t.createdByUserId)
      .slice(0, 200)
      .map((t) => ({
        id: t.id,
        transactionNumber: t.transactionNumber,
        type: t.type,
        date: t.date,
        relatedDocId: t.relatedDocId || undefined,
        createdBy: t.createdBy || '',
        amount: Number(t.amount || 0),
      }));
  }

  const usersByFullName = new Map();
  for (const u of users) {
    const key = String(u.fullName || '').trim();
    if (!key) continue;
    const list = usersByFullName.get(key) || [];
    list.push({ id: u.id, username: u.username, role: u.role, isActive: u.isActive });
    usersByFullName.set(key, list);
  }
  const duplicateFullNameGroups = [];
  for (const [fullName, matchedUsers] of usersByFullName.entries()) {
    if (matchedUsers.length > 1) {
      duplicateFullNameGroups.push({ fullName, usersCount: matchedUsers.length, users: matchedUsers });
    }
  }

  return {
    nonDestructive: true,
    repMatchingMode: 'strict_id_only',
    summary: {
      unattributedInvoicesCount: invoices.length,
      unattributedReturnsCount: returns.length,
      unattributedTransactionsCount: transactions.length,
      duplicateFullNameGroupsCount: duplicateFullNameGroups.length,
    },
    unattributedInvoices: invoices.map((i) => ({
      ...i,
      ambiguousNameMatch: duplicateFullNameGroups.some((g) => g.fullName === String(i.createdBy || '').trim()),
    })),
    unattributedReturns: returns,
    unattributedTransactions: transactions,
    duplicateFullNameGroups,
  };
}

