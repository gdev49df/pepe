//! Helpers around a build: backups, shared game settings, FPS boost, voice
//! chat preset, play statistics, memory choice, mod switches and crash analysis.

use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::State;

use crate::builds::{self, Build};
use crate::minecraft::{self, disk_error};
use crate::{AppState, modrinth};

const KEPT_BACKUPS: usize = 5;
/// A new automatic backup is not made if the last one is younger than this.
const BACKUP_PAUSE: u64 = 10 * 60;
const BOOST_FILE: &str = "exlauncher-boost.json";

pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_secs())
}

/// Refuses to touch a build while its game is running.
pub fn not_running(state: &AppState, build_id: &str) -> Result<(), String> {
    let launch = state.launch.lock().unwrap_or_else(|e| e.into_inner());
    if launch.state != "idle" && launch.build_id == build_id {
        return Err("Сначала закройте Minecraft.".into());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Backups
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Backup {
    name: String,
    created: u64,
    reason: String,
    size: u64,
}

/// The folder for the backups of one build. A folder of OneDrive or Google
/// Drive can be chosen in Settings, then the copies also go to the cloud.
fn backup_folder(state: &AppState, build_id: &str) -> Result<PathBuf, String> {
    builds::folder(&state.game_root, build_id)?; // checks the id
    let chosen = state.settings().backup_dir;
    let base = if chosen.is_empty() { state.game_root.join("backups") } else { PathBuf::from(chosen).join("ExLauncher") };
    Ok(base.join(build_id))
}

fn add_to_zip(zip: &mut zip::ZipWriter<std::fs::File>, path: &Path, name: &str) -> Result<(), String> {
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .large_file(true);
    if path.is_dir() {
        for entry in std::fs::read_dir(path).map_err(disk_error)?.flatten() {
            // Links could lead outside of the build.
            if entry.file_type().is_ok_and(|t| t.is_symlink()) {
                continue;
            }
            let child = format!("{name}/{}", entry.file_name().to_string_lossy());
            add_to_zip(zip, &entry.path(), &child)?;
        }
    } else if path.is_file() {
        // The game keeps "session.lock" locked while a world is open.
        let Ok(mut file) = std::fs::File::open(path) else { return Ok(()) };
        zip.start_file(name, options).map_err(|e| e.to_string())?;
        std::io::copy(&mut file, zip).map_err(disk_error)?;
    }
    Ok(())
}

/// Saved backups, the newest first. Names look like "1767160000-mods.zip".
fn read_backups(folder: &Path) -> Vec<Backup> {
    let mut found: Vec<Backup> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            let (created, reason) = name.strip_suffix(".zip")?.split_once('-')?;
            Some(Backup {
                created: created.parse().ok()?,
                reason: reason.to_string(),
                size: entry.metadata().ok()?.len(),
                name,
            })
        })
        .collect();
    found.sort_by(|a, b| b.created.cmp(&a.created));
    found
}

/// Packs worlds and settings of a build. Returns false if there is nothing to
/// save or a fresh copy already exists.
fn write_backup(build: &Path, target: &Path, reason: &str, forced: bool) -> Result<bool, String> {
    let parts = ["saves", "config", "options.txt", "optionsof.txt", "servers.dat"];
    if !build.join("saves").exists() && !build.join("options.txt").exists() {
        return Ok(false);
    }
    let old = read_backups(target);
    if !forced && old.first().is_some_and(|b| now().saturating_sub(b.created) < BACKUP_PAUSE) {
        return Ok(false);
    }
    std::fs::create_dir_all(target).map_err(disk_error)?;
    let temporary = target.join("backup.part");
    let mut zip = zip::ZipWriter::new(std::fs::File::create(&temporary).map_err(disk_error)?);
    for part in parts {
        add_to_zip(&mut zip, &build.join(part), part)?;
    }
    zip.finish().map_err(|e| e.to_string())?;
    let mut time = now();
    while target.join(format!("{time}-{reason}.zip")).exists() {
        time += 1;
    }
    std::fs::rename(&temporary, target.join(format!("{time}-{reason}.zip"))).map_err(disk_error)?;
    for extra in read_backups(target).iter().skip(KEPT_BACKUPS) {
        let _ = std::fs::remove_file(target.join(&extra.name));
    }
    Ok(true)
}

