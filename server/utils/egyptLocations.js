import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ADMIN_DIVISIONS = require('./egyptAdministrativeDivisions.json');

/**
 * Structured database of all 27 Egyptian governorates, their cities/centers,
 * and neighborhoods with stable deterministic IDs.
 * Completely independent from Sales Routes (خطوط السير).
 */

function slugifyGeoPart(raw) {
  const s = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '_')
    .replace(/[^\p{L}\p{N}_-]+/gu, '');
  return s || 'x';
}

function stableGeoId(prefix, ...parts) {
  return `${prefix}_${parts.map(slugifyGeoPart).join('_')}`.slice(0, 64);
}

/**
 * Curated legacy neighborhood names retained for compatibility with existing IDs.
 * The full attributed shiyakha catalog is appended from the source dataset below;
 * administrators can still add locally verified custom neighborhoods.
 */
const CITY_NEIGHBORHOODS_SEED = {
  'الشرقية::قسم اول الزقازيق': [
    // Locally used areas listed for Zagazig First District in the governorate's
    // published district classifications. These are selectable route areas;
    // no centroid is fabricated for street/neighborhood labels without source coordinates.
    'القومية',
    'حي الزهور',
    'الزهور',
    'فلل الجامعة',
    'المستشارين',
    'الغشام شرق',
    'الغشام غرب',
    'تقسيم المعلمين',
    'تقسيم الإدارة المحلية بالزند',
    'المساكن التعاونية',
    'شارع سعد زغلول',
    'شارع الجلاء',
    'شارع طلعت حرب',
    'الصاغة',
    'شارع طلبة عويضة',
    'طريق الرملية',
    'شارع العشرين',
    'حي السلام',
  ],
  'الشرقية::قسم ثان الزقازيق': [
    // Local street/area labels documented within Zagazig Second District.
    // They remain non-coordinate-backed and therefore require manual selection.
    'شارع وادي النيل',
    'وادي النيل',
    'شارع فاروق',
    'شارع ترعة المسلمية',
    'شارع عز الدين حافظ',
    'شارع المعهد الديني',
    'طريق موقف المنصورة',
    'شارع التجنيد',
    'تقسيم الحناوي',
  ],
  'الشرقية::الزقازيق': [
    // Main neighborhoods and locally used area names across both city districts.
    'القومية',
    'الغشام',
    'الغشام شرق',
    'الغشام غرب',
    'فلل الجامعة',
    'المنتزه',
    'النحال',
    'النحال أول',
    'النحال ثان',
    'النظام',
    'شارع فاروق',
    'وادي النيل',
    'كفر الزقازيق البحري',
    'كفر الزقازيق بحري',
    'حي أول الزقازيق',
    'حي ثان الزقازيق',
    'منشية أباظة',
    'الحسينية',
    'السلام',
    'حي السلام',
    'المساكن الشعبية',
    'كفر محمد حسين',
    'الزراعة',
    'الأشراف',
    'توحيد',
    'الصيادين',
    'حي الزهور',
    'الزهور',
    'الأحرار',
    'طريق الأحرار',
    'العصلوجي',
    'كفر الحمام',
    'عزبة الجمباز',
    'المنشية الجديدة',
    'الجمباز',
    'المعلمين',
    'المستشارين',
    'حي المهندسين',
    'حي مبارك الداخلي',
    'عبد اللطيف حسانين',
    'بنايوس القديمة',
    'بنايوس',
    'الجميزة',
    'منشية مبارك',
    'الكونت شديد',
    'شيبة البلد',
    'ناحية مدارس الشريف',
    'طريق هرية الجديد',
    'النكارية',
    'كفر العزيز',
    'كفر الحصر',
    'الحريري',
    'تقسيم المهندسين',
    'تقسيم أبو جاب الله',
    'تقسيم الحرية',
    'عمارات بنك الإسكان والتعمير',
    'حسن صالح',
    'يوسف بك',
    'الحكماء',
    'تقسيم عاشور',
    'أبو طرطور',
    'الإشارة',
    'شارع طلبة عويضة',
    'شارع المحافظة',
    'شارع عبد العزيز علي',
    'شارع البحر',
    'شارع طلعت حرب',
    'شارع الجلاء',
    'شارع الجناين',
    'شارع الجامعة',
    'شارع المدير',
    'شارع سعد زغلول',
    'شارع الحسينية',
    'طريق الغار',
  ],
  'الشرقية::العاشر من رمضان': [
    'المجاورة الأولى',
    'المجاورة الثانية',
    'الأردنية',
    'الحي الثاني عشر',
    'الحي السادس عشر',
    'منطقة المصانع',
  ],
  'الشرقية::بلبيس': ['وسط المدينة', 'غيتة', 'البلاشون', 'ميت ربيعة', 'أولاد سيف'],
  'الشرقية::منيا القمح': ['وسط المدينة', 'التلين', 'السعديين', 'شبرا السلام', 'سنهوا'],
  'الشرقية::فاقوس': ['وسط المدينة', 'المنشية الجديدة', 'سعدون', 'أبو شلبي', 'الديدامون'],
  'القاهرة::مدينة نصر': ['الحي السابع', 'الحي الثامن', 'الحي العاشر', 'عباس العقاد', 'مكرم عبيد', 'زهراء مدينة نصر', 'رابعة العدوية'],
  'القاهرة::مصر الجديدة': ['روكسي', 'الكوربة', 'الميرغني', 'ألماظة', 'أرض الجولف', 'النزهة الجديدة'],
  'القاهرة::المعادي': ['دجلة', 'المعادي الجديدة', 'زهراء المعادي', 'حدائق المعادي', 'ثكنات المعادي'],
  'القاهرة::التجمع الخامس': ['حي النرجس', 'حي الياسمين', 'شارع التسعين', 'الأندلس', 'اللوتس', 'الشويفات'],
  'القاهرة::حلوان': ['وسط حلوان', 'وادي حوف', 'حدائق حلوان', 'المعصرة', 'مدينة 15 مايو'],
  'القاهرة::شبرا': ['روض الفرج', 'شبرا مصر', 'الساحل', 'الخلفاوي', 'مسرة'],
  'الجيزة::الدقي': ['المساحة', 'ميدان الدقي', 'شارع التحرير', 'نادي الصيد', 'مصدق'],
  'الجيزة::المهندسين': ['جامعة الدول العربية', 'أرض اللواء', 'ميدان لبنان', 'البصراوي', 'أحمد عرابي'],
  'الجيزة::الهرم': ['المريوطية', 'الطالبية', 'مشعل', 'الرماية', 'اللبيني'],
  'الجيزة::فيصل': ['الطوابق', 'المطبعة', 'العشرين', 'التعاون', 'المريوطية فيصل'],
  'الجيزة::مدينة 6 أكتوبر': ['الحي الأول', 'الحي الثاني', 'الحي السابع', 'الحي الحادي عشر', 'الحصري', 'المنطقة الصناعية'],
  'الجيزة::الشيخ زايد': ['الحي الأول', 'الحي الثامن', 'الحي الثالث عشر', 'الحي السادس عشر', 'المحور المركزي'],
  'الإسكندرية::سموحة': ['ميدان فيكتور عمانويل', 'الزهران', 'فوزي معاذ', 'سموحة الجديدة'],
  'الإسكندرية::المنتزه': ['المندرة', 'العصافرة', 'سيدي بشر بحري', 'أبو قير', 'المعمورة البلد'],
  'الإسكندرية::العجمي': ['الهانوفيل', 'البيطاش', 'أبو يوسف', 'الكيلو 21', 'الورديان'],
  'الدقهلية::المنصورة': ['توريل', 'حي الجامعة', 'المشاية السفلية', 'جديلة', 'سندوب', 'العباسي', 'الدراسات', 'قناة السويس'],
  'الدقهلية::طلخا': ['وسط طلخا', 'تقسيم المعلمين', 'بطرة', 'ديسط'],
  'الغربية::طنطا': ['الاستاد', 'حي أول طنطا', 'حي ثان طنطا', 'سيجر', 'سبرباي', 'الجلاد', 'المعرض'],
  'الغربية::المحلة الكبرى': ['الشون', 'المشحمة', 'منشية البكري', 'السبع بنات', 'الجمهورية'],
  'القليوبية::بنها': ['الأهرام', 'المنشية', 'أتريب', 'كفر الجزار', 'الفلل'],
  'القليوبية::شبرا الخيمة': ['بهتيم', 'مسطرد', 'بيجام', 'أم بيومي', 'المؤسسة'],
  'المنوفية::شبين الكوم': ['البر الشرقي', 'الحي القبلي', 'الحي البحري', 'المصيلحة', 'كفر المصيلحة'],
  'البحيرة::دمنهور': ['شبرا دمنهور', 'أبو الريش', 'المساكن', 'سيدي عمر', 'عبد السلام الشاذلي'],
  'الإسماعيلية::الإسماعيلية': ['الشيخ زايد', 'حي السلام', 'حي ثالث', 'السلطان حسين', 'أبو عطوة'],
  'بورسعيد::الشرق': ['وسط البلد', 'طرح البحر', 'المعمورة'],
  'السويس::الأربعين': ['الأربعين', 'الغريب', 'المثلث', 'كفر أحمد عبده'],
  'الفيوم::الفيوم': ['المسلة', 'الشيخ حسن', 'كيمان فارس', 'دلة', 'الصوفي'],
  'المنيا::المنيا': ['أرض سلطان', 'طه حسين', 'شلبى', 'الحسيني', 'العدوة'],
  'أسيوط::أسيوط': ['الزهراء', 'الوليدية', 'الأربعين', 'الجمهورية', 'الشركة'],
  'سوهاج::سوهاج': ['حي شرق', 'حي غرب', 'الشهيد', 'مدينة ناصر', 'أسيوط البحري'],
};

