//! ExLauncher - the "brain" of the app.
//!
//! This file stores the settings and connects the buttons in the window
//! (JavaScript) with the Rust code in the other files:
//!   builds.rs    - separate game folders with their own version and mods
//!   loaders.rs   - installs Forge and NeoForge
//!   minecraft.rs - downloads and starts the game
//!   modrinth.rs  - searches for and installs mods
//!   ai.rs        - talks to the AI assistant

mod ai;
mod builds;
mod loaders;
mod minecraft;
mod modrinth;
mod rooms;
mod tools;

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use base64::Engine;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

/// How the launcher introduces itself to Modrinth and the other services.
const USER_AGENT: &str = concat!(
    "ExLauncher/",
    env!("CARGO_PKG_VERSION"),
    " (desktop Minecraft launcher)"
);

/// The only websites the window may open in the browser.
const ALLOWED_LINKS: [&str; 3] = [
    "https://supabase.com/",
    "https://modrinth.com/",
    "https://www.minecraft.net/",
];

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

/// Everything the launcher remembers between starts (settings.json).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// The nickname of the active account.
    pub username: String,
    /// All offline nicknames, shown in the Accounts tab.
    pub accounts: Vec<String>,
    /// The build selected in the Play tab.
    pub build_id: String,
    pub ram_mb: u32,
    pub supabase_url: String,
    pub supabase_anon_key: String,
    pub java_path: String,
    /// The memory is chosen by the launcher before every start.
    pub auto_ram: bool,
    /// New builds get the controls and sounds of the last played one.
    pub sync_options: bool,
    /// Friends see the server and the room of the player.
    pub share_activity: bool,
    /// An own folder for backups, for example inside OneDrive.
    pub backup_dir: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            username: "Player".into(),
            accounts: vec!["Player".into()],
            build_id: String::new(),
            ram_mb: 4096,
            supabase_url: String::new(),
            supabase_anon_key: String::new(),
            java_path: String::new(),
            auto_ram: true,
            sync_options: true,
            share_activity: true,
            backup_dir: String::new(),
        }
    }
}

impl Settings {
    /// Removes stray spaces and replaces impossible values with safe ones.
    fn cleaned(mut self) -> Self {
        for text in [
            &mut self.username,
            &mut self.supabase_url,
            &mut self.supabase_anon_key,
            &mut self.java_path,
            &mut self.backup_dir,
        ] {
            *text = text.trim().to_string();
        }
        self.supabase_url = self.supabase_url.trim_end_matches('/').to_string();
        self.java_path = self.java_path.trim_matches('"').to_string();
        self.backup_dir = self.backup_dir.trim_matches('"').to_string();
        let mut seen = HashSet::new();
        self.accounts.retain(|name| {
            minecraft::check_username(name).is_ok() && seen.insert(name.to_lowercase())
        });
        if !self.accounts.contains(&self.username) {
            if minecraft::check_username(&self.username).is_ok() && !seen.contains(&self.username.to_lowercase()) {
                self.accounts.push(self.username.clone());
            } else {
                self.username = self.accounts.first().cloned().unwrap_or_else(|| "Player".into());
            }
        }
        if self.accounts.is_empty() {
            self.accounts.push(self.username.clone());
        }
        self.ram_mb = self.ram_mb.clamp(minecraft::MIN_RAM_MB, minecraft::MAX_RAM_MB);
        self
    }
}

fn load_settings(file: &Path) -> Settings {
    let Ok(text) = std::fs::read_to_string(file) else {
        return Settings::default(); // first start: no file yet
    };
    match serde_json::from_str::<Settings>(&text) {
        Ok(settings) => settings.cleaned(),
        Err(_) => {
            // Damaged file: keep a copy and start with fresh settings.
            let _ = std::fs::rename(file, file.with_extension("broken.json"));
            Settings::default()
        }
    }
}

fn write_settings(file: &Path, settings: &Settings) -> Result<(), String> {
    let fail = |e: std::io::Error| format!("Не удалось сохранить настройки: {e}");
    let text = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Не удалось сохранить настройки: {e}"))?;
    let temporary = file.with_extension("tmp");
    std::fs::write(&temporary, text).map_err(fail)?;
    std::fs::rename(&temporary, file).map_err(fail)
}

// ---------------------------------------------------------------------------
// Shared state
// ---------------------------------------------------------------------------

