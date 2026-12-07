CREATE TABLE courses (
    course_id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, target_lang TEXT NOT NULL,
    native_lang TEXT NOT NULL, version TEXT NOT NULL, manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)),
    installed_at INTEGER NOT NULL
) STRICT;
CREATE TABLE course_sentences_index (
    course_id TEXT NOT NULL REFERENCES courses ON DELETE CASCADE,
    module_id TEXT NOT NULL, scene_id TEXT NOT NULL, group_id TEXT NOT NULL,
    sentence_id TEXT NOT NULL, it TEXT NOT NULL, zh TEXT NOT NULL,
    grammar_tags_json TEXT NOT NULL CHECK(json_valid(grammar_tags_json)), audio TEXT,
    PRIMARY KEY (course_id, module_id, sentence_id)
) STRICT;
CREATE TABLE grammar_books (
    book_id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, target_lang TEXT NOT NULL,
    native_lang TEXT NOT NULL, manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)), installed_at INTEGER NOT NULL
) STRICT;
CREATE TABLE grammar_chapter_state (
    book_id TEXT NOT NULL REFERENCES grammar_books ON DELETE CASCADE, chapter_id TEXT NOT NULL,
    studied INTEGER NOT NULL DEFAULT 0 CHECK(studied IN (0,1)), user_note TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (book_id, chapter_id)
) STRICT;
CREATE TABLE dict_packs (
    pack_id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, target_lang TEXT NOT NULL,
    native_lang TEXT NOT NULL, manifest_json TEXT NOT NULL CHECK(json_valid(manifest_json)), installed_at INTEGER NOT NULL
) STRICT;
CREATE TABLE custom_word_notes (
    target_lang TEXT NOT NULL, word TEXT NOT NULL, user_note TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (target_lang, word)
) STRICT;
-- User progress can survive removal of the corresponding content pack.
CREATE TABLE srs_cards (
    card_id TEXT PRIMARY KEY NOT NULL, course_id TEXT NOT NULL, module_id TEXT NOT NULL,
    card_type TEXT NOT NULL CHECK(card_type IN ('group','sentence','word')), ref_id TEXT NOT NULL,
    sibling_group_id TEXT, status TEXT NOT NULL CHECK(status IN ('new','learning','review','relearning','graduated')),
    due_at INTEGER, last_review_at INTEGER, fsrs_state_json TEXT NOT NULL CHECK(json_valid(fsrs_state_json)),
    revision INTEGER NOT NULL CHECK(revision>=0),
    UNIQUE (course_id,module_id,card_type,ref_id)
) STRICT;
CREATE INDEX srs_cards_queue ON srs_cards(course_id,status,due_at);
CREATE TABLE sentence_pass (
    course_id TEXT NOT NULL, module_id TEXT NOT NULL, sentence_id TEXT NOT NULL,
    passed INTEGER NOT NULL CHECK(passed IN (0,1)), passed_at INTEGER,
    PRIMARY KEY (course_id,module_id,sentence_id)
) STRICT;
CREATE TABLE notebooks (
    notebook_id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL,
    mode TEXT NOT NULL CHECK(mode IN ('word','sentence','mixed')), course_id TEXT
) STRICT;
INSERT INTO notebooks VALUES ('nb_words','生词本','word',NULL), ('nb_sentences','金句本','sentence',NULL);
CREATE TABLE notebook_items (
    notebook_id TEXT NOT NULL REFERENCES notebooks ON DELETE CASCADE,
    card_id TEXT NOT NULL REFERENCES srs_cards ON DELETE CASCADE,
    added_at INTEGER NOT NULL, PRIMARY KEY (notebook_id,card_id)
) STRICT;
CREATE INDEX notebook_items_card ON notebook_items(card_id);
CREATE TABLE revlog (
    event_id TEXT PRIMARY KEY NOT NULL, card_id TEXT NOT NULL REFERENCES srs_cards ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 4), elapsed_days INTEGER CHECK(elapsed_days>=0),
    scheduled_days REAL NOT NULL CHECK(scheduled_days>0), reviewed_at INTEGER NOT NULL,
    state_before TEXT NOT NULL CHECK(state_before IN ('new','learning','review','relearning')),
    state_after TEXT NOT NULL CHECK(state_after IN ('learning','review','relearning')),
    is_new INTEGER NOT NULL CHECK(is_new IN (0,1)),
    result_json TEXT CHECK(result_json IS NULL OR json_valid(result_json))
) STRICT;
CREATE INDEX revlog_time ON revlog(reviewed_at);
CREATE INDEX revlog_card_time ON revlog(card_id,reviewed_at);
CREATE TABLE srs_settings (
    id INTEGER PRIMARY KEY CHECK(id=1), params_json TEXT NOT NULL CHECK(json_valid(params_json))
) STRICT;
