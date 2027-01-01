import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDataPaths } from '../config/dataPaths.js';
import { AppError } from './errors.js';

const MAX_PRODUCT_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB max decoded image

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

function hasUnsafePathToken(value) {
  const s = String(value || '');
  return !s || s.includes('\0') || s.includes('/') || s.includes('\\') || s.includes('..');
}

function sanitizeLegacyProductIdForFilename(productId) {
  return String(productId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function getProductMediaStorageStem(productId) {
  const rawId = String(productId || '').trim();
  if (!rawId || hasUnsafePathToken(rawId)) return '';
  if (/^[a-zA-Z0-9_-]+$/.test(rawId)) {
    return rawId;
  }
  const asciiHint = rawId
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 24);
  const hashSuffix = crypto.createHash('sha256').update(rawId, 'utf8').digest('hex').slice(0, 16);
  return `${asciiHint || 'prod'}_${hashSuffix}`;
}

export function getProductMediaDir() {
  const { dataDir } = getDataPaths();
  return path.join(dataDir, 'media', 'products');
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
function ensureProductMediaDir() {
  const dir = getProductMediaDir();
  assertSafeMediaDirectory(dir, 'UNSAFE_PRODUCT_MEDIA_DIRECTORY', true);
  return dir;
}

function resolveContainedFilePath(dir, fileName) {
  if (hasUnsafePathToken(fileName) || path.basename(fileName) !== fileName) {
    throw new AppError(400, 'مسار ملف الصورة غير آمن.', 'UNSAFE_PRODUCT_IMAGE_PATH');
  }
  const resolvedDir = path.resolve(dir);
  const resolvedFile = path.resolve(resolvedDir, fileName);
  if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
    throw new AppError(400, 'مسار ملف الصورة خارج المجلد المسموح.', 'UNSAFE_PRODUCT_IMAGE_PATH');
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

function collectCandidateStems(productId) {
  const stems = [];
  const modern = getProductMediaStorageStem(productId);
  if (modern) stems.push(modern);
  const legacy = sanitizeLegacyProductIdForFilename(productId);
  if (legacy && !stems.includes(legacy) && !hasUnsafePathToken(legacy)) {
    stems.push(legacy);
  }
  return stems;
}

export function deleteStoredProductImageFiles(productId) {
  const stems = collectCandidateStems(productId);
  if (stems.length === 0) return;
  const dir = getProductMediaDir();
  if (!assertSafeMediaDirectory(dir, 'UNSAFE_PRODUCT_MEDIA_DIRECTORY')) return;
  for (const stem of stems) {
    for (const ext of Object.keys(EXT_TO_MIME)) {
      try {
        const filePath = resolveContainedFilePath(dir, `${stem}.${ext}`);
        if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
      } catch {
        // Best-effort cleanup
      }
    }
  }
}

export function findStoredProductImageFile(productId) {
  const stems = collectCandidateStems(productId);
  if (stems.length === 0) return null;
  const dir = getProductMediaDir();
  if (!assertSafeMediaDirectory(dir, 'UNSAFE_PRODUCT_MEDIA_DIRECTORY')) return null;
  for (const stem of stems) {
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
  }
  return null;
}

/**
 * Resolves and persists an incoming product image payload.
 * Returns:
 *   - undefined: no image field present in payload (keep existing on update)
 *   - null: explicitly cleared (`clearImage: true` or `image: null | ''`)
 *   - string: canonical lightweight URL (`/api/products/<id>/image?v=<hash>`) or safe external https/api URL
 */
export function resolveProductImageInput(productId, input = {}, existingImage = undefined) {
  if (input?.clearImage === true || input?.image === null || input?.image === '') {
    deleteStoredProductImageFiles(productId);
    return null;
  }

  const raw = input?.image !== undefined ? input.image : input?.imageUrl;
  if (raw === undefined) {
    return existingImage;
  }

  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    deleteStoredProductImageFiles(productId);
    return null;
  }

  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      throw new AppError(
        400,
        'صيغة صورة الصنف غير مدعومة. الصيغ المسموحة هي PNG و JPG و WebP فقط.',
        'INVALID_PRODUCT_IMAGE'
      );
    }
    const mime = match[1].toLowerCase();
    const ext = MIME_TO_EXT[mime];
    if (!ext) {
      throw new AppError(400, 'نوع صورة الصنف غير مسموح به.', 'INVALID_PRODUCT_IMAGE');
    }
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (!buffer || buffer.length === 0) {
      throw new AppError(400, 'ملف الصورة فارغ أو تالف.', 'EMPTY_PRODUCT_IMAGE');
    }
    if (buffer.length > MAX_PRODUCT_IMAGE_BYTES) {
      throw new AppError(
        413,
        'حجم صورة الصنف يتجاوز الحد الأقصى المسموح (5 ميجابايت).',
        'PRODUCT_IMAGE_TOO_LARGE'
      );
    }
    if (!validateImageMagicBytes(buffer, ext)) {
      throw new AppError(
        400,
        'محتوى ملف صورة الصنف لا يطابق الصيغة المعلنة.',
        'INVALID_PRODUCT_IMAGE'
      );
    }

    const stem = getProductMediaStorageStem(productId);
    if (!stem) {
      throw new AppError(400, 'معرف الصنف غير صالح لحفظ الصورة.', 'INVALID_PRODUCT_IMAGE');
    }
    const dir = ensureProductMediaDir();
    deleteStoredProductImageFiles(productId);
    const targetPath = resolveContainedFilePath(dir, `${stem}.${ext}`);
    const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, buffer);
    fs.renameSync(tmpPath, targetPath);

    const hash = crypto.createHash('sha1').update(buffer).digest('hex').slice(0, 10);
    return `/api/products/${encodeURIComponent(productId)}/image?v=${hash}`;
  }

  if (/^\/api\/products\/[^/]+\/image(\?.*)?$/i.test(trimmed)) {
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed) && !/[<>]/.test(trimmed)) {
    return trimmed;
  }

  throw new AppError(400, 'رابط أو بيانات صورة الصنف غير صالحة.', 'INVALID_PRODUCT_IMAGE');
}

