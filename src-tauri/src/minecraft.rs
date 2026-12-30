//! Downloads Minecraft, Java and Fabric from their official servers and
//! starts the game with an offline nickname.
//!
//! Folder layout (inside %APPDATA%\PepeLauncher):
//!   versions, libraries, assets  - game files shared by all versions
//!   runtime                      - Java, downloaded from Mojang
//!   builds                       - worlds, mods and options of every build

use std::collections::HashSet;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime};

use futures_util::StreamExt;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::AsyncWriteExt;

use crate::builds::{self, Build};
use crate::{AppState, network_error};

/// The launcher offers every release from this one to the newest.
const OLDEST_VERSION: &str = "1.16.5";
pub const MIN_RAM_MB: u32 = 1024;
pub const MAX_RAM_MB: u32 = 8192;

const VERSION_LIST_URL: &str = "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const JAVA_LIST_URL: &str = "https://launchermeta.mojang.com/v1/products/java-runtime/2ec0cc96c44e5a76b9c8b7c39df7210883d12871/all.json";
const ASSETS_URL: &str = "https://resources.download.minecraft.net";
const LIBRARIES_URL: &str = "https://libraries.minecraft.net/";
const FABRIC_URL: &str = "https://meta.fabricmc.net/v2/versions/loader";
const FABRIC_GAMES_URL: &str = "https://meta.fabricmc.net/v2/versions/game";

const PARALLEL_DOWNLOADS: usize = 16;
const DOWNLOAD_TRIES: u32 = 4;

// ---------------------------------------------------------------------------
// Messages for the window
// ---------------------------------------------------------------------------

/// Sent as the event "launch-status" and returned by get_launch_status.
/// state: "idle", "downloading", "launching" or "playing".
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchStatus {
    pub state: String,
    pub message: String,
    /// The build that is running and its Minecraft version.
    pub build_id: String,
    pub version: String,
}

impl Default for LaunchStatus {
    fn default() -> Self {
        Self {
            state: "idle".into(),
            message: String::new(),
            build_id: String::new(),
            version: String::new(),
        }
    }
}

/// Sent as the event "launch-progress" while files are being downloaded.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub percent: f64,
    pub file: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
}

/// Sent as the event "game-exited" when the game window closes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameExited {
    pub crashed: bool,
    pub message: String,
    pub log_tail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionInfo {
    pub id: String,
    pub supports_fabric: bool,
}

type ProgressFn<'a> = &'a (dyn Fn(Progress) + Send + Sync);

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

/// Version names become folder names, so only "1.21.4" or "26.1" are allowed.
pub fn check_version(version: &str) -> Result<(), String> {
    let good = version.len() <= 16
        && version.split('.').count() >= 2
        && version.split('.').all(|part| !part.is_empty() && part.chars().all(|c| c.is_ascii_digit()));
    if good { Ok(()) } else { Err("Unknown Minecraft version.".into()) }
}

fn check_username(name: &str) -> Result<(), String> {
    let good_length = (3..=16).contains(&name.len());
    let good_letters = name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if good_length && good_letters {
        Ok(())
    } else {
        Err("The nickname must have 3-16 characters: English letters, numbers or _.".into())
    }
}

/// The same UUID that Minecraft itself gives to an offline player
/// (version 3 UUID made from "OfflinePlayer:<name>").
pub fn offline_uuid(name: &str) -> String {
    let mut bytes = md5::compute(format!("OfflinePlayer:{name}")).0;
    bytes[6] = (bytes[6] & 0x0f) | 0x30;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..])
}

/// Joins a path from a downloaded list to a folder, refusing to leave it.
fn safe_join(folder: &Path, relative: &str) -> Result<PathBuf, String> {
    let bad = relative.is_empty()
        || relative.contains(['\\', ':'])
        || relative.split('/').any(|part| part.is_empty() || part == "." || part == "..");
    if bad {
        return Err(format!("The server sent an unsafe file path: {relative}"));
    }
    Ok(relative.split('/').fold(folder.to_path_buf(), |path, part| path.join(part)))
}

fn text<'a>(value: &'a Value, pointer: &str) -> Option<&'a str> {
    value.pointer(pointer).and_then(Value::as_str)
}

fn needed<'a>(value: &'a Value, pointer: &str) -> Result<&'a str, String> {
    text(value, pointer).ok_or_else(|| format!("The version file is incomplete ({pointer})."))
}

fn list<'a>(value: &'a Value, pointer: &str) -> &'a [Value] {
    value.pointer(pointer).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

