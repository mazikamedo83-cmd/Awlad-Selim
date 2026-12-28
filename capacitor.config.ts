import type { CapacitorConfig } from '@capacitor/cli';

export const ANDROID_APP_ID = 'com.awladselim.erp';
export const IOS_BUNDLE_ID = 'com.tejartystore.app';

export function resolveCapacitorAppId(
  platformEnv: string | undefined = process.env.CAPACITOR_PLATFORM,
  argv: string[] = process.argv.slice(1)
): string {
  const normalizedEnv = String(platformEnv || '').trim().toLowerCase();
  const normalizedArgs = argv.map((arg) => String(arg || '').trim().toLowerCase());

  if (normalizedEnv && normalizedEnv !== 'android' && normalizedEnv !== 'ios') {
    throw new Error(
      `Unsupported CAPACITOR_PLATFORM="${normalizedEnv}". Expected "android" or "ios".`
    );
  }

  const isCapCliBinary = (a: string) =>
    a === 'cap' ||
    a.includes('capacitor') ||
    /[\\/]cap(?:\.(?:cmd|exe|ps1|js))?$/i.test(a);
  const isCapacitorCliContext = normalizedArgs.some(isCapCliBinary);
  const isCapCliSyncLike =
    isCapacitorCliContext &&
    normalizedArgs.some((a) => a === 'sync' || a === 'copy' || a === 'update' || a === 'add');

  const hasAndroidArg = isCapacitorCliContext && normalizedArgs.includes('android');
  const hasIosArg = isCapacitorCliContext && normalizedArgs.includes('ios');

  if (hasIosArg && hasAndroidArg) {
    throw new Error(
      'Refusing ambiguous Capacitor command targeting both android and ios. Run "npm run cap:android" and "npm run cap:ios" separately.'
    );
  }

  const cliPlatform: 'android' | 'ios' | null = hasIosArg
    ? 'ios'
    : hasAndroidArg
    ? 'android'
    : null;

  if (normalizedEnv && cliPlatform && normalizedEnv !== cliPlatform) {
    throw new Error(
      `Conflicting Capacitor platform selection: CAPACITOR_PLATFORM="${normalizedEnv}" conflicts with CLI target "${cliPlatform}".`
    );
  }

  if (normalizedEnv === 'ios' || cliPlatform === 'ios') return IOS_BUNDLE_ID;
  if (normalizedEnv === 'android' || cliPlatform === 'android') return ANDROID_APP_ID;

  if (isCapCliSyncLike) {
    throw new Error(
      'Refusing ambiguous Capacitor sync without explicit platform. Run "npm run cap:android" or "npm run cap:ios" (or set CAPACITOR_PLATFORM=android|ios).'
    );
  }

  // Safe default for non-CLI static imports (preserves Android compatible package ID).
  return ANDROID_APP_ID;
}

const config: CapacitorConfig = {
  appId: resolveCapacitorAppId(),
  appName: 'TEJARTY STORE',
  webDir: 'dist',
  server: {
    androidScheme: 'https',
  },
  plugins: {
    CapacitorHttp: {
      enabled: true,
    },
    SplashScreen: {
      launchShowDuration: 0,
      launchAutoHide: true,
      backgroundColor: '#ffffff',
      showSpinner: false,
      androidScaleType: 'CENTER_CROP',
    },
    LocalNotifications: {
      smallIcon: 'ic_stat_icon_config_sample',
      iconColor: '#001868',
    },
    SystemBars: {
      insetsHandling: 'css',
      initialViewportFitValueHint: 'cover',
      style: 'DARK',
    },
  },
};

export default config;
