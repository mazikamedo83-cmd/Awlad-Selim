import * as XLSX from 'xlsx';
import type {
  Customer,
  ExcelImportDuplicateMode,
  ExcelImportEntityType,
  ExcelImportRowAction,
  ExcelImportRowCandidate,
  ExcelImportRowError,
  Product,
  Supplier,
  WholesalePriceTier,
} from '../types';
import { saveAndShareDocument } from '../services/native';

export interface ExcelFieldSpec {
  key: string;
  labelAr: string;
  labelEn: string;
  required?: boolean;
  type: 'text' | 'number' | 'phone' | 'boolean' | 'image';
  aliases: string[];
  templateExampleAr?: string | number;
  templateExampleEn?: string | number;
}

export const EXCEL_FIELD_SPECS: Record<ExcelImportEntityType, ExcelFieldSpec[]> = {
  customers: [
    {
      key: 'name',
      labelAr: 'اسم العميل *',
      labelEn: 'Customer Name *',
      required: true,
      type: 'text',
      aliases: [
        'اسم العميل',
        'العميل',
        'الاسم',
        'اسم الحساب',
        'اسم التجاري',
        'اسم المحل والعميل',
        'customer name',
        'client name',
        'account name',
        'name',
        'customer',
      ],
      templateExampleAr: 'شركة النور للتجارة',
      templateExampleEn: 'Al-Nour Trading Co.',
    },
    {
      key: 'code',
      labelAr: 'كود العميل',
      labelEn: 'Customer Code',
      type: 'text',
      aliases: ['كود العميل', 'كود', 'الكود', 'رقم العميل', 'رقم الحساب', 'customer code', 'client code', 'code', 'id'],
      templateExampleAr: 'CUST-101',
      templateExampleEn: 'CUST-101',
    },
    {
      key: 'phone',
      labelAr: 'رقم الهاتف',
      labelEn: 'Phone',
      type: 'phone',
      aliases: [
        'رقم الهاتف',
        'الهاتف',
        'الموبايل',
        'رقم الموبايل',
        'تليفون',
        'جوال',
        'رقم التليفون',
        'phone',
        'mobile',
        'tel',
        'phone1',
        'primary phone',
      ],
      templateExampleAr: '01001234567',
      templateExampleEn: '01001234567',
    },
    {
      key: 'secondaryPhone',
      labelAr: 'رقم هاتف إضافي',
      labelEn: 'Secondary Phone',
      type: 'phone',
      aliases: [
        'رقم هاتف إضافي',
        'هاتف إضافي',
        'موبايل 2',
        'هاتف 2',
        'تليفون 2',
        'رقم بديل',
        'secondary phone',
        'phone2',
        'alt phone',
        'mobile 2',
      ],
      templateExampleAr: '01119876543',
      templateExampleEn: '01119876543',
    },
    {
      key: 'address',
      labelAr: 'العنوان',
      labelEn: 'Address',
      type: 'text',
      aliases: ['العنوان', 'عنوان العميل', 'محل الاقامة', 'address', 'street', 'location'],
      templateExampleAr: 'شارع الجمهورية - عمارة 14',
      templateExampleEn: '14 Al-Gomhouria St',
    },
    {
      key: 'governorate',
      labelAr: 'المحافظة',
      labelEn: 'Governorate',
      type: 'text',
      aliases: ['المحافظة', 'محافظة', 'المحافظة والمنطقة', 'governorate', 'gov', 'state', 'province'],
      templateExampleAr: 'القاهرة',
      templateExampleEn: 'Cairo',
    },
    {
      key: 'area',
      labelAr: 'المنطقة / الحي',
      labelEn: 'Area / District',
      type: 'text',
      aliases: ['المنطقة', 'منطقة', 'الحي', 'المركز', 'area', 'district', 'zone', 'region'],
      templateExampleAr: 'مدينة نصر',
      templateExampleEn: 'Nasr City',
    },
    {
      key: 'city',
      labelAr: 'المدينة',
      labelEn: 'City',
      type: 'text',
      aliases: ['المدينة', 'مدينة', 'city', 'town'],
      templateExampleAr: 'القاهرة',
      templateExampleEn: 'Cairo',
    },
    {
      key: 'customerGroup',
      labelAr: 'فئة / مجموعة العميل',
      labelEn: 'Customer Group',
      type: 'text',
      aliases: ['مجموعة العميل', 'فئة العميل', 'تصنيف العميل', 'الشريحة', 'customer group', 'group', 'tier'],
      templateExampleAr: 'جملة',
      templateExampleEn: 'Wholesale',
    },
    {
      key: 'openingBalance',
      labelAr: 'الرصيد الافتتاحي',
      labelEn: 'Opening Balance',
      type: 'number',
      aliases: [
        'الرصيد الافتتاحي',
        'رصيد افتتاحي',
        'رصيد أول المدة',
        'رصيد اول المدة',
        'الرصيد السابق',
        'الرصيد الحالي',
        'الرصيد',
        'مدين / دائن',
        'opening balance',
        'balance',
        'initial balance',
      ],
      templateExampleAr: 1500,
      templateExampleEn: 1500,
    },
    {
      key: 'creditLimit',
      labelAr: 'الحد الائتماني',
      labelEn: 'Credit Limit',
      type: 'number',
      aliases: ['الحد الائتماني', 'حد الائتمان', 'سقف الدين', 'credit limit', 'max credit'],
      templateExampleAr: 25000,
      templateExampleEn: 25000,
    },
    {
      key: 'dealingType',
      labelAr: 'نوع التعامل (نقدي / آجل)',
      labelEn: 'Dealing Type (Cash / Credit)',
      type: 'text',
      aliases: [
        'نوع التعامل',
        'طريقة التعامل',
        'نظام التعامل',
        'يسمح بالآجل',
        'آجل',
        'dealing type',
        'allow credit',
        'credit allowed',
        'payment terms',
      ],
      templateExampleAr: 'آجل',
      templateExampleEn: 'Credit',
    },
    {
      key: 'notes',
      labelAr: 'ملاحظات',
      labelEn: 'Notes',
      type: 'text',
      aliases: ['ملاحظات', 'ملاحظة', 'بيان', 'وصف', 'notes', 'note', 'remarks', 'comments'],
      templateExampleAr: 'توريد أسبوعي كل سبت',
      templateExampleEn: 'Weekly delivery',
    },
  ],
  suppliers: [
    {
      key: 'name',
      labelAr: 'اسم المورد *',
      labelEn: 'Supplier Name *',
      required: true,
      type: 'text',
      aliases: [
        'اسم المورد',
        'المورد',
        'الاسم',
        'اسم الحساب',
        'supplier name',
        'vendor name',
        'name',
        'supplier',
        'vendor',
      ],
      templateExampleAr: 'مصنع الأمل للصناعات الغذائية',
      templateExampleEn: 'Al-Amal Food Industries',
    },
    {
      key: 'code',
      labelAr: 'كود المورد',
      labelEn: 'Supplier Code',
      type: 'text',
      aliases: ['كود المورد', 'كود', 'الكود', 'رقم المورد', 'supplier code', 'vendor code', 'code'],
      templateExampleAr: 'SUPP-101',
      templateExampleEn: 'SUPP-101',
    },
    {
      key: 'companyName',
      labelAr: 'اسم الشركة / المؤسسة',
      labelEn: 'Company Name',
      type: 'text',
      aliases: ['اسم الشركة', 'الشركة', 'المؤسسة', 'الكيان التجاري', 'company name', 'company', 'organization'],
      templateExampleAr: 'مجموعة الأمل التجارية',
      templateExampleEn: 'Al-Amal Group',
    },
    {
      key: 'phone',
      labelAr: 'رقم الهاتف',
      labelEn: 'Phone',
      type: 'phone',
      aliases: ['رقم الهاتف', 'الهاتف', 'الموبايل', 'رقم الموبايل', 'تليفون', 'جوال', 'phone', 'mobile', 'tel', 'phone1'],
      templateExampleAr: '01223456789',
      templateExampleEn: '01223456789',
    },
    {
      key: 'secondaryPhone',
      labelAr: 'رقم هاتف إضافي',
      labelEn: 'Secondary Phone',
      type: 'phone',
      aliases: ['رقم هاتف إضافي', 'هاتف إضافي', 'هاتف 2', 'موبايل 2', 'رقم بديل', 'secondary phone', 'phone2', 'alt phone'],
      templateExampleAr: '01098765432',
      templateExampleEn: '01098765432',
    },
    {
      key: 'address',
      labelAr: 'العنوان',
      labelEn: 'Address',
      type: 'text',
      aliases: ['العنوان', 'عنوان المورد', 'المقر', 'address', 'location', 'street'],
      templateExampleAr: 'المنطقة الصناعية الثالثة',
      templateExampleEn: '3rd Industrial Zone',
    },
    {
      key: 'governorate',
      labelAr: 'المحافظة',
      labelEn: 'Governorate',
      type: 'text',
      aliases: ['المحافظة', 'محافظة', 'المحافظة والمنطقة', 'governorate', 'gov', 'state'],
      templateExampleAr: 'الجيزة',
      templateExampleEn: 'Giza',
    },
    {
      key: 'area',
      labelAr: 'المنطقة',
      labelEn: 'Area',
      type: 'text',
      aliases: ['المنطقة', 'منطقة', 'الحي', 'area', 'district', 'zone'],
      templateExampleAr: '6 أكتوبر',
      templateExampleEn: '6th of October',
    },
    {
      key: 'openingBalance',
      labelAr: 'الرصيد الافتتاحي',
      labelEn: 'Opening Balance',
      type: 'number',
      aliases: [
        'الرصيد الافتتاحي',
        'رصيد افتتاحي',
        'رصيد أول المدة',
        'رصيد اول المدة',
        'الرصيد السابق',
        'الرصيد الحالي',
        'الرصيد',
        'opening balance',
        'balance',
      ],
      templateExampleAr: 12000,
      templateExampleEn: 12000,
    },
    {
      key: 'contactInfo',
      labelAr: 'بيانات التواصل / المسؤول',
      labelEn: 'Contact Info / Person',
      type: 'text',
      aliases: [
        'بيانات التواصل',
        'المسؤول',
        'مسؤول التواصل',
        'البريد الإلكتروني',
        'ايميل',
        'contact info',
        'contact person',
        'email',
        'contact',
      ],
      templateExampleAr: 'أ. محمود حسن - مبيعات الشركات',
      templateExampleEn: 'Mahmoud Hassan - B2B Sales',
    },
    {
      key: 'notes',
      labelAr: 'ملاحظات',
      labelEn: 'Notes',
      type: 'text',
      aliases: ['ملاحظات', 'ملاحظة', 'بيان', 'notes', 'note', 'remarks'],
      templateExampleAr: 'فترة سداد 30 يوم',
      templateExampleEn: 'Net 30 days',
    },
  ],
  products: [
    {
      key: 'name',
      labelAr: 'اسم الصنف *',
      labelEn: 'Product Name *',
      required: true,
      type: 'text',
      aliases: [
        'اسم الصنف',
        'اسم المنتج',
        'الصنف',
        'المنتج',
        'البيان',
        'product name',
        'item name',
        'name',
        'description',
        'title',
      ],
      templateExampleAr: 'زيت طعام خليط 1 لتر',
      templateExampleEn: 'Cooking Oil 1L',
    },
    {
      key: 'code',
      labelAr: 'كود الصنف',
      labelEn: 'Product Code',
      type: 'text',
      aliases: ['كود الصنف', 'كود المنتج', 'كود', 'الكود', 'رمز الصنف', 'sku', 'item code', 'product code', 'code'],
      templateExampleAr: 'PRD-1001',
      templateExampleEn: 'PRD-1001',
    },
    {
      key: 'barcode',
      labelAr: 'الباركود',
      labelEn: 'Barcode',
      type: 'text',
      aliases: ['الباركود', 'باركود', 'باركود الصنف', 'الكود الدولي', 'barcode', 'ean', 'upc', 'gtin'],
      templateExampleAr: '6221000100101',
      templateExampleEn: '6221000100101',
    },
    {
      key: 'groupName',
      labelAr: 'المجموعة',
      labelEn: 'Group',
      type: 'text',
      aliases: ['المجموعة', 'مجموعة الصنف', 'مجموعة', 'القسم الرئيسي', 'product group', 'group', 'department'],
      templateExampleAr: 'السلع الغذائية',
      templateExampleEn: 'Groceries',
    },
    {
      key: 'category',
      labelAr: 'التصنيف',
      labelEn: 'Category',
      type: 'text',
      aliases: ['التصنيف', 'تصنيف', 'الفئة', 'القسم', 'تصنيف الصنف', 'category', 'cat', 'type'],
      templateExampleAr: 'الزيوت والسمن',
      templateExampleEn: 'Oils & Ghee',
    },
    {
      key: 'baseUnit',
      labelAr: 'الوحدة',
      labelEn: 'Unit',
      type: 'text',
      aliases: ['الوحدة', 'وحدة القياس', 'وحدة الصنف', 'العبوة', 'unit', 'uom', 'base unit', 'unit name'],
      templateExampleAr: 'كرتونة',
      templateExampleEn: 'Carton',
    },
    {
      key: 'brand',
      labelAr: 'العلامة التجارية / الماركة',
      labelEn: 'Brand',
      type: 'text',
      aliases: ['الماركة', 'العلامة التجارية', 'براند', 'الشركة المنتجة', 'brand', 'brand name', 'manufacturer'],
      templateExampleAr: 'كريستال',
      templateExampleEn: 'Crystal',
    },
    {
      key: 'purchasePrice',
      labelAr: 'سعر الشراء',
      labelEn: 'Purchase Price',
      type: 'number',
      aliases: [
        'سعر الشراء',
        'سعر التكلفة',
        'التكلفة',
        'شراء',
        'تكلفة الوحدة',
        'purchase price',
        'cost price',
        'cost',
        'buy price',
      ],
      templateExampleAr: 740,
      templateExampleEn: 740,
    },
    {
      key: 'sellingPrice',
      labelAr: 'سعر البيع الأساسي',
      labelEn: 'Selling Price',
      type: 'number',
      aliases: [
        'سعر البيع',
        'سعر البيع الأساسي',
        'السعر',
        'سعر القطاعي',
        'قطاعي',
        'سعر المستهلك',
        'selling price',
        'sale price',
        'price',
        'retail price',
      ],
      templateExampleAr: 810,
      templateExampleEn: 810,
    },
    {
      key: 'wholesaleTier1Price',
      labelAr: 'سعر الجملة',
      labelEn: 'Wholesale Price',
      type: 'number',
      aliases: ['سعر الجملة', 'جملة', 'سعر بيع جملة', 'سعر جملة 1', 'wholesale price', 'wholesale', 'tier 1 price'],
      templateExampleAr: 785,
      templateExampleEn: 785,
    },
    {
      key: 'wholesaleTier2Price',
      labelAr: 'سعر نصف الجملة',
      labelEn: 'Half-Wholesale Price',
      type: 'number',
      aliases: ['سعر نصف الجملة', 'نصف جملة', 'نص جملة', 'سعر نص جملة', 'half wholesale', 'semi wholesale', 'tier 2 price'],
      templateExampleAr: 795,
      templateExampleEn: 795,
    },
    {
      key: 'wholesaleTier3Price',
      labelAr: 'سعر جملة الجملة / شريحة خاصة',
      labelEn: 'Bulk / Special Tier Price',
      type: 'number',
      aliases: ['سعر جملة الجملة', 'جملة الجملة', 'سعر خاص', 'شريحة 3', 'bulk price', 'special price', 'tier 3 price'],
      templateExampleAr: 775,
      templateExampleEn: 775,
    },
    {
      key: 'openingQuantity',
      labelAr: 'الكمية / الرصيد الافتتاحي',
      labelEn: 'Opening Quantity / Stock',
      type: 'number',
      aliases: [
        'الكمية',
        'الرصيد',
        'رصيد أول المدة',
        'رصيد اول المدة',
        'الرصيد الافتتاحي',
        'الكمية المتاحة',
        'المخزون الحالي',
        'الكمية بالمخزن',
        'quantity',
        'qty',
        'stock',
        'opening stock',
        'opening qty',
        'on hand',
      ],
      templateExampleAr: 25,
      templateExampleEn: 25,
    },
    {
      key: 'minStockLevel',
      labelAr: 'الحد الأدنى للمخزون',
      labelEn: 'Minimum Stock Level',
      type: 'number',
      aliases: ['الحد الأدنى', 'حد الطلب', 'حد إعادة الطلب', 'الحد الادنى للمخزون', 'min stock', 'reorder level', 'minimum'],
      templateExampleAr: 5,
      templateExampleEn: 5,
    },
    {
      key: 'image',
      labelAr: 'صورة الصنف (رابط)',
      labelEn: 'Image URL',
      type: 'image',
      aliases: ['صورة الصنف', 'الصورة', 'رابط الصورة', 'image', 'image url', 'photo'],
      templateExampleAr: '',
      templateExampleEn: '',
    },
    {
      key: 'notes',
      labelAr: 'ملاحظات / وصف',
      labelEn: 'Notes',
      type: 'text',
      aliases: ['ملاحظات', 'ملاحظة', 'وصف', 'notes', 'note', 'details'],
      templateExampleAr: 'كرتونة 12 زجاجة',
      templateExampleEn: '12 bottles carton',
    },
  ],
};

