import React, { useEffect, useMemo, useState } from 'react';
import { useData } from '../../../context/DataContext';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';

type DraftItem = { productId: string; requestedQty: string; unit: string };

export const RepCustodyReturnRequestsPanel: React.FC = () => {
  const {
    repCustodyReturnRequests = [], representatives = [], products = [], warehouses = [],
    createRepCustodyReturnRequest, approveRepCustodyReturnRequest, rejectRepCustodyReturnRequest,
  } = useData();
  const { currentUser, hasPermission } = useAuth();
  const { t } = usePreferences();
  const isRep = currentUser?.role === 'representative';
  const canReview = !isRep && (currentUser?.role === 'admin' || hasPermission('canApprove') || hasPermission('canManageInventory') || hasPermission('canManageTransfers') || hasPermission('canManageReps'));
  const myRep = representatives.find((r) => r.userId === currentUser?.id);
  const [repId, setRepId] = useState(myRep?.id || '');
  const [warehouseId, setWarehouseId] = useState('');
  const [draftItems, setDraftItems] = useState<DraftItem[]>([{ productId: '', requestedQty: '', unit: '' }]);
  const [notes, setNotes] = useState('');
  const [reviewInputs, setReviewInputs] = useState<Record<string, { actual: string; approved: string; reason: string }>>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState('');
  const [message, setMessage] = useState('');

  useEffect(() => { if (isRep && myRep?.id) setRepId(myRep.id); }, [isRep, myRep?.id]);

  const scopedRequests = useMemo(() => [...repCustodyReturnRequests].sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || ''))), [repCustodyReturnRequests]);
  const activeWarehouses = warehouses.filter((w) => (!w.status || w.status === 'active') && (!myRep?.warehouseId || w.id !== myRep.warehouseId));
  const selectableReps = isRep ? representatives.filter((r) => r.id === myRep?.id) : representatives;

  const submitRequest = async () => {
    setMessage('');
    const items = draftItems.map((it) => {
      const product = products.find((p) => p.id === it.productId);
      return { productId: it.productId, requestedQty: Number(it.requestedQty), unit: it.unit || product?.baseUnit || 'قطعة', unitFactor: 1 };
    });
    if (!repId || !warehouseId || !items.length || items.some((it) => !it.productId || !Number.isFinite(it.requestedQty) || it.requestedQty <= 0)) {
      setMessage(t('حدد المندوب والمخزن والصنف والكمية الصحيحة لكل سطر.', 'Choose a representative, destination warehouse, product, and valid quantity for every row.'));
      return;
    }
    setBusyId('create');
    const result = await createRepCustodyReturnRequest({ representativeId: repId, targetWarehouseId: warehouseId, notes, items });
    setBusyId('');
    setMessage(result.success ? t('تم إرسال طلب إرجاع العهدة للمراجعة. لم يتم تعديل المخزون قبل الاعتماد.', 'Custody return request submitted for review. Stock was not changed before approval.') : (result.error || t('تعذر إرسال الطلب.', 'Could not submit request.')));
    if (result.success) { setDraftItems([{ productId: '', requestedQty: '', unit: '' }]); setNotes(''); }
  };

  const approve = async (requestId: string, items: Array<{ productId: string; unit: string; requestedQty: number }>) => {
    const inputs = items.map((item) => {
      const value = reviewInputs[requestId + ':' + item.productId];
      return {
        productId: item.productId,
        unit: item.unit,
        requestedQty: item.requestedQty,
        actualReceivedQty: value?.actual.trim() === '' ? Number.NaN : Number(value?.actual),
        approvedQty: value?.approved.trim() === '' ? Number.NaN : Number(value?.approved),
        rejectionReason: value?.reason || undefined,
      };
    });
    if (inputs.some((x) => !Number.isFinite(x.actualReceivedQty) || x.actualReceivedQty < 0 || !Number.isFinite(x.approvedQty) || x.approvedQty < 0 || x.approvedQty > x.actualReceivedQty || x.actualReceivedQty > x.requestedQty)) {
      setMessage(t('أدخل الكمية المستلمة فعليًا والكمية المعتمدة لكل صنف. الكمية المستلمة لا تتجاوز المطلوب، والمعتمدة لا تتجاوز المستلم.', 'Enter actual received and approved quantities for every item. Actual received cannot exceed requested, and approved cannot exceed actual received.'));
      return;
    }
    setBusyId(requestId);
    const result = await approveRepCustodyReturnRequest(requestId, { items: inputs, reviewNotes: reviewNotes[requestId] || '' });
    setBusyId('');
    setMessage(result.success ? t('تم اعتماد مراجعة طلب إرجاع العهدة وتسجيل الكميات الفعلية.', 'Custody return review approved and actual quantities recorded.') : (result.error || t('تعذر اعتماد الطلب.', 'Could not approve request.')));
  };

  const reject = async (requestId: string) => {
    const reason = String(rejectReasons[requestId] || '').trim();
    if (!reason) { setMessage(t('اكتب سبب الرفض أولًا.', 'Enter a rejection reason first.')); return; }
    setBusyId(requestId);
    const result = await rejectRepCustodyReturnRequest(requestId, reason);
    setBusyId('');
    setMessage(result.success ? t('تم رفض طلب إرجاع العهدة مع حفظ السبب.', 'Custody return request rejected with reason recorded.') : (result.error || t('تعذر رفض الطلب.', 'Could not reject request.')));
  };

  return (
    <section className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 dark:border-[#233961] dark:bg-[#0D1A32]" dir="rtl">
      <header>
        <h3 className="text-base font-black text-slate-900 dark:text-white">{t('طلبات إرجاع بضاعة العهدة', 'Custody Goods Return Requests')}</h3>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{t('الإرسال لا يغيّر المخزون. يتم تسجيل الكميات الفعلية بعد مراجعة واعتماد الإدارة.', 'Submitting does not change stock. Actual quantities are posted only after review and approval.')}</p>
      </header>

      {(isRep || canReview) && (
        <div className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-[#2A436E]">
          <h4 className="text-sm font-bold">{t('إنشاء طلب إرجاع', 'Create Return Request')}</h4>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <select aria-label={t('المندوب', 'Representative')} value={repId} disabled={isRep} onChange={(e) => setRepId(e.target.value)} className="min-h-10 rounded-lg border border-slate-300 bg-transparent px-3 text-sm dark:border-[#2A436E]">
              <option value="">{t('اختر المندوب', 'Select representative')}</option>
              {selectableReps.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <select aria-label={t('المخزن المستلم', 'Receiving warehouse')} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} className="min-h-10 rounded-lg border border-slate-300 bg-transparent px-3 text-sm dark:border-[#2A436E]">
              <option value="">{t('اختر مخزن الاستلام', 'Select receiving warehouse')}</option>
              {activeWarehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select>
          </div>
          {draftItems.map((item, index) => (
            <div key={index} className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_130px_auto]">
              <select aria-label={t('الصنف', 'Product')} value={item.productId} onChange={(e) => setDraftItems((prev) => prev.map((x, i) => i === index ? { ...x, productId: e.target.value, unit: products.find((p) => p.id === e.target.value)?.baseUnit || '' } : x))} className="min-h-10 rounded-lg border border-slate-300 bg-transparent px-3 text-sm dark:border-[#2A436E]">
                <option value="">{t('اختر الصنف', 'Select product')}</option>
                {products.filter((p) => p.status === 'active').map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <input type="number" min="0.001" step="0.001" value={item.requestedQty} onChange={(e) => setDraftItems((prev) => prev.map((x, i) => i === index ? { ...x, requestedQty: e.target.value } : x))} placeholder={t('الكمية', 'Quantity')} className="min-h-10 rounded-lg border border-slate-300 bg-transparent px-3 text-sm dark:border-[#2A436E]" />
              <button type="button" onClick={() => setDraftItems((prev) => prev.length > 1 ? prev.filter((_, i) => i !== index) : [{ productId: '', requestedQty: '', unit: '' }])} className="rounded-lg border border-slate-300 px-3 text-xs font-bold dark:border-[#2A436E]">{t('حذف السطر', 'Remove')}</button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setDraftItems((prev) => [...prev, { productId: '', requestedQty: '', unit: '' }])} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-bold dark:border-[#2A436E]">{t('إضافة صنف', 'Add item')}</button>
            <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('ملاحظات الطلب (اختياري)', 'Request notes (optional)')} className="min-w-[180px] flex-1 rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-[#2A436E]" />
            <button type="button" disabled={busyId === 'create'} onClick={submitRequest} className="rounded-lg bg-[#123B72] px-4 py-2 text-xs font-bold text-white disabled:opacity-50">{busyId === 'create' ? t('جارٍ الإرسال...', 'Sending...') : t('إرسال للمراجعة', 'Submit for review')}</button>
          </div>
        </div>
      )}

      {message && <p role="status" className="rounded-lg bg-slate-100 p-3 text-sm dark:bg-[#142746]">{message}</p>}

      <div className="space-y-3">
        {scopedRequests.length === 0 && <p className="py-6 text-center text-sm text-slate-500">{t('لا توجد طلبات إرجاع عهدة حتى الآن.', 'No custody return requests yet.')}</p>}
        {scopedRequests.map((request) => (
          <article key={request.id} className="space-y-3 rounded-lg border border-slate-200 p-3 dark:border-[#2A436E]">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div><p className="font-bold text-slate-900 dark:text-white">{request.requestNumber} · {request.representativeName}</p><p className="text-xs text-slate-500">{request.date} · {request.vanWarehouseName} ← {request.targetWarehouseName}</p></div>
              <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold dark:bg-[#142746]">{request.status}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead><tr className="text-right text-xs text-slate-500"><th className="p-2">{t('الصنف', 'Product')}</th><th className="p-2">{t('المطلوب', 'Requested')}</th><th className="p-2">{t('المستلم فعليًا', 'Actually received')}</th><th className="p-2">{t('المعتمد', 'Approved')}</th></tr></thead>
                <tbody>{request.items.map((item) => {
                  const key = request.id + ':' + item.productId;
                  const value = reviewInputs[key] || { actual: item.actualReceivedQty !== undefined ? String(item.actualReceivedQty) : '', approved: item.approvedQty !== undefined ? String(item.approvedQty) : '', reason: '' };
                  return <tr key={key} className="border-t border-slate-100 dark:border-[#233961]"><td className="p-2">{item.productName}</td><td className="p-2 tabular-nums">{item.requestedQty} {item.unit}</td><td className="p-2"><input aria-label={t('المستلم فعليًا', 'Actually received')} type="number" min="0" step="0.001" value={value.actual} disabled={!canReview || request.status !== 'pending'} onChange={(e) => setReviewInputs((prev) => ({ ...prev, [key]: { ...value, actual: e.target.value } }))} className="w-24 rounded border border-slate-300 bg-transparent px-2 py-1 dark:border-[#2A436E]" /></td><td className="p-2"><input aria-label={t('الكمية المعتمدة', 'Approved quantity')} type="number" min="0" step="0.001" value={value.approved} disabled={!canReview || request.status !== 'pending'} onChange={(e) => setReviewInputs((prev) => ({ ...prev, [key]: { ...value, approved: e.target.value } }))} className="w-24 rounded border border-slate-300 bg-transparent px-2 py-1 dark:border-[#2A436E]" /></td></tr>;
                })}</tbody>
              </table>
            </div>
            {request.status === 'pending' && canReview && <div className="space-y-2"><input value={reviewNotes[request.id] || ''} onChange={(e) => setReviewNotes((prev) => ({ ...prev, [request.id]: e.target.value }))} placeholder={t('ملاحظات المراجعة', 'Review notes')} className="w-full rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-[#2A436E]" /><div className="flex flex-wrap gap-2"><button type="button" disabled={busyId === request.id} onClick={() => approve(request.id, request.items)} className="rounded-lg bg-emerald-700 px-4 py-2 text-xs font-bold text-white disabled:opacity-50">{t('اعتماد الكميات الفعلية', 'Approve actual quantities')}</button><input value={rejectReasons[request.id] || ''} onChange={(e) => setRejectReasons((prev) => ({ ...prev, [request.id]: e.target.value }))} placeholder={t('سبب الرفض', 'Rejection reason')} className="min-w-[180px] flex-1 rounded-lg border border-slate-300 bg-transparent px-3 py-2 text-sm dark:border-[#2A436E]" /><button type="button" disabled={busyId === request.id} onClick={() => reject(request.id)} className="rounded-lg border border-red-300 px-4 py-2 text-xs font-bold text-red-700 disabled:opacity-50">{t('رفض الطلب', 'Reject request')}</button></div></div>}
            {request.reviewNotes && <p className="text-xs text-slate-500">{t('ملاحظات المراجعة:', 'Review notes:')} {request.reviewNotes}</p>}
            {request.rejectionReason && <p className="text-xs text-red-600">{t('سبب الرفض:', 'Rejection reason:')} {request.rejectionReason}</p>}
          </article>
        ))}
      </div>
    </section>
  );
};

export default RepCustodyReturnRequestsPanel;
