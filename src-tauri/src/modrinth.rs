//! Mod Workshop: searches Modrinth and installs mods with one click.
//!
//! Fabric, Forge and NeoForge builds get mods. Vanilla Minecraft cannot load mods,
//! so Vanilla builds get resource packs instead.

use std::collections::{BTreeMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};

use reqwest::{Client, StatusCode};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;

use crate::builds;
use crate::minecraft::{self, Download};
use crate::{AppState, network_error};

pub const API: &str = "https://api.modrinth.com/v2";
pub const FILE_SERVER: &str = "https://cdn.modrinth.com/";
const PAGE_SIZE: u32 = 20;
/// Remembers which file belongs to which Modrinth project.
const LIST_FILE: &str = "installed-content.json";

/// What can be installed for a mod loader.
struct Kind {
    project_type: &'static str,
    loader: &'static str,
    folder: &'static str,
    extension: &'static str,
}

fn kind_for(loader: &str) -> Result<Kind, String> {
    match loader {
        "fabric" | "forge" | "neoforge" => Ok(Kind {
            project_type: "mod",
            loader: match loader {
                "forge" => "forge",
                "neoforge" => "neoforge",
                _ => "fabric",
            },
            folder: "mods",
            extension: ".jar",
        }),
        "vanilla" => Ok(Kind {
            project_type: "resourcepack",
            loader: "minecraft",
            folder: "resourcepacks",
            extension: ".zip",
        }),
        _ => Err("Неизвестный загрузчик модов.".into()),
    }
}

// ---------------------------------------------------------------------------
// Data from Modrinth
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct ApiSearch {
    hits: Vec<ApiHit>,
    total_hits: u32,
}

#[derive(Deserialize)]
struct ApiHit {
    project_id: String,
    slug: Option<String>,
    title: String,
    author: String,
    description: String,
    downloads: u64,
    #[serde(default)]
    follows: u64,
    icon_url: Option<String>,
}

#[derive(Deserialize)]
struct ApiProject {
    title: String,
}

#[derive(Debug, Clone, Deserialize)]
struct ApiVersion {
    project_id: String,
    version_number: String,
    version_type: String,
    files: Vec<ApiFile>,
    #[serde(default)]
    dependencies: Vec<ApiDependency>,
}

#[derive(Debug, Clone, Deserialize)]
struct ApiFile {
    url: String,
    filename: String,
    primary: bool,
    size: u64,
    hashes: ApiHashes,
}

#[derive(Debug, Clone, Deserialize)]
struct ApiHashes {
    sha1: String,
}

#[derive(Debug, Clone, Deserialize)]
struct ApiDependency {
    project_id: Option<String>,
    version_id: Option<String>,
    dependency_type: String,
}

