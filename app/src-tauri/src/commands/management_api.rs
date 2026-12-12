use std::time::Duration;

use reqwest::Client;
use serde_json::Value;
use tauri::Manager;

use crate::state::TunnelRegistry;

const DEFAULT_ITEM_CATALOG_URL: &str =
    "https://github.com/maurerk1993/dune-dedicated-server-manager/releases/latest/download/item-catalog.json";

pub fn ensure_client(app: &tauri::AppHandle) -> Client {
    if let Some(client) = app.try_state::<Client>() {
        return client.inner().clone();
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .expect("reqwest client builds");
    app.manage(client.clone());
    client
}

fn tunnel_local_port(registry: &TunnelRegistry, tunnel_id: &str) -> Result<u16, String> {
    let tunnels = registry
        .tunnels
        .lock()
        .map_err(|_| "tunnel registry unavailable".to_string())?;
    let tunnel = tunnels
        .get(tunnel_id.trim())
        .ok_or_else(|| format!("no active tunnel id={tunnel_id}"))?;
    Ok(tunnel.status.local_port)
}

async fn get_json(client: &Client, port: u16, path: &str) -> Result<Value, String> {
    let url = format!("http://127.0.0.1:{port}{path}");
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|err| format!("GET {path}: {err}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!("GET {path} -> {status}: {body_text}"));
    }
    resp.json::<Value>()
        .await
        .map_err(|err| format!("decoding {path}: {err}"))
}

async fn post_json(client: &Client, port: u16, path: &str, body: &Value) -> Result<Value, String> {
    let url = format!("http://127.0.0.1:{port}{path}");
    let resp = client
        .post(&url)
        .json(body)
        .send()
        .await
        .map_err(|err| format!("POST {path}: {err}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!("POST {path} -> {status}: {body_text}"));
    }
    resp.json::<Value>()
        .await
        .map_err(|err| format!("decoding {path}: {err}"))
}

#[tauri::command]
pub async fn ms_health(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(&client, port, "/api/health").await
}

#[tauri::command]
pub async fn ms_list_runs(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    limit: Option<u32>,
    task: Option<String>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let mut path = String::from("/api/runs");
    let mut sep = '?';
    if let Some(l) = limit {
        path.push(sep);
        path.push_str(&format!("limit={l}"));
        sep = '&';
    }
    if let Some(t) = task {
        path.push(sep);
        path.push_str(&format!("task={t}"));
    }
    get_json(&client, port, &path).await
}

#[tauri::command]
pub async fn ms_list_logs(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    limit: Option<u32>,
    run_id: Option<i64>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let mut path = String::from("/api/logs");
    let mut sep = '?';
    if let Some(l) = limit {
        path.push(sep);
        path.push_str(&format!("limit={l}"));
        sep = '&';
    }
    if let Some(r) = run_id {
        path.push(sep);
        path.push_str(&format!("runId={r}"));
    }
    get_json(&client, port, &path).await
}

#[tauri::command]
pub async fn ms_trigger_run(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    task: String,
    options: Option<Value>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let mut body = serde_json::Map::new();
    body.insert("task".to_string(), Value::String(task));
    if let Some(opts) = options {
        body.insert("options".to_string(), opts);
    }
    post_json(&client, port, "/api/runs/trigger", &Value::Object(body)).await
}

#[tauri::command]
pub async fn ms_list_commands(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(&client, port, "/api/admin/commands").await
}

#[tauri::command]
pub async fn ms_search_items(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    q: Option<String>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(
        &client,
        port,
        &search_path("/api/admin/items", q.as_deref(), limit),
    )
    .await
}

#[tauri::command]
pub async fn ms_search_vehicles(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    q: Option<String>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(
        &client,
        port,
        &search_path("/api/admin/vehicles", q.as_deref(), limit),
    )
    .await
}

#[tauri::command]
pub async fn ms_search_skill_modules(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    q: Option<String>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(
        &client,
        port,
        &search_path("/api/admin/skill-modules", q.as_deref(), limit),
    )
    .await
}

#[tauri::command]
pub async fn ms_search_journey_nodes(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    q: Option<String>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(
        &client,
        port,
        &search_path("/api/admin/journey-nodes", q.as_deref(), limit),
    )
    .await
}

#[tauri::command]
pub async fn ms_search_xp_event_tags(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    q: Option<String>,
    limit: Option<u32>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(
        &client,
        port,
        &search_path("/api/admin/xp-event-tags", q.as_deref(), limit),
    )
    .await
}

#[tauri::command]
pub async fn ms_search_players(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    q: Option<String>,
    limit: Option<u32>,
    roster: Option<bool>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let mut path = search_path("/api/admin/players", q.as_deref(), limit);
    if roster == Some(true) {
        path.push(if path.contains('?') { '&' } else { '?' });
        path.push_str("roster=true");
    }
    let mut data = get_json(&client, port, &path).await?;
    if roster == Some(true) {
        if let Some(rows) = data.as_array_mut() {
            for row in rows {
                label_map(&mut row["session"]);
            }
        }
    }
    Ok(data)
}

fn label_map(record: &mut Value) {
    if let Some(map) = record.get_mut("map") {
        if let Some(raw) = map.as_str().filter(|s| !s.is_empty()) {
            *map = Value::String(super::status_naming::friendly_map_name(raw, ""));
        }
    }
}

#[tauri::command]
pub async fn ms_player_maps(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    character_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let mut data = post_json(
        &ensure_client(&app),
        port,
        "/api/admin/player-maps",
        &serde_json::json!({"characterId": character_id}),
    )
    .await?;
    if let Some(rows) = data.as_array_mut() {
        for row in rows {
            label_map(row);
        }
    }
    Ok(data)
}

#[tauri::command]
pub async fn ms_cluster(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(&client, port, "/api/admin/cluster").await
}

#[tauri::command]
pub async fn ms_player_location(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    fls_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let path = format!("/api/admin/player-location?flsId={}", urlencoding(&fls_id));
    get_json(&client, port, &path).await
}

#[tauri::command]
pub async fn ms_specialization(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    fls_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let path = format!("/api/admin/specialization?flsId={}", urlencoding(&fls_id));
    get_json(&client, port, &path).await
}

// A currency grant must stay on the selected local tunnel. Never redirect,
// route through a system proxy, or resend a request after a transport error.
fn house_scrip_client() -> Result<Client, String> {
    Client::builder()
        .timeout(Duration::from_secs(20))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .map_err(|_| "Could not open the House Scrip connection.".to_owned())
}

fn nonnegative_decimal(value: &str) -> bool {
    value
        .parse::<i64>()
        .is_ok_and(|parsed| parsed >= 0 && parsed.to_string() == value)
}

fn house_scrip_port(registry: &TunnelRegistry, tunnel_id: &str) -> Result<u16, String> {
    let tunnels = registry
        .tunnels
        .lock()
        .map_err(|_| "Tunnel registry unavailable.".to_owned())?;
    tunnels
        .get(tunnel_id.trim())
        .filter(|tunnel| tunnel.status.service == "managementApi")
        .map(|tunnel| tunnel.status.local_port)
        .ok_or_else(|| "Open the selected server's management service tunnel first.".into())
}

#[tauri::command]
pub async fn ms_house_scrip(
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    character_id: String,
) -> Result<Value, String> {
    if !nonnegative_decimal(&character_id) || character_id == "0" {
        return Err("An exact character selection is required.".into());
    }
    let port = house_scrip_port(&registry, &tunnel_id)?;
    let client = house_scrip_client()?;
    get_json(
        &client,
        port,
        &format!("/api/admin/house-scrip?characterId={character_id}"),
    )
    .await
}

#[derive(serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HouseScripGrantRequest {
    character_id: String,
    controller_id: String,
    expected_balance: String,
    amount: i64,
    confirm: String,
}

#[tauri::command]
pub async fn ms_grant_house_scrip(
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    request: HouseScripGrantRequest,
) -> Result<Value, String> {
    if !nonnegative_decimal(&request.character_id)
        || request.character_id == "0"
        || !nonnegative_decimal(&request.controller_id)
        || request.controller_id == "0"
        || !nonnegative_decimal(&request.expected_balance)
        || !(1..=1_000_000).contains(&request.amount)
        || request.confirm != "GRANT HOUSE SCRIP"
    {
        return Err(
            "Invalid House Scrip grant; review the character, balance and confirmation.".into(),
        );
    }
    let port = house_scrip_port(&registry, &tunnel_id)?;
    let client = house_scrip_client()?;
    post_json(
        &client,
        port,
        "/api/admin/house-scrip/grant",
        &serde_json::json!(request),
    )
    .await
}

#[tauri::command]
pub async fn ms_set_specialization_level(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    fls_id: String,
    track_type: String,
    level: i32,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    post_json(
        &client,
        port,
        "/api/admin/specialization/level",
        &serde_json::json!({
            "flsId": fls_id,
            "trackType": track_type,
            "level": level,
        }),
    )
    .await
}

#[tauri::command]
pub async fn ms_grant_quality_item(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    fls_id: String,
    item_id: String,
    quantity: i64,
    quality: i64,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    post_json(
        &client,
        port,
        "/api/admin/items/grant-quality",
        &serde_json::json!({
            "flsId": fls_id,
            "itemId": item_id,
            "quantity": quantity,
            "quality": quality,
        }),
    )
    .await
}

#[tauri::command]
pub async fn ms_item_catalog_status(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(&client, port, "/api/admin/item-catalog/status").await
}

#[tauri::command]
pub async fn ms_item_catalog_check(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    source_url: Option<String>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let requested_url = source_url
        .as_deref()
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .unwrap_or(DEFAULT_ITEM_CATALOG_URL);
    let resp = client
        .get(requested_url)
        .send()
        .await
        .map_err(|err| format!("GET item catalog: {err}"))?;
    let final_url = resp.url().to_string();
    if !resp.status().is_success() {
        let status = resp.status();
        let body_text = resp.text().await.unwrap_or_default();
        return Err(format!("GET item catalog -> {status}: {body_text}"));
    }
    let catalog = resp
        .json::<Value>()
        .await
        .map_err(|err| format!("decoding item catalog: {err}"))?;
    let diff = post_json(
        &client,
        port,
        "/api/admin/item-catalog/diff",
        &serde_json::json!({
            "catalog": catalog.clone(),
            "sourceUrl": final_url.clone(),
            "sourceVersion": null,
        }),
    )
    .await?;
    Ok(serde_json::json!({
        "diff": diff,
        "catalog": catalog,
        "sourceUrl": final_url,
        "sourceVersion": null,
    }))
}

#[tauri::command]
pub async fn ms_item_catalog_apply(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    catalog: Value,
    source_url: Option<String>,
    source_version: Option<String>,
    confirm_removals: bool,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    post_json(
        &client,
        port,
        "/api/admin/item-catalog/apply",
        &serde_json::json!({
            "catalog": catalog,
            "sourceUrl": source_url,
            "sourceVersion": source_version,
            "confirmRemovals": confirm_removals,
        }),
    )
    .await
}

#[tauri::command]
pub async fn ms_item_catalog_revert(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    post_json(
        &client,
        port,
        "/api/admin/item-catalog/revert",
        &serde_json::json!({}),
    )
    .await
}

#[tauri::command]
pub async fn ms_item_catalog_export(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(&client, port, "/api/admin/item-catalog/export").await
}

#[tauri::command]
pub async fn write_item_catalog_export(path: String, contents: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("export path must not be empty".to_string());
    }
    std::fs::write(trimmed, contents).map_err(|err| format!("writing item catalog export: {err}"))
}