/// Called before anything changes a build.
pub async fn auto_backup(state: &AppState, build_id: &str, reason: &'static str) -> Result<(), String> {
    let build = builds::folder(&state.game_root, build_id)?;
    let target = backup_folder(state, build_id)?;
    tokio::task::spawn_blocking(move || write_backup(&build, &target, reason, false))
        .await
        .map_err(|e| e.to_string())?
        .map(|_| ())
}

fn restore(build: &Path, archive: &Path) -> Result<(), String> {
    let file = std::fs::File::open(archive).map_err(|_| "Этой копии больше нет.")?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| "Копия повреждена.")?;
    // Unpack next to the build first, so a damaged copy changes nothing.
    let staging = build.join("restore.part");
    let _ = std::fs::remove_dir_all(&staging);
    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|_| "Копия повреждена.")?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().map_err(|_| "Копия повреждена.")?.into_owned();
        let path = minecraft::safe_join(&staging, &name)?;
        std::fs::create_dir_all(path.parent().ok_or("Копия повреждена.")?).map_err(disk_error)?;
        let mut output = std::fs::File::create(path).map_err(disk_error)?;
        std::io::copy(&mut entry, &mut output).map_err(|_| "Копия повреждена.")?;
    }
    for entry in std::fs::read_dir(&staging).map_err(|_| "Копия пустая.")?.flatten() {
        let current = build.join(entry.file_name());
        if current.is_dir() {
            std::fs::remove_dir_all(&current).map_err(disk_error)?;
        } else if current.is_file() {
            std::fs::remove_file(&current).map_err(disk_error)?;
        }
        std::fs::rename(entry.path(), current).map_err(disk_error)?;
    }
    std::fs::remove_dir_all(&staging).map_err(disk_error)
}

#[tauri::command]
pub fn list_backups(state: State<'_, AppState>, build_id: String) -> Result<Vec<Backup>, String> {
    Ok(read_backups(&backup_folder(&state, &build_id)?))
}

#[tauri::command]
pub async fn create_backup(state: State<'_, AppState>, build_id: String) -> Result<bool, String> {
    not_running(&state, &build_id)?;
    let build = builds::folder(&state.game_root, &build_id)?;
    let target = backup_folder(&state, &build_id)?;
    tokio::task::spawn_blocking(move || write_backup(&build, &target, "manual", true))
        .await
        .map_err(|e| e.to_string())?
}