export const BRAND_STORE_HEADER_HINTS = [
  'اسم الصنف',
  'كود الصنف',
  'الباركود',
  'سعر الشراء',
  'سعر البيع',
  'سعر الجملة',
  'سعر نصف الجملة',
  'حد الطلب',
  'رصيد أول المدة',
  'اسم العميل',
  'اسم المورد',
  'المحافظة والمنطقة',
  'brand store',
];

export function normalizeArabicDigits(val: unknown): string {
  return String(val ?? '')
    .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
}

export function normalizeHeaderName(raw: unknown): string {
  return normalizeArabicDigits(raw)
    .toLowerCase()
    .replace(/[*_:/\\|()[\]]/g, ' ')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeArabicText(raw: unknown): string {
  return normalizeArabicDigits(raw)
    .trim()
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u065F\u0670]/g, '')
    .replace(/\s+/g, ' ');
}

export function normalizePhoneDigits(raw: unknown): string {
  const digits = normalizeArabicDigits(raw).replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('0020')) return digits.slice(3);
  if (digits.startsWith('20') && digits.length >= 11) return digits.slice(1);
  return digits;
}

export function parseStrictNumber(raw: unknown): { ok: boolean; provided: boolean; value: number } {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, provided: false, value: 0 };
  }
  if (typeof raw === 'number') {
    return Number.isFinite(raw)
      ? { ok: true, provided: true, value: raw }
      : { ok: false, provided: true, value: NaN };
  }
  const str = normalizeArabicDigits(raw)
    .trim()
    .replace(/[,٬\s]/g, '')
    .replace(/[ججمم\.]+$/gi, '')
    .replace(/egp|usd|sar/gi, '')
    .trim();
  if (!str) return { ok: true, provided: false, value: 0 };
  const n = Number(str);
  if (!Number.isFinite(n)) return { ok: false, provided: true, value: NaN };
  return { ok: true, provided: true, value: n };
}