#[tauri::command]
pub async fn ms_get_config(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(&client, port, "/api/config").await
}

#[tauri::command]
pub async fn ms_set_config(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    config: Value,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    post_json(&client, port, "/api/config", &config).await
}

#[tauri::command]
pub async fn ms_list_timezones(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    get_json(&client, port, "/api/timezones").await
}

#[tauri::command]
pub async fn ms_history(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    limit: Option<u32>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let path = match limit {
        Some(l) => format!("/api/admin/history?limit={l}"),
        None => String::from("/api/admin/history"),
    };
    get_json(&client, port, &path).await
}

#[tauri::command]
pub async fn ms_welcome_grants(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    limit: Option<u32>,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    let path = match limit {
        Some(l) => format!("/api/admin/welcome-grants?limit={l}"),
        None => String::from("/api/admin/welcome-grants"),
    };
    get_json(&client, port, &path).await
}

#[tauri::command]
pub async fn ms_welcome_grant_retry(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    player_id: String,
    package_version: String,
    account_id: i64,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    post_json(
        &client,
        port,
        "/api/admin/welcome-grants/retry",
        &serde_json::json!({
            "playerId": player_id,
            "packageVersion": package_version,
            "accountId": account_id,
        }),
    )
    .await
}

#[tauri::command]
pub async fn ms_publish(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    command: String,
    fields: Value,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    post_json(
        &client,
        port,
        "/api/admin/publish",
        &serde_json::json!({ "command": command, "fields": fields }),
    )
    .await
}

