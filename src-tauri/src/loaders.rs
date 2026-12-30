//! Forge and NeoForge. Both publish an installer (a .jar file) that describes
//! which libraries are needed and which small Java programs ("processors")
//! have to run once to build the patched game. This file does the same work as
//! that installer, without its window.
//!
//! Files: loaders\<forge or neoforge>\<Minecraft version>

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use reqwest::Client;
use serde_json::Value;

use crate::minecraft::{self, Download, Progress, ProgressFn};

pub const LOADERS: [&str; 4] = ["fabric", "forge", "neoforge", "vanilla"];

const FORGE_LIST_URL: &str =
    "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json";
const FORGE_FILES_URL: &str = "https://maven.minecraftforge.net/net/minecraftforge/forge";
const NEOFORGE_LIST_URL: &str =
    "https://maven.neoforged.net/api/maven/versions/releases/net/neoforged/neoforge";
const NEOFORGE_FILES_URL: &str = "https://maven.neoforged.net/releases/net/neoforged/neoforge";

/// An installed version is used for this long before looking for a newer one.
const CHECK_EVERY: Duration = Duration::from_secs(7 * 24 * 3600);
const PROCESSOR_TIMEOUT: Duration = Duration::from_secs(15 * 60);

pub fn title(loader: &str) -> &'static str {
    match loader {
        "fabric" => "Fabric",
        "forge" => "Forge",
        "neoforge" => "NeoForge",
        _ => "Vanilla",
    }
}

// ---------------------------------------------------------------------------
// Which version fits
// ---------------------------------------------------------------------------

/// The lists of all Forge or NeoForge versions.
pub async fn fetch_list(client: &Client, loader: &str) -> Result<Value, String> {
    let url = if loader == "forge" { FORGE_LIST_URL } else { NEOFORGE_LIST_URL };
    minecraft::fetch_json(client, url).await
}

/// NeoForge names: Minecraft 1.21.4 -> "21.4.", 1.21 -> "21.0.", 26.4 -> "26.4.0."
fn neoforge_prefix(version: &str) -> String {
    let mut parts: Vec<&str> = version.split('.').collect();
    let wanted = if parts[0] == "1" {
        parts.remove(0);
        2
    } else {
        3
    };
    while parts.len() < wanted {
        parts.push("0");
    }
    format!("{}.", parts.join("."))
}

/// The best loader version for a Minecraft version, or None if there is none.
pub fn pick_version(loader: &str, list: &Value, version: &str) -> Option<String> {
    if loader == "forge" {
        return ["recommended", "latest"]
            .iter()
            .find_map(|kind| list.pointer(&format!("/promos/{version}-{kind}"))?.as_str())
            .map(str::to_string);
    }
    let prefix = neoforge_prefix(version);
    let number = |name: &str| -> Option<(bool, u32)> {
        let rest = name.strip_prefix(&prefix)?;
        let (digits, beta) = match rest.strip_suffix("-beta") {
            Some(digits) => (digits, true),
            None => (rest, false),
        };
        Some((!beta, digits.parse().ok()?)) // finished versions are better than betas
    };
    list.get("versions")?
        .as_array()?
        .iter()
        .filter_map(Value::as_str)
        .filter_map(|name| Some((number(name)?, name)))
        .max()
        .map(|(_, name)| name.to_string())
}

// ---------------------------------------------------------------------------
// The installer file
// ---------------------------------------------------------------------------

/// Everything known about a Forge or NeoForge version.
pub struct Loader {
    /// version.json: libraries, main class and arguments
    pub version: Value,
    /// install_profile.json: how to build the patched game
    profile: Value,
    folder: PathBuf,
    installer: PathBuf,
    name: String,
    ready: bool,
    title: &'static str,
}

fn read_installed(folder: &Path, title: &'static str) -> Option<Loader> {
    let name = std::fs::read_to_string(folder.join("ready.txt")).ok()?;
    let read = |file: &str| -> Option<Value> {
        serde_json::from_slice(&std::fs::read(folder.join(file)).ok()?).ok()
    };
    Some(Loader {
        version: read("version.json")?,
        profile: read("install_profile.json")?,
        installer: folder.join(format!("installer-{name}.jar")),
        folder: folder.to_path_buf(),
        name,
        ready: true,
        title,
    })
}

