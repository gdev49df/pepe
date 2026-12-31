//! Builds: separate game folders with their own Minecraft version, mod loader,
//! mods, worlds and options. Each one lives in builds\<id>.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::State;

use crate::AppState;
use crate::loaders::LOADERS;
use crate::minecraft;

const INFO_FILE: &str = "pepe-build.json";
const MAX_NAME: usize = 32;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Build {
    /// Name of the folder. Taken from the disk, not from the file.
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub version: String,
    /// "vanilla", "fabric", "forge" or "neoforge"
    pub loader: String,
    #[serde(default)]
    pub created: u64,
}

/// A build with the number of installed mods (or resource packs).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildInfo {
    #[serde(flatten)]
    build: Build,
    content_count: usize,
}

impl Build {
    /// Where mods go; Vanilla cannot load mods, so it uses resource packs.
    pub fn content_folder(&self) -> &'static str {
        if self.loader == "vanilla" { "resourcepacks" } else { "mods" }
    }

    fn info(self, root: &Path) -> BuildInfo {
        let folder = root.join("builds").join(&self.id).join(self.content_folder());
        let content_count = std::fs::read_dir(folder).map_or(0, |files| {
            files
                .flatten()
                .filter(|file| {
                    let name = file.file_name().to_string_lossy().to_lowercase();
                    name.ends_with(".jar") || name.ends_with(".zip")
                })
                .count()
        });
        BuildInfo { build: self, content_count }
    }
}

/// The folder of a build. Refuses ids that could point somewhere else.
pub fn folder(root: &Path, id: &str) -> Result<PathBuf, String> {
    let good = !id.is_empty()
        && id.len() <= 48
        && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if good { Ok(root.join("builds").join(id)) } else { Err("Сначала выберите сборку.".into()) }
}

pub fn load(root: &Path, id: &str) -> Result<Build, String> {
    let file = folder(root, id)?.join(INFO_FILE);
    let text = std::fs::read(file).map_err(|_| "Этой сборки больше нет.")?;
    let mut build: Build =
        serde_json::from_slice(&text).map_err(|_| "Файл этой сборки повреждён.")?;
    minecraft::check_version(&build.version)?;
    check_loader(&build.loader)?;
    build.id = id.to_string();
    Ok(build)
}

fn save(root: &Path, build: &Build) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("Не удалось сохранить сборку: {e}");
    let folder = folder(root, &build.id)?;
    std::fs::create_dir_all(&folder).map_err(fail)?;
    let text = serde_json::to_vec_pretty(build).map_err(|e| e.to_string())?;
    let temporary = folder.join("pepe-build.tmp");
    std::fs::write(&temporary, text).map_err(fail)?;
    std::fs::rename(&temporary, folder.join(INFO_FILE)).map_err(fail)
}

fn check_loader(loader: &str) -> Result<(), String> {
    match loader {
        loader if LOADERS.contains(&loader) => Ok(()),
        _ => Err("Неизвестный загрузчик модов.".into()),
    }
}

fn check_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > MAX_NAME || name.chars().any(char::is_control) {
        return Err(format!("Название сборки: от 1 до {MAX_NAME} символов."));
    }
    Ok(name.to_string())
}

/// A free folder name such as "my-build-1". Only English letters are used,
/// because older Java versions have trouble with other letters in paths.
fn free_id(root: &Path, name: &str) -> String {
    let mut slug = String::new();
    for letter in name.chars() {
        if letter.is_ascii_alphanumeric() {
            slug.push(letter.to_ascii_lowercase());
        } else if !slug.is_empty() && !slug.ends_with('-') {
            slug.push('-');
        }
    }
    let slug = slug.trim_end_matches('-');
    let slug = if slug.is_empty() { "build" } else { slug };
    (1u32..)
        .map(|number| format!("{slug}-{number}"))
        .find(|id| !root.join("builds").join(id).exists())
        .unwrap_or_else(|| slug.to_string())
}

pub fn create(root: &Path, name: &str, version: &str, loader: &str) -> Result<Build, String> {
    let name = check_name(name)?;
    minecraft::check_version(version)?;
    check_loader(loader)?;
    let build = Build {
        id: free_id(root, &name),
        name,
        version: version.into(),
        loader: loader.into(),
        created: SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs()),
    };
    save(root, &build)?;
    Ok(build)
}

/// A copy of a build with its mods, worlds and settings.
pub fn duplicate(root: &Path, id: &str) -> Result<Build, String> {
    let old = load(root, id)?;
    let name: String = format!("{} (копия)", old.name).chars().take(MAX_NAME).collect();
    let copy = create(root, &name, &old.version, &old.loader)?;
    let (from, to) = (folder(root, id)?, folder(root, &copy.id)?);
    for part in ["mods", "resourcepacks", "shaderpacks", "config", "saves", "options.txt", "servers.dat", "installed-content.json"] {
        copy_tree(&from.join(part), &to.join(part)).map_err(minecraft::disk_error)?;
    }
    Ok(copy)
}

