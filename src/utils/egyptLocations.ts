export interface EgyptGovernorate {
  id: string;
  name: string;
  districts: string[];
  sourceId?: string | null;
  latitude?: number | null;
  longitude?: number | null;
}

export interface GeoGovernorate {
  id: string;
  code: string;
  name: string;
  sortOrder?: number;
  sourceId?: string;
  latitude?: number;
  longitude?: number;
}

export interface GeoCity {
  id: string;
  governorateId: string;
  name: string;
  displayName?: string;
  sourceId?: string;
  latitude?: number;
  longitude?: number;
}

export interface GeoNeighborhood {
  id: string;
  cityId: string;
  governorateId: string;
  name: string;
  isCustom?: boolean;
  hasAssignedRoute?: boolean;
  boundRouteId?: string | null;
  boundRouteName?: string | null;
  sourceId?: string;
  nameEn?: string;
  latitude?: number;
  longitude?: number;
  source?: string;

}

/**
 * Structured database of all 27 Egyptian governorates and their centers/districts/cities.
 * Completely independent from Sales Routes (خطوط السير).
 */
export const EGYPT_GOVERNORATES: EgyptGovernorate[] = [
  { id: 'cairo', name: 'القاهرة', districts: ['مدينة نصر', 'مصر الجديدة', 'المعادي', 'حلوان', 'شبرا', 'الزيتون', 'عين شمس', 'المطرية', 'السيدة زينب', 'المقطم', 'التجمع الخامس', 'مدينة بدر', 'مدينة الشروق', 'السلام', 'المرج', 'وسط البلد', 'العباسية', 'الوايلي', 'دار السلام', 'البساتين'] },
  { id: 'giza', name: 'الجيزة', districts: ['الدقي', 'المهندسين', 'العجوزة', 'الهرم', 'فيصل', 'العمرانية', 'بولاق الدكرور', 'إمبابة', 'الوراق', 'مدينة 6 أكتوبر', 'الشيخ زايد', 'حدائق أكتوبر', 'البدرشين', 'العياط', 'الصف', 'أطفيح', 'أوسيم', 'كرداسة', 'منشأة القناطر', 'الحوامدية'] },
  { id: 'alexandria', name: 'الإسكندرية', districts: ['سموحة', 'سيدي جابر', 'المنتزه', 'العجمي', 'محرم بك', 'المنشية', 'الرمل', 'سيدي بشر', 'ميامي', 'المعمورة', 'برج العرب', 'العامرية', 'الورديان', 'كرموز', 'باكوس', 'جليم', 'لوران', 'سبورتنج'] },
  { id: 'dakahlia', name: 'الدقهلية', districts: ['المنصورة', 'طلخا', 'ميت غمر', 'السنبلاوين', 'دكرنس', 'بلقاس', 'شربين', 'أجا', 'منية النصر', 'المطرية', 'المنزلة', 'بني عبيد', 'تمي الأمديد', 'الجمالية', 'ميت سلسيل', 'نبروه'] },
  { id: 'sharqia', name: 'الشرقية', districts: ['الزقازيق', 'العاشر من رمضان', 'بلبيس', 'منيا القمح', 'فاقوس', 'أبو كبير', 'أبو حماد', 'ههيا', 'الحسينية', 'ديرب نجم', 'كفر صقر', 'أولاد صقر', 'الإبراهيمية', 'مشتول السوق', 'القنايات', 'القرين'] },
  { id: 'qalyubia', name: 'القليوبية', districts: ['بنها', 'شبرا الخيمة', 'قليوب', 'القناطر الخيرية', 'الخانكة', 'طوخ', 'كفر شكر', 'شبين القناطر', 'مدينة العبور', 'الخصوص', 'قها'] },
  { id: 'gharbia', name: 'الغربية', districts: ['طنطا', 'المحلة الكبرى', 'كفر الزيات', 'زفتى', 'السنطة', 'قطور', 'بسيون', 'سمنود'] },
  { id: 'monufia', name: 'المنوفية', districts: ['شبين الكوم', 'مدينة السادات', 'منوف', 'أشمون', 'الباجور', 'قويسنا', 'بركة السبع', 'تلا', 'الشهداء', 'سرس الليان'] },
  { id: 'beheira', name: 'البحيرة', districts: ['دمنهور', 'كفر الدوار', 'رشيد', 'إدكو', 'أبو المطامير', 'أبو حمص', 'الدلنجات', 'المحمودية', 'الرحمانية', 'إيتاي البارود', 'حوش عيسى', 'شبراخيت', 'كوم حمادة', 'بدر', 'وادي النطرون'] },
  { id: 'kafr_el_sheikh', name: 'كفر الشيخ', districts: ['كفر الشيخ', 'دسوق', 'فوه', 'مطوبس', 'بلطيم', 'الحامول', 'بيلا', 'الرياض', 'سيدي سالم', 'قلين'] },
  { id: 'damietta', name: 'دمياط', districts: ['دمياط', 'دمياط الجديدة', 'رأس البر', 'فارسكور', 'الزرقا', 'كفر سعد', 'كفر البطيخ', 'عزبة البرج', 'ميت أبو غالب'] },
  { id: 'port_said', name: 'بورسعيد', districts: ['الشرق', 'العرب', 'المناخ', 'الضواحي', 'الزهور', 'بورفؤاد', 'الجنوب', 'غرب'] },
  { id: 'ismailia', name: 'الإسماعيلية', districts: ['الإسماعيلية', 'فايد', 'القنطرة شرق', 'القنطرة غرب', 'التل الكبير', 'أبو صوير', 'القصاصين'] },
  { id: 'suez', name: 'السويس', districts: ['السويس', 'الأربعين', 'عتاقة', 'فيصل', 'الجناين'] },
  { id: 'fayoum', name: 'الفيوم', districts: ['الفيوم', 'طامية', 'سنورس', 'إطسا', 'إبشواي', 'يوسف الصديق'] },
  { id: 'beni_suef', name: 'بني سويف', districts: ['بني سويف', 'الواسطى', 'ناصر', 'إهناسيا', 'ببا', 'سمسطا', 'الفشن', 'بني سويف الجديدة'] },
  { id: 'minya', name: 'المنيا', districts: ['المنيا', 'المنيا الجديدة', 'ملوي', 'سمالوط', 'بني مزار', 'مغاغة', 'العدوة', 'مطاي', 'أبو قرقاص', 'دير مواس'] },
  { id: 'asyut', name: 'أسيوط', districts: ['أسيوط', 'أسيوط الجديدة', 'ديروط', 'القوصية', 'أبنوب', 'منفلوط', 'أبو تيج', 'الغنايم', 'ساحل سليم', 'البداري', 'صدفا', 'الفتح'] },
  { id: 'sohag', name: 'سوهاج', districts: ['سوهاج', 'سوهاج الجديدة', 'أخميم', 'جرجا', 'طهطا', 'طما', 'المراغة', 'جهينة', 'ساقلتة', 'دار السلام', 'المنشاة', 'البلينا', 'العسيرات'] },
  { id: 'qena', name: 'قنا', districts: ['قنا', 'قنا الجديدة', 'نجع حمادي', 'دشنا', 'قوص', 'قفط', 'نقادة', 'فرشوط', 'أبو تشت', 'الوقف'] },
  { id: 'luxor', name: 'الأقصر', districts: ['الأقصر', 'طيبة الجديدة', 'البياضية', 'القرنة', 'أرمنت', 'إسنا', 'الزينية', 'الطود'] },
  { id: 'aswan', name: 'أسوان', districts: ['أسوان', 'أسوان الجديدة', 'دراو', 'كوم أمبو', 'نصر النوبة', 'إدفو', 'أبو سمبل'] },
  { id: 'red_sea', name: 'البحر الأحمر', districts: ['الغردقة', 'رأس غارب', 'سفاجا', 'القصير', 'مرسى علم', 'الشلاتين', 'حلايب'] },
  { id: 'new_valley', name: 'الوادي الجديد', districts: ['الخارجة', 'الداخلة', 'الفرافرة', 'باريس', 'بلاط'] },
  { id: 'matrouh', name: 'مطروح', districts: ['مرسى مطروح', 'العلمين', 'الحمام', 'الضبعة', 'النجيلة', 'سيدي براني', 'السلوم', 'سيوة'] },
  { id: 'north_sinai', name: 'شمال سيناء', districts: ['العريش', 'الشيخ زويد', 'رفح', 'بئر العبد', 'الحسنة', 'نخل'] },
  { id: 'south_sinai', name: 'جنوب سيناء', districts: ['الطور', 'شرم الشيخ', 'دهب', 'نويبع', 'طابا', 'سانت كاترين', 'أبو رديس', 'أبو زنيمة', 'رأس سدر'] },
];

export function getDistrictsForGovernorate(governorateName?: string): string[] {
  const clean = String(governorateName || '').trim();
  if (!clean) return [];
  const found = EGYPT_GOVERNORATES.find(
    (g) => g.name === clean || g.id === clean.toLowerCase() || `gov_${g.id}` === clean
  );
  return found ? found.districts : [];
}
