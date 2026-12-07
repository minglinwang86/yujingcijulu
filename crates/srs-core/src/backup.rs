//! Atomic native snapshots and migration of the HTML itpk.srs.v1 snapshot.

use crate::{
    Result, db,
    fsrs::{self, DAY, MAX_TIME},
    invalid,
    models::*,
    service::{refresh_group, required_text},
};
use rusqlite::{Connection, OptionalExtension, params, params_from_iter, types::Value as SqlValue};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{HashMap, HashSet};

const NATIVE_FORMAT: &str = "itpk.study-backup";
// Dependency order is used for insertion and reversed for deletion.
const TABLES: &[&str] = &[
    "courses",
    "course_sentences_index",
    "grammar_books",
    "grammar_chapter_state",
    "dict_packs",
    "custom_word_notes",
    "srs_cards",
    "sentence_pass",
    "notebooks",
    "notebook_items",
    "revlog",
    "srs_settings",
];

pub(crate) fn export(conn: &Connection) -> Result<String> {
    let mut tables = Map::new();
    for &table in TABLES {
        let mut stmt = conn.prepare(&format!("SELECT * FROM {table} ORDER BY rowid"))?;
        let columns: Vec<String> = stmt.column_names().into_iter().map(str::to_owned).collect();
        let mut rows = stmt.query([])?;
        let mut records = Vec::new();
        while let Some(row) = rows.next()? {
            let mut record = Map::new();
            for (index, column) in columns.iter().enumerate() {
                let value = match row.get::<_, SqlValue>(index)? {
                    SqlValue::Null => Value::Null,
                    SqlValue::Integer(value) => json!(value),
                    SqlValue::Real(value) => json!(value),
                    SqlValue::Text(value) if column.ends_with("_json") => {
                        serde_json::from_str(&value)?
                    }
                    SqlValue::Text(value) => Value::String(value),
                    SqlValue::Blob(_) => return Err(invalid("unexpected binary data in backup")),
                };
                record.insert(column.clone(), value);
            }
            records.push(record);
        }
        tables.insert(table.to_owned(), json!(records));
    }
    Ok(serde_json::to_string_pretty(&json!({
        "format": NATIVE_FORMAT, "schemaVersion": 1, "tables": tables,
    }))?)
}

pub(crate) fn import(conn: &Connection, value: Value) -> Result<()> {
    if value["format"] == NATIVE_FORMAT {
        import_native(conn, &value)
    } else {
        let snapshot: LegacySnapshot = serde_json::from_value(value)?;
        import_legacy(conn, snapshot)
    }
}

fn import_native(conn: &Connection, value: &Value) -> Result<()> {
    let tables = value["tables"]
        .as_object()
        .ok_or_else(|| invalid("backup tables are missing"))?;
    if value["schemaVersion"].as_u64() != Some(1) || tables.len() != TABLES.len() {
        return Err(invalid("unsupported native backup schema"));
    }
    for table in TABLES.iter().rev() {
        conn.execute(&format!("DELETE FROM {table}"), [])?;
    }
    for &table in TABLES {
        let records = tables
            .get(table)
            .and_then(Value::as_array)
            .ok_or_else(|| invalid(format!("missing backup table {table}")))?;
        let select = conn.prepare(&format!("SELECT * FROM {table} LIMIT 0"))?;
        let columns = select.column_names();
        let placeholders = vec!["?"; columns.len()].join(",");
        let mut insert = conn.prepare(&format!("INSERT INTO {table} VALUES ({placeholders})"))?;
        for record in records {
            let record = record
                .as_object()
                .ok_or_else(|| invalid("backup row must be an object"))?;
            if record.len() != columns.len() {
                return Err(invalid(format!("column count mismatch in {table}")));
            }
            let values = columns
                .iter()
                .map(|column| {
                    let value = record
                        .get(*column)
                        .ok_or_else(|| invalid(format!("missing column {column}")))?;
                    sql_value(column, value)
                })
                .collect::<Result<Vec<_>>>()?;
            insert.execute(params_from_iter(values))?;
        }
    }
    db::get_params(conn)?.validate()?;
    validate_native_cards(conn)?;
    validate_native_reviews(conn)?;
    let bad_item: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM notebook_items
        JOIN notebooks USING (notebook_id) JOIN srs_cards USING (card_id)
        WHERE (mode <> 'mixed' AND mode <> card_type)
           OR (notebooks.course_id IS NOT NULL AND notebooks.course_id <> srs_cards.course_id))",
        [],
        |row| row.get(0),
    )?;
    if bad_item {
        return Err(invalid(
            "notebook item does not match notebook mode or course",
        ));
    }
    Ok(())
}

