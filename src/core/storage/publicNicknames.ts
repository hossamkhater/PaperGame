/**
 * Curated kid-safe Arabic public nicknames for Phase 5A/5B.
 * Real child names never leave the device; only a curated base + 2-digit suffix is exposed.
 */

export const PUBLIC_NICKNAME_BASES = [
  'صقر الدلتا',
  'نجم الصعيد',
  'بطل النيل',
  'فارس الواحة',
  'شمس القاهرة',
  'أسد الإسكندرية',
  'نسر سيناء',
  'برق القناة',
  'قمر النوبة',
  'سهم الصحراء',
  'موج المتوسط',
  'مرجان البحر الأحمر',
  'نسيم الفيوم',
  'جوهرة أسوان',
  'تاج الأقصر',
  'شعاع الجيزة',
  'ربيع القليوبية',
  'فجر بورسعيد',
  'نسر السويس',
  'درع دمياط',
  'زهرة المنصورة',
  'لؤلؤة رشيد',
  'شهاب طنطا',
  'عصفور الزقازيق',
  'غزال مطروح',
  'فهد الوادي',
  'نور المنيا',
  'بدر أسيوط',
  'سند سوهاج',
  'رعد قنا',
  'نورس العريش',
  'مجد طابا',
  'صفاء سيوة',
  'ربان النهر',
  'كوكب الشرق',
  'نجم الفراعنة',
  'بطل الأهرام',
  'حارس المعبد',
  'قائد الألوان',
  'رسام الخريطة',
] as const;

export type PublicNicknameBase = (typeof PUBLIC_NICKNAME_BASES)[number];

const PUBLIC_NICKNAME_BASE_SET = new Set<string>(PUBLIC_NICKNAME_BASES);

/**
 * Generates a curated kid-safe public nickname formatted as `<base> #<10..99>`.
 */
export function generatePublicNickname(rng: () => number = Math.random): string {
  const rawIdx = Math.floor(Math.max(0, Math.min(0.999999999, rng())) * PUBLIC_NICKNAME_BASES.length);
  const base = PUBLIC_NICKNAME_BASES[rawIdx] ?? PUBLIC_NICKNAME_BASES[0];
  const suffixNum = 10 + Math.floor(Math.max(0, Math.min(0.999999999, rng())) * 90);
  return `${base} #${suffixNum}`;
}

/**
 * Generates a public nickname with a specific chosen curated base and random `#10..99` suffix.
 */
export function buildPublicNicknameWithBase(
  base: string,
  rng: () => number = Math.random
): string {
  const safeBase = isValidPublicNicknameBase(base) ? base : PUBLIC_NICKNAME_BASES[0];
  const suffixNum = 10 + Math.floor(Math.max(0, Math.min(0.999999999, rng())) * 90);
  return `${safeBase} #${suffixNum}`;
}

/**
 * Checks whether a base nickname is in the curated 40-item safe list.
 */
export function isValidPublicNicknameBase(base: string): base is PublicNicknameBase {
  return PUBLIC_NICKNAME_BASE_SET.has(base.trim());
}

/**
 * Checks whether a full nickname strictly matches `<curated base> #<10..99>`.
 */
export function isValidPublicNickname(nickname: string): boolean {
  if (typeof nickname !== 'string') return false;
  const match = nickname.trim().match(/^(.+?)\s+#(\d{2})$/);
  if (!match) return false;
  const [, base, digits] = match;
  const num = Number(digits);
  return isValidPublicNicknameBase(base) && Number.isInteger(num) && num >= 10 && num <= 99;
}

/**
 * Extracts the curated base nickname from a full nickname if valid, else null.
 */
export function extractPublicNicknameBase(nickname: string): PublicNicknameBase | null {
  if (typeof nickname !== 'string') return null;
  const trimmed = nickname.trim();
  if (isValidPublicNicknameBase(trimmed)) return trimmed;
  const match = trimmed.match(/^(.+?)\s+#(\d{2})$/);
  if (!match) return null;
  const base = match[1].trim();
  return isValidPublicNicknameBase(base) ? base : null;
}

/**
 * Normalizes any candidate public nickname against the curated list.
 * Falls back to generating a fresh valid nickname if invalid or empty.
 */
export function normalizePublicNickname(
  candidate: unknown,
  rng: () => number = Math.random
): string {
  if (typeof candidate === 'string' && isValidPublicNickname(candidate)) {
    return candidate.trim();
  }
  return generatePublicNickname(rng);
}

/**
 * Converts Arabic-Indic (`٠-٩`) and Eastern Arabic (`۰-۹`) digits into ASCII `0-9`.
 */
export function normalizeArabicDigits(input: string): string {
  return input
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06f0));
}
