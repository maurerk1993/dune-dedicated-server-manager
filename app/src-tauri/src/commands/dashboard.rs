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

#[derive(Serialize, Default)]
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
    in_transit: Option<u64>,
    in_grace_period: Option<u64>,
    mode: Option<&'static str>,
    memory_bytes: Option<u64>,
    limit_bytes: Option<u64>,
    scheduled_at: Option<String>,
    ready_at: Option<String>,
    issue: Option<&'static str>,
    exit_reason: Option<&'static str>,
    exit_at: Option<String>,
    exit_code: Option<i64>,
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

fn belongs(value: &Value, set: &Value) -> bool {
    let Some(uid) = set["metadata"]["uid"].as_str().filter(|u| !u.is_empty()) else {
        return false;
    };
    list(&value["metadata"]["ownerReferences"])
        .iter()
        .any(|o| o["kind"] == "ServerSet" && o["uid"] == uid)
}
fn single<T>(mut values: impl Iterator<Item = T>) -> Option<T> {
    let first = values.next()?;
    values.next().is_none().then_some(first)
}
fn positive_partition(v: &Value) -> Option<u64> {
    v.as_u64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|id| *id > 0)
}
fn mode(set: &Value) -> Option<&'static str> {
    match (
        set["spec"]["dedicatedScaling"].as_bool(),
        set["spec"]["replicas"].as_u64(),
    ) {
        (Some(true), _) => Some("On demand"),
        (Some(false), Some(0)) => Some("Disabled"),
        (Some(false), Some(_)) => Some("Always running"),
        _ => None,
    }
}
fn scale_part(set: &Value, extra: &Value) -> Option<u64> {
    // Never distribute one scale target over multiple instances by position.
    if set["status"]["targetReplicas"].as_u64() != Some(1) {
        return None;
    }
    let scale = single(
        list(&extra["items"])
            .iter()
            .filter(|s| s["kind"] == "ServerSetScale" && belongs(s, set)),
    )?;
    if scale["spec"]["replicas"].as_u64() != Some(1) {
        return None;
    }
    positive_partition(single(list(&scale["spec"]["partitions"]).iter())?)
}
fn moment(v: &Value) -> Option<chrono::DateTime<chrono::FixedOffset>> {
    chrono::DateTime::parse_from_rfc3339(v.as_str()?).ok()
}
fn pod_usage(metrics: &Value, pod: &Value) -> Option<u64> {
    let m = single(
        list(&metrics["items"])
            .iter()
            .filter(|v| v["metadata"]["name"] == pod["metadata"]["name"]),
    )?;
    let measured = moment(&m["timestamp"])?;
    let age = chrono::Utc::now()
        .signed_duration_since(measured)
        .num_seconds();
    if !(-30..=180).contains(&age) || measured < moment(&pod["metadata"]["creationTimestamp"])? {
        return None;
    }
    let containers = list(&pod["spec"]["containers"]);
    if containers.is_empty() {
        return None;
    }
    containers.iter().try_fold(0u64, |sum, c| {
        let sample = single(
            list(&m["containers"])
                .iter()
                .filter(|s| s["name"] == c["name"]),
        )?;
        sum.checked_add(bytes(sample["usage"]["memory"].as_str()?)?)
    })
}
fn pod_limit(spec: &Value) -> Option<u64> {
    if let Some(v) = spec.pointer("/resources/limits/memory") {
        return bytes(v.as_str()?);
    }
    let containers = spec["containers"].as_array()?;
    let total = containers.iter().try_fold(0u64, |sum, c| {
        sum.checked_add(bytes(c["resources"]["limits"]["memory"].as_str()?)?)
    })?;
    (total > 0).then_some(total)
}
fn demand(extra: &Value) -> Vec<MapFact> {
    let Some(d) = single(list(&extra["items"]).iter().filter(|r| {
        r["kind"] == "BattleGroupDirectorStats" || r["kind"] == "BattlegroupDirectorStats"
    })) else {
        return vec![];
    };
    d["status"]["serverStates"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(partition, state)| {
            let online = &state["players"]["online"];
            Some(MapFact {
                partition: Some(partition.parse::<u64>().ok().filter(|id| *id > 0)?),
                phase: "Demand".into(),
                queued: online["inQueue"].as_u64(),
                actual: online["actual"].as_u64(),
                in_transit: online["inTransit"].as_u64(),
                in_grace_period: online["inGracePeriod"].as_u64(),
                ..Default::default()
            })
        })
        .collect()
}

