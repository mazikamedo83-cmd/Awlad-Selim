export const OFFICIAL_LOGO_PATH = '/mostakbal-logo.png';

export const COMPANY_NAME_AR = 'شركة المستقبل لتجارة الجملة';
export const COMPANY_NAME_EN = 'AL MOSTAKBAL WHOLESALE TRADING';

export const COMPANY_SHORT_AR = 'شركة المستقبل';
export const COMPANY_SHORT_EN = 'AL MOSTAKBAL';

export const COMPANY_SUBTITLE_AR = 'لتجارة الجملة — المحاسبة وإدارة الأعمال';
export const COMPANY_SUBTITLE_EN = 'Wholesale Trading — Accounting & ERP';

export const COMPANY_FULL_TITLE_AR = 'شركة المستقبل لتجارة الجملة - المحاسبة وإدارة الأعمال';
export const COMPANY_FULL_TITLE_EN = 'AL MOSTAKBAL WHOLESALE TRADING - Accounting & ERP';

const LEGACY_DEFAULT_COMPANY_NAMES = new Set([
  'أولاد سليم',
  'مؤسسة أولاد سليم',
  'مؤسسة أولاد سليم للتجارة',
  'مؤسسة أولاد سليم للتجارة والتوزيع',
  'أولاد سليم للتجارة والتوزيع',
  'أولاد سليم لتجارة المواد الغذائية بالجملة',
  'مؤسسة أولاد سليم لتجارة المواد الغذائية بالجملة',
  'أولاد سليم للمحاسبة وإدارة الأعمال',
  'شركة أولاد سليم',
  'awlad selim',
  'awlad selim erp',
  'awlad selim server',
  'awlad selim wholesale food trading',
]);

/**
 * Resolves the commercial company name shown in headers, dashboards, invoices, and reports.
 * Leaves any custom user-entered business name intact, while upgrading legacy factory-default
 * strings or blank values to the official Al Mostakbal brand name.
 */
export function resolveDisplayCompanyName(
  rawCompanyName?: string | null,
  lang: 'ar' | 'en' = 'ar'
): string {
  const trimmed = String(rawCompanyName || '').trim();
  const fallback = lang === 'en' ? COMPANY_NAME_EN : COMPANY_NAME_AR;
  if (!trimmed) return fallback;
  if (LEGACY_DEFAULT_COMPANY_NAMES.has(trimmed.toLowerCase())) {
    return fallback;
  }
  return trimmed;
}
