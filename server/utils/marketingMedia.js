import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getDataPaths } from '../config/dataPaths.js';
import { AppError } from './errors.js';

const MAX_MARKETING_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB max decoded image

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

export function getMarketingMediaDir() {
  const { dataDir } = getDataPaths();
  return path.join(dataDir, 'media', 'marketing');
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
function ensureMarketingMediaDir() {
  const dir = getMarketingMediaDir();
  assertSafeMediaDirectory(dir, 'UNSAFE_MARKETING_MEDIA_DIRECTORY', true);
  return dir;
}

export function resolveContainedMarketingFilePath(fileName) {
  const clean = String(fileName || '').trim();
  if (hasUnsafePathToken(clean) || path.basename(clean) !== clean) {
    throw new AppError(400, 'مسار ملف الصورة التسويقية غير آمن.', 'UNSAFE_MARKETING_IMAGE_PATH');
  }
  const dir = getMarketingMediaDir();
  assertSafeMediaDirectory(dir, 'UNSAFE_MARKETING_MEDIA_DIRECTORY');
  const resolvedDir = path.resolve(dir);
  const resolvedFile = path.resolve(resolvedDir, clean);
  if (!resolvedFile.startsWith(resolvedDir + path.sep)) {
    throw new AppError(400, 'مسار ملف الصورة خارج المجلد المسموح.', 'UNSAFE_MARKETING_IMAGE_PATH');
  }
  return resolvedFile;
}

export function getMarketingMimeForFilename(fileName) {
  const ext = path.extname(String(fileName || '')).replace(/^\./, '').toLowerCase();
  return EXT_TO_MIME[ext] || null;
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

function sanitizeScopeToken(raw) {
  const clean = String(raw || 'asset')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
  return clean.slice(0, 20) || 'asset';
}

/**
 * Resolves and persists an incoming marketing image URL / base64 data URL.
 * Base64 images are validated (PNG/JPG/WEBP magic bytes + <=5MB) and stored cleanly
 * on disk under AWLAD_DATA_DIR/media/marketing/, returning a lightweight canonical URL.
 */
export function resolveMarketingImageInput(rawInput, { scope = 'general', entityKey = '' } = {}) {
  if (rawInput === undefined) return undefined;
  if (rawInput === null) return '';
  const trimmed = String(rawInput).trim();
  if (!trimmed) return '';

  if (trimmed.startsWith('data:')) {
    const match = trimmed.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i);
    if (!match) {
      throw new AppError(
        400,
        'صيغة الصورة التسويقية غير مدعومة. الصيغ المسموحة هي PNG و JPG و WebP فقط.',
        'INVALID_MARKETING_IMAGE'
      );
    }
    const mime = match[1].toLowerCase();
    const ext = MIME_TO_EXT[mime];
    if (!ext) {
      throw new AppError(400, 'نوع الصورة غير مسموح به.', 'INVALID_MARKETING_IMAGE');
    }
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    if (!buffer || buffer.length === 0) {
      throw new AppError(400, 'ملف الصورة فارغ أو تالف.', 'EMPTY_MARKETING_IMAGE');
    }
    if (buffer.length > MAX_MARKETING_IMAGE_BYTES) {
      throw new AppError(
        413,
        'حجم الصورة يتجاوز الحد الأقصى المسموح (5 ميجابايت).',
        'MARKETING_IMAGE_TOO_LARGE'
      );
    }
    if (!validateImageMagicBytes(buffer, ext)) {
      throw new AppError(
        400,
        'محتوى ملف الصورة لا يطابق صيغة PNG أو JPG أو WebP السليمة.',
        'CORRUPT_MARKETING_IMAGE'
      );
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const hash16 = sha256.slice(0, 16);
    const ver10 = sha256.slice(0, 10);
    const safeScope = sanitizeScopeToken(scope);
    const safeEntity = entityKey ? sanitizeScopeToken(entityKey).slice(0, 16) : '';
    const fileName = safeEntity
      ? `mkt_${safeScope}_${safeEntity}_${hash16}.${ext}`
      : `mkt_${safeScope}_${hash16}.${ext}`;

    const dir = ensureMarketingMediaDir();
    const targetPath = resolveContainedMarketingFilePath(fileName);
    if (!fs.existsSync(targetPath)) {
      const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmpPath, buffer);
      fs.renameSync(tmpPath, targetPath);
    }

    return `/api/marketing/media/${encodeURIComponent(fileName)}?v=${ver10}`;
  }

  if (
    /^\/api\/marketing\/media\/[A-Za-z0-9_.-]+(\?v=[A-Za-z0-9_-]+)?$/i.test(trimmed) ||
    /^\/api\/products\/[^/]+\/image(\?.*)?$/i.test(trimmed) ||
    (/^\/[A-Za-z0-9_./-]+$/.test(trimmed) && !trimmed.includes('..') && !trimmed.startsWith('/product-images/'))
  ) {
    return trimmed;
  }

  if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
    return trimmed;
  }

  throw new AppError(
    400,
    'رابط أو بيانات الصورة غير صالحة أو غير آمنة (يُسمح بـ PNG/JPG/WEBP أو رابط HTTPS آمن فقط).',
    'INVALID_MARKETING_IMAGE'
  );
}

