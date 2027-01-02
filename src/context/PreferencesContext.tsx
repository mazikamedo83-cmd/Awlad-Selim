import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LanguagePreference, ThemePreference } from '../types';
import { getPref, setPref, removePref, syncNativeStatusBarStyle } from '../services/native';
import {
  LANGUAGE_PREF_KEY,
  getActiveLocale,
  setActiveLanguageRuntime,
  syncDocumentLanguageAndDir,
  tr,
} from '../i18n/translator';

const THEME_PREF_KEY = 'awlad_selim_theme_pref_v1';
const SEASONAL_THEME_PREF_KEY = 'tejarty_seasonal_theme_pref_v1';
export type SeasonalThemePreference = 'auto' | 'classic' | 'ramadan' | 'eid' | 'summer' | 'winter' | 'national';
export type ActiveSeasonalTheme = Exclude<SeasonalThemePreference, 'auto'>;

export function resolveActiveSeasonalTheme(preference: SeasonalThemePreference, now = new Date()): ActiveSeasonalTheme {
  if (preference !== 'auto') return preference;
  try {
    const hijri = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura', { month: 'numeric', day: 'numeric', timeZone: 'Africa/Cairo' }).formatToParts(now);
    const month = Number(hijri.find((part) => part.type === 'month')?.value || 0);
    const day = Number(hijri.find((part) => part.type === 'day')?.value || 0);
    if (month === 9) return 'ramadan';
    if ((month === 10 && day <= 5) || (month === 12 && day >= 8 && day <= 13)) return 'eid';
  } catch { /* Gregorian fallback below */ }
  const month = now.getMonth() + 1;
  const day = now.getDate();
  if ((month === 1 && day <= 7) || (month === 7 && day === 23) || (month === 10 && day === 6) || (month === 6 && day === 30)) return 'national';
  if ([6, 7, 8, 9].includes(month)) return 'summer';
  if ([12, 1, 2].includes(month)) return 'winter';
  return 'classic';
}

const FONT_SCALE_PREF_KEY = 'awlad_selim_font_scale_v1';
const DASHBOARD_HIDDEN_BALANCES_KEY = 'awlad_selim_hidden_balances_v1';
const DASHBOARD_BALANCES_RESET_EVENT = 'awlad_selim:reset_dashboard_balances';

export const MIN_FONT_SCALE = 0.85;
export const MAX_FONT_SCALE = 1.25;
export const DEFAULT_FONT_SCALE = 1;
export const FONT_SCALE_STEP = 0.05;

export function clampFontScale(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return DEFAULT_FONT_SCALE;
  const clamped = Math.min(MAX_FONT_SCALE, Math.max(MIN_FONT_SCALE, num));
  return Math.round(clamped * 100) / 100;
}

function applyFontScaleToDocument(scale: number): void {
  if (typeof document === 'undefined') return;
  const safe = clampFontScale(scale);
  const root = document.documentElement;
  root.style.setProperty('--tejarty-font-scale', String(safe));
  root.setAttribute('data-font-scale', String(Math.round(safe * 100)));
}

export const MASKED_BALANCE_TEXT = '••••••';

export type DashboardBalanceSectionKey =
  | 'sales'
  | 'purchases'
  | 'cashboxes'
  | 'inventory'
  | 'customerDebts'
  | 'supplierDebts'
  | 'expenses'
  | 'income'
  | 'profits'
  | 'chart'
  | 'cashboxesTable'
  | 'invoicesTable';

export const ALL_DASHBOARD_BALANCE_KEYS: DashboardBalanceSectionKey[] = [
  'sales',
  'purchases',
  'cashboxes',
  'inventory',
  'customerDebts',
  'supplierDebts',
  'expenses',
  'income',
  'profits',
  'chart',
  'cashboxesTable',
  'invoicesTable',
];

