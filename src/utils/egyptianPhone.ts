export function normalizeEgyptianPhone(raw: unknown): string {
  const ascii = String(raw ?? '').replace(/[٠-٩۰-۹]/g, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
  let digits = ascii.replace(/\D/g, '');
  if (digits.startsWith('0020') && digits.length >= 13) digits = '0' + digits.slice(4);
  else if (digits.startsWith('20') && digits.length >= 12) digits = '0' + digits.slice(2);
  return digits;
}

export function isValidEgyptianPhone(raw: unknown, required = false): boolean {
  const digits = normalizeEgyptianPhone(raw);
  if (!digits) return !required;
  return /^01[0125]\d{8}$/.test(digits);
}

export function getEgyptianPhoneValidationMessage(raw: unknown, required = false): string | null {
  const digits = normalizeEgyptianPhone(raw);
  if (!digits && required) return 'رقم الهاتف مطلوب';
  if (digits && !/^01[0125]\d{8}$/.test(digits)) {
    return 'رقم الهاتف يجب أن يتكون من 11 رقمًا مصريًا صحيحًا (010 أو 011 أو 012 أو 015)';
  }
  return null;
}
