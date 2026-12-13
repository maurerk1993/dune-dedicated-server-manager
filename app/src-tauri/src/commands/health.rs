//! Bounded, manual projections. Never relay arbitrary output or SSH errors to the UI.
use super::shared::{runner_for_remote_read, sh_single_quoted};
use crate::dto::RemoteServerActionRequest;
use chrono::{Datelike, NaiveDate, Utc};
use dune_manager_core::orchestration::RemoteCommandRunner;
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, Instant};
#[path = "health_images.rs"]
mod images;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Section {
    Checks,
    Images,
    History,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Reading {
    Disk {
        total: u64,
        used: u64,
        available: u64,
    },
    Pressure {
        active: bool,
    },
    Kernel {
        running: String,
        installed: String,
        alpine: String,
    },
    Database {
        ready: bool,
    },
    Replicas {
        ready: u32,
        total: u32,
    },
    Operations {
        pending: u32,
        oldest: Option<i64>,
        dumping: u32,
        failed: u32,
        last_failed: Option<bool>,
    },
    Backup {
        start: i64,
        end: i64,
    },
    Archive {
        bytes: u64,
        modified: i64,
    },
    Players {
        online: Option<u32>,
        queued: Option<u32>,
        traveling: Option<u32>,
        grace: Option<u32>,
    },
    Image {
        build: u64,
        bytes: u64,
        refs: u32,
        running: u32,
        cached: Option<u64>,
    },
    Footprint {
        compressed: u64,
        extracted: u64,
    },
    Cleanup {
        start: i64,
        end: i64,
        count: u32,
    },
}

fn script(section: Section, ns: &str) -> Option<String> {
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
    let source = match section {
        Section::Checks => include_str!("health.sh"),
        Section::Images => include_str!("health_images.sh"),
        Section::History => include_str!("health_history.sh"),
    };
    let body = source
        .replace('\r', "")
        .replace("__NAMESPACE__", &sh_single_quoted(ns));
    Some(format!(
        "timeout 12 sh -s 2>/dev/null <<'DM_HEALTH'\n{body}\nDM_HEALTH\n"
    ))
}

fn checks(raw: &str) -> Option<Vec<Reading>> {
    if raw.len() > 8192 {
        return None;
    }
    let mut result = Vec::new();
    for line in raw.lines() {
        let r: Reading = serde_json::from_str(line).ok()?;
        let valid = match &r {
            Reading::Disk {
                total,
                used,
                available,
            } => {
                *total > 0
                    && *total < 1 << 50
                    && used
                        .checked_add(*available)
                        .is_some_and(|sum| sum <= *total)
            }
            Reading::Kernel {
                running,
                installed,
                alpine,
            } => [running, installed, alpine].iter().all(|s| {
                s.len() <= 64
                    && s.bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b".+-_".contains(&b))
            }),
            Reading::Replicas { total, ready } => ready <= total,
            Reading::Backup { start, end } => *start > 0 && end >= start && *end < 253402300800,
            Reading::Operations {
                pending, dumping, ..
            } => pending >= dumping,
            Reading::Archive { .. }
            | Reading::Database { .. }
            | Reading::Pressure { .. }
            | Reading::Players { .. } => true,
            _ => false,
        };
        if !valid
            || result
                .iter()
                .any(|prev| std::mem::discriminant(prev) == std::mem::discriminant(&r))
        {
            return None;
        }
        result.push(r);
    }
    (!result.is_empty()).then_some(result)
}

