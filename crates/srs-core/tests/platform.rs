use chrono::{Local, TimeZone};
use serde_json::{Value, json};
use srs_core::*;

const NOW: i64 = 1_768_046_400_000;
const MIN: i64 = 60_000;
const DAY: i64 = 86_400_000;

fn course(id: &str) -> Value {
    json!({"format":"itpk.course","schemaVersion":1,"courseId":id,"title":id,
        "targetLang":"it-IT","nativeLang":"zh-CN","version":"1.0","modules":[]})
}

fn setup() -> StudyService {
    let study = StudyService::open(":memory:").unwrap();
    study.register_course(&course("a"), NOW).unwrap();
    study
}

fn reference(course: &str, kind: CardType, id: &str) -> CardRef {
    CardRef {
        course_id: course.to_owned(),
        module_id: "m03".into(),
        card_type: kind,
        ref_id: id.to_owned(),
        meta: json!({}),
        sibling_group_id: None,
    }
}

fn add_word(study: &StudyService, id: &str) -> Card {
    study
        .add_to_notebook("nb_words", reference("a", CardType::Word, id), NOW)
        .unwrap()
}

fn group() -> GroupInput {
    GroupInput {
        module_id: "m03".into(),
        group_id: "scene-g1".into(),
        sentence_ids: vec!["s1".into(), "m03:s:s2".into()],
        meta: json!({"title":"Mercato"}),
    }
}

#[test]
fn preview_review_steps_and_idempotent_event_replay_agree() {
    let study = setup();
    let card = add_word(&study, "cane");
    let id = &card.card_id;
    let [again, hard, good, easy] = study.preview_intervals(id, NOW).unwrap();
    assert_eq!(
        [again.due_at, hard.due_at, good.due_at, easy.due_at],
        [
            NOW + MIN,
            NOW + 5 * MIN + 30_000,
            NOW + 10 * MIN,
            NOW + 8 * DAY
        ]
    );
    assert_eq!(hard.text, "5.5 分钟");
    assert_eq!(study.get_card(id).unwrap().revision, card.revision);
    let first = study.review_card("event", id, Rating::Again, NOW).unwrap();
    assert_eq!(first.due_at, Some(again.due_at));
    assert_eq!(first.stability, again.stability);
    let second = study
        .review_card("second", id, Rating::Good, NOW + MIN)
        .unwrap();
    assert_eq!(second.step_index, Some(1));
    let third = study
        .review_card("third", id, Rating::Good, NOW + 11 * MIN)
        .unwrap();
    assert_eq!(third.status, CardStatus::Review);
    assert_eq!(
        study.review_card("event", id, Rating::Again, NOW).unwrap(),
        first
    );
    assert_eq!(study.get_card(id).unwrap(), third);
    assert!(matches!(
        study.review_card("event", id, Rating::Hard, NOW),
        Err(Error::EventConflict(_))
    ));
    assert!(study.review_card("older", id, Rating::Good, NOW).is_err());
    let lapse = study.preview_intervals(id, NOW + 2 * DAY).unwrap()[0].clone();
    assert_eq!(lapse.status, CardStatus::Relearning);
    assert_eq!(lapse.due_at, NOW + 2 * DAY + 10 * MIN);
    assert_eq!(
        study
            .get_stats(NOW + DAY)
            .unwrap()
            .daily_reviews
            .iter()
            .map(|day| day.count)
            .sum::<usize>(),
        3
    );
}