/// Data that all commands share while the app is running.
pub struct AppState {
    pub client: reqwest::Client,
    pub game_root: PathBuf,
    pub launch: Mutex<minecraft::LaunchStatus>,
    /// Makes sure that only one mod installation touches the files at a time.
    pub mod_lock: tokio::sync::Mutex<()>,
    /// The room that is open or joined right now.
    pub room: Mutex<Option<rooms::Tunnel>>,
    settings_file: PathBuf,
    settings: Mutex<Settings>,
}

impl AppState {
    pub fn settings(&self) -> Settings {
        self.settings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }
}

/// Picks the folder for the game files.
///
/// Older Java versions cannot always read paths with letters such as "Ғ" or
/// "ң". If the Windows user name contains them, the game goes to
/// C:\PepeLauncher instead of the AppData folder.
fn choose_game_root(app_folder: &Path) -> PathBuf {
    if cfg!(windows) && !app_folder.to_string_lossy().is_ascii() {
        let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
        return PathBuf::from(format!("{drive}\\PepeLauncher"));
    }
    app_folder.to_path_buf()
}

/// Turns a technical network error into a sentence a player understands.
pub fn network_error(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "Сервер долго не отвечает. Попробуйте ещё раз.".into()
    } else if error.is_connect() {
        "Нет соединения. Проверьте интернет, VPN или брандмауэр.".into()
    } else if let Some(status) = error.status() {
        format!("Сервер ответил ошибкой {}.", status.as_u16())
    } else {
        "Загрузка прервалась. Попробуйте ещё раз.".into()
    }
}

// ---------------------------------------------------------------------------
// General commands (called from JavaScript)
// ---------------------------------------------------------------------------

#[tauri::command]
fn get_settings(state: State<'_, AppState>) -> Settings {
    state.settings()
}

/// Saves the settings and returns them in their cleaned-up form.
#[tauri::command]
fn save_settings(state: State<'_, AppState>, settings: Settings) -> Result<Settings, String> {
    let settings = settings.cleaned();
    let mut current = state.settings.lock().unwrap_or_else(|e| e.into_inner());
    write_settings(&state.settings_file, &settings)?;
    *current = settings.clone();
    Ok(settings)
}

/// Opens one of the launcher folders in Windows Explorer.
/// kind: "root", "game", "mods" or "resourcepacks".
#[tauri::command]
fn open_folder(state: State<'_, AppState>, kind: String, build_id: String) -> Result<(), String> {
    let folder = match kind.as_str() {
        "root" => state.game_root.clone(),
        "backups" => state.game_root.join("backups"),
        "game" => builds::folder(&state.game_root, &build_id)?,
        "mods" | "resourcepacks" => builds::folder(&state.game_root, &build_id)?.join(&kind),
        _ => return Err("Неизвестная папка.".into()),
    };
    std::fs::create_dir_all(&folder).map_err(|e| format!("Не удалось создать папку: {e}"))?;
    tauri_plugin_opener::open_path(&folder, None::<&str>)
        .map_err(|e| format!("Не удалось открыть папку: {e}"))
}

/// Opens a trusted website in the normal browser.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !ALLOWED_LINKS.iter().any(|allowed| url.starts_with(allowed)) {
        return Err("Этой ссылки нет в списке доверенных сайтов.".into());
    }
    tauri_plugin_opener::open_url(&url, None::<&str>)
        .map_err(|e| format!("Не удалось открыть браузер: {e}"))
}

/// The standard Minecraft skin for the 3D character, as a data URL.
/// It is loaded once and then kept on the disk.
#[tauri::command]
async fn get_steve_skin(state: State<'_, AppState>) -> Result<String, String> {
    const URL: &str = "https://mc-heads.net/skin/MHF_Steve";
    let is_png = |bytes: &[u8]| bytes.starts_with(b"\x89PNG") && bytes.len() < 100_000;
    let file = state.game_root.join("cache").join("steve.png");
    let bytes = match tokio::fs::read(&file).await {
        Ok(bytes) if is_png(&bytes) => bytes,
        _ => {
            let answer = state.client.get(URL).send().await.and_then(|r| r.error_for_status());
            let bytes = answer.map_err(|e| network_error(&e))?.bytes().await;
            let bytes = bytes.map_err(|e| network_error(&e))?.to_vec();
            if !is_png(&bytes) {
                return Err("Сервер скинов прислал не картинку.".into());
            }
            minecraft::write_file(&file, &bytes).await?;
            bytes
        }
    };
    let text = base64::engine::general_purpose::STANDARD.encode(bytes);
    Ok(format!("data:image/png;base64,{text}"))
}

// ---------------------------------------------------------------------------
// Start of the app
// ---------------------------------------------------------------------------

const INTERFACE_SCALE: f64 = 0.85;

