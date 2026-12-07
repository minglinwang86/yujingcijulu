//! Application setup shared by the desktop binary and the Tauri mobile launcher.

#[cfg(target_os = "android")]
mod android_assets;
mod assets;
mod bootstrap;
mod commands;

use assets::Assets;
use srs_core::StudyService;
use std::{
    env, fs, io,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::Manager;

fn lock_database(data_dir: &Path) -> io::Result<fs::File> {
    // Keep using the bootstrap lock file so a V0.2 launch also detects a V0.1
    // process that is currently bootstrapping. Keep the file itself across exits.
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(data_dir.join("study_user.sqlite.bootstrap.lock"))?;
    #[cfg(desktop)]
    match lock.try_lock() {
        Ok(()) => {}
        Err(fs::TryLockError::WouldBlock) => {
            return Err(io::Error::new(
                io::ErrorKind::WouldBlock,
                "语境词句录已在运行",
            ));
        }
        Err(fs::TryLockError::Error(error)) => return Err(error),
    }
    #[cfg(not(desktop))]
    lock.lock()?;
    Ok(lock)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(desktop)]
    let database_lock = std::sync::Arc::new(std::sync::OnceLock::new());
    #[cfg(desktop)]
    let setup_lock = database_lock.clone();
    tauri::Builder::default()
        .setup(move |app| {
            let data_dir = app.path().app_data_dir()?;
            fs::create_dir_all(&data_dir)?;

            let _lock = lock_database(&data_dir)?;
            #[cfg(desktop)]
            // Hold the lock outside managed state through SQLite shutdown.
            setup_lock.set(_lock).expect("setup runs once");

            #[cfg(target_os = "android")]
            let resource_dir = Some(android_assets::extract(&data_dir)?);
            #[cfg(not(target_os = "android"))]
            let resource_dir = app.path().resource_dir().ok();

            let current_dir = if cfg!(dev) {
                env::current_dir().ok()
            } else {
                None
            };
            let executable = if cfg!(dev) {
                env::current_exe().ok()
            } else {
                None
            };
            let assets = Assets::discover(
                resource_dir.as_deref(),
                Some(&data_dir),
                current_dir.as_deref(),
                executable.as_deref(),
            );
            let database = data_dir.join("study_user.sqlite");
            let service = StudyService::open(&database)?;
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)?
                .as_millis()
                .try_into()?;
            bootstrap::install(&service, &database, &assets, now)?;
            app.manage(service);
            app.manage(assets);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::register_course,
            commands::list_courses,
            commands::remove_course,
            commands::index_course_sentences,
            commands::register_grammar_book,
            commands::list_grammar_books,
            commands::get_chapter_state,
            commands::set_chapter_studied,
            commands::save_chapter_note,
            commands::find_linked_sentences,
            commands::register_dict_pack,
            commands::list_dict_packs,
            commands::upsert_word_note,
            commands::get_word_note,
            commands::sync_course_groups,
            commands::get_card,
            commands::get_group_progress,
            commands::is_sentence_passed,
            commands::toggle_sentence_pass,
            commands::reset_group_pass,
            commands::create_notebook,
            commands::list_notebooks,
            commands::list_notebook_items,
            commands::add_to_notebook,
            commands::remove_from_notebook,
            commands::get_params,
            commands::update_params,
            commands::reset_params,
            commands::preview_intervals,
            commands::review_card,
            commands::undo_last_review,
            commands::get_due_queue,
            commands::get_stats,
            commands::export_backup_json,
            commands::import_backup_json,
            commands::load_module_data,
            commands::load_course_dict,
            commands::load_default_wordbooks,
            commands::load_default_phrases,
            commands::resolve_audio_path,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Italian Study");
    #[cfg(desktop)]
    drop(database_lock);
}

#[cfg(test)]
mod tests;
