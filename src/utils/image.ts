import { tr } from '../i18n/translator';

const SUPPORTED_MIME_SET = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/webp']);

export function isSupportedImageFile(file: File | null | undefined): boolean {
  if (!file) return false;
  if (SUPPORTED_MIME_SET.has(file.type.toLowerCase())) return true;
  return /\.(jpe?g|png|webp)$/i.test(file.name || '');
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!isSupportedImageFile(file)) {
      reject(
        new Error(
          tr(
            'صيغة الصورة غير مدعومة. الصيغ المدعومة هي JPG و PNG و WebP فقط.',
            'Unsupported image format. Only JPG, PNG, and WebP are supported.'
          )
        )
      );
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(tr('تعذر قراءة ملف الصورة', 'Could not read image file')));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

export function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (/^https?:\/\//i.test(src) || src.startsWith('/')) {
      img.crossOrigin = 'anonymous';
    }
    img.onerror = () =>
      reject(new Error(tr('تعذر تحميل الصورة للمعالجة', 'Could not load image for processing')));
    img.onload = () => resolve(img);
    img.src = src;
  });
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const idx = dataUrl.indexOf('base64,');
  if (idx === -1) return dataUrl.length;
  const b64 = dataUrl.slice(idx + 7);
  return Math.round((b64.length * 3) / 4);
}

export function compressImageFileToDataUrl(
  file: File,
  maxDimension: number = 900,
  quality: number = 0.84,
  preferredFormat: 'image/webp' | 'image/jpeg' | 'image/png' = 'image/webp'
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!isSupportedImageFile(file)) {
      reject(
        new Error(
          tr(
            'صيغة الصورة غير مدعومة. الصيغ المدعومة هي JPG و PNG و WebP فقط.',
            'Unsupported image format. Only JPG, PNG, and WebP are supported.'
          )
        )
      );
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error(tr('تعذر قراءة ملف الصورة', 'Could not read image file')));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error(tr('تعذر معالجة الصورة المختارة', 'Could not process selected image')));
      img.onload = () => {
        const ratio = Math.min(1, maxDimension / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round(img.width * ratio));
        const height = Math.max(1, Math.round(img.height * ratio));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        if (preferredFormat === 'image/jpeg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, width, height);
        }
        ctx.drawImage(img, 0, 0, width, height);

        let encoded = canvas.toDataURL(preferredFormat, quality);
        if (!encoded.startsWith(`data:${preferredFormat}`)) {
          encoded = canvas.toDataURL('image/jpeg', quality);
        }
        resolve(encoded);
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export async function renderCroppedImageToDataUrl(params: {
  sourceUrl: string;
  zoom: number;
  offsetXPercent: number;
  offsetYPercent: number;
  rotationDeg: number;
  targetAspectRatio: number | null; // e.g. 1 for 1:1, 16/9 for banner, null for natural
  maxDimension?: number;
  quality?: number;
  format?: 'image/webp' | 'image/jpeg' | 'image/png';
}): Promise<string> {
  const {
    sourceUrl,
    zoom,
    offsetXPercent,
    offsetYPercent,
    rotationDeg,
    targetAspectRatio,
    maxDimension = 1000,
    quality = 0.86,
    format = 'image/webp',
  } = params;

  const img = await loadImageElement(sourceUrl);
  const rotatedRightAngle = Math.abs(rotationDeg % 180) === 90;
  const effW = rotatedRightAngle ? img.naturalHeight || img.height : img.naturalWidth || img.width;
  const effH = rotatedRightAngle ? img.naturalWidth || img.width : img.naturalHeight || img.height;

  const naturalAspect = effW / Math.max(1, effH);
  const aspect = targetAspectRatio && targetAspectRatio > 0 ? targetAspectRatio : naturalAspect;

  let outW: number;
  let outH: number;
  if (aspect >= 1) {
    outW = Math.min(maxDimension, Math.max(240, Math.round(Math.min(maxDimension, effW * 1.5))));
    outH = Math.max(120, Math.round(outW / aspect));
  } else {
    outH = Math.min(maxDimension, Math.max(240, Math.round(Math.min(maxDimension, effH * 1.5))));
    outW = Math.max(120, Math.round(outH * aspect));
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(tr('تعذر تهيئة أداة قص الصورة', 'Could not initialize image cropper canvas'));

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';

  if (format === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
  } else {
    ctx.clearRect(0, 0, outW, outH);
  }

  const coverScale = Math.max(outW / Math.max(1, effW), outH / Math.max(1, effH)) * Math.max(1, zoom);
  const shiftX = (offsetXPercent / 100) * outW * 0.5;
  const shiftY = (offsetYPercent / 100) * outH * 0.5;

  ctx.save();
  ctx.translate(outW / 2 + shiftX, outH / 2 + shiftY);
  ctx.rotate((rotationDeg * Math.PI) / 180);
  ctx.scale(coverScale, coverScale);
  ctx.drawImage(
    img,
    -(img.naturalWidth || img.width) / 2,
    -(img.naturalHeight || img.height) / 2
  );
  ctx.restore();

  let encoded = canvas.toDataURL(format, quality);
  if (!encoded.startsWith(`data:${format}`)) {
    encoded = canvas.toDataURL('image/jpeg', quality);
  }
  return encoded;
}
