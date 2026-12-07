//! Review transactions, queue policy, and learning-day statistics.

use super::{StudyService, require_course, require_notebook, required_text};
use crate::{
    Error, Result, db,
    fsrs::{self, DAY},
    invalid,
    models::*,
};
use chrono::{DateTime, Datelike, Local, NaiveDate, Timelike, Utc};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap};

impl StudyService {
    pub fn get_params(&self) -> Result<SrsParams> {
        db::get_params(&*self.connection()?)
    }

    /// Applies a camelCase JSON patch to the current parameters atomically.
    pub fn update_params(&self, patch: &Value) -> Result<SrsParams> {
        let patch = patch
            .as_object()
            .ok_or_else(|| invalid("parameters must be an object"))?;
        self.write(|tx| {
            let Value::Object(mut merged) = serde_json::to_value(db::get_params(tx)?)? else {
                return Err(invalid("invalid stored parameters"));
            };
            for (key, value) in patch {
                if !merged.contains_key(key) {
                    return Err(invalid(format!("unknown parameter {key}")));
                }
                merged.insert(key.clone(), value.clone());
            }
            let params = serde_json::from_value(Value::Object(merged))?;
            db::save_params(tx, &params)?;
            Ok(params)
        })
    }

    pub fn reset_params(&self) -> Result<SrsParams> {
        self.write(|tx| {
            let params = SrsParams::default();
            db::save_params(tx, &params)?;
            Ok(params)
        })
    }