// ---------------------------------------------------------------------------
// Data for the window
// ---------------------------------------------------------------------------

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModCard {
    project_id: String,
    title: String,
    author: String,
    description: String,
    downloads: u64,
    follows: u64,
    icon_url: Option<String>,
    page_url: String,
    installed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchPage {
    mods: Vec<ModCard>,
    total: u32,
    page: u32,
    has_more: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledMod {
    project_id: String,
    title: String,
    version_number: String,
    file_name: String,
    /// "mods" or "resourcepacks"
    folder: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    /// Names of everything that was installed, including required extra mods.
    installed: Vec<String>,
    /// Required mods that have no fitting file for this Minecraft version.
    missing: Vec<String>,
}

type InstalledList = BTreeMap<String, InstalledMod>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async fn get_json<T: DeserializeOwned>(
    client: &Client,
    path: &str,
    query: &[(&str, String)],
) -> Result<T, String> {
    let response = client
        .get(format!("{API}{path}"))
        .query(query)
        .send()
        .await
        .map_err(|e| network_error(&e))?;
    match response.status() {
        StatusCode::TOO_MANY_REQUESTS => {
            return Err("Слишком много запросов к Modrinth. Подождите минуту.".into());
        }
        StatusCode::NOT_FOUND => return Err("Этого проекта больше нет на Modrinth.".into()),
        _ => {}
    }
    let response = response.error_for_status().map_err(|e| network_error(&e))?;
    response
        .json()
        .await
        .map_err(|_| "Modrinth прислал непонятный ответ.".into())
}

pub fn check_id(id: &str) -> Result<(), String> {
    if !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric()) {
        Ok(())
    } else {
        Err("Это не проект Modrinth.".into())
    }
}

/// Makes sure that a file name cannot point to another folder.
pub fn check_file_name(name: &str, extension: &str) -> Result<(), String> {
    let bad = name.starts_with('.')
        || name.contains(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        || name.chars().any(char::is_control)
        || !name.to_lowercase().ends_with(extension);
    if bad { Err(format!("Недопустимое имя файла: {name}")) } else { Ok(()) }
}

/// Reads the list and forgets files the player deleted by hand.
fn read_list(instance: &Path) -> InstalledList {
    let mut installed: InstalledList = std::fs::read(instance.join(LIST_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    // A switched off mod (.jar.disabled) is still installed.
    installed.retain(|_, item| {
        installed_path(instance, item).is_ok_and(|path| path.is_file() || disabled(&path).is_file())
    });
    installed
}

fn disabled(path: &Path) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(".disabled");
    PathBuf::from(name)
}

/// Installs a mod by its short name. Returns the new project ids and names.
pub async fn install_by_slug(
    client: &Client,
    instance: &Path,
    build: &builds::Build,
    slug: &str,
) -> Result<(Vec<String>, Vec<String>), String> {
    if slug.is_empty() || slug.len() > 64 || !slug.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("Это не проект Modrinth.".into());
    }
    let project: serde_json::Value = get_json(client, &format!("/project/{slug}"), &[]).await?;
    let id = project["id"].as_str().ok_or("Modrinth прислал непонятный ответ.")?;
    let before = read_list(instance);
    if before.contains_key(id) {
        return Ok((vec![], vec![]));
    }
    let result = install(client, instance, id, &build.version, &build.loader).await?;
    let added = read_list(instance).into_keys().filter(|key| !before.contains_key(key)).collect();
    Ok((added, result.installed))
}

/// Removes an installed mod and returns its name.
pub fn uninstall(instance: &Path, project_id: &str) -> Result<Option<String>, String> {
    let mut installed = read_list(instance);
    let Some(item) = installed.remove(project_id) else { return Ok(None) };
    let path = installed_path(instance, &item)?;
    delete_file(&path)?;
    delete_file(&disabled(&path))?;
    write_list(instance, &installed)?;
    Ok(Some(item.title))
}

fn write_list(instance: &Path, installed: &InstalledList) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(installed).map_err(|e| e.to_string())?;
    std::fs::write(instance.join(LIST_FILE), bytes)
        .map_err(|e| format!("Не удалось сохранить список модов: {e}"))
}

fn installed_path(instance: &Path, item: &InstalledMod) -> Result<PathBuf, String> {
    let extension = match item.folder.as_str() {
        "mods" => ".jar",
        "resourcepacks" => ".zip",
        _ => return Err("Список установленных модов повреждён.".into()),
    };
    check_file_name(&item.file_name, extension)?;
    Ok(instance.join(&item.folder).join(&item.file_name))
}

fn delete_file(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err("Файл занят. Закройте Minecraft и попробуйте снова.".into())
        }
        _ => Ok(()),
    }
}

/// The newest finished release; a beta only if there is no release.
fn best_version(versions: Vec<ApiVersion>, extension: &str) -> Option<(ApiVersion, ApiFile)> {
    let usable = |version: &ApiVersion| {
        let fits = |file: &&ApiFile| check_file_name(&file.filename, extension).is_ok();
        version
            .files
            .iter()
            .filter(fits)
            .find(|file| file.primary)
            .or_else(|| version.files.iter().find(fits))
            .cloned()
    };
    let mut candidates: Vec<(ApiVersion, ApiFile)> = versions
        .into_iter()
        .filter_map(|version| usable(&version).map(|file| (version, file)))
        .collect();
    let index = candidates
        .iter()
        .position(|(version, _)| version.version_type == "release")
        .unwrap_or(0);
    (index < candidates.len()).then(|| candidates.swap_remove(index))
}