const DEFAULT_CITY_NEIGHBORHOODS = []; // Never present generic, potentially false neighborhoods as real locations.

const LEGACY_EGYPT_GOVERNORATES = [
  {
    id: 'cairo',
    name: 'القاهرة',
    districts: ['مدينة نصر', 'مصر الجديدة', 'المعادي', 'حلوان', 'شبرا', 'الزيتون', 'عين شمس', 'المطرية', 'السيدة زينب', 'المقطم', 'التجمع الخامس', 'مدينة بدر', 'مدينة الشروق', 'السلام', 'المرج', 'وسط البلد', 'العباسية', 'الوايلي', 'دار السلام', 'البساتين'],
  },
  {
    id: 'giza',
    name: 'الجيزة',
    districts: ['الدقي', 'المهندسين', 'العجوزة', 'الهرم', 'فيصل', 'العمرانية', 'بولاق الدكرور', 'إمبابة', 'الوراق', 'مدينة 6 أكتوبر', 'الشيخ زايد', 'حدائق أكتوبر', 'البدرشين', 'العياط', 'الصف', 'أطفيح', 'أوسيم', 'كرداسة', 'منشأة القناطر', 'الحوامدية'],
  },
  {
    id: 'alexandria',
    name: 'الإسكندرية',
    districts: ['سموحة', 'سيدي جابر', 'المنتزه', 'العجمي', 'محرم بك', 'المنشية', 'الرمل', 'سيدي بشر', 'ميامي', 'المعمورة', 'برج العرب', 'العامرية', 'الورديان', 'كرموز', 'باكوس', 'جليم', 'لوران', 'سبورتنج'],
  },
  {
    id: 'dakahlia',
    name: 'الدقهلية',
    districts: ['المنصورة', 'طلخا', 'ميت غمر', 'السنبلاوين', 'دكرنس', 'بلقاس', 'شربين', 'أجا', 'منية النصر', 'المطرية', 'المنزلة', 'بني عبيد', 'تمي الأمديد', 'الجمالية', 'ميت سلسيل', 'نبروه'],
  },
  {
    id: 'sharqia',
    name: 'الشرقية',
    districts: ['الزقازيق', 'العاشر من رمضان', 'بلبيس', 'منيا القمح', 'فاقوس', 'أبو كبير', 'أبو حماد', 'ههيا', 'الحسينية', 'ديرب نجم', 'كفر صقر', 'أولاد صقر', 'الإبراهيمية', 'مشتول السوق', 'القنايات', 'القرين'],
  },
  {
    id: 'qalyubia',
    name: 'القليوبية',
    districts: ['بنها', 'شبرا الخيمة', 'قليوب', 'القناطر الخيرية', 'الخانكة', 'طوخ', 'كفر شكر', 'شبين القناطر', 'مدينة العبور', 'الخصوص', 'قها'],
  },
  {
    id: 'gharbia',
    name: 'الغربية',
    districts: ['طنطا', 'المحلة الكبرى', 'كفر الزيات', 'زفتى', 'السنطة', 'قطور', 'بسيون', 'سمنود'],
  },
  {
    id: 'monufia',
    name: 'المنوفية',
    districts: ['شبين الكوم', 'مدينة السادات', 'منوف', 'أشمون', 'الباجور', 'قويسنا', 'بركة السبع', 'تلا', 'الشهداء', 'سرس الليان'],
  },
  {
    id: 'beheira',
    name: 'البحيرة',
    districts: ['دمنهور', 'كفر الدوار', 'رشيد', 'إدكو', 'أبو المطامير', 'أبو حمص', 'الدلنجات', 'المحمودية', 'الرحمانية', 'إيتاي البارود', 'حوش عيسى', 'شبراخيت', 'كوم حمادة', 'بدر', 'وادي النطرون'],
  },
  {
    id: 'kafr_el_sheikh',
    name: 'كفر الشيخ',
    districts: ['كفر الشيخ', 'دسوق', 'فوه', 'مطوبس', 'بلطيم', 'الحامول', 'بيلا', 'الرياض', 'سيدي سالم', 'قلين'],
  },
  {
    id: 'damietta',
    name: 'دمياط',
    districts: ['دمياط', 'دمياط الجديدة', 'رأس البر', 'فارسكور', 'الزرقا', 'كفر سعد', 'كفر البطيخ', 'عزبة البرج', 'ميت أبو غالب'],
  },
  {
    id: 'port_said',
    name: 'بورسعيد',
    districts: ['الشرق', 'العرب', 'المناخ', 'الضواحي', 'الزهور', 'بورفؤاد', 'الجنوب', 'غرب'],
  },
  {
    id: 'ismailia',
    name: 'الإسماعيلية',
    districts: ['الإسماعيلية', 'فايد', 'القنطرة شرق', 'القنطرة غرب', 'التل الكبير', 'أبو صوير', 'القصاصين'],
  },
  {
    id: 'suez',
    name: 'السويس',
    districts: ['السويس', 'الأربعين', 'عتاقة', 'فيصل', 'الجناين'],
  },
  {
    id: 'fayoum',
    name: 'الفيوم',
    districts: ['الفيوم', 'طامية', 'سنورس', 'إطسا', 'إبشواي', 'يوسف الصديق'],
  },
  {
    id: 'beni_suef',
    name: 'بني سويف',
    districts: ['بني سويف', 'الواسطى', 'ناصر', 'إهناسيا', 'ببا', 'سمسطا', 'الفشن', 'بني سويف الجديدة'],
  },
  {
    id: 'minya',
    name: 'المنيا',
    districts: ['المنيا', 'المنيا الجديدة', 'ملوي', 'سمالوط', 'بني مزار', 'مغاغة', 'العدوة', 'مطاي', 'أبو قرقاص', 'دير مواس'],
  },
  {
    id: 'asyut',
    name: 'أسيوط',
    districts: ['أسيوط', 'أسيوط الجديدة', 'ديروط', 'القوصية', 'أبنوب', 'منفلوط', 'أبو تيج', 'الغنايم', 'ساحل سليم', 'البداري', 'صدفا', 'الفتح'],
  },
  {
    id: 'sohag',
    name: 'سوهاج',
    districts: ['سوهاج', 'سوهاج الجديدة', 'أخميم', 'جرجا', 'طهطا', 'طما', 'المراغة', 'جهينة', 'ساقلتة', 'دار السلام', 'المنشاة', 'البلينا', 'العسيرات'],
  },
  {
    id: 'qena',
    name: 'قنا',
    districts: ['قنا', 'قنا الجديدة', 'نجع حمادي', 'دشنا', 'قوص', 'قفط', 'نقادة', 'فرشوط', 'أبو تشت', 'الوقف'],
  },
  {
    id: 'luxor',
    name: 'الأقصر',
    districts: ['الأقصر', 'طيبة الجديدة', 'البياضية', 'القرنة', 'أرمنت', 'إسنا', 'الزينية', 'الطود'],
  },
  {
    id: 'aswan',
    name: 'أسوان',
    districts: ['أسوان', 'أسوان الجديدة', 'دراو', 'كوم أمبو', 'نصر النوبة', 'إدفو', 'أبو سمبل'],
  },
  {
    id: 'red_sea',
    name: 'البحر الأحمر',
    districts: ['الغردقة', 'رأس غارب', 'سفاجا', 'القصير', 'مرسى علم', 'الشلاتين', 'حلايب'],
  },
  {
    id: 'new_valley',
    name: 'الوادي الجديد',
    districts: ['الخارجة', 'الداخلة', 'الفرافرة', 'باريس', 'بلاط'],
  },
  {
    id: 'matrouh',
    name: 'مطروح',
    districts: ['مرسى مطروح', 'العلمين', 'الحمام', 'الضبعة', 'النجيلة', 'سيدي براني', 'السلوم', 'سيوة'],
  },
  {
    id: 'north_sinai',
    name: 'شمال سيناء',
    districts: ['العريش', 'الشيخ زويد', 'رفح', 'بئر العبد', 'الحسنة', 'نخل'],
  },
  {
    id: 'south_sinai',
    name: 'جنوب سيناء',
    districts: ['الطور', 'شرم الشيخ', 'دهب', 'نويبع', 'طابا', 'سانت كاترين', 'أبو رديس', 'أبو زنيمة', 'رأس سدر'],
  },
];

