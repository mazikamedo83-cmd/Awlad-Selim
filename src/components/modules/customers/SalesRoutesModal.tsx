import React, { useEffect, useState } from 'react';
import { X, MapPin, Plus, UserCheck, History, CheckCircle2, Ban, Save, ArrowRightLeft } from 'lucide-react';
import { Customer, CustomerRouteHistoryEntry, Representative, SalesRoute } from '../../../types';
import {
  fetchSalesRoutesApi,
  createSalesRouteApi,
  updateSalesRouteApi,
  assignRepToRouteApi,
  assignCustomerToRouteApi,
  fetchCustomerRouteHistoryApi,
} from '../../../services/api';
import { usePreferences } from '../../../context/PreferencesContext';

interface SalesRoutesModalProps {
  isOpen: boolean;
  onClose: () => void;
  representatives: Representative[];
  customers: Customer[];
  onRefreshData?: () => void;
}

export const SalesRoutesModal: React.FC<SalesRoutesModalProps> = ({
  isOpen,
  onClose,
  representatives,
  customers,
  onRefreshData,
}) => {
  const { t, isRtl } = usePreferences();
  const dir = isRtl ? 'rtl' : 'ltr';
  const [routes, setRoutes] = useState<SalesRoute[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activeTab, setActiveTab] = useState<'routes' | 'assign' | 'history'>('routes');

  // Create/Edit route form
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [routeName, setRouteName] = useState('');
  const [routeDesc, setRouteDesc] = useState('');
  const [routeStatus, setRouteStatus] = useState<'active' | 'inactive'>('active');
  const [routeVisible, setRouteVisible] = useState(true);
  const [routeRepId, setRouteRepId] = useState('');

  // Assign customer to route
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [targetRouteId, setTargetRouteId] = useState('');
  const [transferReason, setTransferReason] = useState('');

  // Customer history
  const [historyCustomerId, setHistoryCustomerId] = useState('');
  const [historyRows, setHistoryRows] = useState<CustomerRouteHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const loadRoutes = async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetchSalesRoutesApi();
      setRoutes(Array.isArray(res.routes) ? res.routes : []);
    } catch (err: any) {
      setError(err?.message || t('تعذر تحميل خطوط السير', 'Failed to load sales routes'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!isOpen) return;
    void loadRoutes();
  }, [isOpen]);

  const resetForm = () => {
    setEditingRouteId(null);
    setRouteName('');
    setRouteDesc('');
    setRouteStatus('active');
    setRouteVisible(true);
    setRouteRepId('');
  };

  const handleSaveRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (routeName.trim().length < 2) {
      setError(t('يرجى إدخال اسم خط السير', 'Please enter route name'));
      return;
    }
    try {
      if (editingRouteId) {
        await updateSalesRouteApi(editingRouteId, {
          name: routeName.trim(),
          description: routeDesc.trim(),
          status: routeStatus,
          visibleOnRegistration: routeVisible,
          representativeId: routeRepId || null,
        });
        setNotice(t('تم تحديث خط السير بنجاح', 'Sales route updated'));
      } else {
        await createSalesRouteApi({
          name: routeName.trim(),
          description: routeDesc.trim(),
          status: routeStatus,
          visibleOnRegistration: routeVisible,
          representativeId: routeRepId || undefined,
        });
        setNotice(t('تم إنشاء خط السير بنجاح', 'Sales route created'));
      }
      resetForm();
      await loadRoutes();
      onRefreshData?.();
    } catch (err: any) {
      setError(err?.message || t('فشل حفظ خط السير', 'Failed to save route'));
    }
  };

  const handleQuickRepChange = async (routeId: string, repId: string) => {
    setError('');
    setNotice('');
    try {
      await assignRepToRouteApi(routeId, repId || null);
      setNotice(t('تم تحديث مندوب خط السير', 'Route representative updated'));
      await loadRoutes();
      onRefreshData?.();
    } catch (err: any) {
      setError(err?.message || t('فشل إسناد المندوب', 'Failed to assign representative'));
    }
  };

  const handleToggleRouteStatus = async (route: SalesRoute) => {
    setError('');
    setNotice('');
    try {
      await updateSalesRouteApi(route.id, {
        status: route.status === 'active' ? 'inactive' : 'active',
      });
      await loadRoutes();
      onRefreshData?.();
    } catch (err: any) {
      setError(err?.message || t('تعذر تغيير حالة خط السير', 'Failed to toggle route status'));
    }
  };

  const handleAssignCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedCustomerId) {
      setError(t('يرجى اختيار العميل', 'Please select a customer'));
      return;
    }
    setError('');
    setNotice('');
    try {
      await assignCustomerToRouteApi(selectedCustomerId, targetRouteId || null, transferReason.trim());
      setNotice(t('تم تحديث خط سير العميل وتسجيل الحركة في السجل التاريخي', 'Customer route updated and logged'));
      setTransferReason('');
      onRefreshData?.();
      if (historyCustomerId === selectedCustomerId) {
        void loadHistory(selectedCustomerId);
      }
    } catch (err: any) {
      setError(err?.message || t('فشل نقل العميل', 'Failed to assign customer route'));
    }
  };

  const loadHistory = async (custId: string) => {
    if (!custId) {
      setHistoryRows([]);
      return;
    }
    setHistoryLoading(true);
    setError('');
    try {
      const res = await fetchCustomerRouteHistoryApi(custId);
      setHistoryRows(Array.isArray(res.history) ? res.history : []);
    } catch (err: any) {
      setError(err?.message || t('تعذر تحميل سجل خطوط السير', 'Failed to load route history'));
    } finally {
      setHistoryLoading(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 backdrop-blur-xs" dir={dir}>
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between bg-[#001868] text-white px-5 py-3.5 border-b-2 border-[#FFB800]">
          <div className="flex items-center gap-2.5">
            <MapPin className="w-5 h-5 text-[#FFB800]" />
            <div>
              <h2 className="text-base font-bold">{t('إدارة خطوط السير وتوزيع العملاء والمناديب', 'Sales Routes & Assignment')}</h2>
              <p className="text-[11px] text-blue-100/90">
                {t('كل خط سير يعمل كوحدة مستقلة؛ يرى المندوب فقط عملاء الخطوط المسندة إليه', 'Each route isolates its assigned customers and representative')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-200 bg-slate-50 px-4 gap-2 pt-2">
          <button
            type="button"
            onClick={() => setActiveTab('routes')}
            className={`px-3.5 py-2 text-xs font-bold rounded-t-lg border border-b-0 flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'routes' ? 'bg-white text-[#001868] border-slate-200' : 'text-slate-600 border-transparent hover:text-[#001868]'
            }`}
          >
            <MapPin className="w-3.5 h-3.5" />
            {t('خطوط السير', 'Routes')} ({routes.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('assign')}
            className={`px-3.5 py-2 text-xs font-bold rounded-t-lg border border-b-0 flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'assign' ? 'bg-white text-[#001868] border-slate-200' : 'text-slate-600 border-transparent hover:text-[#001868]'
            }`}
          >
            <ArrowRightLeft className="w-3.5 h-3.5" />
            {t('إسناد / نقل عميل', 'Assign / Transfer Customer')}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`px-3.5 py-2 text-xs font-bold rounded-t-lg border border-b-0 flex items-center gap-1.5 cursor-pointer ${
              activeTab === 'history' ? 'bg-white text-[#001868] border-slate-200' : 'text-slate-600 border-transparent hover:text-[#001868]'
            }`}
          >
            <History className="w-3.5 h-3.5" />
            {t('سجل تنقلات العملاء', 'Route History')}
          </button>
        </div>

        <div className="p-4 overflow-y-auto flex-1 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 font-medium">{error}</div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 font-medium">{notice}</div>
          )}

          {activeTab === 'routes' && (
            <div className="space-y-4">
              <form onSubmit={handleSaveRoute} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
                <div className="text-xs font-bold text-[#001868] flex items-center gap-1.5">
                  <Plus className="w-4 h-4" />
                  {editingRouteId ? t('تعديل خط السير', 'Edit Route') : t('إضافة خط سير جديد', 'Add New Route')}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <input
                    type="text"
                    value={routeName}
                    onChange={(e) => setRouteName(e.target.value)}
                    placeholder={t('اسم خط السير (مثال: وادي النيل)', 'Route name')}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#001868] focus:outline-none"
                    required
                  />
                  <input
                    type="text"
                    value={routeDesc}
                    onChange={(e) => setRouteDesc(e.target.value)}
                    placeholder={t('وصف اختياري', 'Description (optional)')}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#001868] focus:outline-none"
                  />
                  <select
                    value={routeRepId}
                    onChange={(e) => setRouteRepId(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#001868] focus:outline-none"
                  >
                    <option value="">{t('-- بدون مندوب حاليًا --', '-- No rep assigned --')}</option>
                    {representatives.map((rep) => (
                      <option key={rep.id} value={rep.id}>{rep.name}</option>
                    ))}
                  </select>
                  <select
                    value={routeStatus}
                    onChange={(e) => setRouteStatus(e.target.value as 'active' | 'inactive')}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#001868] focus:outline-none"
                  >
                    <option value="active">{t('نشط', 'Active')}</option>
                    <option value="inactive">{t('معطل', 'Inactive')}</option>
                  </select>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={routeVisible}
                      onChange={(e) => setRouteVisible(e.target.checked)}
                      className="rounded border-slate-300 text-[#001868]"
                    />
                    {t('يظهر في شاشة تسجيل العملاء الجدد', 'Visible on customer registration')}
                  </label>
                  <div className="flex items-center gap-2">
                    {editingRouteId && (
                      <button
                        type="button"
                        onClick={resetForm}
                        className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
                      >
                        {t('إلغاء التعديل', 'Cancel')}
                      </button>
                    )}
                    <button
                      type="submit"
                      className="flex items-center gap-1.5 rounded-lg bg-[#001868] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#00124d] cursor-pointer"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {editingRouteId ? t('حفظ التعديل', 'Save Changes') : t('إضافة الخط', 'Add Route')}
                    </button>
                  </div>
                </div>
              </form>

              {loading ? (
                <div className="text-center py-8 text-xs text-slate-500">{t('جاري تحميل خطوط السير...', 'Loading routes...')}</div>
              ) : routes.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500 rounded-xl border border-dashed border-slate-300">
                  {t('لا توجد خطوط سير بعد. ابدأ بإضافة خط سير جديد أعلاه.', 'No sales routes yet. Create one above.')}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-100 text-slate-700 font-bold">
                      <tr>
                        <th className="p-2.5">{t('خط السير', 'Route')}</th>
                        <th className="p-2.5">{t('المندوب المسؤول', 'Representative')}</th>
                        <th className="p-2.5 text-center">{t('العملاء', 'Customers')}</th>
                        <th className="p-2.5 text-center">{t('بالتسجيل', 'Registration')}</th>
                        <th className="p-2.5 text-center">{t('الحالة', 'Status')}</th>
                        <th className="p-2.5 text-center">{t('إجراءات', 'Actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {routes.map((route) => {
                        const custCount = customers.filter((c) => c.salesRouteId === route.id).length;
                        return (
                          <tr key={route.id} className="hover:bg-slate-50">
                            <td className="p-2.5">
                              <div className="font-bold text-slate-800">{route.name}</div>
                              {route.description && <div className="text-[11px] text-slate-500">{route.description}</div>}
                            </td>
                            <td className="p-2.5">
                              <select
                                value={route.representativeId || ''}
                                onChange={(e) => void handleQuickRepChange(route.id, e.target.value)}
                                className="rounded border border-slate-300 bg-white px-2 py-1 text-xs focus:border-[#001868] focus:outline-none"
                              >
                                <option value="">{t('-- غير مسند --', '-- Unassigned --')}</option>
                                {representatives.map((rep) => (
                                  <option key={rep.id} value={rep.id}>{rep.name}</option>
                                ))}
                              </select>
                            </td>
                            <td className="p-2.5 text-center font-bold text-[#001868]">{custCount}</td>
                            <td className="p-2.5 text-center">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${route.visibleOnRegistration ? 'bg-blue-50 text-blue-700' : 'bg-slate-100 text-slate-500'}`}>
                                {route.visibleOnRegistration ? t('ظاهر', 'Visible') : t('مخفي', 'Hidden')}
                              </span>
                            </td>
                            <td className="p-2.5 text-center">
                              <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${route.status === 'active' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'}`}>
                                {route.status === 'active' ? t('نشط', 'Active') : t('معطل', 'Inactive')}
                              </span>
                            </td>
                            <td className="p-2.5 text-center">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingRouteId(route.id);
                                    setRouteName(route.name);
                                    setRouteDesc(route.description || '');
                                    setRouteStatus(route.status);
                                    setRouteVisible(route.visibleOnRegistration !== false);
                                    setRouteRepId(route.representativeId || '');
                                  }}
                                  className="px-2 py-1 rounded border border-slate-300 bg-white text-[11px] hover:bg-slate-100 cursor-pointer"
                                >
                                  {t('تعديل', 'Edit')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleToggleRouteStatus(route)}
                                  className="p-1 rounded border border-slate-300 bg-white hover:bg-slate-100 cursor-pointer"
                                  title={route.status === 'active' ? t('تعطيل', 'Disable') : t('تفعيل', 'Enable')}
                                >
                                  {route.status === 'active' ? <Ban className="w-3.5 h-3.5 text-rose-600" /> : <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'assign' && (
            <form onSubmit={handleAssignCustomer} className="rounded-xl border border-slate-200 bg-slate-50/70 p-4 space-y-3">
              <div className="text-xs font-bold text-[#001868] flex items-center gap-1.5">
                <UserCheck className="w-4 h-4" />
                {t('اعتماد أو نقل عميل إلى خط سير', 'Assign or Transfer Customer Route')}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">{t('العميل', 'Customer')}</label>
                  <select
                    value={selectedCustomerId}
                    onChange={(e) => {
                      const cid = e.target.value;
                      setSelectedCustomerId(cid);
                      const cust = customers.find((c) => c.id === cid);
                      setTargetRouteId(cust?.salesRouteId || cust?.proposedRouteId || '');
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#001868] focus:outline-none"
                    required
                  >
                    <option value="">{t('-- اختر العميل --', '-- Select Customer --')}</option>
                    {customers.map((c) => {
                      const routeNameTxt = routes.find((r) => r.id === c.salesRouteId)?.name;
                      const proposedTxt = !c.salesRouteId && c.proposedRouteId ? routes.find((r) => r.id === c.proposedRouteId)?.name : '';
                      return (
                        <option key={c.id} value={c.id}>
                          {c.name} {routeNameTxt ? `(${routeNameTxt})` : proposedTxt ? `[مقترح: ${proposedTxt}]` : '(بدون خط)'}
                        </option>
                      );
                    })}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">{t('خط السير المستهدف', 'Target Route')}</label>
                  <select
                    value={targetRouteId}
                    onChange={(e) => setTargetRouteId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#001868] focus:outline-none"
                  >
                    <option value="">{t('-- بدون خط سير (إلغاء الإسناد) --', '-- Unassigned --')}</option>
                    {routes.filter((r) => r.status === 'active').map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} {r.representativeName ? `(${r.representativeName})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">{t('سبب النقل / ملاحظات', 'Transfer Reason / Notes')}</label>
                <input
                  type="text"
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  placeholder={t('مثال: إعادة توزيع جغرافية أو اعتماد طلب التسجيل', 'e.g. Geographic reassignment')}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#001868] focus:outline-none"
                />
              </div>
              <button
                type="submit"
                className="rounded-lg bg-[#001868] px-4 py-2 text-xs font-bold text-white hover:bg-[#00124d] cursor-pointer"
              >
                {t('حفظ إسناد خط السير', 'Save Route Assignment')}
              </button>
            </form>
          )}

          {activeTab === 'history' && (
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">{t('اختر العميل لعرض تاريخ تنقلاته بين الخطوط', 'Select Customer')}</label>
                <select
                  value={historyCustomerId}
                  onChange={(e) => {
                    const cid = e.target.value;
                    setHistoryCustomerId(cid);
                    void loadHistory(cid);
                  }}
                  className="w-full sm:w-96 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-[#001868] focus:outline-none"
                >
                  <option value="">{t('-- اختر العميل --', '-- Select Customer --')}</option>
                  {customers.map((c) => (
                    <option key={c.id} value={c.id}>{c.name} ({c.code})</option>
                  ))}
                </select>
              </div>
              {historyLoading ? (
                <div className="text-center py-6 text-xs text-slate-500">{t('جاري التحميل...', 'Loading...')}</div>
              ) : historyRows.length === 0 ? (
                <div className="text-center py-6 text-xs text-slate-500 rounded-xl border border-dashed border-slate-300">
                  {historyCustomerId ? t('لا توجد تغييرات مسجلة لهذا العميل', 'No route changes recorded') : t('اختر عميلًا أولًا', 'Select a customer first')}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-100 text-slate-700 font-bold">
                      <tr>
                        <th className="p-2.5">{t('التاريخ', 'Date')}</th>
                        <th className="p-2.5">{t('من خط', 'From Route')}</th>
                        <th className="p-2.5">{t('إلى خط', 'To Route')}</th>
                        <th className="p-2.5">{t('بواسطة', 'Changed By')}</th>
                        <th className="p-2.5">{t('السبب', 'Reason')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {historyRows.map((h) => (
                        <tr key={h.id} className="hover:bg-slate-50">
                          <td className="p-2.5 font-mono text-[11px]">{String(h.changedAt || '').replace('T', ' ').slice(0, 16)}</td>
                          <td className="p-2.5">{h.fromRouteName || t('بدون خط', 'None')}</td>
                          <td className="p-2.5 font-bold text-[#001868]">{h.toRouteName || t('بدون خط', 'None')}</td>
                          <td className="p-2.5">{h.changedByName || '-'}</td>
                          <td className="p-2.5 text-slate-600">{h.reason || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
