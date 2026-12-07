//! Command-facing study service. Each write operation owns its transaction.

mod catalog;
mod scheduling;

use crate::{Error, Result, backup, db, fsrs, invalid, models::*};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use std::{
    path::Path,
    sync::{Mutex, MutexGuard},
};

pub struct StudyService {
    conn: Mutex<Connection>,
}

impl StudyService {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        Ok(Self {
            conn: Mutex::new(db::open(path)?),
        })
    }

    fn connection(&self) -> Result<MutexGuard<'_, Connection>> {
        self.conn.lock().map_err(|_| Error::LockPoisoned)
    }

    fn write<T>(&self, action: impl FnOnce(&Transaction<'_>) -> Result<T>) -> Result<T> {
        let mut conn = self.connection()?;
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = action(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    /// Inserts or updates group membership in a batch, retaining previous schedules.
    pub fn sync_course_groups(&self, course_id: &str, groups: &[GroupInput]) -> Result<usize> {
        self.write(|tx| {
            require_course(tx, course_id)?;
            let mut ids = std::collections::HashSet::new();
            for group in groups {
                let reference = CardRef {
                    course_id: course_id.to_owned(),
                    module_id: group.module_id.clone(),
                    card_type: CardType::Group,
                    ref_id: normalize_group_ref(&group.group_id),
                    meta: group.meta.clone(),
                    sibling_group_id: None,
                };
                validate_reference(&reference)?;
                if !ids.insert(reference.card_id()) {
                    return Err(invalid("duplicate group in synchronization batch"));
                }
                let mut card = merge_card(tx, reference)?;
                let mut unique = std::collections::HashSet::new();
                card.sentence_ids.clear();
                for id in &group.sentence_ids {
                    let id = sentence_ref(&group.module_id, id);
                    required_text(id, "sentence ID")?;
                    if unique.insert(id) {
                        card.sentence_ids.push(id.to_owned());
                    }
                }
                refresh_group(tx, &mut card)?;
                db::save_card(tx, &card)?;
            }
            Ok(groups.len())
        })
    }

    pub fn get_card(&self, card_id: &str) -> Result<Card> {
        db::get_card(&*self.connection()?, card_id)
    }

    pub fn get_group_progress(&self, card_id: &str) -> Result<GroupProgress> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let progress = group_progress(&tx, &require_group(&tx, card_id)?)?;
        tx.commit()?;
        Ok(progress)
    }

    pub fn is_sentence_passed(
        &self,
        course_id: &str,
        module_id: &str,
        sentence_id: &str,
    ) -> Result<bool> {
        passed(
            &*self.connection()?,
            course_id,
            module_id,
            sentence_ref(module_id, sentence_id),
        )
    }

    /// Returns the new state of the sentence after toggling it.
    pub fn toggle_sentence_pass(
        &self,
        course_id: &str,
        module_id: &str,
        sentence_id: &str,
        now: Timestamp,
    ) -> Result<bool> {
        fsrs::check_time(now)?;
        identifier(module_id, "module ID")?;
        let sentence_id = sentence_ref(module_id, sentence_id);
        required_text(sentence_id, "sentence ID")?;
        self.write(|tx| {
            require_course(tx, course_id)?;
            let current = passed(tx, course_id, module_id, sentence_id)?;
            // An explicit module value overrides a global HTML Pass flag.
            tx.execute("INSERT INTO sentence_pass VALUES (?1,?2,?3,?4,?5)
                ON CONFLICT(course_id,module_id,sentence_id) DO UPDATE SET passed=excluded.passed,passed_at=excluded.passed_at",
                params![course_id, module_id, sentence_id, !current, (!current).then_some(now)])?;
            refresh_module_groups(tx, course_id, module_id)?;
            Ok(!current)
        })
    }

    pub fn reset_group_pass(&self, card_id: &str) -> Result<GroupProgress> {
        self.write(|tx| {
            let group = require_group(tx, card_id)?;
            let reference = &group.reference;
            for id in &group.sentence_ids {
                tx.execute("INSERT INTO sentence_pass VALUES (?1,?2,?3,0,NULL)
                    ON CONFLICT(course_id,module_id,sentence_id) DO UPDATE SET passed=0,passed_at=NULL",
                    params![reference.course_id, reference.module_id, id])?;
            }
            refresh_module_groups(tx, &reference.course_id, &reference.module_id)?;
            group_progress(tx, &group)
        })
    }

    pub fn create_notebook(
        &self,
        name: &str,
        mode: NotebookMode,
        course_id: Option<&str>,
    ) -> Result<Notebook> {
        required_text(name, "notebook name")?;
        self.write(|tx| {
            if let Some(id) = course_id {
                require_course(tx, id)?;
            }
            let book = Notebook {
                notebook_id: uuid::Uuid::new_v4().to_string(),
                name: name.to_owned(),
                mode,
                course_id: course_id.map(str::to_owned),
            };
            tx.execute(
                "INSERT INTO notebooks VALUES (?1,?2,?3,?4)",
                params![
                    book.notebook_id,
                    book.name,
                    book.mode.as_str(),
                    book.course_id
                ],
            )?;
            Ok(book)
        })
    }

    pub fn list_notebooks(&self) -> Result<Vec<Notebook>> {
        let conn = self.connection()?;
        let mut stmt = conn.prepare(
            "SELECT notebook_id,name,mode,course_id FROM notebooks ORDER BY notebook_id",
        )?;
        let mut rows = stmt.query([])?;
        let mut books = Vec::new();
        while let Some(row) = rows.next()? {
            books.push(notebook_row(row)?);
        }
        Ok(books)
    }

    pub fn list_notebook_items(&self, notebook_id: &str) -> Result<Vec<Card>> {
        let conn = self.connection()?;
        require_notebook(&conn, notebook_id)?;
        let mut stmt = conn.prepare(
            "SELECT c.fsrs_state_json FROM notebook_items AS n
            JOIN srs_cards AS c USING (card_id) WHERE n.notebook_id=?1 ORDER BY n.added_at,n.rowid",
        )?;
        let rows = stmt.query_map([notebook_id], |row| row.get::<_, String>(0))?;
        rows.map(|row| Ok(serde_json::from_str(&row?)?)).collect()
    }

    pub fn add_to_notebook(
        &self,
        notebook_id: &str,
        mut reference: CardRef,
        now: Timestamp,
    ) -> Result<Card> {
        fsrs::check_time(now)?;
        normalize_reference(&mut reference);
        validate_reference(&reference)?;
        self.write(|tx| {
            require_course(tx, &reference.course_id)?;
            let book = require_notebook(tx, notebook_id)?;
            if !book.mode.accepts(reference.card_type)
                || book
                    .course_id
                    .as_ref()
                    .is_some_and(|id| id != &reference.course_id)
            {
                return Err(invalid("card type or course does not match the notebook"));
            }
            let mut card = merge_card(tx, reference)?;
            refresh_group(tx, &mut card)?;
            db::save_card(tx, &card)?;
            tx.execute(
                "INSERT OR IGNORE INTO notebook_items VALUES (?1,?2,?3)",
                params![notebook_id, card.card_id, now],
            )?;
            Ok(card)
        })
    }

    pub fn remove_from_notebook(&self, notebook_id: &str, card_id: &str) -> Result<bool> {
        self.write(|tx| {
            require_notebook(tx, notebook_id)?;
            Ok(tx.execute(
                "DELETE FROM notebook_items WHERE notebook_id=?1 AND card_id=?2",
                params![notebook_id, card_id],
            )? != 0)
        })
    }

    pub fn export_backup_json(&self) -> Result<String> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let json = backup::export(&tx)?;
        tx.commit()?;
        Ok(json)
    }

    pub fn import_backup_json(&self, json: &str) -> Result<()> {
        let value = serde_json::from_str(json)?;
        self.write(|tx| {
            backup::import(tx, value)?;
            tx.execute("DELETE FROM review_undo", [])?;
            Ok(())
        })
    }
}