#[test]
fn undo_restores_last_committed_review_and_its_quota() {
    let study = setup();
    assert_eq!(study.get_params().unwrap().daily_new_limit, 20);
    assert_eq!(study.undo_last_review().unwrap(), None);
    let first = add_word(&study, "pane");
    let second = add_word(&study, "cane");
    study
        .review_card("first", &first.card_id, Rating::Easy, NOW)
        .unwrap();
    let rated = study
        .review_card("second", &second.card_id, Rating::Again, NOW)
        .unwrap();
    study
        .review_card("first", &first.card_id, Rating::Easy, NOW)
        .unwrap();
    assert_eq!(study.get_stats(NOW).unwrap().today_new, 2);
    assert_eq!(study.undo_last_review().unwrap(), Some(second.clone()));
    assert_eq!(study.get_card(&second.card_id).unwrap(), second);
    assert_eq!(study.get_stats(NOW).unwrap().today_new, 1);
    assert_eq!(study.get_stats(NOW).unwrap().today_reviewed, 1);
    assert_eq!(study.undo_last_review().unwrap(), None);
    assert_eq!(
        study
            .review_card("second", &second.card_id, Rating::Again, NOW)
            .unwrap(),
        rated
    );
    let updated = add_word(&study, "cane");
    assert_eq!(study.undo_last_review().unwrap(), None);
    assert_eq!(study.get_card(&second.card_id).unwrap(), updated);
}

#[test]
fn v1_database_migrates_without_changing_review_history_or_params() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(format!(
        "../../target/v1-test-{}.sqlite",
        uuid::Uuid::new_v4()
    ));
    let study = StudyService::open(&path).unwrap();
    study.register_course(&course("a"), NOW).unwrap();
    study.update_params(&json!({"dailyNewLimit":8})).unwrap();
    let original = add_word(&study, "pane");
    let card = study
        .review_card("old", &original.card_id, Rating::Again, NOW)
        .unwrap();
    drop(study);
    let v1 = rusqlite::Connection::open(&path).unwrap();
    v1.execute_batch("DROP TABLE review_undo; PRAGMA user_version=1;")
        .unwrap();
    drop(v1);
    let study = StudyService::open(&path).unwrap();
    assert_eq!(study.get_card(&card.card_id).unwrap(), card);
    assert_eq!(study.get_params().unwrap().daily_new_limit, 8);
    assert_eq!(study.get_stats(NOW).unwrap().today_reviewed, 1);
    assert_eq!(study.undo_last_review().unwrap(), None);
    study
        .review_card("new", &card.card_id, Rating::Good, NOW + MIN)
        .unwrap();
    drop(study);
    let study = StudyService::open(&path).unwrap();
    assert_eq!(study.undo_last_review().unwrap(), Some(card));
    drop(study);
    std::fs::remove_file(path).unwrap();
}

#[test]
fn custom_params_apply_atomically_and_reset() {
    let study = setup();
    let card = add_word(&study, "cane");
    let mut weights = fsrs::DEFAULT_WEIGHTS;
    weights[3] = 50.0;
    let configured = study
        .update_params(&json!({"desiredRetention":0.95,"dailyNewLimit":1,
        "dailyReviewLimit":2,"learningStepsMin":[0.25,4],"relearningStepsMin":[],
        "maxIntervalDays":3,"rolloverHour":2,"weights":weights}))
        .unwrap();
    let previews = study.preview_intervals(&card.card_id, NOW).unwrap();
    assert_eq!(previews[0].due_at, NOW + 15_000);
    assert_eq!(previews[3].due_at, NOW + 3 * DAY);
    assert_eq!(previews[3].stability, 50.0);
    assert!(
        study
            .update_params(&json!({"desiredRetention":0.69,"dailyNewLimit":3}))
            .is_err()
    );
    assert!(
        study
            .update_params(&json!({"weights":vec![0.01;21]}))
            .is_err()
    );
    assert_eq!(study.get_params().unwrap(), configured);
    assert_eq!(study.reset_params().unwrap(), SrsParams::default());
}

