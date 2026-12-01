import { MarketingBannerTargetType, MarketingDiscountType, MarketingOfferType } from '../../../../types';
import { uploadMarketingMediaApi } from '../../../../services/api';
import { tr } from '../../../../i18n/translator';

export const OFFER_TYPE_META: Array<{
  value: MarketingOfferType;
  labelAr: string;
  labelEn: string;
  hintAr: string;
}> = [
  { value: 'single_product', labelAr: 'عرض على منتج واحد', labelEn: 'Single Product Offer', hintAr: 'سعر عرض أو خصم على صنف ووحدة محددة' },
  { value: 'group', labelAr: 'عرض على مجموعة كاملة', labelEn: 'Full Group Offer', hintAr: 'يطبق على كل أصناف المجموعة المختارة وفروعها' },
  { value: 'section', labelAr: 'عرض على قسم كامل', labelEn: 'Full Section Offer', hintAr: 'يطبق على قسم/فئة فرعية محددة وأصنافها' },
  { value: 'selected_products', labelAr: 'عرض على منتجات محددة', labelEn: 'Selected Products Offer', hintAr: 'قائمة أصناف مختارة يدوياً' },
  { value: 'time_limited', labelAr: 'عرض لفترة محددة', labelEn: 'Time-Limited Offer', hintAr: 'صالح بين تاريخ بداية ونهاية محددين' },
  { value: 'new_arrivals', labelAr: 'منتجات وصلت حديثاً', labelEn: 'New Arrivals', hintAr: 'إبراز الأصناف المضافة حديثاً للعملاء' },
  { value: 'flash_deal', labelAr: 'عرض فلاش / مؤقت سريع', labelEn: 'Flash Deal', hintAr: 'عرض ترويجي عاجل لفترة محدودة' },
  { value: 'image_banner', labelAr: 'بانر عرض مصور فقط', labelEn: 'Visual Banner Offer', hintAr: 'عرض بصري بـ صور متعددة دون تعديل سعر' },
  { value: 'multi_product', labelAr: 'عرض مجمع لعدة منتجات', labelEn: 'Multi-Product Showcase', hintAr: 'تشكيلة منتجات بصورها وأسعارها داخل عرض واحد' },
];

export const DISCOUNT_TYPE_META: Array<{
  value: MarketingDiscountType;
  labelAr: string;
  labelEn: string;
}> = [
  { value: 'none', labelAr: 'عرض ترويجي بدون خصم سعري', labelEn: 'Promotional Showcase Only (No Discount)' },
  { value: 'percent', labelAr: 'نسبة خصم مئوية (%)', labelEn: 'Percentage Discount (%)' },
  { value: 'fixed_amount', labelAr: 'خصم مبلغ ثابت', labelEn: 'Fixed Amount Off' },
  { value: 'fixed_price', labelAr: 'تحديد سعر عرض نهائي', labelEn: 'Fixed Promo Price' },
];

export const BANNER_TARGET_OPTIONS: Array<{
  value: MarketingBannerTargetType;
  labelAr: string;
  labelEn: string;
}> = [
  { value: 'offer', labelAr: 'فتح عرض محدد', labelEn: 'Open Specific Offer' },
  { value: 'collection', labelAr: 'فتح مجموعة رئيسية', labelEn: 'Open Collection / Group' },
  { value: 'section', labelAr: 'فتح قسم فرعي', labelEn: 'Open Sub-Section' },
  { value: 'product', labelAr: 'فتح منتج محدد', labelEn: 'Open Specific Product' },
  { value: 'offers', labelAr: 'شاشة كل العروض', labelEn: 'All Offers Screen' },
  { value: 'none', labelAr: 'عرض بصري فقط (بدون انتقال)', labelEn: 'Visual Only (No Link)' },
];

export function toDatetimeLocalValue(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export async function compressImageFileToDataUrl(file: File, maxDim = 1280): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(tr('تعذر قراءة ملف الصورة', 'Could not read image file')));
    reader.onload = () => {
      const src = String(reader.result || '');
      if (!src.startsWith('data:image/')) {
        resolve(src);
        return;
      }
      const img = new Image();
      img.onload = () => {
        try {
          const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          const w = Math.max(1, Math.round((img.width || maxDim) * scale));
          const h = Math.max(1, Math.round((img.height || maxDim) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            resolve(src);
            return;
          }
          ctx.drawImage(img, 0, 0, w, h);
          const webp = canvas.toDataURL('image/webp', 0.85);
          if (webp.startsWith('data:image/webp') || webp.startsWith('data:image/png')) {
            resolve(webp);
            return;
          }
          resolve(canvas.toDataURL('image/jpeg', 0.86));
        } catch {
          resolve(src);
        }
      };
      img.onerror = () => resolve(src);
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

export async function uploadCompressedMarketingFile(
  file: File,
  scope: 'collection' | 'offer' | 'banner',
  entityId?: string,
  maxDim = 1280
): Promise<string> {
  const dataUrl = await compressImageFileToDataUrl(file, maxDim);
  const res = await uploadMarketingMediaApi({ dataUrl, scope, entityId });
  return res.imageUrl;
}
