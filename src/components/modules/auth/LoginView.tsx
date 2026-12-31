import React, { useRef, useState } from 'react';
import {
  Lock, User, Eye, EyeOff, ShieldCheck, AlertCircle, Server, UserPlus, QrCode, Search, CheckCircle2, Loader2, Users, Trash2, ArrowRightCircle, Globe
} from 'lucide-react';
import { useAuth } from '../../../context/AuthContext';
import { usePreferences } from '../../../context/PreferencesContext';
import {
  detectModeFromUrl,
  getConfiguredApiBaseUrl,
  getConnectionModeLabel,
  getStoredConnectionProfiles,
  hasConfiguredServerUrl,
  saveFallbackEndpoints,
  saveStoredConnectionProfiles,
  setConfiguredApiBaseUrl,
} from '../../../services/api';
import {
  claimPairingInvitation,
  discoverServerCandidates,
  getLanDiscoveryDiagnosticHint,
  type PairingProgressStep,
} from '../../../services/discovery';
import { getCurrentLocationSafe, isNativeCapacitor, reverseGeocodeCoords } from '../../../services/native';
import { QrScannerModal } from '../../common/QrScannerModal';
import { MobileServerModal } from '../mobile/MobileServerModal';
import { ConfirmDialog } from '../../common/ConfirmDialog';
import { CustomerLocationPickerModal, PickedCustomerLocation } from '../../common/CustomerLocationPickerModal';
import { SavedDeviceAccount } from '../../../services/accountVault';
import { MapPin } from 'lucide-react';
import { isZeroZeroLocation } from '../../../utils/storefront';
import { EGYPT_GOVERNORATES } from '../../../utils/egyptLocations';
import type { GeoGovernorate, GeoCity, GeoNeighborhood } from '../../../utils/egyptLocations';
import {
  fetchGeoGovernoratesApi,
  fetchGeoCitiesApi,
  fetchGeoNeighborhoodsApi,
  findNearestNeighborhoodByCoordinatesApi,
  resolveSalesRouteByGeoApi,
} from '../../../services/api';

function normalizeEgyptGeoLabel(value: unknown): string {
  return String(value || '')
    .trim()
    .toLocaleLowerCase('ar-EG')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/محافظه|محافظة|مركز|قسم|مدينه|مدينة|قريه|قرية/g, '')
    .replace(/[،,؛;\s_-]+/g, '');
}

function findGeoLabelMatch<T extends { name: string; displayName?: string }>(
  items: T[],
  labels: Array<string | undefined>
): T | undefined {
  const wanted = labels.map(normalizeEgyptGeoLabel).filter(Boolean);
  if (!wanted.length) return undefined;
  return items.find((item) => {
    const names = [item.name, item.displayName].map(normalizeEgyptGeoLabel).filter(Boolean);
    return names.some((name) => wanted.includes(name));
  });
}

function getRoleBadgeText(role: string, t: (ar: string, en?: string) => string): string {
  switch (role) {
    case 'admin':
      return t('مدير عام', 'General Manager');
    case 'manager':
      return t('مدير فرع', 'Branch Manager');
    case 'accountant':
      return t('محاسب مالي', 'Financial Accountant');
    case 'warehouse':
      return t('أمين مستودع', 'Warehouse Keeper');
    case 'sales':
      return t('مبيعات', 'Sales');
    case 'purchasing':
    case 'purchases':
      return t('مشتريات', 'Purchases');
    case 'representative':
      return t('مندوب', 'Sales Rep');
    case 'customer':
      return t('عميل', 'Customer');
    default:
      return role;
  }
}