fn disk_error(error: std::io::Error) -> String {
    match error.kind() {
        std::io::ErrorKind::StorageFull => "The disk is full. Free some space and try again.".into(),
        std::io::ErrorKind::PermissionDenied => {
            "Windows did not allow writing a file. Close the game or check your antivirus.".into()
        }
        _ => format!("Could not write to the disk: {error}"),
    }
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
pub struct Download {
    pub url: String,
    pub path: PathBuf,
    pub sha1: Option<String>,
    pub size: Option<u64>,
}

impl Download {
    fn name(&self) -> String {
        self.path.file_name().unwrap_or_default().to_string_lossy().into_owned()
    }

    /// Files get their final name only after a complete, checked download,
    /// so comparing the size is enough here.
    fn is_done(&self) -> bool {
        std::fs::metadata(&self.path)
            .is_ok_and(|m| m.is_file() && self.size.is_none_or(|size| size == m.len()))
    }

    /// Reads {url, sha1, size} as used in all of Mojang's lists.
    fn from_json(value: &Value, path: PathBuf) -> Result<Self, String> {
        Ok(Self {
            url: needed(value, "/url")?.to_string(),
            path,
            sha1: text(value, "/sha1").map(str::to_string),
            size: value.get("size").and_then(Value::as_u64),
        })
    }
}

async fn try_download(
    client: &Client,
    item: &Download,
    on_bytes: &(dyn Fn(u64) + Send + Sync),
) -> Result<(), String> {
    let response = client
        .get(&item.url)
        .send()
        .await
        .and_then(|r| r.error_for_status())
        .map_err(|e| network_error(&e))?;

    let mut temporary = item.path.as_os_str().to_owned();
    temporary.push(".part");
    let temporary = PathBuf::from(temporary);
    if let Some(folder) = item.path.parent() {
        tokio::fs::create_dir_all(folder).await.map_err(disk_error)?;
    }

    let mut file = tokio::fs::File::create(&temporary).await.map_err(disk_error)?;
    let mut hash = sha1_smol::Sha1::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| network_error(&e))?;
        hash.update(&chunk);
        file.write_all(&chunk).await.map_err(disk_error)?;
        on_bytes(chunk.len() as u64);
    }
    file.flush().await.map_err(disk_error)?;
    drop(file);

    if let Some(expected) = &item.sha1
        && !hash.digest().to_string().eq_ignore_ascii_case(expected)
    {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err("the downloaded file is damaged".into());
    }
    tokio::fs::rename(&temporary, &item.path).await.map_err(disk_error)
}

/// Downloads one file and tries again a few times if something goes wrong.
/// `on_bytes` gets the change in downloaded bytes (negative after a failure).
async fn download_with_retry(
    client: &Client,
    item: &Download,
    on_bytes: &(dyn Fn(i64) + Send + Sync),
) -> Result<(), String> {
    let mut problem = String::new();
    for attempt in 0..DOWNLOAD_TRIES {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(700 * 2u64.pow(attempt - 1))).await;
        }
        let received = AtomicU64::new(0);
        let count = |bytes: u64| {
            received.fetch_add(bytes, Ordering::Relaxed);
            on_bytes(bytes as i64);
        };
        match try_download(client, item, &count).await {
            Ok(()) => return Ok(()),
            Err(error) => problem = error,
        }
        on_bytes(-(received.load(Ordering::Relaxed) as i64));
    }
    Err(format!("Could not download {}: {problem}", item.name()))
}

/// Downloads a single file without progress (used for mods, too).
pub async fn download_file(client: &Client, item: &Download) -> Result<(), String> {
    download_with_retry(client, item, &|_| {}).await
}

/// Downloads all missing files, several at the same time.
async fn download_all(
    client: &Client,
    items: Vec<Download>,
    progress: ProgressFn<'_>,
) -> Result<(), String> {
    let mut seen = HashSet::new();
    let missing: Vec<Download> = items
        .into_iter()
        .filter(|item| seen.insert(item.path.clone()) && !item.is_done())
        .collect();
    if missing.is_empty() {
        return Ok(());
    }

    let total: u64 = missing.iter().filter_map(|item| item.size).sum();
    let done = std::sync::atomic::AtomicI64::new(0);
    let last_message = Mutex::new(None::<Instant>);
    let report = |file: &str, force: bool| {
        let mut last = last_message.lock().unwrap_or_else(|e| e.into_inner());
        if !force && last.is_some_and(|time| time.elapsed() < Duration::from_millis(100)) {
            return; // not more than ten messages per second
        }
        *last = Some(Instant::now());
        let downloaded = done.load(Ordering::Relaxed).max(0) as u64;
        let percent = if total == 0 { 0.0 } else { downloaded as f64 * 100.0 / total as f64 };
        progress(Progress {
            percent: percent.min(100.0),
            file: file.to_string(),
            downloaded_bytes: downloaded,
            total_bytes: total.max(downloaded),
        });
    };
    report(&missing[0].name(), true);

    let mut jobs = futures_util::stream::iter(missing)
        .map(|item| {
            let (done, report) = (&done, &report);
            async move {
                let name = item.name();
                let on_bytes = |change: i64| {
                    done.fetch_add(change, Ordering::Relaxed);
                    report(&name, false);
                };
                download_with_retry(client, &item, &on_bytes).await
            }
        })
        .buffer_unordered(PARALLEL_DOWNLOADS);
    while let Some(result) = jobs.next().await {
        result?;
    }
    report("All files are ready", true);
    Ok(())
}