export function findStoredMarketingMediaFile(fileName) {
  try { assertSafeMediaDirectory(getMarketingMediaDir(), 'UNSAFE_MARKETING_MEDIA_DIRECTORY'); } catch { return null; }
  const mimeType = getMarketingMimeForFilename(fileName);
  if (!mimeType) return null;
  try {
    const filePath = resolveContainedMarketingFilePath(fileName);
    if (!fs.existsSync(filePath)) return null;
    const stat = fs.lstatSync(filePath);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;
    return {
      filePath,
      mimeType,
      sizeBytes: stat.size,
    };
  } catch {
    return null;
  }
}

export function deleteStoredMarketingMediaUrlIfUnused(imageUrl, allActiveUrls = []) {
  const clean = String(imageUrl || '').trim();
  const match = clean.match(/^\/api\/marketing\/media\/([^/?#]+)/i);
  if (!match) return;
  const fileName = decodeURIComponent(match[1]);
  const stillReferenced = allActiveUrls.some((u) => {
    const m = String(u || '').trim().match(/^\/api\/marketing\/media\/([^/?#]+)/i);
    return m && decodeURIComponent(m[1]) === fileName;
  });
  if (stillReferenced) return;
  try {
    const filePath = resolveContainedMarketingFilePath(fileName);
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // best-effort cleanup
  }
}


const MAX_MARKETING_BUNDLE_ITEMS = 500;
const MAX_MARKETING_BUNDLE_BYTES = 100 * 1024 * 1024;

function collectMarketingMediaUrls(state = {}) {
  const urls = [];
  for (const row of state.collections || state.marketingCollections || []) if (row?.imageUrl) urls.push(row.imageUrl);
  for (const row of state.brands || state.marketingBrands || []) if (row?.logoUrl) urls.push(row.logoUrl);
  for (const row of state.banners || state.marketingBanners || []) if (row?.imageUrl) urls.push(row.imageUrl);
  const offers = state.offers || state.marketingOffers || [];
  const images = state.marketingOfferImages || [];
  for (const offer of offers) {
    for (const img of offer?.images || []) if (img?.imageUrl) urls.push(img.imageUrl);
  }
  for (const img of images) if (img?.imageUrl) urls.push(img.imageUrl);
  return [...new Set(urls.map((v) => String(v || '').trim()).filter(Boolean))];
}

function marketingFileNameFromUrl(rawUrl) {
  const match = String(rawUrl || '').match(/^\/api\/marketing\/media\/([^/?#]+)/i);
  if (!match) return '';
  try { return decodeURIComponent(match[1]); } catch { return ''; }
}

export function exportMarketingMediaBundle(marketingState = {}) {
  const items = [];
  const missingImages = [];
  let totalBytes = 0;
  const names = new Set();
  for (const url of collectMarketingMediaUrls(marketingState)) {
    const fileName = marketingFileNameFromUrl(url);
    if (!fileName) continue; // External HTTPS and non-managed references remain untouched.
    if (names.has(fileName)) continue;
    names.add(fileName);
    const found = findStoredMarketingMediaFile(fileName);
    if (!found) { missingImages.push({ fileName }); continue; }
    try {
      const buffer = fs.readFileSync(found.filePath);
      const ext = path.extname(fileName).slice(1).toLowerCase();
      if (!buffer.length || buffer.length > MAX_MARKETING_IMAGE_BYTES || !validateImageMagicBytes(buffer, ext)) {
        missingImages.push({ fileName, reason: 'corrupt_file' });
        continue;
      }
      const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
      totalBytes += buffer.length;
      items.push({ fileName, ext, mimeType: found.mimeType, sizeBytes: buffer.length, sha256, base64: buffer.toString('base64') });
    } catch {
      missingImages.push({ fileName, reason: 'read_failed' });
    }
  }
  return { schemaVersion: 1, exportedAt: new Date().toISOString(), itemCount: items.length, totalBytes, missingImages, items };
}

export function restoreMarketingMediaBundle(bundle) {
  const report = { compatibleLegacyBackup: !bundle || !Array.isArray(bundle.items), restoredCount: 0, preservedExistingCount: 0, rejectedCorruptCount: 0, rejectedUnsafePathCount: 0, totalBytes: 0, warnings: [] };
  if (!bundle || !Array.isArray(bundle.items)) return report;
  if (bundle.items.length > MAX_MARKETING_BUNDLE_ITEMS) {
    report.rejectedCorruptCount += bundle.items.length;
    report.warnings.push('تم رفض حزمة صور التسويق لتجاوز عدد الملفات المسموح.');
    return report;
  }
  const dir = ensureMarketingMediaDir();
  for (const item of bundle.items) {
    const fileName = String(item?.fileName || '');
    if (!fileName || hasUnsafePathToken(fileName) || path.basename(fileName) !== fileName || !/^mkt_[a-z0-9_-]+\.[a-z0-9]+$/i.test(fileName)) {
      report.rejectedUnsafePathCount++;
      continue;
    }
    const ext = path.extname(fileName).slice(1).toLowerCase();
    const normalizedExt = ext === 'jpeg' ? 'jpg' : ext;
    const raw = String(item?.base64 || '').replace(/\s+/g, '');
    if (!['jpg', 'png', 'webp'].includes(normalizedExt) || raw.length > Math.ceil(MAX_MARKETING_IMAGE_BYTES * 4 / 3) + 8) {
      report.rejectedCorruptCount++;
      continue;
    }
    const buffer = Buffer.from(raw, 'base64');
    const digest = crypto.createHash('sha256').update(buffer).digest('hex');
    if (!buffer.length || buffer.length > MAX_MARKETING_IMAGE_BYTES || !validateImageMagicBytes(buffer, normalizedExt) ||
        Number(item.sizeBytes) !== buffer.length || !/^[a-f0-9]{64}$/i.test(String(item.sha256 || '')) ||
        digest !== String(item.sha256).toLowerCase()) {
      report.rejectedCorruptCount++;
      continue;
    }
    if (report.totalBytes + buffer.length > MAX_MARKETING_BUNDLE_BYTES) {
      report.rejectedCorruptCount++;
      report.warnings.push('تم إيقاف استعادة الصور عند بلوغ الحد الإجمالي المسموح.');
      break;
    }
    let target;
    try { target = resolveContainedMarketingFilePath(fileName); } catch { report.rejectedUnsafePathCount++; continue; }
    try {
      if (fs.existsSync(target)) {
        const st = fs.lstatSync(target);
        if (!st.isFile() || st.isSymbolicLink()) { report.rejectedUnsafePathCount++; continue; }
        const current = fs.readFileSync(target);
        if (crypto.createHash('sha256').update(current).digest('hex') === digest) {
          report.preservedExistingCount++;
          report.totalBytes += buffer.length;
          continue;
        }
        report.warnings.push(`تم الحفاظ على ملف موجود مختلف ولم تتم الكتابة فوقه: ${fileName}`);
        report.rejectedCorruptCount++;
        continue;
      }
      const temp = path.join(dir, `.restore-${crypto.randomUUID()}.tmp`);
      fs.writeFileSync(temp, buffer, { flag: 'wx', mode: 0o600 });
      fs.renameSync(temp, target);
      report.restoredCount++;
      report.totalBytes += buffer.length;
    } catch {
      report.rejectedCorruptCount++;
    }
  }
  return report;
}
