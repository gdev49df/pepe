//! Pepe Launcher - the "brain" of the app.
//!
//! This file stores the settings and connects the buttons in the window
//! (JavaScript) with the Rust code in the other files:
//!   minecraft.rs - downloads and starts the game
//!   modrinth.rs  - searches for and installs mods
//!   groq.rs      - talks to the AI assistant

mod groq;
mod minecraft;
mod modrinth;

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{Manager, State};

/// How the launcher introduces itself to Modrinth and the other services.
const USER_AGENT: &str = concat!(
    "PepeLauncher/",
    env!("CARGO_PKG_VERSION"),
    " (desktop Minecraft launcher)"
);

/// The only websites the window may open in the browser.
const ALLOWED_LINKS: [&str; 4] = [
    "https://console.groq.com/",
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
    pub username: String,
    pub version: String,
    pub loader: String,
    pub ram_mb: u32,
    pub groq_api_key: String,
    pub groq_model: String,
    pub supabase_url: String,
    pub supabase_anon_key: String,
    pub java_path: String,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            username: "Player".into(),
            version: minecraft::SUPPORTED_VERSIONS[0].into(),
            loader: "fabric".into(),
            ram_mb: 4096,
            groq_api_key: String::new(),
            groq_model: groq::DEFAULT_MODEL.into(),
            supabase_url: String::new(),
            supabase_anon_key: String::new(),
            java_path: String::new(),
        }
    }
}

impl Settings {
    /// Removes stray spaces and replaces impossible values with safe ones.
    fn cleaned(mut self) -> Self {
        for text in [
            &mut self.username,
            &mut self.groq_api_key,
            &mut self.groq_model,
            &mut self.supabase_url,
            &mut self.supabase_anon_key,
            &mut self.java_path,
        ] {
            *text = text.trim().to_string();
        }
        self.supabase_url = self.supabase_url.trim_end_matches('/').to_string();
        self.java_path = self.java_path.trim_matches('"').to_string();
        if self.groq_model.is_empty() {
            self.groq_model = groq::DEFAULT_MODEL.into();
        }
        if minecraft::check_version(&self.version).is_err() {
            self.version = minecraft::SUPPORTED_VERSIONS[0].into();
        }
        if self.loader != "vanilla" && self.loader != "fabric" {
            self.loader = "vanilla".into();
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
    let fail = |e: std::io::Error| format!("Could not save the settings: {e}");
    let text = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Could not save the settings: {e}"))?;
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
        "The server took too long to answer. Please try again.".into()
    } else if error.is_connect() {
        "No connection. Check your internet, VPN or firewall and try again.".into()
    } else if let Some(status) = error.status() {
        format!("The server answered with error {}.", status.as_u16())
    } else {
        "The download was interrupted. Please try again.".into()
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
fn open_folder(state: State<'_, AppState>, kind: String, version: String) -> Result<(), String> {
    let folder = match kind.as_str() {
        "root" => state.game_root.clone(),
        "game" => minecraft::instance_dir(&state.game_root, &version)?,
        "mods" | "resourcepacks" => {
            minecraft::instance_dir(&state.game_root, &version)?.join(&kind)
        }
        _ => return Err("Unknown folder.".into()),
    };
    std::fs::create_dir_all(&folder).map_err(|e| format!("Could not create the folder: {e}"))?;
    tauri_plugin_opener::open_path(&folder, None::<&str>)
        .map_err(|e| format!("Could not open the folder: {e}"))
}

/// Opens a trusted website in the normal browser.
#[tauri::command]
fn open_link(url: String) -> Result<(), String> {
    if !ALLOWED_LINKS.iter().any(|allowed| url.starts_with(allowed)) {
        return Err("This link is not on the launcher's list of trusted websites.".into());
    }
    tauri_plugin_opener::open_url(&url, None::<&str>)
        .map_err(|e| format!("Could not open the browser: {e}"))
}

// ---------------------------------------------------------------------------
// Start of the app
// ---------------------------------------------------------------------------

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let app_folder = app.path().data_dir()?.join("PepeLauncher");
            std::fs::create_dir_all(&app_folder)?;
            let game_root = choose_game_root(&app_folder);
            std::fs::create_dir_all(&game_root)?;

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
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            save_settings,
            open_folder,
            open_link,
            minecraft::get_versions,
            minecraft::get_offline_uuid,
            minecraft::get_launch_status,
            minecraft::launch_game,
            minecraft::read_game_log,
            modrinth::search_mods,
            modrinth::install_mod,
            modrinth::remove_mod,
            modrinth::list_installed_mods,
            groq::ask_ai,
        ])
        .run(tauri::generate_context!())
        .expect("Pepe Launcher could not start");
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
            loader: "??".into(),
            groq_model: String::new(),
            supabase_url: "https://abc.supabase.co/ ".into(),
            ..Settings::default()
        }
        .cleaned();
        write_settings(&file, &settings).unwrap();
        write_settings(&file, &settings).unwrap(); // overwriting must work too
        let loaded = load_settings(&file);
        assert_eq!(loaded.username, "Steve");
        assert_eq!(loaded.ram_mb, 8192);
        assert_eq!(loaded.loader, "vanilla");
        assert_eq!(loaded.groq_model, groq::DEFAULT_MODEL);
        assert_eq!(loaded.supabase_url, "https://abc.supabase.co");

        std::fs::write(&file, "{ damaged").unwrap();
        assert_eq!(load_settings(&file).username, "Player");
        std::fs::remove_dir_all(&folder).unwrap();
    }
}