/// Both servers keep the SHA-1 of every file next to it.
async fn published_sha1(client: &Client, url: &str) -> Option<String> {
    let response = client.get(format!("{url}.sha1")).send().await.ok()?;
    let hash = response.error_for_status().ok()?.text().await.ok()?.trim().to_string();
    (hash.len() == 40 && hash.chars().all(|c| c.is_ascii_hexdigit())).then_some(hash)
}

/// Finds the loader on the disk or downloads its installer.
pub async fn load(
    client: &Client,
    root: &Path,
    loader: &str,
    version: &str,
) -> Result<Loader, String> {
    let title = title(loader);
    let folder = root.join("loaders").join(loader).join(version);
    let ready_file = folder.join("ready.txt");
    let installed = read_installed(&folder, title);
    let age = std::fs::metadata(&ready_file).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
    if age.is_some_and(|age| age < CHECK_EVERY)
        && let Some(installed) = installed
    {
        return Ok(installed);
    }

    let name = match fetch_list(client, loader).await {
        Ok(list) => pick_version(loader, &list, version)
            .ok_or_else(|| format!("Для Minecraft {version} пока нет {title}."))?,
        Err(error) => return installed.ok_or(error), // no internet: use what is there
    };
    if let Some(installed) = installed
        && installed.name == name
    {
        minecraft::write_file(&ready_file, name.as_bytes()).await?; // looked for updates today
        return Ok(installed);
    }

    let url = if loader == "forge" {
        format!("{FORGE_FILES_URL}/{version}-{name}/forge-{version}-{name}-installer.jar")
    } else {
        format!("{NEOFORGE_FILES_URL}/{name}/neoforge-{name}-installer.jar")
    };
    let installer = folder.join(format!("installer-{name}.jar"));
    if !installer.is_file() {
        let sha1 = published_sha1(client, &url).await;
        let item = Download { url, path: installer.clone(), sha1, size: None };
        minecraft::download_file(client, &item).await?;
    }

    let (archive, target, libraries) = (installer.clone(), folder.clone(), root.join("libraries"));
    let unpacked =
        tokio::task::spawn_blocking(move || unpack_installer(&archive, &target, &libraries))
            .await
            .map_err(|e| e.to_string())?;
    let (profile, version) = match unpacked {
        Ok(files) => files,
        Err(error) => {
            let _ = std::fs::remove_file(&installer); // download it again next time
            return Err(error);
        }
    };
    Ok(Loader { version, profile, folder, installer, name, ready: false, title })
}

/// Takes the descriptions, the patch data and the enclosed libraries out of
/// the installer. Returns (install_profile.json, version.json).
fn unpack_installer(
    archive: &Path,
    folder: &Path,
    libraries: &Path,
) -> Result<(Value, Value), String> {
    let damaged = || "Файл установщика повреждён. Попробуйте ещё раз.".to_string();
    let file = std::fs::File::open(archive).map_err(minecraft::disk_error)?;
    let mut zip = zip::ZipArchive::new(file).map_err(|_| damaged())?;
    let _ = std::fs::remove_file(folder.join("ready.txt")); // from here on it is incomplete
    let _ = std::fs::remove_dir_all(folder.join("data"));

    for index in 0..zip.len() {
        let mut entry = zip.by_index(index).map_err(|_| damaged())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().map_err(|_| damaged())?.to_string();
        let target = if let Some(library) = name.strip_prefix("maven/") {
            minecraft::safe_join(libraries, library)?
        } else if name.starts_with("data/") || name == "install_profile.json" || name == "version.json" {
            minecraft::safe_join(folder, &name)?
        } else {
            continue;
        };
        let mut content = Vec::new();
        entry.read_to_end(&mut content).map_err(|_| damaged())?;
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(minecraft::disk_error)?;
        }
        std::fs::write(&target, content).map_err(minecraft::disk_error)?;
    }

    let read = |name: &str| -> Result<Value, String> {
        let bytes = std::fs::read(folder.join(name)).map_err(|_| damaged())?;
        serde_json::from_slice(&bytes).map_err(|_| damaged())
    };
    Ok((read("install_profile.json")?, read("version.json")?))
}

// ---------------------------------------------------------------------------
// Building the patched game
// ---------------------------------------------------------------------------