#[test]
fn pass_lifecycle_preserves_group_schedule_and_course_namespace() {
    let study = setup();
    study.register_course(&course("b"), NOW).unwrap();
    for course in ["a", "b"] {
        study.sync_course_groups(course, &[group()]).unwrap();
    }
    let a = "a:m03:g:scene:1";
    let b = "b:m03:g:scene:1";
    let reviewed = study.review_card("a-group", a, Rating::Easy, NOW).unwrap();
    assert!(study.toggle_sentence_pass("a", "m03", "s1", NOW).unwrap());
    assert_eq!(study.get_group_progress(a).unwrap().remaining_ids, ["s2"]);
    assert_eq!(study.get_group_progress(b).unwrap().passed_count, 0);
    assert!(
        study
            .toggle_sentence_pass("a", "m03", "m03:s:s2", NOW)
            .unwrap()
    );
    assert_eq!(study.get_card(a).unwrap().status, CardStatus::Graduated);
    assert!(study.preview_intervals(a, NOW).is_err());
    assert_eq!(
        study
            .get_due_queue(&QueueFilter::default(), NOW + 30 * DAY)
            .unwrap()
            .cards[0]
            .card_id,
        b
    );
    let progress = study.reset_group_pass(a).unwrap();
    assert_eq!(progress.passed_count, 0);
    let resumed = study.get_card(a).unwrap();
    assert_eq!(
        (resumed.status, resumed.due_at, resumed.stability),
        (reviewed.status, reviewed.due_at, reviewed.stability)
    );
    assert!(study.remove_course("a", true).unwrap());
    assert_eq!(study.get_card(a).unwrap(), resumed);
    assert_eq!(
        study
            .get_due_queue(&QueueFilter::default(), NOW + 30 * DAY)
            .unwrap()
            .due_count,
        1
    );
    study.register_course(&course("a"), NOW + 1).unwrap();
    study.sync_course_groups("a", &[group()]).unwrap();
    assert_eq!(study.get_card(a).unwrap().due_at, resumed.due_at);
    assert!(study.remove_course("a", false).unwrap());
    assert!(study.get_card(a).is_err());
    assert!(study.get_card(b).is_ok());
}

#[test]
fn mixed_notebooks_filter_and_share_daily_limits() {
    let study = setup();
    study.register_course(&course("b"), NOW).unwrap();
    study.sync_course_groups("a", &[group()]).unwrap();
    let mixed = study
        .create_notebook("Mercato", NotebookMode::Mixed, None)
        .unwrap();
    let scoped = study
        .create_notebook("Local", NotebookMode::Word, Some("a"))
        .unwrap();
    let id = mixed.notebook_id;
    let mut cards = Vec::new();
    for (course, kind, rf) in [
        ("a", CardType::Group, "scene-g1"),
        ("a", CardType::Sentence, "s1"),
        ("b", CardType::Word, "pane"),
    ] {
        cards.push(
            study
                .add_to_notebook(&id, reference(course, kind, rf), NOW)
                .unwrap(),
        );
    }
    assert!(
        study
            .add_to_notebook(
                &scoped.notebook_id,
                reference("b", CardType::Word, "pane"),
                NOW
            )
            .is_err()
    );
    assert!(
        study
            .add_to_notebook(
                &scoped.notebook_id,
                reference("a", CardType::Sentence, "s1"),
                NOW
            )
            .is_err()
    );
    let mut filter = QueueFilter {
        notebook_id: Some(id.clone()),
        ..Default::default()
    };
    assert_eq!(study.get_due_queue(&filter, NOW).unwrap().new_count, 3);
    filter.course_id = Some("a".into());
    filter.card_type = Some(CardType::Sentence);
    assert_eq!(
        study.get_due_queue(&filter, NOW).unwrap().cards,
        vec![cards[1].clone()]
    );
    study.update_params(&json!({"dailyNewLimit":1})).unwrap();
    study
        .review_card("word", &cards[2].card_id, Rating::Again, NOW)
        .unwrap();
    assert_eq!(study.get_due_queue(&filter, NOW).unwrap().due_count, 0);
    filter.course_id = None;
    filter.card_type = None;
    assert_eq!(
        study
            .get_due_queue(&filter, NOW + MIN)
            .unwrap()
            .learning_count,
        1
    );
    assert!(study.remove_from_notebook(&id, &cards[2].card_id).unwrap());
    assert!(!study.remove_from_notebook(&id, &cards[2].card_id).unwrap());
    assert!(study.get_card(&cards[2].card_id).is_ok());
}

