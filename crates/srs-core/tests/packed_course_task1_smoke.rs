use std::{fs, path::Path};

use serde_json::Value;
use srs_core::{IndexedSentence, StudyService};

fn read(path: &Path) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap()
}

#[test]
#[ignore = "requires assets-built from tools/pack_course_v01.mjs"]
fn register_and_index_v01_outputs() {
    let output = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets-built");
    let course = output.join("courses/it_daily_b1_v01");
    let manifest = read(&course.join("course.manifest.json"));
    let dictionary = read(&course.join("dict_overlay.json"));
    let book = read(&output.join("grammar/it_grammar_a1_b2_v1.json"));
    let course_id = text(&manifest["courseId"]);
    let study = StudyService::open(":memory:").unwrap();
    let now = 1_768_046_400_000;
    assert_eq!(
        study.register_course(&manifest, now).unwrap().manifest,
        manifest
    );
    assert_eq!(
        study.register_dict_pack(&dictionary, now).unwrap().manifest,
        dictionary
    );
    assert_eq!(
        study.register_grammar_book(&book, now).unwrap().manifest,
        book
    );
    assert_eq!(study.list_courses().unwrap()[0].manifest, manifest);
    assert_eq!(study.list_dict_packs().unwrap()[0].manifest, dictionary);
    assert_eq!(study.list_grammar_books().unwrap()[0].manifest, book);

    let mut total = 0;
    let mut tagged = 0;
    for module in manifest["modules"].as_array().unwrap() {
        let module_id = text(&module["id"]);
        let data = read(&course.join(text(&module["dataPath"])));
        let mut rows = Vec::new();
        for scene in data["scenes"].as_array().unwrap() {
            for group in scene["groups"].as_array().unwrap() {
                for sentence in group["sentences"].as_array().unwrap() {
                    let row = IndexedSentence {
                        module_id: module_id.into(),
                        scene_id: text(&scene["id"]).into(),
                        group_id: text(&group["id"]).into(),
                        sentence_id: text(&sentence["id"]).into(),
                        it: text(&sentence["it"]).into(),
                        zh: text(&sentence["zh"]).into(),
                        grammar_tags: serde_json::from_value(sentence["grammarTags"].clone())
                            .unwrap(),
                        audio: Some(text(&sentence["audio"]).into()),
                    };
                    tagged += usize::from(!row.grammar_tags.is_empty());
                    rows.push(row);
                }
            }
        }
        assert_eq!(
            rows.len(),
            module["sentenceCount"].as_u64().unwrap() as usize
        );
        total += study
            .index_course_sentences(course_id, module_id, &rows)
            .unwrap();
    }
    let mut tags = Vec::new();
    for chapter in book["chapters"].as_array().unwrap() {
        let id = text(&chapter["id"]).to_owned();
        let links = study
            .find_linked_sentences(Some(course_id), std::slice::from_ref(&id), 1)
            .unwrap();
        assert_eq!(links.len(), 1, "{id}");
        assert!(
            links[0]
                .sentence
                .audio
                .as_ref()
                .unwrap()
                .starts_with("audio/v0.1/")
        );
        tags.push(id);
    }
    assert_eq!(total, 2_222);
    assert_eq!(
        study
            .find_linked_sentences(Some(course_id), &tags, total.try_into().unwrap())
            .unwrap()
            .len(),
        tagged
    );
    eprintln!(
        "Registered three generated manifests and indexed {total} sentences, with {tagged} linked to 32 chapters"
    );
}
