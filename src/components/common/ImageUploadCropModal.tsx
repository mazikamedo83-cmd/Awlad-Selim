import React, { useEffect, useRef, useState } from 'react';
import { RotateCw, ZoomIn, ZoomOut, Upload, Check, Crop, Maximize2 } from 'lucide-react';
import { Modal } from './Modal';
import { usePreferences } from '../../context/PreferencesContext';
import {
  estimateDataUrlBytes,
  isSupportedImageFile,
  readFileAsDataUrl,
  renderCroppedImageToDataUrl,
} from '../../utils/image';

export type CropAspectPreset = '1:1' | '16:9' | '4:3' | 'free';

interface ImageUploadCropModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (dataUrl: string) => void;
  initialImageUrl?: string | null;
  defaultAspect?: CropAspectPreset;
  defaultMaxDimension?: number;
  title?: string;
}

const ASPECT_MAP: Record<CropAspectPreset, number | null> = {
  '1:1': 1,
  '16:9': 16 / 9,
  '4:3': 4 / 3,
  free: null,
};

export const ImageUploadCropModal: React.FC<ImageUploadCropModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  initialImageUrl = null,
  defaultAspect = '1:1',
  defaultMaxDimension = 1000,
  title,
}) => {
  const { t } = usePreferences();
  const [sourceUrl, setSourceUrl] = useState<string>('');
  const [aspectPreset, setAspectPreset] = useState<CropAspectPreset>(defaultAspect);
  const [zoom, setZoom] = useState<number>(1);
  const [offsetX, setOffsetX] = useState<number>(0);
  const [offsetY, setOffsetY] = useState<number>(0);
  const [rotationDeg, setRotationDeg] = useState<number>(0);
  const [maxDimension, setMaxDimension] = useState<number>(defaultMaxDimension);
  const [format, setFormat] = useState<'image/webp' | 'image/jpeg' | 'image/png'>('image/webp');
  const [quality, setQuality] = useState<number>(0.86);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [estimatedKb, setEstimatedKb] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const panStartRef = useRef<{ clientX: number; clientY: number; startX: number; startY: number } | null>(null);
  const previewBoxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSourceUrl(String(initialImageUrl || ''));
    setAspectPreset(defaultAspect);
    setZoom(1);
    setOffsetX(0);
    setOffsetY(0);
    setRotationDeg(0);
    setMaxDimension(defaultMaxDimension);
    setErrorMsg(null);
    setEstimatedKb(null);
  }, [isOpen, initialImageUrl, defaultAspect, defaultMaxDimension]);

  const handleLoadFile = async (file: File) => {
    setErrorMsg(null);
    if (!isSupportedImageFile(file)) {
      setErrorMsg(t('صيغة الصورة غير مدعومة. يرجى اختيار ملف JPG أو PNG أو WebP.'));
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      setSourceUrl(dataUrl);
      setZoom(1);
      setOffsetX(0);
      setOffsetY(0);
      setRotationDeg(0);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('تعذر قراءة الصورة'));
    }
  };

  useEffect(() => {
    if (!isOpen || !sourceUrl) {
      setEstimatedKb(null);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      renderCroppedImageToDataUrl({
        sourceUrl,
        zoom,
        offsetXPercent: offsetX,
        offsetYPercent: offsetY,
        rotationDeg,
        targetAspectRatio: ASPECT_MAP[aspectPreset],
        maxDimension,
        quality,
        format,
      })
        .then((out) => {
          if (!cancelled) {
            setEstimatedKb(Math.max(1, Math.round(estimateDataUrlBytes(out) / 1024)));
          }
        })
        .catch(() => {
          if (!cancelled) setEstimatedKb(null);
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [isOpen, sourceUrl, zoom, offsetX, offsetY, rotationDeg, aspectPreset, maxDimension, quality, format]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!sourceUrl) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsPanning(true);
    panStartRef.current = {
      clientX: e.clientX,
      clientY: e.clientY,
      startX: offsetX,
      startY: offsetY,
    };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPanning || !panStartRef.current || !previewBoxRef.current) return;
    const rect = previewBoxRef.current.getBoundingClientRect();
    const dx = ((e.clientX - panStartRef.current.clientX) / Math.max(1, rect.width)) * 200;
    const dy = ((e.clientY - panStartRef.current.clientY) / Math.max(1, rect.height)) * 200;
    setOffsetX(Math.max(-100, Math.min(100, panStartRef.current.startX + dx)));
    setOffsetY(Math.max(-100, Math.min(100, panStartRef.current.startY + dy)));
  };

  const handlePointerUp = () => {
    setIsPanning(false);
    panStartRef.current = null;
  };

  const handleConfirmApply = async () => {
    if (!sourceUrl) return;
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const rendered = await renderCroppedImageToDataUrl({
        sourceUrl,
        zoom,
        offsetXPercent: offsetX,
        offsetYPercent: offsetY,
        rotationDeg,
        targetAspectRatio: ASPECT_MAP[aspectPreset],
        maxDimension,
        quality,
        format,
      });
      onConfirm(rendered);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : t('تعذر معالجة الصورة وحفظها'));
    } finally {
      setIsProcessing(false);
    }
  };

  const previewAspectStyle: React.CSSProperties =
    aspectPreset === '1:1'
      ? { aspectRatio: '1 / 1' }
      : aspectPreset === '16:9'
      ? { aspectRatio: '16 / 9' }
      : aspectPreset === '4:3'
      ? { aspectRatio: '4 / 3' }
      : { aspectRatio: '4 / 3' };

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={title || t('قص وضبط الصورة قبل الحفظ')}
      subtitle={t('اسحب الصورة لضبط موضعها، أو اختر الأبعاد والضغط المناسب (JPG / PNG / WebP)')}
      maxWidth="2xl"
    >
      <div className="space-y-3">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) handleLoadFile(f);
            e.target.value = '';
          }}
        />

        {errorMsg && (
          <div className="p-2 rounded-lg bg-red-50 dark:bg-red-500/15 border border-red-200 dark:border-red-500/30 text-xs font-bold text-red-700 dark:text-red-300">
            {errorMsg}
          </div>
        )}

        {/* Drag-and-drop & Interactive Crop Frame */}
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDraggingOver(true);
          }}
          onDragLeave={() => setIsDraggingOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDraggingOver(false);
            const dropped = e.dataTransfer.files?.[0];
            if (dropped) handleLoadFile(dropped);
          }}
          className={`rounded-xl border-2 border-dashed p-3 transition-colors ${
            isDraggingOver
              ? 'border-[#003589] bg-blue-50/70 dark:bg-[#132952]'
              : 'border-slate-300 dark:border-[#2A436E] bg-slate-50 dark:bg-[#0B172C]'
          }`}
        >
          {!sourceUrl ? (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full py-10 flex flex-col items-center justify-center gap-2 text-slate-600 dark:text-[#A9BCD9] cursor-pointer"
            >
              <Upload className="w-8 h-8 text-[#003589] dark:text-[#7EB2FF]" />
              <span className="text-xs font-black">{t('اسحب وأفلت الصورة هنا أو اضغط للاختيار')}</span>
              <span className="text-[11px] text-slate-400">JPG / PNG / WebP</span>
            </button>
          ) : (
            <div className="flex flex-col items-center gap-2">
              <div
                ref={previewBoxRef}
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                style={previewAspectStyle}
                className={`relative w-full max-w-[380px] max-h-[280px] rounded-lg overflow-hidden bg-slate-900 border-2 border-[#003589] select-none touch-none ${
                  isPanning ? 'cursor-grabbing' : 'cursor-grab'
                }`}
              >
                <img
                  src={sourceUrl}
                  alt={t('معاينة القص')}
                  draggable={false}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover pointer-events-none select-none"
                  style={{
                    transform: `translate(${offsetX * 0.5}%, ${offsetY * 0.5}%) scale(${zoom}) rotate(${rotationDeg}deg)`,
                    transformOrigin: 'center center',
                  }}
                />
                {/* Subtle rule-of-thirds crop guides */}
                <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3 opacity-35">
                  {Array.from({ length: 9 }).map((_, idx) => (
                    <div key={idx} className="border border-white/40" />
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-500 dark:text-[#9BB0D1]">
                <span>{t('اسحب داخل الإطار لتغيير موضع القص')}</span>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-2 py-0.5 rounded bg-white dark:bg-[#132544] border border-slate-200 dark:border-[#2A436E] font-bold text-[#003589] dark:text-[#85B8FF] hover:bg-blue-50 cursor-pointer"
                >
                  {t('اختيار صورة أخرى')}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 bg-white dark:bg-[#10203D] border border-slate-200 dark:border-[#21375C] rounded-lg p-2.5 text-xs">
          <div>
            <label className="flex items-center gap-1 font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
              <Crop className="w-3.5 h-3.5 text-[#003589]" />
              {t('أبعاد القص')}
            </label>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  { id: '1:1', label: '1:1' },
                  { id: '16:9', label: '16:9' },
                  { id: '4:3', label: '4:3' },
                  { id: 'free', label: t('حر') },
                ] as const
              ).map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => setAspectPreset(preset.id)}
                  className={`py-1 rounded font-bold border text-[11px] cursor-pointer ${
                    aspectPreset === preset.id
                      ? 'bg-[#003589] text-white border-[#003589]'
                      : 'bg-slate-50 dark:bg-[#0B172C] text-slate-700 dark:text-[#CBD9EE] border-slate-200 dark:border-[#2A436E]'
                  }`}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="flex items-center justify-between font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
              <span className="flex items-center gap-1">
                <ZoomIn className="w-3.5 h-3.5 text-[#003589]" />
                {t('التكبير')} ({zoom.toFixed(2)}x)
              </span>
              <button
                type="button"
                onClick={() => setRotationDeg((r) => (r + 90) % 360)}
                className="flex items-center gap-1 text-[11px] px-2 py-0.5 rounded bg-slate-100 dark:bg-[#132544] hover:bg-slate-200 font-bold cursor-pointer"
              >
                <RotateCw className="w-3 h-3" />
                {t('تدوير 90°')}
              </button>
            </label>
            <div className="flex items-center gap-2">
              <ZoomOut className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              <input
                type="range"
                min={1}
                max={3}
                step={0.05}
                value={zoom}
                onChange={(e) => setZoom(Number(e.target.value))}
                className="w-full accent-[#003589]"
              />
              <ZoomIn className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </div>
          </div>

          <div>
            <label className="flex items-center gap-1 font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
              <Maximize2 className="w-3.5 h-3.5 text-[#003589]" />
              {t('الدقة القصوى وضغط الحجم')}
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={maxDimension}
                onChange={(e) => setMaxDimension(Number(e.target.value))}
                className="border border-slate-300 dark:border-[#2A436E] rounded px-2 py-1 text-xs font-bold bg-white dark:bg-[#0B172C]"
              >
                <option value={800}>800px ({t('خفيف')})</option>
                <option value={1000}>1000px ({t('متوازن')})</option>
                <option value={1400}>1400px ({t('عالي الدقة')})</option>
              </select>
              <select
                value={format}
                onChange={(e) => setFormat(e.target.value as 'image/webp' | 'image/jpeg' | 'image/png')}
                className="border border-slate-300 dark:border-[#2A436E] rounded px-2 py-1 text-xs font-bold bg-white dark:bg-[#0B172C]"
              >
                <option value="image/webp">WebP ({t('أصغر حجم')})</option>
                <option value="image/jpeg">JPG ({t('متوافق')})</option>
                <option value="image/png">PNG ({t('جودة عالية وشفافية')})</option>
              </select>
            </div>
          </div>

          <div>
            <label className="flex items-center justify-between font-bold text-slate-700 dark:text-[#CBD9EE] mb-1">
              <span>{t('جودة الضغط')} ({Math.round(quality * 100)}%)</span>
              {estimatedKb !== null && (
                <span className="text-[11px] font-black text-emerald-700 dark:text-emerald-300 tabular-nums">
                  ~{estimatedKb} KB
                </span>
              )}
            </label>
            <input
              type="range"
              min={0.65}
              max={0.95}
              step={0.03}
              value={quality}
              onChange={(e) => setQuality(Number(e.target.value))}
              className="w-full accent-[#003589]"
            />
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-[#21375C]">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 rounded-md bg-slate-100 dark:bg-[#132544] text-slate-700 dark:text-[#DCE6F5] text-xs font-bold cursor-pointer"
          >
            {t('إلغاء')}
          </button>
          <button
            type="button"
            disabled={!sourceUrl || isProcessing}
            onClick={handleConfirmApply}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-[#003589] hover:bg-[#011E58] text-white text-xs font-black disabled:opacity-50 cursor-pointer"
          >
            <Check className="w-3.5 h-3.5" />
            {isProcessing ? t('جاري الضغط والحفظ...') : t('اعتماد الصورة المقصوصة')}
          </button>
        </div>
      </div>
    </Modal>
  );
};