#[test]
fn learning_day_rollover_review_limit_streak_and_siblings() {
    let study = setup();
    study
        .update_params(&json!({"rolloverHour":4,"dailyReviewLimit":1,"maxIntervalDays":1}))
        .unwrap();
    let at = |day, hour| {
        Local
            .with_ymd_and_hms(2026, 1, day, hour, 0, 0)
            .single()
            .unwrap()
            .timestamp_millis()
    };
    let mut front = reference("a", CardType::Sentence, "s1-audio");
    front.sibling_group_id = Some("s1".into());
    let mut back = front.clone();
    back.ref_id = "s1-speaking".into();
    let front = study.add_to_notebook("nb_sentences", front, NOW).unwrap();
    let back = study.add_to_notebook("nb_sentences", back, NOW).unwrap();
    let start = at(10, 4);
    let queue = study.get_due_queue(&QueueFilter::default(), start).unwrap();
    assert_eq!(queue.cards.len(), 1);
    assert_eq!(queue.cards[0].card_id, front.card_id);
    study
        .review_card("first", &front.card_id, Rating::Easy, start)
        .unwrap();
    assert_eq!(
        study
            .get_due_queue(&QueueFilter::default(), at(11, 3))
            .unwrap()
            .due_count,
        0
    );
    let word = add_word(&study, "pane");
    study
        .review_card("word-review", &word.card_id, Rating::Easy, start)
        .unwrap();
    assert_eq!(
        study
            .get_due_queue(&QueueFilter::default(), at(11, 4))
            .unwrap()
            .review_count,
        1
    );
    study
        .review_card("second", &front.card_id, Rating::Easy, at(11, 4))
        .unwrap();
    let queue = study
        .get_due_queue(&QueueFilter::default(), at(11, 4))
        .unwrap();
    assert_eq!(queue.review_count, 0);
    assert!(!queue.cards.contains(&back));
    let stats = study.get_stats(at(12, 4)).unwrap();
    assert_eq!(
        (
            stats.streak,
            stats.today_reviewed,
            stats.daily_reviews.len()
        ),
        (2, 0, 14)
    );
    assert_eq!(stats.daily_reviews[12].count, 1);
    assert_eq!(stats.daily_reviews[11].count, 2);
}

#[test]
fn grammar_book_state_and_examples_are_independent_across_courses() {
    let study = StudyService::open(":memory:").unwrap();
    let grammar = |id| {
        json!({"format":"itpk.grammar-book","schemaVersion":1,"bookId":id,
        "title":"Grammatica","targetLang":"it-IT","nativeLang":"zh-CN","chapters":[
        {"id":"a2.passato_prossimo","title":"Passato prossimo","grammarTags":["a2.passato_prossimo"]}]})
    };
    for book in ["it-a1-b2", "second"] {
        study.register_grammar_book(&grammar(book), NOW).unwrap();
    }
    let tag = "a2.passato_prossimo";
    study
        .save_chapter_note("it-a1-b2", tag, "练习分词配合")
        .unwrap();
    study.set_chapter_studied("it-a1-b2", tag, true).unwrap();
    assert_eq!(
        study.get_chapter_state("it-a1-b2", tag).unwrap(),
        ChapterState {
            studied: true,
            user_note: "练习分词配合".into()
        }
    );
    assert!(!study.get_chapter_state("second", tag).unwrap().studied);
    assert!(
        study
            .save_chapter_note("second", "unknown", "error")
            .is_err()
    );
    assert_eq!(study.list_grammar_books().unwrap().len(), 2);
    for id in ["a", "b"] {
        study.register_course(&course(id), NOW).unwrap();
    }
    let sentence = IndexedSentence {
        module_id: "m03".into(),
        scene_id: "scene".into(),
        group_id: "scene-g1".into(),
        sentence_id: "m03:s:s1".into(),
        it: "Ho comprato il pane.".into(),
        zh: "我买了面包。".into(),
        grammar_tags: vec![tag.into(), "a2.auxiliary".into()],
        audio: Some("audio/s1.mp3".into()),
    };
    for id in ["a", "b"] {
        study
            .index_course_sentences(id, "m03", std::slice::from_ref(&sentence))
            .unwrap();
    }
    assert_eq!(study.list_courses().unwrap().len(), 2);
    let tags = vec![tag.into(), "a2.auxiliary".into(), tag.into()];
    let pairs = study.find_linked_sentences(None, &tags, 10).unwrap();
    assert_eq!(
        pairs
            .iter()
            .map(|row| row.course_id.as_str())
            .collect::<Vec<_>>(),
        ["a", "b"]
    );
    assert_eq!(pairs[0].sentence, sentence);
    assert_eq!(
        study.find_linked_sentences(Some("b"), &tags, 1).unwrap()[0].course_id,
        "b"
    );
    assert!(
        study
            .find_linked_sentences(None, &["a2.passato".into()], 10)
            .unwrap()
            .is_empty()
    );
    assert!(
        study
            .index_course_sentences("b", "m03", &[sentence.clone(), sentence])
            .is_err()
    );
    assert_eq!(
        study
            .find_linked_sentences(Some("b"), &tags, 10)
            .unwrap()
            .len(),
        1
    );
    study.remove_course("b", true).unwrap();
    assert_eq!(
        study.find_linked_sentences(None, &tags, 10).unwrap().len(),
        1
    );
}