impl Loader {
    /// Libraries that are needed only while the game is being patched.
    pub fn install_downloads(&self, root: &Path) -> Result<Vec<Download>, String> {
        if self.ready {
            return Ok(vec![]);
        }
        let mut downloads = Vec::new();
        for library in minecraft::list(&self.profile, "/libraries") {
            let Some(artifact) = library.pointer("/downloads/artifact") else { continue };
            if minecraft::text(artifact, "/url").is_none_or(str::is_empty) {
                continue; // comes with the installer or is built by it
            }
            let path = minecraft::needed(artifact, "/path")?;
            let path = minecraft::safe_join(&root.join("libraries"), path)?;
            downloads.push(Download::from_json(artifact, path)?);
        }
        Ok(downloads)
    }

    /// Values for the placeholders in the arguments of the processors.
    fn variables(
        &self,
        root: &Path,
        version: &str,
        game_jar: &Path,
    ) -> Result<HashMap<String, String>, String> {
        let show = |path: &Path| path.to_string_lossy().into_owned();
        let mut values = HashMap::from([
            ("SIDE".to_string(), "client".to_string()),
            ("ROOT".into(), show(root)),
            ("INSTALLER".into(), show(&self.installer)),
            ("LIBRARY_DIR".into(), show(&root.join("libraries"))),
            ("MINECRAFT_JAR".into(), show(game_jar)),
            ("MINECRAFT_VERSION".into(), version.to_string()),
        ]);
        let data = self.profile.get("data").and_then(Value::as_object);
        for (key, value) in data.into_iter().flatten() {
            let value = minecraft::needed(value, "/client")?;
            let value = if value.starts_with('[') {
                show(&library_path(root, value)?)
            } else if let Some(literal) = value.strip_prefix('\'') {
                literal.trim_end_matches('\'').to_string()
            } else {
                show(&minecraft::safe_join(&self.folder, value.trim_start_matches('/'))?)
            };
            values.insert(key.clone(), value);
        }
        Ok(values)
    }

    /// Makes the next start install everything again.
    pub fn forget(&self) {
        let _ = std::fs::remove_file(self.folder.join("ready.txt"));
    }

    /// Runs the processors once. `java` is the Java of this Minecraft version.
    pub async fn finish_install(
        &self,
        root: &Path,
        version: &str,
        game_jar: &Path,
        java: &Path,
        progress: ProgressFn<'_>,
    ) -> Result<(), String> {
        if self.ready {
            return Ok(());
        }
        let values = self.variables(root, version, game_jar)?;
        let for_client = |processor: &&Value| {
            let sides = minecraft::list(processor, "/sides");
            sides.is_empty() || sides.iter().any(|side| side.as_str() == Some("client"))
        };
        let processors: Vec<&Value> =
            minecraft::list(&self.profile, "/processors").iter().filter(for_client).collect();
        for (index, processor) in processors.iter().enumerate() {
            progress(Progress {
                percent: index as f64 * 100.0 / processors.len() as f64,
                file: format!("Настраиваю {}: шаг {} из {}", self.title, index + 1, processors.len()),
                downloaded_bytes: 0,
                total_bytes: 0,
            });
            self.run_processor(root, processor, &values, java).await?;
        }
        minecraft::write_file(&self.folder.join("ready.txt"), self.name.as_bytes()).await?;
        let _ = tokio::fs::remove_file(&self.installer).await;
        Ok(())
    }

