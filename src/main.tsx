import { createRoot } from 'react-dom/client';
import '@fontsource/cairo/300.css';
import '@fontsource/cairo/400.css';
import '@fontsource/cairo/500.css';
import '@fontsource/cairo/600.css';
import '@fontsource/cairo/700.css';
import '@fontsource/cairo/800.css';
import '@fontsource/cairo/900.css';
import App from './App.tsx';
import { StartupErrorBoundary } from './components/StartupErrorBoundary';
import './index.css';
import { getPref, initDeepLinkCapture } from './services/native';
import { LANGUAGE_PREF_KEY, setActiveLanguageRuntime } from './i18n/translator';

const initializeLanguageFromSqlite = async (): Promise<void> => {
  const deviceLang = String(window.navigator?.language || '').toLowerCase().startsWith('en') ? 'en' : 'ar';
  try {
    const savedLang = await getPref(LANGUAGE_PREF_KEY);
    setActiveLanguageRuntime(savedLang === 'en' || savedLang === 'ar' ? savedLang : deviceLang);
  } catch (error) {
    console.error('[TEJARTY] Could not hydrate language preference from SQLite:', error);
    setActiveLanguageRuntime(deviceLang);
  }
};

// Early Case A Google Maps Demo quota / auth failure capture BEFORE React renders
if (typeof window !== 'undefined') {
  const notifyMapsQuotaExceeded = (reason: string) => {
    (window as any).__AWLAD_GMP_QUOTA_EXCEEDED__ = reason;
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded', { detail: { reason } }));
  };

  const prevAuthFailure = (window as any).gm_authFailure;
  (window as any).gm_authFailure = () => {
    notifyMapsQuotaExceeded('gm_authFailure');
    if (typeof prevAuthFailure === 'function') {
      try {
        prevAuthFailure();
      } catch {
        // ignore
      }
    }
  };

  const origConsoleError = console.error.bind(console);
  console.error = (...args: any[]) => {
    try {
      const joined = args.map((a) => (typeof a === 'string' ? a : a?.message || '')).join(' ');
      if (/OverQuotaMapError|QuotaExceededError|BillingNotEnabledMapError|ApiTargetBlockedMapError/i.test(joined)) {
        notifyMapsQuotaExceeded(joined);
      }
    } catch {
      // ignore
    }
    origConsoleError(...args);
  };
}

initDeepLinkCapture();

const mountApplication = (): void => {
  const rootElement = document.getElementById('root');
  if (!rootElement) throw new Error('TEJARTY root mount element is missing');
  createRoot(rootElement).render(
    <StartupErrorBoundary>
      <App />
    </StartupErrorBoundary>
  );
};

void initializeLanguageFromSqlite().finally(mountApplication);