async fn fetch_json(client: &Client, url: &str) -> Result<Value, String> {
    let mut problem = String::new();
    for attempt in 0..3u64 {
        tokio::time::sleep(Duration::from_millis(attempt * 700)).await;
        let result = async {
            client.get(url).send().await?.error_for_status()?.json::<Value>().await
        };
        match result.await {
            Ok(value) => return Ok(value),
            Err(error) => problem = network_error(&error),
        }
    }
    Err(problem)
}

async fn read_json(path: &Path) -> Option<Value> {
    let bytes = tokio::fs::read(path).await.ok()?;
    serde_json::from_slice(&bytes).ok()
}

async fn write_file(path: &Path, content: &[u8]) -> Result<(), String> {
    if let Some(folder) = path.parent() {
        tokio::fs::create_dir_all(folder).await.map_err(disk_error)?;
    }
    tokio::fs::write(path, content).await.map_err(disk_error)
}

// ---------------------------------------------------------------------------
// Version files
// ---------------------------------------------------------------------------

/// The list of everything one Minecraft version needs. Kept on disk, so a
/// version that was started once also works without internet.
async fn load_version(client: &Client, root: &Path, version: &str) -> Result<Value, String> {
    let path = root.join("versions").join(version).join(format!("{version}.json"));
    if let Some(json) = read_json(&path).await {
        return Ok(json);
    }
    let all = fetch_json(client, VERSION_LIST_URL).await?;
    let entry = list(&all, "/versions")
        .iter()
        .find(|entry| text(entry, "/id") == Some(version))
        .ok_or_else(|| format!("Mojang does not offer Minecraft {version} any more."))?;
    download_file(client, &Download::from_json(entry, path.clone())?).await?;
    read_json(&path).await.ok_or_else(|| "The version file is damaged. Please try again.".into())
}

/// The newest stable Fabric loader. Without internet the last one is used.
async fn load_fabric(client: &Client, root: &Path, version: &str) -> Result<Value, String> {
    let path = root.join("versions").join(version).join("fabric.json");
    let online = async {
        let loaders = fetch_json(client, &format!("{FABRIC_URL}/{version}")).await?;
        let loaders = list(&loaders, "");
        let loader = loaders
            .iter()
            .find(|l| l.pointer("/loader/stable").and_then(Value::as_bool) == Some(true))
            .or(loaders.first())
            .and_then(|l| text(l, "/loader/version"))
            .ok_or_else(|| format!("Fabric is not available for Minecraft {version} yet."))?;
        fetch_json(client, &format!("{FABRIC_URL}/{version}/{loader}/profile/json")).await
    };
    match online.await {
        Ok(profile) => {
            needed(&profile, "/mainClass")?;
            write_file(&path, profile.to_string().as_bytes()).await?;
            Ok(profile)
        }
        Err(error) => read_json(&path).await.ok_or(error),
    }
}

/// Checks the "rules" of a library or argument for 64-bit Windows.
fn rules_allow(value: &Value) -> bool {
    let rules = list(value, "/rules");
    if rules.is_empty() {
        return true;
    }
    let mut allowed = false;
    for rule in rules {
        // Special features (demo mode, custom window size, ...) are not used.
        let matches = rule.get("features").is_none()
            && text(rule, "/os/name").is_none_or(|name| name == "windows")
            && text(rule, "/os/arch").is_none_or(|arch| arch != "x86")
            // Rules with a highest Windows version are for old Windows 10.
            && rule.pointer("/os/versionRange/max").is_none();
        if matches {
            allowed = text(rule, "/action") == Some("allow");
        }
    }
    allowed
}

/// "group:name:1.0" -> "group/name/1.0/name-1.0.jar"
fn maven_path(name: &str) -> Result<String, String> {
    let parts: Vec<&str> = name.split(':').collect();
    if parts.len() < 3 {
        return Err(format!("Unknown library name: {name}"));
    }
    let suffix = parts.get(3).map(|c| format!("-{c}")).unwrap_or_default();
    let (artifact, version) = (parts[1], parts[2]);
    let group = parts[0].replace('.', "/");
    Ok(format!("{group}/{artifact}/{version}/{artifact}-{version}{suffix}.jar"))
}

/// Library name without its version, to find the same library in two versions.
fn library_key(name: &str) -> String {
    let parts: Vec<&str> = name.split(':').collect();
    let part = |i: usize| parts.get(i).copied().unwrap_or("");
    format!("{}:{}:{}", part(0), part(1), part(3))
}

#[derive(Debug, Default)]
struct Libraries {
    downloads: Vec<Download>,
    classpath: Vec<PathBuf>,
    /// Archives with .dll files that have to be unpacked before the start.
    natives: Vec<PathBuf>,
}

