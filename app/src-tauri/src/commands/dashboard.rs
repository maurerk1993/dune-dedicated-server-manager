//! Read-only dashboard projections. Never forward a pod spec, event text or player record.
use super::shared::{runner_for_remote_read, sh_single_quoted};
use super::status_helpers::parse_memory_quantity;
use super::status_naming::friendly_map_name;
use crate::dto::{RemoteServerActionRequest, RemoteServerComponent};
use dune_manager_core::orchestration::RemoteCommandRunner;
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Serialize)]
pub struct ComponentSnapshot {
    pub components: Vec<RemoteServerComponent>,
    pub maps: Vec<MapFact>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapFact {
    reporter: Option<String>,
    partition: Option<u64>,
    map: Option<String>,
    label: Option<String>,
    phase: String,
    memory_blocked: bool,
    request_bytes: Option<u64>,
    created_at: Option<String>,
    started_at: Option<String>,
    restarts: Option<u64>,
    queued: Option<u64>,
    actual: Option<u64>,
    assigned: bool,
}

fn list(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}
fn text(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}
fn bytes(s: &str) -> Option<u64> {
    if s.is_empty() || !s.as_bytes()[0].is_ascii_digit() {
        return None;
    }
    let n = parse_memory_quantity(s)?;
    (n > 0 || s == "0").then_some(n)
}

// Kubernetes: init containers run serially, but restartable init sidecars
// continue to consume resources during subsequent init steps and steady state.
fn effective(
    regular: impl Iterator<Item = Option<u64>>,
    init: impl Iterator<Item = (bool, Option<u64>)>,
    overhead: u64,
) -> Option<u64> {
    let mut sidecars = 0u64;
    let mut peak = 0;
    for (restartable, amount) in init {
        let current = sidecars.checked_add(amount?)?;
        peak = peak.max(current);
        if restartable {
            sidecars = current
        }
    }
    regular
        .fold(Some(sidecars), |sum, n| sum?.checked_add(n?))?
        .max(peak)
        .checked_add(overhead)
}
fn request(spec: &Value) -> Option<u64> {
    let req = |c: &Value| {
        let m = &c["resources"]["requests"]["memory"];
        if m.is_null() {
            Some(0)
        } else {
            bytes(m.as_str()?)
        }
    };
    let overhead = spec
        .pointer("/overhead/memory")
        .map_or(Some(0), |n| bytes(n.as_str()?))?;
    let total = if let Some(level) = spec.pointer("/resources/requests/memory") {
        bytes(level.as_str()?)?.checked_add(overhead)?
    } else {
        effective(
            spec["containers"].as_array()?.iter().map(req),
            list(&spec["initContainers"])
                .iter()
                .map(|c| (c["restartPolicy"] == "Always", req(c))),
            overhead,
        )?
    };
    (total > 0).then_some(total)
}

pub fn map_snapshot(pods: &Value, resources: &Value) -> Vec<MapFact> {
    let items = list(&resources["items"]);
    let sets: Vec<_> = items.iter().filter(|i| i["kind"] == "ServerSet").collect();
    let mut out = Vec::new();
    for pod in list(&pods["items"]) {
        let meta = &pod["metadata"];
        let Some(name) = meta["name"].as_str() else {
            continue;
        };
        let set = sets.iter().copied().find(|s| {
            list(&meta["ownerReferences"]).iter().any(|o| {
                o["kind"] == "ServerSet" && o["uid"].is_string() && o["uid"] == s["metadata"]["uid"]
            })
        });
        // Match an exact server-set member when the pod is owned indirectly.
        let member = |s: &&Value| {
            list(&s["status"]["pods"]).iter().any(|p| {
                (p["name"] == name || p["podName"] == name)
                    && (!p["uid"].is_string() || p["uid"] == meta["uid"])
            })
        };
        let set = set.or_else(|| {
            let mut owners = sets.iter().copied().filter(member);
            let only = owners.next()?;
            owners.next().is_none().then_some(only)
        });
        let record = set.and_then(|s| {
            list(&s["status"]["pods"]).iter().find(|p| {
                (p["name"] == name || p["podName"] == name)
                    && (!p["uid"].is_string() || p["uid"] == meta["uid"])
            })
        });
        let map = set.and_then(|s| text(&s["spec"]["map"]));
        let partition = record.and_then(|p| {
            p["partitionIndex"]
                .as_u64()
                .or_else(|| p["partition"].as_u64())
        });
        let status = &pod["status"];
        let containers = list(&status["containerStatuses"]);
        let game = containers
            .iter()
            .find(|c| c["name"] == "seabass-server")
            .or_else(|| {
                if containers.len() == 1 {
                    containers.first()
                } else {
                    None
                }
            });
        let assigned = pod["spec"]["nodeName"]
            .as_str()
            .is_some_and(|s| !s.is_empty());
        let phase = if meta["deletionTimestamp"].is_string() {
            "Stopping"
        } else if status["phase"] == "Succeeded" {
            "Stopped"
        } else if status["phase"] == "Failed"
            || game.is_some_and(|c| {
                matches!(
                    c.pointer("/state/waiting/reason").and_then(Value::as_str),
                    Some("CrashLoopBackOff" | "ImagePullBackOff" | "ErrImagePull")
                )
            })
        {
            "Failed"
        } else {
            status["phase"].as_str().unwrap_or("Unknown")
        };
        let memory_blocked = phase == "Pending"
            && !assigned
            && list(&status["conditions"]).iter().any(|c| {
                c["type"] == "PodScheduled"
                    && c["status"] == "False"
                    && c["reason"] == "Unschedulable"
                    && c["message"]
                        .as_str()
                        .is_some_and(|s| s.to_ascii_lowercase().contains("insufficient memory"))
            });
        out.push(MapFact {
            reporter: Some(name.to_owned()),
            partition,
            label: map.as_ref().map(|m| friendly_map_name(m, name)),
            map,
            phase: phase.to_string(),
            memory_blocked,
            assigned,
            request_bytes: request(&pod["spec"]),
            created_at: text(&meta["creationTimestamp"]),
            started_at: game.and_then(|c| text(&c["state"]["running"]["startedAt"])),
            restarts: game.and_then(|c| c["restartCount"].as_u64()),
            queued: None,
            actual: None,
        });
    }
    for set in sets {
        let Some(map) = text(&set["spec"]["map"]) else {
            continue;
        };
        let status = &set["status"];
        if status["phase"] != "Stopped"
            || status["targetReplicas"].as_u64() != Some(0)
            || !list(&status["pods"]).is_empty()
        {
            continue;
        }
        out.push(MapFact {
            label: Some(friendly_map_name(
                &map,
                set["metadata"]["name"].as_str().unwrap_or(""),
            )),
            map: Some(map),
            phase: "Stopped".into(),
            reporter: None,
            partition: None,
            request_bytes: request(&set["spec"]["template"]["spec"])
                .or_else(|| request(&set["spec"]["podTemplate"]["spec"])),
            actual: None,
            queued: None,
            assigned: false,
            memory_blocked: false,
            created_at: None,
            started_at: None,
            restarts: None,
        });
    }
    for resource in items {
        for (partition, state) in resource["status"]["serverStates"]
            .as_object()
            .into_iter()
            .flatten()
        {
            let Some(partition) = partition.parse().ok() else {
                continue;
            };
            let online = &state["players"]["online"];
            out.push(MapFact {
                partition: Some(partition),
                queued: online["inQueue"].as_u64(),
                actual: online["actual"].as_u64(),
                phase: "Demand".into(),
                reporter: None,
                map: None,
                label: None,
                assigned: false,
                memory_blocked: false,
                request_bytes: None,
                created_at: None,
                started_at: None,
                restarts: None,
            });
        }
    }
    out
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Capacity {
    allocatable: Option<u64>,
    reserved: Option<u64>,
    demand: BTreeMap<u64, (Option<u64>, Option<u64>)>,
}

// Only on explicit user request. Project quantities before transfer. Deliberately
// decline multi-node estimates rather than pooling nodes or assuming affinity.
const CAPACITY: &str = r#"{{range .items}}{{if eq .kind "Node"}}N {{.metadata.name}} {{.status.allocatable.memory}} {{or .spec.unschedulable false}} {{range .status.conditions}}{{if eq .type "Ready"}}{{.status}}{{end}}{{end}}
{{else if eq .kind "Pod"}}{{if and .spec.nodeName (ne .status.phase "Succeeded") (ne .status.phase "Failed")}}P {{.spec.nodeName}} {{or .spec.overhead.memory "0"}} {{or .spec.resources.requests.memory "-"}} {{range .spec.containers}}c{{or .resources.requests.memory "0"}} {{end}}{{range .spec.initContainers}}{{if eq .restartPolicy "Always"}}s{{else}}i{{end}}{{or .resources.requests.memory "0"}} {{end}}
{{end}}{{end}}{{end}}END"#;
const QUEUE: &str = r#"{{range .items}}{{range $key,$state := .status.serverStates}}Q {{$key}} {{$state.players.online.actual}} {{$state.players.online.inQueue}}
{{end}}{{end}}DONE"#;

fn capacity_from_lines(raw: &str) -> Option<(u64, u64)> {
    let mut nodes = raw.lines().filter(|l| l.starts_with("N "));
    let fields: Vec<_> = nodes.next()?.split_whitespace().collect();
    let ["N", name, amount, "false", "True"] = fields.as_slice() else {
        return None;
    };
    if nodes.next().is_some() || !raw.lines().any(|l| l == "END") {
        return None;
    }
    let allocatable = bytes(amount)?;
    let mut requested = 0u64;
    for line in raw.lines().take_while(|s| *s != "END") {
        if line.starts_with("N ") {
            continue;
        }
        let f: Vec<_> = line.split_whitespace().collect();
        let ["P", node, overhead, level, containers @ ..] = f.as_slice() else {
            return None;
        };
        if node != name
            || !containers.iter().any(|s| s.starts_with('c'))
            || containers.iter().any(|s| !s.starts_with(['c', 'i', 's']))
        {
            return None;
        }
        let n = if *level == "-" {
            effective(
                containers
                    .iter()
                    .filter_map(|s| s.strip_prefix('c'))
                    .map(bytes),
                containers
                    .iter()
                    .filter(|s| !s.starts_with('c'))
                    .map(|s| (s.starts_with('s'), bytes(&s[1..]))),
                bytes(overhead)?,
            )?
        } else {
            bytes(level)?.checked_add(bytes(overhead)?)?
        };
        requested = requested.checked_add(n)?;
    }
    (allocatable > 0 && requested > 0).then_some((allocatable, requested))
}

#[tauri::command]
pub async fn dashboard_capacity(request: RemoteServerActionRequest) -> Result<Capacity, String> {
    // Bound even repeated clicks across tabs. No retries or background collection.
    static LAST_CHECK: Mutex<Option<Instant>> = Mutex::new(None);
    {
        let mut last = LAST_CHECK.try_lock().map_err(|_| "Capacity check busy.")?;
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(30)) {
            return Err("Please wait before repeating the capacity check.".into());
        }
        *last = Some(Instant::now());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let runner = runner_for_remote_read(
            request.server_type.as_deref(), request.host, request.user, request.key_path, Some(request.port),
        )?;
        let script = format!(
            "timeout 8 sudo -n kubectl get nodes,pods -A --request-timeout=4s -o go-template={} 2>/dev/null || true\n\
             printf '\\n'\n\
             timeout 5 sudo -n kubectl get battlegroupstats -n {} --request-timeout=3s -o go-template={} 2>/dev/null || true",
            sh_single_quoted(CAPACITY), sh_single_quoted(&request.namespace), sh_single_quoted(QUEUE)
        );
        let raw = runner.run_script(&script).map_err(|_| "Could not read scheduling data.".to_owned())?;
        Ok(parse_capacity(&raw))
    })
    .await
    .map_err(|_| "Capacity check ended unexpectedly.".to_string())?
}

