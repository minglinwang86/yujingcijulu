use crate::{
    assets::{Assets, BOOK_ID, COURSE_ID, DICT_ID},
    bootstrap,
};
use serde_json::json;
use srs_core::{StudyService, db};
use std::{
    fs,
    path::{Path, PathBuf},
};

const NOW: i64 = 1_800_000_000_000;
const COURSE_SENTENCE_COUNT: usize = 2_222;
const DICTIONARY_ENTRY_COUNT: usize = 3_089;
const M03_AUDIO: &str = "audio/v0.1/module03/U3.1-01.mp3";
const M03_GROUP_CARD: &str = "it_daily_b1_v01:m03:g:3.1:1";

fn source_dir() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
}

fn source_assets() -> Assets {
    Assets::discover(None, None, Some(source_dir()), None)
}

#[test]
fn loads_all_180_default_phrases_and_filters_by_language() {
    let assets = source_assets();
    let packs = assets.load_default_phrases(Some(" it-it ")).unwrap();
    let pack = packs
        .iter()
        .find(|pack| pack["packId"] == "it_phrases_a1_b1_v1")
        .unwrap();
    assert_eq!(pack["nativeLang"], "zh-CN");
    let groups = pack["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 6);
    assert_eq!(
        groups
            .iter()
            .map(|group| group["phrases"].as_array().unwrap().len())
            .sum::<usize>(),
        180
    );
    assert!(
        assets
            .load_default_phrases(Some("fr-FR"))
            .unwrap()
            .is_empty()
    );
}

#[cfg(desktop)]
#[test]
fn database_lock_excludes_another_process_and_allows_restart() {
    const CHILD: &str = "ITPK_TEST_LOCK_CHILD_DIR";
    if let Some(dir) = std::env::var_os(CHILD) {
        let error = crate::lock_database(Path::new(&dir)).unwrap_err();
        assert_eq!(error.kind(), std::io::ErrorKind::WouldBlock);
        return;
    }
    let data = tempfile::tempdir().unwrap();
    let lock = crate::lock_database(data.path()).unwrap();
    let child = std::process::Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "tests::database_lock_excludes_another_process_and_allows_restart",
        ])
        .env(CHILD, data.path())
        .output()
        .unwrap();
    let output = String::from_utf8_lossy(&child.stdout);
    assert!(
        child.status.success() && output.contains("1 passed"),
        "{output}"
    );
    drop(lock);
    assert!(crate::lock_database(data.path()).is_ok());
}

#[test]
fn validates_external_course_resources_and_installs_inline_modules() {
    let data = tempfile::tempdir().unwrap();
    let assets = Assets::discover(None, Some(data.path()), None, None);
    let service = StudyService::open(":memory:").unwrap();
    let mut manifest = json!({
        "format": "itpk.course", "schemaVersion": 1, "courseId": "external",
        "title": "External", "version": "1.0", "targetLang": "it-IT", "nativeLang": "zh-CN",
        "modules": [{"id": "m01", "dataPath": "original/unit.json"}]
    });
    let error = assets
        .register_course(&service, manifest.clone(), NOW)
        .unwrap_err();
    assert!(
        error.contains("missing module asset") && error.contains("original/unit.json"),
        "{error}"
    );
    assert!(service.list_courses().unwrap().is_empty());
    manifest["modulesData"] =
        json!({"m01": {"schemaVersion":1,"module":{"key":"unexpected"},"scenes":[]}});
    assert!(
        assets
            .register_course(&service, manifest.clone(), NOW)
            .is_err()
    );
    assert!(!data.path().join("courses/external").exists());
    let module = json!({"schemaVersion":1,"module":{"key":"m01"},"scenes":[]});
    manifest["modulesData"]["m01"] = module.clone();
    let mut invalid = manifest.clone();
    invalid["title"] = json!("");
    assert!(assets.register_course(&service, invalid, NOW).is_err());
    assert!(!data.path().join("courses/external").exists());
    let installed = assets
        .register_course(&service, manifest.clone(), NOW)
        .unwrap()
        .manifest;
    assert!(installed.get("modulesData").is_none());
    assert_eq!(installed["modules"][0]["dataPath"], "modules/m01.json");
    assert!(
        data.path()
            .join("courses/external/modules/m01.json")
            .is_file()
    );
    let reopened = Assets::discover(None, Some(data.path()), None, None);
    assert_eq!(
        reopened.load_module_data("external", "m01").unwrap(),
        module
    );
    assert_eq!(
        reopened
            .register_course(&service, manifest, NOW)
            .unwrap()
            .manifest,
        installed
    );
    assert_eq!(
        reopened
            .register_course(&service, installed.clone(), NOW)
            .unwrap()
            .manifest,
        installed
    );
    fs::remove_file(data.path().join("courses/external/modules/m01.json")).unwrap();
    assert!(
        reopened
            .register_course(&service, installed, NOW)
            .unwrap_err()
            .contains("asset not found")
    );
}

