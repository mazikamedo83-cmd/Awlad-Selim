import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDataPaths } from '../config/dataPaths.js';
import { AppError } from './errors.js';

const MAX_TAXONOMY_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB max decoded image

const MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const EXT_TO_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const ALLOWED_KINDS = new Set(['groups', 'categories']);

function normalizeKind(kind) {
  const clean = String(kind || '').trim().toLowerCase();
  if (!ALLOWED_KINDS.has(clean)) {
    throw new AppError(400, 'نوع التصنيف غير صالح لحفظ الصورة.', 'INVALID_TAXONOMY_MEDIA_KIND');
  }
  return clean;
}

function hasUnsafePathToken(value) {
  const s = String(value || '');
  return !s || s.includes('\0') || s.includes('/') || s.includes('\\') || s.includes('..');
}

export function getTaxonomyMediaStorageStem(id) {
  const rawId = String(id || '').trim();
  if (!rawId || hasUnsafePathToken(rawId)) return '';
  if (/^[a-zA-Z0-9_-]+$/.test(rawId)) {
    return rawId;
  }
  const asciiHint = rawId
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  const hashSuffix = crypto.createHash('sha256').update(rawId, 'utf8').digest('hex').slice(0, 16);
  return `${asciiHint || 'tax'}_${hashSuffix}`;
}

export function getTaxonomyMediaDir(kind) {
  const cleanKind = normalizeKind(kind);
  const { dataDir } = getDataPaths();
  return path.join(dataDir, 'media', cleanKind);
}


function assertSafeMediaDirectory(dir, code, create = false) {
  const { dataDir } = getDataPaths();
  const mediaRoot = path.join(dataDir, 'media');
  if (create && !fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const targetDir = path.resolve(dir);
  const expectedParent = path.resolve(mediaRoot);
  if (path.dirname(targetDir) !== expectedParent) {
    throw new AppError(500, 'مجلد الوسائط خارج المسار المخصص.', code);
  }
  for (const candidate of [mediaRoot, targetDir]) {
    try {
      const stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new AppError(500, 'تم رفض مجلد وسائط غير آمن.', code);
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      if (!create) return false;
      fs.mkdirSync(candidate, { recursive: false, mode: 0o700 });
      const stat = fs.lstatSync(candidate);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new AppError(500, 'تعذر إنشاء مجلد وسائط آمن.', code);
      }
    }
  }
  return true;
}
function ensureTaxonomyMediaDir(kind) {
  const dir = getTaxonomyMediaDir(kind);
  assertSafeMediaDirectory(dir, 'UNSAFE_TAXONOMY_MEDIA_DIRECTORY', true);
  return dir;
}

function resolveContainedFilePath(dir, fileName) {
  if (hasUnsafePathToken(fileName) || path.basename(fileName) !== fileName) {
    throw new AppError(400, 'مسار ملف الصورة غير آمن.', 'UNSAFE_TAXONOMY_IMAGE_PATH');
  }
  const resolvedDir = path.resolve(dir);
  const resolvedFile = path.resolve(resolvedDir, fileName);
  if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
    throw new AppError(400, 'مسار ملف الصورة خارج المجلد المسموح.', 'UNSAFE_TAXONOMY_IMAGE_PATH');
  }
  return resolvedFile;
}