// klog dates omit the year. Match the most recent possible UTC occurrence;
// never infer an eviction, an update timestamp or recovered bytes.
fn event_time(s: &str, now: i64) -> Option<i64> {
    if s.len() != 12 || !s.is_ascii() {
        return None;
    }
    let num = |a, b| s.get(a..b)?.parse::<u32>().ok();
    let year = chrono::DateTime::from_timestamp(now, 0)?.year();
    for y in [year, year - 1] {
        if let Some(date) = NaiveDate::from_ymd_opt(y, num(0, 2)?, num(2, 4)?) {
            let t = date
                .and_hms_opt(num(4, 6)?, num(7, 9)?, num(10, 12)?)?
                .and_utc()
                .timestamp();
            if t <= now + 300 {
                return Some(t);
            }
        }
    }
    None
}
fn history(raw: &str, now: i64) -> Option<Vec<Reading>> {
    let mut lines = raw.lines().collect::<Vec<_>>();
    if lines.pop() != Some("END") || lines.len() > 32 {
        return None;
    }
    let mut out = vec![];
    for line in lines {
        let parts = line.split_whitespace().collect::<Vec<_>>();
        let ["H", start, end, count] = parts.as_slice() else {
            return None;
        };
        let start = event_time(start, now)?;
        let end = event_time(end, now)?;
        let count = count.parse().ok()?;
        if (0..=600).contains(&(end - start)) && count > 0 && now - start < 120 * 86400 {
            out.push(Reading::Cleanup { start, end, count });
        }
    }
    out.reverse();
    Some(out)
}

#[tauri::command]
pub async fn health_snapshot(
    request: RemoteServerActionRequest,
    section: Section,
) -> Result<Vec<Reading>, String> {
    static LAST: Mutex<[Option<Instant>; 3]> = Mutex::new([None; 3]);
    tauri::async_runtime::spawn_blocking(move || {
        let mut times = LAST
            .try_lock()
            .map_err(|_| "A health check is already running.")?;
        let slot = &mut times[section as usize];
        let delay = if matches!(section, Section::History) {
            300
        } else {
            30
        };
        if slot.is_some_and(|t| t.elapsed() < Duration::from_secs(delay)) {
            return Err("Please wait before repeating this check.".to_owned());
        }
        let cmd = script(section, &request.namespace).ok_or("Invalid namespace.")?;
        let runner = runner_for_remote_read(
            request.server_type.as_deref(),
            request.host,
            request.user,
            request.key_path,
            Some(request.port),
        )
        .map_err(|_| "Connection unavailable.")?;
        *slot = Some(Instant::now());
        let raw = runner
            .run_script(&cmd)
            .map_err(|_| "Check unavailable or timed out.")?;
        if raw.len() > 256 * 1024 {
            return Err("Health metadata exceeds the safety limit.".to_owned());
        }
        match section {
            Section::Checks => checks(&raw),
            Section::Images => images::parse(&raw),
            Section::History => history(&raw, Utc::now().timestamp()),
        }
        .ok_or_else(|| "Incomplete health check.".to_owned())
    })
    .await
    .map_err(|_| "Health check interrupted.".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_projection() {
        for mode in [Section::Checks, Section::History, Section::Images] {
            for name in ["", "-n", "bad;exit", "bad\ncmd", "UPPER"] {
                assert!(script(mode, name).is_none())
            }
            let probe = script(mode, "example").unwrap();
            assert!(probe.starts_with("timeout 12 "));
            for forbidden in [
                "kubectl exec",
                " prune",
                " rmi",
                " rm ",
                " delete ",
                " apply ",
                "psql",
                " du ",
                " find ",
                " curl ",
                " > /",
            ] {
                assert!(!probe.contains(forbidden), "{forbidden}");
            }
        }
    }
    #[test]
    fn rejects_untrusted_output() {
        let good = r#"{"kind":"disk","total":100,"used":87,"available":7}"#;
        assert!(checks(good).is_some());
        assert!(checks(&good.replace(":87", ":95")).is_none());
        assert!(checks(&format!("{good}\n{good}")).is_none());
        assert!(
            checks(r#"{"kind":"kernel","running":"a/b","installed":"","alpine":""}"#).is_none()
        );
        assert!(checks("unfiltered data").is_none());
    }
    #[test]
    fn year_boundary_and_truncated_history() {
        let now = NaiveDate::from_ymd_opt(2026, 1, 2)
            .unwrap()
            .and_hms_opt(0, 0, 0)
            .unwrap()
            .and_utc()
            .timestamp();
        let raw = "H 123123:59:58 010100:00:02 3";
        assert!(history(raw, now).is_none());
        let events = history(&format!("{raw}\nEND"), now).unwrap();
        assert!(matches!(events[0],Reading::Cleanup{start,end,count:3} if end-start==4));
        assert!(history("H 010100:01:00 010100:00:02 3\nEND", now)
            .unwrap()
            .is_empty());
    }
}
