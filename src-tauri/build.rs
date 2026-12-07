use serde_json::Value;
use std::{
    collections::hash_map::DefaultHasher,
    env, fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    process::Command,
};

fn main() {
    let android = env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("android");
    let config: Value =
        serde_json::from_str(include_str!("tauri.conf.json")).expect("parse tauri.conf.json");
    let resources = config["bundle"]["resources"]
        .as_object()
        .expect("resource map");
    let mut present = Vec::new();
    let mut missing = Vec::new();
    for (source, target) in resources {
        println!("cargo:rerun-if-changed={source}");
        let target = target.as_str().expect("resource destination");
        let source_path = if android && target == "audio" {
            android_audio_source(Path::new(source))
        } else {
            PathBuf::from(source)
        };
        if source_path.is_dir() {
            present.push((source_path, target));
        } else {
            missing.push(source);
        }
    }

    if android {
        assert!(
            missing.is_empty(),
            "missing Android resource directories: {missing:?}"
        );
        embed_android_resources(&present);
    } else if !missing.is_empty() {
        skip_optional_resources(missing);
    }
    tauri_build::build();
}

fn android_audio_source(local: &Path) -> PathBuf {
    const ARCHIVE: &str = "assets/android-audio.tar.gz";
    let staged = Path::new("../assets-built/audio");
    println!("cargo:rerun-if-changed={}", staged.display());
    println!("cargo:rerun-if-changed={ARCHIVE}");
    for source in [staged, local] {
        if source.is_dir() {
            return source.to_owned();
        }
    }

    // A standalone checkout has the release archive instead of the sibling audio tree.
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo OUT_DIR"));
    let staging = out.join("android-release-assets");
    if staging.exists() {
        fs::remove_dir_all(&staging).expect("clear previous Android audio staging");
    }
    fs::create_dir_all(&staging).expect("create Android audio staging");
    let status = Command::new("tar")
        .args(["-xzf", ARCHIVE, "-C"])
        .arg(&staging)
        .status()
        .expect("run tar to unpack Android release audio");
    assert!(status.success(), "failed to unpack {ARCHIVE}: {status}");
    staging.join("audio")
}

fn skip_optional_resources(missing: Vec<&String>) {
    let mut config: Value = match env::var("TAURI_CONFIG") {
        Ok(raw) => serde_json::from_str(&raw).expect("parse TAURI_CONFIG"),
        Err(_) => serde_json::json!({}),
    };
    if config
        .get("bundle")
        .is_some_and(|bundle| !bundle.is_object())
        || config
            .pointer("/bundle/resources")
            .is_some_and(|resources| !resources.is_object())
    {
        return;
    }
    for source in missing {
        config["bundle"]["resources"][source] = Value::Null;
    }
    let config = config.to_string();
    // This build script is single-threaded here. tauri-build reads TAURI_CONFIG
    // in this process, while the context macro sees the rustc environment.
    unsafe { env::set_var("TAURI_CONFIG", &config) };
    println!("cargo:rustc-env=TAURI_CONFIG={config}");
}

fn embed_android_resources(resources: &[(PathBuf, &str)]) {
    let mut files = Vec::new();
    for (source, destination) in resources {
        let before = files.len();
        collect_files(source, Path::new(destination), &mut files);
        assert!(
            files.len() > before,
            "empty Android resource directory: {destination}"
        );
    }
    files.sort_by(|left, right| left.0.cmp(&right.0));

    // Android resources in the APK aren't filesystem paths. Embedding the same
    // sources lets the app provide real paths to the asset protocol after extraction.
    let mut digest = DefaultHasher::new();
    let mut generated = String::from("const FILES: &[(&str, &[u8])] = &[\n");
    for (destination, source) in files {
        let destination = destination.to_string_lossy().replace('\\', "/");
        destination.hash(&mut digest);
        fs::read(&source)
            .expect("read Android asset")
            .hash(&mut digest);
        let source = fs::canonicalize(source).expect("canonicalize Android asset");
        generated.push_str(&format!(
            "    ({destination:?}, include_bytes!({source:?})),\n"
        ));
    }
    generated.push_str(&format!(
        "];\nconst ASSET_SET: &str = \"{:016x}\";\n",
        digest.finish()
    ));
    let out = PathBuf::from(env::var_os("OUT_DIR").expect("Cargo OUT_DIR"));
    fs::write(out.join("android_assets.rs"), generated).expect("write Android asset manifest");
}

fn collect_files(source: &Path, destination: &Path, files: &mut Vec<(PathBuf, PathBuf)>) {
    for entry in fs::read_dir(source).expect("list Android asset directory") {
        let entry = entry.expect("read Android directory entry");
        let kind = entry.file_type().expect("read Android asset type");
        let destination = destination.join(entry.file_name());
        if kind.is_dir() {
            collect_files(&entry.path(), &destination, files);
        } else if kind.is_file() {
            files.push((destination, entry.path()));
        }
    }
}
