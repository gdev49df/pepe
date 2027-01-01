//! The market: asks our server for prices and purchases, and opens the payment page.

use crate::AppState;
use serde_json::{json, Value};
use tauri::State;

const SERVER: &str = "https://pepe-ai.wsmp.workers.dev/shop";

async fn answer_of(request: reqwest::RequestBuilder) -> Result<Value, String> {
    let offline = || "Маркет сейчас недоступен. Проверьте интернет.".to_string();
    let response = request.send().await.map_err(|_| offline())?;
    let ok = response.status().is_success();
    let body: Value = response.json().await.map_err(|_| offline())?;
    if ok {
        Ok(body)
    } else {
        Err(body["error"].as_str().map_or_else(offline, String::from))
    }
}

#[tauri::command]
pub async fn shop_catalog(state: State<'_, AppState>) -> Result<Value, String> {
    answer_of(state.client.get(format!("{SERVER}/catalog"))).await
}

#[tauri::command]
pub async fn shop_owned(state: State<'_, AppState>, token: String) -> Result<Value, String> {
    answer_of(state.client.get(format!("{SERVER}/owned")).bearer_auth(token)).await
}

/// Makes an order and opens our payment page in the browser.
#[tauri::command]
pub async fn shop_buy(state: State<'_, AppState>, token: String, item: String) -> Result<(), String> {
    let request = state.client.post(format!("{SERVER}/order")).bearer_auth(token);
    let order = answer_of(request.json(&json!({ "item": item }))).await?;
    let url = order["url"].as_str().unwrap_or_default();
    if !url.starts_with(&format!("{SERVER}/pay/")) {
        return Err("Маркет прислал неверный адрес.".into());
    }
    tauri_plugin_opener::open_url(url, None::<&str>)
        .map_err(|e| format!("Не удалось открыть браузер: {e}"))
}