async fn project_title(client: &Client, id: &str) -> String {
    get_json::<ApiProject>(client, &format!("/project/{id}"), &[])
        .await
        .map(|project| project.title)
        .unwrap_or_else(|_| id.to_string())
}

// ---------------------------------------------------------------------------
// Commands (called from JavaScript)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn search_mods(
    state: State<'_, AppState>,
    query: String,
    sort: String,
    category: String,
    build_id: String,
    page: u32,
) -> Result<SearchPage, String> {
    let build = builds::load(&state.game_root, &build_id)?;
    let instance = builds::folder(&state.game_root, &build_id)?;
    let kind = kind_for(&build.loader)?;
    let mut facets = vec![
        vec![format!("project_type:{}", kind.project_type)],
        vec![format!("versions:{}", build.version)],
    ];
    if kind.project_type == "mod" {
        facets.push(vec![format!("categories:{}", kind.loader)]);
        // Mods that only work on servers are useless in a launcher.
        facets.push(vec!["client_side:required".into(), "client_side:optional".into()]);
    }
    if !category.is_empty() {
        if !category.chars().all(|c| c.is_ascii_lowercase() || c == '-') {
            return Err("Неизвестная категория.".into());
        }
        facets.push(vec![format!("categories:{category}")]);
    }
    let query = query.trim().to_string();
    let order = match sort.as_str() {
        "follows" | "newest" | "updated" => sort,
        // "Popular" while browsing, the best match while searching.
        _ if query.is_empty() => "downloads".into(),
        _ => "relevance".into(),
    };
    let offset = page.min(500) * PAGE_SIZE;

    let result: ApiSearch = get_json(
        &state.client,
        "/search",
        &[
            ("query", query),
            ("facets", json!(facets).to_string()),
            ("index", order),
            ("offset", offset.to_string()),
            ("limit", PAGE_SIZE.to_string()),
        ],
    )
    .await?;

    let installed = read_list(&instance);
    let mods = result
        .hits
        .into_iter()
        .map(|hit| ModCard {
            installed: installed.contains_key(&hit.project_id),
            page_url: format!(
                "https://modrinth.com/{}/{}",
                kind.project_type,
                hit.slug.as_ref().unwrap_or(&hit.project_id)
            ),
            project_id: hit.project_id,
            title: hit.title,
            author: hit.author,
            description: hit.description,
            downloads: hit.downloads,
            follows: hit.follows,
            icon_url: hit.icon_url.filter(|url| url.starts_with("https://")),
        })
        .collect();
    Ok(SearchPage {
        mods,
        total: result.total_hits,
        page,
        has_more: offset + PAGE_SIZE < result.total_hits,
    })
}

/// Installs a mod together with all mods it requires.
#[tauri::command]
pub async fn install_mod(
    state: State<'_, AppState>,
    project_id: String,
    build_id: String,
) -> Result<InstallResult, String> {
    let _one_at_a_time = state.mod_lock.lock().await;
    let build = builds::load(&state.game_root, &build_id)?;
    let instance = builds::folder(&state.game_root, &build_id)?;
    crate::tools::auto_backup(&state, &build_id, "mods").await?;
    install(&state.client, &instance, &project_id, &build.version, &build.loader).await
}