fn collect_libraries(
    root: &Path,
    version: &Value,
    fabric: Option<&Value>,
) -> Result<Libraries, String> {
    let folder = root.join("libraries");
    let mut result = Libraries::default();
    let mut on_classpath = HashSet::new();

    // Fabric comes first: if both need the same library, Fabric's version wins.
    let mut fabric_keys = HashSet::new();
    for library in fabric.map_or(&[][..], |f| list(f, "/libraries")) {
        let name = needed(library, "/name")?;
        fabric_keys.insert(library_key(name));
        let relative = maven_path(name)?;
        let path = safe_join(&folder, &relative)?;
        let server = text(library, "/url").unwrap_or(LIBRARIES_URL).trim_end_matches('/');
        result.downloads.push(Download {
            url: format!("{server}/{relative}"),
            path: path.clone(),
            sha1: text(library, "/sha1").map(str::to_string),
            size: library.get("size").and_then(Value::as_u64),
        });
        if on_classpath.insert(path.clone()) {
            result.classpath.push(path);
        }
    }

    for library in list(version, "/libraries") {
        if !rules_allow(library) {
            continue;
        }
        let name = needed(library, "/name")?;
        if let Some(artifact) = library.pointer("/downloads/artifact")
            && !fabric_keys.contains(&library_key(name))
        {
            let path = safe_join(&folder, needed(artifact, "/path")?)?;
            result.downloads.push(Download::from_json(artifact, path.clone())?);
            if on_classpath.insert(path.clone()) {
                result.classpath.push(path);
            }
        }
        // Minecraft 1.18.2 and older keep their .dll files in extra archives.
        if let Some(classifier) = text(library, "/natives/windows") {
            let classifier = classifier.replace("${arch}", "64");
            let native = library
                .pointer("/downloads/classifiers")
                .and_then(|all| all.get(&classifier));
            if let Some(native) = native {
                let path = safe_join(&folder, needed(native, "/path")?)?;
                result.downloads.push(Download::from_json(native, path.clone())?);
                result.natives.push(path);
            }
        }
    }
    Ok(result)
}

/// Unpacks the .dll files of old Minecraft versions.
fn unpack_natives(archives: &[PathBuf], folder: &Path) -> Result<(), String> {
    std::fs::create_dir_all(folder).map_err(disk_error)?;
    // Minecraft 26 and newer keep these files in separate folders.
    for part in ["java", "jna", "lwjgl", "netty"] {
        std::fs::create_dir_all(folder.join(part)).map_err(disk_error)?;
    }
    for archive in archives {
        let damaged = |e: zip::result::ZipError| {
            format!("The file {} is damaged ({e}).", archive.display())
        };
        let file = std::fs::File::open(archive).map_err(disk_error)?;
        let mut zip = zip::ZipArchive::new(file).map_err(damaged)?;
        for index in 0..zip.len() {
            let mut entry = zip.by_index(index).map_err(damaged)?;
            let Some(name) = entry.enclosed_name() else { continue };
            let is_dll = name.extension().is_some_and(|e| e.eq_ignore_ascii_case("dll"));
            let (true, Some(file_name)) = (is_dll, name.file_name()) else { continue };
            let target = folder.join(file_name);
            if std::fs::metadata(&target).is_ok_and(|m| m.len() == entry.size()) {
                continue;
            }
            let mut content = Vec::new();
            entry.read_to_end(&mut content).map_err(disk_error)?;
            std::fs::write(&target, content).map_err(disk_error)?;
        }
    }
    Ok(())
}

/// Sounds, languages and other resources.
async fn collect_assets(
    client: &Client,
    root: &Path,
    version: &Value,
) -> Result<Vec<Download>, String> {
    let assets = root.join("assets");
    let info = version.get("assetIndex").ok_or("The version file has no asset list.")?;
    let index_path = safe_join(&assets.join("indexes"), &format!("{}.json", needed(info, "/id")?))?;
    let index_file = Download::from_json(info, index_path.clone())?;
    if !index_file.is_done() {
        download_file(client, &index_file).await?;
    }
    let index = read_json(&index_path).await.ok_or("The asset list is damaged.")?;
    let objects = index
        .get("objects")
        .and_then(Value::as_object)
        .ok_or("The asset list is damaged.")?;

    let mut downloads = Vec::with_capacity(objects.len());
    for object in objects.values() {
        let hash = needed(object, "/hash")?;
        if hash.len() != 40 || !hash.chars().all(|c| c.is_ascii_hexdigit()) {
            return Err("The asset list is damaged.".into());
        }
        let relative = format!("{}/{hash}", &hash[..2]);
        downloads.push(Download {
            url: format!("{ASSETS_URL}/{relative}"),
            path: safe_join(&assets.join("objects"), &relative)?,
            sha1: Some(hash.to_string()),
            size: object.get("size").and_then(Value::as_u64),
        });
    }
    Ok(downloads)
}

// ---------------------------------------------------------------------------
// Java
// ---------------------------------------------------------------------------

struct Java {
    program: PathBuf,
    downloads: Vec<Download>,
    /// Written after a complete download: (file, content).
    marker: Option<(PathBuf, String)>,
}