function isLocalProductImageReference(imageUrl) {
  return /^\/api\/products\/[^/]+\/image(\?.*)?$/i.test(String(imageUrl || '').trim());
}

export function exportProductMediaBundle(products = []) {
  const items = [];
  const missingImages = [];
  const corruptImages = [];
  let totalBytes = 0;

  for (const prod of Array.isArray(products) ? products : []) {
    const productId = String(prod?.id || '').trim();
    if (!productId) continue;

    const found = findStoredProductImageFile(productId);
    if (!found) {
      if (isLocalProductImageReference(prod?.image)) {
        missingImages.push({
          productId,
          name: String(prod?.name || ''),
          expectedUrl: String(prod.image),
        });
      }
      continue;
    }

    try {
      const buf = fs.readFileSync(found.filePath);
      if (buf.length === 0 || buf.length > MAX_PRODUCT_IMAGE_BYTES || !validateImageMagicBytes(buf, found.ext)) {
        const entry = {
          productId,
          name: String(prod?.name || ''),
          expectedUrl: String(prod?.image || ''),
          reason: 'corrupt_file',
        };
        corruptImages.push(entry);
        missingImages.push(entry);
        continue;
      }
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
      totalBytes += buf.length;
      items.push({
        productId,
        fileName: path.basename(found.filePath),
        ext: found.ext,
        mimeType: found.mimeType,
        sizeBytes: buf.length,
        sha256,
        base64: buf.toString('base64'),
      });
    } catch {
      missingImages.push({
        productId,
        name: String(prod?.name || ''),
        expectedUrl: String(prod?.image || ''),
      });
    }
  }

  return {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    itemCount: items.length,
    totalBytes,
    missingImages,
    corruptImages,
    items,
  };
}

