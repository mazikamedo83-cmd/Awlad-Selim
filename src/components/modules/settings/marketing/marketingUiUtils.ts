import {
  MarketingBannerTargetType,
  MarketingDiscountType,
  MarketingOfferStatus,
  MarketingOfferType,
} from '../../../../types';
import { uploadMarketingMediaApi } from '../../../../services/api';
import { compressImageFileToDataUrl as compressGenericImageFile } from '../../../../utils/image';

export const OFFER_TYPE_META: Array<{
  value: MarketingOfferType;
  labelAr: string;
  labelEn: string;
  hintAr: string;
}> = [
  { value: 'single_product', labelAr: 'عرض على منتج واحد', labelEn: 'Single Product Offer', hintAr: 'سعر عرض أو خصم على صنف ووحدة محددة' },
  { value: 'group', labelAr: 'عرض على مجموعة كاملة', labelEn: 'Full Group Offer', hintAr: 'يطبق على كل أصناف المجموعة المختارة وفروعها' },
  { value: 'section', labelAr: 'عرض على قسم كامل', labelEn: 'Full Section Offer', hintAr: 'يطبق على قسم/فئة فرعية محددة وأصنافها' },
  { value: 'category', labelAr: 'عرض على تصنيف محدد', labelEn: 'Specific Category Offer', hintAr: 'يطبق على تصنيف أو قسم معين من المنتجات' },
  { value: 'selected_products', labelAr: 'عرض على منتجات مختارة', labelEn: 'Selected Products Offer', hintAr: 'قائمة أصناف مختارة يدوياً' },
  { value: 'quantity_deal', labelAr: 'عرض كمية (حد أدنى للطلب)', labelEn: 'Quantity Deal', hintAr: 'خصم يُفعّل عند طلب كمية تبدأ من حد أدنى' },
  { value: 'buy_x_get_y', labelAr: 'اشترِ كمية واحصل على كمية إضافية', labelEn: 'Buy X Get Y Deal', hintAr: 'عرض اشترِ كمية محددة واحصل على وحدات مجانية إضافية' },
  { value: 'time_limited', labelAr: 'عرض لفترة محددة', labelEn: 'Time-Limited Offer', hintAr: 'صالح بين تاريخ بداية ونهاية محددين' },
  { value: 'new_arrivals', labelAr: 'منتجات وصلت حديثاً', labelEn: 'New Arrivals', hintAr: 'إبراز الأصناف المضافة حديثاً للعملاء' },
  { value: 'flash_deal', labelAr: 'عرض فلاش / مؤقت سريع', labelEn: 'Flash Deal', hintAr: 'عرض ترويجي عاجل لفترة محدودة' },
  { value: 'image_banner', labelAr: 'بانر إعلاني ترويجي بدون خصم سعري', labelEn: 'Promotional Banner (No Discount)', hintAr: 'عرض بصري لترويج قسم أو حملة دون تعديل سعر' },
  { value: 'multi_product', labelAr: 'عرض مجمع لعدة منتجات', labelEn: 'Multi-Product Showcase', hintAr: 'تشكيلة منتجات بصورها وأسعارها داخل عرض واحد' },
];

export const DISCOUNT_TYPE_META: Array<{
  value: MarketingDiscountType;
  labelAr: string;
  labelEn: string;
}> = [
  { value: 'none', labelAr: 'ترويج بدون خصم سعري', labelEn: 'Promotional Only (No Price Discount)' },
  { value: 'percent', labelAr: 'خصم بنسبة مئوية (%)', labelEn: 'Percentage Discount (%)' },
  { value: 'fixed_amount', labelAr: 'خصم بمبلغ ثابت', labelEn: 'Fixed Amount Off' },
  { value: 'fixed_price', labelAr: 'سعر خاص للصنف', labelEn: 'Special Fixed Promo Price' },
  { value: 'buy_x_get_y', labelAr: 'اشترِ X واحصل على Y إضافية', labelEn: 'Buy X Get Y Free Units' },
];

export const OFFER_STATUS_META: Array<{
  value: MarketingOfferStatus;
  labelAr: string;
  labelEn: string;
  badgeClass: string;
}> = [
  { value: 'draft', labelAr: 'مسودة', labelEn: 'Draft', badgeClass: 'bg-slate-200 text-slate-700' },
  { value: 'scheduled', labelAr: 'مجدول', labelEn: 'Scheduled', badgeClass: 'bg-sky-100 text-sky-800' },
  { value: 'published', labelAr: 'منشور', labelEn: 'Published', badgeClass: 'bg-emerald-100 text-emerald-800' },
  { value: 'paused', labelAr: 'متوقف مؤقتاً', labelEn: 'Paused', badgeClass: 'bg-amber-100 text-amber-800' },
  { value: 'ended', labelAr: 'منتهي', labelEn: 'Ended', badgeClass: 'bg-red-100 text-red-700' },
];

export const BANNER_TARGET_OPTIONS: Array<{
  value: MarketingBannerTargetType;
  labelAr: string;
  labelEn: string;
}> = [
  { value: 'offer', labelAr: 'فتح عرض محدد', labelEn: 'Open Specific Offer' },
  { value: 'collection', labelAr: 'فتح مجموعة رئيسية', labelEn: 'Open Collection / Group' },
  { value: 'section', labelAr: 'فتح قسم فرعي', labelEn: 'Open Sub-Section' },
  { value: 'brand', labelAr: 'فتح شركة / علامة تجارية', labelEn: 'Open Brand / Company' },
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
  return compressGenericImageFile(file, maxDim, 0.85, 'image/webp');
}

export async function uploadMarketingDataUrl(
  dataUrl: string,
  scope: 'collection' | 'offer' | 'banner' | 'brand',
  entityId?: string
): Promise<string> {
  const res = await uploadMarketingMediaApi({ dataUrl, scope, entityId });
  return res.imageUrl;
}

export async function uploadCompressedMarketingFile(
  file: File,
  scope: 'collection' | 'offer' | 'banner' | 'brand',
  entityId?: string,
  maxDim = 1280
): Promise<string> {
  const dataUrl = await compressImageFileToDataUrl(file, maxDim);
  const res = await uploadMarketingMediaApi({ dataUrl, scope, entityId });
  return res.imageUrl;
}
