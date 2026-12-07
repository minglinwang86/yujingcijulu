//! Discover packaged or development content and keep file reads inside their asset roots.

use serde::Deserialize;
use serde_json::Value;
use srs_core::{Package, StudyService, Timestamp};
use std::{
    collections::{BTreeMap, HashSet},
    fs, io,
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

pub(crate) const COURSE_ID: &str = srs_core::LEGACY_COURSE_ID;
pub(crate) const BOOK_ID: &str = "it_grammar_a1_b2_v1";
pub(crate) const DICT_ID: &str = "it_daily_b1_v01_dict";
const COURSE_MANIFEST: &str = "course.manifest.json";
const COURSE_DICT: &str = "dict_overlay.json";
const GRAMMAR_BOOK: &str = "it_grammar_a1_b2_v1.json";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ModuleEntry {
    pub id: String,
    pub data_path: String,
    pub sentence_count: usize,
    pub group_count: usize,
}

#[derive(Default)]
pub(crate) struct Assets {
    roots: Vec<PathBuf>,
    audio_roots: Vec<PathBuf>,
    data_dir: Option<PathBuf>,
    course_import: Mutex<()>,
}

impl Assets {
    pub fn discover(
        resource_dir: Option<&Path>,
        app_data_dir: Option<&Path>,
        current_dir: Option<&Path>,
        executable: Option<&Path>,
    ) -> Self {
        let mut assets = Self {
            data_dir: app_data_dir.map(Path::to_owned),
            ..Self::default()
        };
        for root in resource_dir.into_iter().chain(app_data_dir) {
            assets.add_root(root.to_owned());
        }
        for start in current_dir
            .into_iter()
            .chain(executable.and_then(Path::parent))
        {
            for ancestor in start.ancestors() {
                assets.add_root(ancestor.join("assets-built"));
                assets.add_root(ancestor.join("study-app/assets-built"));
                if ancestor.join("study-app/Cargo.toml").is_file()
                    && let Ok(Some(audio)) = contained_path(ancestor, Path::new("app/audio"))
                {
                    add_directory(&mut assets.audio_roots, audio);
                }
            }
        }
        assets
    }

    fn add_root(&mut self, root: PathBuf) {
        if let Ok(Some(audio)) = contained_path(&root, Path::new("audio")) {
            add_directory(&mut self.audio_roots, audio);
        }
        add_directory(&mut self.roots, root);
    }

    fn course_dir(&self, course_id: &str) -> Result<Option<PathBuf>, String> {
        validate_id(course_id)?;
        for root in &self.roots {
            let Some(courses) = contained_path(root, Path::new("courses"))? else {
                continue;
            };
            let Some(course) = contained_path(&courses, Path::new(course_id))? else {
                continue;
            };
            if asset_file(&course, Path::new(COURSE_MANIFEST))?.is_some() {
                return Ok(Some(course));
            }
        }
        Ok(None)
    }

    pub fn course_manifest(&self, course_id: &str) -> Result<Option<(PathBuf, Value)>, String> {
        let Some(course_dir) = self.course_dir(course_id)? else {
            return Ok(None);
        };
        let manifest = read_json(&required_file(&course_dir, Path::new(COURSE_MANIFEST))?)?;
        if manifest["courseId"] != course_id {
            return Err(format!("course manifest ID mismatch for {course_id}"));
        }
        Ok(Some((course_dir, manifest)))
    }

    pub fn grammar_book(&self) -> Result<Option<Value>, String> {
        let relative = Path::new("grammar").join(GRAMMAR_BOOK);
        for root in &self.roots {
            if let Some(path) = asset_file(root, &relative)? {
                return read_json(&path).map(Some);
            }
        }
        Ok(None)
    }

    pub fn load_default_wordbooks(&self, target_lang: Option<&str>) -> Result<Vec<Value>, String> {
        self.load_json_packs("wordbooks", target_lang, |_| true)
    }

    pub fn load_default_phrases(&self, target_lang: Option<&str>) -> Result<Vec<Value>, String> {
        self.load_json_packs("phrases", target_lang, |value| {
            value["format"] == "itpk.phrase-pack"
                && value["schemaVersion"] == 1
                && value["groups"].is_array()
        })
    }

    fn load_json_packs(
        &self,
        folder: &str,
        target_lang: Option<&str>,
        accepts: impl Fn(&Value) -> bool,
    ) -> Result<Vec<Value>, String> {
        let target_lang = target_lang.map(str::trim).filter(|lang| !lang.is_empty());
        for root in &self.roots {
            let Some(directory) =
                contained_path(root, Path::new(folder))?.filter(|path| path.is_dir())
            else {
                continue;
            };
            let list_error = |error| format!("{}: {error}", directory.display());
            let mut files = Vec::new();
            for entry in fs::read_dir(&directory).map_err(list_error)? {
                let filename = entry.map_err(list_error)?.file_name();
                let relative = Path::new(&filename);
                if relative.extension().is_some_and(|ext| ext == "json")
                    && let Some(path) = asset_file(&directory, relative)?
                {
                    files.push((filename, path));
                }
            }
            if files.is_empty() {
                continue;
            }
            // Use one resource root so a bundled pack is not repeated by a dev fallback.
            files.sort_unstable_by(|(left, _), (right, _)| left.cmp(right));
            let mut packs = Vec::new();
            for (_, path) in files {
                let value = read_json(&path)?;
                if accepts(&value)
                    && target_lang.is_none_or(|lang| {
                        value["targetLang"]
                            .as_str()
                            .is_some_and(|pack_lang| pack_lang.eq_ignore_ascii_case(lang))
                    })
                {
                    packs.push(value);
                }
            }
            return Ok(packs);
        }
        Ok(Vec::new())
    }

    pub fn load_module_data(&self, course_id: &str, module_id: &str) -> Result<Value, String> {
        validate_id(module_id)?;
        let (course_dir, manifest) = self
            .course_manifest(course_id)?
            .ok_or_else(|| format!("course assets not found: {course_id}"))?;
        read_module(&course_dir, module_id, module_path(&manifest, module_id)?)
    }

    pub fn load_course_dict(&self, course_id: &str) -> Result<Value, String> {
        let (course, manifest) = self
            .course_manifest(course_id)?
            .ok_or_else(|| format!("course assets not found: {course_id}"))?;
        let declared = declared_dict(&manifest)?;
        let relative = declared.unwrap_or_else(|| Path::new(COURSE_DICT));
        match asset_file(&course, relative)? {
            Some(path) => read_json(&path),
            None if declared.is_some() => {
                Err(format!("missing course dictionary: {}", relative.display()))
            }
            None => Ok(Value::Null),
        }
    }

    pub fn register_course(
        &self,
        service: &StudyService,
        mut manifest: Value,
        now: Timestamp,
    ) -> Result<Package, String> {
        let _guard = self
            .course_import
            .lock()
            .map_err(|error| error.to_string())?;
        let course_id = manifest["courseId"]
            .as_str()
            .ok_or("missing courseId")?
            .to_owned();
        validate_id(&course_id)?;
        let object = manifest.as_object_mut().ok_or("invalid course manifest")?;
        let inline = object.remove("modulesData");
        let mut payloads = match inline {
            None => None,
            Some(Value::Object(values)) => Some(values.into_iter().collect::<BTreeMap<_, _>>()),
            Some(Value::Array(values)) => {
                let mut modules = BTreeMap::new();
                for value in values {
                    let id = value["module"]["key"]
                        .as_str()
                        .ok_or("missing inline module key")?;
                    if modules.insert(id.to_owned(), value).is_some() {
                        return Err("duplicate inline module key".into());
                    }
                }
                Some(modules)
            }
            Some(_) => return Err("modulesData must be an object or array".into()),
        };
        let existing = self.course_manifest(&course_id)?;
        let modules = object
            .entry("modules")
            .or_insert_with(|| Value::Array(Vec::new()))
            .as_array_mut()
            .ok_or("modules must be an array")?;
        let mut ids = HashSet::new();
        let mut files = Vec::new();
        for module in modules.iter_mut() {
            let id = module["id"].as_str().ok_or("missing module ID")?;
            validate_id(id)?;
            if !ids.insert(id.to_ascii_lowercase()) {
                return Err(format!("duplicate module ID: {id}"));
            }
            if let Some(payloads) = &mut payloads {
                let data = payloads
                    .remove(id)
                    .ok_or_else(|| format!("missing inline module: {id}"))?;
                validate_module(&data, id)?;
                let path = format!("modules/{id}.json");
                files.push((path.clone(), data));
                module["dataPath"] = Value::String(path);
            } else {
                let path = module["dataPath"]
                    .as_str()
                    .ok_or("missing module dataPath")?;
                let (directory, installed) = existing
                    .as_ref()
                    .ok_or_else(|| format!("missing module asset: {course_id}/{path}"))?;
                read_module(directory, id, path)?;
                if module_path(installed, id)? != path {
                    return Err(format!("module path differs from installed manifest: {id}"));
                }
            }
        }
        let dict = declared_dict(&manifest)?;
        let register = |manifest: &Value| {
            service
                .register_course(manifest, now)
                .map_err(|error| error.to_string())
        };
        let Some(unused) = payloads else {
            if let Some((directory, installed)) = existing.as_ref() {
                let installed_dict = declared_dict(installed)?;
                let path = dict.or(installed_dict);
                if let Some(path) = path {
                    if installed_dict.unwrap_or_else(|| Path::new(COURSE_DICT)) != path {
                        return Err("dictionary path differs from installed manifest".into());
                    }
                    read_json(&required_file(directory, path)?)?;
                }
            } else if dict.is_some() {
                return Err("missing course dictionary".into());
            }
            return register(&manifest);
        };
        if !unused.is_empty() {
            return Err("modulesData contains undeclared modules".into());
        }
        if course_id.eq_ignore_ascii_case(COURSE_ID) {
            return Err("built-in course ID is reserved".into());
        }
        if let Some((directory, installed)) = existing {
            if installed == manifest
                && files.iter().all(|(path, data)| {
                    required_file(&directory, Path::new(path))
                        .and_then(|path| read_json(&path))
                        .as_ref()
                        == Ok(data)
                })
            {
                return register(&manifest);
            }
            return Err(format!("course assets already exist: {course_id}"));
        }
        if let Some(path) = dict {
            return Err(format!("missing course dictionary: {}", path.display()));
        }
        self.install_course_files(&course_id, &manifest, &files, register)
    }

    fn install_course_files(
        &self,
        course_id: &str,
        manifest: &Value,
        files: &[(String, Value)],
        register: impl FnOnce(&Value) -> Result<Package, String>,
    ) -> Result<Package, String> {
        let data_dir = self
            .data_dir
            .as_ref()
            .ok_or("app data directory unavailable")?;
        let courses = data_dir.join("courses");
        fs::create_dir_all(&courses).map_err(|error| error.to_string())?;
        let courses =
            contained_path(data_dir, Path::new("courses"))?.ok_or("missing courses directory")?;
        let destination = courses.join(course_id);
        if fs::symlink_metadata(&destination).is_ok() {
            return Err(format!("course assets already exist: {course_id}"));
        }
        static NEXT_STAGE: AtomicU64 = AtomicU64::new(0);
        let staging = loop {
            let id = NEXT_STAGE.fetch_add(1, Ordering::Relaxed);
            let directory = courses.join(format!(".import-{}-{id}", std::process::id()));
            match fs::create_dir(&directory) {
                Ok(()) => break directory,
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error.to_string()),
            }
        };
        let publish = || -> io::Result<()> {
            fs::create_dir(staging.join("modules"))?;
            for (relative, data) in files {
                write_json(&staging.join(relative), data)?;
            }
            write_json(&staging.join(COURSE_MANIFEST), manifest)?;
            fs::rename(&staging, &destination)
        };
        if let Err(error) = publish() {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!("could not install course assets: {error}"));
        }
        match register(manifest) {
            Ok(package) => Ok(package),
            Err(error) => {
                fs::remove_dir_all(&destination).map_err(|cleanup| {
                    format!("{error}; could not roll back course assets: {cleanup}")
                })?;
                Err(error)
            }
        }
    }

    pub fn resolve_audio_path(
        &self,
        course_id: &str,
        relative_path: &str,
    ) -> Result<PathBuf, String> {
        let relative = relative_asset_path(relative_path)?;
        if !is_audio(relative) {
            return Err("unsupported audio file type".into());
        }
        let course = self
            .course_dir(course_id)?
            .ok_or_else(|| format!("course assets not found: {course_id}"))?;
        if let Some(path) = asset_file(&course, relative)? {
            return audio_file(path);
        }
        if course_id == COURSE_ID {
            // V0.1 paths in modules, the grammar book, and the vocabulary all
            // start with "audio/"; the authorized roots already name that folder.
            let local = relative.strip_prefix("audio").unwrap_or(relative);
            for root in &self.audio_roots {
                if let Some(path) = asset_file(root, local)? {
                    return audio_file(path);
                }
            }
        }
        Err(format!("audio not found: {course_id}/{relative_path}"))
    }
}

