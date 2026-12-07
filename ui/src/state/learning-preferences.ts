import type { StorageAdapter } from '../bridge/web-storage';
import { isRecord } from '../bridge/assets';
import { matchesLanguage, targetLanguage } from './language';
import type { Card, Notebook } from '../types/srs';

export const VOCABULARY_PREFIX = 'lexisdesk_vocab_';
export const STREAM_BOOK_PREFIX = 'LexisDesk::';
const KEY = 'itpk.v1.learning';

export function vocabularyCourseId(lang: string): string {
  return VOCABULARY_PREFIX + targetLanguage(lang).toLowerCase();
}

export function isVocabularyCourse(courseId: string): boolean {
  return courseId.startsWith(VOCABULARY_PREFIX);
}

export type DictionaryScope = { source: string; kind: 'all' | 'query' | 'letter' | 'stars'; value: string };
export type DictionaryDeck = { id: string; title: string; lang: string; scope: DictionaryScope };
type BookOptions = { lang?: string; title?: string; deleted?: boolean };

interface Preferences {
  books: Record<string, BookOptions>;
  enabled: Record<string, boolean>;
  dictionaryDecks: Record<string, DictionaryDeck>;
  courseGroups: Record<string, string[] | null>;
  history: Record<string, string[]>;
  stars: Record<string, string[]>;
  itemEdits: Record<string, { text: string; translation: string; note: string }>;
  activated: { day: number; count: number };
}

export class LearningPreferences {
  constructor(private readonly storage: StorageAdapter) {}

  #read(): Preferences {
    const dictionary = () => Object.create(null);
    const defaults: Preferences = { books: dictionary(), enabled: dictionary(), dictionaryDecks: dictionary(), courseGroups: dictionary(),
      history: dictionary(), stars: dictionary(), itemEdits: dictionary(), activated: { day: -1, count: 0 } };
    try {
      const value: unknown = JSON.parse(this.storage.getItem(KEY) ?? '{}');
      if (isRecord(value)) {
        for (const key of Object.keys(defaults) as (keyof Preferences)[]) {
          if (isRecord(value[key])) Object.assign(defaults[key], value[key]);
        }
      }
    } catch { /* Use empty preferences. */ }
    return defaults;
  }

  #update(update: (state: Preferences) => void): void {
    const state = this.#read();
    update(state);
    this.storage.setItem(KEY, JSON.stringify(state));
  }

  book(book: Notebook): BookOptions { return this.#read().books[book.notebookId] ?? {}; }

  updateBook(id: string, patch: BookOptions): void {
    this.#update(({ books }) => { books[id] = { ...books[id], ...patch }; });
  }

  isEnabled(id: string, fallback = false): boolean { return this.#read().enabled[id] ?? fallback; }
  setEnabled(id: string, value: boolean): void {
    this.#update(({ enabled }) => { enabled[id] = value; });
  }

  groupScope(id: string): string[] | null | undefined { return this.#read().courseGroups[id]; }
  includeCourseGroups(id: string, cardIds: readonly string[] | null): void {
    this.#update(({ courseGroups }) => {
      const before = courseGroups[id];
      courseGroups[id] = cardIds === null || before === null ? null : [...new Set([...(before ?? []), ...cardIds])];
    });
  }

  dictionaries(lang: string): DictionaryDeck[] {
    return Object.values(this.#read().dictionaryDecks).filter((deck) => matchesLanguage(deck.lang, lang));
  }

  saveDictionary(lang: string, title: string, scope: DictionaryScope): DictionaryDeck {
    const id = 'dictionary:' + JSON.stringify([lang, scope.source, scope.kind, scope.value]);
    const deck = { id, title, lang, scope };
    this.#update(({ dictionaryDecks, enabled }) => { dictionaryDecks[id] = deck; enabled[id] = true; });
    return deck;
  }

  history(lang: string): string[] { return this.#read().history[lang] ?? []; }
  addHistory(lang: string, query: string): void {
    const text = query.trim().slice(0, 120);
    if (!text) return;
    this.#update(({ history }) => {
      history[lang] = [text, ...(history[lang] ?? []).filter((item) => item !== text)].slice(0, 24);
    });
  }

  clearHistory(lang: string): void { this.#update(({ history }) => { delete history[lang]; }); }
  stars(lang: string): Set<string> { return new Set(this.#read().stars[lang] ?? []); }
  toggleStar(lang: string, key: string): boolean {
    let starred = false;
    this.#update(({ stars }) => {
      const entries = new Set(stars[lang]);
      if (!entries.delete(key)) { entries.add(key); starred = true; }
      stars[lang] = [...entries];
    });
    return starred;
  }

  itemEdit(bookId: string, cardId: string) { return this.#read().itemEdits[JSON.stringify([bookId, cardId])]; }
  setItemEdit(bookId: string, cardId: string, value: NonNullable<ReturnType<LearningPreferences['itemEdit']>> | null): void {
    this.#update(({ itemEdits }) => {
      const key = JSON.stringify([bookId, cardId]);
      if (value) itemEdits[key] = value;
      else delete itemEdits[key];
    });
  }

  activated(day: number): number {
    const value = this.#read().activated;
    return value.day === day ? value.count : 0;
  }
  recordActivation(day: number): void {
    this.#update((state) => {
      const value = state.activated;
      state.activated = { day, count: (value.day === day ? value.count : 0) + 1 };
    });
  }
}

export function notebookForLanguage(
  book: Notebook, preferences: LearningPreferences, lang: string, courseLang: (id: string) => unknown,
): Notebook[] {
  const options = preferences.book(book);
  if (options.deleted || book.name.startsWith(STREAM_BOOK_PREFIX)
    || !matchesLanguage(book.courseId ? courseLang(book.courseId) : options.lang, lang)) return [];
  return [{ ...book, mode: normalizeNotebookMode(book.mode),
    name: notebookDisplayName(options.title ?? book.name) }];
}

export function normalizeNotebookMode(mode: Notebook['mode'] | 'quote'): Notebook['mode'] {
  return mode === 'quote' ? 'sentence' : mode;
}

export function notebookDisplayName(name: string): string {
  return name.replaceAll('\u91d1\u53e5\u672c', '句子本');
}

export function cardLanguage(card: Pick<Card, 'meta' | 'courseId'>, courseLang: (id: string) => unknown): string {
  const meta = isRecord(card.meta) ? card.meta : {};
  const derived = isVocabularyCourse(card.courseId) ? card.courseId.slice(VOCABULARY_PREFIX.length) : undefined;
  return targetLanguage(courseLang(card.courseId) ?? meta.targetLang ?? derived);
}