    pub fn preview_intervals(&self, card_id: &str, now: Timestamp) -> Result<[IntervalPreview; 4]> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let card = db::get_card(&tx, card_id)?;
        require_course(&tx, &card.reference.course_id)?;
        let params = db::get_params(&tx)?;
        let previews = [
            fsrs::schedule(&card, Rating::Again, now, &params)?,
            fsrs::schedule(&card, Rating::Hard, now, &params)?,
            fsrs::schedule(&card, Rating::Good, now, &params)?,
            fsrs::schedule(&card, Rating::Easy, now, &params)?,
        ];
        tx.commit()?;
        Ok(previews)
    }

    /// A retry returns the original result, even if the card was subsequently reviewed.
    pub fn review_card(
        &self,
        event_id: &str,
        card_id: &str,
        rating: Rating,
        now: Timestamp,
    ) -> Result<Card> {
        required_text(event_id, "event ID")?;
        fsrs::check_time(now)?;
        self.write(|tx| {
            let existing = tx
                .query_row(
                    "SELECT card_id,rating,reviewed_at,result_json FROM revlog WHERE event_id=?1",
                    [event_id],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, u8>(1)?,
                            row.get::<_, Timestamp>(2)?,
                            row.get::<_, Option<String>>(3)?,
                        ))
                    },
                )
                .optional()?;
            if let Some((id, grade, timestamp, result)) = existing {
                if id != card_id || grade != u8::from(rating) || timestamp != now {
                    return Err(Error::EventConflict(event_id.to_owned()));
                }
                return result
                    .map(|json| serde_json::from_str(&json).map_err(Error::from))
                    .unwrap_or_else(|| db::get_card(tx, card_id));
            }

            let mut card = db::get_card(tx, card_id)?;
            require_course(tx, &card.reference.course_id)?;
            let params = db::get_params(tx)?;
            let schedule = fsrs::schedule(&card, rating, now, &params)?;
            let previous_card = serde_json::to_string(&card)?;
            let elapsed_days = card.last_review_at.map(|previous| (now - previous) / DAY);
            let earlier_status = card.status;
            card.status = schedule.status;
            card.due_at = Some(schedule.due_at);
            card.step_index = schedule.step_index;
            card.step_mode = None;
            card.last_review_at = Some(now);
            card.stability = schedule.stability;
            card.difficulty = schedule.difficulty;
            card.revision += 1;
            db::save_card(tx, &card)?;
            tx.execute(
                "INSERT INTO revlog VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10)",
                params![
                    event_id,
                    card_id,
                    u8::from(rating),
                    elapsed_days,
                    schedule.scheduled_days,
                    now,
                    earlier_status.as_str(),
                    card.status.as_str(),
                    elapsed_days.is_none(),
                    serde_json::to_string(&card)?
                ],
            )?;
            tx.execute(
                "INSERT INTO review_undo VALUES (1,?1,?2)
                 ON CONFLICT(id) DO UPDATE SET event_id=excluded.event_id,
                    previous_card_json=excluded.previous_card_json",
                params![event_id, previous_card],
            )?;
            Ok(card)
        })
    }

    pub fn undo_last_review(&self) -> Result<Option<Card>> {
        self.write(|tx| {
            let snapshot = tx
                .query_row(
                    "SELECT r.event_id, u.previous_card_json, r.result_json, c.fsrs_state_json
                 FROM review_undo u JOIN revlog r USING (event_id)
                 JOIN srs_cards c USING (card_id) WHERE u.id=1",
                    [],
                    |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, Option<String>>(2)?,
                            row.get::<_, String>(3)?,
                        ))
                    },
                )
                .optional()?;
            let Some((event_id, previous, result, current)) = snapshot else {
                return Ok(None);
            };
            if result.as_deref() != Some(current.as_str()) {
                return Ok(None);
            }
            let card = serde_json::from_str(&previous)?;
            db::save_card(tx, &card)?;
            tx.execute("DELETE FROM revlog WHERE event_id=?1", [event_id])?;
            Ok(Some(card))
        })
    }

    pub fn get_due_queue(&self, filter: &QueueFilter, now: Timestamp) -> Result<DueQueue> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let params = db::get_params(&tx)?;
        if let Some(id) = &filter.notebook_id {
            require_notebook(&tx, id)?;
        }
        let log = log_counts(&tx, now, params.rollover_hour)?;
        let mut new_left = (params.daily_new_limit as usize).saturating_sub(log.today_new);
        let mut review_left = (params.daily_review_limit as usize).saturating_sub(log.today_review);
        let mut siblings = log.siblings;
        let mut queue = DueQueue {
            cards: Vec::new(),
            due_count: 0,
            new_count: 0,
            learning_count: 0,
            review_count: 0,
        };
        {
            let mut stmt = tx.prepare("SELECT c.fsrs_state_json FROM srs_cards AS c
                JOIN courses USING (course_id)
                WHERE c.status <> 'graduated' AND (c.due_at IS NULL OR c.due_at <= ?1)
                AND (?2 IS NULL OR c.course_id=?2) AND (?3 IS NULL OR c.card_type=?3)
                AND (?4 IS NULL OR EXISTS (SELECT 1 FROM notebook_items AS n
                    WHERE n.notebook_id=?4 AND n.card_id=c.card_id))
                ORDER BY CASE WHEN c.last_review_at IS NULL THEN 2 WHEN c.status='review' THEN 1 ELSE 0 END,
                 c.due_at, c.card_id")?;
            let rows = stmt.query_map(
                params![
                    now,
                    filter.course_id,
                    filter.card_type.map(CardType::as_str),
                    filter.notebook_id
                ],
                |row| row.get::<_, String>(0),
            )?;
            for row in rows {
                let card: Card = serde_json::from_str(&row?)?;
                let is_new = card.last_review_at.is_none();
                let is_review = card.status == CardStatus::Review;
                if (is_new && new_left == 0) || (is_review && review_left == 0) {
                    continue;
                }
                if let Some(key) = sibling_key(&card) {
                    // A previously studied face may continue its own learning steps.
                    if siblings.get(&key).is_some_and(|id| id != &card.card_id) {
                        continue;
                    }
                    siblings.insert(key, card.card_id.clone());
                }
                if is_new {
                    new_left -= 1;
                    queue.new_count += 1;
                } else if is_review {
                    review_left -= 1;
                    queue.review_count += 1;
                } else {
                    queue.learning_count += 1;
                }
                queue.cards.push(card);
            }
        }
        queue.due_count = queue.cards.len();
        tx.commit()?;
        Ok(queue)
    }

    pub fn get_stats(&self, now: Timestamp) -> Result<Stats> {
        let mut conn = self.connection()?;
        let tx = conn.transaction()?;
        let params = db::get_params(&tx)?;
        let log = log_counts(&tx, now, params.rollover_hour)?;
        let passed_count = tx.query_row(
            "SELECT COUNT(*) FROM sentence_pass AS flag WHERE flag.passed=1 AND (
                 flag.module_id <> '' OR NOT EXISTS (
                     SELECT 1 FROM sentence_pass AS local
                     WHERE local.course_id=flag.course_id AND local.sentence_id=flag.sentence_id
                         AND local.module_id <> ''
                 ) OR EXISTS (
                     SELECT 1 FROM srs_cards AS card, json_each(card.fsrs_state_json,'$.sentenceIds') AS member
                     WHERE card.course_id=flag.course_id AND card.card_type='group'
                         AND member.value=flag.sentence_id AND NOT EXISTS (
                             SELECT 1 FROM sentence_pass AS local WHERE local.course_id=card.course_id
                                 AND local.module_id=card.module_id AND local.sentence_id=flag.sentence_id
                         )
                 )
             )",
            [],
            |row| row.get(0),
        )?;
        let mut streak = 0;
        let start = if log.daily.contains_key(&log.today) {
            log.today
        } else {
            log.today - 1
        };
        for day in (i32::MIN..=start).rev() {
            if !log.daily.contains_key(&day) {
                break;
            }
            streak += 1;
        }
        let mut daily_reviews = Vec::with_capacity(14);
        for day in log.today - 13..=log.today {
            let date = NaiveDate::from_num_days_from_ce_opt(day)
                .ok_or_else(|| invalid("learning day outside calendar range"))?;
            daily_reviews.push(DailyReviews {
                date: date.format("%Y-%m-%d").to_string(),
                count: *log.daily.get(&day).unwrap_or(&0),
            });
        }
        tx.commit()?;
        Ok(Stats {
            today_reviewed: *log.daily.get(&log.today).unwrap_or(&0),
            today_new: log.today_new,
            today_review_cards: log.today_review,
            passed_count,
            streak,
            daily_reviews,
        })
    }
}