pub(crate) fn read_module(
    course_dir: &Path,
    module_id: &str,
    relative: &str,
) -> Result<Value, String> {
    validate_id(module_id)?;
    let path = required_file(course_dir, relative_asset_path(relative)?)?;
    let value = read_json(&path)?;
    validate_module(&value, module_id)?;
    Ok(value)
}

fn module_path<'a>(manifest: &'a Value, module_id: &str) -> Result<&'a str, String> {
    manifest["modules"]
        .as_array()
        .and_then(|modules| modules.iter().find(|module| module["id"] == module_id))
        .ok_or_else(|| format!("module not found: {module_id}"))?["dataPath"]
        .as_str()
        .ok_or_else(|| format!("missing module dataPath: {module_id}"))
}

fn declared_dict(manifest: &Value) -> Result<Option<&Path>, String> {
    manifest
        .get("dictPath")
        .map(|value| relative_asset_path(value.as_str().ok_or("invalid dictPath")?))
        .transpose()
}

fn validate_module(value: &Value, module_id: &str) -> Result<(), String> {
    if value["schemaVersion"] != 1
        || value["module"]["key"] != module_id
        || !value["scenes"].is_array()
    {
        return Err(format!("invalid module asset: {module_id}"));
    }
    Ok(())
}

fn write_json(path: &Path, value: &Value) -> io::Result<()> {
    let mut file = fs::File::create(path)?;
    serde_json::to_writer(&mut file, value)?;
    file.sync_all()
}

