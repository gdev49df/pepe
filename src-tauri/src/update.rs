//! Self-update: the Windows build publishes ExLauncher.exe and version.json to the
//! branch `launcher-files`; a running launcher compares them with itself.

use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};

use crate::{AppState, network_error};

const FILES: &str = "https://raw.githubusercontent.com/gdev49df/ex/launcher-files";
/// Set by GitHub Actions; a build made elsewhere never updates itself.
const BUILT_FROM: Option<&str> = option_env!("GITHUB_SHA");
pub const AFTER_UPDATE: &str = "--updated";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Version {
    pub commit: String,
    sha256: String,
    size: u64,
}

fn is_newer(mine: Option<&str>, latest: &Version) -> bool {
    mine.is_some_and(|mine| !latest.commit.is_empty() && latest.commit != mine)
}

fn matches(bytes: &[u8], version: &Version) -> bool {
    let sum: String = Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect();
    bytes.starts_with(b"MZ") && bytes.len() as u64 == version.size && sum.eq_ignore_ascii_case(&version.sha256)
}

async fn latest(client: &reqwest::Client) -> Result<Version, String> {
    let answer = client.get(format!("{FILES}/version.json")).send().await.and_then(|r| r.error_for_status());
    answer.map_err(|e| network_error(&e))?.json().await.map_err(|e| network_error(&e))
}

/// Puts the new program in the place of the running one. Windows allows renaming a running file.
fn swap(exe: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let (fresh, old) = (exe.with_extension("new"), exe.with_extension("old"));
    std::fs::write(&fresh, bytes)?;
    let _ = std::fs::remove_file(&old);
    std::fs::rename(exe, &old)?;
    std::fs::rename(&fresh, exe).inspect_err(|_| {
        let _ = std::fs::rename(&old, exe);
    })
}

/// The previous program can only be deleted after it has closed.
pub fn clean_up() {
    if let Ok(exe) = std::env::current_exe() {
        let _ = std::fs::remove_file(exe.with_extension("old"));
    }
}

#[tauri::command]
pub async fn check_update(state: State<'_, AppState>) -> Result<Option<String>, String> {
    if BUILT_FROM.is_none() || !cfg!(windows) {
        return Ok(None);
    }
    let version = latest(&state.client).await?;
    Ok(is_newer(BUILT_FROM, &version).then_some(version.commit))
}

fn busy(state: &AppState) -> Result<(), String> {
    if state.launch.lock().unwrap_or_else(|e| e.into_inner()).state != "idle" {
        return Err("Сначала закройте Minecraft.".into());
    }
    if state.room.lock().is_ok_and(|room| room.is_some()) {
        return Err("Сначала выйдите из комнаты.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn install_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    busy(&state)?;
    let version = latest(&state.client).await?;
    if !is_newer(BUILT_FROM, &version) {
        return Ok(());
    }
    let answer = state.client.get(format!("{FILES}/ExLauncher.exe")).send().await.and_then(|r| r.error_for_status());
    let bytes = answer.map_err(|e| network_error(&e))?.bytes().await.map_err(|e| network_error(&e))?;
    if !matches(&bytes, &version) {
        return Err("Обновление скачалось не полностью. Попробуйте позже.".into());
    }
    // The game may have been started while the file was downloading.
    busy(&state)?;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    swap(&exe, &bytes).map_err(|e| format!("Не удалось заменить файл лаунчера: {e}"))?;
    std::process::Command::new(&exe).arg(AFTER_UPDATE).spawn().map_err(|e| format!("Обновлено. Запустите лаунчер заново: {e}"))?;
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn updates_are_checked_before_they_replace_the_program() {
        let bytes = b"MZ new launcher";
        let sha256 = Sha256::digest(bytes).iter().map(|byte| format!("{byte:02x}")).collect();
        let version = Version { commit: "new".into(), sha256, size: bytes.len() as u64 };
        assert!(matches(bytes, &version));
        assert!(!matches(b"MZ other launcher", &version));
        assert!(is_newer(Some("old"), &version));
        assert!(!is_newer(Some("new"), &version) && !is_newer(None, &version));

        let folder = std::env::temp_dir().join(format!("ex-update-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let exe = folder.join("ExLauncher.exe");
        std::fs::write(&exe, "old").unwrap();
        swap(&exe, bytes).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), bytes);
        assert_eq!(std::fs::read_to_string(exe.with_extension("old")).unwrap(), "old");
        std::fs::remove_dir_all(folder).unwrap();
    }
}