// Open Admin Data / OCHA COD-AB (CAPMAS source), CC-BY-4.0.
// Existing governorate and district IDs/names are retained; new administrative
// units use stable source IDs so existing customer records remain compatible.
const LEGACY_GOV_ID_BY_SOURCE_ID = {
  EG01: 'cairo', EG02: 'alexandria', EG03: 'port_said', EG04: 'suez',
  EG11: 'damietta', EG12: 'dakahlia', EG13: 'sharqia', EG14: 'qalyubia',
  EG15: 'kafr_el_sheikh', EG16: 'gharbia', EG17: 'monufia', EG18: 'beheira',
  EG19: 'ismailia', EG21: 'giza', EG22: 'beni_suef', EG23: 'fayoum',
  EG24: 'minya', EG25: 'asyut', EG26: 'sohag', EG27: 'qena',
  EG28: 'aswan', EG29: 'luxor', EG31: 'red_sea', EG32: 'new_valley',
  EG33: 'matrouh', EG34: 'north_sinai', EG35: 'south_sinai',
};

function normalizeGeoName(raw) {
  return String(raw || '')
    .normalize('NFKC')
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[إأآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const SOURCE_GOVERNORATES = Array.isArray(ADMIN_DIVISIONS.governorates) ? ADMIN_DIVISIONS.governorates : [];
const SOURCE_DISTRICTS = Array.isArray(ADMIN_DIVISIONS.districts) ? ADMIN_DIVISIONS.districts : [];
const SOURCE_SHIYAKHAS = Array.isArray(ADMIN_DIVISIONS.shiyakhas) ? ADMIN_DIVISIONS.shiyakhas : [];
const SOURCE_GOV_BY_LEGACY_ID = new Map(
  SOURCE_GOVERNORATES.map((row) => [LEGACY_GOV_ID_BY_SOURCE_ID[row[0]], row]).filter(([legacyId]) => legacyId)
);

function getBaseDistrictName(raw) {
  return String(raw || '')
    .replace(/^\s*(?:مركز|قسم)(?:\s+(?:اول|أول|ثان|ثاني|ثالث))?\s*/u, '')
    .replace(/^مدينة\s*/u, '')
    .trim();
}

export const EGYPT_GOVERNORATES = LEGACY_EGYPT_GOVERNORATES.map((legacyGov) => {
  const sourceGov = SOURCE_GOV_BY_LEGACY_ID.get(legacyGov.id);
  const sourceDistrictNames = SOURCE_DISTRICTS
    .filter((row) => row[3] === sourceGov?.[0])
    .map((row) => getBaseDistrictName(row[1]));
  const seen = new Set();
  const districts = [...legacyGov.districts, ...sourceDistrictNames].filter((name) => {
    const normalized = normalizeGeoName(name);
    if (!normalized || seen.has(normalized)) return false;
    seen.add(normalized);
    return true;
  });
  return {
    ...legacyGov,
    sourceId: sourceGov?.[0] || null,
    latitude: sourceGov?.[3] ?? null,
    longitude: sourceGov?.[4] ?? null,
    districts,
  };
});

// Build normalized 3-level catalog with stable IDs (gov_* -> city_* -> nb_*)
export const GEO_GOVERNORATES = EGYPT_GOVERNORATES.map((g, idx) => ({
  id: stableGeoId('gov', g.id),
  code: g.id,
  sourceId: g.sourceId || undefined,
  name: g.name,
  latitude: g.latitude ?? undefined,
  longitude: g.longitude ?? undefined,
  sortOrder: idx + 1,
}));

export const GEO_CITIES = [];
export const GEO_NEIGHBORHOODS = [];

const govByIdMap = new Map();
const govByNameMap = new Map();
const cityByIdMap = new Map();
const nbByIdMap = new Map();
const sourceDistrictIdToCityId = new Map();
const neighborhoodNamesByCity = new Map();

for (const g of EGYPT_GOVERNORATES) {
  const govId = stableGeoId('gov', g.id);
  const govObj = {
    id: govId,
    code: g.id,
    sourceId: g.sourceId || undefined,
    name: g.name,
    latitude: g.latitude ?? undefined,
    longitude: g.longitude ?? undefined,
  };
  govByIdMap.set(govId, govObj);
  govByIdMap.set(g.id, govObj);
  if (g.sourceId) govByIdMap.set(g.sourceId, govObj);
  govByNameMap.set(g.name, govObj);

  for (const distName of g.districts) {
    const normalizedDistName = normalizeGeoName(distName);
    const sourceDistricts = SOURCE_DISTRICTS.filter((row) =>
      row[3] === g.sourceId && normalizeGeoName(getBaseDistrictName(row[1])) === normalizedDistName
    );
    const sourceDistrict = sourceDistricts[0];
    const cityId = stableGeoId('city', g.id, distName);
    const cityObj = {
      id: cityId,
      sourceId: sourceDistrict?.[0] || undefined,
      governorateId: govId,
      name: distName,
      displayName: distName,
      latitude: sourceDistrict?.[4] ?? undefined,
      longitude: sourceDistrict?.[5] ?? undefined,
    };
    GEO_CITIES.push(cityObj);
    cityByIdMap.set(cityId, cityObj);
    // Only the first matching source district may reuse a legacy city ID.
    // Same-name districts with different source IDs are distinct administrative
    // areas and must be added separately by the source-ID pass below.
    if (sourceDistrict) {
      cityByIdMap.set(sourceDistrict[0], cityObj);
      sourceDistrictIdToCityId.set(sourceDistrict[0], cityId);
    }

    const seedKey = g.name + '::' + distName;
    const nbNames = CITY_NEIGHBORHOODS_SEED[seedKey] || DEFAULT_CITY_NEIGHBORHOODS;
    const seenNb = new Set();
    const normalizedNbNames = new Set();
    for (const nbName of nbNames) {
      const cleanNb = String(nbName || '').trim();
      const normalizedNb = normalizeGeoName(cleanNb);
      if (!normalizedNb || seenNb.has(cleanNb) || normalizedNbNames.has(normalizedNb)) continue;
      seenNb.add(cleanNb);
      normalizedNbNames.add(normalizedNb);
      const nbId = stableGeoId('nb', g.id, distName, cleanNb);
      const nbObj = { id: nbId, cityId, governorateId: govId, name: cleanNb, isCustom: false };
      GEO_NEIGHBORHOODS.push(nbObj);
      nbByIdMap.set(nbId, nbObj);
    }
    neighborhoodNamesByCity.set(cityId, normalizedNbNames);
  }
}

// Preserve every source district as its own selectable city record. The curated
// display-name normalization above intentionally merges legacy aliases, but
// administrative districts with ordinal prefixes (قسم أول/ثان/ثالث) must not
// collapse into one city because their source IDs and shiyakhas are distinct.
for (const row of SOURCE_DISTRICTS) {
  const [sourceId, localName, englishName, sourceGovernorateId, latitude, longitude] = row;
  if (sourceDistrictIdToCityId.has(sourceId)) continue;
  const governorate = govByIdMap.get(sourceGovernorateId);
  if (!governorate) continue;
  const cityId = stableGeoId('city', governorate.code, sourceId);
  const city = {
    id: cityId,
    sourceId,
    governorateId: governorate.id,
    name: getBaseDistrictName(localName) || String(localName || '').trim(),
    nameEn: englishName || undefined,
    displayName: String(localName || '').trim(),
    latitude: latitude ?? undefined,
    longitude: longitude ?? undefined,
  };
  GEO_CITIES.push(city);
  cityByIdMap.set(cityId, city);
  cityByIdMap.set(sourceId, city);
  sourceDistrictIdToCityId.set(sourceId, cityId);
  neighborhoodNamesByCity.set(cityId, new Set());
}

// Add the full source shiyakha catalog while retaining curated legacy neighborhood IDs.
for (const row of SOURCE_SHIYAKHAS) {
  const [sourceId, localName, englishName, districtSourceId, latitude, longitude] = row;
  const cityId = sourceDistrictIdToCityId.get(districtSourceId);
  if (!cityId) continue;
  const city = cityByIdMap.get(cityId);
  const normalizedName = normalizeGeoName(localName);
  if (!normalizedName) continue;
  const seen = neighborhoodNamesByCity.get(cityId) || new Set();
  if (seen.has(normalizedName)) continue;
  const nbObj = {
    id: sourceId,
    sourceId,
    cityId,
    governorateId: city.governorateId,
    name: localName,
    nameEn: englishName || undefined,
    latitude: latitude ?? undefined,
    longitude: longitude ?? undefined,
    isCustom: false,
    source: 'open-admin-data',
  };
  GEO_NEIGHBORHOODS.push(nbObj);
  nbByIdMap.set(sourceId, nbObj);
  seen.add(normalizedName);
  neighborhoodNamesByCity.set(cityId, seen);
}

export function makeCustomNeighborhoodId(cityId, name) {
  return stableGeoId('nbc', cityId, name);
}

export function getDistrictsForGovernorate(governorateName) {
  const clean = String(governorateName || '').trim();
  if (!clean) return [];
  const found = EGYPT_GOVERNORATES.find(
    (g) => g.name === clean || g.id === clean.toLowerCase() || g.sourceId === clean || stableGeoId('gov', g.id) === clean
  );
  return found ? found.districts : [];
}

export function getCitiesForGovernorate(govIdOrName) {
  const clean = String(govIdOrName || '').trim();
  if (!clean) return [];
  const gov = govByIdMap.get(clean) || govByIdMap.get(clean.toLowerCase()) || govByNameMap.get(clean);
  if (!gov) return [];
  return GEO_CITIES.filter((c) => c.governorateId === gov.id);
}

export function getNeighborhoodsForCity(cityIdOrName, govIdOrName = '') {
  const cleanCity = String(cityIdOrName || '').trim();
  if (!cleanCity) return [];
  const byId = cityByIdMap.get(cleanCity);
  if (byId) return GEO_NEIGHBORHOODS.filter((n) => n.cityId === byId.id);
  const gov = govIdOrName
    ? (govByIdMap.get(String(govIdOrName).trim()) || govByNameMap.get(String(govIdOrName).trim()))
    : null;
  const matchedCity = GEO_CITIES.find(
    (c) => c.name === cleanCity && (!gov || c.governorateId === gov.id)
  );
  if (!matchedCity) return [];
  return GEO_NEIGHBORHOODS.filter((n) => n.cityId === matchedCity.id);
}

export function findStaticGovernorate(idOrName) {
  const clean = String(idOrName || '').trim();
  if (!clean) return null;
  return govByIdMap.get(clean) || govByIdMap.get(clean.toLowerCase()) || govByNameMap.get(clean) || null;
}

export function findStaticCity(cityIdOrName, govId = '') {
  const clean = String(cityIdOrName || '').trim();
  if (!clean) return null;
  const expectedGovId = govId ? (findStaticGovernorate(govId)?.id || govId) : '';
  const byId = cityByIdMap.get(clean);
  if (byId && (!expectedGovId || byId.governorateId === expectedGovId)) return byId;
  const matches = GEO_CITIES.filter((c) => c.name === clean && (!expectedGovId || c.governorateId === expectedGovId));
  // A display name is not a stable identifier. Refuse ambiguous legacy names
  // rather than silently binding a customer to the first matching city.
  return matches.length === 1 ? matches[0] : null;
}

export function findStaticNeighborhood(nbIdOrName, cityId = '') {
  const clean = String(nbIdOrName || '').trim();
  if (!clean) return null;
  const expectedCityId = cityId ? (cityByIdMap.get(cityId)?.id || cityId) : '';
  const byId = nbByIdMap.get(clean);
  if (byId && (!expectedCityId || byId.cityId === expectedCityId)) return byId;
  const matches = GEO_NEIGHBORHOODS.filter((n) => n.name === clean && (!expectedCityId || n.cityId === expectedCityId));
  return matches.length === 1 ? matches[0] : null;
}


/**
 * Finds the nearest coordinate-backed shiyakha centroid within the selected city.
 * This is an approximate suggestion, not a legal/admin boundary lookup.
 */
export function findNearestNeighborhoodByCoordinates({ latitude, longitude, governorateId = '', cityId = '', maxDistanceKm = 5, neighborhoods = null } = {}) {
  const lat = Number(latitude);
  const lng = Number(longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180 || (Math.abs(lat) < 0.0001 && Math.abs(lng) < 0.0001)) {
    return { matched: false, reason: 'INVALID_COORDINATES', neighborhood: null, distanceKm: null };
  }
  const cleanCityId = String(cityId || '').trim();
  const cleanGovId = String(governorateId || '').trim();
  if (!cleanCityId) return { matched: false, reason: 'CITY_REQUIRED', neighborhood: null, distanceKm: null };

  const city = findStaticCity(cleanCityId, cleanGovId);
  if (!city) return { matched: false, reason: 'CITY_NOT_FOUND', neighborhood: null, distanceKm: null };

  const toRad = (value) => (value * Math.PI) / 180;
  const distanceKm = (aLat, aLng) => {
    const dLat = toRad(aLat - lat);
    const dLng = toRad(aLng - lng);
    const h = Math.sin(dLat / 2) ** 2
      + Math.cos(toRad(lat)) * Math.cos(toRad(aLat)) * Math.sin(dLng / 2) ** 2;
    return 6371 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
  };

  let nearest = null;
  const candidates = Array.isArray(neighborhoods)
    ? neighborhoods
    : GEO_NEIGHBORHOODS;
  for (const item of candidates) {
    if (item.cityId !== city.id || item.latitude == null || item.longitude == null || !Number.isFinite(Number(item.latitude)) || !Number.isFinite(Number(item.longitude))) continue;
    const km = distanceKm(Number(item.latitude), Number(item.longitude));
    if (!nearest || km < nearest.distanceKm) nearest = { item, distanceKm: km };
  }

  if (!nearest) return { matched: false, reason: 'NO_COORDINATE_DATA', neighborhood: null, distanceKm: null };
  if (nearest.distanceKm > maxDistanceKm) {
    return { matched: false, reason: 'TOO_FAR_FROM_KNOWN_AREA', neighborhood: null, distanceKm: Number(nearest.distanceKm.toFixed(2)) };
  }

  return {
    matched: true,
    method: nearest.item.isCustom ? 'nearest_custom_neighborhood_pin' : 'nearest_shiyakha_centroid',
    neighborhood: {
      id: nearest.item.id,
      name: nearest.item.name,
      cityId: nearest.item.cityId,
      governorateId: nearest.item.governorateId,
      source: nearest.item.source || 'curated',
    },
    distanceKm: Number(nearest.distanceKm.toFixed(2)),
  };
}
