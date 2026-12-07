/** Normalize standalone course assets and the chapter-three dictionary overlay. */
import type { AudioAsset, CourseManifest, DictEntry, DictPack, GrammarBook, ModuleData, WordbookPack } from '../types/content';
import { canonicalLanguage, matchesLanguage, targetLanguage } from '../state/language';

export const BUILTIN_GRAMMAR_PATH = 'grammar/it_grammar_a1_b2_v1.json';
export const COURSE_MANIFEST_FILE = 'course.manifest.json';
export const COURSE_DICT_FILE = 'dict_overlay.json';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function asCourseManifest(value: unknown): CourseManifest | null {
  if (!isRecord(value) || value.format !== 'itpk.course' || value.schemaVersion !== 1) return null;
  for (const key of ['courseId', 'title', 'nativeLang', 'version'] as const) {
    if (typeof value[key] !== 'string' || value[key].trim() === '') return null;
  }
  if (value.modules !== undefined && (!Array.isArray(value.modules) || value.modules.some((entry) =>
    !isRecord(entry) || typeof entry.id !== 'string' || typeof entry.dataPath !== 'string'))) return null;
  return { ...value, targetLang: targetLanguage(value.targetLang) } as CourseManifest;
}

export function asGrammarBook(value: unknown): GrammarBook | null {
  if (!isRecord(value) || value.format !== 'itpk.grammar-book' || value.schemaVersion !== 1
      || typeof value.bookId !== 'string' || !Array.isArray(value.chapters)) return null;
  return { ...value, targetLang: targetLanguage(value.targetLang) } as GrammarBook;
}

const nonemptyText = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const nullableText = (value: unknown) => value === null || typeof value === 'string';

function isWordbookPack(value: unknown): value is WordbookPack {
  return isRecord(value) && value.format === 'itpk.wordbook-pack' && value.schemaVersion === 1
    && nonemptyText(value.packId) && nonemptyText(value.title)
    && !!canonicalLanguage(value.targetLang) && !!canonicalLanguage(value.nativeLang)
    && Array.isArray(value.wordbooks) && value.wordbooks.every((book) =>
      isRecord(book) && nonemptyText(book.id) && nonemptyText(book.title)
      && typeof book.description === 'string' && /^[ABC][12]$/.test(String(book.level))
      && !!canonicalLanguage(book.targetLang) && matchesLanguage(book.targetLang, String(value.targetLang))
      && Array.isArray(book.entries) && book.entries.every((entry) =>
        isRecord(entry) && nonemptyText(entry.word)
        && (typeof entry.zh === 'string' || Array.isArray(entry.zh) && entry.zh.every((gloss) => typeof gloss === 'string'))
        && ['lemma', 'pos', 'ipa', 'note', 'moduleId', 'sceneId'].every((key) => nullableText(entry[key]))
        && (nullableText(entry.audio) || isRecord(entry.audio) && typeof entry.audio.src === 'string')));
}

export function parseWordbookPacks(value: unknown, lang?: string): WordbookPack[] {
  return (Array.isArray(value) ? value : [value]).filter(isWordbookPack)
    .filter((pack) => lang === undefined || matchesLanguage(pack.targetLang, lang));
}

export function asModuleData(value: unknown): ModuleData {
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.scenes)) {
    throw new TypeError('Invalid module data');
  }
  return value as ModuleData;
}

function normalizedSense(word: string, value: Record<string, unknown>): DictEntry {
  const entry: DictEntry = { word };
  const strings = {
    lemma: ['lemma', 'of'], pos: ['pos', 'p'], gender: ['gender', 'g'], article: ['article'], ipa: ['ipa'],
    audio: ['audio', 'audioUrl'], formOf: ['formOf', 'of'], formDescription: ['formDescription', 'fd'],
    formDescriptionEn: ['formDescriptionEn', 'fe'], alternativeOf: ['alternativeOf', 'alt'], note: ['note'],
  } as const;
  for (const key of Object.keys(strings) as (keyof typeof strings)[]) {
    const text = strings[key].map((source) => value[source]).find((item) => typeof item === 'string');
    if (typeof text === 'string') entry[key] = text;
  }
  const lists = { zh: ['zh'], en: ['en', 'gl'], forms: ['forms', 'fm'], examples: ['examples'] } as const;
  for (const key of Object.keys(lists) as (keyof typeof lists)[]) {
    const list = lists[key].map((source) => value[source]).find((item) => Array.isArray(item) || typeof item === 'string');
    if (Array.isArray(list)) entry[key] = list.filter((item): item is string => typeof item === 'string');
    if (typeof list === 'string' && list) entry[key] = [list];
  }
  return entry;
}

