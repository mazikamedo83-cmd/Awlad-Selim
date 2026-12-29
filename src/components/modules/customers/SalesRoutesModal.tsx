import React, { useEffect, useMemo, useState } from 'react';
import { InfiniteScrollSection } from '../../common/InfiniteScrollSection';
import {
  X,
  MapPin,
  Plus,
  UserCheck,
  History,
  CheckCircle2,
  Ban,
  Save,
  ArrowRightLeft,
  Trash2,
  Search,
  AlertTriangle,
  RefreshCw,
  ArrowLeftRight,
  Compass,
} from 'lucide-react';
import {
  Customer,
  CustomerRouteHistoryEntry,
  Representative,
  SalesRoute,
  UnmappedGeoArea,
} from '../../../types';
import {
  GeoCity,
  GeoGovernorate,
  GeoNeighborhood,
} from '../../../utils/egyptLocations';
import {
  fetchSalesRoutesApi,
  createSalesRouteApi,
  updateSalesRouteApi,
  deleteSalesRouteApi,
  moveNeighborhoodBetweenRoutesApi,
  rebindExistingCustomersByGeoApi,
  assignRepToRouteApi,
  assignCustomerToRouteApi,
  fetchCustomerRouteHistoryApi,
  fetchGeoGovernoratesApi,
  fetchGeoCitiesApi,
  fetchAdminGeoNeighborhoodsApi,
  createCustomNeighborhoodApi,
  updateCustomNeighborhoodCoordinatesApi,
  fetchUnmappedAreasApi,
} from '../../../services/api';
import { usePreferences } from '../../../context/PreferencesContext';
import { CustomerLocationPickerModal, PickedCustomerLocation } from '../../common/CustomerLocationPickerModal';

interface SalesRoutesModalProps {
  isOpen: boolean;
  onClose: () => void;
  representatives: Representative[];
  customers: Customer[];
  onRefreshData?: () => void;
}

