//! Tauri IPC adapters for the study service and its read-only content files.

use crate::assets::Assets;
use serde_json::Value;
use srs_core::{
    Card, CardRef, ChapterState, DueQueue, GroupInput, GroupProgress, IndexedSentence,
    IntervalPreview, LinkedSentence, Notebook, NotebookMode, Package, QueueFilter, Rating,
    SrsParams, Stats, StudyService, Timestamp,
};
use std::fmt::Display;
use tauri::{AppHandle, Manager, State};

fn ipc_error(error: impl Display) -> String {
    error.to_string()
}

#[tauri::command]
pub fn register_course(
    service: State<'_, StudyService>,
    assets: State<'_, Assets>,
    manifest: Value,
    now: Timestamp,
) -> Result<Package, String> {
    assets.register_course(&service, manifest, now)
}

#[tauri::command]
pub fn list_courses(service: State<'_, StudyService>) -> Result<Vec<Package>, String> {
    service.list_courses().map_err(ipc_error)
}

#[tauri::command]
pub fn remove_course(
    service: State<'_, StudyService>,
    course_id: String,
    keep_progress: bool,
) -> Result<bool, String> {
    service
        .remove_course(&course_id, keep_progress)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn index_course_sentences(
    service: State<'_, StudyService>,
    course_id: String,
    module_id: String,
    sentences: Vec<IndexedSentence>,
) -> Result<usize, String> {
    service
        .index_course_sentences(&course_id, &module_id, &sentences)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn register_grammar_book(
    service: State<'_, StudyService>,
    manifest: Value,
    now: Timestamp,
) -> Result<Package, String> {
    service
        .register_grammar_book(&manifest, now)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn list_grammar_books(service: State<'_, StudyService>) -> Result<Vec<Package>, String> {
    service.list_grammar_books().map_err(ipc_error)
}

#[tauri::command]
pub fn get_chapter_state(
    service: State<'_, StudyService>,
    book_id: String,
    chapter_id: String,
) -> Result<ChapterState, String> {
    service
        .get_chapter_state(&book_id, &chapter_id)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn set_chapter_studied(
    service: State<'_, StudyService>,
    book_id: String,
    chapter_id: String,
    studied: bool,
) -> Result<(), String> {
    service
        .set_chapter_studied(&book_id, &chapter_id, studied)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn save_chapter_note(
    service: State<'_, StudyService>,
    book_id: String,
    chapter_id: String,
    note: String,
) -> Result<(), String> {
    service
        .save_chapter_note(&book_id, &chapter_id, &note)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn find_linked_sentences(
    service: State<'_, StudyService>,
    course_id: Option<String>,
    grammar_tags: Vec<String>,
    limit: u32,
) -> Result<Vec<LinkedSentence>, String> {
    service
        .find_linked_sentences(course_id.as_deref(), &grammar_tags, limit)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn register_dict_pack(
    service: State<'_, StudyService>,
    manifest: Value,
    now: Timestamp,
) -> Result<Package, String> {
    service
        .register_dict_pack(&manifest, now)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn list_dict_packs(service: State<'_, StudyService>) -> Result<Vec<Package>, String> {
    service.list_dict_packs().map_err(ipc_error)
}

#[tauri::command]
pub fn upsert_word_note(
    service: State<'_, StudyService>,
    target_lang: String,
    word: String,
    note: String,
    now: Timestamp,
) -> Result<(), String> {
    service
        .upsert_word_note(&target_lang, &word, &note, now)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn get_word_note(
    service: State<'_, StudyService>,
    target_lang: String,
    word: String,
) -> Result<Option<String>, String> {
    service
        .get_word_note(&target_lang, &word)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn sync_course_groups(
    service: State<'_, StudyService>,
    course_id: String,
    groups: Vec<GroupInput>,
) -> Result<usize, String> {
    service
        .sync_course_groups(&course_id, &groups)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn get_card(service: State<'_, StudyService>, card_id: String) -> Result<Card, String> {
    service.get_card(&card_id).map_err(ipc_error)
}

#[tauri::command]
pub fn get_group_progress(
    service: State<'_, StudyService>,
    card_id: String,
) -> Result<GroupProgress, String> {
    service.get_group_progress(&card_id).map_err(ipc_error)
}

#[tauri::command]
pub fn is_sentence_passed(
    service: State<'_, StudyService>,
    course_id: String,
    module_id: String,
    sentence_id: String,
) -> Result<bool, String> {
    service
        .is_sentence_passed(&course_id, &module_id, &sentence_id)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn toggle_sentence_pass(
    service: State<'_, StudyService>,
    course_id: String,
    module_id: String,
    sentence_id: String,
    now: Timestamp,
) -> Result<bool, String> {
    service
        .toggle_sentence_pass(&course_id, &module_id, &sentence_id, now)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn reset_group_pass(
    service: State<'_, StudyService>,
    card_id: String,
) -> Result<GroupProgress, String> {
    service.reset_group_pass(&card_id).map_err(ipc_error)
}

#[tauri::command]
pub fn create_notebook(
    service: State<'_, StudyService>,
    name: String,
    mode: NotebookMode,
    course_id: Option<String>,
) -> Result<Notebook, String> {
    service
        .create_notebook(&name, mode, course_id.as_deref())
        .map_err(ipc_error)
}

#[tauri::command]
pub fn list_notebooks(service: State<'_, StudyService>) -> Result<Vec<Notebook>, String> {
    service.list_notebooks().map_err(ipc_error)
}

#[tauri::command]
pub fn list_notebook_items(
    service: State<'_, StudyService>,
    notebook_id: String,
) -> Result<Vec<Card>, String> {
    service.list_notebook_items(&notebook_id).map_err(ipc_error)
}

#[tauri::command]
pub fn add_to_notebook(
    service: State<'_, StudyService>,
    notebook_id: String,
    reference: CardRef,
    now: Timestamp,
) -> Result<Card, String> {
    service
        .add_to_notebook(&notebook_id, reference, now)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn remove_from_notebook(
    service: State<'_, StudyService>,
    notebook_id: String,
    card_id: String,
) -> Result<bool, String> {
    service
        .remove_from_notebook(&notebook_id, &card_id)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn get_params(service: State<'_, StudyService>) -> Result<SrsParams, String> {
    service.get_params().map_err(ipc_error)
}

#[tauri::command]
pub fn update_params(service: State<'_, StudyService>, patch: Value) -> Result<SrsParams, String> {
    service.update_params(&patch).map_err(ipc_error)
}

#[tauri::command]
pub fn reset_params(service: State<'_, StudyService>) -> Result<SrsParams, String> {
    service.reset_params().map_err(ipc_error)
}

#[tauri::command]
pub fn preview_intervals(
    service: State<'_, StudyService>,
    card_id: String,
    now: Timestamp,
) -> Result<[IntervalPreview; 4], String> {
    service.preview_intervals(&card_id, now).map_err(ipc_error)
}

#[tauri::command]
pub fn review_card(
    service: State<'_, StudyService>,
    event_id: String,
    card_id: String,
    rating: Rating,
    now: Timestamp,
) -> Result<Card, String> {
    service
        .review_card(&event_id, &card_id, rating, now)
        .map_err(ipc_error)
}

#[tauri::command]
pub fn undo_last_review(service: State<'_, StudyService>) -> Result<Option<Card>, String> {
    service.undo_last_review().map_err(ipc_error)
}

#[tauri::command]
pub fn get_due_queue(
    service: State<'_, StudyService>,
    filter: QueueFilter,
    now: Timestamp,
) -> Result<DueQueue, String> {
    service.get_due_queue(&filter, now).map_err(ipc_error)
}

#[tauri::command]
pub fn get_stats(service: State<'_, StudyService>, now: Timestamp) -> Result<Stats, String> {
    service.get_stats(now).map_err(ipc_error)
}

#[tauri::command]
pub fn export_backup_json(service: State<'_, StudyService>) -> Result<String, String> {
    service.export_backup_json().map_err(ipc_error)
}

#[tauri::command]
pub fn import_backup_json(service: State<'_, StudyService>, json: String) -> Result<(), String> {
    service.import_backup_json(&json).map_err(ipc_error)
}

#[tauri::command]
pub fn load_module_data(
    assets: State<'_, Assets>,
    course_id: String,
    module_id: String,
) -> Result<Value, String> {
    assets.load_module_data(&course_id, &module_id)
}

#[tauri::command]
pub fn load_course_dict(assets: State<'_, Assets>, course_id: String) -> Result<Value, String> {
    assets.load_course_dict(&course_id)
}

#[tauri::command]
pub fn load_default_wordbooks(
    assets: State<'_, Assets>,
    target_lang: Option<String>,
) -> Result<Vec<Value>, String> {
    assets.load_default_wordbooks(target_lang.as_deref())
}

#[tauri::command]
pub fn load_default_phrases(
    assets: State<'_, Assets>,
    target_lang: Option<String>,
) -> Result<Vec<Value>, String> {
    assets.load_default_phrases(target_lang.as_deref())
}

#[tauri::command]
pub fn resolve_audio_path(
    app: AppHandle,
    assets: State<'_, Assets>,
    course_id: String,
    relative_path: String,
) -> Result<String, String> {
    let path = assets.resolve_audio_path(&course_id, &relative_path)?;
    let path_text = path.to_str().ok_or("audio path is not valid UTF-8")?;
    // The process may start outside the source checkout, so relative scopes alone
    // can't authorize a development recording found through an executable ancestor.
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(ipc_error)?;
    Ok(path_text.to_owned())
}
