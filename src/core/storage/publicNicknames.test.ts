import { describe, expect, it } from 'vitest';
import {
  buildPublicNicknameWithBase,
  extractPublicNicknameBase,
  generatePublicNickname,
  isValidPublicNickname,
  isValidPublicNicknameBase,
  normalizeArabicDigits,
  normalizePublicNickname,
  PUBLIC_NICKNAME_BASES,
} from './publicNicknames';

describe('publicNicknames', () => {
  it('contains 40 distinct curated Arabic kid-safe base nicknames', () => {
    expect(PUBLIC_NICKNAME_BASES.length).toBe(40);
    expect(new Set(PUBLIC_NICKNAME_BASES).size).toBe(40);
    for (const base of PUBLIC_NICKNAME_BASES) {
      expect(isValidPublicNicknameBase(base)).toBe(true);
    }
  });

  it('generates valid nicknames with a 2-digit 10..99 suffix', () => {
    const first = generatePublicNickname(() => 0);
    const last = generatePublicNickname(() => 0.999);

    expect(first).toBe(`${PUBLIC_NICKNAME_BASES[0]} #10`);
    expect(last).toBe(`${PUBLIC_NICKNAME_BASES[39]} #99`);
    expect(isValidPublicNickname(first)).toBe(true);
    expect(isValidPublicNickname(last)).toBe(true);
  });

  it('rejects arbitrary free-form nicknames not on the curated list', () => {
    expect(isValidPublicNickname('اسم عشوائي #42')).toBe(false);
    expect(isValidPublicNickname('صقر الدلتا #05')).toBe(false);
    expect(isValidPublicNickname('صقر الدلتا #100')).toBe(false);
    expect(isValidPublicNickname('صقر الدلتا')).toBe(false);

    const normalized = normalizePublicNickname('custom name #42', () => 0);
    expect(normalized).toBe(`${PUBLIC_NICKNAME_BASES[0]} #10`);
  });

  it('builds and extracts valid curated bases cleanly', () => {
    const built = buildPublicNicknameWithBase('نجم الصعيد', () => 0.5);
    expect(built).toBe('نجم الصعيد #55');
    expect(isValidPublicNickname(built)).toBe(true);
    expect(extractPublicNicknameBase(built)).toBe('نجم الصعيد');
    expect(extractPublicNicknameBase('غير موجود #12')).toBeNull();
  });

  it('normalizes Arabic-Indic and Eastern Arabic digits to ASCII digits', () => {
    expect(normalizeArabicDigits('٥٦')).toBe('56');
    expect(normalizeArabicDigits(' ١٢٣٤٥٦٧٨٩٠ ')).toBe(' 1234567890 ');
    expect(normalizeArabicDigits('۷۸')).toBe('78');
  });
});
