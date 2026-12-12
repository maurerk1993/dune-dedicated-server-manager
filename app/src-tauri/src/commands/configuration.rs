//! Only the reviewed scalar projection crosses SSH. Do not log command output or errors.
use super::shared::{runner_for_remote_read, sh_single_quoted};
use crate::dto::RemoteServerActionRequest;
use dune_manager_core::orchestration::RemoteCommandRunner;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Deserialize)]
struct Entry {
    rule: String,
    earlier: Option<String>,
}
type Library = BTreeMap<String, Entry>;

fn library() -> Library {
    serde_json::from_str(include_str!("../../../src/data/configuration.json"))
        .expect("invalid bundled configuration reference")
}

#[derive(Serialize, Debug)]
pub struct Reading {
    key: String,
    placed: bool,
    value: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FileReading {
    source: &'static str,
    modified: Option<u64>,
    rows: Vec<Reading>,
}

const SOURCES: [&str; 5] = ["engine", "game", "custom", "generated", "template"];

fn projection(namespace: &str, entries: &Library) -> Option<String> {
    if namespace.is_empty()
        || namespace.len() > 63
        || namespace.starts_with('-')
        || namespace.ends_with('-')
        || !namespace
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return None;
    }
    let keys = entries
        .iter()
        .map(|(key, def)| {
            let kind = if def.earlier.is_some() { "v" } else { "s" };
            let options = if def.rule.contains(',') {
                def.rule.to_ascii_lowercase()
            } else {
                String::new()
            };
            format!("{key}:{kind}:{options}")
        })
        .collect::<Vec<_>>()
        .join(" ");
    let script = include_str!("configuration.sh")
        .replace('\r', "")
        .replace("__NAMESPACE__", &sh_single_quoted(namespace))
        .replace("__KEYS__", &keys);
    Some(script)
}

// Revalidate the projection locally. No paths, arbitrary strings or unknown keys
// can be forwarded, even if a remote shell produces unexpected output.
fn scalar(input: &str, entry: &Entry) -> Option<String> {
    if input.len() > 40 {
        return None;
    }
    if entry.rule.contains(',') {
        return entry
            .rule
            .split(',')
            .find(|s| s.eq_ignore_ascii_case(input))
            .map(String::from);
    }
    if entry.rule == "bool" {
        return match input {
            "true" | "1" => Some("1".into()),
            "false" | "0" => Some("0".into()),
            _ => None,
        };
    }
    let number = input.parse::<f64>().ok()?;
    (number.is_finite() && number.abs() <= 1e12 && (number == 0. || number.abs() >= 1e-12))
        .then(|| number.to_string())
}

fn parse(raw: &str, entries: &Library) -> Option<Vec<FileReading>> {
    if raw.len() > 96 * 1024 {
        return None;
    }
    let mut files: Vec<FileReading> = Vec::new();
    let mut lines = raw.lines();
    while let Some(line) = lines.next() {
        match line.split_ascii_whitespace().collect::<Vec<_>>().as_slice() {
            ["F", name, time] => {
                let source = *SOURCES.get(files.len())?;
                if *name != source {
                    return None;
                }
                let modified = match *time {
                    "-" => None,
                    value => Some(
                        value
                            .parse::<u64>()
                            .ok()
                            .filter(|t| *t > 0 && *t < 253402300800)?,
                    ),
                };
                files.push(FileReading {
                    source,
                    modified,
                    rows: vec![],
                });
            }
            ["V", key, placed @ ("0" | "1"), value] => {
                let file = files.last_mut()?;
                file.modified?;
                if file.rows.len() >= 192 {
                    return None;
                }
                let def = entries.get(*key)?;
                file.rows.push(Reading {
                    key: key.to_string(),
                    placed: *placed == "1",
                    value: scalar(value, def),
                });
            }
            ["END"] if files.len() == SOURCES.len() && lines.next().is_none() => {
                return files[..4]
                    .iter()
                    .any(|f| f.modified.is_some())
                    .then_some(files);
            }
            _ => return None,
        }
    }
    None
}
#[tauri::command]
pub async fn configuration_snapshot(
    request: RemoteServerActionRequest,
) -> Result<Vec<FileReading>, String> {
    static LAST: Mutex<Option<Instant>> = Mutex::new(None);
    {
        let mut last = LAST.try_lock().map_err(|_| "Configuration check busy.")?;
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(30)) {
            return Err("Wait 30 seconds between configuration checks.".into());
        }
        *last = Some(Instant::now());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let entries = library();
        let script = projection(&request.namespace, &entries).ok_or("Invalid namespace.")?;
        let runner = runner_for_remote_read(
            request.server_type.as_deref(),
            request.host,
            request.user,
            request.key_path,
            Some(request.port),
        )
        .map_err(|_| "Connection unavailable.")?;
        let raw = runner
            .run_script(&script)
            .map_err(|_| "Could not read the settings files.")?;
        parse(&raw, &entries).ok_or_else(|| "Incomplete configuration reading.".into())
    })
    .await
    .map_err(|_| "Configuration check interrupted.".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    const SAMPLE: &str = "F engine 100\nV Dune.GlobalMiningOutputMultiplier 1 1.5\nF game -\nF custom -\nF generated 101\nV PVPMode 1 limited\nV CombatXp 0 invalid-text\nF template -\nEND\n";
    #[test]
    fn rejects_unexpected_or_partial_records() {
        let entries = library();
        let ok = parse(SAMPLE, &entries).unwrap();
        assert_eq!(ok[0].rows[0].value.as_deref(), Some("1.5"));
        assert_eq!(ok[3].rows[0].value.as_deref(), Some("Limited"));
        assert!(ok[3].rows[1].value.is_none());
        assert!(!ok[3].rows[1].placed);
        for bad in [
            SAMPLE.replace("END", ""),
            SAMPLE.replace("CombatXp", "Private"),
            SAMPLE.replace("F custom -", ""),
            SAMPLE.replace("engine 100", "engine -"),
            SAMPLE.replace("1.5", "1.5 extra"),
        ] {
            assert!(parse(&bad, &entries).is_none());
        }
        for v in ["NaN", "1e400", "inf", "untrusted"] {
            assert!(scalar(v, &entries["CombatXp"]).is_none());
        }
    }

    #[test]
    fn fixed_paths_and_reviewed_keys_only() {
        let entries = library();
        for ns in ["", "-x", "bad name", "x;echo", "a/b"] {
            assert!(projection(ns, &entries).is_none());
        }
        let script = projection("example", &entries).unwrap();
        assert!(!script.contains("__KEYS__"));
        assert!(script.contains("kubectl get"));
        assert!(!script.contains('\r'));
        for (key, def) in entries {
            assert!(key.bytes().all(|c| c.is_ascii_alphanumeric() || c == b'.'));
            if def.rule.contains(',') {
                assert!(def
                    .rule
                    .bytes()
                    .all(|c| c.is_ascii_alphabetic() || c == b','));
            }
        }
    }
}
