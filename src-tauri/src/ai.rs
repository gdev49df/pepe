//! The AI assistant: sends the chat to the Exclusive Launcher worker on Cloudflare.
//! The Groq API key is stored only in that worker (see the "worker" folder).

use serde::{Deserialize, Serialize};
use serde_json::json;
use tauri::State;

use crate::builds::{self, Build};
use crate::{AppState, network_error};

const AI_URL: &str = "https://pepe-ai.wsmp.workers.dev/chat";

/// Only the newest messages are sent.
const MAX_MESSAGES: usize = 12;
/// Very long messages (usually crash logs) are shortened to this many letters.
const MAX_CHARS: usize = 10_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    /// "user" or "assistant"
    pub role: String,
    pub content: String,
}

/// Something the AI wants to do in the launcher. The player has to confirm it.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Action {
    /// "create_build", "add_mods" or "remove_mods"
    pub kind: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub version: String,
    #[serde(default)]
    pub loader: String,
    #[serde(default)]
    pub mods: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct Reply {
    pub text: String,
    pub action: Option<Action>,
}

#[derive(Deserialize)]
struct Answer {
    reply: Option<String>,
    action: Option<Action>,
    error: Option<String>,
}

/// Keeps the beginning and the end of a long text and cuts out the middle.
fn shorten(text: &str) -> String {
    let length = text.chars().count();
    if length <= MAX_CHARS {
        return text.to_string();
    }
    let half = MAX_CHARS / 2 - 50;
    let start: String = text.chars().take(half).collect();
    let end: String = text.chars().skip(length - half).collect();
    format!("{start}\n[... middle part removed ...]\n{end}")
}

fn build_request(
    ram_mb: u32,
    build: Option<&Build>,
    messages: &[ChatMessage],
    versions: &[String],
    installed: &[String],
) -> serde_json::Value {
    let useful: Vec<&ChatMessage> = messages
        .iter()
        .filter(|m| m.role == "user" || m.role == "assistant")
        .filter(|m| !m.content.trim().is_empty())
        .collect();
    let first = useful.len().saturating_sub(MAX_MESSAGES);
    let chat: Vec<_> = useful[first..]
        .iter()
        .map(|m| json!({ "role": m.role, "content": shorten(&m.content) }))
        .collect();
    json!({
        "messages": chat,
        "setup": {
            "version": build.map(|b| &b.version),
            "loader": build.map(|b| &b.loader),
            "ramMb": ram_mb,
            "versions": versions,
            "installed": installed,
        },
    })
}

fn explain_error(code: &str) -> &'static str {
    match code {
        "too_many_requests" => "Слишком много вопросов подряд. Подождите минуту.",
        "ai_busy" => "ИИ занят: сейчас спрашивает много игроков. Попробуйте через минуту.",
        "too_long" => "Сообщение слишком длинное для ИИ. Отправьте часть покороче.",
        "no_key" => "ИИ ещё не настроен: в воркере нет GROQ_API_KEY.",
        _ => "ИИ сейчас недоступен. Попробуйте позже.",
    }
}

/// Sends the visible chat and returns the AI's answer: Markdown text and
/// maybe a proposal, for example a new build with a list of mods.
#[tauri::command]
pub async fn ask_ai(
    state: State<'_, AppState>,
    messages: Vec<ChatMessage>,
    versions: Vec<String>,
    installed: Vec<String>,
) -> Result<Reply, String> {
    if !messages.iter().any(|m| m.role == "user" && !m.content.trim().is_empty()) {
        return Err("Сначала напишите сообщение.".into());
    }
    let settings = state.settings();
    let build = builds::load(&state.game_root, &settings.build_id).ok();
    let response = state
        .client
        .post(AI_URL)
        .json(&build_request(settings.ram_mb, build.as_ref(), &messages, &versions, &installed))
        .send()
        .await
        .map_err(|e| network_error(&e))?;

    let answer: Answer = response.json().await.map_err(|_| explain_error(""))?;
    let text = answer.reply.unwrap_or_default().trim().to_string();
    if text.is_empty() && answer.action.is_none() {
        return Err(explain_error(answer.error.as_deref().unwrap_or("")).into());
    }
    Ok(Reply { text, action: answer.action })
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

        let body = build_request(4096, None, &messages, &["1.21.4".into()], &[]);
        let chat = body["messages"].as_array().unwrap();
        assert_eq!(chat.len(), MAX_MESSAGES);
        assert!(chat.iter().all(|m| m["role"] != "system"));
        let last = chat.last().unwrap()["content"].as_str().unwrap();
        assert!(last.chars().count() <= MAX_CHARS);
        assert_eq!(body["setup"]["ramMb"], 4096);
    }
}
