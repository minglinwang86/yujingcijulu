export const DEFAULT_TARGET_LANG = 'it-IT';

const commonLanguages = new Map([
  ['it-IT', '意大利语'], ['en-US', '英语'], ['fr-FR', '法语'],
  ['es-ES', '西班牙语'], ['de-DE', '德语'], ['ja-JP', '日语'],
]);

export function canonicalLanguage(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  try { return Intl.getCanonicalLocales(value.trim())[0]; }
  catch { return undefined; }
}

export function targetLanguage(value: unknown): string {
  return canonicalLanguage(value) ?? DEFAULT_TARGET_LANG;
}

export function matchesLanguage(contentLang: unknown, selected: string): boolean {
  return targetLanguage(contentLang) === targetLanguage(selected);
}

export function languageOptions(languages: readonly unknown[]): [string, string][] {
  const options = new Map(commonLanguages);
  const names = new Intl.DisplayNames(['zh-CN'], { type: 'language' });
  for (const value of languages) {
    const lang = canonicalLanguage(value);
    if (lang && !options.has(lang)) {
      const label = names.of(lang) ?? lang;
      options.set(lang, [...options.values()].includes(label) ? label + ' (' + lang + ')' : label);
    }
  }
  return [...options];
}

export const TOC_LEVELS = [[1, '仅 1 级'], [2, '展开至 2 级'], [3, '全部 3 级']] as const;
export type TocLevel = (typeof TOC_LEVELS)[number][0];

export function tocNodeOpen(level: TocLevel, depth: 1 | 2): boolean {
  return level > depth;
}