#[tauri::command]
pub async fn ms_welcome_whisper(
    app: tauri::AppHandle,
    registry: tauri::State<'_, TunnelRegistry>,
    tunnel_id: String,
    recipient_player_id: String,
    source_player_id: String,
    message: String,
) -> Result<Value, String> {
    let port = tunnel_local_port(&registry, &tunnel_id)?;
    let client = ensure_client(&app);
    post_json(
        &client,
        port,
        "/api/admin/welcome-whisper",
        &serde_json::json!({
            "recipientPlayerId": recipient_player_id,
            "sourcePlayerId": source_player_id,
            "message": message,
        }),
    )
    .await
}

fn search_path(base: &str, q: Option<&str>, limit: Option<u32>) -> String {
    let mut out = base.to_string();
    let mut sep = '?';
    if let Some(qq) = q {
        out.push(sep);
        out.push_str(&format!("q={}", urlencoding(qq)));
        sep = '&';
    }
    if let Some(l) = limit {
        out.push(sep);
        out.push_str(&format!("limit={l}"));
    }
    out
}

fn urlencoding(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        match c {
            'A'..='Z' | 'a'..='z' | '0'..='9' | '-' | '_' | '.' | '~' => out.push(c),
            _ => {
                let mut buf = [0u8; 4];
                for byte in c.encode_utf8(&mut buf).bytes() {
                    out.push_str(&format!("%{:02X}", byte));
                }
            }
        }
    }
    out
}