function createInitialHiddenBalancesMap(fillValue = false): Record<DashboardBalanceSectionKey, boolean> {
  return ALL_DASHBOARD_BALANCE_KEYS.reduce((acc, key) => {
    acc[key] = fillValue;
    return acc;
  }, {} as Record<DashboardBalanceSectionKey, boolean>);
}

function parseHiddenBalances(raw: unknown): Record<DashboardBalanceSectionKey, boolean> {
  const base = createInitialHiddenBalancesMap(false);
  let parsed: any = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { return base; }
  }
  if (parsed && typeof parsed === 'object') {
    for (const key of ALL_DASHBOARD_BALANCE_KEYS) base[key] = Boolean(parsed[key]);
  }
  return base;
}

async function importLegacyHiddenBalances(): Promise<Record<DashboardBalanceSectionKey, boolean> | null> {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return null;
    const raw = window.sessionStorage.getItem(DASHBOARD_HIDDEN_BALANCES_KEY);
    if (!raw) return null;
    const parsed = parseHiddenBalances(raw);
    const serialized = JSON.stringify(parsed);
    await setPref(DASHBOARD_HIDDEN_BALANCES_KEY, serialized);
    const verifiedRaw = await getPref(DASHBOARD_HIDDEN_BALANCES_KEY);
    if (verifiedRaw !== serialized) {
      throw new Error('SQLite dashboard visibility migration read-back did not match; sessionStorage source was retained.');
    }
    window.sessionStorage.removeItem(DASHBOARD_HIDDEN_BALANCES_KEY);
    return parsed;
  } catch (error) {
    console.warn('[TEJARTY] Legacy dashboard visibility migration deferred:', error);
    return null;
  }
}

function persistHiddenBalances(map: Record<DashboardBalanceSectionKey, boolean>): void {
  setPref(DASHBOARD_HIDDEN_BALANCES_KEY, JSON.stringify(map)).catch((error) => {
    console.error('[TEJARTY] Could not persist dashboard visibility in SQLite:', error);
  });
}

export function resetDashboardBalancesSessionStorage(): void {
  removePref(DASHBOARD_HIDDEN_BALANCES_KEY).catch((error) => {
    console.error('[TEJARTY] Could not reset dashboard visibility in SQLite:', error);
  });
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent(DASHBOARD_BALANCES_RESET_EVENT));
  }
}

interface PreferencesContextType {
  themePreference: ThemePreference;
  seasonalThemePreference: SeasonalThemePreference;
  activeSeasonalTheme: ActiveSeasonalTheme;
  setSeasonalThemePreference: (pref: SeasonalThemePreference) => void;
  resolvedTheme: 'light' | 'dark';
  setThemePreference: (pref: ThemePreference) => void;
  language: LanguagePreference;
  dir: 'rtl' | 'ltr';
  isRtl: boolean;
  isLtr: boolean;
  locale: 'ar-EG' | 'en-US';
  setLanguage: (lang: LanguagePreference) => void;
  t: (arText: string, enText?: string) => string;
  fontScale: number;
  fontScalePercent: number;
  canDecreaseFontScale: boolean;
  canIncreaseFontScale: boolean;
  setFontScale: (scale: number) => void;
  increaseFontScale: () => void;
  decreaseFontScale: () => void;
  resetFontScale: () => void;
  hiddenDashboardBalances: Record<DashboardBalanceSectionKey, boolean>;
  isDashboardBalanceHidden: (key: DashboardBalanceSectionKey) => boolean;
  toggleDashboardBalanceSection: (key: DashboardBalanceSectionKey) => void;
  areAllDashboardBalancesHidden: boolean;
  areAnyDashboardBalancesHidden: boolean;
  toggleAllDashboardBalances: () => void;
  resetDashboardBalancesVisibility: () => void;
}

const PreferencesContext = createContext<PreferencesContextType | undefined>(undefined);