#[test]
fn discovers_assets_from_resource_dir_and_repository_anchors() {
    let study_app = source_dir().parent().unwrap();
    let repository = study_app.parent().unwrap();
    let outside = tempfile::tempdir().unwrap();
    for location in [repository, study_app, source_dir()] {
        let assets = Assets::discover(Some(outside.path()), None, Some(location), None);
        assert_eq!(
            assets.course_manifest(COURSE_ID).unwrap().unwrap().1["stats"]["modules"],
            10
        );
        assert!(assets.grammar_book().unwrap().is_some());
        assert_eq!(
            assets.resolve_audio_path(COURSE_ID, M03_AUDIO).unwrap(),
            dunce::canonicalize(repository.join("app").join(M03_AUDIO)).unwrap()
        );
    }

    let executable = study_app.join("target/debug/italian-study.exe");
    let assets = Assets::discover(None, None, Some(outside.path()), Some(&executable));
    assert!(assets.course_manifest(COURSE_ID).unwrap().is_some());
    assert!(assets.resolve_audio_path(COURSE_ID, M03_AUDIO).is_ok());

    let packaged = Assets::discover(Some(&study_app.join("assets-built")), None, None, None);
    assert!(packaged.course_manifest(COURSE_ID).unwrap().is_some());
    assert_eq!(packaged.grammar_book().unwrap().unwrap()["bookId"], BOOK_ID);
}

#[test]
fn reads_m03_and_built_in_dictionary() {
    let assets = source_assets();
    let module = assets.load_module_data(COURSE_ID, "m03").unwrap();
    assert_eq!(module["module"]["key"], "m03");
    assert_eq!(module["stats"]["sentences"], 207);
    assert_eq!(
        module["scenes"][0]["groups"][0]["sentences"][0]["audio"],
        M03_AUDIO
    );
    assert!(assets.load_module_data(COURSE_ID, "m99").is_err());
    assert!(assets.load_module_data(COURSE_ID, "../m03").is_err());

    let dictionary = assets.load_course_dict(COURSE_ID).unwrap();
    assert_eq!(dictionary["packId"], DICT_ID);
    assert_eq!(
        dictionary["entries"].as_array().unwrap().len(),
        DICTIONARY_ENTRY_COUNT
    );
}

#[test]
fn loads_default_wordbooks_in_filename_order_and_filters_languages() {
    let packs = source_assets()
        .load_default_wordbooks(Some("it-IT"))
        .unwrap();
    let pack = packs
        .iter()
        .find(|pack| pack["packId"] == "it_default_wordbooks_v1")
        .unwrap();
    assert_eq!(pack["format"], "itpk.wordbook-pack");
    assert_eq!(pack["schemaVersion"], 1);
    assert_eq!(pack["targetLang"], "it-IT");
    assert_eq!(pack["nativeLang"], "zh-CN");
    assert!(
        pack["title"]
            .as_str()
            .is_some_and(|title| !title.is_empty())
    );
    let wordbooks = pack["wordbooks"].as_array().unwrap();
    let expected = [
        ("it_a1_core", "A1"),
        ("it_a2_core", "A2"),
        ("it_b1_core", "B1"),
    ];
    assert_eq!(wordbooks.len(), expected.len());
    for (book, (id, level)) in wordbooks.iter().zip(expected) {
        assert_eq!(book["id"], id);
        assert_eq!(book["level"], level);
        assert_eq!(book["targetLang"], "it-IT");
        for key in ["title", "description"] {
            assert!(
                book[key].as_str().is_some_and(|value| !value.is_empty()),
                "{id}/{key}"
            );
        }
        let entries = book["entries"].as_array().unwrap();
        assert!(!entries.is_empty(), "{id}");
        for entry in entries {
            for key in ["word", "lemma", "pos", "zh", "moduleId", "sceneId"] {
                assert!(
                    entry[key].as_str().is_some_and(|value| !value.is_empty()),
                    "{id}/{key}"
                );
            }
            for key in ["ipa", "note", "audio"] {
                let value = entry.get(key).unwrap_or_else(|| panic!("{id}/{key}"));
                assert!(value.is_string() || value.is_null(), "{id}/{key}");
            }
        }
    }

    let packaged = tempfile::tempdir().unwrap();
    let directory = packaged.path().join("wordbooks");
    fs::create_dir(&directory).unwrap();
    fs::copy(
        source_dir().join("../assets-built/wordbooks/it_default_wordbooks_v1.json"),
        directory.join("it_default_wordbooks_v1.json"),
    )
    .unwrap();
    fs::write(
        directory.join("z_fr.json"),
        r#"{"targetLang":"fr-FR","id":"fr"}"#,
    )
    .unwrap();
    fs::write(
        directory.join("a_it.json"),
        r#"{"targetLang":"it-IT","id":"it"}"#,
    )
    .unwrap();
    fs::write(directory.join("ignored.txt"), "not JSON").unwrap();
    let assets = Assets::discover(Some(packaged.path()), None, Some(source_dir()), None);
    let all = assets.load_default_wordbooks(None).unwrap();
    assert_eq!(all.len(), 3);
    assert_eq!(all[0]["id"], "it");
    assert_eq!(&all[1], pack);
    assert_eq!(all[2]["id"], "fr");
    assert_eq!(assets.load_default_wordbooks(Some(" ")).unwrap(), all);
    assert_eq!(
        assets.load_default_wordbooks(Some(" it-IT ")).unwrap(),
        &all[..2]
    );
    assert_eq!(
        assets.load_default_wordbooks(Some("fr-FR")).unwrap(),
        &all[2..]
    );
    assert!(
        assets
            .load_default_wordbooks(Some("de-DE"))
            .unwrap()
            .is_empty()
    );
}

