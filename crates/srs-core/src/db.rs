//! SQLite settings, ordered schema migrations, and typed card persistence.

use crate::{Error, Result, invalid, models::*};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use std::{path::Path, time::Duration};

const MIGRATIONS: &[&str] = &[
    include_str!("schema/001_initial.sql"),
    include_str!("schema/002_review_undo.sql"),
];

pub fn open(path: impl AsRef<Path>) -> Result<Connection> {
    let mut conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(5))?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: usize = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version > MIGRATIONS.len() {
        return Err(invalid(format!(
            "unsupported database schema version {version}"
        )));
    }
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(version) {
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index + 1)?;
    }
    tx.execute(
        "INSERT OR IGNORE INTO srs_settings VALUES (1, ?1)",
        [serde_json::to_string(&SrsParams::default())?],
    )?;
    tx.commit()?;
    Ok(conn)
}

pub(crate) fn get_card(conn: &Connection, card_id: &str) -> Result<Card> {
    find_card(conn, card_id)?.ok_or_else(|| Error::NotFound(format!("card {card_id}")))
}

pub(crate) fn find_card(conn: &Connection, card_id: &str) -> Result<Option<Card>> {
    let payload: Option<String> = conn
        .query_row(
            "SELECT fsrs_state_json FROM srs_cards WHERE card_id=?1",
            [card_id],
            |row| row.get(0),
        )
        .optional()?;
    payload
        .map(|value| serde_json::from_str(&value).map_err(Error::from))
        .transpose()
}

pub(crate) fn save_card(conn: &Connection, card: &Card) -> Result<()> {
    let reference = &card.reference;
    conn.execute(
        "INSERT INTO srs_cards VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
         ON CONFLICT(card_id) DO UPDATE SET sibling_group_id=excluded.sibling_group_id,
          status=excluded.status,due_at=excluded.due_at,last_review_at=excluded.last_review_at,
          fsrs_state_json=excluded.fsrs_state_json,revision=excluded.revision",
        params![
            card.card_id,
            reference.course_id,
            reference.module_id,
            reference.card_type.as_str(),
            reference.ref_id,
            reference.sibling_group_id,
            card.status.as_str(),
            card.due_at,
            card.last_review_at,
            serde_json::to_string(card)?,
            card.revision
        ],
    )?;
    Ok(())
}

pub(crate) fn get_params(conn: &Connection) -> Result<SrsParams> {
    let json: String = conn.query_row(
        "SELECT params_json FROM srs_settings WHERE id=1",
        [],
        |row| row.get(0),
    )?;
    Ok(serde_json::from_str(&json)?)
}

pub(crate) fn save_params(conn: &Connection, params: &SrsParams) -> Result<()> {
    params.validate()?;
    conn.execute(
        "UPDATE srs_settings SET params_json=?1 WHERE id=1",
        [serde_json::to_string(params)?],
    )?;
    Ok(())
}
