//! Materialize built-in APK content into the application's private data directory.

use std::{
    fs, io,
    path::{Path, PathBuf},
};

include!(concat!(env!("OUT_DIR"), "/android_assets.rs"));

pub(crate) fn extract(data_dir: &Path) -> io::Result<PathBuf> {
    let root = data_dir.join("builtin-assets").join(ASSET_SET);
    let ready = root.join(".complete");
    if ready.is_file() {
        return Ok(root);
    }
    fs::create_dir_all(&root)?;
    for (relative, bytes) in FILES {
        let path = root.join(relative);
        fs::create_dir_all(path.parent().expect("asset path has a parent"))?;
        fs::write(path, bytes)?;
    }
    fs::write(ready, [])?;
    Ok(root)
}