/// Uses the player's own Java if a path is set in Settings.
fn custom_java(path: &str) -> Result<PathBuf, String> {
    let path = PathBuf::from(path);
    let candidates = [
        path.clone(),
        path.join("javaw.exe"),
        path.join("bin").join("javaw.exe"),
    ];
    candidates
        .into_iter()
        .find(|candidate| candidate.is_file())
        .ok_or_else(|| {
            "The Java path in Settings is wrong. Clear the field to use the automatic Java.".into()
        })
}

/// Finds out which Java the version needs and what has to be downloaded.
async fn prepare_java(client: &Client, root: &Path, version: &Value) -> Result<Java, String> {
    let component = text(version, "/javaVersion/component").unwrap_or("jre-legacy");
    let folder = safe_join(&root.join("runtime"), component)?;
    let program = folder.join("bin").join("javaw.exe");
    let marker = folder.join("launcher-complete.txt");
    if marker.is_file() && program.is_file() {
        return Ok(Java { program, downloads: vec![], marker: None });
    }

    let all = fetch_json(client, JAVA_LIST_URL).await?;
    let runtime = all
        .pointer(&format!("/windows-x64/{component}/0"))
        .ok_or("Mojang does not offer a matching Java for this computer.")?;
    let files = fetch_json(client, needed(runtime, "/manifest/url")?).await?;
    let files = files
        .get("files")
        .and_then(Value::as_object)
        .ok_or("The Java file list is damaged.")?;

    let mut downloads = Vec::new();
    for (name, file) in files {
        if text(file, "/type") == Some("file") {
            let raw = file.pointer("/downloads/raw").ok_or("The Java file list is damaged.")?;
            downloads.push(Download::from_json(raw, safe_join(&folder, name)?)?);
        }
    }
    let java_version = text(runtime, "/version/name").unwrap_or("unknown").to_string();
    Ok(Java { program, downloads, marker: Some((marker, java_version)) })
}

// ---------------------------------------------------------------------------
// Start command
// ---------------------------------------------------------------------------

pub struct LaunchOptions {
    pub username: String,
    pub version: String,
    pub fabric: bool,
    pub ram_mb: u32,
    pub java_path: String,
    /// The folder of the build: worlds, mods and options.
    pub folder: PathBuf,
}

#[derive(Debug)]
pub struct LaunchPlan {
    pub program: PathBuf,
    pub arguments: Vec<String>,
    pub folder: PathBuf,
}

/// Collects the arguments that apply to Windows from a version file.
fn read_arguments(json: &Value, pointer: &str) -> Vec<String> {
    let mut result = Vec::new();
    for argument in list(json, pointer) {
        if let Some(plain) = argument.as_str() {
            result.push(plain.to_string());
        } else if rules_allow(argument) {
            match argument.get("value") {
                Some(Value::String(value)) => result.push(value.clone()),
                Some(Value::Array(values)) => {
                    result.extend(values.iter().filter_map(Value::as_str).map(str::to_string));
                }
                _ => {}
            }
        }
    }
    result
}

fn build_arguments(
    root: &Path,
    options: &LaunchOptions,
    version: &Value,
    fabric: Option<&Value>,
    classpath: &[PathBuf],
    log_config: Option<&Path>,
) -> Result<Vec<String>, String> {
    let show = |path: PathBuf| path.to_string_lossy().into_owned();
    let version_folder = root.join("versions").join(&options.version);
    let classpath: Vec<String> = classpath.iter().map(|p| show(p.clone())).collect();
    let values: Vec<(&str, String)> = vec![
        ("auth_player_name", options.username.clone()),
        ("auth_uuid", offline_uuid(&options.username).replace('-', "")),
        ("auth_access_token", "0".into()),
        ("auth_session", "0".into()),
        ("auth_xuid", "0".into()),
        ("clientid", "0".into()),
        ("user_type", "legacy".into()),
        ("user_properties", "{}".into()),
        (
            "version_name",
            fabric.and_then(|f| text(f, "/id")).unwrap_or(&options.version).to_string(),
        ),
        ("version_type", text(version, "/type").unwrap_or("release").to_string()),
        ("game_directory", show(options.folder.clone())),
        ("assets_root", show(root.join("assets"))),
        ("game_assets", show(root.join("assets"))),
        ("assets_index_name", needed(version, "/assetIndex/id")?.to_string()),
        ("natives_directory", show(version_folder.join("natives"))),
        ("library_directory", show(root.join("libraries"))),
        ("launcher_name", "PepeLauncher".into()),
        ("launcher_version", env!("CARGO_PKG_VERSION").into()),
        ("classpath_separator", ";".into()),
        ("classpath", classpath.join(";")),
    ];

    let ram = options.ram_mb.clamp(MIN_RAM_MB, MAX_RAM_MB);
    let mut arguments: Vec<String> = [
        format!("-Xmx{ram}M"),
        "-Xms1024M".into(),
        "-XX:+UnlockExperimentalVMOptions".into(),
        "-XX:+UseG1GC".into(),
        "-XX:G1NewSizePercent=20".into(),
        "-XX:G1ReservePercent=20".into(),
        "-XX:MaxGCPauseMillis=50".into(),
        "-XX:G1HeapRegionSize=32M".into(),
    ]
    .to_vec();

    // Mojang's log settings. They also close the Log4Shell hole in old versions.
    if let (Some(path), Some(argument)) = (log_config, text(version, "/logging/client/argument")) {
        arguments.push(argument.replace("${path}", &path.to_string_lossy()));
    }

    if version.pointer("/arguments/jvm").is_some() {
        arguments.extend(read_arguments(version, "/arguments/jvm"));
    } else {
        // Minecraft 1.12.2 and older do not list these arguments.
        for argument in ["-Djava.library.path=${natives_directory}", "-cp", "${classpath}"] {
            arguments.push(argument.into());
        }
    }
    if let Some(fabric) = fabric {
        arguments.extend(read_arguments(fabric, "/arguments/jvm"));
    }

    arguments.push(needed(fabric.unwrap_or(version), "/mainClass")?.to_string());

    if let Some(old_style) = text(version, "/minecraftArguments") {
        arguments.extend(old_style.split_whitespace().map(str::to_string));
    } else {
        arguments.extend(read_arguments(version, "/arguments/game"));
    }
    if let Some(fabric) = fabric {
        arguments.extend(read_arguments(fabric, "/arguments/game"));
    }

    for argument in &mut arguments {
        for (name, value) in &values {
            let placeholder = format!("${{{name}}}");
            if argument.contains(&placeholder) {
                *argument = argument.replace(&placeholder, value);
            }
        }
    }
    Ok(arguments)
}

