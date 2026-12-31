import bcrypt from 'bcryptjs';
import type { Customer, Representative, User } from '../types';
import { getKV, removeKV, setKV } from './localDb';
import { tr } from '../i18n/translator';

const CRED_NAMESPACE = 'offline_auth_creds';
const SESSION_NAMESPACE = 'offline_auth_session';
const ACTIVE_SESSION_KEY = 'last_verified';
const OFFLINE_SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

interface StoredOfflineCredential {
  userId: string;
  usernameLower: string;
  serverOrigin: string;
  installationId?: string;
  saltHex: string;
  verifierHex: string;
  user: User;
  customerProfile: Customer | null;
  representativeProfile: Representative | null;
  lastVerifiedAt: string;
  revoked?: boolean;
}

interface StoredLastVerifiedSession {
  userId: string;
  usernameLower: string;
  serverOrigin: string;
  installationId?: string;
  lastVerifiedAt: string;
}

export function normalizeServerOrigin(rawUrl: string): string {
  const clean = String(rawUrl || '').trim().replace(/\/+$/, '');
  if (!clean) {
    try {
      const offlineIdentity = typeof localStorage !== 'undefined'
        ? String(localStorage.getItem('awlad_selim_offline_server_identity') || '').trim()
        : '';
      if (offlineIdentity) {
        const parsedIdentity = new URL(offlineIdentity);
        if (parsedIdentity.protocol === 'https:' && !parsedIdentity.username && !parsedIdentity.password) {
          return parsedIdentity.origin.toLowerCase();
        }
      }
    } catch {
      // Ignore an invalid or unavailable offline identity and retain the local fallback.
    }
    return typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin.toLowerCase()
      : 'local';
  }
  try {
    const parsed = new URL(clean);
    return parsed.origin.toLowerCase();
  } catch {
    return clean.toLowerCase();
  }
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/[^0-9a-f]/gi, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function randomSaltHex(len = 16): string {
  if (typeof crypto === 'undefined' || typeof crypto.getRandomValues !== 'function') {
    throw new Error('Secure random generator is unavailable in this environment');
  }
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

async function deriveVerifierHex(password: string, saltHex: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    try {
      const enc = new TextEncoder();
      const keyMaterial = await crypto.subtle.importKey(
        'raw',
        enc.encode(password),
        { name: 'PBKDF2' },
        false,
        ['deriveBits']
      );
      const saltBuf = hexToBytes(saltHex);
      const derived = await crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt: saltBuf.buffer as ArrayBuffer,
          iterations: 50000,
          hash: 'SHA-256',
        },
        keyMaterial,
        256
      );
      return `pbkdf2_${bytesToHex(new Uint8Array(derived))}`;
    } catch {
      // fall back to bcryptjs below if WebCrypto subtle is blocked
    }
  }
  return await bcrypt.hash(password, 10);
}

function credKey(serverOrigin: string, usernameLower: string, installationId = ''): string {
  const cleanIid = String(installationId || '').trim();
  return cleanIid ? `${serverOrigin}::${cleanIid}::${usernameLower}` : `${serverOrigin}::${usernameLower}`;
}

function userIndexKey(userId: string): string {
  return `uid::${userId}`;
}

export async function saveVerifiedOnlineCredentials(params: {
  serverUrl: string;
  installationId?: string;
  username: string;
  password: string;
  user: User;
  customerProfile: Customer | null;
  representativeProfile: Representative | null;
}): Promise<void> {
  const usernameLower = String(params.username || params.user?.username || '').trim().toLowerCase();
  if (!usernameLower || !params.password || !params.user?.id) return;

  const serverOrigin = normalizeServerOrigin(params.serverUrl);
  const installationId = String(params.installationId || '').trim();
  const saltHex = randomSaltHex(16);
  const verifierHex = await deriveVerifierHex(params.password, saltHex);
  const nowIso = new Date().toISOString();

  const record: StoredOfflineCredential = {
    userId: params.user.id,
    usernameLower,
    serverOrigin,
    installationId: installationId || undefined,
    saltHex,
    verifierHex,
    user: params.user,
    customerProfile: params.customerProfile || null,
    representativeProfile: params.representativeProfile || null,
    lastVerifiedAt: nowIso,
    revoked: false,
  };

  const cKey = credKey(serverOrigin, usernameLower, installationId);
  await setKV(CRED_NAMESPACE, cKey, record);
  await setKV(CRED_NAMESPACE, userIndexKey(params.user.id), cKey);
  await setKV<StoredLastVerifiedSession>(SESSION_NAMESPACE, ACTIVE_SESSION_KEY, {
    userId: params.user.id,
    usernameLower,
    serverOrigin,
    installationId: installationId || undefined,
    lastVerifiedAt: nowIso,
  });
}