export const LoginView: React.FC = () => {
  const {
    login,
    registerAccount,
    bootstrapAdmin,
    needsAdminSetup,
    requiresBootstrapSecret,
    refreshAuthContext,
    sessionExpiredMessage,
    clearSessionExpiredMessage,
    isDatabaseUnavailable,
    databaseUnavailableMessage,
    pairingBanner,
    setPairingBanner,
    clearPairingBanner,
    savedAccounts,
    resumeSavedAccount,
    removeSavedAccountFromDevice,
  } = useAuth();
  const { language, dir, setLanguage, t } = usePreferences();
  const [authMode, setAuthMode] = useState<'login' | 'register_customer'>('login');
  const [serverAdminLoginMode, setServerAdminLoginMode] = useState(false);
  const showGeneralManagerSetup = needsAdminSetup && !serverAdminLoginMode;
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [companyName, setCompanyName] = useState('');
  const [phone, setPhone] = useState('');
  const [address, setAddress] = useState('');
  const [shopName, setShopName] = useState('');
  const [governorate, setGovernorate] = useState('');
  const [governorateId, setGovernorateId] = useState('');
  const [area, setArea] = useState('');
  const [city, setCity] = useState('');
  const [cityId, setCityId] = useState('');
  const [neighborhoodId, setNeighborhoodId] = useState('');
  const [neighborhoodName, setNeighborhoodName] = useState('');
  const [geoGovernorates, setGeoGovernorates] = useState<GeoGovernorate[]>([]);
  const [geoCities, setGeoCities] = useState<GeoCity[]>([]);
  const [geoNeighborhoods, setGeoNeighborhoods] = useState<GeoNeighborhood[]>([]);
  const [geoLoadingCities, setGeoLoadingCities] = useState(false);
  const [geoLoadingNbs, setGeoLoadingNbs] = useState(false);
  const [resolvedRouteInfo, setResolvedRouteInfo] = useState<{
    loading: boolean;
    assigned: boolean;
    routeName: string;
    message: string;
  } | null>(null);
  const [latitude, setLatitude] = useState<number | undefined>(undefined);
  const [longitude, setLongitude] = useState<number | undefined>(undefined);
  const [locationCapturedAt, setLocationCapturedAt] = useState<string | undefined>(undefined);
  const [isCapturingRegistrationLocation, setIsCapturingRegistrationLocation] = useState(false);
  const [showLocationPicker, setShowLocationPicker] = useState(false);
  const [nationalId, setNationalId] = useState('');
  const [pendingActivationInfo, setPendingActivationInfo] = useState<{
    message: string;
    routeMessage?: string;
    phone?: string;
    whatsapp?: string;
  } | null>(null);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [bootstrapSecret, setBootstrapSecret] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [infoNotice, setInfoNotice] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [resumingUserId, setResumingUserId] = useState<string | null>(null);
  const [accountToForget, setAccountToForget] = useState<SavedDeviceAccount | null>(null);
  const [isRemovingAccount, setIsRemovingAccount] = useState(false);
  const [isDiscovering, setIsDiscovering] = useState(false);
  const [isClaimingQr, setIsClaimingQr] = useState(false);
  const [showForgotModal, setShowForgotModal] = useState(false);
  const [showServerModal, setShowServerModal] = useState(false);
  const [showQrScanner, setShowQrScanner] = useState(false);
  const passwordInputRef = useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (authMode !== 'register_customer') return;
    let active = true;
    fetchGeoGovernoratesApi()
      .then((res) => {
        if (active && Array.isArray(res.governorates)) {
          setGeoGovernorates(res.governorates);
        }
      })
      .catch(() => {
        // Fallback silently to static list names if offline
      });
    return () => {
      active = false;
    };
  }, [authMode]);

  React.useEffect(() => {
    if (authMode !== 'register_customer' || !governorateId) {
      setGeoCities([]);
      return;
    }
    let active = true;
    setGeoLoadingCities(true);
    fetchGeoCitiesApi(governorateId)
      .then((res) => {
        if (active) setGeoCities(Array.isArray(res.cities) ? res.cities : []);
      })
      .catch(() => {
        if (active) setGeoCities([]);
      })
      .finally(() => {
        if (active) setGeoLoadingCities(false);
      });
    return () => {
      active = false;
    };
  }, [authMode, governorateId]);

  React.useEffect(() => {
    if (authMode !== 'register_customer' || !cityId) {
      setGeoNeighborhoods([]);
      return;
    }
    let active = true;
    setGeoLoadingNbs(true);
    fetchGeoNeighborhoodsApi(cityId, governorateId)
      .then((res) => {
        if (active) setGeoNeighborhoods(Array.isArray(res.neighborhoods) ? res.neighborhoods : []);
      })
      .catch(() => {
        if (active) setGeoNeighborhoods([]);
      })
      .finally(() => {
        if (active) setGeoLoadingNbs(false);
      });
    return () => {
      active = false;
    };
  }, [authMode, cityId, governorateId]);

  React.useEffect(() => {
    if (authMode !== 'register_customer' || !neighborhoodId) {
      setResolvedRouteInfo(null);
      return;
    }
    let active = true;
    setResolvedRouteInfo({ loading: true, assigned: false, routeName: '', message: '' });
    resolveSalesRouteByGeoApi({ governorateId, cityId, neighborhoodId })
      .then((res) => {
        if (!active) return;
        setResolvedRouteInfo({
          loading: false,
          // Public resolver intentionally hides route and representative identities.
          assigned: Boolean(res.assigned),
          routeName: '',
          message: res.message || (res.assigned ? 'تم تحديد التغطية الجغرافية بنجاح' : 'لم يتم تحديد خط سير لهذه المنطقة حاليًا'),
        });
      })
      .catch(() => {
        if (!active) return;
        setResolvedRouteInfo({
          loading: false,
          assigned: false,
          routeName: '',
          message: t('تعذر التحقق من خط السير حاليًا؛ يمكنك استكمال التسجيل وستتولى الإدارة التعيين.', 'Unable to resolve route right now; admin will assign after registration.'),
        });
      });
    return () => {
      active = false;
    };
  }, [authMode, governorateId, cityId, neighborhoodId, t]);

  const handleCaptureRegistrationLocation = async () => {
    setIsCapturingRegistrationLocation(true);
    setError(null);
    setInfoNotice(null);
    try {
      const gps = await getCurrentLocationSafe();
      if (!gps.ok || !gps.coords) {
        setError(gps.error || t('تعذر تحديد موقعك. راجع صلاحية الموقع وحاول مرة أخرى.', 'Could not detect your location. Check location permission and try again.'));
        return;
      }
      const [latText, lngText] = gps.coords.split(',').map((v) => v.trim());
      const lat = Number(latText);
      const lng = Number(lngText);
      if (!Number.isFinite(lat) || !Number.isFinite(lng) || isZeroZeroLocation(lat, lng)) {
        setError(t('الموقع المستلم غير صالح. حاول تحديد الموقع مرة أخرى.', 'The captured location is invalid. Please try again.'));
        return;
      }

      setLatitude(lat);
      setLongitude(lng);
      setLocationCapturedAt(new Date().toISOString());
      setNeighborhoodId('');
      setNeighborhoodName('');
      setArea('');
      setResolvedRouteInfo(null);

      // Resolve administrative names from the actual GPS address before asking
      // the customer to choose anything. Never infer a division from a vague label.
      const reverse = await reverseGeocodeCoords(lat, lng, getConfiguredApiBaseUrl());
      if (reverse.ok && reverse.address) setAddress(reverse.address);

      let selectedGov = geoGovernorates.find((g) => g.id === governorateId);
      let selectedCity = geoCities.find((c) => c.id === cityId);

      if (reverse.ok) {
        const govRes = geoGovernorates.length
          ? { governorates: geoGovernorates }
          : await fetchGeoGovernoratesApi();
        const detectedGov = findGeoLabelMatch(govRes.governorates || [], [
          reverse.governorate,
        ]);
        if (detectedGov) {
          selectedGov = detectedGov;
          const cityRes = await fetchGeoCitiesApi(detectedGov.id);
          const detectedCity = findGeoLabelMatch(cityRes.cities || [], [
            reverse.city,
            reverse.area,
          ]);
          if (detectedCity) selectedCity = detectedCity;
        }
      }

      if (!selectedGov || !selectedCity || selectedCity.governorateId !== selectedGov.id) {
        setError(t(
          'تم حفظ موقعك وعنوانك، لكن لم نتمكن من مطابقة المحافظة والمركز بدقة من الخرائط. راجع العنوان وحدد المنطقة يدويًا للتأكيد.',
          'Your GPS location and address were saved, but the map result could not be matched confidently to a governorate and center. Review the address and confirm the area manually.'
        ));
        return;
      }

      const [cityRes, neighborhoodRes] = await Promise.all([
        fetchGeoCitiesApi(selectedGov.id),
        fetchGeoNeighborhoodsApi(selectedCity.id, selectedGov.id),
      ]);
      selectedCity = (cityRes.cities || []).find((c) => c.id === selectedCity!.id) || selectedCity;
      const exactNeighborhood = findGeoLabelMatch(neighborhoodRes.neighborhoods || [], [
        reverse.ok ? reverse.area : undefined,
      ]);
      let selectedNeighborhood = exactNeighborhood;

      // If the map does not name a shiyakha exactly, use the catalog's
      // coordinate-backed nearest centroid only as a suggestion within its limit.
      let nearestDistance: number | null = null;
      if (!selectedNeighborhood) {
        const nearest = await findNearestNeighborhoodByCoordinatesApi({
          latitude: lat,
          longitude: lng,
          governorateId: selectedGov.id,
          cityId: selectedCity.id,
        });
        if (nearest?.matched && nearest.neighborhood?.id) {
          selectedNeighborhood = nearest.neighborhood;
          nearestDistance = nearest.distanceKm ?? null;
        }
      }

      setGovernorate(selectedGov.name);
      setGovernorateId(selectedGov.id);
      setCity(selectedCity.name);
      setCityId(selectedCity.id);
      setGeoCities(cityRes.cities || []);
      setGeoNeighborhoods(neighborhoodRes.neighborhoods || []);

      if (!selectedNeighborhood?.id) {
        setError(t(
          'تم تحديد المحافظة والمركز وحفظ الإحداثيات، لكن لم يتوفر تطابق موثوق للقرية أو الحي. أكد المنطقة على الخريطة أو اخترها يدويًا.',
          'Governorate and center were detected and coordinates saved, but no reliable village/neighbourhood match was available. Confirm on the map or choose it manually.'
        ));
        return;
      }

      setArea(selectedNeighborhood.name);
      setNeighborhoodId(selectedNeighborhood.id);
      setNeighborhoodName(selectedNeighborhood.name);
      setInfoNotice(
        exactNeighborhood
          ? t(
              `تم تحديد عنوانك تلقائيًا: ${selectedGov.name}، ${selectedCity.name}، ${selectedNeighborhood.name}.`,
              `Your address was detected automatically: ${selectedGov.name}, ${selectedCity.name}, ${selectedNeighborhood.name}.`
            )
          : t(
              `تم تحديد المحافظة والمركز، واقتراح «${selectedNeighborhood.name}» كأقرب تقسيم مسجل (${nearestDistance ?? '—'} كم). راجعه قبل إكمال التسجيل.`,
              `Governorate and center detected. “${selectedNeighborhood.name}” is the nearest catalog division (${nearestDistance ?? '—'} km); review it before registration.`
            )
      );
    } catch (err: any) {
      setError(err?.message || t('تعذر تحديد التقسيم الإداري تلقائيًا. تم الاحتفاظ بإحداثيات الموقع ويمكنك تأكيد المنطقة على الخريطة.', 'Could not resolve administrative divisions automatically. GPS coordinates were retained; confirm the area on the map.'));
    } finally {
      setIsCapturingRegistrationLocation(false);
    }
  };

  const handleResumeSavedAccount = async (acc: SavedDeviceAccount) => {
    setError(null);
    setInfoNotice(null);
    clearSessionExpiredMessage();
    setResumingUserId(acc.userId);
    try {
      const res = await resumeSavedAccount(acc.userId);
      if (!res.success) {
        setAuthMode('login');
        setUsername(acc.username);
        setPassword('');
        setInfoNotice(
          res.needsPassword
            ? t(
                `أدخل كلمة مرور الحساب (${acc.fullName}) لإعادة التفعيل بأمان.`,
                `Enter password for (${acc.fullName}) to re-activate securely.`
              )
            : res.error ? t(res.error) : t('يرجى تسجيل الدخول بكلمة المرور.', 'Please sign in with your password.')
        );
        window.setTimeout(() => {
          passwordInputRef.current?.focus();
        }, 60);
      }
    } finally {
      setResumingUserId(null);
    }
  };

  const nativeApp = isNativeCapacitor();
  const serverMissing = nativeApp && !hasConfiguredServerUrl();
  const currentApiUrl = getConfiguredApiBaseUrl();
  const activeModeLabel = currentApiUrl
    ? t(getConnectionModeLabel(detectModeFromUrl(currentApiUrl, getStoredConnectionProfiles())))
    : t('الاتصال المباشر بالسيرفر', 'Direct Server Connection');

  const handleQuickDiscover = async () => {
    setError(null);
    clearPairingBanner();
    setIsDiscovering(true);
    try {
      const results = await discoverServerCandidates();
      if (results.length === 1) {
        const srv = results[0];
        if (srv.profiles) saveStoredConnectionProfiles(srv.profiles);
        if (Array.isArray(srv.fallbackEndpoints)) saveFallbackEndpoints(srv.fallbackEndpoints);
        setConfiguredApiBaseUrl(srv.url);
        setPairingBanner({
          type: 'success',
          message: t(
            `تم اكتشاف السيرفر المركزي تلقائياً (${srv.url}). يرجى تسجيل الدخول بحسابك.`,
            `Central server discovered automatically (${srv.url}). Please sign in with your account.`
          ),
        });
        await refreshAuthContext();
      } else if (results.length > 1) {
        setShowServerModal(true);
      } else {
        const hint = await getLanDiscoveryDiagnosticHint();
        setError(hint);
      }
    } finally {
      setIsDiscovering(false);
    }
  };

  const pairingStepMessage = (step: PairingProgressStep): string => {
    switch (step) {
      case 'validating_qr':
        return t('1/4 فحص صيغة رمز QR وتوقيع السيرفر...', '1/4 Validating QR payload and server signature...');
      case 'probing_server':
        return t('2/4 فحص اتصال السيرفر و /api/health و /api/auth/status...', '2/4 Verifying server connectivity, /api/health & /api/auth/status...');
      case 'rediscovering_lan':
        return t('3/4 البحث في الشبكة المحلية عن السيرفر المطابق...', '3/4 Searching local network for matching server...');
      case 'claiming_pairing':
        return t('4/4 تسجيل الجهاز وتأكيد الربط التلقائي...', '4/4 Registering device and confirming pairing...');
      case 'verified':
        return t('تم الاتصال والتحقق من السيرفر بنجاح!', 'Server connected and verified!');
      default:
        return t('جاري الربط...', 'Pairing...');
    }
  };

  const handleQrDetected = async (rawText: string) => {
    setShowQrScanner(false);
    setError(null);
    clearPairingBanner();
    setIsClaimingQr(true);
    setInfoNotice(pairingStepMessage('validating_qr'));
    const res = await claimPairingInvitation(rawText, {
      onProgress: (step) => setInfoNotice(pairingStepMessage(step)),
    });
    setIsClaimingQr(false);
    setInfoNotice(null);
    if (!res.ok) {
      setError(res.error ? t(res.error) : t('تعذر ربط الجهاز عبر الرمز أو الرابط.', 'Could not pair device via code or link.'));
      return;
    }
    setPairingBanner({
      type: res.requiresAdminApproval ? 'warning' : 'success',
      message: res.requiresAdminApproval
        ? t(
            `تم الاتصال والتحقق من السيرفر (${res.companyName || ''} — ${res.endpointUrl}). هذا الجهاز بانتظار موافقة مدير النظام، وبعدها يمكنك تسجيل الدخول بحسابك.`,
            `Connected & verified (${res.companyName || ''} — ${res.endpointUrl}). This device is awaiting admin approval before you can sign in.`
          )
        : t(
            `تم الاتصال بالسيرفر والتحقق من /api/health بنجاح (${res.companyName || ''} — ${res.endpointUrl}${res.latencyMs ? ` • ${res.latencyMs}ms` : ''}). أدخل اسم المستخدم وكلمة المرور للدخول.`,
            `Connected & verified /api/health (${res.companyName || ''} — ${res.endpointUrl}${res.latencyMs ? ` • ${res.latencyMs}ms` : ''}). Enter your username and password to sign in.`
          ),
    });
    await refreshAuthContext();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    setError(null);
    clearSessionExpiredMessage();

    if (nativeApp && !hasConfiguredServerUrl()) {
      setError(
        t(
          'يرجى ضبط عنوان السيرفر المركزي (لابتوب المحل) أولاً من زر "إعداد السيرفر" بالأعلى.',
          'Please configure the central server address first using the "Server Setup" button above.'
        )
      );
      setShowServerModal(true);
      return;
    }

    if (showGeneralManagerSetup) {
      if (fullName.trim().length < 2) {
        setError(t('يرجى إدخال الاسم الكامل للمالك أو المدير (حرفان على الأقل)', 'Please enter owner/manager full name (at least 2 characters)'));
        return;
      }
      if (username.trim().length < 3) {
        setError(t('اسم المستخدم يجب أن لا يقل عن 3 أحرف', 'Username must be at least 3 characters'));
        return;
      }
      if (password.length < 6) {
        setError(t('كلمة المرور يجب أن لا تقل عن 6 أحرف أو أرقام', 'Password must be at least 6 characters'));
        return;
      }
      if (password !== confirmPassword) {
        setError(t('كلمتا المرور غير متطابقتين', 'Passwords do not match'));
        return;
      }
      if (requiresBootstrapSecret && !bootstrapSecret.trim()) {
        setError(t('يرجى إدخال مفتاح تهيئة الخادم المطلوب لإتمام الإعداد الأولي', 'Please enter the server bootstrap secret key'));
        return;
      }
      setIsLoading(true);
      const res = await bootstrapAdmin({
        accountType: 'general_manager',
        fullName: fullName.trim(),
        username: username.trim(),
        password,
        phone: phone.trim(),
        ...(companyName.trim() ? { companyName: companyName.trim() } : {}),
        ...(bootstrapSecret.trim() ? { bootstrapSecret: bootstrapSecret.trim() } : {}),
      });
      setIsLoading(false);
      if (!res.success) {
        setError(res.error ? t(res.error) : t('تعذر تهيئة حساب المدير العام', 'Could not initialize General Manager account'));
      }
      return;
    }

    if (!showGeneralManagerSetup && authMode === 'register_customer') {
      if (fullName.trim().length < 2) {
        setError(t('يرجى إدخال الاسم الكامل (حرفين على الأقل)', 'Please enter full name (at least 2 characters)'));
        return;
      }
      if (!phone.trim()) {
        setError(t('يرجى إدخال رقم الهاتف للتسجيل', 'Please enter phone number to register'));
        return;
      }
      if (username.trim().length < 3) {
        setError(t('اسم المستخدم يجب أن لا يقل عن 3 أحرف', 'Username must be at least 3 characters'));
        return;
      }
      if (password.length < 6) {
        setError(t('كلمة المرور يجب أن لا تقل عن 6 أحرف أو أرقام', 'Password must be at least 6 characters'));
        return;
      }
      if (password !== confirmPassword) {
        setError(t('كلمتا المرور غير متطابقتين', 'Passwords do not match'));
        return;
      }
      if (latitude === undefined || longitude === undefined || !locationCapturedAt) {
        setError(t('تحديد موقع المحل مطلوب قبل إكمال التسجيل. اضغط «تحديد موقعي تلقائيًا» واسمح للتطبيق باستخدام الموقع.', 'Shop location is required before registration. Tap “Detect My Location” and allow location access.'));
        return;
      }
      if (!governorateId || !cityId || !neighborhoodId) {
        setError(t('يرجى تأكيد المحافظة والمركز والقرية أو الحي المحدد من موقعك قبل إكمال التسجيل.', 'Please select the governorate, city, and neighborhood before registration.'));
        return;
      }
      if (
        latitude !== undefined &&
        longitude !== undefined &&
        isZeroZeroLocation(latitude, longitude)
      ) {
        setError(t('إحداثيات الموقع (0, 0) غير صالحة — يرجى تحديد موقع حقيقي على الخريطة.', 'Location coordinates (0, 0) are invalid — please pick a real location on the map.'));
        return;
      }
      setIsLoading(true);
      const res = await registerAccount({
        role: 'customer',
        fullName: fullName.trim(),
        phone: phone.trim(),
        username: username.trim(),
        password,
        address: address.trim(),
        shopName: shopName.trim(),
        governorate: governorate.trim(),
        governorateId: governorateId || undefined,
        area: neighborhoodName.trim() || area.trim(),
        city: city.trim() || area.trim() || undefined,
        cityId: cityId || undefined,
        neighborhoodId: neighborhoodId || undefined,
        neighborhoodName: neighborhoodName || undefined,
        latitude,
        longitude,
        locationCapturedAt,
        nationalId: nationalId.trim() ? nationalId.trim() : undefined,
      });
      setIsLoading(false);
      if (!res.success) {
        setError(res.error ? t(res.error) : t('تعذر إنشاء الحساب الجديد', 'Could not create new account'));
      } else if (res.pendingActivation) {
        setPendingActivationInfo({
          message:
            res.message ||
            t('تم استلام بيانات تسجيلك بنجاح. برجاء التواصل مع خدمة العملاء لتفعيل حسابك والاستمتاع بخدمات تجارتي ستور.'),
          phone: res.customerService?.phone,
          whatsapp: res.customerService?.whatsapp,
        });
        setAuthMode('login');
        setPassword('');
        setConfirmPassword('');
      }
      return;
    }

    setIsLoading(true);
    const result = await login(username, password);
    setIsLoading(false);

    if (!result.success) {
      setError(result.error ? t(result.error) : t('فشل تسجيل الدخول، يرجى المحاولة مرة أخرى', 'Login failed, please try again'));
    }
  };

  return (
    <div dir={dir} className="min-h-screen bg-[#001050] dark:bg-[#060F2E] flex items-center justify-center p-2.5 sm:p-4 relative overflow-hidden font-sans pt-safe pb-safe">
      <div className="absolute top-0 right-0 -mr-20 -mt-20 w-96 h-96 rounded-full bg-[#0038A0]/20 dark:bg-[#0E4BB8]/20 blur-3xl pointer-events-none"></div>
      <div className="absolute bottom-0 left-0 -ml-20 -mb-20 w-96 h-96 rounded-full bg-[#FFB800]/10 dark:bg-[#FFB800]/10 blur-3xl pointer-events-none"></div>

      <div className="w-full max-w-lg bg-white dark:bg-[#0B1942] rounded-xl shadow-2xl border border-slate-200 dark:border-[#1D3570] overflow-hidden relative z-10 text-start animate-in fade-in duration-300">
        {/* Header / Logo banner */}
        <div className="tejarty-brand-gradient p-3.5 text-center text-white relative border-b-2 border-[#FFB800]/80">
          <button
            type="button"
            onClick={() => setShowServerModal(true)}
            className="absolute top-2.5 end-2.5 px-2 py-1 rounded-md bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
            title={activeModeLabel}
          >
            <Server className="w-3.5 h-3.5" />
            <span>{serverMissing ? t('إعداد السيرفر', 'Server Setup') : t('أوضاع الاتصال', 'Connection Modes')}</span>
          </button>

          <button
            type="button"
            data-testid="login-language-toggle"
            onClick={() => setLanguage(language === 'ar' ? 'en' : 'ar')}
            className="absolute top-2.5 start-2.5 px-2 py-1 rounded-md bg-white/15 hover:bg-white/25 text-white text-[11px] font-bold flex items-center gap-1 transition-colors cursor-pointer"
            title={language === 'ar' ? 'Switch interface to English' : 'تغيير الواجهة إلى العربية'}
            aria-label={language === 'ar' ? 'Switch to English' : 'التبديل إلى العربية'}
          >
            <Globe className="w-3.5 h-3.5" />
            <span>{language === 'ar' ? 'English' : 'العربية'}</span>
          </button>

          <div className="bg-white dark:bg-white no-dark-surface rounded-lg px-3.5 py-2 inline-flex items-center justify-center border-2 border-[#FFB800]/75 shadow-sm mb-2">
            <img
              src="/tejarty-store-logo.png"
              alt={t('تجارتي ستور', 'TEJARTY STORE')}
              className="max-h-14 mx-auto object-contain"
            />
          </div>
          <h2 className="text-base font-black tracking-tight text-white">
            {t('تجارتي ستور', 'TEJARTY STORE')}
          </h2>
          <p className="text-[11px] text-blue-100 mt-0.5 font-semibold">
            {showGeneralManagerSetup
              ? t('الإعداد الأولي: إنشاء حساب المالك والمدير العام للنظام', 'Initial Setup: Create System Owner & General Manager Account')
              : t('شركة تجارتي ستور لتجارة الجملة والتوزيع', 'TEJARTY STORE — Wholesale & Distribution')}
          </p>
          {!showGeneralManagerSetup && (
            <div className="mt-1 space-y-0.5">
              <p className="text-[11px] font-bold text-[#FFD56B]">
                {t('كل احتياجات تجارتك في مكان واحد', 'All your trade needs in one place')}
              </p>
              <p className="text-[10px] text-blue-100/90 font-medium">
                {t('أسعار تنافسية · سرعة التوصيل · تجارة الجملة والتوزيع', 'Competitive Prices · Fast Delivery · Wholesale & Distribution')}
              </p>
            </div>
          )}
        </div>

        {/* Form Body */}
        <div className="p-3 sm:p-4 space-y-2">
          {pairingBanner && (
            <div
              className={`p-2.5 rounded-lg border text-xs font-bold flex items-start gap-2 ${
                pairingBanner.type === 'success'
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                  : pairingBanner.type === 'warning'
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-red-50 border-red-200 text-red-700'
              }`}
            >
              {pairingBanner.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-700 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span className="leading-relaxed">{t(pairingBanner.message)}</span>
            </div>
          )}

          {serverMissing ? (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900 space-y-2">
              <div className="font-black flex items-center gap-1.5">
                <Server className="w-4 h-4 text-amber-700 shrink-0" />
                <span>{t('الخطوة الأولى: ربط التطبيق بالسيرفر المركزي', 'Step 1: Pair App with Central Server')}</span>
              </div>
              <p className="leading-relaxed text-[11px]">
                {t(
                  'امسح رمز QR Code من لوحة الإدارة أو اضغط بحث تلقائي داخل الشبكة دون كتابة IP يدوياً.',
                  'Scan the QR Code from the Admin panel or click Auto-Discover on the local network without typing an IP manually.'
                )}
              </p>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  disabled={isClaimingQr}
                  onClick={() => setShowQrScanner(true)}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  <QrCode className="w-3.5 h-3.5" />
                  <span>{isClaimingQr ? t('جاري الربط...', 'Pairing...') : t('مسح QR أو لصق رابط دعوة', 'Scan QR or Paste Invite Link')}</span>
                </button>
                <button
                  type="button"
                  disabled={isDiscovering}
                  onClick={handleQuickDiscover}
                  className="px-2.5 py-1.5 rounded-lg bg-[var(--tejarty-navy-900)] hover:bg-[var(--tejarty-navy-950)] text-white font-bold text-xs flex items-center gap-1.5 cursor-pointer"
                >
                  {isDiscovering ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                  <span>{isDiscovering ? t('جاري الاكتشاف...', 'Discovering...') : t('اكتشاف السيرفر تلقائياً', 'Auto-Discover Server')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowServerModal(true)}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-300 text-amber-900 font-bold text-xs cursor-pointer"
                >
                  {t('إعداد يدوي', 'Manual Setup')}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#21375C] text-[11px]">
              <div className="flex items-center gap-1.5 text-[var(--tejarty-navy-950)] dark:text-[#DCE6F5] font-bold truncate">
                <Server className="w-3.5 h-3.5 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF] shrink-0" />
                <span className="truncate">{activeModeLabel}</span>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={isClaimingQr}
                  onClick={() => setShowQrScanner(true)}
                  className="px-2 py-1 rounded bg-white dark:bg-[#0E1C36] hover:bg-[#DCE6F5] dark:hover:bg-[#1A3461] text-[var(--tejarty-navy-900)] dark:text-[#DCE6F5] border border-slate-300 dark:border-[#2A436E] font-bold flex items-center gap-1 cursor-pointer"
                >
                  <QrCode className="w-3 h-3 text-[var(--tejarty-royal-700)] dark:text-[#85B8FF]" />
                  <span>{t('ربط بـ QR / رابط', 'Pair via QR / Link')}</span>
                </button>
                <button
                  type="button"
                  disabled={isDiscovering}
                  onClick={handleQuickDiscover}
                  className="px-2 py-1 rounded bg-white dark:bg-[#0E1C36] hover:bg-slate-100 dark:hover:bg-[#1A3461] text-slate-700 dark:text-[#A9BCD9] border border-slate-300 dark:border-[#2A436E] font-bold flex items-center gap-1 cursor-pointer"
                >
                  {isDiscovering ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
                  <span>{t('بحث تلقائي', 'Auto Search')}</span>
                </button>
              </div>
            </div>
          )}

          {isDatabaseUnavailable && databaseUnavailableMessage && (
            <div className="flex items-center gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs font-bold text-red-800">
              <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
              <span>{t(databaseUnavailableMessage)}</span>
            </div>
          )}

          {sessionExpiredMessage && (
            <div className="flex items-center gap-2 p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-xs font-bold text-amber-800">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{t(sessionExpiredMessage)}</span>
            </div>
          )}

          {showGeneralManagerSetup && (
            <div className="p-2.5 rounded-lg bg-blue-50 border border-blue-200 text-xs font-bold text-blue-900">
              {t(
                'لم يتم إعداد حساب مدير عام على هذا الخادم بعد. يرجى إنشاء حساب المالك الخاص بك الآن للبدء بأمان.',
                'No General Manager account is set up on this server yet. Please create your owner account now to start securely.'
              )}
            <button type="button" onClick={() => { setServerAdminLoginMode(true); setError(null); }} className="mt-2 text-xs font-bold text-blue-700 underline underline-offset-2">
              {t('لدي حساب أدمن السيرفر — تسجيل الدخول', 'I have a server administrator account — Sign in')}
            </button>
            </div>
          )}

          {typeof navigator !== 'undefined' && navigator.onLine === false && (
            <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-300 text-xs font-bold text-amber-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 text-amber-700 mt-0.5" />
              <span className="leading-relaxed">
                {t(
                  'أنت الآن في وضع العمل دون إنترنت: يُسمح بتسجيل الدخول محلياً فقط للحسابات التي سبق التحقق منها بنجاح على هذا الجهاز، وسيتم إعادة التحقق من الصلاحيات فور عودة الاتصال بالسيرفر المركزي.',
                  'You are currently offline: local sign-in is only allowed for accounts previously verified on this device. Permissions will be re-verified once connection to the central server is restored.'
                )}
              </span>
            </div>
          )}

          {pendingActivationInfo && (
            <div className="mb-3 rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs text-emerald-900 space-y-2">
              <div className="flex items-start gap-2 font-bold">
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                <span>{pendingActivationInfo.message}</span>
                {pendingActivationInfo.routeMessage && (
                  <div className="mt-1 px-2 py-1 rounded bg-white/70 dark:bg-slate-900/50 text-[11px] font-bold">
                    {pendingActivationInfo.routeMessage}
                  </div>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {pendingActivationInfo.phone && (
                  <a
                    href={`tel:${pendingActivationInfo.phone}`}
                    className="inline-flex items-center gap-1 rounded-md bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-800"
                  >
                    {t('اتصال بخدمة العملاء:', 'Call Support:')} {pendingActivationInfo.phone}
                  </a>
                )}
                {pendingActivationInfo.whatsapp && (
                  <a
                    href={`https://wa.me/${pendingActivationInfo.whatsapp.replace(/[^\d]/g, '')}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-md bg-green-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-green-700"
                  >
                    {t('تواصل واتساب', 'WhatsApp Support')}
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => setPendingActivationInfo(null)}
                  className="text-[11px] font-bold text-emerald-800 underline cursor-pointer"
                >
                  {t('إغلاق', 'Dismiss')}
                </button>
              </div>
            </div>
          )}

          {infoNotice && (
            <div className="flex items-center gap-2 p-2.5 rounded-lg bg-blue-50 border border-blue-200 text-xs font-bold text-blue-900">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-blue-700" />
              <span>{t(infoNotice)}</span>
            </div>
          )}

          {error && (
            <div className="flex items-center gap-2 p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs font-bold text-red-700 animate-shake">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{t(error)}</span>
            </div>
          )}

          {!showGeneralManagerSetup && savedAccounts.length > 0 && (
            <div className="p-2 rounded-lg bg-slate-50 dark:bg-[#132544] border border-slate-200 dark:border-[#21375C] space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-slate-900 dark:text-[#F3F7FC] flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-blue-800 dark:text-[#85B8FF]" />
                  <span>{t(`الحسابات المحفوظة على الجهاز (${savedAccounts.length})`, `Saved Accounts on Device (${savedAccounts.length})`)}</span>
                </span>
                <span className="text-[10px] font-bold text-slate-500 dark:text-[#97AECE]">
                  {t('تبديل ودخول سريع آمن', 'Fast & Secure Switch')}
                </span>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-[#1B2F52] border border-slate-200 dark:border-[#21375C] rounded-md bg-white dark:bg-[#0E1C36] max-h-40 overflow-y-auto">
                {savedAccounts.map((acc) => {
                  const isResuming = resumingUserId === acc.userId;
                  const quickReady = acc.sessionStatus === 'active' && Boolean(acc.refreshToken || acc.accessToken);
                  return (
                    <div
                      key={acc.userId}
                      className="px-2 py-1.5 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        {acc.avatarPhoto ? (
                          <img
                            src={acc.avatarPhoto}
                            alt={acc.fullName}
                            className="w-8 h-8 rounded-lg object-cover border border-slate-200 shrink-0"
                          />
                        ) : (
                          <div className="w-8 h-8 rounded-lg bg-blue-900 text-white font-black text-xs flex items-center justify-center shrink-0">
                            {(acc.fullName || acc.username || '?').trim().charAt(0)}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-xs truncate">
                            <span className="font-black text-slate-900 dark:text-[#F3F7FC] truncate">{acc.fullName}</span>
                            <span className="text-slate-300">·</span>
                            <span className="text-[10px] font-bold text-blue-800 dark:text-[#85B8FF] shrink-0">
                              {getRoleBadgeText(acc.role, t)}
                            </span>
                          </div>
                          <p className="text-[10px] text-slate-500 dark:text-[#97AECE] font-mono truncate">
                            @{acc.username}
                            {acc.shopName ? ` · ${acc.shopName}` : ''}
                            {quickReady ? ` · ${t('جلسة جاهزة', 'Session Ready')}` : ` · ${t('يتطلب كلمة المرور', 'Password Required')}`}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          disabled={Boolean(resumingUserId)}
                          onClick={() => handleResumeSavedAccount(acc)}
                          className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-black flex items-center gap-1 cursor-pointer disabled:opacity-50 ${
                            quickReady
                              ? 'bg-blue-900 hover:bg-blue-950 text-white'
                              : 'bg-amber-100 hover:bg-amber-200 text-amber-950'
                          }`}
                        >
                          {isResuming ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <ArrowRightCircle className="w-3.5 h-3.5" />
                          )}
                          <span>{isResuming ? t('جاري...', 'Loading...') : quickReady ? t('دخول', 'Enter') : t('تحديد', 'Select')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(resumingUserId)}
                          onClick={() => setAccountToForget(acc)}
                          className="min-h-[32px] min-w-[32px] rounded-lg bg-red-50 hover:bg-red-100 text-red-700 flex items-center justify-center cursor-pointer"
                          title={t('إزالة الحساب من الجهاز', 'Remove account from device')}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {!showGeneralManagerSetup && (
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#EEF3FA] dark:bg-[#132544] border border-[#DCE6F5] dark:border-[#21375C]">
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setError(null);
                  setInfoNotice(null);
                }}
                className={`h-8 px-2 rounded-md text-xs font-bold transition-all cursor-pointer ${
                  authMode === 'login'
                    ? 'bg-[var(--tejarty-navy-900)] dark:bg-[#1659C8] text-white font-black'
                    : 'text-slate-700 dark:text-[#A9BCD9] hover:bg-white dark:hover:bg-[#1A3461]'
                }`}
              >
                {t('تسجيل الدخول', 'Sign In')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('register_customer');
                  setError(null);
                  setInfoNotice(null);
                  setPassword('');
                  setConfirmPassword('');
                }}
                className={`h-8 px-2 rounded-md text-xs font-bold transition-all cursor-pointer ${
                  authMode === 'register_customer'
                    ? 'bg-[var(--tejarty-navy-900)] dark:bg-[#1659C8] text-white font-black'
                    : 'text-slate-700 dark:text-[#A9BCD9] hover:bg-white dark:hover:bg-[#1A3461]'
                }`}
              >
                {t('تسجيل عميل جديد', 'New Customer')}
              </button>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-2">
            {showGeneralManagerSetup && (
              <>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                    {t('اسم الشركة / النشاط (اختياري):', 'Company / Business Name (Optional):')}
                  </label>
                  <input
                    type="text"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    className="w-full h-8 sm:h-9 rounded-md border border-slate-300 dark:border-[#2A436E] dark:bg-[#10203D] dark:text-[#F3F7FC] px-2.5 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-hidden transition-all text-start"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                    {t('الاسم الكامل للمالك / المدير:', 'Owner / Manager Full Name:')}
                  </label>
                  <input
                    type="text"
                    required
                    value={fullName}
                    onChange={(e) => setFullName(e.target.value)}
                    className="w-full h-8 sm:h-9 rounded-md border border-slate-300 dark:border-[#2A436E] dark:bg-[#10203D] dark:text-[#F3F7FC] px-2.5 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-hidden transition-all text-start"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                    {t('رقم الهاتف (اختياري):', 'Phone Number (Optional):')}
                  </label>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    className="w-full h-8 sm:h-9 rounded-md border border-slate-300 dark:border-[#2A436E] dark:bg-[#10203D] dark:text-[#F3F7FC] px-2.5 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-hidden transition-all text-start"
                  />
                </div>
                {requiresBootstrapSecret && (
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                      {t('مفتاح تهيئة الخادم (مطلوب):', 'Server Bootstrap Key (Required):')}
                    </label>
                    <input
                      type="password"
                      required
                      value={bootstrapSecret}
                      onChange={(e) => setBootstrapSecret(e.target.value)}
                      className="w-full h-8 sm:h-9 rounded-md border border-slate-300 dark:border-[#2A436E] dark:bg-[#10203D] dark:text-[#F3F7FC] px-2.5 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-hidden transition-all text-start"
                    />
                  </div>
                )}
              </>
            )}

            {!showGeneralManagerSetup && authMode === 'register_customer' && (
              <div className="space-y-1.5 p-2.5 rounded-lg bg-blue-50/60 dark:bg-[#132544] border border-blue-200/80 dark:border-[#21375C]">
                <p className="text-xs font-black text-blue-950 dark:text-[#85B8FF]">
                  {t('بيانات العميل الجديد (تُفعّل مباشرة للدخول والطلب)', 'New Customer Details (Activated immediately for ordering)')}
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">{t('الاسم الكامل *', 'Full Name *')}</label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full h-8 rounded-md border border-slate-300 bg-white dark:bg-[#10203D] dark:border-[#2A436E] dark:text-[#F3F7FC] px-2 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 outline-hidden text-start"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">{t('رقم الهاتف *', 'Phone Number *')}</label>
                    <input
                      type="tel"
                      required
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="w-full h-8 rounded-md border border-slate-300 bg-white dark:bg-[#10203D] dark:border-[#2A436E] dark:text-[#F3F7FC] px-2 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 outline-hidden text-start"
                    />
                  </div>
                  <>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">{t('اسم المحل / النشاط', 'Shop / Business Name')}</label>
                        <input
                          type="text"
                          value={shopName}
                          onChange={(e) => setShopName(e.target.value)}
                          className="w-full h-8 rounded-md border border-slate-300 bg-white dark:bg-[#10203D] dark:border-[#2A436E] dark:text-[#F3F7FC] px-2 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 outline-hidden text-start"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">{t('المحافظة', 'Governorate')}</label>
                        <select
                          value={governorateId || governorate}
                          onChange={(e) => {
                            const val = e.target.value;
                            const found = geoGovernorates.find((g) => g.id === val || g.name === val);
                            setGovernorateId(found?.id || '');
                            setGovernorate(found?.name || val);
                            setCityId('');
                            setCity('');
                            setNeighborhoodId('');
                            setNeighborhoodName('');
                            setArea('');
                            setResolvedRouteInfo(null);
                          }}
                          className="w-full h-8 rounded-md border border-slate-300 bg-white dark:bg-[#10203D] dark:border-[#2A436E] dark:text-[#F3F7FC] px-2 text-xs font-medium text-slate-800 focus:border-blue-600 outline-hidden text-start"
                        >
                          <option value="">{t('-- اختر المحافظة --', '-- Select Governorate --')}</option>
                          {geoGovernorates.length > 0
                            ? geoGovernorates.map((g) => (
                                <option key={g.id} value={g.id}>{g.name}</option>
                              ))
                            : EGYPT_GOVERNORATES.map((g) => (
                                <option key={g.name} value={g.name}>{g.name}</option>
                              ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">{t('المدينة / المركز', 'City / Center')}</label>
                        <select
                          value={cityId}
                          disabled={!governorateId || geoLoadingCities}
                          onChange={(e) => {
                            const cid = e.target.value;
                            const found = geoCities.find((c) => c.id === cid);
                            setCityId(cid);
                            setCity(found?.name || '');
                            setNeighborhoodId('');
                            setNeighborhoodName('');
                            setArea(found?.name || '');
                            setResolvedRouteInfo(null);
                          }}
                          className="w-full h-8 rounded-md border border-slate-300 bg-white dark:bg-[#10203D] dark:border-[#2A436E] dark:text-[#F3F7FC] px-2 text-xs font-medium text-slate-800 focus:border-blue-600 outline-hidden text-start disabled:opacity-50"
                        >
                          <option value="">
                            {geoLoadingCities
                              ? t('جاري تحميل المدن...', 'Loading cities...')
                              : !governorateId
                              ? t('اختر المحافظة أولًا', 'Select governorate first')
                              : t('-- اختر المدينة / المركز --', '-- Select City / Center --')}
                          </option>
                          {geoCities.map((c) => (
                            <option key={c.id} value={c.id}>{c.displayName || c.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">{t('الحي / المنطقة', 'Neighborhood / Area')}</label>
                        <select
                          value={neighborhoodId}
                          disabled={!cityId || geoLoadingNbs}
                          onChange={(e) => {
                            const nid = e.target.value;
                            const found = geoNeighborhoods.find((n) => n.id === nid);
                            setNeighborhoodId(nid);
                            setNeighborhoodName(found?.name || '');
                            if (found?.name) setArea(found.name);
                          }}
                          className="w-full h-8 rounded-md border border-slate-300 bg-white dark:bg-[#10203D] dark:border-[#2A436E] dark:text-[#F3F7FC] px-2 text-xs font-medium text-slate-800 focus:border-blue-600 outline-hidden text-start disabled:opacity-50"
                        >
                          <option value="">
                            {geoLoadingNbs
                              ? t('جاري تحميل الأحياء...', 'Loading areas...')
                              : !cityId
                              ? t('اختر المدينة أولًا', 'Select city first')
                              : t('-- اختر الحي / المنطقة --', '-- Select Neighborhood --')}
                          </option>
                          {geoNeighborhoods.map((n) => (
                            <option key={n.id} value={n.id}>{n.name}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">{t('الرقم القومي (اختياري)', 'National ID (optional)')}</label>
                        <input
                          type="text"
                          value={nationalId}
                          onChange={(e) => setNationalId(e.target.value)}
                          placeholder={t('14 رقم', '14 digits')}
                          className="w-full h-8 rounded-md border border-slate-300 bg-white dark:bg-[#10203D] dark:border-[#2A436E] dark:text-[#F3F7FC] px-2 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 outline-hidden text-start"
                        />
                      </div>
                      {neighborhoodId && resolvedRouteInfo && (
                        <div className="sm:col-span-2">
                          <div
                            className={`rounded-md border px-2.5 py-2 text-xs font-bold flex items-center justify-between gap-2 ${
                              resolvedRouteInfo.loading
                                ? 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300'
                                : resolvedRouteInfo.assigned
                                ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-800 dark:text-emerald-200'
                                : 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200'
                            }`}
                          >
                            <span className="flex items-center gap-1.5">
                              <MapPin className="w-3.5 h-3.5 shrink-0" />
                              {resolvedRouteInfo.loading
                                ? t('جاري تحديد خط السير المناسب لمنطقتك...', 'Detecting sales route...')
                                : resolvedRouteInfo.assigned
                                ? t('تم تحديد التغطية الجغرافية بنجاح', 'Your delivery area has been identified')
                                : resolvedRouteInfo.message || t('لم يتم تحديد خط سير لهذه المنطقة حاليًا', 'No sales route assigned to this area yet')}
                            </span>
                            {resolvedRouteInfo.assigned && !resolvedRouteInfo.loading && (
                              <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-emerald-200/70 dark:bg-emerald-900 text-emerald-900 dark:text-emerald-100 shrink-0">
                                {t('تلقائي', 'Auto')}
                              </span>
                            )}
                          </div>
                        </div>
                      )}
                  </>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">{t('العنوان', 'Address')}</label>
                    <div className="flex flex-wrap gap-1.5">
                      <input
                        type="text"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        className="flex-1 min-w-[160px] h-8 rounded-md border border-slate-300 bg-white dark:bg-[#10203D] dark:border-[#2A436E] dark:text-[#F3F7FC] px-2 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-[var(--tejarty-royal-700)] outline-hidden text-start"
                      />
                      <button
                        type="button"
                        onClick={() => setShowLocationPicker(true)}
                        className="h-8 px-2.5 rounded-md bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] text-white text-xs font-black flex items-center gap-1 cursor-pointer shrink-0"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        <span>{latitude !== undefined ? t('تعديل الموقع على الخريطة', 'Edit Map Location') : t('تحديد الموقع على الخريطة', 'Pin Location on Map')}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isCapturingRegistrationLocation || !governorateId || !cityId}
                        onClick={() => void handleCaptureRegistrationLocation()}
                        className="h-8 px-2.5 rounded-md bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-black flex items-center gap-1 cursor-pointer shrink-0 disabled:opacity-50"
                      >
                        <MapPin className="w-3.5 h-3.5" />
                        <span>{isCapturingRegistrationLocation ? t('جاري تحديد الموقع...', 'Detecting location...') : t('تحديد موقعي تلقائيًا', 'Detect My Location')}</span>
                      </button>
                    </div>
                    {latitude !== undefined && longitude !== undefined && (
                      <p className="text-[11px] font-bold text-emerald-700 mt-1" dir="ltr">
                        {t('تم تحديد الموقع:', 'Location set:')} {latitude.toFixed(5)}, {longitude.toFixed(5)}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            <div>
              <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                {t('اسم المستخدم (أو رقم الهاتف):', 'Username (or Phone Number):')}
              </label>
              <div className="relative">
                <input
                  type="text"
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  className="w-full h-8 sm:h-9 rounded-md border border-slate-300 dark:border-[#2A436E] dark:bg-[#10203D] dark:text-[#F3F7FC] ps-8 pe-2.5 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-hidden transition-all text-start"
                />
                <User className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-2.5 pointer-events-none" />
              </div>
            </div>

            <div>
              <div className="flex justify-between items-center mb-0.5">
                <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9]">
                  {t('كلمة المرور:', 'Password:')}
                </label>
                {!showGeneralManagerSetup && (
                  <button
                    type="button"
                    onClick={() => setShowForgotModal(true)}
                    className="text-[11px] font-semibold text-blue-700 dark:text-[#85B8FF] hover:text-blue-900 transition-colors cursor-pointer"
                  >
                    {t('نسيت كلمة المرور؟', 'Forgot password?')}
                  </button>
                )}
              </div>

              <div className="relative">
                <input
                  ref={passwordInputRef}
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-8 sm:h-9 rounded-md border border-slate-300 dark:border-[#2A436E] dark:bg-[#10203D] dark:text-[#F3F7FC] ps-8 pe-8 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-hidden transition-all text-start"
                />
                <Lock className="w-3.5 h-3.5 text-slate-400 absolute start-2.5 top-2.5 pointer-events-none" />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute end-2.5 top-2 text-slate-400 hover:text-slate-600 focus:outline-hidden cursor-pointer"
                  title={showPassword ? t('إخفاء كلمة المرور', 'Hide password') : t('إظهار كلمة المرور', 'Show password')}
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {(showGeneralManagerSetup || authMode === 'register_customer') && (
              <div>
                <label className="block text-[11px] font-bold text-slate-700 dark:text-[#A9BCD9] mb-0.5">
                  {t('تأكيد كلمة المرور:', 'Confirm Password:')}
                </label>
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full h-8 sm:h-9 rounded-md border border-slate-300 dark:border-[#2A436E] dark:bg-[#10203D] dark:text-[#F3F7FC] px-2.5 text-xs font-medium text-slate-800 placeholder-slate-400 focus:border-blue-600 focus:ring-2 focus:ring-blue-100 outline-hidden transition-all text-start"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={isLoading}
              className="w-full min-h-[36px] py-2 px-3 bg-[var(--tejarty-royal-700)] hover:bg-[var(--tejarty-royal-600)] dark:bg-[#1659C8] dark:hover:bg-[#1F6BE6] text-white font-bold text-xs rounded-lg shadow-sm transition-all active:scale-98 disabled:opacity-60 flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {showGeneralManagerSetup || authMode !== 'login' ? (
                <UserPlus className="w-4 h-4" />
              ) : (
                <ShieldCheck className="w-4 h-4" />
              )}
              <span>
                {isLoading
                  ? t('جاري التحقق والمصادقة...', 'Authenticating...')
                  : showGeneralManagerSetup
                  ? t('إنشاء حساب المدير العام والدخول', 'Create Admin Account & Sign In')
                  : authMode === 'register_customer'
                  ? t('إنشاء حساب العميل والدخول', 'Create Customer Account & Sign In')
                  : t('دخول النظام', 'Sign In')}
              </span>
            </button>
          </form>
        </div>

        <div className="bg-slate-50 dark:bg-[#0A162B] border-t border-slate-100 dark:border-[#21375C] px-3 py-2 text-center text-[11px] text-slate-600 dark:text-[#97AECE] font-medium">
          {t('تجارتي ستور • جميع الحقوق محفوظة 2026', 'TEJARTY STORE • All Rights Reserved 2026')}
        </div>
      </div>

      {/* Forgot Password Modal */}
      {showForgotModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 bg-slate-950/70 dark:bg-[#040B17]/80 backdrop-blur-xs">
          <div dir={dir} className="w-full max-w-sm bg-white dark:bg-[#0E1C36] rounded-lg p-3.5 text-start shadow-2xl border border-slate-200 dark:border-[#21375C]">
            <h4 className="text-sm font-bold text-slate-900 dark:text-[#F3F7FC] mb-1">{t('استعادة كلمة المرور', 'Password Recovery')}</h4>
            <p className="text-xs text-slate-600 dark:text-[#A9BCD9] leading-relaxed mb-2.5">
              {t(
                'لأسباب أمنية، يتم إعادة ضبط كلمات المرور حصرياً من خلال مسؤول النظام داخل إدارة المستخدمين.',
                'For security reasons, passwords can only be reset by a system administrator in User Management.'
              )}
            </p>
            <button
              onClick={() => setShowForgotModal(false)}
              className="w-full h-8 bg-[var(--tejarty-navy-900)] dark:bg-[#1659C8] text-white text-xs font-bold rounded-md hover:bg-[var(--tejarty-navy-950)] dark:hover:bg-[#1F6BE6] cursor-pointer"
            >
              {t('حسناً، فهمت', 'Got it')}
            </button>
          </div>
        </div>
      )}

      {/* Unified 4-Mode Server Connection Modal */}
      <MobileServerModal
        isOpen={showServerModal}
        onClose={() => setShowServerModal(false)}
        onSaved={async () => {
          setError(null);
          await refreshAuthContext();
        }}
      />

      <QrScannerModal
        isOpen={showQrScanner}
        onClose={() => setShowQrScanner(false)}
        onDetected={handleQrDetected}
      />

      <CustomerLocationPickerModal
        isOpen={showLocationPicker}
        onClose={() => setShowLocationPicker(false)}
        initialLat={latitude}
        initialLng={longitude}
        initialAddress={address}
        initialCity={city}
        initialArea={area}
        initialGovernorate={governorate}
        title={t('تحديد موقع المحل على الخريطة', 'Pin Shop Location on Map')}
        onConfirm={async (picked: PickedCustomerLocation) => {
          setLatitude(picked.latitude);
          setLongitude(picked.longitude);
          setLocationCapturedAt(picked.locationCapturedAt);
          if (picked.address) setAddress(picked.address);
          setError(null);
          setInfoNotice(null);
          setIsCapturingRegistrationLocation(true);
          try {
            const govRes = geoGovernorates.length
              ? { governorates: geoGovernorates }
              : await fetchGeoGovernoratesApi();
            const reverse = await reverseGeocodeCoords(
              picked.latitude,
              picked.longitude,
              getConfiguredApiBaseUrl()
            );
            const detectedGov = findGeoLabelMatch(govRes.governorates || [], [
              picked.governorate,
              reverse.ok ? reverse.governorate : undefined,
            ]);
            if (!detectedGov) throw new Error(t(
              'تعذر مطابقة المحافظة من العنوان المحدد. حرّك العلامة إلى موقع أدق.',
              'Could not match the governorate from this address. Move the pin to a more precise location.'
            ));
            const cityRes = await fetchGeoCitiesApi(detectedGov.id);
            const detectedCity = findGeoLabelMatch(cityRes.cities || [], [
              picked.city,
              picked.area,
              reverse.ok ? reverse.city : undefined,
              reverse.ok ? reverse.area : undefined,
            ]);
            if (!detectedCity) throw new Error(t(
              'تم تحديد المحافظة، لكن تعذر مطابقة المدينة أو المركز. اختر نقطة أدق على الخريطة.',
              'Governorate detected, but the city could not be matched. Choose a more precise map point.'
            ));
            const neighborhoodRes = await fetchGeoNeighborhoodsApi(detectedCity.id, detectedGov.id);
            let detectedNeighborhood = findGeoLabelMatch(neighborhoodRes.neighborhoods || [], [
              picked.area,
              reverse.ok ? reverse.area : undefined,
            ]);
            if (!detectedNeighborhood) {
              const nearest = await findNearestNeighborhoodByCoordinatesApi({
                latitude: picked.latitude,
                longitude: picked.longitude,
                governorateId: detectedGov.id,
                cityId: detectedCity.id,
              });
              if (nearest?.matched && nearest.neighborhood?.id) {
                detectedNeighborhood = nearest.neighborhood;
              }
            }
            setGovernorate(detectedGov.name);
            setGovernorateId(detectedGov.id);
            setCity(detectedCity.name);
            setCityId(detectedCity.id);
            setGeoCities(cityRes.cities || []);
            setGeoNeighborhoods(neighborhoodRes.neighborhoods || []);
            if (detectedNeighborhood?.id) {
              setArea(detectedNeighborhood.name);
              setNeighborhoodId(detectedNeighborhood.id);
              setNeighborhoodName(detectedNeighborhood.name);
              setInfoNotice(t(
                `تم تحديد العنوان تلقائيًا: ${detectedGov.name}، ${detectedCity.name}، ${detectedNeighborhood.name}.`,
                `Address detected automatically: ${detectedGov.name}, ${detectedCity.name}, ${detectedNeighborhood.name}.`
              ));
            } else {
              setArea(picked.area || (reverse.ok ? reverse.area : '') || '');
              setNeighborhoodId('');
              setNeighborhoodName('');
              setError(t(
                'تم تحديد المحافظة والمدينة، لكن الحي غير موجود ضمن الأحياء المسجلة. أضفه أو اختره يدويًا للتأكيد.',
                'Governorate and city were detected, but this neighborhood is not in the registered list. Add or select it manually to confirm.'
              ));
            }
          } catch (err: any) {
            setError(err?.message || t(
              'تعذر إكمال مطابقة العنوان تلقائيًا. راجع نقطة الموقع وحاول مرة أخرى.',
              'Could not match the address automatically. Review the map pin and try again.'
            ));
          } finally {
            setIsCapturingRegistrationLocation(false);
          }
        }}
      />

      <ConfirmDialog
        isOpen={Boolean(accountToForget)}
        onClose={() => { if (!isRemovingAccount) setAccountToForget(null); }}
        onConfirm={async () => {
          if (!accountToForget || isRemovingAccount) return;
          setIsRemovingAccount(true);
          try {
            const res = await removeSavedAccountFromDevice(accountToForget.userId);
            setAccountToForget(null);
            setInfoNotice(
              !res.serverRevoked && res.warning
                ? t(res.warning)
                : t(
                    'تمت إزالة الحساب من هذا الجهاز فقط دون التأثير على حساباتك الأخرى أو بيانات السيرفر.',
                    'Account removed from this device only without affecting other accounts or server data.'
                  )
            );
          } finally {
            setIsRemovingAccount(false);
          }
        }}
        isLoading={isRemovingAccount}
        variant="danger"
        title={t('إزالة الحساب من الجهاز؟', 'Remove account from device?')}
        message={
          accountToForget
            ? t(
                `هل تريد إزالة الحساب (${accountToForget.fullName} - @${accountToForget.username}) من قائمة الحسابات المحفوظة على هذا الجهاز؟`,
                `Remove account (${accountToForget.fullName} - @${accountToForget.username}) from saved accounts on this device?`
              )
            : ''
        }
        confirmLabel={t('نعم، إزالة من الجهاز', 'Yes, Remove from Device')}
      />
    </div>
  );
};