fn validate_native_reviews(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare(
        "SELECT event_id, card_id, reviewed_at, state_after, scheduled_days, result_json FROM revlog"
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let event_id: String = row.get(0)?;
        required_text(&event_id, "event ID")?;
        let reviewed_at: Timestamp = row.get(2)?;
        fsrs::check_time(reviewed_at)?;
        let Some(payload) = row.get::<_, Option<String>>(5)? else {
            continue;
        };
        let card: Card = serde_json::from_str(&payload)?;
        validate_card(&card)?;
        let due = card
            .due_at
            .ok_or_else(|| invalid("review result has no due time"))?;
        if card.card_id != row.get::<_, String>(1)?
            || card.last_review_at != Some(reviewed_at)
            || card.status.as_str() != row.get::<_, String>(3)?
            || (due - reviewed_at) as f64 / DAY as f64 != row.get::<_, f64>(4)?
        {
            return Err(invalid(format!(
                "review result disagrees with event {event_id}"
            )));
        }
    }
    Ok(())
}

fn sql_value(column: &str, value: &Value) -> Result<SqlValue> {
    if value.is_null() {
        return Ok(SqlValue::Null);
    }
    if column.ends_with("_json") {
        return Ok(SqlValue::Text(serde_json::to_string(value)?));
    }
    match value {
        Value::String(value) => Ok(SqlValue::Text(value.clone())),
        Value::Number(number) if number.is_i64() => Ok(SqlValue::Integer(number.as_i64().unwrap())),
        Value::Number(number) if number.is_f64() => Ok(SqlValue::Real(number.as_f64().unwrap())),
        _ => Err(invalid(format!("invalid value for backup column {column}"))),
    }
}