export function isSafeImportImageUrl(raw: unknown): boolean {
  const str = String(raw ?? '').trim();
  if (!str) return true;
  if (/^https?:\/\//i.test(str)) return true;
  if (/^\/(uploads|assets|images|product-images)\//i.test(str)) return true;
  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(str)) return true;
  return false;
}

export interface ParsedWorksheetData {
  sheetName: string;
  headerRowIndex: number; // 0-based index
  headers: string[];
  rawRows: Record<string, any>[];
  totalNonEmptyRows: number;
  detectedSourceProgram: string;
  matrix: any[][];
}

export interface ParsedWorkbookBundle {
  fileName: string;
  sheetNames: string[];
  sheets: Record<string, any[][]>;
}

const EXCEL_FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_EXCEL_SHEETS = 25;
const MAX_EXCEL_ROWS = 20000;
const MAX_EXCEL_COLS = 200;

function hasValidExcelSignature(bytes: Uint8Array, ext: string): boolean {
  if (bytes.length < 4) return false;
  const isZip =
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08));
  const isOle2 =
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1;

  if (ext === 'xlsx' || ext === 'xlsb') return isZip;
  if (ext === 'xls') return isOle2;
  return false;
}

export async function parseExcelWorkbookFile(file: File): Promise<ParsedWorkbookBundle> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'xlsm') {
    throw new Error('لا يُسمح برفع ملفات Excel التي تحتوي على ماكرو (XLSM). يرجى حفظ الملف بصيغة XLSX.');
  }
  if (!['xlsx', 'xls', 'xlsb'].includes(ext)) {
    throw new Error('صيغة الملف غير مدعومة. يرجى اختيار ملف Excel بصيغة XLSX أو XLS.');
  }
  if (file.size === 0) {
    throw new Error('ملف Excel فارغ.');
  }
  if (file.size > 25 * 1024 * 1024) {
    throw new Error('حجم ملف Excel يتجاوز الحد الأقصى المسموح (25 ميجابايت).');
  }
  const buffer = await file.arrayBuffer();
  const headerBytes = new Uint8Array(buffer.slice(0, 8));
  if (!hasValidExcelSignature(headerBytes, ext)) {
    throw new Error('محتوى الملف لا يطابق صيغة Excel الصحيحة (ملف تالف أو معدل الامتداد).');
  }
  const workbook = XLSX.read(buffer, {
    type: 'array',
    cellFormula: false,
    cellHTML: false,
    cellDates: true,
    dense: false,
    bookVBA: false,
    sheetRows: MAX_EXCEL_ROWS,
  });
  const sheetNames = Array.isArray(workbook.SheetNames)
    ? workbook.SheetNames.filter((n) => Boolean(n) && !EXCEL_FORBIDDEN_KEYS.has(n))
    : [];
  if (sheetNames.length === 0) {
    throw new Error('ملف Excel لا يحتوي على أي أوراق عمل (Worksheets).');
  }
  if (sheetNames.length > MAX_EXCEL_SHEETS) {
    throw new Error(`عدد أوراق العمل يتجاوز الحد الأقصى المسموح (${MAX_EXCEL_SHEETS}).`);
  }
  const sheets: Record<string, any[][]> = Object.create(null);
  for (const name of sheetNames) {
    if (!Object.prototype.hasOwnProperty.call(workbook.Sheets, name)) continue;
    const ws = workbook.Sheets[name];
    if (!ws) continue;
    const ref = typeof ws['!ref'] === 'string' ? ws['!ref'] : '';
    if (ref) {
      const range = XLSX.utils.decode_range(ref);
      const rowCount = range.e.r - range.s.r + 1;
      const colCount = range.e.c - range.s.c + 1;
      if (rowCount > MAX_EXCEL_ROWS) {
        throw new Error(`الورقة "${name}" تتجاوز الحد الأقصى للصفوف (${MAX_EXCEL_ROWS}).`);
      }
      if (colCount > MAX_EXCEL_COLS) {
        throw new Error(`الورقة "${name}" تتجاوز الحد الأقصى للأعمدة (${MAX_EXCEL_COLS}).`);
      }
    }
    const matrix = XLSX.utils.sheet_to_json<any[]>(ws, {
      header: 1,
      defval: '',
      blankrows: false,
      raw: true,
    });
    const safeMatrix = Array.isArray(matrix) ? matrix.slice(0, MAX_EXCEL_ROWS) : [];
    sheets[name] = safeMatrix.map((row) =>
      Array.isArray(row) ? row.slice(0, MAX_EXCEL_COLS) : []
    );
  }
  return { fileName: file.name, sheetNames, sheets };
}