export function restoreProductMediaBundle(productMedia, products = []) {
  const report = {
    compatibleLegacyBackup: !productMedia || !Array.isArray(productMedia?.items),
    restoredCount: 0,
    preservedExistingCount: 0,
    rejectedCorruptCount: 0,
    rejectedUnsafePathCount: 0,
    verifiedCount: 0,
    missingCount: 0,
    missingProducts: [],
    warnings: [],
    preRestoreBackupDir: null,
  };

  const dir = ensureProductMediaDir();

  if (productMedia && Array.isArray(productMedia.items)) {
    let preRestoreDir = null;
    const ensurePreRestoreBackupDir = () => {
      if (!preRestoreDir) {
        preRestoreDir = path.join(path.dirname(dir), `products.pre_restore.${Date.now()}`);
        fs.mkdirSync(preRestoreDir, { recursive: true });
        report.preRestoreBackupDir = preRestoreDir;
      }
      return preRestoreDir;
    };

    for (const item of productMedia.items) {
      if (!item || typeof item !== 'object') {
        report.rejectedCorruptCount += 1;
        continue;
      }

      const productId = String(item.productId || '').trim();
      const rawFileName = item.fileName !== undefined ? String(item.fileName) : '';
      if (!productId || hasUnsafePathToken(productId)) {
        report.rejectedUnsafePathCount += 1;
        report.warnings.push(`تم رفض استعادة صورة ذات معرف غير آمن (${productId || 'empty'}).`);
        continue;
      }
      if (rawFileName && (hasUnsafePathToken(rawFileName) || path.basename(rawFileName) !== rawFileName)) {
        report.rejectedUnsafePathCount += 1;
        report.warnings.push(`تم رفض استعادة صورة ذات مسار غير آمن (${rawFileName}).`);
        continue;
      }

      let normExt = String(item.ext || '').trim().toLowerCase();
      if (!normExt && rawFileName) {
        normExt = path.extname(rawFileName).replace(/^\./, '').toLowerCase();
      }
      if (normExt === 'jpeg') normExt = 'jpg';
      if (!['png', 'jpg', 'webp'].includes(normExt)) {
        report.rejectedCorruptCount += 1;
        report.warnings.push(`تم رفض استعادة صورة الصنف (${productId}) لعدم صلاحية الامتداد.`);
        continue;
      }

      const rawBase64 = String(item.base64 || '').replace(/\s+/g, '');
      const declaredSha = String(item.sha256 || '').trim().toLowerCase();
      if (!rawBase64 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64) || !/^[a-f0-9]{64}$/.test(declaredSha)) {
        report.rejectedCorruptCount += 1;
        report.warnings.push(`تم رفض استعادة صورة الصنف (${productId}) لغياب أو تلف التشفير/البصمة.`);
        continue;
      }

      const buffer = Buffer.from(rawBase64, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_PRODUCT_IMAGE_BYTES) {
        report.rejectedCorruptCount += 1;
        report.warnings.push(`تم رفض استعادة صورة الصنف (${productId}) لتجاوز الحجم أو فراغ البيانات.`);
        continue;
      }

      const actualSha = crypto.createHash('sha256').update(buffer).digest('hex').toLowerCase();
      if (actualSha !== declaredSha) {
        report.rejectedCorruptCount += 1;
        report.warnings.push(`فشل التحقق من SHA-256 لصورة الصنف (${productId}) — الصورة تالفة أو معدلة.`);
        continue;
      }

      if (!validateImageMagicBytes(buffer, normExt)) {
        report.rejectedCorruptCount += 1;
        report.warnings.push(`ترويسة ملف الصورة غير مطابقة للصيغة المعلنة (${productId}).`);
        continue;
      }

      const stem = getProductMediaStorageStem(productId);
      const targetFileName = `${stem}.${normExt}`;
      const targetPath = resolveContainedFilePath(dir, targetFileName);

      // Non-destructive protection: compare with any existing image for this product
      const existing = findStoredProductImageFile(productId);
      if (existing && fs.existsSync(existing.filePath)) {
        try {
          const existingBuf = fs.readFileSync(existing.filePath);
          const existingSha = crypto.createHash('sha256').update(existingBuf).digest('hex').toLowerCase();
          if (existingSha === actualSha && path.resolve(existing.filePath) === targetPath) {
            report.preservedExistingCount += 1;
            continue;
          }
          // Preserve overwritten existing image file cleanly before replacing
          const backupDir = ensurePreRestoreBackupDir();
          const bakTarget = path.join(backupDir, path.basename(existing.filePath));
          fs.copyFileSync(existing.filePath, bakTarget);
        } catch {
          // Best-effort existing preservation
        }
        deleteStoredProductImageFiles(productId);
      }

      const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, targetPath);
      report.restoredCount += 1;
    }
  }

  for (const prod of Array.isArray(products) ? products : []) {
    const productId = String(prod?.id || '').trim();
    if (!productId || !isLocalProductImageReference(prod?.image)) continue;
    const found = findStoredProductImageFile(productId);
    if (found) {
      report.verifiedCount += 1;
    } else {
      report.missingCount += 1;
      report.missingProducts.push({
        productId,
        name: String(prod?.name || ''),
        expectedUrl: String(prod.image),
      });
    }
  }

  return report;
}
