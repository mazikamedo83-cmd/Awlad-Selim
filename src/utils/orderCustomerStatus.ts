export type CustomerSimplifiedOrderStatus =
  | 'pending_review'
  | 'reviewed'
  | 'invoice_approved'
  | 'rejected'
  | 'cancelled';

export interface CustomerSimplifiedStatusMeta {
  code: CustomerSimplifiedOrderStatus;
  labelAr: string;
  labelEn: string;
  stepIndex: 0 | 1 | 2 | -1;
}

/**
 * Maps all internal ERP order lifecycle statuses to the 3 simplified customer-facing statuses.
 * Internal statuses remain completely untouched for accounting, warehouse, and reps.
 */
export function getCustomerSimplifiedOrderStatus(rawStatus?: string | null): CustomerSimplifiedStatusMeta {
  const s = String(rawStatus || 'pending').trim().toLowerCase();

  if (s === 'rejected') {
    return { code: 'rejected', labelAr: 'تم رفض الطلب', labelEn: 'Order Rejected', stepIndex: -1 };
  }
  if (s === 'cancelled' || s === 'canceled') {
    return { code: 'cancelled', labelAr: 'تم إلغاء الطلب', labelEn: 'Order Cancelled', stepIndex: -1 };
  }
  if (['invoiced', 'preparing', 'ready_for_delivery', 'rep_assigned', 'out_for_delivery', 'delivered', 'delivery_failed', 'collected', 'closed'].includes(s)) {
    return { code: 'invoice_approved', labelAr: 'تم اعتماد الفاتورة', labelEn: 'Invoice Approved', stepIndex: 2 };
  }
  if (['approved', 'reviewed'].includes(s)) {
    return { code: 'reviewed', labelAr: 'تمت المراجعة', labelEn: 'Reviewed', stepIndex: 1 };
  }
  // pending, under_review, needs_review
  return { code: 'pending_review', labelAr: 'طلبك قيد المراجعة', labelEn: 'Under Review', stepIndex: 0 };
}