export async function refreshCachedUserAuthorization(params: {
  serverUrl: string;
  installationId?: string;
  user: User;
  customerProfile: Customer | null;
  representativeProfile: Representative | null;
}): Promise<void> {
  if (!params.user?.id) return;
  const serverOrigin = normalizeServerOrigin(params.serverUrl);
  const installationId = String(params.installationId || '').trim();
  const usernameLower = String(params.user.username || '').trim().toLowerCase();
  const cKey =
    (await getKV<string>(CRED_NAMESPACE, userIndexKey(params.user.id))) ||
    (usernameLower ? credKey(serverOrigin, usernameLower, installationId) : '');
  const nowIso = new Date().toISOString();

  if (cKey) {
    const existing = await getKV<StoredOfflineCredential>(CRED_NAMESPACE, cKey);
    if (existing) {
      await setKV(CRED_NAMESPACE, cKey, {
        ...existing,
        installationId: installationId || existing.installationId,
        user: params.user,
        customerProfile: params.customerProfile || null,
        representativeProfile: params.representativeProfile || null,
        lastVerifiedAt: nowIso,
        revoked: params.user.isActive === false,
      });
    }
  }

  if (params.user.isActive !== false && usernameLower) {
    await setKV<StoredLastVerifiedSession>(SESSION_NAMESPACE, ACTIVE_SESSION_KEY, {
      userId: params.user.id,
      usernameLower,
      serverOrigin,
      installationId: installationId || undefined,
      lastVerifiedAt: nowIso,
    });
  }
}

export async function verifyOfflineLogin(params: {
  serverUrl: string;
  installationId?: string;
  username: string;
  password: string;
}): Promise<
  | {
      ok: true;
      user: User;
      customerProfile: Customer | null;
      representativeProfile: Representative | null;
      lastVerifiedAt: string;
    }
  | { ok: false; error: string }
> {
  const usernameLower = String(params.username || '').trim().toLowerCase();
  const serverOrigin = normalizeServerOrigin(params.serverUrl);
  const installationId = String(params.installationId || '').trim();
  if (!usernameLower || !params.password) {
    return { ok: false, error: tr('يرجى إدخال اسم المستخدم وكلمة المرور.') };
  }

  let record = installationId
    ? await getKV<StoredOfflineCredential>(CRED_NAMESPACE, credKey(serverOrigin, usernameLower, installationId))
    : null;
  if (!record && !installationId) {
    record = await getKV<StoredOfflineCredential>(CRED_NAMESPACE, credKey(serverOrigin, usernameLower));
  }
  if (!record) {
    return {
      ok: false,
      error: tr('لا توجد بيانات دخول محلية موثقة لهذا الحساب بدون إنترنت. يجب تسجيل الدخول مرة واحدة على الأقل أثناء الاتصال بالسيرفر.'),
    };
  }

  if (record.serverOrigin !== serverOrigin) {
    return {
      ok: false,
      error: tr('بيانات الدخول المحلية لا تطابق السيرفر الحالي.'),
    };
  }

  if (installationId && record.installationId && record.installationId !== installationId) {
    return {
      ok: false,
      error: tr('بيانات الدخول المحلية تابعة لقاعدة بيانات شركة أخرى.'),
    };
  }

  if (record.revoked || record.user?.isActive === false) {
    return {
      ok: false,
      error: tr('تم إيقاف هذا الحساب أو سحب صلاحيته من السيرفر المركزي.'),
    };
  }

  const verifiedAtMs = Date.parse(record.lastVerifiedAt || '');
  if (Number.isFinite(verifiedAtMs) && Date.now() - verifiedAtMs > OFFLINE_SESSION_MAX_AGE_MS) {
    return {
      ok: false,
      error: tr('انتهت صلاحية الجلسة المحلية المؤقتة. يرجى الاتصال بالسيرفر لتجديد التحقق.'),
    };
  }

  let passwordVerified = false;
  if (record.verifierHex.startsWith('fb_')) {
    return {
      ok: false,
      error: tr('يرجى تسجيل الدخول أثناء الاتصال بالخادم لتحديث بيانات الأمان المحلية.'),
    };
  } else if (record.verifierHex.startsWith('$2')) {
    passwordVerified = await bcrypt.compare(params.password, record.verifierHex);
  } else {
    const candidateHex = await deriveVerifierHex(params.password, record.saltHex);
    if (candidateHex.length === record.verifierHex.length) {
      let diff = 0;
      for (let i = 0; i < candidateHex.length; i += 1) {
        diff |= candidateHex.charCodeAt(i) ^ record.verifierHex.charCodeAt(i);
      }
      passwordVerified = diff === 0;
    }
  }

  if (!passwordVerified) {
    return { ok: false, error: tr('اسم المستخدم أو كلمة المرور غير صحيحة.') };
  }

  await setKV<StoredLastVerifiedSession>(SESSION_NAMESPACE, ACTIVE_SESSION_KEY, {
    userId: record.user.id,
    usernameLower,
    serverOrigin: record.serverOrigin,
    installationId: record.installationId,
    lastVerifiedAt: record.lastVerifiedAt,
  });

  return {
    ok: true,
    user: record.user,
    customerProfile: record.customerProfile || null,
    representativeProfile: record.representativeProfile || null,
    lastVerifiedAt: record.lastVerifiedAt,
  };
}