fn copy_tree(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            if !entry.file_type()?.is_symlink() {
                copy_tree(&entry.path(), &to.join(entry.file_name()))?;
            }
        }
    } else if from.is_file() {
        std::fs::copy(from, to)?;
    }
    Ok(())
}

/// All builds, the newest first.
pub fn list(root: &Path) -> Vec<Build> {
    let mut builds: Vec<Build> = std::fs::read_dir(root.join("builds"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| load(root, entry.file_name().to_str()?).ok())
        .collect();
    builds.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| a.name.cmp(&b.name)));
    builds
}

/// The first launcher version had one folder per Minecraft version
/// (instances\1.21.4). Turns them into builds, so worlds and mods are kept.
pub fn move_old_instances(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root.join("instances")) else { return };
    for entry in entries.flatten() {
        let version = entry.file_name().to_string_lossy().into_owned();
        let old = entry.path();
        if !old.is_dir() || version == "1.12.2" || minecraft::check_version(&version).is_err() {
            continue;
        }
        let has_mods = std::fs::read_dir(old.join("mods")).is_ok_and(|mut mods| mods.next().is_some());
        let name = format!("Minecraft {version}");
        let id = free_id(root, &name);
        let Ok(new) = folder(root, &id) else { continue };
        if std::fs::create_dir_all(root.join("builds")).is_ok() && std::fs::rename(&old, new).is_ok() {
            let loader = if has_mods { "fabric" } else { "vanilla" };
            let _ = save(root, &Build { id, name, version, loader: loader.into(), created: 0 });
        }
    }
}

// ---------------------------------------------------------------------------
// Commands (called from JavaScript)
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn list_builds(state: State<'_, AppState>) -> Vec<BuildInfo> {
    let root = &state.game_root;
    list(root).into_iter().map(|build| build.info(root)).collect()
}

#[tauri::command]
pub fn create_build(
    state: State<'_, AppState>,
    name: String,
    version: String,
    loader: String,
) -> Result<Build, String> {
    create(&state.game_root, &name, &version, &loader)
}

#[tauri::command]
pub fn rename_build(state: State<'_, AppState>, build_id: String, name: String) -> Result<(), String> {
    let mut build = load(&state.game_root, &build_id)?;
    build.name = check_name(&name)?;
    save(&state.game_root, &build)
}

/// Moves a build with its worlds and mods to the Windows Recycle Bin.
#[tauri::command]
pub async fn delete_build(state: State<'_, AppState>, build_id: String) -> Result<(), String> {
    let _no_installation = state.mod_lock.lock().await;
    let in_use = {
        let launch = state.launch.lock().unwrap_or_else(|e| e.into_inner());
        launch.state != "idle" && launch.build_id == build_id
    };
    if in_use {
        return Err("Эта сборка запущена. Сначала закройте Minecraft.".into());
    }
    load(&state.game_root, &build_id)?;
    let folder = folder(&state.game_root, &build_id)?;
    tokio::task::spawn_blocking(move || trash::delete(folder))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|_| "Не удалось переместить сборку в корзину. Закройте её открытые файлы.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_are_created_listed_and_moved() {
        let root = std::env::temp_dir().join(format!("pepe-builds-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        std::fs::create_dir_all(root.join("instances/1.21.4/mods")).unwrap();
        std::fs::write(root.join("instances/1.21.4/mods/a.jar"), "x").unwrap();
        std::fs::create_dir_all(root.join("instances/1.20.1/saves/World")).unwrap();
        move_old_instances(&root);
        move_old_instances(&root);
        let old = list(&root);
        assert_eq!(old.len(), 2);
        let fabric = old.into_iter().find(|b| b.version == "1.21.4").unwrap();
        assert_eq!(fabric.loader, "fabric");
        assert_eq!(fabric.info(&root).content_count, 1);
        assert!(root.join("builds/minecraft-1-20-1-1/saves/World").is_dir());

        let first = create(&root, " Моя сборка ", "26.4.1", "fabric").unwrap();
        let second = create(&root, "Моя сборка", "1.16.5", "vanilla").unwrap();
        assert_eq!((first.name.as_str(), first.id.as_str()), ("Моя сборка", "build-1"));
        assert_eq!(second.id, "build-2");
        assert_eq!(create(&root, "CON", "1.21", "fabric").unwrap().id, "con-1");
        assert_eq!(load(&root, "build-1").unwrap().name, "Моя сборка");
        assert_eq!(list(&root).len(), 5);
        assert!(create(&root, "  ", "1.21", "fabric").is_err());
        assert!(create(&root, "x", "../1.21", "fabric").is_err());
        assert!(create(&root, "x", "1.21", "quilt").is_err());
        for bad in ["", "..", "a/b", "a\\b", "C:"] {
            assert!(load(&root, bad).is_err(), "{bad}");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }
}