    async fn run_processor(
        &self,
        root: &Path,
        processor: &Value,
        values: &HashMap<String, String>,
        java: &Path,
    ) -> Result<(), String> {
        let failed = || format!("Не удалось настроить {}. Попробуйте ещё раз.", self.title);
        let jar = library_path(root, minecraft::needed(processor, "/jar")?)?;
        let mut classpath = vec![jar.clone()];
        for library in minecraft::list(processor, "/classpath") {
            classpath.push(library_path(root, library.as_str().ok_or_else(failed)?)?);
        }
        let classpath: Vec<String> =
            classpath.iter().map(|path| path.to_string_lossy().into_owned()).collect();
        let mut arguments =
            vec!["-cp".to_string(), classpath.join(minecraft::PATH_SEPARATOR), main_class(&jar)?];
        for argument in minecraft::list(processor, "/args") {
            arguments.push(fill(root, argument.as_str().ok_or_else(failed)?, values)?);
        }

        let log_path = self.folder.join("install.log");
        let log = std::fs::File::create(&log_path).map_err(minecraft::disk_error)?;
        let errors = log.try_clone().map_err(minecraft::disk_error)?;
        let mut command = tokio::process::Command::new(java);
        command
            .args(&arguments)
            .current_dir(&self.folder)
            .stdin(Stdio::null())
            .stdout(log)
            .stderr(errors)
            .kill_on_drop(true);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // no black console window
        let mut child =
            command.spawn().map_err(|e| format!("Не удалось запустить Java: {e}"))?;
        let status = tokio::time::timeout(PROCESSOR_TIMEOUT, child.wait()).await;
        if !matches!(status, Ok(Ok(status)) if status.success()) {
            return Err(failed());
        }

        // Some steps say which SHA-1 their result must have.
        let outputs = processor.get("outputs").and_then(Value::as_object);
        for (file, expected) in outputs.into_iter().flatten() {
            let file = PathBuf::from(fill(root, file, values)?);
            let expected = fill(root, expected.as_str().ok_or_else(failed)?, values)?;
            let content = tokio::fs::read(&file).await.map_err(|_| failed())?;
            let hash = sha1_smol::Sha1::from(&content).digest().to_string();
            if !hash.eq_ignore_ascii_case(expected.trim_matches('\'')) {
                let _ = tokio::fs::remove_file(&file).await;
                return Err(failed());
            }
        }
        Ok(())
    }
}

/// "[group:name:version:classifier@ext]" -> the file in the libraries folder
fn library_path(root: &Path, name: &str) -> Result<PathBuf, String> {
    let name = name.trim_start_matches('[').trim_end_matches(']');
    minecraft::safe_join(&root.join("libraries"), &minecraft::maven_path(name)?)
}

/// Fills in one argument of a processor.
fn fill(root: &Path, argument: &str, values: &HashMap<String, String>) -> Result<String, String> {
    if argument.starts_with('[') && argument.ends_with(']') {
        return Ok(library_path(root, argument)?.to_string_lossy().into_owned());
    }
    let mut result = argument.to_string();
    for (key, value) in values {
        result = result.replace(&format!("{{{key}}}"), value);
    }
    Ok(result)
}

/// Reads which class of a .jar file has to be started.
fn main_class(jar: &Path) -> Result<String, String> {
    let read = || -> Option<String> {
        let mut zip = zip::ZipArchive::new(std::fs::File::open(jar).ok()?).ok()?;
        let mut manifest = String::new();
        zip.by_name("META-INF/MANIFEST.MF").ok()?.read_to_string(&mut manifest).ok()?;
        // Long lines are continued on the next line after a space.
        let manifest = manifest.replace("\r\n", "\n").replace("\n ", "");
        let line = manifest.lines().find_map(|line| line.strip_prefix("Main-Class:"))?;
        Some(line.trim().to_string())
    };
    read().ok_or_else(|| "Файл установщика повреждён. Попробуйте ещё раз.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_right_version_is_chosen() {
        let forge = json!({ "promos": { "1.21.4-latest": "54.1.3", "1.21.4-recommended": "54.1.0", "26.4-latest": "67.0.8" }});
        assert_eq!(pick_version("forge", &forge, "1.21.4").unwrap(), "54.1.0");
        assert_eq!(pick_version("forge", &forge, "26.4").unwrap(), "67.0.8");
        assert!(pick_version("forge", &forge, "1.21.2").is_none());

        let neo = json!({ "versions": ["21.0.9", "21.0.10", "21.4.9", "21.4.100-beta", "21.4.101-beta+pr", "21.11.3-beta", "21.1.5",
            "26.1.0.3", "26.1.2.7-beta", "26.1.2.10-beta", "0.25w14craftmine.3-beta"] });
        let pick = |version| pick_version("neoforge", &neo, version);
        assert_eq!(pick("1.21").unwrap(), "21.0.10");
        assert_eq!(pick("1.21.4").unwrap(), "21.4.9");
        assert_eq!(pick("1.21.11").unwrap(), "21.11.3-beta");
        assert_eq!(pick("26.1").unwrap(), "26.1.0.3");
        assert_eq!(pick("26.1.2").unwrap(), "26.1.2.10-beta");
        assert!(pick("1.16.5").is_none());
    }
}