pub(crate) fn required_text(value: &str, name: &str) -> Result<()> {
    if value.trim().is_empty() {
        return Err(invalid(format!("{name} must not be empty")));
    }
    Ok(())
}

pub(crate) fn identifier(value: &str, name: &str) -> Result<()> {
    if value.is_empty()
        || !value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    {
        return Err(invalid(format!("invalid {name}: {value}")));
    }
    Ok(())
}

pub(crate) fn validate_reference(reference: &CardRef) -> Result<()> {
    identifier(&reference.course_id, "course ID")?;
    identifier(&reference.module_id, "module ID")?;
    required_text(&reference.ref_id, "card reference")?;
    if !reference.meta.is_object() {
        return Err(invalid("card metadata must be an object"));
    }
    if let Some(id) = &reference.sibling_group_id {
        required_text(id, "sibling group ID")?;
    }
    Ok(())
}

fn normalize_reference(reference: &mut CardRef) {
    match reference.card_type {
        CardType::Group => reference.ref_id = normalize_group_ref(&reference.ref_id),
        CardType::Sentence => {
            reference.ref_id = sentence_ref(&reference.module_id, &reference.ref_id).to_owned();
            if reference.sibling_group_id.is_none() {
                reference.sibling_group_id = Some(reference.ref_id.clone());
            }
        }
        CardType::Word => {}
    }
}

fn normalize_group_ref(id: &str) -> String {
    if let Some((group, number)) = id.rsplit_once("-g")
        && !number.is_empty()
        && number.bytes().all(|byte| byte.is_ascii_digit())
    {
        return format!("{group}:{number}");
    }
    id.to_owned()
}

