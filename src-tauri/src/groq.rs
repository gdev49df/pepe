//! The AI assistant: sends the chat to Groq and returns the answer.

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;

use crate::builds::{self, Build};
use crate::{AppState, Settings, network_error};

const GROQ_URL: &str = "https://api.groq.com/openai/v1/chat/completions";

/// Groq switched off "llama-3.3-70b-versatile" in August 2026 and recommends
/// this model instead. It can be changed later in the launcher settings.
pub const DEFAULT_MODEL: &str = "openai/gpt-oss-120b";

/// Only the newest messages are sent, which keeps the free limit happy.
const MAX_MESSAGES: usize = 16;
/// Very long messages (usually crash logs) are shortened to this many letters.
const MAX_CHARS: usize = 12_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    /// "user" or "assistant"
    pub role: String,
    pub content: String,
}

#[derive(Deserialize)]
struct GroqAnswer {
    choices: Vec<GroqChoice>,
}

#[derive(Deserialize)]
struct GroqChoice {
    message: GroqMessage,
}

#[derive(Deserialize)]
struct GroqMessage {
    content: Option<String>,
}

#[derive(Deserialize)]
struct GroqError {
    error: GroqErrorDetails,
}

#[derive(Deserialize)]
struct GroqErrorDetails {
    #[serde(default)]
    message: String,
}

fn system_prompt(settings: &Settings, build: Option<&Build>) -> String {
    let setup = build.map_or("no build selected yet".into(), |build| {
        format!("Minecraft {}, mod loader: {}", build.version, build.loader)
    });
    format!(
        "You are the AI assistant inside Pepe Launcher, a Minecraft: Java Edition launcher. \
You are a friendly and knowledgeable Minecraft expert. You help with crafting recipes, \
redstone, game mechanics, mod compatibility, crash log analysis and FPS optimization.\n\
\n\
Rules:\n\
- Always answer in the language the player writes in.\n\
- Be short and practical. Give numbered steps when the player has to do something.\n\
- Format with Markdown: **bold**, bullet points and ``` code blocks. Do not use tables.\n\
- Show crafting recipes as a 3x3 grid in a code block.\n\
- For crash logs: name the most likely cause first, then the fix, and quote the line that proves it.\n\
- Recipes, commands and mods differ between versions. Say which version you mean, \
and say so honestly when you are not sure. Never invent mods, commands or recipes.\n\
\n\
The player's current setup: {setup}, memory: {} MB. \
This launcher supports Fabric mods from Modrinth; Forge mods do not work in it.",
        settings.ram_mb
    )
}

/// Keeps the beginning and the end of a long text and cuts out the middle.
fn shorten(text: &str) -> String {
    let length = text.chars().count();
    if length <= MAX_CHARS {
        return text.to_string();
    }
    let half = MAX_CHARS / 2;
    let start: String = text.chars().take(half).collect();
    let end: String = text.chars().skip(length - half).collect();
    format!("{start}\n[... middle part removed ...]\n{end}")
}

fn build_request(
    settings: &Settings,
    build: Option<&Build>,
    messages: &[ChatMessage],
) -> serde_json::Value {
    let mut chat = vec![json!({ "role": "system", "content": system_prompt(settings, build) })];
    let useful: Vec<&ChatMessage> = messages
        .iter()
        .filter(|m| m.role == "user" || m.role == "assistant")
        .filter(|m| !m.content.trim().is_empty())
        .collect();
    let first = useful.len().saturating_sub(MAX_MESSAGES);
    for message in &useful[first..] {
        chat.push(json!({ "role": message.role, "content": shorten(&message.content) }));
    }

    let mut body = json!({
        "model": settings.groq_model,
        "messages": chat,
        "temperature": 0.5,
        "max_completion_tokens": 4096,
    });
    // These models "think" before they answer. "low" keeps the chat fast.
    if settings.groq_model.starts_with("openai/gpt-oss") {
        body["reasoning_effort"] = json!("low");
    }
    body
}

fn explain_error(status: u16, details: &str, model: &str) -> String {
    match status {
        401 | 403 => "Groq did not accept the request. Check the API key in Settings; \
if the key is correct, Groq may be blocked in your region or by your VPN."
            .into(),
        404 => format!("Groq has no model named \"{model}\". Choose another one in Settings."),
        413 => "This message is too long for the free Groq limit. Send a shorter part.".into(),
        429 => "The free Groq limit is used up for now. Wait a minute and try again.".into(),
        500..=599 => "Groq has a problem on its side. Please try again in a minute.".into(),
        _ if details.is_empty() => format!("Groq answered with error {status}."),
        _ => format!("Groq answered with error {status}: {details}"),
    }
}

/// Sends the whole visible chat and returns the AI's answer as Markdown text.
#[tauri::command]
pub async fn ask_ai(
    state: State<'_, AppState>,
    messages: Vec<ChatMessage>,
) -> Result<String, String> {
    let settings = state.settings();
    if settings.groq_api_key.is_empty() {
        return Err("Add your free Groq API key in Settings first.".into());
    }
    if !messages.iter().any(|m| m.role == "user" && !m.content.trim().is_empty()) {
        return Err("Write a message first.".into());
    }

    let build = builds::load(&state.game_root, &settings.build_id).ok();
    let response = state
        .client
        .post(GROQ_URL)
        .bearer_auth(&settings.groq_api_key)
        .json(&build_request(&settings, build.as_ref(), &messages))
        .send()
        .await
        .map_err(|e| network_error(&e))?;

    let status = response.status();
    let text = response.text().await.map_err(|e| network_error(&e))?;
    if !status.is_success() {
        let details = serde_json::from_str::<GroqError>(&text)
            .map(|e| e.error.message)
            .unwrap_or_default();
        return Err(explain_error(status.as_u16(), &details, &settings.groq_model));
    }

    let answer: GroqAnswer =
        serde_json::from_str(&text).map_err(|_| "Groq sent an answer the launcher cannot read.")?;
    answer
        .choices
        .into_iter()
        .next()
        .and_then(|choice| choice.message.content)
        .map(|content| content.trim().to_string())
        .filter(|content| !content.is_empty())
        .ok_or_else(|| "The AI sent an empty answer. Please ask again.".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_is_limited_and_safe() {
        let mut messages = vec![ChatMessage { role: "system".into(), content: "hack".into() }];
        for i in 0..40 {
            let role = if i % 2 == 0 { "user" } else { "assistant" };
            messages.push(ChatMessage { role: role.into(), content: format!("message {i}") });
        }
        messages.push(ChatMessage { role: "user".into(), content: "ж".repeat(50_000) });

        let body = build_request(&Settings::default(), None, &messages);
        let chat = body["messages"].as_array().unwrap();
        assert_eq!(chat.len(), MAX_MESSAGES + 1);
        assert_eq!(chat.iter().filter(|m| m["role"] == "system").count(), 1);
        let last = chat.last().unwrap()["content"].as_str().unwrap();
        assert!(last.chars().count() < MAX_CHARS + 100);
        assert_eq!(body["reasoning_effort"], "low");
    }
}
