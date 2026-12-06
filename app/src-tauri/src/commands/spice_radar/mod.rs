//! On-demand, build- and rotation-scoped observation. No write API, setup,
//! worker, database migration, storage, or timer on the remote host.
mod transport;

use crate::dto::RemoteServerActionRequest;
use chrono::{DateTime, NaiveDateTime, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    hash::{DefaultHasher, Hash, Hasher},
    sync::Mutex,
    time::{Duration, Instant},
};

const ATLAS: &str =
    include_str!("../../../../../crates/dune-manager-core/data/spice-radar-layouts.json");
const CONTEXT: &str = include_str!("context.sh");
const LAYOUT: &str = include_str!("layout.sh");
const FIELDS: &str = include_str!("fields.sh");
const SQL: &str = include_str!("fields.sql");
const MAX_PITS: usize = 32;
// The SQL reads at most this many visible ledger rows plus one sentinel.
const COVERAGE_ROW_LIMIT: usize = 128;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Atlas {
    schema_version: u8,
    layouts: Vec<Layout>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Layout {
    build: String,
    layout: u16,
    activity_model: Option<String>,
    pits: Vec<Site>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Site {
    // A coordinate may be verified even when the exact 64-bit lookup key is
    // not. Such sites never participate in SQL or turn gray by absence.
    field_id: Option<String>,
    candidate_field_id: Option<String>,
    x: f64,
    y: f64,
}
impl Site {
    fn lookup(&self) -> Option<&str> {
        self.field_id
            .as_deref()
            .or(self.candidate_field_id.as_deref())
    }
}

fn atom(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
}

fn atlas(json: &str) -> Option<Atlas> {
    let a: Atlas = serde_json::from_str(json).ok()?;
    let mut unique = HashSet::new();
    if a.schema_version != 1
        || a.layouts.iter().any(|l| {
            let mut ids = HashSet::new();
            let mut positions = HashSet::new();
            !atom(&l.build)
                || !unique.insert((&l.build, l.layout))
                || l.pits.is_empty()
                || l.pits.len() > MAX_PITS
                || l.pits.iter().any(|p| {
                    (p.field_id.is_some() && p.candidate_field_id.is_some())
                        || p.lookup().is_some_and(|s| {
                            s.parse::<i64>()
                                .ok()
                                .is_none_or(|n| n.to_string() != s || !ids.insert(n))
                        })
                        || ![p.x, p.y].into_iter().all(|x| (0.0..1.0).contains(&x))
                        || !positions.insert((p.x.to_bits(), p.y.to_bits()))
                })
        })
    {
        return None;
    }
    Some(a)
}

pub(super) struct Cycle {
    build: String,
    dimension: u32,
    partition: u32,
    run: String,
    layout: u16,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
}

fn parse_cycle(text: &str, now: DateTime<Utc>) -> Option<Cycle> {
    // Accept repeat observations of the same metadata, never mix conflicting
    // startup records. All four context tokens are validated before reuse.
    let mut kv = HashMap::new();
    for line in text.lines() {
        let (k, v) = line.split_once(' ')?;
        if kv.insert(k, v).is_some_and(|old| old != v) {
            return None;
        }
    }
    let mut ctx = kv.get("context")?.split_whitespace();
    let build = ctx.next()?.to_string();
    let dimension = ctx.next()?.parse().ok()?;
    let partition = ctx.next()?.parse().ok()?;
    let run = ctx.next()?.to_string();
    let (runtime, id) = run.split_once("://")?;
    if ctx.next().is_some()
        || !atom(&build)
        || !matches!(runtime, "containerd" | "docker" | "cri-o")
        || id.len() != 64
        || !id.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return None;
    }
    let date = |k| {
        NaiveDateTime::parse_from_str(kv.get(k)?, "%Y.%m.%d-%H.%M.%S")
            .ok()
            .map(|d| d.and_utc())
    };
    let start = date("start")?;
    let end = date("end")?;
    let server_clock = kv.get("clock")?.parse::<i64>().ok()?;
    if now.timestamp().abs_diff(server_clock) > 60
        || start > now
        || end <= now
        || !(start.timestamp()..end.timestamp()).contains(&server_clock)
    {
        return None;
    }
    Some(Cycle {
        build,
        dimension,
        partition,
        run,
        layout: kv.get("layout")?.parse().ok()?,
        start,
        end,
    })
}

#[derive(Debug, Serialize, PartialEq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum State {
    Active,
    Inactive,
    Unknown,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Pit {
    id: String,
    x: f64,
    y: f64,
    state: State,
    activity_key: Option<String>,
    remaining_resource_units: Option<String>,
}
const XY_MASK: i64 = (1_i64 << 42) - 1;
type Occupancy = HashMap<i64, (i64, usize)>;
#[derive(Default)]
struct FieldBatch {
    fields: HashMap<String, Field>,
    clock: Option<FarmClock>,
    occupancy: Option<Occupancy>,
    over_budget: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarSnapshot {
    collected_at: String,
    layout_key: Option<String>,
    layout_label: Option<String>,
    valid_until: Option<String>,
    note: Option<String>,
    pits: Vec<Pit>,
}
fn iso(d: DateTime<Utc>) -> String {
    d.to_rfc3339_opts(SecondsFormat::Secs, true)
}
fn unavailable(note: &str) -> RadarSnapshot {
    RadarSnapshot {
        collected_at: iso(Utc::now()),
        layout_key: None,
        layout_label: None,
        valid_until: None,
        note: Some(note.to_owned()),
        pits: vec![],
    }
}

#[derive(Debug, Clone, Copy)]
struct Field {
    // Game-clock token, *not* a UTC timestamp nor guaranteed to change on a
    // respawn. Only calibrated layouts may additionally relate it to a cycle.
    token: u64,
    remaining: i64,
}

#[derive(Clone, Copy)]
struct FarmClock {
    origin: f64,
    downtime_us: i64,
    db_now: f64,
}
impl FarmClock {
    fn in_cycle(self, token: u64, cycle: &Cycle, now: DateTime<Utc>) -> bool {
        let now = now.timestamp_millis() as f64 / 1000.;
        let earliest = self.origin + f64::from_bits(token);
        let latest = earliest + self.downtime_us as f64 / 1_000_000.;
        (self.db_now - now).abs() <= 60.0
            && self.downtime_us >= 0
            && self.origin > 0.
            && earliest >= cycle.start.timestamp() as f64
            && latest <= now.min(self.db_now)
            && latest < cycle.end.timestamp() as f64
    }
}
fn observations(
    text: &str,
    layout: &Layout,
    cycle: &Cycle,
    now: DateTime<Utc>,
) -> Option<FieldBatch> {
    let mut rows = text.lines().collect::<Vec<_>>();
    if rows.pop() != Some("radar-complete")
        || rows.len() > 2 * layout.pits.len() + 2
        || !(cycle.start..cycle.end).contains(&now)
    {
        return None;
    }
    let mut found = HashMap::new();
    let mut clock = None;
    let mut occupied = Occupancy::new();
    let covered = if rows.last() == Some(&"coverage-complete") {
        rows.pop();
        true
    } else {
        false
    };
    let over_budget = if !covered && rows.last() == Some(&"coverage-over-budget") {
        rows.pop();
        true
    } else {
        false
    };
    for line in rows {
        let mut cols = line.split('|');
        let id = cols.next()?;
        if id == "occupied" && covered {
            let xy = cols.next()?.parse::<i64>().ok()?;
            let min_id = cols.next()?.parse::<i64>().ok()?;
            let count = cols.next()?.parse::<usize>().ok()?;
            if cols.next().is_some()
                || min_id & XY_MASK != xy
                || !(1..=COVERAGE_ROW_LIMIT).contains(&count)
                || !layout.pits.iter().any(|s| {
                    s.candidate_field_id
                        .as_ref()
                        .and_then(|s| s.parse::<i64>().ok())
                        .is_some_and(|id| id & XY_MASK == xy)
                })
                || occupied.insert(xy, (min_id, count)).is_some()
            {
                return None;
            }
            continue;
        }
        if id == "clock" && layout.activity_model.as_deref() == Some("boundedUniverseClock") {
            if clock.is_some() {
                return None;
            }
            let c = FarmClock {
                origin: cols.next()?.parse().ok()?,
                downtime_us: cols.next()?.parse().ok()?,
                db_now: cols.next()?.parse().ok()?,
            };
            if !c.origin.is_finite() || !c.db_now.is_finite() || cols.next().is_some() {
                return None;
            }
            clock = Some(c);
            continue;
        }
        let spawn = cols.next()?.parse::<f64>().ok()?;
        let remaining = cols.next()?.parse::<i64>().ok()?;
        if cols.next().is_some()
            || remaining < 0
            || !spawn.is_finite()
            || spawn < 0.0
            || !layout.pits.iter().any(|s| s.lookup() == Some(id))
        {
            return None;
        }
        if found
            .insert(
                id.to_owned(),
                Field {
                    token: spawn.to_bits(),
                    remaining,
                },
            )
            .is_some()
        {
            return None;
        }
    }
    // Contradiction within what should be a single snapshot means unknown,
    // not a vacant location. Do not infer absence from truncated streams.
    if covered {
        if occupied.values().map(|(_, count)| count).sum::<usize>() > COVERAGE_ROW_LIMIT
            || layout
                .pits
                .iter()
                .filter_map(|s| s.candidate_field_id.as_ref())
                .any(|s| {
                    let id = s.parse::<i64>().expect("validated atlas");
                    match occupied.get(&(id & XY_MASK)) {
                        Some((min, _)) if *min == id => !found.contains_key(s),
                        Some((min, count)) if *min < id && *count > 1 => false,
                        _ => found.contains_key(s),
                    }
                })
        {
            return None;
        }
    }
    Some(FieldBatch {
        fields: found,
        clock,
        occupancy: covered.then_some(occupied),
        over_budget,
    })
}

// At most one prior good snapshot for the selected tab. Taking it before
// touching the VM discards it on any failed/incomplete/unsupported read.
struct Previous {
    scope: u64,
    seen: Instant,
    fields: HashMap<String, Field>,
    active: HashMap<String, String>,
    occupancy: Option<Occupancy>,
    coverage_retry: Option<Instant>,
}
static PREVIOUS: Mutex<Option<Previous>> = Mutex::new(None);

fn observe(
    scope: u64,
    now: Instant,
    generation: i64,
    fields: HashMap<String, Field>,
    previous: Option<Previous>,
) -> Previous {
    let old = previous.as_ref().filter(|p| {
        p.scope == scope && now.saturating_duration_since(p.seen) <= Duration::from_secs(90)
    });
    let mut active = HashMap::new();
    if let Some(old) = old {
        for (id, f) in fields.iter().filter(|(_, f)| f.remaining > 0) {
            let prior = old.fields.get(id);
            let continuous = prior.is_some_and(|p| {
                p.token == f.token && p.remaining >= f.remaining && p.remaining > 0
            });
            if let Some(key) = old.active.get(id).filter(|_| continuous) {
                active.insert(id.clone(), key.clone());
            } else if prior.is_none_or(|p| p.remaining == 0)
                || prior.is_some_and(|p| p.token == f.token && p.remaining > f.remaining)
            {
                // Latest balance alone may be retained. A new deposit after
                // observed absence/depletion, or harvesting in this same
                // cycle, is evidence. Never assume that 1/5 must be active.
                active.insert(id.clone(), format!("{:x}-{generation}", f.token));
            }
        }
    }
    Previous {
        scope,
        seen: now,
        fields,
        active,
        occupancy: None,
        coverage_retry: None,
    }
}
fn classify(p: &Previous, id: &str) -> (State, Option<String>) {
    match (p.fields.get(id), p.active.get(id)) {
        (Some(f), Some(token)) if f.remaining > 0 => (State::Active, Some(token.clone())),
        (Some(f), None) if f.remaining > 0 => (State::Unknown, None),
        _ => (State::Inactive, None),
    }
}
fn site_reading(p: Option<&Previous>, s: &Site) -> (State, Option<String>) {
    let Some((p, id)) = p.zip(s.lookup()) else {
        return (State::Unknown, None);
    };
    let reading = classify(p, id);
    // A descending deposit at a candidate's exact location can be confirmed.
    // Absence at its assumed height cannot rule out another ID at that site.
    if s.field_id.is_none() {
        let n = id.parse::<i64>().expect("validated atlas");
        return match p.occupancy.as_ref().map(|o| o.get(&(n & XY_MASK))) {
            Some(None) => (State::Inactive, None), // all heights proven empty
            // A complete ledger can also confirm that the sole matching row
            // is depleted. The parser requires that exact row to be present.
            Some(Some((only, 1))) if *only == n => reading,
            // Without full coverage, an actual independently calibrated
            // positive still counts; a missing candidate never proves absence.
            None if reading.0 == State::Active => reading,
            _ => (State::Unknown, None),
        };
    }
    reading
}

fn fields_script(c: &Cycle, l: &Layout, try_coverage: bool) -> String {
    let ids = l
        .pits
        .iter()
        .filter_map(Site::lookup)
        .collect::<Vec<_>>()
        .join(",");
    let clock = l.activity_model.as_deref() == Some("boundedUniverseClock");
    let xys = l
        .pits
        .iter()
        .filter_map(|s| s.candidate_field_id.as_deref())
        .map(|s| (s.parse::<i64>().expect("validated atlas") & XY_MASK).to_string())
        .collect::<Vec<_>>()
        .join(",");
    let coverage = try_coverage && !xys.is_empty();
    format!("{CONTEXT}\nEXPECTED_RUN='{}'\nEXPECTED_BUILD='{}'\nEXPECTED_PART={}\nEXPECTED_DIM={}\nFIELD_IDS='{{{ids}}}'\nFIELD_MAP='DeepDesert'\nNEED_CLOCK={clock}\nSPATIAL_XYS='{{{xys}}}'\nNEED_COVERAGE={coverage}\n{FIELDS}\n{SQL}\nRADAR_SQL\n",c.run,c.build,c.partition,c.dimension)
}

#[tauri::command]
pub async fn remote_spice_radar(
    request: RemoteServerActionRequest,
) -> Result<RadarSnapshot, String> {
    static SINGLE_FLIGHT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let Ok(_permit) = SINGLE_FLIGHT.try_acquire() else {
        return Ok(unavailable("Another radar read is in progress."));
    };
    let previous = PREVIOUS
        .lock()
        .map_err(|_| "Radar state is unavailable.")?
        .take();
    let a = atlas(ATLAS).ok_or("The bundled Spice Radar atlas is invalid.")?;
    if a.layouts.is_empty() {
        return Ok(unavailable(
            "No game layouts have verified large-pit coordinates in this build of the manager.",
        ));
    }
    let info = match transport::probe(&request, format!("{CONTEXT}\n{LAYOUT}\n")).await {
        Ok(v) => v,
        Err(e) => return Ok(unavailable(e)),
    };
    let Some(c) = parse_cycle(&info, Utc::now()) else {
        return Ok(unavailable(
            "The current Deep Desert rotation could not be confirmed.",
        ));
    };
    let mut key = DefaultHasher::new();
    (
        &request.host,
        request.port,
        &request.user,
        &request.namespace,
        &request.battlegroup_name,
    )
        .hash(&mut key);
    (
        &c.build,
        c.layout,
        c.dimension,
        c.partition,
        &c.run,
        c.start,
        c.end,
    )
        .hash(&mut key);
    let l = a
        .layouts
        .iter()
        .find(|l| l.build == c.build && l.layout == c.layout);
    let mut snapshot = RadarSnapshot {
        collected_at: iso(Utc::now()),
        valid_until: Some(iso(c.end)),
        layout_key: Some(format!("{:016x}", key.finish())),
        layout_label: Some(format!("Layout {:02}", c.layout)),
        note: None,
        pits: Vec::new(),
    };
    let Some(l) = l else {
        snapshot.note = Some("No verified large-pit atlas for this game build and layout.".into());
        return Ok(snapshot);
    };
    let mut readings = None;
    if l.pits.iter().any(|p| p.lookup().is_some())
        && matches!(
            l.activity_model.as_deref(),
            Some("observedBalanceTransitions" | "boundedUniverseClock")
        )
    {
        let retry = previous
            .as_ref()
            .filter(|p| p.scope == key.finish())
            .and_then(|p| p.coverage_retry)
            .filter(|t| *t > Instant::now());
        match transport::probe(&request, fields_script(&c, l, retry.is_none())).await {
            Ok(rows) => {
                let now = Utc::now();
                readings = observations(&rows, l, &c, now).map(|batch| {
                    let mut s = observe(
                        key.finish(),
                        Instant::now(),
                        now.timestamp_millis(),
                        batch.fields,
                        previous,
                    );
                    s.occupancy = batch.occupancy;
                    s.coverage_retry = if batch.over_budget {
                        Some(Instant::now() + Duration::from_secs(15 * 60))
                    } else {
                        retry
                    };
                    if let Some(clock) = batch.clock {
                        for (id, f) in &s.fields {
                            if f.remaining > 0 && clock.in_cycle(f.token, &c, now) {
                                s.active
                                    .entry(id.clone())
                                    .or_insert_with(|| format!("{:x}", f.token));
                            }
                        }
                    }
                    s
                });
            }
            Err(reason) => snapshot.note = Some(reason.into()),
        }
    } else {
        snapshot.note = Some(
            "Large-pit locations are known. Live activity has not been verified on this build."
                .into(),
        );
    }
    if Utc::now() >= c.end {
        return Ok(unavailable("A new Deep Desert rotation is starting."));
    }
    if readings.is_none() && snapshot.note.is_none() {
        snapshot.note =
            Some("Field activity could not be verified; these sites have unknown status.".into());
    }
    for p in &l.pits {
        let (state, activity_key) = site_reading(readings.as_ref(), p);
        let remaining_resource_units = if state == State::Active {
            p.lookup()
                .and_then(|id| readings.as_ref()?.fields.get(id))
                .map(|f| f.remaining.to_string())
        } else {
            None
        };
        snapshot.pits.push(Pit {
            id: p
                .lookup()
                .map(str::to_owned)
                .unwrap_or_else(|| format!("site-{:x}-{:x}", p.x.to_bits(), p.y.to_bits())),
            x: p.x,
            y: p.y,
            state,
            activity_key,
            remaining_resource_units,
        });
    }
    if let Some(reading) = readings.as_ref() {
        if l.pits
            .iter()
            .zip(&snapshot.pits)
            .any(|(s, p)| s.field_id.is_none() && p.state == State::Unknown)
        {
            let note = if reading.coverage_retry.is_some() {
                "The resource ledger is over the safe read limit. Unconfirmed pits stay unknown."
            } else {
                "Some pits could not be matched to a confirmed current field. Their status is unknown."
            };
            snapshot.note = Some(note.into());
        } else if snapshot.pits.iter().any(|p| p.state == State::Unknown) {
            snapshot.note = Some(
                "Waiting for a current-cycle field change before marking an unconfirmed pit active."
                    .into(),
            );
        }
    }
    *PREVIOUS.lock().map_err(|_| "Radar state is unavailable.")? = readings;
    snapshot.collected_at = iso(Utc::now());
    Ok(snapshot)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn now() -> DateTime<Utc> {
        DateTime::from_timestamp(1_893_542_400, 0).unwrap()
    } // Jan 2030
    fn context() -> String {
        format!("context 12345-0-shipping 0 10 containerd://{}\nclock {}\nlayout 05\nstart 2030.01.01-00.00.00\nend 2030.01.08-00.00.00",
            "a".repeat(64),now().timestamp())
    }
    fn sample() -> Layout {
        Layout {
            build: "12345-0-shipping".into(),
            layout: 5,
            activity_model: Some("observedBalanceTransitions".into()),
            pits: vec![
                Site {
                    field_id: Some("9007199254740993".into()),
                    candidate_field_id: None,
                    x: 0.54,
                    y: 0.25,
                },
                Site {
                    field_id: Some("9007199254740994".into()),
                    candidate_field_id: None,
                    x: 0.22,
                    y: 0.14,
                },
            ],
        }
    }
    #[test]
    fn pins_need_exact_integer_ids_and_unique_coordinates() {
        let row = r#"{"fieldId":"9007199254740993","x":0.5,"y":0.6}"#;
        let source = format!(
            r#"{{"schemaVersion":1,"layouts":[{{"build":"test","layout":3,"pits":[{row}]}}]}}"#
        );
        assert!(atlas(&source).is_some());
        for broken in [
            source.replace(row, &format!("{row},{row}")),
            source.replace("0.5", "1.01"),
            source.replace("9007199254740993", "bad"),
            source.replace("\"9007199254740993\"", "9007199254740993"),
        ] {
            assert!(atlas(&broken).is_none());
        }
        assert!(atlas(ATLAS).is_some());
    }
    #[test]
    fn cycle_must_be_current_unambiguous_and_trusted() {
        let input = context();
        assert_eq!(parse_cycle(&input, now()).unwrap().layout, 5);
        for bad in [
            input.replace("end 2030.01.08", "end 2029.12.01"),
            input.replace("start ", "other "),
            format!("{input}\nlayout 06"),
            input.replace("containerd://", "'"),
            input.replace(&format!("clock {}", now().timestamp()), "clock 0"),
        ] {
            assert!(parse_cycle(&bad, now()).is_none());
        }
    }
    #[test]
    fn incomplete_duplicate_or_wrong_instance_rows_do_not_turn_other_pits_inactive() {
        let l = sample();
        let c = parse_cycle(&context(), now()).unwrap();
        let id = l.pits[0].field_id.as_ref().unwrap();
        let row = format!("{id}|{}|1200", now().timestamp());
        assert!(observations(&row, &l, &c, now()).is_none());
        assert!(observations(&format!("{row}\n{row}\nradar-complete"), &l, &c, now()).is_none());
        assert!(observations("1|0|1\nradar-complete", &l, &c, now()).is_none());
        assert!(observations("radar-complete", &l, &c, c.end).is_none());
        assert!(observations("radar-complete", &l, &c, now())
            .unwrap()
            .fields
            .is_empty());
    }
    #[test]
    fn require_current_cycle_evidence_not_utc_shaped_tokens_or_a_positive_balance() {
        let start = Instant::now();
        let rows = |remaining| {
            HashMap::from([(
                "pit".to_string(),
                Field {
                    token: 1,
                    remaining,
                },
            )])
        };
        let mut snap = observe(1, start, 100, rows(300), None);
        assert_eq!(classify(&snap, "pit"), (State::Unknown, None));
        assert_eq!(classify(&snap, "other"), (State::Inactive, None));
        snap = observe(1, start, 101, rows(300), Some(snap));
        assert_eq!(classify(&snap, "pit"), (State::Unknown, None));
        snap = observe(1, start, 102, rows(270), Some(snap));
        let active = classify(&snap, "pit");
        assert_eq!(active.0, State::Active);
        snap = observe(1, start, 103, rows(270), Some(snap));
        assert_eq!(classify(&snap, "pit"), active);
        snap = observe(1, start, 104, rows(0), Some(snap));
        assert_eq!(classify(&snap, "pit"), (State::Inactive, None));
        snap = observe(1, start, 105, rows(300), Some(snap));
        assert_eq!(classify(&snap, "pit").0, State::Active);
        assert_ne!(classify(&snap, "pit").1, active.1);
        snap = observe(2, start, 106, rows(270), Some(snap));
        assert_eq!(classify(&snap, "pit").0, State::Unknown);
        snap = observe(
            2,
            start + Duration::from_secs(91),
            107,
            rows(260),
            Some(snap),
        );
        assert_eq!(classify(&snap, "pit").0, State::Unknown);
    }
    #[test]
    fn full_clock_interval_must_fit_between_rotation_start_and_capture() {
        let c = parse_cycle(&context(), now()).unwrap();
        let good = FarmClock {
            origin: (c.start.timestamp() - 1000) as f64,
            downtime_us: 60_000_000,
            db_now: now().timestamp() as f64,
        };
        assert!(good.in_cycle(1100f64.to_bits(), &c, now()));
        assert!(!good.in_cycle(900f64.to_bits(), &c, now()));
        assert!(!good.in_cycle(
            (now().timestamp() as f64 - good.origin - 1.).to_bits(),
            &c,
            now()
        ));
        assert!(!FarmClock {
            downtime_us: -1,
            ..good
        }
        .in_cycle(1100f64.to_bits(), &c, now()));
        assert!(!FarmClock {
            db_now: good.db_now + 70.,
            ..good
        }
        .in_cycle(1100f64.to_bits(), &c, now()));
    }
    #[test]
    fn unverified_height_can_never_prove_inactivity() {
        let site = Site {
            field_id: None,
            candidate_field_id: Some("1".into()),
            x: 0.4,
            y: 0.3,
        };
        let mut s = Previous {
            scope: 1,
            seen: Instant::now(),
            fields: HashMap::new(),
            active: HashMap::new(),
            occupancy: None,
            coverage_retry: None,
        };
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
        s.fields.insert(
            "1".into(),
            Field {
                token: 5,
                remaining: 2500,
            },
        );
        s.active.insert("1".into(), "confirmed".into());
        assert_eq!(
            site_reading(Some(&s), &site),
            (State::Active, Some("confirmed".into()))
        );
        s.active.clear();
        s.fields.clear();
        s.occupancy = Some(HashMap::new());
        assert_eq!(site_reading(Some(&s), &site), (State::Inactive, None));
        s.occupancy
            .as_mut()
            .unwrap()
            .insert(1, ((1i64 << 42) + 1, 1));
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
        s.active.insert("1".into(), "confirmed".into());
        s.fields.insert(
            "1".into(),
            Field {
                token: 1,
                remaining: 12345,
            },
        );
        s.occupancy.as_mut().unwrap().insert(1, (1, 2));
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
        s.fields.get_mut("1").unwrap().remaining = 0;
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
        s.occupancy.as_mut().unwrap().insert(1, (1, 1));
        assert_eq!(site_reading(Some(&s), &site), (State::Inactive, None));
    }
    #[test]
    fn ledger_coverage_requires_complete_marker_and_unambiguous_snapshot() {
        let mut l = sample();
        let candidate = l.pits[0].field_id.take().unwrap();
        l.pits[0].candidate_field_id = Some(candidate.clone());
        let n = candidate.parse::<i64>().unwrap();
        let xy = n & XY_MASK;
        let c = parse_cycle(&context(), now()).unwrap();
        let read = |text: &str| observations(text, &l, &c, now());
        assert!(read("coverage-over-budget\nradar-complete")
            .unwrap()
            .occupancy
            .is_none());
        assert!(read("coverage-complete\nradar-complete")
            .unwrap()
            .occupancy
            .unwrap()
            .is_empty());
        let marker = format!("occupied|{xy}|{n}|1");
        assert!(read(&format!("{marker}\nradar-complete")).is_none());
        assert!(read(&format!("{marker}\ncoverage-over-budget\nradar-complete")).is_none());
        assert!(read(&format!("{marker}\ncoverage-complete\nradar-complete")).is_none());
        assert!(read(&format!(
            "{candidate}|1|200\ncoverage-complete\nradar-complete"
        ))
        .is_none());
        assert!(read(&format!(
            "{marker}\n{marker}\ncoverage-complete\nradar-complete"
        ))
        .is_none());
        assert!(read(&format!(
            "{candidate}|1|200\n{marker}\ncoverage-complete\nradar-complete"
        ))
        .is_some());
        assert!(read(&format!(
            "occupied|{xy}|{}|1\ncoverage-complete\nradar-complete",
            n + 1
        ))
        .is_none());
        let n2 = (n & XY_MASK) | (1_i64 << 42);
        assert_ne!(n2, n);
        assert!(read(&format!(
            "occupied|{xy}|{n2}|{COVERAGE_ROW_LIMIT}\ncoverage-complete\nradar-complete"
        ))
        .is_some());
        assert!(read(&format!(
            "occupied|{xy}|{n2}|{}\ncoverage-complete\nradar-complete",
            COVERAGE_ROW_LIMIT + 1
        ))
        .is_none());
    }
    #[test]
    fn xy_matching_preserves_the_low_bits_at_signed_bigint_extremes() {
        for n in [
            i64::MIN,
            i64::MIN + 1,
            -4398046511105,
            -1,
            0,
            1,
            4398046511104,
            i64::MAX,
        ] {
            let b = n >> 42;
            assert_eq!((b << 42) | (n & XY_MASK), n);
        }
    }
    /// Intentionally excluded from every default validation path. Makes just
    /// one read-only production snapshot; never opens the dashboard, polls,
    /// modifies data, or prints the profile, raw IDs, coordinates, or log.
    #[tokio::test]
    #[ignore = "explicit approval, healthy live server and a private profile required"]
    async fn approved_single_snapshot() {
        assert_eq!(
            std::env::var("DUNE_RADAR_APPROVED").as_deref(),
            Ok("1"),
            "requires explicit approval"
        );
        let profile = std::env::var("DUNE_RADAR_PROFILE_JSON")
            .expect("Supply the approved request as a private process environment variable");
        let request: RemoteServerActionRequest = serde_json::from_str(&profile)
            .unwrap_or_else(|_| panic!("Invalid private request fields"));
        let result = remote_spice_radar(request)
            .await
            .expect("Radar task failed");
        println!(
            "Layout: {}. {}",
            result.layout_label.as_deref().unwrap_or("Unavailable"),
            result.note.as_deref().unwrap_or("")
        );
        let mut states = HashMap::new();
        for pit in &result.pits {
            let row = char::from(b'I' - (pit.y * 9.0).floor() as u8);
            let col = (pit.x * 9.0).floor() as u8 + 1;
            let cell = format!("{row}{col}");
            println!("{}: {:?}", cell, pit.state);
            states.insert(cell, pit.state);
        }
        assert!(!result.pits.is_empty(), "No verified layout returned");
        if let Ok(expected) = std::env::var("DUNE_RADAR_EXPECT_ACTIVE") {
            assert!(
                states.get(&expected) == Some(&State::Active),
                "Expected active sector was not confirmed"
            );
        }
        if let Ok(expected) = std::env::var("DUNE_RADAR_EXPECT_INACTIVE") {
            for sector in expected.split(',') {
                assert_eq!(
                    states.get(sector),
                    Some(&State::Inactive),
                    "Expected inactive sector {sector} was not confirmed"
                );
            }
        }
    }
    #[test]
    fn static_read_guards_do_not_depend_on_client_supplied_values() {
        let cmd = fields_script(&parse_cycle(&context(), now()).unwrap(), &sample(), true);
        for guard in [
            "BEGIN TRANSACTION READ ONLY",
            "lock_timeout = '1s'",
            "statement_timeout = '5s'",
            "SET LOCAL enable_seqscan = off",
            "\\if :compatible",
            "ROLLBACK;",
            "default_transaction_read_only=on",
            "WHERE field_id = ANY",
            "map = :'map' AND dimension_index = :'dim'::integer",
            "FIELD_MAP='DeepDesert'",
            "MATERIALIZED",
            "ORDER BY field_id, map, dimension_index",
            "coverage-over-budget",
            "FIELD_IDS='{9007199254740993,9007199254740994}'",
        ] {
            assert!(cmd.contains(guard), "{guard}");
        }
        assert!(cmd.contains(&format!("LIMIT {}", COVERAGE_ROW_LIMIT + 1)));
        assert!(cmd.contains(&format!(
            "count(*) < {} AS complete",
            COVERAGE_ROW_LIMIT + 1
        )));
    }
    #[test]
    fn shell_arguments_must_be_validated_atoms() {
        assert!(transport::dns_name("dedicated.example.test"));
        for bad in [
            "",
            "-flag",
            "one;echo",
            "one\ntwo",
            "foo bar",
            "a..b",
            "a/b",
            "test-$ENV",
            "o'hare",
        ] {
            assert!(!transport::dns_name(bad));
        }
    }
}
