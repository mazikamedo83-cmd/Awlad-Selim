import React, { useEffect, useState, useCallback } from 'react';
import {
  CheckCircle2,
  XCircle,
  Ban,
  Eye,
  Phone,
  Clock,
  RefreshCw,
  Search,
  AlertCircle,
  UserCheck,
  MessageSquare,
} from 'lucide-react';
import { Modal } from '../../common/Modal';
import { Customer, CustomerAccountStatus } from '../../../types';
import { getActivationRequestsApi, updateCustomerAccountStatusApi } from '../../../services/api';
import { usePreferences } from '../../../context/PreferencesContext';
import { formatLocaleDateTime, formatLocaleNumber } from '../../../i18n/translator';
import { InfiniteScrollSection } from '../../common/InfiniteScrollSection';

interface CustomerActivationRequestsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onViewCustomerDetails: (customerId: string) => void;
  onStatusUpdated?: () => void;
}

const STATUS_BADGE_MAP: Record<string, { ar: string; en: string; cls: string }> = {
  pending_activation: {
    ar: 'بانتظار التفعيل',
    en: 'Pending Activation',
    cls: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  pending_review: {
    ar: 'قيد المراجعة',
    en: 'Pending Review',
    cls: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  active: {
    ar: 'مفعّل ونشط',
    en: 'Active',
    cls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  },
  rejected: {
    ar: 'مرفوض',
    en: 'Rejected',
    cls: 'bg-red-50 text-red-700 border-red-200',
  },
  suspended: {
    ar: 'موقوف',
    en: 'Suspended',
    cls: 'bg-slate-100 text-slate-700 border-slate-300',
  },
};

export const CustomerActivationRequestsModal: React.FC<CustomerActivationRequestsModalProps> = ({
  isOpen,
  onClose,
  onViewCustomerDetails,
  onStatusUpdated,
}) => {
  const { t, dir } = usePreferences();
  const [filterStatus, setFilterStatus] = useState<'pending' | 'all' | 'active' | 'rejected' | 'suspended'>('pending');
  const [search, setSearch] = useState('');
  const [requests, setRequests] = useState<Customer[]>([]);
  const [counts, setCounts] = useState({ all: 0, pending: 0, active: 0, rejected: 0, suspended: 0 });
  const [isLoading, setIsLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [rejectTarget, setRejectTarget] = useState<Customer | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [activateTarget, setActivateTarget] = useState<Customer | null>(null);
  const [activateMinOrder, setActivateMinOrder] = useState('');
  const [activateNotes, setActivateNotes] = useState('');
  const [activateError, setActivateError] = useState('');

  const loadRequests = useCallback(async () => {
    setIsLoading(true);
    setBanner(null);
    try {
      const res = await getActivationRequestsApi({
        status: filterStatus,
        search: search.trim() || undefined,
      });
      setRequests(Array.isArray(res.requests) ? res.requests : []);
      if (res.counts) setCounts(res.counts);
    } catch (err: any) {
      setBanner({
        type: 'error',
        text: err?.message || t('تعذر تحميل طلبات التفعيل حالياً', 'Could not load activation requests'),
      });
    } finally {
      setIsLoading(false);
    }
  }, [filterStatus, search, t]);

  useEffect(() => {
    if (!isOpen) return;
    void loadRequests();
  }, [isOpen, loadRequests]);

  const handleStatusChange = async (
    customer: Customer,
    accountStatus: CustomerAccountStatus,
    reason?: string,
    minOrderAmount?: number
  ) => {
    setBusyId(customer.id);
    setBanner(null);
    try {
      await updateCustomerAccountStatusApi(customer.id, {
        accountStatus,
        minOrderAmount: accountStatus === 'active' ? minOrderAmount : undefined,
        reason: reason || undefined,
        rejectionReason: accountStatus === 'rejected' ? reason : undefined,
        notes: reason || undefined,
      });
      setBanner({
        type: 'success',
        text:
          accountStatus === 'active'
            ? t(
                `تم تفعيل حساب العميل (${customer.name}) بحد أدنى ${formatLocaleNumber(minOrderAmount || 0)} ج.م وإرسال إشعار فوري له.`,
                `Activated ${customer.name} with minimum invoice ${formatLocaleNumber(minOrderAmount || 0)} EGP and notified customer.`
              )
            : accountStatus === 'rejected'
            ? t(`تم رفض تفعيل حساب (${customer.name}) وإبلاغه بالسبب.`, `Rejected ${customer.name} with reason.`)
            : t(`تم تحديث حالة حساب (${customer.name}).`, `Updated account status for ${customer.name}.`),
      });
      setRejectTarget(null);
      setRejectReason('');
      setActivateTarget(null);
      setActivateMinOrder('');
      setActivateNotes('');
      setActivateError('');
      await loadRequests();
      onStatusUpdated?.();
    } catch (err: any) {
      setBanner({
        type: 'error',
        text: err?.message || t('تعذر تحديث حالة الحساب', 'Failed to update account status'),
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmActivate = () => {
    if (!activateTarget) return;
    const raw = activateMinOrder.trim();
    const parsed = Number(raw);
    if (!raw || !Number.isFinite(parsed) || parsed <= 0) {
      setActivateError(
        t(
          'يجب إدخال الحد الأدنى الإلزامي لقيمة الفاتورة (رقم أكبر من صفر جنيه مصري).',
          'You must enter a mandatory minimum invoice value greater than 0 EGP.'
        )
      );
      return;
    }
    setActivateError('');
    void handleStatusChange(
      activateTarget,
      'active',
      activateNotes.trim() || undefined,
      Math.round(parsed * 100) / 100
    );
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t('طلبات تفعيل حسابات العملاء', 'Customer Activation Requests')}
      maxWidth="4xl"
    >
      <div dir={dir} className="space-y-3 text-xs">
        {banner && (
          <div
            className={`p-2 rounded-md border flex items-center gap-1.5 font-bold ${
              banner.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-red-50 border-red-200 text-red-700'
            }`}
          >
            {banner.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{banner.text}</span>
          </div>
        )}

        {/* Filters & Search */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['pending', t('بانتظار التفعيل', 'Pending'), counts.pending],
              ['rejected', t('مرفوض', 'Rejected'), counts.rejected],
              ['suspended', t('موقوف', 'Suspended'), counts.suspended],
              ['active', t('نشط', 'Active'), counts.active],
              ['all', t('الكل', 'All'), counts.all],
            ] as const).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilterStatus(key)}
                className={`h-7 px-2.5 rounded-md border text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors ${
                  filterStatus === key
                    ? 'bg-[#003589] text-white border-[#003589]'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span>{label}</span>
                <span className="font-mono text-[10px] opacity-90">({formatLocaleNumber(count)})</span>
              </button>
            ))}
          </div>

          <div className="flex items-center gap-1.5 flex-1 sm:flex-initial min-w-[200px]">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute start-2 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('بحث بالاسم أو الهاتف...', 'Search name or phone...')}
                className="w-full h-7 ps-7 pe-2 rounded-md border border-slate-300 text-[11px] font-bold outline-hidden focus:border-blue-600"
              />
            </div>
            <button
              type="button"
              onClick={() => void loadRequests()}
              disabled={isLoading}
              className="h-7 px-2 rounded-md border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-700 flex items-center gap-1 font-bold cursor-pointer"
              title={t('تحديث', 'Refresh')}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Inline Mandatory Minimum Invoice Activation Panel */}
        {activateTarget && (
          <div className="p-3 rounded-md border border-emerald-300 bg-emerald-50 space-y-2.5">
            <div className="font-black text-emerald-900 flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700" />
              <span>
                {t(
                  `اعتماد وتفعيل حساب العميل (${activateTarget.name})`,
                  `Approve & Activate Customer (${activateTarget.name})`
                )}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-black text-emerald-950 mb-1">
                  {t('الحد الأدنى للفاتورة (جنيه مصري) *', 'Minimum Invoice Value (EGP) *')}
                </label>
                <input
                  type="number"
                  min={1}
                  step="any"
                  required
                  autoFocus
                  data-testid="activation-min-order-input"
                  value={activateMinOrder}
                  onChange={(e) => {
                    setActivateMinOrder(e.target.value);
                    if (activateError) setActivateError('');
                  }}
                  placeholder={t('مثال: 1000', 'e.g. 1000')}
                  className="w-full h-8 rounded-md border border-emerald-400 bg-white px-2.5 text-xs font-mono font-bold text-slate-900 outline-hidden focus:border-emerald-700"
                />
                <p className="text-[10px] text-emerald-800 font-semibold mt-0.5">
                  {t(
                    'حقل إلزامي: لا يُسمح بتفعيل الحساب دون تحديد الحد الأدنى لقيمة فاتورة هذا العميل.',
                    'Required: Account cannot be activated without setting this customer’s minimum invoice value.'
                  )}
                </p>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-emerald-950 mb-1">
                  {t('ملاحظات التفعيل (اختياري)', 'Activation Notes (optional)')}
                </label>
                <input
                  type="text"
                  value={activateNotes}
                  onChange={(e) => setActivateNotes(e.target.value)}
                  placeholder={t('مثال: عميل جملة منطقة وسط', 'Optional note...')}
                  className="w-full h-8 rounded-md border border-emerald-300 bg-white px-2.5 text-xs font-medium text-slate-900 outline-hidden focus:border-emerald-700"
                />
              </div>
            </div>
            {activateError && (
              <div className="p-1.5 rounded bg-red-50 border border-red-200 text-red-700 text-[11px] font-bold flex items-center gap-1">
                <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                <span>{activateError}</span>
              </div>
            )}
            <div className="flex items-center gap-1.5 justify-end">
              <button
                type="button"
                onClick={() => {
                  setActivateTarget(null);
                  setActivateMinOrder('');
                  setActivateNotes('');
                  setActivateError('');
                }}
                className="h-7 px-3 rounded-md border border-slate-300 bg-white text-slate-700 font-bold cursor-pointer"
              >
                {t('إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                data-testid="confirm-activate-customer-btn"
                disabled={busyId === activateTarget.id}
                onClick={handleConfirmActivate}
                className="h-7 px-3 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50 cursor-pointer flex items-center gap-1"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{t('تأكيد التفعيل وحفظ الحد الأدنى', 'Confirm Activation & Save Minimum')}</span>
              </button>
            </div>
          </div>
        )}

        {/* Inline Reject Reason Panel */}
        {rejectTarget && (
          <div className="p-2.5 rounded-md border border-red-200 bg-red-50 space-y-2">
            <div className="font-black text-red-800 flex items-center gap-1.5">
              <XCircle className="w-4 h-4 shrink-0" />
              <span>
                {t(`رفض تفعيل حساب (${rejectTarget.name})`, `Reject activation for ${rejectTarget.name}`)}
              </span>
            </div>
            <textarea
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              rows={2}
              placeholder={t('اكتب سبب الرفض (سيصل للعميل في الإشعار وداخل التطبيق)...', 'Enter rejection reason (sent to customer)...')}
              className="w-full rounded-md border border-red-300 bg-white px-2 py-1.5 text-xs font-medium outline-hidden focus:border-red-500"
            />
            <div className="flex items-center gap-1.5 justify-end">
              <button
                type="button"
                onClick={() => {
                  setRejectTarget(null);
                  setRejectReason('');
                }}
                className="h-7 px-3 rounded-md border border-slate-300 bg-white text-slate-700 font-bold cursor-pointer"
              >
                {t('إلغاء', 'Cancel')}
              </button>
              <button
                type="button"
                disabled={!rejectReason.trim() || busyId === rejectTarget.id}
                onClick={() => void handleStatusChange(rejectTarget, 'rejected', rejectReason.trim())}
                className="h-7 px-3 rounded-md bg-red-600 hover:bg-red-700 text-white font-bold disabled:opacity-50 cursor-pointer"
              >
                {t('تأكيد الرفض وإبلاغ العميل', 'Confirm Rejection')}
              </button>
            </div>
          </div>
        )}

        {/* List */}
        <div className="max-h-[60vh] overflow-y-auto border border-slate-200 rounded-md">
          {isLoading ? (
            <div className="p-6 text-center text-slate-500 font-bold">{t('جاري التحميل...', 'Loading...')}</div>
          ) : requests.length === 0 ? (
            <div className="p-6 text-center space-y-1 text-slate-500">
              <UserCheck className="w-6 h-6 text-slate-300 mx-auto" />
              <p className="font-bold text-slate-700">{t('لا توجد طلبات في هذا التصنيف', 'No requests in this filter')}</p>
            </div>
          ) : (
            <InfiniteScrollSection
              items={requests}
              getKey={(cust) => String(cust.id)}
              resetKey={`${filterStatus}::${search.trim()}`}
              serverEntity="customers"
              serverSearch={search}
              serverFilters={
                filterStatus && filterStatus !== 'all'
                  ? { accountStatus: filterStatus }
                  : undefined
              }
            >
              {(visibleRequests) => (
                <div className="divide-y divide-slate-100">
                  {visibleRequests.map((cust) => {
              const st = STATUS_BADGE_MAP[String(cust.accountStatus || 'active')] || STATUS_BADGE_MAP.active;
              const isPending = cust.accountStatus === 'pending_activation' || cust.accountStatus === 'pending_review';
              const isActive = cust.accountStatus === 'active';
              const isBusy = busyId === cust.id;
              return (
                <div key={cust.id} className="p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-white hover:bg-slate-50/70">
                  <div className="space-y-0.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-black text-slate-900">{cust.name}</span>
                      {cust.shopName && (
                        <span className="text-[11px] font-bold text-slate-600">· {cust.shopName}</span>
                      )}
                      <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${st.cls}`}>
                        {t(st.ar, st.en)}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded border text-[10px] font-bold ${
                          cust.salesRouteId
                            ? 'bg-blue-50 border-blue-200 text-[#001868]'
                            : 'bg-amber-50 border-amber-200 text-amber-800'
                        }`}
                      >
                        {cust.salesRouteId
                          ? `${t('خط السير:', 'Route:')} ${cust.salesRouteName || cust.salesRouteId}`
                          : t('بدون خط سير', 'No route')}
                      </span>
                      {cust.minOrderAmount !== null && cust.minOrderAmount !== undefined && Number(cust.minOrderAmount) > 0 && (
                        <span className="px-1.5 py-0.5 rounded border border-indigo-200 bg-indigo-50 text-indigo-900 text-[10px] font-bold font-mono">
                          {t('الحد الأدنى:', 'Min:')} {formatLocaleNumber(Number(cust.minOrderAmount))} {t('ج.م', 'EGP')}
                        </span>
                      )}
                      {Number(cust.contactRequestCount || 0) > 0 && (
                        <span className="px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 text-blue-900 text-[10px] font-bold inline-flex items-center gap-1">
                          <MessageSquare className="w-3 h-3" />
                          <span>
                            {t('طلبات تواصل:', 'Contact Requests:')} {formatLocaleNumber(Number(cust.contactRequestCount || 0))}
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                      <span className="inline-flex items-center gap-1 font-mono" dir="ltr">
                        <Phone className="w-3 h-3 text-slate-400" />
                        {cust.phone}
                      </span>
                      {(cust.governorate || cust.area || cust.address) && (
                        <span>
                          {[cust.governorate, cust.area, cust.address].filter(Boolean).join(' - ')}
                        </span>
                      )}
                      <span className="inline-flex items-center gap-1 font-mono text-[10px] text-slate-500">
                        <Clock className="w-3 h-3" />
                        {formatLocaleDateTime(cust.createdAt)}
                      </span>
                    </div>
                    {cust.rejectionReason && (
                      <p className="text-[11px] font-bold text-red-700">
                        {t('سبب الرفض:', 'Rejection Reason:')} {cust.rejectionReason}
                      </p>
                    )}
                    {cust.lastContactRequestedAt && (
                      <p className="text-[10px] text-slate-500">
                        {t('آخر طلب تواصل:', 'Last contact request:')} {formatLocaleDateTime(cust.lastContactRequestedAt)}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1 shrink-0">
                    {!isActive && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setRejectTarget(null);
                          setActivateTarget(cust);
                          setActivateMinOrder(
                            cust.minOrderAmount !== null && cust.minOrderAmount !== undefined && Number(cust.minOrderAmount) > 0
                              ? String(cust.minOrderAmount)
                              : ''
                          );
                          setActivateNotes('');
                          setActivateError('');
                        }}
                        className="h-7 px-2.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>{t('تفعيل', 'Activate')}</span>
                      </button>
                    )}
                    {(isPending || isActive) && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setRejectTarget(cust);
                          setRejectReason(cust.rejectionReason || '');
                        }}
                        className="h-7 px-2.5 rounded-md bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-[11px] font-bold flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>{t('رفض', 'Reject')}</span>
                      </button>
                    )}
                    {isActive && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleStatusChange(cust, 'suspended', 'تم إيقاف الحساب من الإدارة')}
                        className="h-7 px-2.5 rounded-md bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-700 text-[11px] font-bold flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                      >
                        <Ban className="w-3.5 h-3.5" />
                        <span>{t('إيقاف', 'Suspend')}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onViewCustomerDetails(cust.id);
                      }}
                      className="h-7 px-2 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                      title={t('عرض التفاصيل', 'View Details')}
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>{t('التفاصيل', 'Details')}</span>
                    </button>
                  </div>
                </div>
              );
                  })}
                </div>
              )}
            </InfiniteScrollSection>
          )}
        </div>
      </div>
    </Modal>
  );
};