function validateImageMagicBytes(buffer, ext) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 3) return false;
  const cleanExt = String(ext || '').toLowerCase();
  if (cleanExt === 'png') {
    return (
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (cleanExt === 'jpg' || cleanExt === 'jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (cleanExt === 'webp') {
    return (
      buffer.length >= 12 &&
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

export function deleteStoredTaxonomyImageFiles(kind, entityId) {
  const stem = getTaxonomyMediaStorageStem(entityId);
  if (!stem) return;
  const dir = getTaxonomyMediaDir(kind);
  if (!assertSafeMediaDirectory(dir, 'UNSAFE_TAXONOMY_MEDIA_DIRECTORY')) return;
  for (const ext of Object.keys(EXT_TO_MIME)) {
    try {
      const filePath = resolveContainedFilePath(dir, `${stem}.${ext}`);
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Best-effort cleanup
    }
  }
}

export function findStoredTaxonomyImageFile(kind, entityId) {
  const stem = getTaxonomyMediaStorageStem(entityId);
  if (!stem) return null;
  const dir = getTaxonomyMediaDir(kind);
  if (!assertSafeMediaDirectory(dir, 'UNSAFE_TAXONOMY_MEDIA_DIRECTORY')) return null;
  for (const ext of ['webp', 'jpg', 'jpeg', 'png']) {
    try {
      const filePath = resolveContainedFilePath(dir, `${stem}.${ext}`);
      if (fs.existsSync(filePath)) {
        const stat = fs.lstatSync(filePath);
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        return {
          filePath,
          ext: ext === 'jpeg' ? 'jpg' : ext,
          mimeType: EXT_TO_MIME[ext] || 'image/jpeg',
        };
      }
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Resolves and persists an independent department (product_groups) or group (product_categories) image.
 * Never falls back to a product image.
 * Returns:
 *   - existingImage when no image field was supplied
 *   - null when explicitly cleared (`clearImage: true` or `image: null | ''`)
 *   - canonical URL `/api/products/<kind>/<id>/image?v=<hash>` or safe http/https URL
 */
function sanitizeCanonicalTaxonomyUrl(rawUrl, cleanKind) {
  const value = String(rawUrl || '').trim();
  if (!value) return null;
  const pathPattern = new RegExp(`^(\\/api\\/products\\/${cleanKind}\\/[^/?#]+\\/image)(\\?[^#]*)?$`, 'i');

  const tryExtractFromPathAndQuery = (pathname, search = '') => {
    if (!new RegExp(`^\\/api\\/products\\/${cleanKind}\\/[^/?#]+\\/image$`, 'i').test(pathname)) {
      return null;
    }
    if (!search) return pathname;
    const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
    params.delete('token');
    params.delete('access_token');
    const qs = params.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };

  const directMatch = value.match(pathPattern);
  if (directMatch) {
    return tryExtractFromPathAndQuery(directMatch[1], directMatch[2] || '');
  }

  if (/^https?:\/\//i.test(value) && !/[<>]/.test(value)) {
    try {
      const parsed = new URL(value);
      const canonical = tryExtractFromPathAndQuery(parsed.pathname, parsed.search);
      if (canonical) return canonical;
    } catch {
      return null;
    }
    return value;
  }

  return null;
}

export function resolveTaxonomyImageInput(kind, entityId, input = {}, existingImage = null) {
  const cleanKind = normalizeKind(kind);
  const labelAr = cleanKind === 'groups' ? 'القسم الرئيسي' : 'المجموعة';

  if (input?.clearImage === true || input?.image === null || input?.image === '') {
    deleteStoredTaxonomyImageFiles(cleanKind, entityId);
    return null;
  }

  const raw = input?.image !== undefined ? input.image : input?.imageUrl;
  if (raw === undefined) {
    return existingImage ?? null;
  }

  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    deleteStoredTaxonomyImageFiles(cleanKind, entityId);
    return null;
  }

  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      throw new AppError(
        400,
        `صيغة صورة ${labelAr} غير مدعومة. الصيغ المسموحة هي PNG و JPG و WebP فقط.`,
        'INVALID_TAXONOMY_IMAGE'
      );
    }
    const mime = match[1].toLowerCase();
    const ext = MIME_TO_EXT[mime];
    if (!ext) {
      throw new AppError(400, `نوع صورة ${labelAr} غير مسموح به.`, 'INVALID_TAXONOMY_IMAGE');
    }
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (!buffer || buffer.length === 0) {
      throw new AppError(400, 'ملف الصورة فارغ أو تالف.', 'EMPTY_TAXONOMY_IMAGE');
    }
    if (buffer.length > MAX_TAXONOMY_IMAGE_BYTES) {
      throw new AppError(
        413,
        `حجم صورة ${labelAr} يتجاوز الحد الأقصى المسموح (5 ميجابايت).`,
        'TAXONOMY_IMAGE_TOO_LARGE'
      );
    }
    if (!validateImageMagicBytes(buffer, ext)) {
      throw new AppError(
        400,
        `محتوى ملف صورة ${labelAr} لا يطابق الصيغة المعلنة.`,
        'INVALID_TAXONOMY_IMAGE'
      );
    }

    const stem = getTaxonomyMediaStorageStem(entityId);
    if (!stem) {
      throw new AppError(400, `معرف ${labelAr} غير صالح لحفظ الصورة.`, 'INVALID_TAXONOMY_IMAGE');
    }
    const dir = ensureTaxonomyMediaDir(cleanKind);
    deleteStoredTaxonomyImageFiles(cleanKind, entityId);
    const targetPath = resolveContainedFilePath(dir, `${stem}.${ext}`);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, targetPath);

    const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 10);
    return `/api/products/${cleanKind}/${encodeURIComponent(entityId)}/image?v=${hash}`;
  }

  const sanitizedCanonical = sanitizeCanonicalTaxonomyUrl(trimmed, cleanKind);
  if (sanitizedCanonical) {
    return sanitizedCanonical;
  }

  throw new AppError(400, `رابط أو بيانات صورة ${labelAr} غير صالحة.`, 'INVALID_TAXONOMY_IMAGE');
}