type ModalTab = 'routes' | 'unmapped' | 'move' | 'assign' | 'history';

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
  const [unmappedAreas, setUnmappedAreas] = useState<UnmappedGeoArea[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activeTab, setActiveTab] = useState<ModalTab>('routes');

  // Cascading geo hierarchy
  const [governorates, setGovernorates] = useState<GeoGovernorate[]>([]);
  const [cities, setCities] = useState<GeoCity[]>([]);
  const [neighborhoods, setNeighborhoods] = useState<GeoNeighborhood[]>([]);
  const [loadingGeo, setLoadingGeo] = useState(false);
  const [nbSearch, setNbSearch] = useState('');
  const [newNbName, setNewNbName] = useState('');
  const [newNbLatitude, setNewNbLatitude] = useState('');
  const [newNbLongitude, setNewNbLongitude] = useState('');
  const [editingNeighborhoodId, setEditingNeighborhoodId] = useState<string | null>(null);
  const [showNeighborhoodMap, setShowNeighborhoodMap] = useState(false);
  const [addingNb, setAddingNb] = useState(false);

  // Create/Edit route form
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);
  const [routeName, setRouteName] = useState('');
  const [routeDesc, setRouteDesc] = useState('');
  const [routeStatus, setRouteStatus] = useState<'active' | 'inactive'>('active');
  const [routeVisible, setRouteVisible] = useState(true);
  const [routeRepId, setRouteRepId] = useState('');
  const [selectedGovId, setSelectedGovId] = useState('');
  const [selectedCityId, setSelectedCityId] = useState('');
  const [selectedNbIds, setSelectedNbIds] = useState<string[]>([]);
  const [syncExistingCustomers, setSyncExistingCustomers] = useState(false);

  // Delete confirmation (inline, no window.confirm)
  const [confirmDeleteRoute, setConfirmDeleteRoute] = useState<SalesRoute | null>(null);

  // Move neighborhood between routes
  const [moveFromRouteId, setMoveFromRouteId] = useState('');
  const [moveNeighborhoodId, setMoveNeighborhoodId] = useState('');
  const [moveToRouteId, setMoveToRouteId] = useState('');
  const [moveReason, setMoveReason] = useState('');

  // Assign customer to route
  const [selectedCustomerId, setSelectedCustomerId] = useState('');
  const [targetRouteId, setTargetRouteId] = useState('');
  const [transferReason, setTransferReason] = useState('');

  // Customer history
  const [historyCustomerId, setHistoryCustomerId] = useState('');
  const [historyRows, setHistoryRows] = useState<CustomerRouteHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);

  const [rebinding, setRebinding] = useState(false);

  const loadRoutes = async () => {
    setLoading(true);
    setError('');
    try {
      const [routesRes, govRes, unmappedRes] = await Promise.all([
        fetchSalesRoutesApi(),
        fetchGeoGovernoratesApi().catch(() => ({ ok: false, governorates: [] as GeoGovernorate[] })),
        fetchUnmappedAreasApi().catch(() => ({ ok: false, areas: [] as UnmappedGeoArea[] })),
      ]);
      setRoutes(Array.isArray(routesRes.routes) ? routesRes.routes : []);
      if (Array.isArray(govRes.governorates) && govRes.governorates.length > 0) {
        setGovernorates(govRes.governorates);
      }
      setUnmappedAreas(Array.isArray(unmappedRes.areas) ? unmappedRes.areas : []);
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

  useEffect(() => {
    if (!selectedGovId) {
      setCities([]);
      return;
    }
    let active = true;
    void fetchGeoCitiesApi(selectedGovId)
      .then((res) => {
        if (!active) return;
        setCities(Array.isArray(res.cities) ? res.cities : []);
      })
      .catch(() => {
        if (active) setCities([]);
      });
    return () => {
      active = false;
    };
  }, [selectedGovId]);

  useEffect(() => {
    if (!selectedCityId) {
      setNeighborhoods([]);
      return;
    }
    let active = true;
    setLoadingGeo(true);
    void fetchAdminGeoNeighborhoodsApi(selectedCityId, selectedGovId)
      .then((res) => {
        if (!active) return;
        setNeighborhoods(Array.isArray(res.neighborhoods) ? res.neighborhoods : []);
      })
      .catch(() => {
        if (active) setNeighborhoods([]);
      })
      .finally(() => {
        if (active) setLoadingGeo(false);
      });
    return () => {
      active = false;
    };
  }, [selectedCityId, selectedGovId]);

  const filteredNeighborhoods = useMemo(() => {
    const q = nbSearch.trim().toLowerCase();
    if (!q) return neighborhoods;
    return neighborhoods.filter((n) => n.name.toLowerCase().includes(q));
  }, [neighborhoods, nbSearch]);

  const moveFromRoute = useMemo(
    () => routes.find((r) => r.id === moveFromRouteId) || null,
    [routes, moveFromRouteId]
  );

  const resetForm = () => {
    setEditingRouteId(null);
    setRouteName('');
    setRouteDesc('');
    setRouteStatus('active');
    setRouteVisible(true);
    setRouteRepId('');
    setSelectedGovId('');
    setSelectedCityId('');
    setSelectedNbIds([]);
    setNbSearch('');
    setNewNbName('');
    setNewNbLatitude('');
    setNewNbLongitude('');
    setEditingNeighborhoodId(null);
    setSyncExistingCustomers(false);
  };

  const handleToggleNb = (nbId: string) => {
    setSelectedNbIds((prev) =>
      prev.includes(nbId) ? prev.filter((id) => id !== nbId) : [...prev, nbId]
    );
  };

  const handleSelectAllAvailableNbs = () => {
    const ids = filteredNeighborhoods
      .filter((n) => !n.boundRouteId || n.boundRouteId === editingRouteId)
      .map((n) => n.id);
    setSelectedNbIds((prev) => Array.from(new Set([...prev, ...ids])));
  };

  const handleClearNbs = () => {
    setSelectedNbIds([]);
  };


  const handleEditCustomNeighborhood = (neighborhood: GeoNeighborhood) => {
    setEditingNeighborhoodId(neighborhood.id);
    setNewNbName(neighborhood.name);
    setNewNbLatitude(neighborhood.latitude == null ? '' : String(neighborhood.latitude));
    setNewNbLongitude(neighborhood.longitude == null ? '' : String(neighborhood.longitude));
    setError('');
    setNotice('');
  };

  const handleSaveCustomNeighborhoodCoordinates = async () => {
    if (!editingNeighborhoodId) return;
    if (!newNbLatitude.trim() || !newNbLongitude.trim()) {
      setError(t('حدد خط العرض والطول معًا من الخريطة أو الحقول', 'Enter both latitude and longitude'));
      return;
    }
    setAddingNb(true);
    setError('');
    try {
      await updateCustomNeighborhoodCoordinatesApi(editingNeighborhoodId, {
        latitude: Number(newNbLatitude),
        longitude: Number(newNbLongitude),
      });
      const refreshed = await fetchAdminGeoNeighborhoodsApi(selectedCityId, selectedGovId);
      setNeighborhoods(Array.isArray(refreshed.neighborhoods) ? refreshed.neighborhoods : []);
      setNotice(t('تم تحديث دبوس الحي. لم يتغير معرفه أو ربطه بخط السير أو العملاء الحاليين.', 'Neighborhood pin updated. Its ID, route binding, and existing customers were preserved.'));
      setEditingNeighborhoodId(null);
      setNewNbName('');
      setNewNbLatitude('');
      setNewNbLongitude('');
    } catch (err: any) {
      setError(err?.message || t('تعذر تحديث موقع الحي', 'Failed to update neighborhood pin'));
    } finally {
      setAddingNb(false);
    }
  };

  const handleAddCustomNeighborhood = async () => {
    const clean = newNbName.trim();
    if (clean.length < 2 || !selectedCityId) {
      setError(t('يرجى اختيار المدينة وإدخال اسم الحي (حرفين على الأقل)', 'Select a city and enter neighborhood name'));
      return;
    }
    setAddingNb(true);
    setError('');
    try {
      const res = await createCustomNeighborhoodApi({
        governorateId: selectedGovId || undefined,
        cityId: selectedCityId,
        name: clean,
        latitude: newNbLatitude.trim() ? Number(newNbLatitude) : undefined,
        longitude: newNbLongitude.trim() ? Number(newNbLongitude) : undefined,
      });
      let created = res.neighborhood;
      if (created?.id) {
        if (created.alreadyExists && created.isCustom && newNbLatitude.trim() && newNbLongitude.trim()) {
          const updated = await updateCustomNeighborhoodCoordinatesApi(created.id, {
            latitude: Number(newNbLatitude),
            longitude: Number(newNbLongitude),
          });
          created = updated.neighborhood;
        }
        const refreshed = await fetchAdminGeoNeighborhoodsApi(selectedCityId, selectedGovId);
        setNeighborhoods(Array.isArray(refreshed.neighborhoods) ? refreshed.neighborhoods : []);
        setSelectedNbIds((prev) => (prev.includes(created.id) ? prev : [...prev, created.id]));
        setNewNbName('');
        setNewNbLatitude('');
        setNewNbLongitude('');
        setNotice(t(
          created.latitude != null && created.longitude != null
            ? `تم إضافة الحي "${created.name}" وحفظ موقعه ليشارك في مطابقة GPS`
            : `تم إضافة الحي "${created.name}" بدون إحداثيات؛ سيظل متاحًا للاختيار اليدوي حتى تحديد موقعه`,
          created.latitude != null && created.longitude != null
            ? `Added "${created.name}" with coordinates for GPS matching`
            : `Added "${created.name}" without coordinates; manual selection remains available`
        ));
      }
    } catch (err: any) {
      setError(err?.message || t('تعذر إضافة الحي الجديد', 'Failed to add neighborhood'));
    } finally {
      setAddingNb(false);
    }
  };

  const handleSaveRoute = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setNotice('');
    if (routeName.trim().length < 2) {
      setError(t('يرجى إدخال اسم خط السير', 'Please enter route name'));
      return;
    }
    const govObj = governorates.find((g) => g.id === selectedGovId);
    const cityObj = cities.find((c) => c.id === selectedCityId);
    setSaving(true);
    try {
      if (editingRouteId) {
        await updateSalesRouteApi(editingRouteId, {
          name: routeName.trim(),
          description: routeDesc.trim(),
          status: routeStatus,
          visibleOnRegistration: routeVisible,
          representativeId: routeRepId || null,
          governorateId: selectedGovId || undefined,
          governorateName: govObj?.name || undefined,
          cityId: selectedCityId || undefined,
          cityName: cityObj?.name || undefined,
          neighborhoodIds: selectedCityId ? selectedNbIds : undefined,
          syncExistingCustomers,
        });
        setNotice(t('تم تحديث خط السير وربط الأحياء بنجاح', 'Sales route updated'));
      } else {
        await createSalesRouteApi({
          name: routeName.trim(),
          description: routeDesc.trim(),
          status: routeStatus,
          visibleOnRegistration: routeVisible,
          representativeId: routeRepId || undefined,
          governorateId: selectedGovId || undefined,
          governorateName: govObj?.name || undefined,
          cityId: selectedCityId || undefined,
          cityName: cityObj?.name || undefined,
          neighborhoodIds: selectedNbIds,
          syncExistingCustomers,
        });
        setNotice(t('تم إنشاء خط السير وربطه بالمناطق بنجاح', 'Sales route created'));
      }
      resetForm();
      await loadRoutes();
      onRefreshData?.();
    } catch (err: any) {
      setError(err?.message || t('فشل حفظ خط السير', 'Failed to save route'));
    } finally {
      setSaving(false);
    }
  };

  const handleEditRoute = (route: SalesRoute) => {
    setEditingRouteId(route.id);
    setRouteName(route.name);
    setRouteDesc(route.description || '');
    setRouteStatus(route.status);
    setRouteVisible(route.visibleOnRegistration !== false);
    setRouteRepId(route.representativeId || '');
    setSelectedGovId(route.governorateId || '');
    setSelectedCityId(route.cityId || '');
    setSelectedNbIds(
      Array.isArray(route.neighborhoodIds)
        ? route.neighborhoodIds
        : (route.neighborhoods || []).map((n) => n.id)
    );
    setSyncExistingCustomers(false);
    setActiveTab('routes');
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

  const handleConfirmDelete = async () => {
    if (!confirmDeleteRoute) return;
    setError('');
    setNotice('');
    try {
      await deleteSalesRouteApi(confirmDeleteRoute.id);
      setNotice(t(`تم حذف خط السير "${confirmDeleteRoute.name}" بأمان`, 'Route deleted safely'));
      setConfirmDeleteRoute(null);
      if (editingRouteId === confirmDeleteRoute.id) resetForm();
      await loadRoutes();
      onRefreshData?.();
    } catch (err: any) {
      setError(err?.message || t('تعذر حذف خط السير لارتباطه ببيانات', 'Cannot delete route while referenced'));
      setConfirmDeleteRoute(null);
    }
  };

  const handleMoveNeighborhood = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!moveFromRouteId || !moveNeighborhoodId || !moveToRouteId) {
      setError(t('يرجى اختيار خط المصدر والحي والخط المستهدف', 'Select source route, neighborhood, and destination route'));
      return;
    }
    if (moveFromRouteId === moveToRouteId) {
      setError(t('لا يمكن نقل الحي إلى نفس خط السير', 'Cannot move neighborhood to same route'));
      return;
    }
    setError('');
    setNotice('');
    setSaving(true);
    try {
      const res = await moveNeighborhoodBetweenRoutesApi(moveFromRouteId, {
        toRouteId: moveToRouteId,
        neighborhoodId: moveNeighborhoodId,
        reason: moveReason.trim() || undefined,
      });
      setNotice(
        t(
          `تم نقل الحي بنجاح وتحديث ${res.movedCustomersCount} عميل دون المساس بالطلبات أو الفواتير القديمة`,
          `Moved neighborhood and updated ${res.movedCustomersCount} customers safely`
        )
      );
      setMoveNeighborhoodId('');
      setMoveReason('');
      await loadRoutes();
      onRefreshData?.();
    } catch (err: any) {
      setError(err?.message || t('فشل نقل الحي بين خطوط السير', 'Failed to move neighborhood'));
    } finally {
      setSaving(false);
    }
  };

  const handleRebindUnassigned = async () => {
    setRebinding(true);
    setError('');
    setNotice('');
    try {
      const res = await rebindExistingCustomersByGeoApi({ onlyUnassigned: true });
      setNotice(
        t(
          `تمت إعادة ربط ${res.reboundCount} عميل تلقائيًا حسب الحي (تخطي ${res.skippedCount})`,
          `Rebound ${res.reboundCount} customers automatically`
        )
      );
      await loadRoutes();
      onRefreshData?.();
    } catch (err: any) {
      setError(err?.message || t('فشل إعادة ربط العملاء الحاليين', 'Failed to rebind customers'));
    } finally {
      setRebinding(false);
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
      await loadRoutes();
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
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/65 p-2 sm:p-4 backdrop-blur-xs"
      dir={dir}
    >
      <div className="w-full max-w-5xl max-h-[92vh] flex flex-col rounded-xl bg-white dark:bg-slate-900 shadow-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between bg-[#001868] text-white px-4 sm:px-5 py-3 border-b-2 border-[#FFB800]">
          <div className="flex items-center gap-2.5">
            <Compass className="w-5 h-5 text-[#FFB800] shrink-0" />
            <div>
              <h2 className="text-sm sm:text-base font-bold">
                {t('إدارة خطوط السير والربط الجغرافي التلقائي', 'Sales Routes & Geo Auto-Binding')}
              </h2>
              <p className="text-[11px] text-blue-100/90">
                {t(
                  'أنشئ خطوط السير بحرية واربط كل خط بالمحافظة والمدينة والأحياء ليُعيَّن تلقائيًا عند تسجيل العملاء',
                  'Bind routes to governorate, city, and neighborhoods for automatic customer routing'
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 hover:bg-white/10 transition-colors cursor-pointer"
            aria-label={t('إغلاق', 'Close')}
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex overflow-x-auto border-b border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 px-3 sm:px-4 gap-1.5 pt-2 shrink-0">
          {[
            { id: 'routes' as ModalTab, icon: MapPin, label: `${t('خطوط السير', 'Routes')} (${routes.length})` },
            {
              id: 'unmapped' as ModalTab,
              icon: AlertTriangle,
              label: `${t('مناطق غير مربوطة', 'Unmapped Areas')} (${unmappedAreas.length})`,
              highlight: unmappedAreas.length > 0,
            },
            { id: 'move' as ModalTab, icon: ArrowLeftRight, label: t('نقل حي بين الخطوط', 'Move Neighborhood') },
            { id: 'assign' as ModalTab, icon: ArrowRightLeft, label: t('إسناد / نقل عميل', 'Assign Customer') },
            { id: 'history' as ModalTab, icon: History, label: t('سجل التنقلات', 'Route History') },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`whitespace-nowrap px-3 py-2 text-xs font-bold rounded-t-lg border border-b-0 flex items-center gap-1.5 cursor-pointer transition-colors ${
                  active
                    ? 'bg-white dark:bg-slate-900 text-[#001868] dark:text-[#FFB800] border-slate-200 dark:border-slate-700'
                    : 'text-slate-600 dark:text-slate-300 border-transparent hover:text-[#001868] dark:hover:text-white'
                }`}
              >
                <Icon className={`w-3.5 h-3.5 ${tab.highlight && !active ? 'text-amber-500' : ''}`} />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Body */}
        <div className="p-3 sm:p-4 overflow-y-auto flex-1 space-y-4 text-slate-800 dark:text-slate-100">
          {error && (
            <div className="rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 px-3 py-2 text-xs text-rose-700 dark:text-rose-200 font-medium flex items-center justify-between gap-2">
              <span>{error}</span>
              <button type="button" onClick={() => setError('')} className="text-rose-500 hover:text-rose-700 cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
          {notice && (
            <div className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-200 font-medium flex items-center justify-between gap-2">
              <span>{notice}</span>
              <button type="button" onClick={() => setNotice('')} className="text-emerald-500 hover:text-emerald-700 cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {confirmDeleteRoute && (
            <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/60 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-bold text-rose-800 dark:text-rose-200">
                {t(
                  `هل تريد حذف خط السير "${confirmDeleteRoute.name}"؟ (يُمنع الحذف إذا كان مرتبطًا بعملاء أو طلبات أو فواتير)`,
                  `Delete route "${confirmDeleteRoute.name}"?`
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfirmDeleteRoute(null)}
                  className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-xs font-medium cursor-pointer"
                >
                  {t('إلغاء', 'Cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmDelete()}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 cursor-pointer"
                >
                  {t('تأكيد الحذف', 'Confirm Delete')}
                </button>
              </div>
            </div>
          )}

          {/* TAB 1: ROUTES & GEO BINDING */}
          {activeTab === 'routes' && (
            <div className="space-y-4">
              <form
                onSubmit={handleSaveRoute}
                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-3.5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-[#001868] dark:text-[#FFB800] flex items-center gap-1.5">
                    <Plus className="w-4 h-4" />
                    {editingRouteId ? t('تعديل خط السير وربط الأحياء', 'Edit Route & Areas') : t('إضافة خط سير جديد', 'Add New Route')}
                  </div>
                  <button
                    type="button"
                    disabled={rebinding}
                    onClick={() => void handleRebindUnassigned()}
                    className="flex items-center gap-1 rounded-lg border border-[#001868]/30 dark:border-[#FFB800]/40 bg-white dark:bg-slate-800 px-2.5 py-1 text-[11px] font-bold text-[#001868] dark:text-[#FFB800] hover:bg-blue-50 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${rebinding ? 'animate-spin' : ''}`} />
                    {t('إعادة ربط العملاء غير المربوطين', 'Rebind Unassigned Customers')}
                  </button>
                </div>

                {/* Basic fields */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      {t('اسم خط السير *', 'Route Name *')}
                    </label>
                    <input
                      type="text"
                      value={routeName}
                      onChange={(e) => setRouteName(e.target.value)}
                      placeholder={t('اكتب الاسم الذي تريده...', 'Enter custom route name...')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-[#001868] dark:focus:border-[#FFB800] focus:outline-none"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      {t('وصف اختياري', 'Description')}
                    </label>
                    <input
                      type="text"
                      value={routeDesc}
                      onChange={(e) => setRouteDesc(e.target.value)}
                      placeholder={t('ملاحظة أو نطاق التغطية', 'Coverage notes')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-[#001868] dark:focus:border-[#FFB800] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      {t('المندوب المسؤول', 'Representative')}
                    </label>
                    <select
                      value={routeRepId}
                      onChange={(e) => setRouteRepId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-[#001868] dark:focus:border-[#FFB800] focus:outline-none"
                    >
                      <option value="">{t('-- بدون مندوب حاليًا --', '-- No rep assigned --')}</option>
                      {representatives.map((rep) => (
                        <option key={rep.id} value={rep.id}>{rep.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                      {t('الحالة', 'Status')}
                    </label>
                    <select
                      value={routeStatus}
                      onChange={(e) => setRouteStatus(e.target.value as 'active' | 'inactive')}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs focus:border-[#001868] dark:focus:border-[#FFB800] focus:outline-none"
                    >
                      <option value="active">{t('نشط', 'Active')}</option>
                      <option value="inactive">{t('معطل', 'Inactive')}</option>
                    </select>
                  </div>
                </div>

                {/* Geographic binding */}
                <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-3 space-y-2.5">
                  <div className="text-[11px] font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-[#001868] dark:text-[#FFB800]" />
                    {t('الربط الجغرافي (المحافظة ← المدينة/المركز ← الأحياء)', 'Geographic Binding (Governorate → City → Neighborhoods)')}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <select
                      value={selectedGovId}
                      onChange={(e) => {
                        setSelectedGovId(e.target.value);
                        setSelectedCityId('');
                        setSelectedNbIds([]);
                        setEditingNeighborhoodId(null);
                        setNewNbName('');
                        setNewNbLatitude('');
                        setNewNbLongitude('');
                        setShowNeighborhoodMap(false);
                      }}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-xs focus:border-[#001868] dark:focus:border-[#FFB800] focus:outline-none"
                    >
                      <option value="">{t('-- اختر المحافظة --', '-- Select Governorate --')}</option>
                      {governorates.map((g) => (
                        <option key={g.id} value={g.id}>{g.name}</option>
                      ))}
                    </select>
                    <select
                      value={selectedCityId}
                      onChange={(e) => {
                        setSelectedCityId(e.target.value);
                        setSelectedNbIds([]);
                        setEditingNeighborhoodId(null);
                        setNewNbName('');
                        setNewNbLatitude('');
                        setNewNbLongitude('');
                        setShowNeighborhoodMap(false);
                      }}
                      disabled={!selectedGovId}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-2 text-xs focus:border-[#001868] dark:focus:border-[#FFB800] focus:outline-none disabled:opacity-50"
                    >
                      <option value="">{t('-- اختر المدينة / المركز --', '-- Select City / Center --')}</option>
                      {cities.map((c) => (
                        <option key={c.id} value={c.id}>{c.displayName || c.name}</option>
                      ))}
                    </select>
                  </div>

                  {selectedCityId && (
                    <div className="space-y-2 pt-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="relative flex-1 min-w-[160px]">
                          <Search className="w-3.5 h-3.5 text-slate-400 absolute top-1/2 -translate-y-1/2 right-2.5 pointer-events-none" />
                          <input
                            type="text"
                            value={nbSearch}
                            onChange={(e) => setNbSearch(e.target.value)}
                            placeholder={t('ابحث داخل الأحياء...', 'Search neighborhoods...')}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 pr-8 pl-2.5 py-1.5 text-[11px] focus:outline-none"
                          />
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px]">
                          <span className="font-bold text-[#001868] dark:text-[#FFB800]">
                            {t(`محدد: ${selectedNbIds.length}`, `Selected: ${selectedNbIds.length}`)}
                          </span>
                          <button
                            type="button"
                            onClick={handleSelectAllAvailableNbs}
                            className="px-2 py-1 rounded border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            {t('تحديد المتاح', 'Select Available')}
                          </button>
                          <button
                            type="button"
                            onClick={handleClearNbs}
                            className="px-2 py-1 rounded border border-slate-300 dark:border-slate-600 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                          >
                            {t('مسح', 'Clear')}
                          </button>
                        </div>
                      </div>

                      {loadingGeo ? (
                        <div className="text-center py-3 text-[11px] text-slate-500">{t('جاري تحميل الأحياء...', 'Loading neighborhoods...')}</div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-1.5 max-h-44 overflow-y-auto p-1 border border-slate-200 dark:border-slate-700 rounded-lg">
                          {filteredNeighborhoods.map((nb) => {
                            const boundOther = nb.boundRouteId && nb.boundRouteId !== editingRouteId;
                            const checked = selectedNbIds.includes(nb.id);
                            return (
                              <div
                                key={nb.id}
                                className={`flex items-center justify-between gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] transition-colors ${
                                  boundOther
                                    ? 'border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200 cursor-not-allowed opacity-85'
                                    : checked
                                    ? 'border-[#001868] dark:border-[#FFB800] bg-blue-50 dark:bg-blue-950/40 text-[#001868] dark:text-[#FFB800] font-bold cursor-pointer'
                                    : 'border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer'
                                }`}
                              >
                                <span className="flex items-center gap-1.5 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={Boolean(boundOther)}
                                    onChange={() => handleToggleNb(nb.id)}
                                    className="rounded border-slate-300 text-[#001868]"
                                  />
                                  <span className="truncate">{nb.name}</span>
                                </span>
                                {nb.isCustom && (
                                  <button
                                    type="button"
                                    onClick={() => handleEditCustomNeighborhood(nb)}
                                    className="shrink-0 px-1.5 py-0.5 rounded border border-sky-300 dark:border-sky-800 text-sky-700 dark:text-sky-300 text-[9px] font-bold hover:bg-sky-50 dark:hover:bg-slate-800"
                                  >
                                    {t('تعديل الموقع', 'Edit pin')}
                                  </button>
                                )}
                                {boundOther && (
                                  <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-200/70 dark:bg-amber-900 text-amber-900 dark:text-amber-100 shrink-0 max-w-[90px] truncate" title={nb.boundRouteName || ''}>
                                    {nb.boundRouteName || t('مربوط', 'Bound')}
                                  </span>
                                )}
                              </div>
                            );
                          })}
                          {filteredNeighborhoods.length === 0 && (
                            <div className="col-span-full text-center py-2 text-[11px] text-slate-400">
                              {t('لا توجد نتائج مطابقة', 'No matching neighborhoods')}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Inline custom neighborhood */}
                      <div className="space-y-2 pt-1">
                        <input
                          type="text"
                          value={newNbName}
                          onChange={(e) => setNewNbName(e.target.value)}
                          placeholder={t('اسم الحي/المنطقة الجديدة...', 'New neighborhood name...')}
                          disabled={Boolean(editingNeighborhoodId)}
                          
                          className="w-full rounded-lg border border-dashed border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 px-3 py-1.5 text-[11px] focus:outline-none"
                        />
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <input
                            type="number"
                            step="any"
                            min="-90"
                            max="90"
                            value={newNbLatitude}
                            onChange={(e) => setNewNbLatitude(e.target.value)}
                            placeholder={t('خط العرض Latitude (اختياري)', 'Latitude (optional)')}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-1.5 text-[11px] focus:outline-none"
                          />
                          <input
                            type="number"
                            step="any"
                            min="-180"
                            max="180"
                            value={newNbLongitude}
                            onChange={(e) => setNewNbLongitude(e.target.value)}
                            placeholder={t('خط الطول Longitude (اختياري)', 'Longitude (optional)')}
                            className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-1.5 text-[11px] focus:outline-none"
                          />
                        </div>
                        <button
                          type="button"
                          onClick={() => setShowNeighborhoodMap(true)}
                          className="px-3 py-1.5 rounded-lg border border-sky-600 text-sky-700 dark:text-sky-300 text-[11px] font-bold hover:bg-sky-50 dark:hover:bg-slate-700"
                        >
                          {editingNeighborhoodId ? t('تعديل دبوس الحي على الخريطة', 'Adjust neighborhood pin') : t('تحديد النقطة على الخريطة', 'Pick point on map')}
                        </button>
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">
                          {t('أدخل إحداثيات نقطة داخل الحي ليشارك في اقتراح أقرب حي عبر GPS. يجب إدخال الإحداثيين معًا؛ بدونها يظل الاختيار يدويًا.', 'Enter a point inside the area to enable GPS suggestions. Both coordinates are required; otherwise the area stays manual-only.')}
                        </p>
                        <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={addingNb || (editingNeighborhoodId ? (!newNbLatitude.trim() || !newNbLongitude.trim()) : newNbName.trim().length < 2)}
                          onClick={() => void (editingNeighborhoodId ? handleSaveCustomNeighborhoodCoordinates() : handleAddCustomNeighborhood())}
                          className="px-3 py-1.5 rounded-lg border border-[#001868] dark:border-[#FFB800] text-[#001868] dark:text-[#FFB800] text-[11px] font-bold hover:bg-blue-50 dark:hover:bg-slate-700 cursor-pointer disabled:opacity-50"
                        >
                          {addingNb ? t('جاري الحفظ...', 'Saving...') : (editingNeighborhoodId ? t('حفظ موقع الحي', 'Save neighborhood pin') : t('+ إضافة حي', '+ Add Area'))}
                        </button>
                        </div>
                        {editingNeighborhoodId && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNeighborhoodId(null);
                              setNewNbName('');
                              setNewNbLatitude('');
                              setNewNbLongitude('');
                            }}
                            className="text-[10px] text-slate-500 underline"
                          >
                            {t('إلغاء تعديل الموقع', 'Cancel pin edit')}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>

                {/* Form footer */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={syncExistingCustomers}
                        onChange={(e) => setSyncExistingCustomers(e.target.checked)}
                        className="rounded border-slate-300 text-[#001868]"
                      />
                      {t('تحديث العملاء الحاليين في الأحياء المختارة تلقائيًا', 'Sync existing customers in selected areas')}
                    </label>
                    <label className="flex items-center gap-1.5 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={routeVisible}
                        onChange={(e) => setRouteVisible(e.target.checked)}
                        className="rounded border-slate-300 text-[#001868]"
                      />
                      {t('متاح للربط التلقائي عند التسجيل', 'Enabled for auto-assignment')}
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    {editingRouteId && (
                      <button
                        type="button"
                        onClick={resetForm}
                        className="rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                      >
                        {t('إلغاء التعديل', 'Cancel')}
                      </button>
                    )}
                    <button
                      type="submit"
                      disabled={saving}
                      className="flex items-center gap-1.5 rounded-lg bg-[#001868] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#00124d] cursor-pointer disabled:opacity-60"
                    >
                      <Save className="w-3.5 h-3.5" />
                      {saving
                        ? t('جاري الحفظ...', 'Saving...')
                        : editingRouteId
                        ? t('حفظ التعديل', 'Save Changes')
                        : t('إنشاء خط السير', 'Create Route')}
                    </button>
                  </div>
                </div>
              </form>

              {loading ? (
                <div className="text-center py-8 text-xs text-slate-500">{t('جاري تحميل خطوط السير...', 'Loading routes...')}</div>
              ) : routes.length === 0 ? (
                <div className="text-center py-8 text-xs text-slate-500 rounded-xl border border-dashed border-slate-300 dark:border-slate-700">
                  {t('لا توجد خطوط سير بعد. ابدأ بإضافة خط سير جديد أعلاه.', 'No sales routes yet. Create one above.')}
                </div>
              ) : (
                <InfiniteScrollSection
                  items={routes}
                  getKey={(r) => String(r.id)}
                  serverEntity="sales_routes"
                  className="overflow-x-auto max-h-[55vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700"
                >
                  {(visibleRoutes) => (
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">
                      <tr>
                        <th className="p-2.5">{t('خط السير', 'Route')}</th>
                        <th className="p-2.5">{t('المحافظة / المدينة', 'Gov / City')}</th>
                        <th className="p-2.5">{t('الأحياء المربوطة', 'Neighborhoods')}</th>
                        <th className="p-2.5">{t('المندوب', 'Rep')}</th>
                        <th className="p-2.5 text-center">{t('العملاء', 'Customers')}</th>
                        <th className="p-2.5 text-center">{t('الحالة', 'Status')}</th>
                        <th className="p-2.5 text-center">{t('إجراءات', 'Actions')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                      {visibleRoutes.map((route) => {
                        const custCount = route.customerCount ?? customers.filter((c) => c.salesRouteId === route.id).length;
                        const nbs = route.neighborhoods || [];
                        return (
                          <tr key={route.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                            <td className="p-2.5 align-top">
                              <div className="font-bold text-slate-900 dark:text-white">{route.name}</div>
                              {route.description && <div className="text-[11px] text-slate-500 dark:text-slate-400">{route.description}</div>}
                            </td>
                            <td className="p-2.5 align-top text-[11px]">
                              {route.governorateName || route.cityName ? (
                                <div>
                                  <div className="font-semibold">{route.governorateName || '-'}</div>
                                  <div className="text-slate-500 dark:text-slate-400">{route.cityName || '-'}</div>
                                </div>
                              ) : (
                                <span className="text-slate-400">{t('غير محدد', 'Unbound')}</span>
                              )}
                            </td>
                            <td className="p-2.5 align-top max-w-[240px]">
                              {nbs.length === 0 ? (
                                <span className="text-[11px] text-slate-400">{t('بدون أحياء', 'No areas')}</span>
                              ) : (
                                <div className="space-y-1">
                                  <div className="text-[10px] font-bold text-[#001868] dark:text-[#FFB800]">
                                    {nbs.length} {t('حي / منطقة', 'areas')}
                                  </div>
                                  <div className="flex flex-wrap gap-1">
                                    {nbs.slice(0, 4).map((nb) => (
                                      <span
                                        key={nb.id}
                                        className="px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-800 dark:text-blue-200 text-[10px]"
                                      >
                                        {nb.name}
                                      </span>
                                    ))}
                                    {nbs.length > 4 && (
                                      <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[10px]">
                                        +{nbs.length - 4}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              )}
                            </td>
                            <td className="p-2.5 align-top">
                              <select
                                value={route.representativeId || ''}
                                onChange={(e) => void handleQuickRepChange(route.id, e.target.value)}
                                className="rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 px-2 py-1 text-[11px] focus:border-[#001868] focus:outline-none max-w-[140px]"
                              >
                                <option value="">{t('-- غير مسند --', '-- Unassigned --')}</option>
                                {representatives.map((rep) => (
                                  <option key={rep.id} value={rep.id}>{rep.name}</option>
                                ))}
                              </select>
                            </td>
                            <td className="p-2.5 align-top text-center font-bold text-[#001868] dark:text-[#FFB800]">{custCount}</td>
                            <td className="p-2.5 align-top text-center">
                              <span
                                className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                  route.status === 'active'
                                    ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                    : 'bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300'
                                }`}
                              >
                                {route.status === 'active' ? t('نشط', 'Active') : t('معطل', 'Inactive')}
                              </span>
                            </td>
                            <td className="p-2.5 align-top text-center">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleEditRoute(route)}
                                  className="px-2 py-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-[11px] hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                                >
                                  {t('تعديل', 'Edit')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleToggleRouteStatus(route)}
                                  className="p-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer"
                                  title={route.status === 'active' ? t('تعطيل', 'Disable') : t('تفعيل', 'Enable')}
                                >
                                  {route.status === 'active' ? (
                                    <Ban className="w-3.5 h-3.5 text-amber-600" />
                                  ) : (
                                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                                  )}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteRoute(route)}
                                  className="p-1 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/60 cursor-pointer"
                                  title={t('حذف آمن', 'Safe Delete')}
                                >
                                  <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}
            </div>
          )}

          {/* TAB 2: UNMAPPED AREAS */}
          {activeTab === 'unmapped' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-600 dark:text-slate-300">
                  {t(
                    'المناطق والأحياء المسجّل بها عملاء حاليًا ولا تتبع أي خط سير نشط:',
                    'Customer areas not currently bound to any active sales route:'
                  )}
                </p>
                <button
                  type="button"
                  disabled={rebinding}
                  onClick={() => void handleRebindUnassigned()}
                  className="flex items-center gap-1.5 rounded-lg bg-[#001868] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#00124d] cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${rebinding ? 'animate-spin' : ''}`} />
                  {t('إعادة مطابقة العملاء غير المربوطين', 'Rebind Unassigned')}
                </button>
              </div>
              {unmappedAreas.length === 0 ? (
                <div className="text-center py-8 text-xs text-emerald-700 dark:text-emerald-300 rounded-xl border border-dashed border-emerald-300 dark:border-emerald-800 bg-emerald-50/40 dark:bg-emerald-950/20">
                  {t('ممتاز! جميع مناطق العملاء المسجلين مرتبطة بخطوط سير نشطة.', 'All customer areas are bound to active routes.')}
                </div>
              ) : (
                <InfiniteScrollSection
                  items={unmappedAreas}
                  getKey={(a, idx) => `${a.cityId || a.cityName}-${a.neighborhoodId || a.neighborhoodName}-${idx}`}
                  className="overflow-x-auto max-h-[55vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700"
                >
                  {(visibleUnmapped) => (
                  <table className="w-full text-xs text-right">
                    <thead className="bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 font-bold">
                      <tr>
                        <th className="p-2.5">{t('المحافظة', 'Governorate')}</th>
                        <th className="p-2.5">{t('المدينة / المركز', 'City')}</th>
                        <th className="p-2.5">{t('الحي / المنطقة', 'Neighborhood')}</th>
                        <th className="p-2.5 text-center">{t('عدد العملاء', 'Customers')}</th>
                        <th className="p-2.5 text-center">{t('إجراء سريع', 'Action')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                      {visibleUnmapped.map((area, idx) => (
                        <tr key={`${area.cityId || area.cityName}-${area.neighborhoodId || area.neighborhoodName}-${idx}`}>
                          <td className="p-2.5">{area.governorateName || '-'}</td>
                          <td className="p-2.5">{area.cityName || '-'}</td>
                          <td className="p-2.5 font-bold">{area.neighborhoodName || '-'}</td>
                          <td className="p-2.5 text-center font-bold text-amber-700 dark:text-amber-300">{area.customerCount}</td>
                          <td className="p-2.5 text-center">
                            <button
                              type="button"
                              onClick={() => {
                                resetForm();
                                if (area.governorateId) setSelectedGovId(area.governorateId);
                                if (area.cityId) setSelectedCityId(area.cityId);
                                if (area.neighborhoodId) setSelectedNbIds([area.neighborhoodId]);
                                setActiveTab('routes');
                              }}
                              className="px-2.5 py-1 rounded-lg bg-[#001868] text-white text-[11px] font-bold hover:bg-[#00124d] cursor-pointer"
                            >
                              {t('ربط بخط سير', 'Bind to Route')}
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}
            </div>
          )}

          {/* TAB 3: MOVE NEIGHBORHOOD BETWEEN ROUTES */}
          {activeTab === 'move' && (
            <form
              onSubmit={handleMoveNeighborhood}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3"
            >
              <div className="text-xs font-bold text-[#001868] dark:text-[#FFB800] flex items-center gap-1.5">
                <ArrowLeftRight className="w-4 h-4" />
                {t('نقل حي/منطقة من خط سير إلى آخر', 'Move Neighborhood Between Routes')}
              </div>
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                {t(
                  'سيتم نقل ارتباط الحي والعملاء المسجلين فيه إلى الخط الجديد تلقائيًا مع تسجيل الحركة في سجل كل عميل، ودون أي تغيير على الطلبات أو الفواتير التاريخية.',
                  'Atomically moves the neighborhood binding and affected customers while preserving historical orders and invoices.'
                )}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold mb-1">{t('من خط سير (المصدر)', 'From Route')}</label>
                  <select
                    value={moveFromRouteId}
                    onChange={(e) => {
                      setMoveFromRouteId(e.target.value);
                      setMoveNeighborhoodId('');
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                    required
                  >
                    <option value="">{t('-- اختر خط المصدر --', '-- Source Route --')}</option>
                    {routes.filter((r) => (r.neighborhoods || []).length > 0).map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({(r.neighborhoods || []).length} {t('أحياء', 'areas')})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold mb-1">{t('الحي المراد نقله', 'Neighborhood')}</label>
                  <select
                    value={moveNeighborhoodId}
                    onChange={(e) => setMoveNeighborhoodId(e.target.value)}
                    disabled={!moveFromRoute}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs disabled:opacity-50"
                    required
                  >
                    <option value="">{t('-- اختر الحي --', '-- Select Area --')}</option>
                    {(moveFromRoute?.neighborhoods || []).map((nb) => (
                      <option key={nb.id} value={nb.id}>{nb.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold mb-1">{t('إلى خط سير (الهدف)', 'To Route')}</label>
                  <select
                    value={moveToRouteId}
                    onChange={(e) => setMoveToRouteId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                    required
                  >
                    <option value="">{t('-- اختر خط الهدف --', '-- Target Route --')}</option>
                    {routes
                      .filter((r) => r.status === 'active' && r.id !== moveFromRouteId)
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name} {r.cityName ? `(${r.cityName})` : ''}
                        </option>
                      ))}
                  </select>
                </div>
              </div>
              <input
                type="text"
                value={moveReason}
                onChange={(e) => setMoveReason(e.target.value)}
                placeholder={t('سبب النقل (اختياري)', 'Reason (optional)')}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-[#001868] px-4 py-2 text-xs font-bold text-white hover:bg-[#00124d] cursor-pointer disabled:opacity-50"
              >
                {saving ? t('جاري النقل...', 'Moving...') : t('تنفيذ نقل الحي والعملاء', 'Move Neighborhood & Customers')}
              </button>
            </form>
          )}

          {/* TAB 4: ASSIGN CUSTOMER */}
          {activeTab === 'assign' && (
            <form
              onSubmit={handleAssignCustomer}
              className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 p-4 space-y-3"
            >
              <div className="text-xs font-bold text-[#001868] dark:text-[#FFB800] flex items-center gap-1.5">
                <UserCheck className="w-4 h-4" />
                {t('اعتماد أو نقل عميل إلى خط سير', 'Assign or Transfer Customer Route')}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold mb-1">{t('العميل', 'Customer')}</label>
                  <select
                    value={selectedCustomerId}
                    onChange={(e) => {
                      const cid = e.target.value;
                      setSelectedCustomerId(cid);
                      const cust = customers.find((c) => c.id === cid);
                      setTargetRouteId(cust?.salesRouteId || cust?.proposedRouteId || '');
                    }}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
                    required
                  >
                    <option value="">{t('-- اختر العميل --', '-- Select Customer --')}</option>
                    {customers.map((c) => {
                      const routeNameTxt = c.salesRouteName || routes.find((r) => r.id === c.salesRouteId)?.name;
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
                  <label className="block text-[11px] font-bold mb-1">{t('خط السير المستهدف', 'Target Route')}</label>
                  <select
                    value={targetRouteId}
                    onChange={(e) => setTargetRouteId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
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
                <label className="block text-[11px] font-bold mb-1">{t('سبب النقل / ملاحظات', 'Transfer Reason / Notes')}</label>
                <input
                  type="text"
                  value={transferReason}
                  onChange={(e) => setTransferReason(e.target.value)}
                  placeholder={t('مثال: إعادة توزيع جغرافية أو اعتماد طلب التسجيل', 'e.g. Geographic reassignment')}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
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

          {/* TAB 5: CUSTOMER ROUTE HISTORY */}
          {activeTab === 'history' && (
            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold mb-1">
                  {t('اختر العميل لعرض تاريخ تنقلاته بين الخطوط', 'Select Customer')}
                </label>
                <select
                  value={historyCustomerId}
                  onChange={(e) => {
                    const cid = e.target.value;
                    setHistoryCustomerId(cid);
                    void loadHistory(cid);
                  }}
                  className="w-full sm:w-96 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 py-2 text-xs"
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
                <div className="text-center py-6 text-xs text-slate-500 rounded-xl border border-dashed border-slate-300 dark:border-slate-700">
                  {historyCustomerId ? t('لا توجد تغييرات مسجلة لهذا العميل', 'No route changes recorded') : t('اختر عميلًا أولًا', 'Select a customer first')}
                </div>
              ) : (
                <InfiniteScrollSection
                  items={historyRows}
                  getKey={(h) => String(h.id)}
                  resetKey={historyCustomerId}
                  className="overflow-x-auto max-h-[55vh] overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700"
                >
                  {(visibleHistory) => (
                  <table className="w-full text-xs text-right">
                    <thead className="bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold">
                      <tr>
                        <th className="p-2.5">{t('التاريخ', 'Date')}</th>
                        <th className="p-2.5">{t('من خط', 'From Route')}</th>
                        <th className="p-2.5">{t('إلى خط', 'To Route')}</th>
                        <th className="p-2.5">{t('بواسطة', 'Changed By')}</th>
                        <th className="p-2.5">{t('السبب', 'Reason')}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200 dark:divide-slate-700">
                      {visibleHistory.map((h) => (
                        <tr key={h.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/50">
                          <td className="p-2.5 font-mono text-[11px]">{String(h.changedAt || '').replace('T', ' ').slice(0, 16)}</td>
                          <td className="p-2.5">{h.fromRouteName || t('بدون خط', 'None')}</td>
                          <td className="p-2.5 font-bold text-[#001868] dark:text-[#FFB800]">{h.toRouteName || t('بدون خط', 'None')}</td>
                          <td className="p-2.5">{h.changedByName || '-'}</td>
                          <td className="p-2.5 text-slate-600 dark:text-slate-300">{h.reason || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  )}
                </InfiniteScrollSection>
              )}
            </div>
          )}
        </div>
      </div>
      <CustomerLocationPickerModal
        isOpen={showNeighborhoodMap}
        onClose={() => setShowNeighborhoodMap(false)}
        initialLat={newNbLatitude.trim() ? Number(newNbLatitude) : undefined}
        initialLng={newNbLongitude.trim() ? Number(newNbLongitude) : undefined}
        initialCity={cities.find((item) => item.id === selectedCityId)?.name}
        initialGovernorate={governorates.find((item) => item.id === selectedGovId)?.name}
        title={editingNeighborhoodId ? t('تعديل موقع الحي اليدوي', 'Edit custom neighborhood pin') : t('تحديد موقع الحي الجديد', 'Pin the new neighborhood')}
        onConfirm={(picked: PickedCustomerLocation) => {
          setNewNbLatitude(String(picked.latitude));
          setNewNbLongitude(String(picked.longitude));
          setShowNeighborhoodMap(false);
        }}
      />
    </div>
  );
};