export function detectBestHeaderRow(matrix: any[][], entityType: ExcelImportEntityType): number {
  const specs = EXCEL_FIELD_SPECS[entityType];
  const aliasSet = new Set<string>();
  specs.forEach((f) => f.aliases.forEach((a) => aliasSet.add(normalizeHeaderName(a))));

  let bestIdx = 0;
  let bestScore = -1;
  const maxScan = Math.min(matrix.length, 15);
  for (let i = 0; i < maxScan; i++) {
    const row = Array.isArray(matrix[i]) ? matrix[i] : [];
    const nonEmpty = row.filter((cell) => String(cell ?? '').trim() !== '');
    if (nonEmpty.length < 2 && maxScan > 1) continue;
    let aliasHits = 0;
    for (const cell of nonEmpty) {
      const nh = normalizeHeaderName(cell);
      if (aliasSet.has(nh)) aliasHits += 4;
      else if (nh.length > 0 && isNaN(Number(nh))) aliasHits += 0.5;
    }
    if (aliasHits > bestScore) {
      bestScore = aliasHits;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function extractWorksheetData(
  matrix: any[][],
  sheetName: string,
  entityType: ExcelImportEntityType,
  overrideHeaderRowIndex?: number
): ParsedWorksheetData {
  const headerRowIndex =
    overrideHeaderRowIndex !== undefined
      ? Math.max(0, Math.min(overrideHeaderRowIndex, Math.max(0, matrix.length - 1)))
      : detectBestHeaderRow(matrix, entityType);

  const headerRow = Array.isArray(matrix[headerRowIndex]) ? matrix[headerRowIndex] : [];
  const usedHeaders = new Map<string, number>();
  const headers: string[] = [];
  const colIndexes: number[] = [];

  headerRow.forEach((cell, colIdx) => {
    const rawHeader = String(cell ?? '').trim();
    if (!rawHeader || EXCEL_FORBIDDEN_KEYS.has(rawHeader)) return;
    const prevCount = usedHeaders.get(rawHeader) || 0;
    usedHeaders.set(rawHeader, prevCount + 1);
    const uniqueHeader = prevCount > 0 ? `${rawHeader} (${prevCount + 1})` : rawHeader;
    if (EXCEL_FORBIDDEN_KEYS.has(uniqueHeader)) return;
    headers.push(uniqueHeader);
    colIndexes.push(colIdx);
  });

  const rawRows: Record<string, any>[] = [];
  for (let r = headerRowIndex + 1; r < matrix.length; r++) {
    const rowArr = Array.isArray(matrix[r]) ? matrix[r] : [];
    const obj: Record<string, any> = Object.create(null);
    obj.__rowNumber = r + 1;
    let hasValue = false;
    headers.forEach((hdr, i) => {
      if (EXCEL_FORBIDDEN_KEYS.has(hdr)) return;
      const val = rowArr[colIndexes[i]];
      const cleaned = val instanceof Date ? val.toISOString().slice(0, 10) : val ?? '';
      if (String(cleaned).trim() !== '') hasValue = true;
      obj[hdr] = cleaned;
    });
    if (hasValue) rawRows.push(obj);
  }

  // Detect Brand Store or external ERP signature
  const joinedMeta =
    matrix
      .slice(0, Math.min(6, matrix.length))
      .flat()
      .map((x) => normalizeHeaderName(x))
      .join(' ') +
    ' ' +
    headers.map((h) => normalizeHeaderName(h)).join(' ');

  let brandHits = 0;
  for (const hint of BRAND_STORE_HEADER_HINTS) {
    if (joinedMeta.includes(normalizeHeaderName(hint))) brandHits += 1;
  }
  const detectedSourceProgram =
    joinedMeta.includes('brand store') || brandHits >= 3
      ? 'brand_store'
      : 'excel_generic';

  return {
    sheetName,
    headerRowIndex,
    headers,
    rawRows,
    totalNonEmptyRows: rawRows.length,
    detectedSourceProgram,
    matrix,
  };
}

export function autoMapColumns(
  headers: string[],
  entityType: ExcelImportEntityType
): Record<string, string> {
  const specs = EXCEL_FIELD_SPECS[entityType];
  const mapping: Record<string, string> = {};
  const usedHeaders = new Set<string>();
  const safeHeaders = headers.filter((h) => h && !EXCEL_FORBIDDEN_KEYS.has(h));

  // First pass: exact normalized match
  for (const field of specs) {
    if (EXCEL_FORBIDDEN_KEYS.has(field.key)) continue;
    const normAliases = field.aliases.map(normalizeHeaderName);
    const matched = safeHeaders.find((h) => {
      if (usedHeaders.has(h)) return false;
      const nh = normalizeHeaderName(h);
      return normAliases.includes(nh);
    });
    if (matched) {
      mapping[field.key] = matched;
      usedHeaders.add(matched);
    }
  }

  // Second pass: substring match for unmatched fields
  for (const field of specs) {
    if (EXCEL_FORBIDDEN_KEYS.has(field.key)) continue;
    if (Object.prototype.hasOwnProperty.call(mapping, field.key)) continue;
    const normAliases = field.aliases.map(normalizeHeaderName).filter((a) => a.length >= 3);
    const matched = safeHeaders.find((h) => {
      if (usedHeaders.has(h)) return false;
      const nh = normalizeHeaderName(h);
      return normAliases.some((a) => nh.includes(a) || a.includes(nh));
    });
    if (matched) {
      mapping[field.key] = matched;
      usedHeaders.add(matched);
    }
  }

  return mapping;
}

export function resolveDealingTypeToAllowCredit(raw: unknown): boolean {
  const norm = normalizeArabicText(raw);
  if (!norm) return true;
  if (
    norm === 'نقدي' ||
    norm === 'كاش' ||
    norm === 'cash' ||
    norm === 'false' ||
    norm === '0' ||
    norm === 'لا' ||
    norm === 'no'
  ) {
    return false;
  }
  return true;
}

export function evaluateImportRows(params: {
  entityType: ExcelImportEntityType;
  rawRows: Record<string, any>[];
  mapping: Record<string, string>;
  duplicateMode: ExcelImportDuplicateMode;
  existingCustomers: Customer[];
  existingSuppliers: Supplier[];
  existingProducts: Product[];
  rowOverrides?: Record<number, Partial<ExcelImportRowCandidate['mapped']> & { _action?: ExcelImportRowAction; _excluded?: boolean }>;
}): ExcelImportRowCandidate[] {
  const {
    entityType,
    rawRows,
    mapping,
    duplicateMode,
    existingCustomers,
    existingSuppliers,
    existingProducts,
    rowOverrides = {},
  } = params;

  // Build DB lookup maps
  const dbCodeMap = new Map<string, { id: string; name: string; code: string }>();
  const dbBarcodeMap = new Map<string, { id: string; name: string; code: string }>();
  const dbPhoneMap = new Map<string, { id: string; name: string; code: string }>();
  const dbNameMap = new Map<string, { id: string; name: string; code: string }>();

  if (entityType === 'customers') {
    for (const c of existingCustomers) {
      const info = { id: c.id, name: c.name, code: c.code };
      if (c.code) dbCodeMap.set(c.code.trim().toLowerCase(), info);
      const np = normalizePhoneDigits(c.phone);
      if (np) dbPhoneMap.set(np, info);
      const nn = normalizeArabicText(c.name);
      if (nn && !dbNameMap.has(nn)) dbNameMap.set(nn, info);
    }
  } else if (entityType === 'suppliers') {
    for (const s of existingSuppliers) {
      const info = { id: s.id, name: s.name, code: s.code };
      if (s.code) dbCodeMap.set(s.code.trim().toLowerCase(), info);
      const np = normalizePhoneDigits(s.phone);
      if (np) dbPhoneMap.set(np, info);
      const nn = normalizeArabicText(s.name);
      if (nn && !dbNameMap.has(nn)) dbNameMap.set(nn, info);
    }
  } else if (entityType === 'products') {
    for (const p of existingProducts) {
      const info = { id: p.id, name: p.name, code: p.code };
      if (p.code) dbCodeMap.set(p.code.trim().toLowerCase(), info);
      if (p.barcode) dbBarcodeMap.set(p.barcode.trim().toLowerCase(), info);
      const nn = normalizeArabicText(p.name);
      if (nn && !dbNameMap.has(nn)) dbNameMap.set(nn, info);
    }
  }

  // Batch duplicate tracking
  const batchSeenCode = new Map<string, number>();
  const batchSeenBarcode = new Map<string, number>();
  const batchSeenPhone = new Map<string, number>();
  const batchSeenName = new Map<string, number>();

  const readMapped = (raw: Record<string, any>, fieldKey: string) => {
    if (EXCEL_FORBIDDEN_KEYS.has(fieldKey)) return '';
    if (!Object.prototype.hasOwnProperty.call(mapping, fieldKey)) return '';
    const col = mapping[fieldKey];
    if (!col || EXCEL_FORBIDDEN_KEYS.has(col)) return '';
    if (!Object.prototype.hasOwnProperty.call(raw, col)) return '';
    return raw[col] ?? '';
  };

  return rawRows.map((raw, idx) => {
    const rowIndex = Number(raw.__rowNumber || idx + 2);
    const override = rowOverrides[rowIndex] || {};

    const mapped: Record<string, any> = {};
    for (const spec of EXCEL_FIELD_SPECS[entityType]) {
      const val = override[spec.key] !== undefined ? override[spec.key] : readMapped(raw, spec.key);
      mapped[spec.key] = val === undefined || val === null ? '' : String(val).trim();
    }

    const errors: ExcelImportRowError[] = [];

    const name = String(mapped.name || '').trim();
    if (!name) {
      errors.push({
        field: 'name',
        messageAr: entityType === 'products' ? 'اسم الصنف مطلوب' : entityType === 'suppliers' ? 'اسم المورد مطلوب' : 'اسم العميل مطلوب',
        messageEn: 'Name is required',
      });
    }

    if (entityType === 'customers') {
      const ob = parseStrictNumber(mapped.openingBalance);
      if (!ob.ok) {
        errors.push({ field: 'openingBalance', messageAr: 'الرصيد الافتتاحي غير رقمي', messageEn: 'Opening balance must be a number' });
      }
      const cl = parseStrictNumber(mapped.creditLimit);
      if (!cl.ok || (cl.provided && cl.value < 0)) {
        errors.push({ field: 'creditLimit', messageAr: 'الحد الائتماني يجب أن يكون رقمًا موجباً أو صفراً', messageEn: 'Credit limit must be >= 0' });
      }
      mapped._openingBalanceNum = ob.ok ? ob.value : 0;
      mapped._openingBalanceProvided = ob.provided;
      mapped._creditLimitNum = cl.ok ? cl.value : 0;
      mapped._creditLimitProvided = cl.provided;
      mapped._allowCreditBool = resolveDealingTypeToAllowCredit(mapped.dealingType);
      // Handle Brand Store combined "المحافظة والمنطقة" -> e.g. "القاهرة - مدينة نصر"
      if (mapped.governorate && !mapped.area && /[-–/|،]/.test(mapped.governorate)) {
        const parts = mapped.governorate.split(/[-–/|،]/).map((p: string) => p.trim()).filter(Boolean);
        if (parts.length >= 2) {
          mapped.governorate = parts[0];
          mapped.area = parts.slice(1).join(' - ');
        }
      }
    } else if (entityType === 'suppliers') {
      const ob = parseStrictNumber(mapped.openingBalance);
      if (!ob.ok) {
        errors.push({ field: 'openingBalance', messageAr: 'الرصيد الافتتاحي غير رقمي', messageEn: 'Opening balance must be a number' });
      }
      mapped._openingBalanceNum = ob.ok ? ob.value : 0;
      mapped._openingBalanceProvided = ob.provided;
      if (mapped.governorate && !mapped.area && /[-–/|،]/.test(mapped.governorate)) {
        const parts = mapped.governorate.split(/[-–/|،]/).map((p: string) => p.trim()).filter(Boolean);
        if (parts.length >= 2) {
          mapped.governorate = parts[0];
          mapped.area = parts.slice(1).join(' - ');
        }
      }
    } else if (entityType === 'products') {
      const pp = parseStrictNumber(mapped.purchasePrice);
      const sp = parseStrictNumber(mapped.sellingPrice);
      const wt1 = parseStrictNumber(mapped.wholesaleTier1Price);
      const wt2 = parseStrictNumber(mapped.wholesaleTier2Price);
      const wt3 = parseStrictNumber(mapped.wholesaleTier3Price);
      const qty = parseStrictNumber(mapped.openingQuantity);
      const minS = parseStrictNumber(mapped.minStockLevel);

      if (!pp.ok || (pp.provided && pp.value < 0)) {
        errors.push({ field: 'purchasePrice', messageAr: 'سعر الشراء يجب أن يكون رقماً >= 0', messageEn: 'Invalid purchase price' });
      }
      if (!sp.ok || (sp.provided && sp.value < 0)) {
        errors.push({ field: 'sellingPrice', messageAr: 'سعر البيع يجب أن يكون رقماً >= 0', messageEn: 'Invalid selling price' });
      }
      if (!wt1.ok || (wt1.provided && wt1.value < 0)) {
        errors.push({ field: 'wholesaleTier1Price', messageAr: 'سعر الجملة غير صالح', messageEn: 'Invalid wholesale price' });
      }
      if (!wt2.ok || (wt2.provided && wt2.value < 0)) {
        errors.push({ field: 'wholesaleTier2Price', messageAr: 'سعر نصف الجملة غير صالح', messageEn: 'Invalid half-wholesale price' });
      }
      if (!wt3.ok || (wt3.provided && wt3.value < 0)) {
        errors.push({ field: 'wholesaleTier3Price', messageAr: 'سعر الشريحة الخاصة غير صالح', messageEn: 'Invalid special tier price' });
      }
      if (!qty.ok || (qty.provided && qty.value < 0)) {
        errors.push({ field: 'openingQuantity', messageAr: 'الكمية يجب أن تكون رقماً >= 0', messageEn: 'Invalid opening quantity' });
      }
      if (!minS.ok || (minS.provided && minS.value < 0)) {
        errors.push({ field: 'minStockLevel', messageAr: 'الحد الأدنى يجب أن يكون رقماً >= 0', messageEn: 'Invalid min stock' });
      }
      if (mapped.image && !isSafeImportImageUrl(mapped.image)) {
        errors.push({ field: 'image', messageAr: 'رابط الصورة غير آمن', messageEn: 'Unsafe image URL' });
      }

      mapped._purchasePriceNum = pp.ok ? pp.value : 0;
      mapped._purchasePriceProvided = pp.provided;
      mapped._sellingPriceNum = sp.ok ? sp.value : 0;
      mapped._sellingPriceProvided = sp.provided;
      mapped._openingQuantityNum = qty.ok ? qty.value : 0;
      mapped._openingQuantityProvided = qty.provided;
      mapped._minStockNum = minS.ok ? minS.value : 0;
      mapped._minStockProvided = minS.provided;

      const tiers: WholesalePriceTier[] = [];
      if (wt1.ok && wt1.provided && wt1.value > 0) {
        tiers.push({ id: `tier-1-${rowIndex}`, name: 'جملة', minQty: 1, price: wt1.value });
      }
      if (wt2.ok && wt2.provided && wt2.value > 0) {
        tiers.push({ id: `tier-2-${rowIndex}`, name: 'نصف جملة', minQty: 1, price: wt2.value });
      }
      if (wt3.ok && wt3.provided && wt3.value > 0) {
        tiers.push({ id: `tier-3-${rowIndex}`, name: 'جملة الجملة', minQty: 1, price: wt3.value });
      }
      mapped._wholesaleTiers = tiers;
    }

    // Duplicate Check
    const codeKey = String(mapped.code || '').trim().toLowerCase();
    const barcodeKey = String(mapped.barcode || '').trim().toLowerCase();
    const phoneKey = normalizePhoneDigits(mapped.phone);
    const nameKey = normalizeArabicText(name);

    let dupMatch: { id: string; name: string; code: string } | undefined;
    let duplicateReason: ExcelImportRowCandidate['duplicateReason'];
    let isDuplicateInBatch = false;

    if (codeKey && dbCodeMap.has(codeKey)) {
      dupMatch = dbCodeMap.get(codeKey);
      duplicateReason = 'code';
    } else if (entityType === 'products' && barcodeKey && dbBarcodeMap.has(barcodeKey)) {
      dupMatch = dbBarcodeMap.get(barcodeKey);
      duplicateReason = 'barcode';
    } else if (entityType !== 'products' && phoneKey && dbPhoneMap.has(phoneKey)) {
      dupMatch = dbPhoneMap.get(phoneKey);
      duplicateReason = 'phone';
    } else if (nameKey && dbNameMap.has(nameKey)) {
      dupMatch = dbNameMap.get(nameKey);
      duplicateReason = 'name';
    } else if (
      (codeKey && batchSeenCode.has(codeKey)) ||
      (entityType === 'products' && barcodeKey && batchSeenBarcode.has(barcodeKey)) ||
      (entityType !== 'products' && phoneKey && batchSeenPhone.has(phoneKey)) ||
      (nameKey && batchSeenName.has(nameKey))
    ) {
      isDuplicateInBatch = true;
      duplicateReason = 'batch_duplicate';
    }

    if (codeKey && !batchSeenCode.has(codeKey)) batchSeenCode.set(codeKey, rowIndex);
    if (barcodeKey && !batchSeenBarcode.has(barcodeKey)) batchSeenBarcode.set(barcodeKey, rowIndex);
    if (phoneKey && !batchSeenPhone.has(phoneKey)) batchSeenPhone.set(phoneKey, rowIndex);
    if (nameKey && !batchSeenName.has(nameKey)) batchSeenName.set(nameKey, rowIndex);

    const status: ExcelImportRowCandidate['status'] =
      errors.length > 0
        ? 'invalid'
        : dupMatch || isDuplicateInBatch
        ? 'duplicate'
        : 'valid';

    const defaultAction: ExcelImportRowAction =
      override._action ||
      (status === 'duplicate'
        ? duplicateMode === 'update' && !isDuplicateInBatch
          ? 'update'
          : 'skip'
        : status === 'invalid'
        ? 'skip'
        : 'create');

    return {
      rowIndex,
      raw,
      mapped,
      status,
      errors,
      duplicateReason,
      duplicateMatchId: dupMatch?.id,
      duplicateMatchName: dupMatch?.name,
      duplicateMatchCode: dupMatch?.code,
      isDuplicateInBatch,
      action: defaultAction,
      excluded: Boolean(override._excluded),
    };
  });
}

export function buildBackendImportRows(
  entityType: ExcelImportEntityType,
  candidates: ExcelImportRowCandidate[]
): Array<Record<string, any>> {
  return candidates
    .filter((c) => !c.excluded)
    .map((c) => {
      const m = c.mapped;
      if (entityType === 'customers') {
        return {
          _rowNumber: c.rowIndex,
          _action: c.action,
          name: m.name,
          code: m.code || undefined,
          phone: m.phone || undefined,
          secondaryPhone: m.secondaryPhone || undefined,
          address: m.address || undefined,
          governorate: m.governorate || undefined,
          area: m.area || undefined,
          city: m.city || undefined,
          customerGroup: m.customerGroup || undefined,
          openingBalance: m._openingBalanceProvided ? m._openingBalanceNum : undefined,
          creditLimit: m._creditLimitProvided ? m._creditLimitNum : undefined,
          allowCredit: m.dealingType ? m._allowCreditBool : true,
          dealingType: m.dealingType || undefined,
          notes: m.notes || undefined,
        };
      }
      if (entityType === 'suppliers') {
        return {
          _rowNumber: c.rowIndex,
          _action: c.action,
          name: m.name,
          code: m.code || undefined,
          companyName: m.companyName || undefined,
          phone: m.phone || undefined,
          secondaryPhone: m.secondaryPhone || undefined,
          address: m.address || undefined,
          governorate: m.governorate || undefined,
          area: m.area || undefined,
          openingBalance: m._openingBalanceProvided ? m._openingBalanceNum : undefined,
          contactInfo: m.contactInfo || undefined,
          notes: m.notes || undefined,
        };
      }
      return {
        _rowNumber: c.rowIndex,
        _action: c.action,
        name: m.name,
        code: m.code || undefined,
        barcode: m.barcode || undefined,
        groupName: m.groupName || undefined,
        category: m.category || undefined,
        baseUnit: m.baseUnit || undefined,
        brand: m.brand || undefined,
        purchasePrice: m._purchasePriceProvided ? m._purchasePriceNum : undefined,
        sellingPrice: m._sellingPriceProvided ? m._sellingPriceNum : undefined,
        wholesaleTiers: Array.isArray(m._wholesaleTiers) ? m._wholesaleTiers : [],
        openingQuantity: m._openingQuantityProvided ? m._openingQuantityNum : undefined,
        minStockLevel: m._minStockProvided ? m._minStockNum : undefined,
        image: m.image || undefined,
        notes: m.notes || undefined,
      };
    });
}

function neutralizeExcelFormula(value: unknown): string | number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const s = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(s)) return `'${s}`;
  return s;
}

export async function downloadExcelImportTemplate(
  entityType: ExcelImportEntityType,
  lang: 'ar' | 'en' = 'ar'
): Promise<{ ok: boolean; error?: string }> {
  const specs = EXCEL_FIELD_SPECS[entityType];
  const headers = specs.map((s) => (lang === 'en' ? s.labelEn.replace(' *', '') : s.labelAr.replace(' *', '')));
  const sampleRow = specs.map((s) =>
    neutralizeExcelFormula(lang === 'en' ? s.templateExampleEn ?? '' : s.templateExampleAr ?? '')
  );

  const ws = XLSX.utils.aoa_to_sheet([headers, sampleRow]);
  ws['!cols'] = specs.map((s) => ({ wch: Math.max(18, (s.labelAr.length || 14) + 6) }));
  const wb = XLSX.utils.book_new();
  const sheetTitle =
    entityType === 'customers'
      ? lang === 'en' ? 'Customers' : 'العملاء'
      : entityType === 'suppliers'
      ? lang === 'en' ? 'Suppliers' : 'الموردين'
      : lang === 'en' ? 'Products' : 'الأصناف';
  XLSX.utils.book_append_sheet(wb, ws, sheetTitle);
  const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });

  const filePrefix =
    entityType === 'customers'
      ? 'template_customers'
      : entityType === 'suppliers'
      ? 'template_suppliers'
      : 'template_products';

  return saveAndShareDocument({
    filename: `${filePrefix}_tejarty.xlsx`,
    content: base64,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    title: lang === 'en' ? `Excel Template - ${sheetTitle}` : `نموذج استيراد ${sheetTitle}`,
    isBase64: true,
  });
}