fn parse_capacity(raw: &str) -> Capacity {
    let mut snapshot = Capacity::default();
    if let Some((allocatable, reserved)) = capacity_from_lines(raw) {
        snapshot.allocatable = Some(allocatable);
        snapshot.reserved = Some(reserved);
    }
    if raw.lines().any(|l| l == "DONE") {
        for line in raw.lines() {
            if let ["Q", key, actual, queued] =
                line.split_whitespace().collect::<Vec<_>>().as_slice()
            {
                if let Ok(index) = key.parse() {
                    snapshot
                        .demand
                        .insert(index, (actual.parse().ok(), queued.parse().ok()));
                }
            }
        }
    }
    snapshot
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn missing_capacity_does_not_invent_or_erase_queue_data() {
        let reading = parse_capacity("Q 44 0 1\nDONE");
        assert_eq!(reading.demand[&44], (Some(0), Some(1)));
        assert_eq!(reading.allocatable, None);
        assert!(parse_capacity("Q 44 0 1").demand.is_empty());
    }

    #[test]
    fn single_node_and_init_accounting() {
        let input = "N test 50331648Ki false True\nP test 0 - c36416Mi\nEND";
        let (a, r) = capacity_from_lines(input).unwrap();
        assert_eq!(format!("{:.2}", (a - r) as f64 / 1073741824.), "12.44");
        assert_eq!(
            capacity_from_lines("N test 8Gi false True\nP test 1Mi - c1Gi s50Mi i2Gi\nEND"),
            Some((8 << 30, 2099 << 20))
        );
        assert!(capacity_from_lines(&format!("N other 1Gi false True\n{input}")).is_none());
        assert!(capacity_from_lines(&input.replace("36416Mi", "bad")).is_none());
        assert!(capacity_from_lines(&input.replace("END", "")).is_none());
        assert!(capacity_from_lines(&input.replace("false", "true")).is_none());
        assert_eq!(
            request(&json!({"containers":[{"resources":{"limits":{"memory":"12Gi"}}}]})),
            None
        );
    }
    #[test]
    fn current_pod_condition_only() {
        let mut pods = json!({"items":[{"metadata":{"name":"test","ownerReferences":[{"kind":"ServerSet","uid":"s"}]},
        "spec":{"containers":[{"resources":{"requests":{"memory":"14Gi"}}}]},
        "status":{"phase":"Pending","conditions":[{"type":"PodScheduled","status":"False","reason":"Unschedulable","message":"0/1 nodes: Insufficient memory"}]}}]});
        let sets = json!({"items":[{"kind":"ServerSet","metadata":{"uid":"s"},"spec":{"map":"PolarCap_1"},"status":{"pods":[{"name":"test","partitionIndex":44}]}}]});
        let first = map_snapshot(&pods, &sets);
        assert!(first[0].memory_blocked);
        assert_eq!(first[0].partition, Some(44));
        assert_eq!(first[0].request_bytes, Some(14 << 30));
        pods["items"][0]["spec"]["nodeName"] = json!("test");
        assert!(!map_snapshot(&pods, &sets)[0].memory_blocked);
        pods["items"][0]["status"]["phase"] = json!("Succeeded");
        assert_eq!(map_snapshot(&pods, &sets)[0].phase, "Stopped");
    }
}