#[test]
fn resolves_audio_and_rejects_traversal_and_absolute_paths() {
    let assets = source_assets();
    let audio = assets.resolve_audio_path(COURSE_ID, M03_AUDIO).unwrap();
    assert!(audio.is_absolute() && audio.is_file());
    assert!(
        assets
            .resolve_audio_path(COURSE_ID, "audio/v0.1/vocab_m03/un_corriere.mp3")
            .is_ok()
    );
    for invalid in [
        "../module03/U3.1-01.mp3",
        "audio/../v0.1/module03/U3.1-01.mp3",
        "audio/./v0.1/module03/U3.1-01.mp3",
        "audio/%2e%2e/U3.1-01.mp3",
        "audio//U3.1-01.mp3",
        "/audio/v0.1/module03/U3.1-01.mp3",
        r"C:\audio\sound.mp3",
        "C:audio/sound.mp3",
        r"\\server\audio\sound.mp3",
        r"audio\..\sound.mp3",
        "audio/COM1.mp3",
        "audio/sound.mp3:alternate",
        "audio/sound.mp3.",
        "audio/course.manifest.json",
        "audio/v0.1/module03/does-not-exist.mp3",
    ] {
        assert!(
            assets.resolve_audio_path(COURSE_ID, invalid).is_err(),
            "{invalid}"
        );
    }
    assert!(
        assets
            .resolve_audio_path("../it_daily_b1_v01", M03_AUDIO)
            .is_err()
    );
    assert!(
        assets
            .resolve_audio_path("another_course", M03_AUDIO)
            .is_err()
    );
}

#[test]
fn rejects_audio_link_outside_resource_root() {
    let example = tempfile::tempdir().unwrap();
    let resources = example.path().join("resources");
    let course = resources.join("courses").join(COURSE_ID);
    fs::create_dir_all(&course).unwrap();
    fs::create_dir_all(resources.join("audio")).unwrap();
    fs::write(course.join("course.manifest.json"), "{}").unwrap();
    let outside = example.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("clip.mp3"), b"outside").unwrap();
    let link = resources.join("audio/escape");

    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    #[cfg(windows)]
    {
        // A junction is available on NTFS even without the Windows symlink privilege.
        let result = std::process::Command::new("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "New-Item -ItemType Junction -Path $env:STUDY_TEST_LINK -Target $env:STUDY_TEST_OUTSIDE -ErrorAction Stop | Out-Null"])
            .env("STUDY_TEST_LINK", &link)
            .env("STUDY_TEST_OUTSIDE", &outside)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
    }

    let assets = Assets::discover(Some(&resources), None, None, None);
    assert_eq!(
        assets
            .resolve_audio_path(COURSE_ID, "audio/escape/clip.mp3")
            .unwrap_err(),
        "asset path escapes its authorized directory"
    );
    #[cfg(windows)]
    fs::remove_dir(&link).unwrap();
}