export async function downloadRejectedRowsReport(
  entityType: ExcelImportEntityType,
  candidates: ExcelImportRowCandidate[],
  lang: 'ar' | 'en' = 'ar'
): Promise<{ ok: boolean; error?: string }> {
  const problemRows = candidates.filter((c) => c.status === 'invalid' || c.status === 'duplicate');
  const specs = EXCEL_FIELD_SPECS[entityType];
  const headers = [
    lang === 'en' ? 'Row #' : 'رقم الصف',
    lang === 'en' ? 'Status' : 'الحالة',
    lang === 'en' ? 'Reason / Errors' : 'السبب / الأخطاء',
    ...specs.map((s) => (lang === 'en' ? s.labelEn.replace(' *', '') : s.labelAr.replace(' *', ''))),
  ];

  const rows = problemRows.map((c) => [
    c.rowIndex,
    c.status === 'invalid'
      ? lang === 'en' ? 'Invalid' : 'خاطئ'
      : lang === 'en' ? 'Duplicate' : 'مكرر',
    neutralizeExcelFormula(
      c.status === 'invalid'
        ? c.errors.map((e) => (lang === 'en' ? e.messageEn : e.messageAr)).join(' | ')
        : c.isDuplicateInBatch
        ? lang === 'en' ? 'Duplicate inside file' : 'تكرار داخل الملف'
        : lang === 'en'
        ? `Exists in DB: ${c.duplicateMatchName || ''} (${c.duplicateMatchCode || ''})`
        : `موجود بالنظام: ${c.duplicateMatchName || ''} (${c.duplicateMatchCode || ''})`
    ),
    ...specs.map((s) => neutralizeExcelFormula(c.mapped[s.key] ?? '')),
  ]);

  const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);
  ws['!cols'] = headers.map(() => ({ wch: 20 }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, lang === 'en' ? 'Errors_Report' : 'تقرير_الأخطاء');
  const base64 = XLSX.write(wb, { type: 'base64', bookType: 'xlsx' });

  return saveAndShareDocument({
    filename: `excel_import_issues_${entityType}.xlsx`,
    content: base64,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    title: lang === 'en' ? 'Excel Import Issues Report' : 'تقرير صفوف الأخطاء والتكرارات',
    isBase64: true,
  });
}
