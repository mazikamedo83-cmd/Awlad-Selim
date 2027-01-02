export interface AwladDesktopInfo {
  isElectron: boolean;
  platform: string;
  appVersion?: string;
  dataDir: string;
  backupsDir: string;
  logsDir?: string;
  programDataDir?: string;
  attachedToService?: boolean;
  offlineMode?: boolean;
  offlineServerIdentity?: string;
  remoteClient?: boolean;
  remoteServerUrl?: string | null;
  localSqlitePath?: string | null;
  envFilePath: string | null;
  port: number;
  lanUrls: Array<{ ip: string; url: string }>;
  databaseState?: {
    exists: boolean;
    valid: boolean;
    hasRealData: boolean;
    counts?: Record<string, number> | null;
  } | null;
}

export interface AwladDesktopSqliteBridge {
  query: (sql: string, params?: any[]) => Promise<{ ok: boolean; rows?: any[]; error?: string }>;
  queryOne: (sql: string, params?: any[]) => Promise<{ ok: boolean; row?: any | null; error?: string }>;
  execute: (
    sql: string,
    params?: any[]
  ) => Promise<{ ok: boolean; changes?: number; lastInsertRowid?: number | null; error?: string }>;
  runTransaction: (
    steps: Array<{ sql: string; params?: any[]; kind?: 'query' | 'queryOne' | 'execute' }>
  ) => Promise<{ ok: boolean; results?: any[]; error?: string }>;
  kvGet: (namespace: string, key: string) => Promise<{ ok: boolean; value: any; error?: string }>;
  kvSet: (namespace: string, key: string, value: any) => Promise<{ ok: boolean; error?: string }>;
  kvRemove: (namespace: string, key: string) => Promise<{ ok: boolean; error?: string }>;
  writeMedia: (mediaKey: string, dataUrl: string) => Promise<{ ok: boolean; error?: string }>;
  readMedia: (mediaKey: string) => Promise<{ ok: boolean; dataUrl: string | null; error?: string }>;
  getDiagnostics: () => Promise<{ ok: boolean; diagnostics?: any; error?: string }>;
}

export interface AwladDesktopBridge {
  isElectron: boolean;
  platform?: string;
  getDesktopInfo: () => Promise<AwladDesktopInfo>;
  bootstrapAdmin?: (payload: {
    fullName: string;
    username: string;
    password: string;
    phone?: string;
    companyName?: string;
    bootstrapSecret?: string;
  }) => Promise<{ ok: boolean; status?: number; code?: string; error?: string; data?: any }>;
  openDataFolder: () => Promise<{ ok: boolean; error: string | null }>;
  openBackupsFolder: () => Promise<{ ok: boolean; error: string | null }>;
  openLogsFolder?: () => Promise<{ ok: boolean; error: string | null }>;
  copyText: (text: string) => Promise<{ ok: boolean }>;
  setLanguage?: (lang: 'ar' | 'en') => Promise<{ ok: boolean }>;
  offlineDb?: {
    get: (namespace: string, key: string) => Promise<{ ok: boolean; value: any }>;
    set: (namespace: string, key: string, value: any) => Promise<{ ok: boolean }>;
    remove: (namespace: string, key: string) => Promise<{ ok: boolean }>;
    writeMedia: (mediaKey: string, dataUrl: string) => Promise<{ ok: boolean }>;
    readMedia: (mediaKey: string) => Promise<{ ok: boolean; dataUrl: string | null }>;
  };
  sqlite?: AwladDesktopSqliteBridge;
  secureVault?: {
    getItem: (key: string) => Promise<{ ok: boolean; value: string | null; code?: string; error?: string }>;
    setItem: (key: string, value: string) => Promise<{ ok: boolean; code?: string; error?: string }>;
    removeItem: (key: string) => Promise<{ ok: boolean; code?: string; error?: string }>;
    checkHealth?: () => Promise<{
      ok: boolean;
      code?: string;
      message?: string | null;
      keyExists?: boolean;
      keySize?: number;
      hasLegacyKey?: boolean;
      hasEncryptedPayloadFiles?: boolean;
      offlineClientDir?: string | null;
      userDataPath?: string | null;
      legacyOfflineClientDir?: string | null;
      legacyOfflineClientExists?: boolean;
    }>;
  };
}

declare global {
  interface Window {
    awladDesktop?: AwladDesktopBridge;
  }
}
