//! Install built-in catalogs and resume interrupted content indexing on the next launch.

use crate::assets::{self, Assets, BOOK_ID, COURSE_ID, DICT_ID, ModuleEntry};
use serde::Deserialize;
use serde_json::{Value, json};
use srs_core::{GroupInput, IndexedSentence, StudyService, Timestamp, db};
use std::{error::Error, path::Path};

pub(crate) fn install(
    service: &StudyService,
    database: &Path,
    assets: &Assets,
    now: Timestamp,
) -> Result<(), Box<dyn Error>> {
    if let Some((course_dir, manifest)) = assets.course_manifest(COURSE_ID)? {
        install_course(service, database, &course_dir, &manifest, now)?;
        let dictionary = assets.load_course_dict(COURSE_ID)?;
        if !dictionary.is_null() {
            if dictionary["packId"] != DICT_ID {
                return Err("unexpected built-in dictionary packId".into());
            }
            if !service
                .list_dict_packs()?
                .iter()
                .any(|pack| pack.manifest == dictionary)
            {
                service.register_dict_pack(&dictionary, now)?;
            }
        }
    }

    if !service
        .list_grammar_books()?
        .iter()
        .any(|pack| pack.manifest["bookId"] == BOOK_ID)
        && let Some(book) = assets.grammar_book()?
    {
        if book["bookId"] != BOOK_ID {
            return Err("unexpected built-in grammar bookId".into());
        }
        service.register_grammar_book(&book, now)?;
    }
    Ok(())
}

fn install_course(
    service: &StudyService,
    database: &Path,
    course_dir: &Path,
    manifest: &Value,
    now: Timestamp,
) -> Result<(), Box<dyn Error>> {
    let modules: Vec<ModuleEntry> = serde_json::from_value(manifest["modules"].clone())?;
    let installed = service
        .list_courses()?
        .into_iter()
        .find(|pack| pack.manifest["courseId"] == COURSE_ID);
    let update_manifest = installed
        .as_ref()
        .is_some_and(|pack| pack.manifest != *manifest);
    if installed.is_none() {
        service.register_course(manifest, now)?;
    }

    // StudyService owns the writes. Its public API has no index/group inventory, so
    // count the stored rows here to skip healthy modules and repair incomplete imports.
    let conn = db::open(database)?;
    let mut counts = conn.prepare(
        "SELECT
            (SELECT COUNT(*) FROM course_sentences_index WHERE course_id = ?1 AND module_id = ?2),
            (SELECT COUNT(*) FROM srs_cards WHERE course_id = ?1 AND module_id = ?2
                AND card_type = 'group' AND json_array_length(fsrs_state_json, '$.sentenceIds') > 0)",
    )?;
    for module in modules {
        let (indexed, grouped): (usize, usize) = counts
            .query_row([COURSE_ID, &module.id], |row| {
                Ok((row.get(0)?, row.get(1)?))
            })?;
        let index_needed = update_manifest || indexed != module.sentence_count;
        let groups_needed = update_manifest || grouped < module.group_count;
        if index_needed || groups_needed {
            let module_json = assets::read_module(course_dir, &module.id, &module.data_path)?;
            let (sentences, groups) = module_entries(&module.id, module_json)?;
            if sentences.len() != module.sentence_count || groups.len() != module.group_count {
                return Err(format!(
                    "built-in module {} counts differ from the manifest",
                    module.id
                )
                .into());
            }
            if index_needed {
                service.index_course_sentences(COURSE_ID, &module.id, &sentences)?;
            }
            if groups_needed {
                service.sync_course_groups(COURSE_ID, &groups)?;
            }
        }
    }
    if update_manifest {
        // Keep the old manifest if an update stops midway so the next run retries it.
        service.register_course(manifest, now)?;
    }
    Ok(())
}

#[derive(Deserialize)]
struct BuiltinModule {
    scenes: Vec<Scene>,
}

#[derive(Deserialize)]
struct Scene {
    id: String,
    title: String,
    groups: Vec<Group>,
}

#[derive(Deserialize)]
struct Group {
    id: String,
    title: String,
    sentences: Vec<Sentence>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sentence {
    id: String,
    it: String,
    zh: String,
    #[serde(default)]
    grammar_tags: Vec<String>,
    audio: Option<String>,
}

fn module_entries(
    module_id: &str,
    data: Value,
) -> serde_json::Result<(Vec<IndexedSentence>, Vec<GroupInput>)> {
    let module: BuiltinModule = serde_json::from_value(data)?;
    let mut sentences = Vec::new();
    let mut groups = Vec::new();
    for scene in module.scenes {
        for group in scene.groups {
            let ids = group
                .sentences
                .iter()
                .map(|sentence| sentence.id.clone())
                .collect();
            groups.push(GroupInput {
                module_id: module_id.to_owned(),
                group_id: group.id.clone(),
                sentence_ids: ids,
                meta: json!({"title": group.title, "sceneId": scene.id, "sceneTitle": scene.title}),
            });
            for sentence in group.sentences {
                sentences.push(IndexedSentence {
                    module_id: module_id.to_owned(),
                    scene_id: scene.id.clone(),
                    group_id: group.id.clone(),
                    sentence_id: sentence.id,
                    it: sentence.it,
                    zh: sentence.zh,
                    grammar_tags: sentence.grammar_tags,
                    audio: sentence.audio,
                });
            }
        }
    }
    Ok((sentences, groups))
}