async fn install(
    client: &Client,
    instance: &Path,
    project_id: &str,
    version: &str,
    loader: &str,
) -> Result<InstallResult, String> {
    check_id(project_id)?;
    let kind = kind_for(loader)?;
    let mut installed = read_list(instance);

    // First find everything that is needed, then download it.
    let mut plan = Vec::new();
    let mut missing = Vec::new();
    let mut seen = HashSet::from([project_id.to_string()]);
    let mut queue = VecDeque::from([project_id.to_string()]);
    while let Some(id) = queue.pop_front() {
        let is_main = id == project_id;
        let versions: Vec<ApiVersion> = get_json(
            client,
            &format!("/project/{id}/version"),
            &[
                ("loaders", json!([kind.loader]).to_string()),
                ("game_versions", json!([version]).to_string()),
            ],
        )
        .await?;
        let title = project_title(client, &id).await;
        let Some((found, file)) = best_version(versions, kind.extension) else {
            if is_main {
                return Err(format!("У {title} нет файла для Minecraft {version}."));
            }
            missing.push(title);
            continue;
        };
        for dependency in &found.dependencies {
            if dependency.dependency_type != "required" {
                continue;
            }
            let needed = match (&dependency.project_id, &dependency.version_id) {
                (Some(id), _) => id.clone(),
                (None, Some(version_id)) => {
                    check_id(version_id)?;
                    get_json::<ApiVersion>(client, &format!("/version/{version_id}"), &[])
                        .await?
                        .project_id
                }
                (None, None) => continue,
            };
            check_id(&needed)?;
            if !installed.contains_key(&needed) && seen.insert(needed.clone()) {
                queue.push_back(needed);
            }
        }
        plan.push((id, title, found, file));
    }

    let folder = instance.join(kind.folder);
    std::fs::create_dir_all(&folder).map_err(|e| format!("Не удалось создать папку: {e}"))?;
    let mut names = Vec::new();
    // Required mods come last in the plan, so install in reverse order.
    for (id, title, found, file) in plan.into_iter().rev() {
        if !file.url.starts_with(FILE_SERVER) {
            return Err(format!("{title} хранится не на сервере Modrinth."));
        }
        let path = folder.join(&file.filename);
        minecraft::download_file(
            client,
            &Download {
                url: file.url,
                path: path.clone(),
                sha1: Some(file.hashes.sha1),
                size: Some(file.size),
            },
        )
        .await?;

        // Remove the older file of the same mod after a successful download.
        if let Some(old) = installed.get(&id) {
            let old_path = installed_path(instance, old)?;
            if old_path != path {
                delete_file(&old_path)?;
            }
        }
        installed.insert(
            id.clone(),
            InstalledMod {
                project_id: id,
                title: title.clone(),
                version_number: found.version_number,
                file_name: file.filename,
                folder: kind.folder.into(),
            },
        );
        write_list(instance, &installed)?;
        names.push(title);
    }
    names.reverse();
    Ok(InstallResult { installed: names, missing })
}

#[tauri::command]
pub async fn remove_mod(
    state: State<'_, AppState>,
    project_id: String,
    build_id: String,
) -> Result<(), String> {
    let _one_at_a_time = state.mod_lock.lock().await;
    let instance = builds::folder(&state.game_root, &build_id)?;
    crate::tools::auto_backup(&state, &build_id, "mods").await?;
    uninstall(&instance, &project_id)?.ok_or("Этот мод не установлен.")?;
    Ok(())
}

#[tauri::command]
pub fn list_installed_mods(
    state: State<'_, AppState>,
    build_id: String,
) -> Result<Vec<InstalledMod>, String> {
    let instance = builds::folder(&state.game_root, &build_id)?;
    Ok(read_list(&instance).into_values().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_names_are_checked() {
        assert!(check_file_name("sodium-fabric-0.6.13+mc1.21.4.jar", ".jar").is_ok());
        for bad in ["../evil.jar", "a\\b.jar", "C:x.jar", "run.exe", ".jar"] {
            assert!(check_file_name(bad, ".jar").is_err(), "{bad}");
        }
    }

    #[test]
    fn a_release_is_better_than_a_newer_beta() {
        let version = |id: &str, kind: &str, file: &str| -> ApiVersion {
            serde_json::from_value(json!({
                "project_id": "p", "version_number": id, "version_type": kind,
                "files": [{"url": "u", "filename": file, "primary": true, "size": 1,
                           "hashes": {"sha1": "x"}}]
            }))
            .unwrap()
        };
        let all = vec![version("3", "beta", "a.jar"), version("2", "release", "b.jar")];
        assert_eq!(best_version(all, ".jar").unwrap().0.version_number, "2");
        let only_beta = vec![version("3", "beta", "a.jar")];
        assert_eq!(best_version(only_beta, ".jar").unwrap().0.version_number, "3");
        assert!(best_version(vec![version("1", "release", "a.zip")], ".jar").is_none());
        assert!(best_version(vec![], ".jar").is_none());
    }
}