#[test]
fn native_backup_roundtrip_restores_data_and_rejects_bad_rows_atomically() {
    let study = setup();
    let card = add_word(&study, "sciacquone");
    study
        .review_card("native-event", &card.card_id, Rating::Good, NOW)
        .unwrap();
    let dict = json!({"format":"itpk.dict-pack","schemaVersion":1,"packId":"custom_it_en_zh_v1",
        "title":"自定义意英中补充词典","entries":[{"word":"sciacquone","zh":["冲水装置"]}]});
    study.register_dict_pack(&dict, NOW).unwrap();
    study
        .upsert_word_note("it-IT", "sciacquone", "冲水装置", NOW)
        .unwrap();
    let json = study.export_backup_json().unwrap();
    let restored = StudyService::open(":memory:").unwrap();
    restored.import_backup_json(&json).unwrap();
    assert_eq!(restored.export_backup_json().unwrap(), json);
    assert_eq!(
        restored
            .get_word_note("it-IT", "sciacquone")
            .unwrap()
            .as_deref(),
        Some("冲水装置")
    );
    assert_eq!(restored.list_dict_packs().unwrap()[0].manifest, dict);
    assert_eq!(restored.list_notebook_items("nb_words").unwrap().len(), 1);
    let retry = restored
        .review_card("native-event", &card.card_id, Rating::Good, NOW)
        .unwrap();
    assert_eq!(retry, study.get_card(&card.card_id).unwrap());
    let mut broken: Value = serde_json::from_str(&json).unwrap();
    broken["tables"]["srs_cards"][0]["due_at"] = json!(NOW);
    assert!(restored.import_backup_json(&broken.to_string()).is_err());
    assert_eq!(restored.export_backup_json().unwrap(), json);
    let mut broken: Value = serde_json::from_str(&json).unwrap();
    broken["tables"]["revlog"][0]["result_json"]["dueAt"] = json!(NOW + MIN);
    assert!(restored.import_backup_json(&broken.to_string()).is_err());
    assert_eq!(restored.export_backup_json().unwrap(), json);
}

#[test]
fn legacy_pass_on_a_later_group_resets_stats_and_keeps_other_modules_independent() {
    let study = setup();
    study
        .import_backup_json(include_str!("fixtures/html-v1.json"))
        .unwrap();
    let input = |module_id: &str| GroupInput {
        module_id: module_id.into(),
        group_id: "imported-later".into(),
        sentence_ids: vec!["unindexed-sentence".into()],
        meta: json!({}),
    };
    study
        .sync_course_groups(LEGACY_COURSE_ID, &[input("m04"), input("m05")])
        .unwrap();
    let m04 = format!("{LEGACY_COURSE_ID}:m04:g:imported-later");
    let m05 = format!("{LEGACY_COURSE_ID}:m05:g:imported-later");
    assert!(study.get_group_progress(&m04).unwrap().all_passed);
    assert!(study.get_group_progress(&m05).unwrap().all_passed);
    study.reset_group_pass(&m04).unwrap();
    assert!(study.get_group_progress(&m05).unwrap().all_passed);
    assert_eq!(study.get_stats(NOW).unwrap().passed_count, 3);
    study.reset_group_pass(&m05).unwrap();
    assert_eq!(study.get_stats(NOW).unwrap().passed_count, 2);
}