type SiblingKey = (String, String, String);

fn sibling_key(card: &Card) -> Option<SiblingKey> {
    let reference = &card.reference;
    reference.sibling_group_id.as_ref().map(|id| {
        (
            reference.course_id.clone(),
            reference.module_id.clone(),
            id.clone(),
        )
    })
}

struct LogCounts {
    today: i32,
    daily: BTreeMap<i32, usize>,
    today_new: usize,
    today_review: usize,
    siblings: HashMap<SiblingKey, String>,
}

fn log_counts(conn: &Connection, now: Timestamp, rollover_hour: u32) -> Result<LogCounts> {
    let today = study_day(now, rollover_hour)
        .ok_or_else(|| invalid("timestamp outside learning calendar"))?;
    let mut counts = LogCounts {
        today,
        daily: BTreeMap::new(),
        today_new: 0,
        today_review: 0,
        siblings: Default::default(),
    };
    let mut stmt = conn.prepare(
        "SELECT r.reviewed_at,r.is_new,r.state_before,c.course_id,c.module_id,
        c.sibling_group_id,c.card_id FROM revlog AS r JOIN srs_cards AS c USING (card_id)
        WHERE r.reviewed_at <= ?1 ORDER BY r.reviewed_at,r.event_id",
    )?;
    let mut rows = stmt.query([now])?;
    while let Some(row) = rows.next()? {
        let Some(day) = study_day(row.get(0)?, rollover_hour) else {
            continue;
        };
        *counts.daily.entry(day).or_default() += 1;
        if day == today {
            counts.today_new += usize::from(row.get::<_, bool>(1)?);
            counts.today_review += usize::from(row.get::<_, String>(2)? == "review");
            if let Some(sibling) = row.get::<_, Option<String>>(5)? {
                counts
                    .siblings
                    .insert((row.get(3)?, row.get(4)?, sibling), row.get(6)?);
            }
        }
    }
    Ok(counts)
}

fn study_day(time: Timestamp, rollover_hour: u32) -> Option<i32> {
    let utc: DateTime<Utc> = DateTime::from_timestamp_millis(time)?;
    let local = utc.with_timezone(&Local);
    let civil = local.naive_utc().checked_add_offset(*local.offset())?;
    Some(civil.date().num_days_from_ce() - i32::from(civil.hour() < rollover_hour))
}