/// Downloads everything that is missing and returns the finished start command.
pub async fn prepare(
    client: &Client,
    root: &Path,
    options: &LaunchOptions,
    progress: ProgressFn<'_>,
) -> Result<LaunchPlan, String> {
    check_username(&options.username)?;
    check_version(&options.version)?;

    let version = load_version(client, root, &options.version).await?;
    let fabric = if options.fabric {
        Some(load_fabric(client, root, &options.version).await?)
    } else {
        None
    };
    let java = if options.java_path.is_empty() {
        prepare_java(client, root, &version).await?
    } else {
        Java { program: custom_java(&options.java_path)?, downloads: vec![], marker: None }
    };

    let version_folder = root.join("versions").join(&options.version);
    let game_jar = version_folder.join(format!("{}.jar", options.version));
    let game_info = version
        .pointer("/downloads/client")
        .ok_or("The version file has no game download.")?;

    let mut libraries = collect_libraries(root, &version, fabric.as_ref())?;
    let mut downloads = java.downloads;
    downloads.push(Download::from_json(game_info, game_jar.clone())?);
    downloads.append(&mut libraries.downloads);
    let log_config = match version.pointer("/logging/client/file") {
        Some(file) => {
            let folder = root.join("assets").join("log_configs");
            let path = safe_join(&folder, needed(file, "/id")?)?;
            downloads.push(Download::from_json(file, path.clone())?);
            Some(path)
        }
        None => None,
    };
    downloads.extend(collect_assets(client, root, &version).await?);
    download_all(client, downloads, progress).await?;

    if let Some((marker, java_version)) = java.marker {
        write_file(&marker, java_version.as_bytes()).await?;
    }

    let natives = libraries.natives;
    let natives_folder = version_folder.join("natives");
    tokio::task::spawn_blocking(move || unpack_natives(&natives, &natives_folder))
        .await
        .map_err(|_| "Unpacking the game files failed.")??;

    libraries.classpath.push(game_jar);
    let folder = options.folder.clone();
    tokio::fs::create_dir_all(folder.join("mods")).await.map_err(disk_error)?;
    let arguments = build_arguments(
        root,
        options,
        &version,
        fabric.as_ref(),
        &libraries.classpath,
        log_config.as_deref(),
    )?;
    Ok(LaunchPlan { program: java.program, arguments, folder })
}

// ---------------------------------------------------------------------------
// Logs and crash explanations
// ---------------------------------------------------------------------------

/// Everything the game prints; useful when it crashes before its own log exists.
const OUTPUT_LOG: &str = "launcher-output.log";

/// The last part of a text file (up to `max_bytes`).
fn read_tail(path: &Path, max_bytes: usize) -> String {
    let bytes = std::fs::read(path).unwrap_or_default();
    let start = bytes.len().saturating_sub(max_bytes);
    String::from_utf8_lossy(&bytes[start..]).trim().to_string()
}

fn newer_than(path: &Path, time: SystemTime) -> bool {
    std::fs::metadata(path).and_then(|m| m.modified()).is_ok_and(|m| m >= time)
}