fn add_directory(dirs: &mut Vec<PathBuf>, path: PathBuf) {
    if path.is_dir() && !dirs.contains(&path) {
        dirs.push(path);
    }
}

fn validate_id(id: &str) -> Result<(), String> {
    if !id
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
    {
        return Err(format!("invalid asset ID: {id}"));
    }
    relative_asset_path(id).map(|_| ())
}

fn relative_asset_path(input: &str) -> Result<&Path, String> {
    // Validate the wire syntax before Path can normalize separators or dot segments.
    // Reject Windows prefixes, NTFS streams, URI escapes and reserved file names on all hosts.
    for part in input.split('/') {
        let basename = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        let reserved = matches!(basename.as_str(), "CON" | "PRN" | "AUX" | "NUL")
            || (basename.starts_with("COM") || basename.starts_with("LPT"))
                && matches!(
                    &basename[3..],
                    "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                );
        if part.is_empty()
            || part.ends_with(['.', ' '])
            || reserved
            || part
                .chars()
                .any(|c| c.is_control() || r#"\:%?#<>|*""#.contains(c))
        {
            return Err("invalid relative asset path".to_owned());
        }
    }
    Ok(Path::new(input))
}

fn is_audio(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "mp3" | "ogg" | "m4a" | "wav" | "aac" | "flac" | "opus"
            )
        })
}

