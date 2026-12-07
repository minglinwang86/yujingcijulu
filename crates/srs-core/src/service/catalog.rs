//! Package catalogs, chapter state, and grammar-tag lookup.

use super::{StudyService, identifier, require_course, required_text};
use crate::{Error, Result, fsrs, invalid, models::*};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

impl StudyService {
    pub fn register_course(&self, manifest: &Value, now: Timestamp) -> Result<Package> {
        let id = validate_manifest(manifest, "itpk.course", "courseId", now)?;
        let version = field(manifest, "version")?;
        self.write(|tx| {
            tx.execute("INSERT INTO courses VALUES (?1,?2,?3,?4,?5,?6,?7)
                ON CONFLICT(course_id) DO UPDATE SET title=excluded.title,target_lang=excluded.target_lang,
                native_lang=excluded.native_lang,version=excluded.version,manifest_json=excluded.manifest_json,
                installed_at=excluded.installed_at",
                params![id, field(manifest,"title")?, field(manifest,"targetLang")?, field(manifest,"nativeLang")?,
                    version, serde_json::to_string(manifest)?, now])?;
            Ok(Package { manifest: manifest.clone(), installed_at: now })
        })
    }

    pub fn list_courses(&self) -> Result<Vec<Package>> {
        list_packages(
            &*self.connection()?,
            "SELECT manifest_json,installed_at FROM courses ORDER BY course_id",
        )
    }

    pub fn remove_course(&self, course_id: &str, keep_progress: bool) -> Result<bool> {
        self.write(|tx| {
            let removed = tx.execute("DELETE FROM courses WHERE course_id=?1", [course_id])? != 0;
            if !keep_progress {
                tx.execute("DELETE FROM srs_cards WHERE course_id=?1", [course_id])?;
                tx.execute("DELETE FROM sentence_pass WHERE course_id=?1", [course_id])?;
                tx.execute("DELETE FROM notebooks WHERE course_id=?1", [course_id])?;
            }
            Ok(removed)
        })
    }

