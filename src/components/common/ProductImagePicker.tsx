import React, { useEffect, useRef, useState } from 'react';
import { Camera, Crop, Package, RefreshCw, Upload, Video, X } from 'lucide-react';
import { usePreferences } from '../../context/PreferencesContext';
import { hasCameraMediaSupport, isMobileAppPlatform } from '../../services/native';
import { compressImageFileToDataUrl, isSupportedImageFile } from '../../utils/image';

import { ResilientImage } from './ResilientImage';

export interface ProductImagePickerProps {
  value: string;
  previewSrc?: string;
  productName?: string;
  disabled?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  compact?: boolean;
  onChange: (dataUrl: string, clearFlag: boolean) => void;
  onRequestCrop?: (sourceUrl: string) => void;
  onError?: (message: string | null) => void;
}

export const ProductImagePicker: React.FC<ProductImagePickerProps> = ({
  value,
  previewSrc,
  productName,
  disabled = false,
  canEdit = true,
  canDelete = true,
  compact = false,
  onChange,
  onRequestCrop,
  onError,
}) => {
  const { t, dir } = usePreferences();
  const galleryInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCameraInputRef = useRef<HTMLInputElement | null>(null);

  const [isWebcamOpen, setIsWebcamOpen] = useState(false);
  const [webcamNotice, setWebcamNotice] = useState<string | null>(null);
  const [webcamLoading, setWebcamLoading] = useState(false);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopWebcamStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  };

  useEffect(() => {
    return () => {
      stopWebcamStream();
    };
  }, []);

  const handleFileSelected = async (file?: File | null) => {
    if (!file) return;
    onError?.(null);
    setWebcamNotice(null);
    if (!isSupportedImageFile(file)) {
      onError?.(
        t(
          'صيغة الصورة غير مدعومة. الصيغ المسموحة هي JPG و PNG و WebP فقط.',
          'Unsupported image format. Only JPG, PNG, and WebP are supported.'
        )
      );
      return;
    }
    try {
      const encoded = await compressImageFileToDataUrl(file, 680, 0.76, 'image/webp');
      onChange(encoded, false);
    } catch (err: any) {
      onError?.(err?.message ? t(err.message) : t('تعذر معالجة الصورة المختارة', 'Unable to process selected photo'));
    }
  };

  const openWebcamCapture = async (mode: 'environment' | 'user' = facingMode) => {
    if (disabled || !canEdit) return;
    onError?.(null);
    setWebcamNotice(null);

    // On Android native / Capacitor WebView or browsers lacking getUserMedia, use native capture="environment"
    if (isMobileAppPlatform() || !hasCameraMediaSupport()) {
      mobileCameraInputRef.current?.click();
      return;
    }

    stopWebcamStream();
    setIsWebcamOpen(true);
    setWebcamLoading(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: mode },
          width: { ideal: 1280 },
          height: { ideal: 960 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
    } catch (err: any) {
      stopWebcamStream();
      setIsWebcamOpen(false);
      const msg =
        err?.name === 'NotAllowedError'
          ? t('تم رفض إذن الكاميرا — يمكنك اختيار صورة من المعرض أو التخطي.', 'Camera permission denied — you can upload from gallery or skip.')
          : t('لا توجد كاميرا متصلة أو متاحة على هذا الجهاز — يمكنك رفع صورة أو حفظ الصنف بدون صورة.', 'No camera available on this device — upload an image or save without a photo.');
      setWebcamNotice(msg);
      // Offer file picker fallback gently without failing save
    } finally {
      setWebcamLoading(false);
    }
  };

  const captureWebcamFrame = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const maxDim = 680;
    const ratio = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const width = Math.max(1, Math.round(video.videoWidth * ratio));
    const height = Math.max(1, Math.round(video.videoHeight * ratio));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, 0, 0, width, height);

    let encoded = canvas.toDataURL('image/webp', 0.78);
    if (!encoded.startsWith('data:image/webp')) {
      encoded = canvas.toDataURL('image/jpeg', 0.8);
    }
    onChange(encoded, false);
    stopWebcamStream();
    setIsWebcamOpen(false);
  };

  const thumbSizeClass = compact ? 'w-14 h-14' : 'w-20 h-20';

  return (
    <div className="space-y-1.5" dir={dir}>
      <div className="flex items-center gap-2.5 flex-wrap">
        {value ? (
          <div className={`relative ${thumbSizeClass} rounded-lg border border-slate-300 dark:border-[#2A436E] overflow-hidden bg-white shrink-0`}>
            <ResilientImage
              rawUrl={previewSrc || value}
              alt={productName || t('صورة الصنف', 'Product Photo')}
              className="w-full h-full object-contain p-0.5"
              fallback={
                <div className="w-full h-full flex items-center justify-center text-slate-400">
                  <Package className="w-5 h-5" />
                </div>
              }
            />
            {canDelete && !disabled && (
              <button
                type="button"
                onClick={() => onChange('', true)}
                className="absolute top-0.5 end-0.5 w-5 h-5 rounded-full bg-red-600 hover:bg-red-700 text-white flex items-center justify-center shadow cursor-pointer"
                title={t('حذف الصورة', 'Remove photo')}
                aria-label={t('حذف الصورة', 'Remove photo')}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        ) : (
          <div className={`${thumbSizeClass} rounded-lg border border-dashed border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#10203D] flex flex-col items-center justify-center text-slate-400 shrink-0`}>
            <Package className="w-5 h-5" />
            <span className="text-[9px] font-bold mt-0.5">{t('بدون صورة', 'No Photo')}</span>
          </div>
        )}

        <input
          ref={galleryInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/*"
          className="hidden"
          onChange={(e) => {
            void handleFileSelected(e.target.files?.[0]);
            e.target.value = '';
          }}
        />
        <input
          ref={mobileCameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          onChange={(e) => {
            void handleFileSelected(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        {canEdit && !disabled && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => galleryInputRef.current?.click()}
              className="h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] hover:bg-[#EEF3FA] text-[#011E58] dark:text-[#85B8FF] text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{value ? t('تغيير الصورة', 'Replace') : t('رفع صورة', 'Upload')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                void openWebcamCapture(facingMode);
              }}
              className="h-8 px-2.5 rounded-md border border-slate-300 dark:border-[#2A436E] bg-white dark:bg-[#0E1C36] hover:bg-[#EEF3FA] text-[#003589] dark:text-[#85B8FF] text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              <span>{t('التقاط بالكاميرا', 'Camera')}</span>
            </button>

            {value && onRequestCrop && (
              <button
                type="button"
                onClick={() => onRequestCrop(value)}
                className="h-8 px-2.5 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Crop className="w-3.5 h-3.5" />
                <span>{t('قص', 'Crop')}</span>
              </button>
            )}
          </div>
        )}
      </div>

      {webcamNotice && (
        <div className="text-[11px] font-bold text-amber-800 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-700/40 rounded px-2 py-1 flex items-center justify-between gap-2">
          <span>{webcamNotice}</span>
          <button
            type="button"
            onClick={() => setWebcamNotice(null)}
            className="underline text-[10px] shrink-0 cursor-pointer"
          >
            {t('إخفاء', 'Dismiss')}
          </button>
        </div>
      )}

      {isWebcamOpen && (
        <div className="fixed inset-0 z-[120] bg-slate-950/70 flex items-center justify-center p-3" dir={dir}>
          <div className="w-full max-w-md rounded-xl bg-white dark:bg-[#0E1C36] border border-slate-200 dark:border-[#21375C] shadow-2xl overflow-hidden">
            <div className="px-3.5 py-2.5 bg-[#011E58] text-white flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-black">
                <Video className="w-4 h-4" />
                <span>{t('التقاط صورة الصنف بالكاميرا', 'Capture Product Photo')}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  stopWebcamStream();
                  setIsWebcamOpen(false);
                }}
                className="w-7 h-7 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 space-y-2.5">
              <div className="relative aspect-[4/3] bg-slate-900 rounded-lg overflow-hidden flex items-center justify-center">
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  className="w-full h-full object-contain"
                />
                {webcamLoading && (
                  <div className="absolute inset-0 bg-slate-900/80 text-white text-xs font-bold flex items-center justify-center">
                    {t('جاري تشغيل الكاميرا...', 'Starting camera...')}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const nextMode = facingMode === 'environment' ? 'user' : 'environment';
                    setFacingMode(nextMode);
                    void openWebcamCapture(nextMode);
                  }}
                  className="h-9 px-3 rounded-lg border border-slate-300 dark:border-[#2A436E] text-xs font-bold text-slate-700 dark:text-[#CBD9EE] flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>{t('تبديل الكاميرا', 'Switch')}</span>
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      stopWebcamStream();
                      setIsWebcamOpen(false);
                    }}
                    className="h-9 px-3 rounded-lg border border-slate-300 dark:border-[#2A436E] text-xs font-bold text-slate-700 dark:text-[#CBD9EE] cursor-pointer"
                  >
                    {t('إلغاء', 'Cancel')}
                  </button>
                  <button
                    type="button"
                    disabled={webcamLoading}
                    onClick={captureWebcamFrame}
                    className="h-9 px-4 rounded-lg bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>{t('التقاط الصورة', 'Capture Photo')}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