/// The small start window stays at least this long, so that it does not only flash.
const SPLASH_TIME: Duration = Duration::from_millis(1800);

/// Closes the start window and shows the launcher. Safe to call twice.
fn open_main_window(app: &tauri::AppHandle) {
    let Some(splash) = app.get_webview_window("splash") else { return };
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
    let _ = splash.close();
}

/// Called by the main window when everything on it is ready.
#[tauri::command]
async fn splash_done(app: tauri::AppHandle, started: State<'_, Started>) -> Result<(), ()> {
    tokio::time::sleep(SPLASH_TIME.saturating_sub(started.0.elapsed())).await;
    open_main_window(&app);
    Ok(())
}

struct Started(std::time::Instant);

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            app.manage(Started(std::time::Instant::now()));
            // The whole interface is drawn a little smaller than its styles say.
            if let Some(main) = app.get_webview_window("main") {
                let _ = main.set_zoom(INTERFACE_SCALE);
            }
            // If the page fails to load, the launcher must still appear.
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(10));
                open_main_window(&handle);
            });
            // The old folder name stays, so that nobody loses builds and worlds.
            let app_folder = app.path().data_dir()?.join("PepeLauncher");
            std::fs::create_dir_all(&app_folder)?;
            let game_root = choose_game_root(&app_folder);
            std::fs::create_dir_all(&game_root)?;
            builds::move_old_instances(&game_root);

            let client = reqwest::Client::builder()
                .user_agent(USER_AGENT)
                .connect_timeout(Duration::from_secs(20))
                .read_timeout(Duration::from_secs(60))
                .build()?;

            let settings_file = app_folder.join("settings.json");
            app.manage(AppState {
                client,
                game_root,
                launch: Mutex::new(minecraft::LaunchStatus::default()),
                mod_lock: tokio::sync::Mutex::new(()),
                settings: Mutex::new(load_settings(&settings_file)),
                settings_file,
                room: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            splash_done,
            get_settings,
            save_settings,
            open_folder,
            open_link,
            get_steve_skin,
            builds::list_builds,
            builds::create_build,
            builds::rename_build,
            builds::delete_build,
            minecraft::get_versions,
            minecraft::get_offline_uuid,
            minecraft::get_launch_status,
            minecraft::launch_game,
            minecraft::read_game_log,
            modrinth::search_mods,
            modrinth::install_mod,
            modrinth::remove_mod,
            modrinth::list_installed_mods,
            ai::ask_ai,
            minecraft::repair_build,
            tools::list_backups,
            tools::create_backup,
            tools::restore_backup,
            tools::apply_shared_options,
            tools::boost_state,
            tools::set_boost,
            tools::setup_voice_chat,
            tools::get_stats,
            tools::save_card,
            tools::memory_info,
            tools::list_mod_files,
            tools::toggle_mod,
            tools::duplicate_build,
            tools::analyze_crash,
            tools::install_missing,
            rooms::room_manifest,
            rooms::plan_room_sync,
            rooms::sync_room,
            rooms::create_room,
            rooms::find_room,
            rooms::join_room,
            rooms::leave_room,
        ])
        .run(tauri::generate_context!())
        .expect("ExLauncher could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_survive_saving_and_damage() {
        let folder = std::env::temp_dir().join(format!("pepe-settings-{}", std::process::id()));
        std::fs::create_dir_all(&folder).unwrap();
        let file = folder.join("settings.json");
        assert_eq!(load_settings(&file).username, "Player");

        let settings = Settings {
            username: " Steve ".into(),
            ram_mb: 99_999,
            supabase_url: "https://abc.supabase.co/ ".into(),
            ..Settings::default()
        }
        .cleaned();
        write_settings(&file, &settings).unwrap();
        write_settings(&file, &settings).unwrap(); // overwriting must work too
        let loaded = load_settings(&file);
        assert_eq!(loaded.username, "Steve");
        assert_eq!(loaded.accounts, ["Player", "Steve"]);
        let broken = Settings { username: "?".into(), accounts: vec!["a b".into()], ..Settings::default() };
        assert_eq!(broken.cleaned().accounts, ["Player"]);
        let double = Settings { username: "steve".into(), accounts: vec!["Steve".into(), "STEVE".into()], ..Settings::default() };
        assert_eq!(double.cleaned().username, "Steve");
        assert_eq!(loaded.ram_mb, 8192);
        assert_eq!(loaded.supabase_url, "https://abc.supabase.co");

        std::fs::write(&file, "{ damaged").unwrap();
        assert_eq!(load_settings(&file).username, "Player");
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