export async function restoreLastVerifiedOfflineSession(
  serverUrl: string,
  installationId = ''
): Promise<{
  user: User;
  customerProfile: Customer | null;
  representativeProfile: Representative | null;
  lastVerifiedAt: string;
} | null> {
  const session = await getKV<StoredLastVerifiedSession>(SESSION_NAMESPACE, ACTIVE_SESSION_KEY);
  if (!session?.userId || !session.usernameLower) return null;

  const expectedOrigin = normalizeServerOrigin(serverUrl);
  if (session.serverOrigin && session.serverOrigin !== expectedOrigin) {
    return null;
  }

  const cleanIid = String(installationId || '').trim();
  if (cleanIid && session.installationId && session.installationId !== cleanIid) {
    return null;
  }

  const record =
    (await getKV<StoredOfflineCredential>(
      CRED_NAMESPACE,
      credKey(expectedOrigin, session.usernameLower, cleanIid || session.installationId || '')
    )) ||
    (!cleanIid && !session.installationId
      ? await getKV<StoredOfflineCredential>(CRED_NAMESPACE, credKey(expectedOrigin, session.usernameLower))
      : null);

  if (!record || record.revoked || record.user?.isActive === false) return null;
  if (record.serverOrigin !== expectedOrigin) return null;
  if (cleanIid && record.installationId && record.installationId !== cleanIid) return null;

  const verifiedAtMs = Date.parse(record.lastVerifiedAt || '');
  if (Number.isFinite(verifiedAtMs) && Date.now() - verifiedAtMs > OFFLINE_SESSION_MAX_AGE_MS) {
    return null;
  }

  return {
    user: record.user,
    customerProfile: record.customerProfile || null,
    representativeProfile: record.representativeProfile || null,
    lastVerifiedAt: record.lastVerifiedAt,
  };
}

export async function restoreOfflineSessionByUserId(
  userId: string,
  serverUrl: string,
  installationId = ''
): Promise<{
  user: User;
  customerProfile: Customer | null;
  representativeProfile: Representative | null;
  lastVerifiedAt: string;
} | null> {
  if (!userId) return null;
  const cKey = await getKV<string>(CRED_NAMESPACE, userIndexKey(userId));
  if (!cKey) return null;
  const record = await getKV<StoredOfflineCredential>(CRED_NAMESPACE, cKey);
  if (!record || record.revoked || record.user?.isActive === false) return null;

  const expectedOrigin = normalizeServerOrigin(serverUrl);
  if (record.serverOrigin !== expectedOrigin) return null;
  const cleanIid = String(installationId || '').trim();
  if (cleanIid && record.installationId && record.installationId !== cleanIid) return null;

  const verifiedAtMs = Date.parse(record.lastVerifiedAt || '');
  if (Number.isFinite(verifiedAtMs) && Date.now() - verifiedAtMs > OFFLINE_SESSION_MAX_AGE_MS) {
    return null;
  }

  return {
    user: record.user,
    customerProfile: record.customerProfile || null,
    representativeProfile: record.representativeProfile || null,
    lastVerifiedAt: record.lastVerifiedAt,
  };
}

export async function clearLastVerifiedOfflineSession(_userId?: string): Promise<void> {
  await removeKV(SESSION_NAMESPACE, ACTIVE_SESSION_KEY);
}

export async function revokeOfflineUser(userId: string): Promise<void> {
  if (!userId) return;
  const cKey = await getKV<string>(CRED_NAMESPACE, userIndexKey(userId));
  if (cKey) {
    const existing = await getKV<StoredOfflineCredential>(CRED_NAMESPACE, cKey);
    if (existing) {
      await setKV(CRED_NAMESPACE, cKey, { ...existing, revoked: true });
    }
  }
  const session = await getKV<StoredLastVerifiedSession>(SESSION_NAMESPACE, ACTIVE_SESSION_KEY);
  if (session?.userId === userId) {
    await removeKV(SESSION_NAMESPACE, ACTIVE_SESSION_KEY);
  }
}
