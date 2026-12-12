export const OFFICIAL_LOGO_PATH = '/mostakbal-logo.png';

export const COMPANY_NAME_AR = 'شركة المستقبل لتجارة الجملة';
export const COMPANY_NAME_EN = 'AL MOSTAKBAL WHOLESALE TRADING';
export const COMPANY_SHORT_AR = 'شركة المستقبل لتجارة الجملة';
export const COMPANY_SHORT_EN = 'AL MOSTAKBAL WHOLESALE TRADING';

const LEGACY_OR_DEFAULT_COMPANY_REGEX =
  /^(?:awlad\s*selim.*|أولاد\s*سليم.*|شركة\s*أولاد\s*سليم.*|al\s*mostakbal(?:\s*wholesale\s*trading)?|شركة\s*المستقبل(?:\s*لتجارة\s*الجملة)?)$/i;

export function resolveDisplayCompanyName(
  rawCompanyName?: string | null,
  lang: 'ar' | 'en' | string = 'ar'
): string {
  const normalizedLang = String(lang || 'ar').toLowerCase();
  const isEnglish = normalizedLang.startsWith('en');
  const trimmed = String(rawCompanyName || '').trim();

  if (!trimmed || LEGACY_OR_DEFAULT_COMPANY_REGEX.test(trimmed)) {
    return isEnglish ? COMPANY_NAME_EN : COMPANY_NAME_AR;
  }

  return trimmed;
}