    /// Replaces the light index for one module, including an empty replacement.
    pub fn index_course_sentences(
        &self,
        course_id: &str,
        module_id: &str,
        sentences: &[IndexedSentence],
    ) -> Result<usize> {
        identifier(module_id, "module ID")?;
        self.write(|tx| {
            require_course(tx, course_id)?;
            tx.execute(
                "DELETE FROM course_sentences_index WHERE course_id=?1 AND module_id=?2",
                params![course_id, module_id],
            )?;
            let mut insert = tx.prepare(
                "INSERT INTO course_sentences_index VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            )?;
            for sentence in sentences {
                if sentence.module_id != module_id {
                    return Err(invalid("sentence module does not match the indexed module"));
                }
                required_text(&sentence.sentence_id, "sentence ID")?;
                required_text(&sentence.scene_id, "scene ID")?;
                required_text(&sentence.group_id, "group ID")?;
                for tag in &sentence.grammar_tags {
                    required_text(tag, "grammar tag")?;
                }
                insert.execute(params![
                    course_id,
                    module_id,
                    sentence.scene_id,
                    sentence.group_id,
                    sentence.sentence_id,
                    sentence.it,
                    sentence.zh,
                    serde_json::to_string(&sentence.grammar_tags)?,
                    sentence.audio
                ])?;
            }
            Ok(sentences.len())
        })
    }

    pub fn register_grammar_book(&self, manifest: &Value, now: Timestamp) -> Result<Package> {
        let id = validate_manifest(manifest, "itpk.grammar-book", "bookId", now)?;
        let chapters = manifest["chapters"]
            .as_array()
            .ok_or_else(|| invalid("chapters must be an array"))?;
        let mut ids = std::collections::HashSet::new();
        for chapter in chapters {
            let id = field(chapter, "id")?;
            identifier(id, "chapter ID")?;
            if !ids.insert(id) {
                return Err(invalid(format!("duplicate chapter ID {id}")));
            }
        }
        self.write(|tx| register_language_package(tx, "grammar_books", id, manifest, now))
    }

    pub fn list_grammar_books(&self) -> Result<Vec<Package>> {
        list_packages(
            &*self.connection()?,
            "SELECT manifest_json,installed_at FROM grammar_books ORDER BY book_id",
        )
    }

    pub fn get_chapter_state(&self, book_id: &str, chapter_id: &str) -> Result<ChapterState> {
        let conn = self.connection()?;
        require_chapter(&conn, book_id, chapter_id)?;
        Ok(conn.query_row("SELECT studied,user_note FROM grammar_chapter_state WHERE book_id=?1 AND chapter_id=?2",
            params![book_id,chapter_id], |row| Ok(ChapterState { studied: row.get(0)?, user_note: row.get(1)? }))
            .optional()?.unwrap_or_else(|| ChapterState { studied: false, user_note: String::new() }))
    }

    pub fn set_chapter_studied(
        &self,
        book_id: &str,
        chapter_id: &str,
        studied: bool,
    ) -> Result<()> {
        self.write(|tx| {
            require_chapter(tx, book_id, chapter_id)?;
            tx.execute(
                "INSERT INTO grammar_chapter_state (book_id,chapter_id,studied) VALUES (?1,?2,?3)
                ON CONFLICT(book_id,chapter_id) DO UPDATE SET studied=excluded.studied",
                params![book_id, chapter_id, studied],
            )?;
            Ok(())
        })
    }

    pub fn save_chapter_note(&self, book_id: &str, chapter_id: &str, note: &str) -> Result<()> {
        self.write(|tx| {
            require_chapter(tx, book_id, chapter_id)?;
            tx.execute(
                "INSERT INTO grammar_chapter_state (book_id,chapter_id,user_note) VALUES (?1,?2,?3)
                ON CONFLICT(book_id,chapter_id) DO UPDATE SET user_note=excluded.user_note",
                params![book_id, chapter_id, note],
            )?;
            Ok(())
        })
    }

    /// Finds sentences that match any requested tag. None searches all installed courses.
    pub fn find_linked_sentences(
        &self,
        course_id: Option<&str>,
        grammar_tags: &[String],
        limit: u32,
    ) -> Result<Vec<LinkedSentence>> {
        let conn = self.connection()?;
        if let Some(id) = course_id {
            require_course(&conn, id)?;
        }
        let mut stmt = conn.prepare(
            "SELECT s.course_id,s.module_id,s.scene_id,s.group_id,s.sentence_id,
            s.it,s.zh,s.grammar_tags_json,s.audio FROM course_sentences_index AS s
            WHERE (?1 IS NULL OR s.course_id=?1) AND EXISTS (
                SELECT 1 FROM json_each(s.grammar_tags_json) AS tag
                JOIN json_each(?2) AS wanted ON tag.value=wanted.value)
            ORDER BY s.course_id,s.module_id,s.scene_id,s.group_id,s.sentence_id LIMIT ?3",
        )?;
        let mut rows = stmt.query(params![
            course_id,
            serde_json::to_string(grammar_tags)?,
            limit
        ])?;
        let mut sentences = Vec::new();
        while let Some(row) = rows.next()? {
            sentences.push(LinkedSentence {
                course_id: row.get(0)?,
                sentence: IndexedSentence {
                    module_id: row.get(1)?,
                    scene_id: row.get(2)?,
                    group_id: row.get(3)?,
                    sentence_id: row.get(4)?,
                    it: row.get(5)?,
                    zh: row.get(6)?,
                    grammar_tags: serde_json::from_str(&row.get::<_, String>(7)?)?,
                    audio: row.get(8)?,
                },
            });
        }
        Ok(sentences)
    }

    pub fn register_dict_pack(&self, manifest: &Value, now: Timestamp) -> Result<Package> {
        let id = validate_package_header(manifest, "itpk.dict-pack", "packId", now)?;
        let target = optional_language(manifest, "targetLang", "it-IT")?;
        let native = optional_language(manifest, "nativeLang", "zh-CN")?;
        let entries = manifest["entries"]
            .as_array()
            .filter(|entries| !entries.is_empty() && entries.len() <= 50_000)
            .ok_or_else(|| invalid("entries must contain between 1 and 50000 words"))?;
        for entry in entries {
            field(entry, "word")?;
        }
        self.write(|tx| {
            tx.execute("INSERT INTO dict_packs VALUES (?1,?2,?3,?4,?5,?6)
                ON CONFLICT(pack_id) DO UPDATE SET title=excluded.title,target_lang=excluded.target_lang,
                native_lang=excluded.native_lang,manifest_json=excluded.manifest_json,installed_at=excluded.installed_at",
                params![id, field(manifest,"title")?, target, native, serde_json::to_string(manifest)?, now])?;
            Ok(Package { manifest: manifest.clone(), installed_at: now })
        })
    }

    pub fn list_dict_packs(&self) -> Result<Vec<Package>> {
        list_packages(
            &*self.connection()?,
            "SELECT manifest_json,installed_at FROM dict_packs ORDER BY pack_id",
        )
    }

    pub fn upsert_word_note(
        &self,
        target_lang: &str,
        word: &str,
        note: &str,
        now: Timestamp,
    ) -> Result<()> {
        identifier(target_lang, "target language")?;
        required_text(word, "word")?;
        fsrs::check_time(now)?;
        self.write(|tx| {
            tx.execute("INSERT INTO custom_word_notes VALUES (?1,?2,?3,?4)
                ON CONFLICT(target_lang,word) DO UPDATE SET user_note=excluded.user_note,updated_at=excluded.updated_at",
                params![target_lang,word,note,now])?;
            Ok(())
        })
    }

    pub fn get_word_note(&self, target_lang: &str, word: &str) -> Result<Option<String>> {
        Ok(self
            .connection()?
            .query_row(
                "SELECT user_note FROM custom_word_notes WHERE target_lang=?1 AND word=?2",
                params![target_lang, word],
                |row| row.get(0),
            )
            .optional()?)
    }
}

fn field<'a>(manifest: &'a Value, key: &str) -> Result<&'a str> {
    let value = manifest[key]
        .as_str()
        .ok_or_else(|| invalid(format!("missing or invalid {key}")))?;
    required_text(value, key)?;
    Ok(value)
}