fn sentence_ref<'a>(module: &str, id: &'a str) -> &'a str {
    id.strip_prefix(module)
        .and_then(|suffix| suffix.strip_prefix(":s:"))
        .unwrap_or(id)
}

fn merge_card(conn: &Connection, reference: CardRef) -> Result<Card> {
    let Some(mut card) = db::find_card(conn, &reference.card_id())? else {
        return Ok(Card::new(reference));
    };
    let metadata = card
        .reference
        .meta
        .as_object_mut()
        .ok_or_else(|| invalid("invalid stored card metadata"))?;
    for (key, value) in reference.meta.as_object().into_iter().flatten() {
        metadata.insert(key.clone(), value.clone());
    }
    if reference.sibling_group_id.is_some() {
        card.reference.sibling_group_id = reference.sibling_group_id;
    }
    card.revision += 1;
    Ok(card)
}

pub(crate) fn refresh_group(conn: &Connection, card: &mut Card) -> Result<()> {
    if card.reference.card_type == CardType::Group {
        let progress = group_progress(conn, card)?;
        if progress.all_passed && card.status != CardStatus::Graduated {
            card.resume_status = Some(card.status);
            card.status = CardStatus::Graduated;
        } else if !progress.all_passed && card.status == CardStatus::Graduated {
            let previous = card
                .resume_status
                .take()
                .ok_or_else(|| invalid("group has no resume state"))?;
            card.status = match previous {
                CardStatus::Review => CardStatus::Review,
                CardStatus::Relearning => {
                    card.step_mode = Some(CardStatus::Relearning);
                    CardStatus::Learning
                }
                _ => CardStatus::Learning,
            };
        }
    }
    Ok(())
}

fn refresh_module_groups(conn: &Connection, course_id: &str, module_id: &str) -> Result<()> {
    let mut groups = conn.prepare(
        "SELECT fsrs_state_json FROM srs_cards
        WHERE course_id=?1 AND module_id=?2 AND card_type='group'",
    )?;
    let rows = groups
        .query_map(params![course_id, module_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for row in rows {
        let mut card: Card = serde_json::from_str(&row)?;
        let previous = card.status;
        refresh_group(conn, &mut card)?;
        if card.status != previous {
            card.revision += 1;
            db::save_card(conn, &card)?;
        }
    }
    Ok(())
}

fn require_group(conn: &Connection, card_id: &str) -> Result<Card> {
    let card = db::get_card(conn, card_id)?;
    if card.reference.card_type != CardType::Group {
        return Err(invalid("card is not a group"));
    }
    Ok(card)
}

fn group_progress(conn: &Connection, card: &Card) -> Result<GroupProgress> {
    let mut remaining_ids = Vec::new();
    let reference = &card.reference;
    for id in &card.sentence_ids {
        if !passed(conn, &reference.course_id, &reference.module_id, id)? {
            remaining_ids.push(id.clone());
        }
    }
    let total = card.sentence_ids.len();
    Ok(GroupProgress {
        total,
        passed_count: total - remaining_ids.len(),
        all_passed: total > 0 && remaining_ids.is_empty(),
        remaining_ids,
    })
}

fn passed(conn: &Connection, course_id: &str, module_id: &str, sentence_id: &str) -> Result<bool> {
    Ok(conn.query_row("SELECT passed FROM sentence_pass
        WHERE course_id=?1 AND module_id IN (?2,'') AND sentence_id=?3 ORDER BY module_id DESC LIMIT 1",
        params![course_id, module_id, sentence_id], |row| row.get(0)).optional()?.unwrap_or(false))
}

fn require_course(conn: &Connection, course_id: &str) -> Result<()> {
    if !conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM courses WHERE course_id=?1)",
        [course_id],
        |row| row.get::<_, bool>(0),
    )? {
        return Err(Error::NotFound(format!("course {course_id}")));
    }
    Ok(())
}

fn require_notebook(conn: &Connection, notebook_id: &str) -> Result<Notebook> {
    let mut stmt =
        conn.prepare("SELECT notebook_id,name,mode,course_id FROM notebooks WHERE notebook_id=?1")?;
    let mut rows = stmt.query([notebook_id])?;
    let row = rows
        .next()?
        .ok_or_else(|| Error::NotFound(format!("notebook {notebook_id}")))?;
    notebook_row(row)
}

fn notebook_row(row: &rusqlite::Row<'_>) -> Result<Notebook> {
    let mode: String = row.get(2)?;
    Ok(Notebook {
        notebook_id: row.get(0)?,
        name: row.get(1)?,
        mode: serde_json::from_value(serde_json::Value::String(mode))?,
        course_id: row.get(3)?,
    })
}