function getSystemDarkMatch(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export const PreferencesProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Persistent preferences are hydrated asynchronously from SQLite below.
  // Do not read browser storage during render: it is legacy-import-only.
  const [themePreference, setThemePrefState] = useState<ThemePreference>('light');
  const [seasonalThemePreference, setSeasonalThemeState] = useState<SeasonalThemePreference>('auto');
  const [seasonalNow, setSeasonalNow] = useState(() => new Date());
  const [language, setLanguageState] = useState<LanguagePreference>(() => {
    setActiveLanguageRuntime('ar');
    return 'ar';
  });

  const [fontScale, setFontScaleState] = useState<number>(() => {
    applyFontScaleToDocument(DEFAULT_FONT_SCALE);
    return DEFAULT_FONT_SCALE;
  });

  const [hiddenDashboardBalances, setHiddenDashboardBalances] = useState<Record<DashboardBalanceSectionKey, boolean>>(
    () => createInitialHiddenBalancesMap(false)
  );
  const hiddenBalancesMutationVersion = useRef(0);

  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemDarkMatch());

  useEffect(() => {
    let mounted = true;
    const initialHiddenBalancesVersion = hiddenBalancesMutationVersion.current;
    (async () => {
      const [savedTheme, savedLang, savedFontScale, savedSeasonalTheme, savedHiddenBalances] = await Promise.all([
        getPref(THEME_PREF_KEY),
        getPref(LANGUAGE_PREF_KEY),
        getPref(FONT_SCALE_PREF_KEY),
        getPref(SEASONAL_THEME_PREF_KEY),
        getPref(DASHBOARD_HIDDEN_BALANCES_KEY),
      ]);
      let hiddenBalances = savedHiddenBalances;
      if (hiddenBalances === null) {
        const imported = await importLegacyHiddenBalances();
        if (imported) hiddenBalances = JSON.stringify(imported);
      }
      if (!mounted) return;
      if (hiddenBalancesMutationVersion.current === initialHiddenBalancesVersion && hiddenBalances !== null) {
        setHiddenDashboardBalances(parseHiddenBalances(hiddenBalances));
      }
      if (savedTheme === 'light' || savedTheme === 'dark' || savedTheme === 'system') {
        setThemePrefState(savedTheme);
      }
      if (savedSeasonalTheme === 'auto' || savedSeasonalTheme === 'classic' || savedSeasonalTheme === 'ramadan' || savedSeasonalTheme === 'eid' || savedSeasonalTheme === 'summer' || savedSeasonalTheme === 'winter' || savedSeasonalTheme === 'national') setSeasonalThemeState(savedSeasonalTheme);
      if (savedLang === 'ar' || savedLang === 'en') {
        setActiveLanguageRuntime(savedLang);
        setLanguageState(savedLang);
      }
      if (savedFontScale !== null && savedFontScale !== '') {
        const clamped = clampFontScale(savedFontScale);
        applyFontScaleToDocument(clamped);
        setFontScaleState(clamped);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handleResetEvent = () => {
      setHiddenDashboardBalances(createInitialHiddenBalancesMap(false));
    };
    window.addEventListener(DASHBOARD_BALANCES_RESET_EVENT, handleResetEvent);
    return () => window.removeEventListener(DASHBOARD_BALANCES_RESET_EVENT, handleResetEvent);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (ev: MediaQueryListEvent) => setSystemPrefersDark(ev.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const activeSeasonalTheme = resolveActiveSeasonalTheme(seasonalThemePreference, seasonalNow);
  const resolvedTheme: 'light' | 'dark' =
    themePreference === 'system' ? (systemPrefersDark ? 'dark' : 'light') : themePreference;
  const dir: 'rtl' | 'ltr' = language === 'ar' ? 'rtl' : 'ltr';
  const locale: 'ar-EG' | 'en-US' = language === 'en' ? 'en-US' : 'ar-EG';

  useEffect(() => {
    setActiveLanguageRuntime(language);
    if (typeof document !== 'undefined') {
      const root = document.documentElement;
      root.dataset.tejartySeason = activeSeasonalTheme;
      root.classList.toggle('dark', resolvedTheme === 'dark');
      root.style.colorScheme = resolvedTheme;
      syncDocumentLanguageAndDir(language);
    }
    syncNativeStatusBarStyle('dark-header');
  }, [resolvedTheme, dir, language, activeSeasonalTheme]);

  useEffect(() => {
    applyFontScaleToDocument(fontScale);
  }, [fontScale]);

  useEffect(() => {
    const timer = window.setInterval(() => setSeasonalNow(new Date()), 60 * 60 * 1000);
    return () => window.clearInterval(timer);
  }, []);

  const setSeasonalThemePreference = useCallback((pref: SeasonalThemePreference) => {
    setSeasonalThemeState(pref);
    setPref(SEASONAL_THEME_PREF_KEY, pref).catch(() => {});
  }, []);

  const setThemePreference = useCallback((pref: ThemePreference) => {
    setThemePrefState(pref);
    setPref(THEME_PREF_KEY, pref).catch(() => {});
  }, []);

  const setLanguage = useCallback((lang: LanguagePreference) => {
    setActiveLanguageRuntime(lang);
    setLanguageState(lang);
    setPref(LANGUAGE_PREF_KEY, lang).catch(() => {});
  }, []);

  const setFontScale = useCallback((scale: number) => {
    const next = clampFontScale(scale);
    applyFontScaleToDocument(next);
    setFontScaleState(next);
    setPref(FONT_SCALE_PREF_KEY, String(next)).catch(() => {});
  }, []);

  const increaseFontScale = useCallback(() => {
    setFontScaleState((prev) => {
      const next = clampFontScale(prev + FONT_SCALE_STEP);
      applyFontScaleToDocument(next);
      setPref(FONT_SCALE_PREF_KEY, String(next)).catch(() => {});
      return next;
    });
  }, []);

  const decreaseFontScale = useCallback(() => {
    setFontScaleState((prev) => {
      const next = clampFontScale(prev - FONT_SCALE_STEP);
      applyFontScaleToDocument(next);
      setPref(FONT_SCALE_PREF_KEY, String(next)).catch(() => {});
      return next;
    });
  }, []);

  const resetFontScale = useCallback(() => {
    applyFontScaleToDocument(DEFAULT_FONT_SCALE);
    setFontScaleState(DEFAULT_FONT_SCALE);
    setPref(FONT_SCALE_PREF_KEY, String(DEFAULT_FONT_SCALE)).catch(() => {});
  }, []);

  const t = useCallback(
    (arText: string, enText?: string): string => {
      if (language !== 'en') return arText;
      if (enText !== undefined) return enText;
      return tr(arText);
    },
    [language]
  );

  const isDashboardBalanceHidden = useCallback(
    (key: DashboardBalanceSectionKey) => Boolean(hiddenDashboardBalances[key]),
    [hiddenDashboardBalances]
  );

  const toggleDashboardBalanceSection = useCallback((key: DashboardBalanceSectionKey) => {
    const next = { ...hiddenDashboardBalances, [key]: !hiddenDashboardBalances[key] };
    hiddenBalancesMutationVersion.current += 1;
    setHiddenDashboardBalances(next);
    persistHiddenBalances(next);
  }, [hiddenDashboardBalances]);

  const areAllDashboardBalancesHidden = useMemo(
    () => ALL_DASHBOARD_BALANCE_KEYS.every((key) => Boolean(hiddenDashboardBalances[key])),
    [hiddenDashboardBalances]
  );

  const areAnyDashboardBalancesHidden = useMemo(
    () => ALL_DASHBOARD_BALANCE_KEYS.some((key) => Boolean(hiddenDashboardBalances[key])),
    [hiddenDashboardBalances]
  );

  const toggleAllDashboardBalances = useCallback(() => {
    const allCurrentlyHidden = ALL_DASHBOARD_BALANCE_KEYS.every((key) => Boolean(hiddenDashboardBalances[key]));
    const next = createInitialHiddenBalancesMap(!allCurrentlyHidden);
    hiddenBalancesMutationVersion.current += 1;
    setHiddenDashboardBalances(next);
    persistHiddenBalances(next);
  }, [hiddenDashboardBalances]);

  const resetDashboardBalancesVisibility = useCallback(() => {
    const clean = createInitialHiddenBalancesMap(false);
    hiddenBalancesMutationVersion.current += 1;
    setHiddenDashboardBalances(clean);
    removePref(DASHBOARD_HIDDEN_BALANCES_KEY).catch((error) => {
      console.error('[TEJARTY] Could not reset dashboard visibility in SQLite:', error);
    });
  }, []);

  const fontScalePercent = Math.round(fontScale * 100);
  const canDecreaseFontScale = fontScale > MIN_FONT_SCALE;
  const canIncreaseFontScale = fontScale < MAX_FONT_SCALE;

  const value = useMemo<PreferencesContextType>(
    () => ({
      themePreference,
      seasonalThemePreference,
      activeSeasonalTheme,
      setSeasonalThemePreference,
      resolvedTheme,
      setThemePreference,
      language,
      dir,
      isRtl: dir === 'rtl',
      isLtr: dir === 'ltr',
      locale,
      setLanguage,
      t,
      fontScale,
      fontScalePercent,
      canDecreaseFontScale,
      canIncreaseFontScale,
      setFontScale,
      increaseFontScale,
      decreaseFontScale,
      resetFontScale,
      hiddenDashboardBalances,
      isDashboardBalanceHidden,
      toggleDashboardBalanceSection,
      areAllDashboardBalancesHidden,
      areAnyDashboardBalancesHidden,
      toggleAllDashboardBalances,
      resetDashboardBalancesVisibility,
    }),
    [
      themePreference,
      seasonalThemePreference,
      activeSeasonalTheme,
      setSeasonalThemePreference,
      resolvedTheme,
      setThemePreference,
      language,
      dir,
      locale,
      setLanguage,
      t,
      fontScale,
      fontScalePercent,
      canDecreaseFontScale,
      canIncreaseFontScale,
      setFontScale,
      increaseFontScale,
      decreaseFontScale,
      resetFontScale,
      hiddenDashboardBalances,
      isDashboardBalanceHidden,
      toggleDashboardBalanceSection,
      areAllDashboardBalancesHidden,
      areAnyDashboardBalancesHidden,
      toggleAllDashboardBalances,
      resetDashboardBalancesVisibility,
    ]
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
};

export function usePreferences(): PreferencesContextType {
  const ctx = useContext(PreferencesContext);
  if (!ctx) {
    return {
      themePreference: 'light',
      seasonalThemePreference: 'auto',
      activeSeasonalTheme: 'classic',
      setSeasonalThemePreference: () => {},
      resolvedTheme: 'light',
      setThemePreference: () => {},
      language: 'ar',
      dir: 'rtl',
      isRtl: true,
      isLtr: false,
      locale: getActiveLocale(),
      setLanguage: () => {},
      t: (arText: string, enText?: string) => tr(arText, enText),
      fontScale: DEFAULT_FONT_SCALE,
      fontScalePercent: 100,
      canDecreaseFontScale: true,
      canIncreaseFontScale: true,
      setFontScale: () => {},
      increaseFontScale: () => {},
      decreaseFontScale: () => {},
      resetFontScale: () => {},
      hiddenDashboardBalances: createInitialHiddenBalancesMap(false),
      isDashboardBalanceHidden: () => false,
      toggleDashboardBalanceSection: () => {},
      areAllDashboardBalancesHidden: false,
      areAnyDashboardBalancesHidden: false,
      toggleAllDashboardBalances: () => {},
      resetDashboardBalancesVisibility: () => {},
    };
  }
  return ctx;
}