/// Puts worlds and settings back. The present state is saved first.
#[tauri::command]
pub async fn restore_backup(state: State<'_, AppState>, build_id: String, name: String) -> Result<(), String> {
    let _one = state.mod_lock.lock().await;
    not_running(&state, &build_id)?;
    let build = builds::folder(&state.game_root, &build_id)?;
    let target = backup_folder(&state, &build_id)?;
    if !read_backups(&target).iter().any(|b| b.name == name) {
        return Err("Этой копии больше нет.".into());
    }
    tokio::task::spawn_blocking(move || {
        // Read the chosen copy before the new backup can push it out of the list.
        let chosen = target.join("restore.zip");
        std::fs::copy(target.join(&name), &chosen).map_err(disk_error)?;
        write_backup(&build, &target, "restore", true)?;
        let result = restore(&build, &chosen);
        let _ = std::fs::remove_file(&chosen);
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

// ---------------------------------------------------------------------------
// Shared game settings (options.txt)
// ---------------------------------------------------------------------------

const REFERENCE: &str = "reference-options.txt";

fn is_shared(key: &str) -> bool {
    key.starts_with("key_")
        || key.starts_with("soundCategory_")
        || [
            "version", "mouseSensitivity", "fov", "invertYMouse", "toggleCrouch", "toggleSprint",
            "autoJump", "gamma", "guiScale", "lang", "rawMouseInput", "mouseWheelSensitivity",
        ]
        .contains(&key)
}

/// Replaces the lines of `base` with the same keys from `changes`.
pub fn merge_lines(base: &str, changes: &[(String, String)], separator: char) -> String {
    let mut left: BTreeMap<&str, &str> = changes.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let mut result = String::new();
    for line in base.lines() {
        match line.split_once(separator).and_then(|(key, _)| left.remove_entry(key)) {
            Some((key, value)) => result.push_str(&format!("{key}{separator}{value}\n")),
            None => result.push_str(&format!("{line}\n")),
        }
    }
    for (key, value) in changes {
        if left.contains_key(key.as_str()) {
            result.push_str(&format!("{key}{separator}{value}\n"));
        }
    }
    result
}

/// Remembers the controls and sounds of the build that was played last.
pub fn save_reference(root: &Path, build: &Path) {
    let Ok(text) = std::fs::read_to_string(build.join("options.txt")) else { return };
    let shared: String = text
        .lines()
        .filter(|line| line.split_once(':').is_some_and(|(key, _)| is_shared(key)))
        .map(|line| format!("{line}\n"))
        .collect();
    let _ = std::fs::write(root.join(REFERENCE), shared);
}

/// Copies the remembered settings into a build. Without `force` only a build
/// that has never been started gets them.
pub fn apply_reference(root: &Path, build: &Path, force: bool) -> Result<bool, String> {
    let target = build.join("options.txt");
    if !force && target.exists() {
        return Ok(false);
    }
    let Ok(reference) = std::fs::read_to_string(root.join(REFERENCE)) else { return Ok(false) };
    let old = std::fs::read_to_string(&target).ok();
    let changes: Vec<(String, String)> = reference
        .lines()
        .filter_map(|line| line.split_once(':'))
        // The data version belongs to the file of the build, if it has one.
        .filter(|(key, _)| is_shared(key) && (*key != "version" || old.is_none()))
        .map(|(k, v)| (k.to_string(), v.to_string()))
        .collect();
    std::fs::create_dir_all(build).map_err(disk_error)?;
    std::fs::write(target, merge_lines(&old.unwrap_or_default(), &changes, ':')).map_err(disk_error)?;
    Ok(true)
}

#[tauri::command]
pub fn apply_shared_options(state: State<'_, AppState>, build_id: String) -> Result<bool, String> {
    not_running(&state, &build_id)?;
    builds::load(&state.game_root, &build_id)?;
    apply_reference(&state.game_root, &builds::folder(&state.game_root, &build_id)?, true)
}

// ---------------------------------------------------------------------------
// FPS boost and voice chat
// ---------------------------------------------------------------------------

#[derive(Default, Serialize, Deserialize)]
struct Boost {
    added: Vec<String>,
    previous: Vec<(String, Option<String>)>,
}

const BOOST_OPTIONS: [(&str, &str); 5] =
    [("renderDistance", "8"), ("simulationDistance", "8"), ("graphicsMode", "0"), ("particles", "1"), ("entityShadows", "false")];

fn boost_mods(loader: &str) -> &'static [&'static str] {
    match loader {
        "fabric" => &["sodium", "lithium", "ferrite-core", "entityculling", "immediatelyfast"],
        "neoforge" => &["sodium", "lithium", "ferrite-core", "entityculling", "immediatelyfast"],
        "forge" => &["embeddium", "ferrite-core", "entityculling", "immediatelyfast"],
        _ => &[],
    }
}

#[derive(Serialize)]
pub struct BoostResult {
    enabled: bool,
    changed: Vec<String>,
    skipped: Vec<String>,
}

#[tauri::command]
pub fn boost_state(state: State<'_, AppState>, build_id: String) -> Result<bool, String> {
    Ok(builds::folder(&state.game_root, &build_id)?.join(BOOST_FILE).is_file())
}

/// One switch: installs the speed mods and lowers heavy settings, or takes
/// exactly that back.
#[tauri::command]
pub async fn set_boost(state: State<'_, AppState>, build_id: String, enabled: bool) -> Result<BoostResult, String> {
    let _one = state.mod_lock.lock().await;
    not_running(&state, &build_id)?;
    let build = builds::load(&state.game_root, &build_id)?;
    let folder = builds::folder(&state.game_root, &build_id)?;
    auto_backup(&state, &build_id, "boost").await?;
    let options = folder.join("options.txt");
    let text = std::fs::read_to_string(&options).unwrap_or_default();
    let file = folder.join(BOOST_FILE);
    let mut result = BoostResult { enabled, changed: vec![], skipped: vec![] };

    if enabled {
        if file.is_file() {
            return Ok(result);
        }
        let mut boost = Boost::default();
        for slug in boost_mods(&build.loader) {
            match modrinth::install_by_slug(&state.client, &folder, &build, slug).await {
                Ok((added, names)) => {
                    boost.added.extend(added);
                    result.changed.extend(names);
                }
                Err(_) => result.skipped.push((*slug).to_string()),
            }
        }
        boost.previous = BOOST_OPTIONS
            .iter()
            .map(|(key, _)| {
                let old = text.lines().find_map(|l| l.split_once(':').filter(|(k, _)| k == key).map(|(_, v)| v.to_string()));
                (key.to_string(), old)
            })
            .collect();
        let changes: Vec<(String, String)> = BOOST_OPTIONS.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        std::fs::create_dir_all(&folder).map_err(disk_error)?;
        std::fs::write(&options, merge_lines(&text, &changes, ':')).map_err(disk_error)?;
        std::fs::write(&file, serde_json::to_vec(&boost).map_err(|e| e.to_string())?).map_err(disk_error)?;
    } else {
        let Ok(bytes) = std::fs::read(&file) else { return Ok(result) };
        let boost: Boost = serde_json::from_slice(&bytes).unwrap_or_default();
        for id in &boost.added {
            if let Some(name) = modrinth::uninstall(&folder, id)? {
                result.changed.push(name);
            }
        }
        // Options that did not exist before are removed again.
        let mut lines = String::new();
        for line in text.lines() {
            let key = line.split_once(':').map_or("", |(k, _)| k);
            match boost.previous.iter().find(|(k, _)| k == key) {
                Some((k, Some(value))) => lines.push_str(&format!("{k}:{value}\n")),
                Some((_, None)) => {}
                None => lines.push_str(&format!("{line}\n")),
            }
        }
        if options.is_file() {
            std::fs::write(&options, lines).map_err(disk_error)?;
        }
        std::fs::remove_file(&file).map_err(disk_error)?;
    }
    Ok(result)
}

fn set_properties(file: &Path, values: &[(&str, &str)]) -> Result<(), String> {
    let old = std::fs::read_to_string(file).unwrap_or_default();
    let changes: Vec<(String, String)> = values.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
    std::fs::create_dir_all(file.parent().ok_or("Неверный путь.")?).map_err(disk_error)?;
    std::fs::write(file, merge_lines(&old, &changes, '=')).map_err(disk_error)
}

/// Installs Simple Voice Chat and skips its setup screens.
#[tauri::command]
pub async fn setup_voice_chat(state: State<'_, AppState>, build_id: String, push_to_talk: bool) -> Result<(), String> {
    let _one = state.mod_lock.lock().await;
    not_running(&state, &build_id)?;
    let build = builds::load(&state.game_root, &build_id)?;
    if build.loader == "vanilla" {
        return Err("Голосовому чату нужна сборка с Fabric, Forge или NeoForge.".into());
    }
    let folder = builds::folder(&state.game_root, &build_id)?;
    auto_backup(&state, &build_id, "mods").await?;
    modrinth::install_by_slug(&state.client, &folder, &build, "simple-voice-chat").await?;
    let config = folder.join("config").join("voicechat");
    let mode = if push_to_talk { "PTT" } else { "VOICE" };
    set_properties(&config.join("voicechat-client.properties"), &[("onboarding_finished", "true"), ("microphone_activation_type", mode)])?;
    set_properties(&config.join("voicechat-server.properties"), &[("port", "24454")])
}

// ---------------------------------------------------------------------------
// Statistics and memory
// ---------------------------------------------------------------------------

#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Played {
    seconds: u64,
    launches: u64,
    first: u64,
    last: u64,
}

type Stats = HashMap<String, Played>;

fn read_stats(root: &Path) -> Stats {
    std::fs::read(root.join("stats.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Adds one start (`seconds` is None) or the length of a finished game.
pub fn record(root: &Path, build_id: &str, seconds: Option<u64>) {
    let mut stats = read_stats(root);
    let item = stats.entry(build_id.to_string()).or_default();
    match seconds {
        Some(seconds) => item.seconds += seconds,
        None => item.launches += 1,
    }
    if item.first == 0 {
        item.first = now();
    }
    item.last = now();
    if let Ok(bytes) = serde_json::to_vec(&stats) {
        let _ = std::fs::write(root.join("stats.json"), bytes);
    }
}

#[tauri::command]
pub fn get_stats(state: State<'_, AppState>) -> Stats {
    read_stats(&state.game_root)
}

/// Megabytes for the game, from the free memory and the size of the build.
pub fn choose_ram(free_mb: u64, total_mb: u64, loader: &str, mods: usize) -> u32 {
    let wanted: u64 = match (loader, mods) {
        ("vanilla", _) => 2048,
        (_, 0..=10) => 3072,
        (_, 11..=40) => 4096,
        (_, 41..=100) => 5120,
        _ => 6144,
    };
    // Leave room for Windows, but do not go below what the game needs to start.
    let room = free_mb.saturating_sub(768).min(total_mb * 6 / 10).max(1536);
    let ram = wanted.min(room) / 256 * 256;
    (ram as u32).clamp(minecraft::MIN_RAM_MB, minecraft::MAX_RAM_MB)
}

/// (free, total) memory of the computer in megabytes.
pub fn memory() -> (u64, u64) {
    // If Windows does not answer, a common computer is assumed.
    let Ok(mut system) = sysinfo::System::new() else { return (4096, 8192) };
    system.refresh_memory();
    (system.available_memory() / 1_048_576, system.total_memory() / 1_048_576)
}

pub fn count_mods(folder: &Path) -> usize {
    std::fs::read_dir(folder.join("mods"))
        .map_or(0, |files| files.flatten().filter(|f| f.file_name().to_string_lossy().ends_with(".jar")).count())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemoryInfo {
    free_mb: u64,
    total_mb: u64,
    auto_mb: u32,
}

#[tauri::command]
pub fn memory_info(state: State<'_, AppState>, build_id: String) -> MemoryInfo {
    let (free_mb, total_mb) = memory();
    let (loader, mods) = match (builds::load(&state.game_root, &build_id), builds::folder(&state.game_root, &build_id)) {
        (Ok(build), Ok(folder)) => (build.loader, count_mods(&folder)),
        _ => ("vanilla".to_string(), 0),
    };
    MemoryInfo { free_mb, total_mb, auto_mb: choose_ram(free_mb, total_mb, &loader, mods) }
}

// ---------------------------------------------------------------------------
// Mod files
// ---------------------------------------------------------------------------

/// What a mod file says about itself.
#[derive(Debug, Default, Clone)]
pub struct JarInfo {
    pub file: String,
    pub id: String,
    pub name: String,
    pub mixins: Vec<String>,
    pub broken: bool,
}

pub fn read_jar(path: &Path) -> JarInfo {
    let file = path.file_name().unwrap_or_default().to_string_lossy().into_owned();
    let mut info = JarInfo { file, ..JarInfo::default() };
    let Some(mut zip) = std::fs::File::open(path).ok().and_then(|f| zip::ZipArchive::new(f).ok()) else {
        info.broken = true;
        return info;
    };
    info.mixins = zip
        .file_names()
        .filter_map(Result::ok)
        .filter(|n| n.ends_with(".json") && n.contains("mixins"))
        .map(|n| n.into_owned())
        .collect();
    let mut text = |name: &str| {
        let mut content = String::new();
        zip.by_name(name).ok()?.take(1_000_000).read_to_string(&mut content).ok()?;
        Some(content)
    };
    if let Some(json) = text("fabric.mod.json").and_then(|t| serde_json::from_str::<Value>(&t).ok()) {
        info.id = json["id"].as_str().unwrap_or("").into();
        info.name = json["name"].as_str().unwrap_or("").into();
    } else if let Some(toml) = text("META-INF/neoforge.mods.toml").or_else(|| text("META-INF/mods.toml")) {
        // Only the first mod of the file and its own two lines are needed.
        let mut in_mods = false;
        for line in toml.lines().map(str::trim) {
            if line.starts_with('[') {
                in_mods = line == "[[mods]]" && info.id.is_empty();
            } else if in_mods && let Some((key, value)) = line.split_once('=') {
                let value = value.trim().trim_start_matches(['"', '\'']);
                let value = value.split(['"', '\'']).next().unwrap_or("").to_string();
                match key.trim() {
                    "modId" => info.id = value,
                    "displayName" => info.name = value,
                    _ => {}
                }
            }
        }
    }
    info
}

#[derive(Serialize)]
pub struct ModFile {
    file: String,
    name: String,
    enabled: bool,
}

#[tauri::command]
pub fn list_mod_files(state: State<'_, AppState>, build_id: String) -> Result<Vec<ModFile>, String> {
    let folder = builds::folder(&state.game_root, &build_id)?.join("mods");
    let mut found: Vec<ModFile> = std::fs::read_dir(&folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let file = entry.file_name().into_string().ok()?;
            let enabled = file.ends_with(".jar");
            if !enabled && !file.ends_with(".jar.disabled") {
                return None;
            }
            let info = read_jar(&entry.path());
            let file = file.trim_end_matches(".disabled").to_string();
            let name = if info.name.is_empty() { file.clone() } else { info.name };
            Some(ModFile { file, name, enabled })
        })
        .collect();
    found.sort_by_key(|m| m.name.to_lowercase());
    Ok(found)
}

/// Switches a mod off (renames it to .jar.disabled) or on again.
pub fn switch_mod(build: &Path, file: &str, enabled: bool) -> Result<(), String> {
    if !file.ends_with(".jar") || file.contains(['/', '\\', ':']) || file.starts_with('.') {
        return Err("Неверное имя файла.".into());
    }
    let on = build.join("mods").join(file);
    let off = build.join("mods").join(format!("{file}.disabled"));
    let (from, to) = if enabled { (off, on) } else { (on, off) };
    if !from.is_file() {
        return Ok(());
    }
    if to.exists() {
        std::fs::remove_file(&to).map_err(|_| "Файл занят. Закройте Minecraft.")?;
    }
    std::fs::rename(from, to).map_err(|_| "Файл занят. Закройте Minecraft.".into())
}

#[tauri::command]
pub fn toggle_mod(state: State<'_, AppState>, build_id: String, file: String, enabled: bool) -> Result<(), String> {
    not_running(&state, &build_id)?;
    switch_mod(&builds::folder(&state.game_root, &build_id)?, &file, enabled)
}

#[tauri::command]
pub fn duplicate_build(state: State<'_, AppState>, build_id: String) -> Result<Build, String> {
    not_running(&state, &build_id)?;
    builds::duplicate(&state.game_root, &build_id)
}

// ---------------------------------------------------------------------------
// Crash analysis
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, PartialEq)]
pub struct Fix {
    /// "disable", "install" or "memory"
    kind: &'static str,
    /// A file name for "disable", a Modrinth slug for "install".
    target: String,
    label: String,
}

#[derive(Debug, Serialize)]
pub struct Diagnosis {
    text: String,
    fixes: Vec<Fix>,
}

/// The texts between round brackets that look like mod ids.
fn ids_in(line: &str) -> impl Iterator<Item = &str> {
    line.split('(').skip(1).filter_map(|part| part.split_once(')').map(|p| p.0)).filter(|id| {
        !id.is_empty() && id.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '-')
    })
}

fn quoted_after<'a>(line: &'a str, start: &str) -> Option<&'a str> {
    line.split_once(start)?.1.split('\'').next()
}