pub fn map_snapshot(
    pods: &Value,
    resources: &Value,
    extra: &Value,
    metrics: &Value,
) -> Vec<MapFact> {
    let items = list(&resources["items"]);
    let sets: Vec<_> = items.iter().filter(|i| i["kind"] == "ServerSet").collect();
    let mut out = Vec::new();
    for pod in list(&pods["items"]) {
        let meta = &pod["metadata"];
        let Some(name) = meta["name"].as_str() else {
            continue;
        };
        let set = single(sets.iter().copied().filter(|s| belongs(pod, s)));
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
        let partition = record
            .and_then(|p| {
                positive_partition(&p["partitionIndex"])
                    .or_else(|| positive_partition(&p["partition"]))
            })
            .or_else(|| {
                let set = set?;
                let one = single(list(&pods["items"]).iter().filter(|p| {
                    belongs(p, set)
                        && p["metadata"]["deletionTimestamp"].is_null()
                        && !matches!(p["status"]["phase"].as_str(), Some("Succeeded" | "Failed"))
                }))?;
                if one["metadata"]["name"] != name {
                    return None;
                }
                scale_part(set, extra).or_else(|| {
                    let member = single(list(&set["status"]["pods"]).iter())?;
                    if !member["name"].is_null() || !member["podName"].is_null() {
                        return None;
                    }
                    positive_partition(&member["partitionIndex"])
                })
            });
        let status = &pod["status"];
        let containers = list(&status["containerStatuses"]);
        let game = containers
            .iter()
            .find(|c| c["name"] == "seabass-server" || c["name"] == "server")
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
        let condition = |k: &str| {
            list(&status["conditions"])
                .iter()
                .find(|c| c["type"] == k && c["status"] == "True")
                .and_then(|c| text(&c["lastTransitionTime"]))
        };
        let issue = match game.and_then(|c| c.pointer("/state/waiting/reason")?.as_str()) {
            Some("CrashLoopBackOff") => Some("Game process repeatedly exited"),
            Some("ImagePullBackOff" | "ErrImagePull") => Some("Container image download failed"),
            Some("CreateContainerConfigError") => Some("Container configuration error"),
            _ if memory_blocked => Some("Insufficient memory"),
            _ if !assigned
                && phase == "Pending"
                && list(&status["conditions"]).iter().any(|c| {
                    c["type"] == "PodScheduled"
                        && c["status"] == "False"
                        && c["reason"] == "Unschedulable"
                }) =>
            {
                Some("No eligible node reported")
            }
            _ => None,
        };
        let exit = game.and_then(|g| {
            g.pointer("/state/terminated")
                .or_else(|| g.pointer("/lastState/terminated"))
        });
        let exit_code = exit.and_then(|v| v["exitCode"].as_i64());
        let exit_reason = exit.map(|e| match e["reason"].as_str() {
            Some("OOMKilled") => "Out of memory",
            Some("Completed") if exit_code == Some(0) => "Clean exit",
            Some("Error") => "Process error",
            _ if exit_code.is_some_and(|c| c != 0) => "Non-zero exit",
            _ => "Cause unknown",
        });
        out.push(MapFact {
            mode: set.and_then(mode),
            memory_bytes: if phase == "Running" {
                pod_usage(metrics, pod)
            } else {
                None
            },
            limit_bytes: pod_limit(&pod["spec"]),
            scheduled_at: condition("PodScheduled"),
            ready_at: condition("Ready"),
            issue,
            exit_code,
            exit_reason,
            exit_at: exit.and_then(|v| text(&v["finishedAt"])),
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
            ..Default::default()
        });
    }
    for set in sets {
        let Some(map) = text(&set["spec"]["map"]) else {
            continue;
        };
        let status = &set["status"];
        let stopped = status["phase"] == "Stopped"
            && status["targetReplicas"].as_u64() == Some(0)
            && list(&status["pods"]).is_empty();
        let early = !stopped
            && status["targetReplicas"].as_u64() == Some(1)
            && !list(&pods["items"]).iter().any(|p| belongs(p, set));
        if !stopped && !early {
            continue;
        }
        out.push(MapFact {
            label: Some(friendly_map_name(&map, "")),
            map: Some(map),
            mode: mode(set),
            partition: if early { scale_part(set, extra) } else { None },
            phase: if stopped {
                "Stopped"
            } else if status["phase"] == "Failed" {
                "Failed"
            } else {
                "Pending"
            }
            .into(),
            limit_bytes: set["spec"]["resources"]["limits"]["memory"]
                .as_str()
                .and_then(bytes),
            request_bytes: set["spec"]["resources"]["requests"]["memory"]
                .as_str()
                .and_then(bytes)
                .or_else(|| request(&set["spec"]["template"]["spec"]))
                .or_else(|| request(&set["spec"]["podTemplate"]["spec"])),
            ..Default::default()
        });
    }
    out.extend(demand(extra));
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
             timeout 5 sudo -n kubectl get battlegroupdirectorstats -n {} --request-timeout=3s -o go-template={} 2>/dev/null || true",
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
                if let Some(index) = key.parse::<u64>().ok().filter(|id| *id > 0) {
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
    fn matches_early_queue_by_owner_not_by_scale_name() {
        let mut extra = json!({"items":[
            {"kind":"ServerSetScale","metadata":{"name":"scale","ownerReferences":[{"kind":"ServerSet","uid":"owner"}]},"spec":{"replicas":1,"partitions":[71]}},
            {"kind":"BattleGroupDirectorStats","status":{"serverStates":{"71":{"players":{"online":{"actual":0,"inTransit":2,"inQueue":1,"inGracePeriod":3}}}}}}
        ]});
        let mut sets = json!({"items":[{"kind":"ServerSet","metadata":{"uid":"owner"},"spec":{"map":"CB_Dungeon_ThePit","dedicatedScaling":true,"resources":{"limits":{"memory":"3Gi"}}},"status":{"phase":"Initializing","pods":[{"partitionIndex":0}],"targetReplicas":1}}]});
        let data = map_snapshot(&Value::Null, &sets, &extra, &Value::Null);
        assert_eq!(data[0].phase, "Pending");
        assert_eq!(data[0].label.as_deref(), Some("The Pit"));
        assert_eq!(data[0].partition, Some(71));
        assert_eq!(data[0].mode, Some("On demand"));
        assert_eq!(data[0].request_bytes, None);
        assert_eq!(data[0].limit_bytes, Some(3 << 30));
        assert_eq!(
            (
                data[1].actual,
                data[1].queued,
                data[1].in_transit,
                data[1].in_grace_period
            ),
            (Some(0), Some(1), Some(2), Some(3))
        );
        extra["items"][0]["spec"]["partitions"] = json!([71, 72]);
        assert!(scale_part(&sets["items"][0], &extra).is_none());
        extra["items"][0]["spec"]["partitions"] = json!([71]);
        sets["items"][0]["metadata"]["uid"] = json!("replacement");
        assert!(scale_part(&sets["items"][0], &extra).is_none());
    }
    #[test]
    fn named_startup_pod_uses_only_assigned_partitions_and_demand() {
        let pods = json!({"items":[{"metadata":{"name":"starting",
            "ownerReferences":[{"kind":"ServerSet","uid":"owner"}]},
            "status":{"phase":"Pending"}}]});
        let mut sets = json!({"items":[{"kind":"ServerSet","metadata":{"uid":"owner"},
            "spec":{"map":"Survival_1"},"status":{"targetReplicas":1,
            "pods":[{"name":"starting","partitionIndex":"0"}]}}]});
        let mut extra = json!({"items":[
            {"kind":"ServerSetScale","metadata":{"ownerReferences":[{"kind":"ServerSet","uid":"owner"}]},
             "spec":{"replicas":1,"partitions":[0]}},
            {"kind":"BattleGroupDirectorStats","status":{"serverStates":{
                "0":{"players":{"online":{"actual":8}}},
                "17":{"players":{"online":{"actual":0}}}
            }}}
        ]});
        let pending = map_snapshot(&pods, &sets, &extra, &Value::Null);
        assert_eq!(pending.len(), 2);
        assert_eq!(pending[0].partition, None);
        assert_eq!(pending[1].partition, Some(17));
        assert_eq!(pending[1].actual, Some(0));
        extra["items"][0]["spec"]["partitions"] = json!([17]);
        let scaled = map_snapshot(&pods, &sets, &extra, &Value::Null);
        assert_eq!(scaled[0].partition, Some(17));
        sets["items"][0]["status"]["pods"][0]["partitionIndex"] = json!(19);
        let assigned = map_snapshot(&pods, &sets, &extra, &Value::Null);
        assert_eq!(assigned[0].partition, Some(19));
    }
    #[test]
    fn per_process_metrics_and_termination_are_distinct() {
        let pods = json!({"items":[{"metadata":{"name":"fixture","creationTimestamp":"2025-01-01T00:00:00Z"},"spec":{"containers":[{"name":"server","resources":{"requests":{"memory":"2Gi"},"limits":{"memory":"4Gi"}}}]},"status":{"phase":"Running","conditions":[{"type":"PodScheduled","status":"True","lastTransitionTime":"2025-01-01T00:01:00Z"}],"containerStatuses":[{"name":"server","restartCount":1,"lastState":{"terminated":{"reason":"Completed","exitCode":0}}}]}}]});
        let mut metrics = json!({"items":[{"metadata":{"name":"fixture"},"timestamp":chrono::Utc::now().to_rfc3339(),"containers":[{"name":"server","usage":{"memory":"512Mi"}}]}]});
        let m = &map_snapshot(&pods, &Value::Null, &Value::Null, &metrics)[0];
        assert_eq!(
            (m.memory_bytes, m.request_bytes, m.limit_bytes),
            (Some(512 << 20), Some(2 << 30), Some(4 << 30))
        );
        assert_eq!(m.exit_reason, Some("Clean exit"));
        assert!(m.scheduled_at.is_some());
        metrics["items"][0]["timestamp"] = json!("2024-12-31T23:00:00Z");
        let mut changed = pods.clone();
        changed["items"][0]["status"]["containerStatuses"][0]["lastState"]["terminated"] =
            json!({"reason":"OOMKilled","exitCode":137});
        let m = &map_snapshot(&changed, &Value::Null, &Value::Null, &metrics)[0];
        assert_eq!(m.exit_reason, Some("Out of memory"));
        assert_eq!(m.memory_bytes, None);
    }
    #[test]
    fn missing_capacity_does_not_invent_or_erase_queue_data() {
        let reading = parse_capacity("Q 0 8 3\nQ 44 0 1\nDONE");
        assert!(!reading.demand.contains_key(&0));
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
        let first = map_snapshot(&pods, &sets, &Value::Null, &Value::Null);
        assert!(first[0].memory_blocked);
        assert_eq!(first[0].partition, Some(44));
        assert_eq!(first[0].request_bytes, Some(14 << 30));
        pods["items"][0]["spec"]["nodeName"] = json!("test");
        assert!(!map_snapshot(&pods, &sets, &Value::Null, &Value::Null)[0].memory_blocked);
        pods["items"][0]["status"]["phase"] = json!("Succeeded");
        assert_eq!(
            map_snapshot(&pods, &sets, &Value::Null, &Value::Null)[0].phase,
            "Stopped"
        );
    }
}
