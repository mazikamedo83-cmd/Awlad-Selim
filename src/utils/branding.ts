export const OFFICIAL_LOGO_PATH = '/tejarty-store-logo.png';

export const COMPANY_NAME_AR = 'تجارتي ستور';
export const COMPANY_NAME_EN = 'TEJARTY STORE';
export const COMPANY_SHORT_AR = 'تجارتي ستور';
export const COMPANY_SHORT_EN = 'TEJARTY STORE';

export const COMPANY_FULL_NAME_AR = 'شركة تجارتي ستور لتجارة الجملة والتوزيع';
export const COMPANY_FULL_NAME_EN = 'TEJARTY STORE - Wholesale & Distribution';

export const COMPANY_SLOGAN_AR = 'كل احتياجات تجارتك في مكان واحد';
export const COMPANY_SLOGAN_EN = 'All your trade needs in one place';

export const MARKETING_HIGHLIGHTS_AR = ['أسعار تنافسية', 'سرعة التوصيل', 'تجارة الجملة والتوزيع'] as const;
export const MARKETING_HIGHLIGHTS_EN = ['Competitive Prices', 'Fast Delivery', 'Wholesale & Distribution'] as const;

const LEGACY_OR_DEFAULT_COMPANY_REGEX =
  /^(?:awlad\s*selim.*|أولاد\s*سليم.*|شركة\s*أولاد\s*سليم.*|al\s*mostakbal(?:\s*wholesale\s*trading)?|شركة\s*المستقبل(?:\s*لتجارة\s*الجملة)?|تجارتي|شركة\s*تجارتي(?:\s*لتجارة\s*الجملة)?|tejarty)$/i;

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

  if (/^(?:تجارتي\s*ستور|شركة\s*تجارتي\s*ستور\s*لتجارة\s*الجملة\s*والتوزيع|tejarty\s*store)$/i.test(trimmed)) {
    return isEnglish ? COMPANY_NAME_EN : COMPANY_NAME_AR;
  }

  return trimmed;
}