/// Turns typical crash texts into simple advice.
fn explain_crash(log: &str) -> &'static str {
    let has = |part: &str| log.contains(part);
    if has("UnsupportedClassVersionError") || has("Unrecognized option") {
        "The Java from Settings does not fit this Minecraft version. Clear the Java path."
    } else if has("Could not reserve enough space")
        || has("insufficient memory")
        || has("Could not create the Java Virtual Machine")
    {
        "Java could not get enough memory. Lower the RAM slider and try again."
    } else if has("OutOfMemoryError") {
        "Minecraft ran out of memory. Raise the RAM slider a little."
    } else if has("Incompatible mods found") || has("ModResolutionException") {
        "Some mods do not work together or a required mod is missing."
    } else if has("MixinApplyError") || has("Mixin apply") {
        "A mod crashed the game. Remove the mod you added last."
    } else if has("Pixel format not accelerated") || has("GLFW error 65542") {
        "The graphics driver does not support OpenGL. Update your graphics driver."
    } else {
        "Minecraft closed with an error. Ask the AI Assistant to read the log."
    }
}

// ---------------------------------------------------------------------------
// Commands (called from JavaScript)
// ---------------------------------------------------------------------------

/// All releases from 1.16.5 to the newest one, the newest first.
fn read_versions(all: &Value, fabric_games: Option<&Value>) -> Vec<VersionInfo> {
    let releases: Vec<&Value> = list(all, "/versions")
        .iter()
        .filter(|entry| text(entry, "/type") == Some("release"))
        .collect();
    let time = |entry: &Value| text(entry, "/releaseTime").unwrap_or("").to_string();
    let oldest = releases
        .iter()
        .find(|entry| text(entry, "/id") == Some(OLDEST_VERSION))
        .map(|entry| time(entry))
        .unwrap_or_default();
    let fabric: Option<HashSet<&str>> = fabric_games
        .map(|games| list(games, "").iter().filter_map(|game| text(game, "/version")).collect());

    let mut found: Vec<(String, VersionInfo)> = releases
        .into_iter()
        .map(|entry| (time(entry), text(entry, "/id").unwrap_or("")))
        .filter(|(released, id)| *released >= oldest && check_version(id).is_ok())
        .map(|(released, id)| {
            // Without the Fabric list, let the player try it.
            let supports_fabric = fabric.as_ref().is_none_or(|games| games.contains(id));
            (released, VersionInfo { id: id.to_string(), supports_fabric })
        })
        .collect();
    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.into_iter().map(|(_, info)| info).collect()
}

/// Gets the newest version list. Without internet the last saved list is used.
#[tauri::command]
pub async fn get_versions(state: State<'_, AppState>) -> Result<Vec<VersionInfo>, String> {
    let file = state.game_root.join("versions").join("version-list.json");
    let (all, fabric) = tokio::join!(
        fetch_json(&state.client, VERSION_LIST_URL),
        fetch_json(&state.client, FABRIC_GAMES_URL),
    );
    match all {
        Ok(all) => {
            let versions = read_versions(&all, fabric.ok().as_ref());
            if versions.is_empty() {
                return Err("Mojang sent an empty version list. Please try again.".into());
            }
            let saved = serde_json::to_vec(&versions).map_err(|e| e.to_string())?;
            write_file(&file, &saved).await?;
            Ok(versions)
        }
        Err(error) => read_json(&file)
            .await
            .and_then(|saved| serde_json::from_value(saved).ok())
            .ok_or(error),
    }
}

#[tauri::command]
pub fn get_offline_uuid(username: String) -> Result<String, String> {
    check_username(&username)?;
    Ok(offline_uuid(&username))
}

#[tauri::command]
pub fn get_launch_status(state: State<'_, AppState>) -> LaunchStatus {
    state.launch.lock().unwrap_or_else(|e| e.into_inner()).clone()
}

/// The end of the newest game log, for the AI Assistant.
#[tauri::command]
pub fn read_game_log(state: State<'_, AppState>, build_id: String) -> Result<String, String> {
    let build = builds::load(&state.game_root, &build_id)?;
    let folder = builds::folder(&state.game_root, &build_id)?;
    let candidates = [folder.join("logs").join("latest.log"), folder.join(OUTPUT_LOG)];
    candidates
        .iter()
        .max_by_key(|path| std::fs::metadata(path).and_then(|m| m.modified()).ok())
        .map(|path| read_tail(path, 12_000))
        .filter(|log| !log.is_empty())
        .ok_or_else(|| format!("There is no log for \"{}\" yet. Play it first.", build.name))
}

fn set_status(app: &AppHandle, build: &Build, state: &str, message: &str) {
    let status = LaunchStatus {
        state: state.into(),
        message: message.into(),
        build_id: build.id.clone(),
        version: build.version.clone(),
    };
    let shared = app.state::<AppState>();
    *shared.launch.lock().unwrap_or_else(|e| e.into_inner()) = status.clone();
    let _ = app.emit("launch-status", status);
}