export function asDictPack(value: unknown, courseId?: string): DictPack | null {
  if (!isRecord(value)) return null;
  if (value.format === 'itpk.dict-pack' && value.schemaVersion === 1 && Array.isArray(value.entries)
      && typeof value.packId === 'string' && typeof value.title === 'string') {
    const pack = value as DictPack;
    return {
      ...pack,
      entries: value.entries.flatMap((entry) => isRecord(entry) && typeof entry.word === 'string'
        ? [normalizedSense(entry.word, entry)] : []),
    };
  }
  if (!courseId || !isRecord(value.e)) return null;
  const entries = Object.entries(value.e).flatMap(([word, senses]) => Array.isArray(senses)
    ? senses.filter(isRecord).map((sense) => normalizedSense(word, sense)) : []);
  return {
    format: 'itpk.dict-pack', schemaVersion: 1, packId: `${courseId}.overlay`,
    title: '课程词典', courseId, entries,
    ...(typeof value.source === 'string' ? { source: value.source } : {}),
    ...(typeof value.license === 'string' ? { license: value.license } : {}),
  };
}

export function audioPath(audio: AudioAsset | null | undefined): string | null {
  if (typeof audio === 'string') return audio || null;
  return audio && audio.present !== false ? audio.src || null : null;
}

export function httpAudioUrl(path: string): string | null {
  if (!/^https?:\/\//i.test(path)) return null;
  try {
    const url = new URL(path);
    return url.username || url.password ? null : url.href;
  } catch {
    return null;
  }
}

export function encodeAssetPath(path: string): string {
  const parts = path.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\\%:#?\u0000-\u001f]/u.test(part))) {
    throw new TypeError('Invalid relative asset path');
  }
  return parts.map((part) => encodeURIComponent(part)).join('/');
}

export function staticAssetUrl(path: string, baseUrl?: string): string {
  const encoded = encodeAssetPath(path);
  const base = baseUrl ?? (typeof document === 'undefined' ? undefined : document.baseURI);
  return base ? new URL(encoded, base).href : `/${encoded}`;
}

export function courseAssetPath(courseId: string, relativePath: string): string {
  if (!/^[\w.-]+$/.test(courseId) || courseId === '.' || courseId === '..') throw new TypeError('Invalid course asset ID');
  return `courses/${courseId}/${relativePath}`;
}

export function webAudioUrl(courseId: string, relativePath: string, baseUrl?: string): string | null {
  const path = relativePath.trim().replace(/^\.\//, '');
  if (!path) return null;
  const remote = httpAudioUrl(path);
  if (remote) return remote;
  const local = path.replace(/^\/(audio\/)/, '$1');
  try {
    // The bundled chapter-three paths are relative to the app-wide audio folder.
    const asset = courseId === 'it_daily_b1_v01' && /^audio\//.test(local) || path.startsWith('/audio/')
      ? local
      : courseAssetPath(courseId, local);
    return staticAssetUrl(asset, baseUrl);
  } catch {
    return null;
  }
}

export async function fetchAssetJson(
  fetcher: typeof fetch | undefined, path: string, baseUrl?: string,
): Promise<unknown> {
  if (!fetcher) return null;
  const response = await fetcher(staticAssetUrl(path, baseUrl));
  if (response.status === 404 || response.status === 410) return null;
  if (!response.ok) throw new Error(`Asset request failed (${response.status}): ${path}`);
  // A static host may return its SPA document for absent JSON files.
  if (response.headers.get('content-type')?.includes('text/html')) return null;
  return response.json();
}