#[test]
fn html_export_import_preserves_state_pass_history_and_mixed_membership() {
    let study = setup();
    let native_card = add_word(&study, "native");
    let snapshot = include_str!("fixtures/html-v1.json");
    study.import_backup_json(snapshot).unwrap();
    let group = format!("{LEGACY_COURSE_ID}:m03:g:U3.1:1");
    assert!(study.get_card(&native_card.card_id).is_ok());
    assert_eq!(study.get_params().unwrap().daily_new_limit, 10);
    assert_eq!(study.get_params().unwrap().desired_retention, 0.94);
    assert_eq!(
        study.get_card(&group).unwrap().resume_status,
        Some(CardStatus::Relearning)
    );
    assert_eq!(study.get_group_progress(&group).unwrap().passed_count, 2);
    assert!(
        study
            .is_sentence_passed(LEGACY_COURSE_ID, "m03", "unindexed-sentence")
            .unwrap()
    );
    assert_eq!(
        study
            .list_notebook_items("html:nb_1")
            .unwrap()
            .iter()
            .map(|card| card.reference.card_type)
            .collect::<Vec<_>>(),
        [CardType::Group, CardType::Sentence, CardType::Word]
    );
    let later = NOW + 10 * DAY;
    assert_eq!(
        study
            .get_stats(later)
            .unwrap()
            .daily_reviews
            .iter()
            .map(|day| day.count)
            .sum::<usize>(),
        4
    );
    assert_eq!(study.reset_group_pass(&group).unwrap().passed_count, 0);
    let resumed = study.get_card(&group).unwrap();
    assert_eq!(resumed.step_mode, Some(CardStatus::Relearning));
    assert_eq!(resumed.due_at, Some(later + 10 * MIN));
    assert_eq!(study.get_stats(later).unwrap().passed_count, 1);
    study.import_backup_json(snapshot).unwrap();
    let exported = study.export_backup_json().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&exported).unwrap()["tables"]["revlog"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
    let restored = StudyService::open(":memory:").unwrap();
    restored.import_backup_json(&exported).unwrap();
    assert_eq!(restored.export_backup_json().unwrap(), exported);
}

#[test]
fn sqlite_wal_migration_persistence_and_concurrent_event_deduplication() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../target");
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("test-{}.sqlite", uuid::Uuid::new_v4()));
    let study = StudyService::open(&path).unwrap();
    study.register_course(&course("a"), NOW).unwrap();
    let card = add_word(&study, "pane");
    let other = StudyService::open(&path).unwrap();
    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        let rate = |service: &StudyService| {
            barrier.wait();
            service
                .review_card("same", &card.card_id, Rating::Good, NOW)
                .unwrap()
        };
        let main_service = &study;
        let first = scope.spawn(move || rate(main_service));
        assert_eq!(rate(&other), first.join().unwrap());
    });
    assert_eq!(study.get_stats(NOW).unwrap().today_reviewed, 1);
    assert_eq!(study.get_card(&card.card_id).unwrap().revision, 1);
    drop((study, other));
    let conn = db::open(&path).unwrap();
    let journal: String = conn
        .pragma_query_value(None, "journal_mode", |row| row.get(0))
        .unwrap();
    let version: u32 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!((journal.as_str(), version), ("wal", 2));
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM revlog", [], |row| row
            .get::<_, u32>(0))
            .unwrap(),
        1
    );
    drop(conn);
    std::fs::remove_file(path).unwrap();
}
