import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDataPaths } from '../db/jsonLedger.js';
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

function sanitizeProductIdForFilename(productId) {
  return String(productId || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_');
}

export function getProductMediaDir() {
  const { dataDir } = getDataPaths();
  return path.join(dataDir, 'media', 'products');
}

function ensureProductMediaDir() {
  const dir = getProductMediaDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

export function deleteStoredProductImageFiles(productId) {
  const safeId = sanitizeProductIdForFilename(productId);
  if (!safeId) return;
  const dir = getProductMediaDir();
  if (!fs.existsSync(dir)) return;
  for (const ext of Object.keys(EXT_TO_MIME)) {
    const filePath = path.join(dir, `${safeId}.${ext}`);
    try {
      if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    } catch {
      // Best-effort cleanup
    }
  }
}

export function findStoredProductImageFile(productId) {
  const safeId = sanitizeProductIdForFilename(productId);
  if (!safeId) return null;
  const dir = getProductMediaDir();
  if (!fs.existsSync(dir)) return null;
  for (const ext of ['webp', 'jpg', 'jpeg', 'png']) {
    const filePath = path.join(dir, `${safeId}.${ext}`);
    if (fs.existsSync(filePath)) {
      return {
        filePath,
        mimeType: EXT_TO_MIME[ext] || 'image/jpeg',
      };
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

    const safeId = sanitizeProductIdForFilename(productId);
    const dir = ensureProductMediaDir();
    deleteStoredProductImageFiles(productId);
    const targetPath = path.join(dir, `${safeId}.${ext}`);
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