/// Starts a build with the nickname and memory from the saved settings.
/// Returns as soon as Minecraft is running.
#[tauri::command]
pub async fn launch_game(
    app: AppHandle,
    state: State<'_, AppState>,
    build_id: String,
) -> Result<(), String> {
    let build = builds::load(&state.game_root, &build_id)?;
    {
        let mut launch = state.launch.lock().unwrap_or_else(|e| e.into_inner());
        if launch.state != "idle" {
            return Err("Minecraft is already starting or running.".into());
        }
        launch.state = "downloading".into();
        launch.build_id = build.id.clone();
    }
    let result = start_game(&app, &state, &build).await;
    if result.is_err() {
        set_status(&app, &build, "idle", "");
    }
    result
}

async fn start_game(app: &AppHandle, state: &AppState, build: &Build) -> Result<(), String> {
    let settings = state.settings();
    let options = LaunchOptions {
        username: settings.username,
        fabric: build.loader == "fabric",
        version: build.version.clone(),
        folder: builds::folder(&state.game_root, &build.id)?,
        ram_mb: settings.ram_mb,
        java_path: settings.java_path,
    };
    let name = &build.name;
    set_status(app, build, "downloading", &format!("Checking {name}..."));

    let window = app.clone();
    let progress = move |step: Progress| {
        let _ = window.emit("launch-progress", step);
    };
    let plan = prepare(&state.client, &state.game_root, &options, &progress).await?;

    set_status(app, build, "launching", &format!("Launching {name}..."));
    let output_path = plan.folder.join(OUTPUT_LOG);
    let output = std::fs::File::create(&output_path).map_err(disk_error)?;
    let errors = output.try_clone().map_err(disk_error)?;
    let started = SystemTime::now();

    let mut command = tokio::process::Command::new(&plan.program);
    command
        .args(&plan.arguments)
        .current_dir(&plan.folder)
        .stdin(Stdio::null())
        .stdout(output)
        .stderr(errors);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // no black console window
    let mut child = command
        .spawn()
        .map_err(|e| format!("Java could not be started: {e}"))?;

    // Wait for the end of the game in the background.
    let (app, build) = (app.clone(), build.clone());
    tauri::async_runtime::spawn(async move {
        let mut early_exit = None;
        tokio::select! {
            result = child.wait() => early_exit = Some(result),
            _ = tokio::time::sleep(Duration::from_secs(8)) => {}
        }
        let result = match early_exit {
            Some(result) => result,
            None => {
                set_status(&app, &build, "playing", &format!("Playing {}", build.name));
                child.wait().await
            }
        };

        let crashed = !result.is_ok_and(|status| status.success());
        let game_log = plan.folder.join("logs").join("latest.log");
        let output = read_tail(&output_path, 12_000);
        let log_tail = if newer_than(&game_log, started) {
            read_tail(&game_log, 12_000)
        } else {
            output.clone()
        };
        let message = if crashed {
            explain_crash(&format!("{output}\n{log_tail}")).to_string()
        } else {
            "Minecraft was closed.".into()
        };
        set_status(&app, &build, "idle", "");
        let _ = app.emit("game-exited", GameExited { crashed, message, log_tail });
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn uuid_matches_minecraft() {
        // Known value: what a server in offline mode gives to "Notch".
        assert_eq!(offline_uuid("Notch"), "b50ad385-829d-3141-a216-7e7d7539ba7f");
    }

    #[test]
    fn names_and_paths_are_checked() {
        assert!(check_username("Steve_123").is_ok());
        for bad in ["ab", "has space", "Ғалым", "a_name_that_is_too_long", "--demo"] {
            assert!(check_username(bad).is_err(), "{bad}");
        }
        assert!(safe_join(Path::new("x"), "a/b.jar").is_ok());
        for bad in ["../a", "a/../../b", "C:/a", "a\\b", "/a", ""] {
            assert!(safe_join(Path::new("x"), bad).is_err(), "{bad}");
        }
        for good in ["1.16.5", "1.21", "26.4.1"] {
            assert!(check_version(good).is_ok(), "{good}");
        }
        for bad in ["", "..", "1..2", "1.21/x", "1.21-pre1", "26"] {
            assert!(check_version(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn rules_are_read_for_windows() {
        let rules = |value| rules_allow(&json!({ "rules": value }));
        assert!(rules_allow(&json!({})));
        assert!(rules(json!([{"action": "allow", "os": {"name": "windows"}}])));
        assert!(!rules(json!([{"action": "allow", "os": {"name": "osx"}}])));
        assert!(!rules(json!([{"action": "allow"}, {"action": "disallow", "os": {"name": "windows"}}])));
        assert!(!rules(json!([{"action": "allow", "os": {"arch": "x86"}}])));
        assert!(!rules(json!([{"action": "allow", "os": {"name": "windows", "versionRange": {"max": "10.0.17134"}}}])));
        assert!(rules(json!([{"action": "allow", "os": {"name": "windows", "versionRange": {"min": "10.0.17134"}}}])));
        assert!(!rules(json!([{"action": "allow", "features": {"is_demo_user": true}}])));
    }
}
