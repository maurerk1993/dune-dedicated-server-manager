//! Manual, ephemeral troubleshooting. No raw log text or remote errors in IPC.
use super::shared::{runner_for_remote_read, sh_single_quoted};
use crate::dto::RemoteServerActionRequest;
use chrono::DateTime;
use dune_manager_core::orchestration::RemoteCommandRunner;
use serde::Serialize;
use std::{
    io::Write,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri_plugin_dialog::DialogExt;

#[derive(Serialize)]
pub struct Snapshot {
    sources: Vec<String>,
    limited: bool,
    events: Vec<Event>,
}

#[derive(Serialize)]
struct Event {
    time: i64,
    source: String,
    level: String,
    code: String,
    player: u16,
}

const SOURCES: &[&str] = &[
    "director",
    "gateway",
    "database",
    "kubernetes",
    "map1",
    "map2",
    "map3",
    "map4",
    "map5",
];
const CODES: &[&str] = &[
    "message",
    "memory",
    "refused",
    "timeout",
    "travel_failed",
    "login_failed",
    "disconnect",
    "logout",
    "arrival",
    "travel",
    "login",
    "login_request",
    "checkpoint",
    "checkpoint_end",
    "delay",
    "cluster",
    "backoff",
    "failedscheduling",
    "unhealthy",
    "failedmount",
    "killing",
    "started",
    "pulled",
    "created",
    "scheduled",
    "evicted",
];

fn script(ns: &str) -> Option<String> {
    if ns.is_empty()
        || ns.len() > 63
        || ns.starts_with('-')
        || ns.ends_with('-')
        || !ns
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return None;
    }
    let body = include_str!("server_logs.sh")
        .replace('\r', "")
        .replace("__NAMESPACE__", &sh_single_quoted(ns));
    Some(format!(
        "timeout 12 sh -s 2>/dev/null <<'DM_LOGS'\n{body}\nDM_LOGS\n"
    ))
}

fn parse(raw: &str) -> Option<Snapshot> {
    if raw.len() > 128 * 1024 {
        return None;
    }
    let mut lines = raw.lines();
    if lines.next_back()? != "complete" {
        return None;
    }
    let mut sources = Vec::new();
    let mut limited = false;
    let mut events = Vec::new();
    for line in lines {
        let fields: Vec<_> = line.split_ascii_whitespace().collect();
        match fields.as_slice() {
            ["limited"] => limited = true,
            ["read", source] if SOURCES.contains(source) => {
                if !sources.iter().any(|s| s == source) {
                    sources.push((*source).to_owned());
                }
            }
            [source, time, level, code, player]
                if sources.iter().any(|s| s == source)
                    && ["Info", "Warning", "Error"].contains(level)
                    && CODES.contains(code) =>
            {
                let time = DateTime::parse_from_rfc3339(time).ok()?.timestamp_millis();
                let player = player.parse::<u16>().ok()?;
                if player > 1080 || events.len() >= 1200 || time <= 0 {
                    return None;
                }
                events.push(Event {
                    time,
                    source: (*source).into(),
                    level: (*level).into(),
                    code: (*code).into(),
                    player,
                });
            }
            _ => return None,
        }
    }
    if sources.is_empty() {
        return None;
    }
    events.sort_by_key(|e| std::cmp::Reverse(e.time));
    limited |= events.len() > 1000;
    events.truncate(1000);
    Some(Snapshot {
        sources,
        limited,
        events,
    })
}

#[tauri::command]
pub async fn recent_server_logs(request: RemoteServerActionRequest) -> Result<Snapshot, String> {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    tauri::async_runtime::spawn_blocking(move || {
        let mut last = LAST.try_lock().map_err(|_| "busy")?;
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(30)) {
            return Err("cooldown".to_string());
        }
        let command = script(&request.namespace).ok_or("namespace")?;
        let runner = runner_for_remote_read(
            request.server_type.as_deref(),
            request.host,
            request.user,
            request.key_path,
            Some(request.port),
        )
        .map_err(|_| "connection")?;
        *last = Some(Instant::now());
        let raw = runner.run_script(&command).map_err(|_| "unavailable")?;
        parse(&raw).ok_or_else(|| "incomplete".to_string())
    })
    .await
    .map_err(|_| "interrupted".to_string())?
}

// No path from the renderer, no implicit overwrite and no automatic export.
#[tauri::command]
pub async fn save_diagnostics(app: tauri::AppHandle, report: String) -> Result<bool, String> {
    if report.len() > 16384 || !report.starts_with("Dune Manager diagnostics\n") {
        return Err("Invalid summary.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let Some(selected) = app
            .dialog()
            .file()
            .set_file_name("dune-diagnostics.txt")
            .add_filter("Text", &["txt"])
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = selected.into_path().map_err(|_| "Invalid path.")?;
        if path.extension().and_then(|s| s.to_str()) != Some("txt") {
            return Err("Choose a .txt file.".to_owned());
        }
        std::fs::File::create_new(path)
            .and_then(|mut f| f.write_all(report.as_bytes()))
            .map_err(|_| "Choose an unused file name.".to_owned())?;
        Ok(true)
    })
    .await
    .map_err(|_| "Save interrupted.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn read_only_bounded_command() {
        for ns in ["", "invalid;cmd", "bad\ncommand", "-opt", "bad-", "UPPER"] {
            assert!(script(ns).is_none());
        }
        let cmd = script("example").unwrap();
        assert!(cmd.starts_with("timeout 12 "));
        for s in [
            "--limit-bytes=32768",
            "--tail=120",
            "events?limit=120",
            "--request-timeout=2s",
        ] {
            assert!(cmd.contains(s));
        }
        for s in [
            " exec ", " apply ", " delete ", " edit ", "psql", "--follow", " > /",
        ] {
            assert!(!cmd.contains(s));
        }
    }
    #[test]
    fn no_unknown_metadata_or_partial_output() {
        for row in [
            "director not-a-time Info login 1",
            "director 2026-01-01T12:00:00Z Info arbitrary 1",
            "director 2026-01-01T12:00:00Z Info login 999999",
            "database 2026-01-01T12:00:00Z Info login 0",
            "director 2026-01-01T12:00:00Z Info login 1 extra",
            "read other",
        ] {
            assert!(parse(&format!("read director\n{row}\ncomplete\n")).is_none());
        }
        assert!(parse("read director\n").is_none());
        assert!(parse("complete\n").is_none());
        assert!(parse("read gateway\ncomplete\n").unwrap().events.is_empty());
    }
    #[test]
    fn orders_and_prunes_before_ipc() {
        let mut raw = String::from("read director\nread map2\n");
        raw.push_str(&"director 2026-01-01T12:00:00Z Info login 1\n".repeat(1000));
        raw.push_str("map2 2026-01-01T12:00:00.456789Z Warning timeout 1\ncomplete\n");
        let parsed = parse(&raw).unwrap();
        assert!(parsed.limited);
        assert_eq!(parsed.events.len(), 1000);
        assert_eq!(parsed.events[0].code, "timeout");
        assert_eq!(parsed.events[0].time - parsed.events[1].time, 456);
        assert!(serde_json::to_vec(&parsed).unwrap().len() < 1024 * 1024);
    }
}