#[test]
fn bootstrap_installs_all_modules_and_reopening_preserves_progress() {
    let assets = source_assets();
    let (temp, database) = temporary_database();
    let service = StudyService::open(&database).unwrap();

    bootstrap::install(&service, &database, &assets, NOW).unwrap();
    let course = service.list_courses().unwrap().pop().unwrap();
    assert_eq!(course.manifest["courseId"], COURSE_ID);
    assert_eq!(course.installed_at, NOW);
    assert_eq!(
        service.list_grammar_books().unwrap()[0].manifest["chapters"]
            .as_array()
            .unwrap()
            .len(),
        32
    );
    assert_eq!(
        service.list_dict_packs().unwrap()[0].manifest["entries"]
            .as_array()
            .unwrap()
            .len(),
        DICTIONARY_ENTRY_COUNT
    );
    assert_eq!(totals(&database), (10, COURSE_SENTENCE_COUNT, 348));
    let linked = service
        .find_linked_sentences(
            Some(COURSE_ID),
            &["a1_07".into()],
            COURSE_SENTENCE_COUNT.try_into().unwrap(),
        )
        .unwrap();
    assert!(linked.iter().any(|entry| {
        entry.sentence.sentence_id == "U3.1-01"
            && entry.sentence.group_id == "3.1-g1"
            && entry.sentence.audio.as_deref() == Some(M03_AUDIO)
    }));
    service
        .toggle_sentence_pass(COURSE_ID, "m03", "U3.1-01", NOW + 1)
        .unwrap();
    let before = service.get_card(M03_GROUP_CARD).unwrap();
    let progress = service.get_group_progress(M03_GROUP_CARD).unwrap();
    assert_eq!(progress.passed_count, 1);
    drop(service);

    let reopened = StudyService::open(&database).unwrap();
    bootstrap::install(&reopened, &database, &assets, NOW + 2).unwrap();
    assert_eq!(totals(&database), (10, COURSE_SENTENCE_COUNT, 348));
    assert_eq!(reopened.list_courses().unwrap(), vec![course]);
    assert_eq!(reopened.list_dict_packs().unwrap()[0].installed_at, NOW);
    assert_eq!(reopened.list_grammar_books().unwrap()[0].installed_at, NOW);
    assert_eq!(reopened.get_card(M03_GROUP_CARD).unwrap(), before);
    assert_eq!(
        reopened.get_group_progress(M03_GROUP_CARD).unwrap(),
        progress
    );
    drop(reopened);
    temp.close().unwrap();
}

#[test]
fn bootstrap_refreshes_an_older_built_in_dictionary() {
    let assets = source_assets();
    let (_temp, database) = temporary_database();
    let service = StudyService::open(&database).unwrap();
    let current = assets.load_course_dict(COURSE_ID).unwrap();
    let mut previous = current.clone();
    previous["entries"].as_array_mut().unwrap().truncate(3_084);
    service.register_dict_pack(&previous, NOW).unwrap();
    let custom = json!({
        "format": "itpk.dict-pack", "schemaVersion": 1, "packId": "custom_dict",
        "title": "Custom dictionary", "entries": [{"word": "ciao"}]
    });
    let custom = service.register_dict_pack(&custom, NOW).unwrap();

    bootstrap::install(&service, &database, &assets, NOW + 1).unwrap();

    let packs = service.list_dict_packs().unwrap();
    assert_eq!(packs.len(), 2);
    assert!(packs.contains(&custom));
    let built_in = packs
        .iter()
        .find(|pack| pack.manifest["packId"] == DICT_ID)
        .unwrap();
    assert_eq!(
        built_in.manifest["entries"].as_array().unwrap().len(),
        DICTIONARY_ENTRY_COUNT
    );
    assert_eq!(built_in.manifest, current);
}

#[test]
fn bootstrap_repairs_a_missing_index_and_group_cards() {
    let assets = source_assets();
    let (_temp, database) = temporary_database();
    let service = StudyService::open(&database).unwrap();
    bootstrap::install(&service, &database, &assets, NOW).unwrap();
    let original = service.get_card(M03_GROUP_CARD).unwrap();
    service
        .index_course_sentences(COURSE_ID, "m02", &[])
        .unwrap();
    db::open(&database)
        .unwrap()
        .execute(
            "DELETE FROM srs_cards WHERE course_id = ?1 AND module_id = 'm04'",
            [COURSE_ID],
        )
        .unwrap();

    bootstrap::install(&service, &database, &assets, NOW + 1).unwrap();
    assert_eq!(totals(&database), (10, COURSE_SENTENCE_COUNT, 348));
    assert_eq!(service.list_courses().unwrap()[0].installed_at, NOW);
    assert_eq!(service.get_card(M03_GROUP_CARD).unwrap(), original);
}

fn temporary_database() -> (tempfile::TempDir, PathBuf) {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("study_user.sqlite");
    (temp, path)
}

fn totals(database: &Path) -> (usize, usize, usize) {
    db::open(database)
        .unwrap()
        .query_row(
            "SELECT
            (SELECT COUNT(DISTINCT module_id) FROM course_sentences_index WHERE course_id = ?1),
            (SELECT COUNT(*) FROM course_sentences_index WHERE course_id = ?1),
            (SELECT COUNT(*) FROM srs_cards WHERE course_id = ?1 AND card_type = 'group')",
            [COURSE_ID],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap()
}