pub fn analyze(log: &str, mods: &[JarInfo]) -> Option<Diagnosis> {
    let by_id = |id: &str| mods.iter().find(|m| !m.id.is_empty() && m.id == id);
    let title = |m: &JarInfo| if m.name.is_empty() { m.file.clone() } else { m.name.clone() };
    let disable = |m: &JarInfo| Fix { kind: "disable", target: m.file.clone(), label: format!("Отключить {}", title(m)) };
    let install = |id: &str| Fix { kind: "install", target: id.to_string(), label: format!("Установить {id}") };
    let system = ["minecraft", "java", "fabricloader", "fabric", "forge", "neoforge"];

    if log.contains("OutOfMemoryError") {
        return Some(Diagnosis {
            text: "Игре не хватило памяти.".into(),
            fixes: vec![Fix { kind: "memory", target: String::new(), label: "Добавить 1 ГБ памяти".into() }],
        });
    }
    // Missing and incompatible mods, as Fabric and Forge report them.
    for line in log.lines() {
        if line.contains("Mod '") && line.contains("requires") && line.contains("which is missing") {
            let ids: Vec<&str> = ids_in(line).collect();
            if let [owner, needed, ..] = ids[..] {
                let name = by_id(owner).map_or_else(|| owner.to_string(), title);
                let mut fixes = vec![];
                if !system.contains(&needed) {
                    fixes.push(install(needed));
                }
                fixes.extend(by_id(owner).map(disable));
                return Some(Diagnosis { text: format!("Моду {name} не хватает мода {needed}."), fixes });
            }
        }
        if line.contains("Mod '") && (line.contains("incompatible") || line.contains("wrong version") || line.contains("breaks")) {
            let found: Vec<&JarInfo> = ids_in(line).filter_map(by_id).collect();
            if let Some(first) = found.first() {
                let text = match found.get(1) {
                    Some(second) => format!("Конфликт модов {} и {}.", title(first), title(second)),
                    None => format!("Мод {} не подходит к этой версии игры или загрузчика.", title(first)),
                };
                return Some(Diagnosis { text, fixes: found.iter().map(|m| disable(m)).collect() });
            }
        }
        if line.contains("Mod ID: '") && line.contains("[MISSING]")
            && let (Some(needed), Some(owner)) = (quoted_after(line, "Mod ID: '"), quoted_after(line, "Requested by: '"))
        {
            let mut fixes = vec![];
            if !system.contains(&needed) {
                fixes.push(install(needed));
            }
            fixes.extend(by_id(owner).map(disable));
            return Some(Diagnosis { text: format!("Моду {owner} не хватает мода {needed}."), fixes });
        }
    }
    // A broken mixin names its settings file or its mod.
    for line in log.lines().filter(|l| l.contains("Mixin") || l.contains("mixin")) {
        let culprit = mods.iter().find(|m| {
            m.mixins.iter().any(|name| line.contains(name.as_str()))
                || (!m.id.is_empty() && line.contains(&format!("from mod {}", m.id)))
        });
        if let Some(culprit) = culprit
            && ["ERROR", "FATAL", "Exception", "failed"].iter().any(|word| line.contains(word))
        {
            return Some(Diagnosis {
                text: format!("Вылет из-за мода {}: он не смог встроиться в игру.", title(culprit)),
                fixes: vec![disable(culprit)],
            });
        }
    }
    // Forge and NeoForge crash reports list suspects.
    for line in log.lines().filter(|l| l.contains("Suspected Mod")) {
        let found: Vec<&JarInfo> = ids_in(line).filter_map(by_id).collect();
        if let Some(first) = found.first() {
            return Some(Diagnosis {
                text: format!("Игра подозревает мод {}.", title(first)),
                fixes: found.iter().map(|m| disable(m)).collect(),
            });
        }
    }
    // A file that is not a jar at all stops the loader.
    if let Some(bad) = mods.iter().find(|m| m.broken) {
        return Some(Diagnosis { text: format!("Файл мода {} повреждён.", bad.file), fixes: vec![disable(bad)] });
    }
    // Two copies of one mod.
    if log.contains("Duplicate") || log.contains("duplicate mods") {
        for (number, first) in mods.iter().enumerate() {
            if !first.id.is_empty() && mods[number + 1..].iter().any(|other| other.id == first.id) {
                return Some(Diagnosis { text: format!("Мод {} лежит в сборке дважды.", title(first)), fixes: vec![disable(first)] });
            }
        }
    }
    // The stack of the error: mixin methods carry "$modid$", packages carry ".modid.".
    for line in log.lines().map(str::trim) {
        let stack = line.starts_with("at ") || line.starts_with("Caused by");
        let culprit = mods.iter().filter(|m| m.id.len() > 3 && !system.contains(&m.id.as_str()) && m.id != "fabric-api").find(|m| {
            line.contains(&format!("provided by '{}'", m.id))
                || (stack && (line.contains(&format!("${}$", m.id)) || line.contains(&format!(".{}.", m.id))))
        });
        if let Some(culprit) = culprit {
            return Some(Diagnosis { text: format!("Похоже, игру уронил мод {}.", title(culprit)), fixes: vec![disable(culprit)] });
        }
    }
    None
}

