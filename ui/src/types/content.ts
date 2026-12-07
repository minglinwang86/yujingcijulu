/** Static course, grammar, and dictionary asset formats. */
export type CefrLevel = 'A1' | 'A2' | 'B1' | 'B2' | 'C1' | 'C2';

export type CourseManifest = {
  format: 'itpk.course';
  schemaVersion: 1;
  courseId: string;
  title: string;
  targetLang: string;
  nativeLang: string;
  version: string;
  modules?: ModuleMeta[];
  subtitle?: string;
  levelRange?: CefrLevel[];
  author?: string;
  license?: string;
  defaultAddress?: string;
  grammarBookId?: string;
  dictPath?: string;
  stats?: { modules: number; scenes: number; sentences: number; vocab: number };
};

export type ModuleMeta = {
  id: string;
  order: number;
  title: string;
  level?: string;
  dataPath: string;
  sentenceCount: number;
  sceneCount: number;
  groupCount?: number;
};

export type ContentReference = { label: string; url: string };
export type AudioAsset = string | {
  src: string;
  present?: boolean;
  say?: string;
  voiceName?: string | null;
  voiceGender?: string | null;
};

export type ModuleData = {
  schemaVersion: 1;
  courseId?: string;
  module?: {
    key: string;
    no?: number;
    title: string;
    positioning?: string;
    defaultAddress?: string;
    contentVersion?: string;
    audioEngine?: { engine: string; model: string } | null;
    builtAt?: string | null;
    sources?: { path: string; sha256: string }[];
  };
  moduleId?: string;
  stats?: {
    scenes: number; groups: number; sentences: number; withAudio?: number;
    withBreakdown?: number; vocabTables?: number; vocabRows?: number; vocabAudio?: number;
  };
  scenes: SceneData[];
  references?: ModuleReference[];
  dict?: CompactDictionary;
};

export type SceneData = {
  id: string;
  title: string;
  titleIt?: string | null;
  flags?: { priority: boolean; optional: boolean };
  intro?: string | null;
  vocab: VocabRow[];
  groups: GroupData[];
};

export type VocabRow = {
  term: string;
  article?: string | null;
  lemma: string;
  pos?: string;
  posRaw?: string;
  gender?: string | null;
  plural?: boolean;
  zh: string;
  tip?: string | null;
  audio?: AudioAsset | null;
};

export type GroupData = {
  id: string;
  ordinal?: string | null;
  title: string;
  declaredCount?: number | null;
  tier?: string | null;
  sentences: SentenceData[];
};

export type SentenceData = {
  id: string;
  seq?: number;
  it: string;
  zh: string;
  role?: string;
  roleRaw?: string;
  dir?: string;
  address?: string | null;
  addressRaw?: string | null;
  tip?: string | null;
  register?: string;
  note?: string;
  audio?: AudioAsset | null;
  breakdown?: BreakdownChunk[] | null;
  grammar_breakdown?: BreakdownChunk[] | null;
  grammarTags?: string[];
  q?: string;
};

export type BreakdownChunk = { text: string; note: string };
export type ModuleReference = { sceneId: string | null; title: string; headers: string[]; rows: string[][] };

export type GrammarBook = {
  format: 'itpk.grammar-book';
  schemaVersion: 1;
  bookId: string;
  packId?: string;
  title: string;
  targetLang: string;
  nativeLang: string;
  levels?: CefrLevel[];
  categories?: { id: string; label: string }[];
  sourceUrl?: string;
  chapters: GrammarChapter[];
  modules?: { id: string; title: string; level: CefrLevel; markdown: string; summary?: string; references?: ContentReference[] }[];
};

export type GrammarExample = {
  id?: string;
  source?: string;
  moduleId?: string;
  it: string;
  zh: string;
  audioRel?: string | null;
  note?: string;
};

export type GrammarChapter = {
  id: string;
  order?: number;
  level?: CefrLevel;
  category?: string;
  title?: string;
  summary?: string;
  englishBridge?: string;
  markdown?: string;
  sections?: (
    | { type: 'prose'; text: string }
    | { type: 'pitfall'; title: string; text: string }
    | { type: 'table'; headers: string[]; rows: string[][] }
  )[];
  examples?: GrammarExample[];
  courseExamples?: GrammarExample[];
  grammarTags?: string[];
  references?: ContentReference[];
};

export type DictPack = {
  format: 'itpk.dict-pack';
  schemaVersion: 1;
  packId: string;
  title: string;
  entries: DictEntry[];
  targetLang?: string;
  nativeLang?: string;
  courseId?: string;
  license?: string;
  source?: string;
  sourceUrl?: string;
};

export type DictEntry = {
  word: string;
  lemma?: string;
  pos?: string;
  gender?: string;
  article?: string;
  ipa?: string;
  zh?: string[];
  en?: string[];
  forms?: string[];
  examples?: string[];
  note?: string;
  audio?: string;
  formOf?: string;
  formDescription?: string;
  formDescriptionEn?: string;
  alternativeOf?: string;
};

export type WordbookEntry = {
  word: string;
  lemma: string | null;
  pos: string | null;
  ipa: string | null;
  zh: string | string[];
  note: string | null;
  audio: AudioAsset | null;
  moduleId: string | null;
  sceneId: string | null;
};

export type DefaultWordbook = {
  id: string;
  level: CefrLevel;
  title: string;
  description: string;
  targetLang: string;
  entries: WordbookEntry[];
};

export type WordbookPack = {
  format: 'itpk.wordbook-pack';
  schemaVersion: 1;
  packId: string;
  targetLang: string;
  nativeLang: string;
  title: string;
  wordbooks: DefaultWordbook[];
};

export type PhraseEntry = {
  id: string;
  it: string;
  zh: string;
  level: CefrLevel;
  register: string;
  exampleIt: string;
  exampleZh: string;
  note: string;
};

export type PhraseGroup = {
  id: string;
  title: string;
  level: string;
  phrases: PhraseEntry[];
};

export type PhrasePack = {
  format: 'itpk.phrase-pack';
  schemaVersion: 1;
  packId: string;
  targetLang: string;
  nativeLang: string;
  title: string;
  groups: PhraseGroup[];
};

export type CompactDictEntry = {
  p: string; g?: string; ipa?: string; fm?: string; gl?: string[];
  of?: string; fd?: string; fe?: string; alt?: string;
};

export type CompactDictionary = {
  source?: string;
  license?: string;
  coverage?: Record<string, number>;
  e: Record<string, CompactDictEntry[]>;
};