fn validate_manifest<'a>(
    manifest: &'a Value,
    format: &str,
    id_key: &str,
    now: Timestamp,
) -> Result<&'a str> {
    let id = validate_package_header(manifest, format, id_key, now)?;
    identifier(field(manifest, "targetLang")?, "target language")?;
    identifier(field(manifest, "nativeLang")?, "native language")?;
    Ok(id)
}

fn validate_package_header<'a>(
    manifest: &'a Value,
    format: &str,
    id_key: &str,
    now: Timestamp,
) -> Result<&'a str> {
    fsrs::check_time(now)?;
    if manifest["format"] != format || manifest["schemaVersion"].as_u64() != Some(1) {
        return Err(invalid(format!("expected {format} schema version 1")));
    }
    let id = field(manifest, id_key)?;
    identifier(id, id_key)?;
    field(manifest, "title")?;
    Ok(id)
}

fn optional_language<'a>(manifest: &'a Value, key: &str, default: &'a str) -> Result<&'a str> {
    let value = if manifest.get(key).is_some() {
        field(manifest, key)?
    } else {
        default
    };
    identifier(value, key)?;
    Ok(value)
}

fn register_language_package(
    conn: &Connection,
    table: &str,
    id: &str,
    manifest: &Value,
    now: Timestamp,
) -> Result<Package> {
    let key = if table == "grammar_books" {
        "book_id"
    } else {
        "pack_id"
    };
    conn.execute(&format!("INSERT INTO {table} VALUES (?1,?2,?3,?4,?5,?6)
        ON CONFLICT({key}) DO UPDATE SET title=excluded.title,target_lang=excluded.target_lang,
        native_lang=excluded.native_lang,manifest_json=excluded.manifest_json,installed_at=excluded.installed_at"),
        params![id,field(manifest,"title")?,field(manifest,"targetLang")?,field(manifest,"nativeLang")?,
            serde_json::to_string(manifest)?,now])?;
    Ok(Package {
        manifest: manifest.clone(),
        installed_at: now,
    })
}

fn list_packages(conn: &Connection, sql: &str) -> Result<Vec<Package>> {
    let mut stmt = conn.prepare(sql)?;
    let mut rows = stmt.query([])?;
    let mut packages = Vec::new();
    while let Some(row) = rows.next()? {
        packages.push(Package {
            manifest: serde_json::from_str(&row.get::<_, String>(0)?)?,
            installed_at: row.get(1)?,
        });
    }
    Ok(packages)
}

fn require_chapter(conn: &Connection, book_id: &str, chapter_id: &str) -> Result<()> {
    if !conn.query_row("SELECT EXISTS(SELECT 1 FROM grammar_books AS b,
            json_each(b.manifest_json,'$.chapters') AS c WHERE b.book_id=?1 AND json_extract(c.value,'$.id')=?2)",
        params![book_id,chapter_id], |row| row.get::<_,bool>(0))?
    {
        return Err(Error::NotFound(format!("chapter {book_id}/{chapter_id}")));
    }
    Ok(())
}