/// When nothing in the log names a mod: the one added last, said to be a guess.
fn guess(mods: &[JarInfo]) -> Option<Diagnosis> {
    let newest = mods.iter().find(|m| m.id != "fabric-api")?;
    let name = if newest.name.is_empty() { newest.file.clone() } else { newest.name.clone() };
    Some(Diagnosis {
        text: format!("Виновника в логе не видно. Можно проверить мод, добавленный последним: {name}."),
        fixes: vec![Fix { kind: "disable", target: newest.file.clone(), label: format!("Отключить {name}") }],
    })
}

#[tauri::command]
pub fn analyze_crash(state: State<'_, AppState>, build_id: String, log: String) -> Result<Option<Diagnosis>, String> {
    let folder = builds::folder(&state.game_root, &build_id)?.join("mods");
    let mut files: Vec<_> = std::fs::read_dir(folder)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().ends_with(".jar"))
        .collect();
    // The newest file first: it is the best guess when the log names nobody.
    files.sort_by_key(|e| std::cmp::Reverse(e.metadata().and_then(|m| m.modified()).ok()));
    let mods: Vec<JarInfo> = files.iter().map(|e| read_jar(&e.path())).collect();
    Ok(analyze(&log, &mods).or_else(|| guess(&mods)))
}

/// Installs a mod that another one is missing.
#[tauri::command]
pub async fn install_missing(state: State<'_, AppState>, build_id: String, slug: String) -> Result<(), String> {
    let _one = state.mod_lock.lock().await;
    not_running(&state, &build_id)?;
    let build = builds::load(&state.game_root, &build_id)?;
    let folder = builds::folder(&state.game_root, &build_id)?;
    modrinth::install_by_slug(&state.client, &folder, &build, &slug).await.map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn jar(id: &str, mixin: &str) -> JarInfo {
        JarInfo { file: format!("{id}.jar"), id: id.into(), name: id.to_uppercase(), mixins: vec![mixin.into()], broken: false }
    }

    #[test]
    fn crashes_are_explained() {
        let mods = [jar("iris", "mixins.iris.json"), jar("sodium", "sodium.mixins.json")];
        let missing = analyze("\t - Mod 'Iris' (iris) 1.8 requires any version of mod 'Indium' (indium), which is missing!", &mods).unwrap();
        assert_eq!(missing.fixes[0].kind, "install");
        assert_eq!(missing.fixes[0].target, "indium");
        assert_eq!(missing.fixes[1].target, "iris.jar");
        let clash = analyze(" - Mod 'Iris' (iris) 1.8 is incompatible with any version of mod 'Sodium' (sodium)", &mods).unwrap();
        assert_eq!(clash.fixes.len(), 2);
        let mixin = analyze("[main/ERROR]: Mixin apply failed sodium.mixins.json:Foo", &mods).unwrap();
        assert_eq!(mixin.fixes[0].target, "sodium.jar");
        assert_eq!(analyze("java.lang.OutOfMemoryError: Java heap space", &mods).unwrap().fixes[0].kind, "memory");
        assert!(analyze("all good", &mods).is_none());
        let mixin = analyze("\tat net.minecraft.class_1.handler$zzz000$sodium$onRender(class_1.java)", &mods).unwrap();
        assert_eq!(mixin.fixes[0].target, "sodium.jar");
        let stack = analyze("\tat net.irisshaders.iris.Pipeline.run(Pipeline.java:1)", &mods).unwrap();
        assert_eq!(stack.fixes[0].target, "iris.jar");
        assert_eq!(guess(&mods).unwrap().fixes[0].target, "iris.jar");
    }

    #[test]
    fn memory_fits_the_computer() {
        assert_eq!(choose_ram(12_000, 16_000, "fabric", 45), 5120);
        assert_eq!(choose_ram(3_000, 8_000, "fabric", 45), 2048);
        assert_eq!(choose_ram(500, 4_000, "vanilla", 0), 1536);
        assert_eq!(choose_ram(30_000, 64_000, "forge", 300), 6144);
    }

    #[test]
    fn options_are_shared_and_backups_restore() {
        let root = std::env::temp_dir().join(format!("ex-tools-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (one, two, backups) = (root.join("one"), root.join("two"), root.join("backups"));
        std::fs::create_dir_all(one.join("saves/World")).unwrap();
        std::fs::write(one.join("saves/World/level.dat"), "old").unwrap();
        std::fs::write(one.join("options.txt"), "version:4000\nfov:0.5\nrenderDistance:12\nkey_key.sprint:key.keyboard.r\n").unwrap();
        save_reference(&root, &one);
        assert!(apply_reference(&root, &two, false).unwrap());
        let copied = std::fs::read_to_string(two.join("options.txt")).unwrap();
        assert!(copied.contains("key_key.sprint:key.keyboard.r") && !copied.contains("renderDistance"));
        assert!(!apply_reference(&root, &two, false).unwrap());

        assert!(write_backup(&one, &backups, "manual", true).unwrap());
        assert!(!write_backup(&one, &backups, "mods", false).unwrap());
        std::fs::write(one.join("saves/World/level.dat"), "new").unwrap();
        let name = read_backups(&backups)[0].name.clone();
        restore(&one, &backups.join(name)).unwrap();
        assert_eq!(std::fs::read_to_string(one.join("saves/World/level.dat")).unwrap(), "old");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