fn audio_file(path: PathBuf) -> Result<PathBuf, String> {
    if is_audio(&path) {
        Ok(path)
    } else {
        Err("audio link points to a non-audio file".into())
    }
}

fn contained_path(root: &Path, relative: &Path) -> Result<Option<PathBuf>, String> {
    let Some(root) = canonicalize_if_present(root)? else {
        return Ok(None);
    };
    let Some(path) = canonicalize_if_present(&root.join(relative))? else {
        return Ok(None);
    };
    if !path.starts_with(&root) || path == root {
        return Err("asset path escapes its authorized directory".into());
    }
    Ok(Some(path))
}

fn canonicalize_if_present(path: &Path) -> Result<Option<PathBuf>, String> {
    match dunce::canonicalize(path) {
        Ok(path) => Ok(Some(path)),
        Err(error)
            if matches!(
                error.kind(),
                io::ErrorKind::NotFound | io::ErrorKind::NotADirectory
            ) =>
        {
            Ok(None)
        }
        Err(error) => Err(format!("{}: {error}", path.display())),
    }
}

fn asset_file(root: &Path, relative: &Path) -> Result<Option<PathBuf>, String> {
    Ok(contained_path(root, relative)?.filter(|path| path.is_file()))
}

fn required_file(root: &Path, relative: &Path) -> Result<PathBuf, String> {
    asset_file(root, relative)?
        .ok_or_else(|| format!("asset not found: {}", root.join(relative).display()))
}

fn read_json(path: &Path) -> Result<Value, String> {
    let data = fs::read(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let data = data.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&data);
    serde_json::from_slice(data).map_err(|error| format!("{}: {error}", path.display()))
}