fn validate_native_cards(conn: &Connection) -> Result<()> {
    let mut stmt = conn.prepare(
        "SELECT card_id,course_id,module_id,card_type,ref_id,sibling_group_id,
        status,due_at,last_review_at,fsrs_state_json,revision FROM srs_cards",
    )?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let card: Card = serde_json::from_str(&row.get::<_, String>(9)?)?;
        let reference = &card.reference;
        validate_card(&card)?;
        if card.card_id != row.get::<_, String>(0)?
            || reference.course_id != row.get::<_, String>(1)?
            || reference.module_id != row.get::<_, String>(2)?
            || reference.card_type.as_str() != row.get::<_, String>(3)?
            || reference.ref_id != row.get::<_, String>(4)?
            || reference.sibling_group_id != row.get::<_, Option<String>>(5)?
            || card.status.as_str() != row.get::<_, String>(6)?
            || card.due_at != row.get::<_, Option<Timestamp>>(7)?
            || card.last_review_at != row.get::<_, Option<Timestamp>>(8)?
            || card.revision != row.get::<_, u64>(10)?
        {
            return Err(invalid("card columns disagree with its FSRS payload"));
        }
        let mut refreshed = card.clone();
        refresh_group(conn, &mut refreshed)?;
        if refreshed.status != card.status {
            return Err(invalid(
                "group graduation disagrees with sentence Pass flags",
            ));
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct LegacySnapshot {
    version: u32,
    #[serde(rename = "nextNotebookId")]
    next_notebook_id: u64,
    params: SrsParams,
    srs_cards: Vec<LegacyCard>,
    sentence_pass: Vec<String>,
    notebooks: Vec<LegacyNotebook>,
    revlog: Vec<LegacyReview>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyCard {
    id: String,
    #[serde(rename = "type")]
    card_type: CardType,
    ref_id: String,
    module_key: String,
    meta: Value,
    sentence_ids: Vec<String>,
    status: CardStatus,
    resume_status: Option<CardStatus>,
    step_index: Option<u64>,
    step_mode: Option<CardStatus>,
    due_at: Option<Timestamp>,
    last_review_at: Option<Timestamp>,
    stability: f64,
    difficulty: f64,
}

#[derive(Deserialize)]
struct LegacyNotebook {
    id: String,
    name: String,
    mode: NotebookMode,
    items: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyReview {
    ts: Timestamp,
    card_id: String,
    rating: Rating,
    state_before: CardStatus,
    state_after: CardStatus,
    is_new: bool,
    scheduled_days: f64,
}

fn import_legacy(conn: &Connection, snapshot: LegacySnapshot) -> Result<()> {
    if snapshot.version != 1 || !(1..=9_007_199_254_740_991).contains(&snapshot.next_notebook_id) {
        return Err(invalid(
            "invalid HTML SRS snapshot version or notebook counter",
        ));
    }
    db::save_params(conn, &snapshot.params)?;
    ensure_legacy_course(conn)?;
    let course = LEGACY_COURSE_ID;
    conn.execute("DELETE FROM srs_cards WHERE course_id=?1", [course])?;
    conn.execute("DELETE FROM sentence_pass WHERE course_id=?1", [course])?;

    let pass_ids = unique_strings(&snapshot.sentence_pass)?;
    let mut matched_pass_ids = HashSet::new();
    for legacy in &snapshot.srs_cards {
        let ids = match legacy.card_type {
            CardType::Group => legacy.sentence_ids.as_slice(),
            CardType::Sentence => std::slice::from_ref(&legacy.ref_id),
            CardType::Word => &[],
        };
        for id in ids {
            if pass_ids.contains(id.as_str()) {
                matched_pass_ids.insert(id.as_str());
                conn.execute(
                    "INSERT OR IGNORE INTO sentence_pass VALUES (?1,?2,?3,1,NULL)",
                    params![course, legacy.module_key, id],
                )?;
            }
        }
    }
    for id in &snapshot.sentence_pass {
        if !matched_pass_ids.contains(id.as_str()) {
            // HTML can mark sentences before their module has ever been indexed.
            conn.execute(
                "INSERT INTO sentence_pass VALUES (?1,'',?2,1,NULL)",
                params![course, id],
            )?;
        }
    }
    let mut cards = HashMap::new();
    for legacy in snapshot.srs_cards {
        let Some(digits) = legacy.module_key.strip_prefix('m') else {
            return Err(invalid("invalid HTML module key"));
        };
        if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
            return Err(invalid("invalid HTML module key"));
        }
        let sibling_group_id =
            (legacy.card_type == CardType::Sentence).then(|| legacy.ref_id.clone());
        let reference = CardRef {
            course_id: course.to_owned(),
            module_id: legacy.module_key,
            card_type: legacy.card_type,
            ref_id: legacy.ref_id,
            meta: legacy.meta,
            sibling_group_id,
        };
        let mut card = Card::new(reference);
        if card.card_id != format!("{course}:{}", legacy.id) || cards.contains_key(&legacy.id) {
            return Err(invalid("invalid or duplicate HTML card ID"));
        }
        card.sentence_ids = legacy.sentence_ids;
        card.status = legacy.status;
        card.resume_status = legacy.resume_status;
        card.step_index = legacy.step_index;
        card.step_mode = legacy.step_mode;
        card.due_at = legacy.due_at;
        card.last_review_at = legacy.last_review_at;
        card.stability = legacy.stability;
        card.difficulty = legacy.difficulty;
        validate_card(&card)?;
        let status = card.status;
        refresh_group(conn, &mut card)?;
        if card.status != status {
            return Err(invalid(
                "HTML group graduation disagrees with sentence Pass flags",
            ));
        }
        db::save_card(conn, &card)?;
        cards.insert(legacy.id, card);
    }
    import_legacy_notebooks(conn, snapshot.notebooks, &cards)?;
    import_legacy_reviews(conn, snapshot.revlog, &cards)?;
    Ok(())
}

fn unique_strings(values: &[String]) -> Result<HashSet<&str>> {
    let mut unique = HashSet::new();
    for value in values {
        required_text(value, "backup ID")?;
        if !unique.insert(value.as_str()) {
            return Err(invalid(format!("duplicate backup ID {value}")));
        }
    }
    Ok(unique)
}

fn validate_card(card: &Card) -> Result<()> {
    crate::service::validate_reference(&card.reference)?;
    unique_strings(&card.sentence_ids)?;
    if card.card_id != card.reference.card_id()
        || (card.reference.card_type != CardType::Group
            && (!card.sentence_ids.is_empty() || card.status == CardStatus::Graduated))
    {
        return Err(invalid("invalid backup card identity or group membership"));
    }
    let active = match (card.status, card.resume_status) {
        (CardStatus::Graduated, Some(active)) if active != CardStatus::Graduated => active,
        (CardStatus::Graduated, _) | (_, Some(_)) => return Err(invalid("invalid resume state")),
        (active, None) => active,
    };
    if card.step_mode.is_some()
        && (card.step_mode != Some(CardStatus::Relearning)
            || active != CardStatus::Learning
            || card.last_review_at.is_none())
    {
        return Err(invalid("invalid relearning mode"));
    }
    let valid = match (card.last_review_at, card.due_at) {
        (None, None) => {
            matches!(active, CardStatus::New | CardStatus::Learning)
                && card.step_index.is_none()
                && card.stability == 0.0
                && card.difficulty == 0.0
        }
        (Some(review), Some(due)) => {
            fsrs::check_time(review)?;
            fsrs::check_time(due)?;
            active != CardStatus::New
                && due > review
                && (0.001..=36_500.0).contains(&card.stability)
                && (1.0..=10.0).contains(&card.difficulty)
                && card.step_index.is_some()
                    == matches!(active, CardStatus::Learning | CardStatus::Relearning)
        }
        _ => false,
    };
    if !valid {
        return Err(invalid("invalid backed-up FSRS memory state"));
    }
    Ok(())
}

fn ensure_legacy_course(conn: &Connection) -> Result<()> {
    let manifest = json!({
        "format":"itpk.course", "schemaVersion":1, "courseId":LEGACY_COURSE_ID,
        "title":"日常意中实战学习包（A1→B1）", "targetLang":"it-IT", "nativeLang":"zh-CN",
        "version":"0.1.0", "modules":[]
    });
    conn.execute(
        "INSERT OR IGNORE INTO courses VALUES (?1,?2,'it-IT','zh-CN','0.1.0',?3,0)",
        params![
            LEGACY_COURSE_ID,
            manifest["title"].as_str(),
            serde_json::to_string(&manifest)?
        ],
    )?;
    Ok(())
}

fn import_legacy_notebooks(
    conn: &Connection,
    books: Vec<LegacyNotebook>,
    cards: &HashMap<String, Card>,
) -> Result<()> {
    let mut ids = HashSet::new();
    for book in books {
        required_text(&book.name, "notebook name")?;
        required_text(&book.id, "notebook ID")?;
        if !ids.insert(book.id.clone()) {
            return Err(invalid("duplicate HTML notebook ID"));
        }
        // Prefix custom HTML notebook IDs to keep them distinct from native UUIDs.
        let id = match book.id.as_str() {
            "nb_words" if book.mode == NotebookMode::Word => book.id.clone(),
            "nb_sentences" if book.mode == NotebookMode::Sentence => book.id.clone(),
            _ => format!("html:{}", book.id),
        };
        conn.execute(
            "INSERT INTO notebooks VALUES (?1,?2,?3,NULL)
            ON CONFLICT(notebook_id) DO UPDATE SET name=excluded.name",
            params![id, book.name, book.mode.as_str()],
        )?;
        let mode: String = conn.query_row(
            "SELECT mode FROM notebooks WHERE notebook_id=?1",
            [&id],
            |row| row.get(0),
        )?;
        if mode != book.mode.as_str() {
            conn.execute(
                "UPDATE notebooks SET mode=?2 WHERE notebook_id=?1",
                params![id, book.mode.as_str()],
            )?;
        }
        unique_strings(&book.items)?;
        for (position, item) in book.items.iter().enumerate() {
            let card = cards
                .get(item)
                .ok_or_else(|| invalid("HTML notebook references a missing card"))?;
            if !book.mode.accepts(card.reference.card_type) {
                return Err(invalid(
                    "HTML notebook item type does not match its notebook",
                ));
            }
            conn.execute(
                "INSERT INTO notebook_items VALUES (?1,?2,?3)",
                params![id, card.card_id, position],
            )?;
        }
    }
    Ok(())
}

fn import_legacy_reviews(
    conn: &Connection,
    reviews: Vec<LegacyReview>,
    cards: &HashMap<String, Card>,
) -> Result<()> {
    let mut previous = HashMap::new();
    for (index, review) in reviews.into_iter().enumerate() {
        fsrs::check_time(review.ts)?;
        let card = cards
            .get(&review.card_id)
            .ok_or_else(|| invalid("HTML review references a missing card"))?;
        if !(1.0 / DAY as f64..=MAX_TIME as f64 / DAY as f64).contains(&review.scheduled_days) {
            return Err(invalid("invalid HTML review interval"));
        }
        let elapsed = previous
            .insert(review.card_id, review.ts)
            .filter(|&time| time <= review.ts)
            .map(|time| (review.ts - time) / DAY);
        // Array position distinguishes repeated HTML events with identical fields.
        let base_id = format!("html:{LEGACY_COURSE_ID}:{index}");
        let mut id = base_id.clone();
        let mut suffix = 0;
        while conn
            .query_row("SELECT 1 FROM revlog WHERE event_id=?1", [&id], |_| Ok(()))
            .optional()?
            .is_some()
        {
            suffix += 1;
            id = format!("{base_id}:{suffix}");
        }
        conn.execute(
            "INSERT INTO revlog VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,NULL)",
            params![
                id,
                card.card_id,
                u8::from(review.rating),
                elapsed,
                review.scheduled_days,
                review.ts,
                review.state_before.as_str(),
                review.state_after.as_str(),
                review.is_new
            ],
        )?;
    }
    Ok(())
}
