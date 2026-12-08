//! On-demand, build- and rotation-scoped observation. No write API, setup,
//! worker, database migration, storage, or timer on the remote host.
mod storm;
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
const OFF_ATLAS_LIMIT: usize = 8;
// Reviewed baked totals for the pinned game build. Amounts alone do not prove
// the type, position, or live state of a saved deposit.
const OFF_ATLAS_BUILD: &str = "2196818-0-shipping";
const MEDIUM_FIELD_CAPACITY: i64 = 150_000;
const LARGE_FIELD_CAPACITY: i64 = 2_500_000;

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
    // not. For those sites, a complete snapshot can resolve a unique height.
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

fn can_check_off_atlas(layout: &Layout) -> bool {
    layout.build == OFF_ATLAS_BUILD
        && layout.activity_model.as_deref() == Some("boundedUniverseClock")
        && !layout.pits.is_empty()
        && layout.pits.iter().all(|site| site.lookup().is_some())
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
            let mut horizontal_keys = HashSet::new();
            let mut positions = HashSet::new();
            !atom(&l.build)
                || !unique.insert((&l.build, l.layout))
                || l.pits.is_empty()
                || l.pits.len() > MAX_PITS
                || l.pits.iter().any(|p| {
                    (p.field_id.is_some() && p.candidate_field_id.is_some())
                        || p.lookup().is_some_and(|s| {
                            s.parse::<i64>().ok().is_none_or(|n| {
                                n.to_string() != s || !horizontal_keys.insert(n & XY_MASK)
                            })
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
    server_clock: i64,
}

fn parse_cycle(text: &str, now: DateTime<Utc>) -> Option<Cycle> {
    // Accept repeat observations of the same metadata, never mix conflicting
    // startup records. All four context tokens are validated before reuse.
    let mut kv = HashMap::new();
    for line in text.lines() {
        let (k, v) = line
            .split_once(' ')
            .map_or((line, None), |(k, v)| (k, Some(v)));
        if storm::is_weather_key(k) {
            continue;
        }
        let v = v?;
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
        server_clock,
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
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OffAtlasCandidate {
    id: String,
    sectors: Vec<String>,
    remaining_resource_units: String,
}

const XY_MASK: i64 = (1_i64 << 42) - 1;
type Occupancy = HashMap<i64, (i64, usize)>;
struct OffAtlasRecord {
    field_id: i64,
    token: u64,
    remaining: i64,
}
#[derive(Default)]
struct FieldBatch {
    fields: HashMap<String, Field>,
    clock: Option<FarmClock>,
    occupancy: Option<Occupancy>,
    over_budget: bool,
    off_atlas: Vec<OffAtlasRecord>,
    off_atlas_over_budget: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RadarSnapshot {
    collected_at: String,
    layout_key: Option<String>,
    layout_label: Option<String>,
    valid_until: Option<String>,
    last_storm_started_at: Option<String>,
    storm_log_status: storm::StormLogStatus,
    note: Option<String>,
    pits: Vec<Pit>,
    off_atlas_candidates: Vec<OffAtlasCandidate>,
}
fn iso(d: DateTime<Utc>) -> String {
    d.to_rfc3339_opts(SecondsFormat::Secs, true)
}
fn iso_ms(d: DateTime<Utc>) -> String {
    d.to_rfc3339_opts(SecondsFormat::Millis, true)
}
fn unavailable(note: &str) -> RadarSnapshot {
    RadarSnapshot {
        collected_at: iso_ms(Utc::now()),
        layout_key: None,
        layout_label: None,
        valid_until: None,
        last_storm_started_at: None,
        storm_log_status: storm::StormLogStatus::Unavailable,
        note: Some(note.to_owned()),
        pits: vec![],
        off_atlas_candidates: vec![],
    }
}

#[derive(Debug, Clone, Copy)]
struct Field {
    // Game-clock token, *not* a UTC timestamp nor guaranteed to change on a
    // respawn. Only calibrated layouts may additionally relate it to a cycle.
    token: u64,
    remaining: i64,
    // An alternate height is visible only when the bounded ledger completed.
    covered_height: bool,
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
        || rows.len() > 3 * layout.pits.len() + 2 + OFF_ATLAS_LIMIT
        || !(cycle.start..cycle.end).contains(&now)
    {
        return None;
    }
    let mut found = HashMap::new();
    let mut clock = None;
    let mut occupied = Occupancy::new();
    let mut alternate_heights = HashMap::new();
    let known_xys: HashSet<i64> = layout
        .pits
        .iter()
        .filter_map(Site::lookup)
        .filter_map(|id| id.parse::<i64>().ok())
        .map(|id| id & XY_MASK)
        .collect();
    let mut off_atlas = Vec::new();
    let mut off_atlas_ids = HashSet::new();
    let mut off_atlas_over_budget = false;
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
        let mut id = cols.next()?;
        if matches!(id, "off-atlas" | "off-atlas-over-budget") {
            if !covered || !can_check_off_atlas(layout) || off_atlas_over_budget {
                return None;
            }
            if id == "off-atlas-over-budget" {
                if cols.next().is_some() || !off_atlas.is_empty() {
                    return None;
                }
                off_atlas_over_budget = true;
            } else {
                let id = cols.next()?;
                let field_id = id.parse::<i64>().ok()?;
                let spawn = cols.next()?.parse::<f64>().ok()?;
                let remaining = cols.next()?.parse::<i64>().ok()?;
                if cols.next().is_some()
                    || id != field_id.to_string()
                    || known_xys.contains(&(field_id & XY_MASK))
                    || !spawn.is_finite()
                    || spawn < 0.0
                    || !(MEDIUM_FIELD_CAPACITY + 1..=LARGE_FIELD_CAPACITY).contains(&remaining)
                    || off_atlas.len() >= OFF_ATLAS_LIMIT
                    || !off_atlas_ids.insert(field_id)
                {
                    return None;
                }
                off_atlas.push(OffAtlasRecord {
                    field_id,
                    token: spawn.to_bits(),
                    remaining,
                });
            }
            continue;
        }
        if id == "occupied" && covered {
            let xy = cols.next()?.parse::<i64>().ok()?;
            let min_id = cols.next()?.parse::<i64>().ok()?;
            let count = cols.next()?.parse::<usize>().ok()?;
            if cols.next().is_some()
                || min_id & XY_MASK != xy
                || !(1..=COVERAGE_ROW_LIMIT).contains(&count)
                || !known_xys.contains(&xy)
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
        let covered_height = id == "covered-field";
        if covered_height {
            if !covered {
                return None;
            }
            let xy = cols.next()?.parse::<i64>().ok()?;
            id = cols.next()?;
            let n = id.parse::<i64>().ok()?;
            if n.to_string() != id
                || n & XY_MASK != xy
                || layout.pits.iter().any(|s| s.lookup() == Some(id))
                || alternate_heights.insert(xy, n).is_some()
            {
                return None;
            }
        }
        let spawn = cols.next()?.parse::<f64>().ok()?;
        let remaining = cols.next()?.parse::<i64>().ok()?;
        if cols.next().is_some()
            || remaining < 0
            || !spawn.is_finite()
            || spawn < 0.0
            || (!covered_height && !layout.pits.iter().any(|s| s.lookup() == Some(id)))
        {
            return None;
        }
        if found
            .insert(
                id.to_owned(),
                Field {
                    token: spawn.to_bits(),
                    remaining,
                    covered_height,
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
            || alternate_heights
                .iter()
                .any(|(xy, id)| occupied.get(xy) != Some(&(*id, 1)))
            || layout.pits.iter().filter_map(Site::lookup).any(|s| {
                let id = s.parse::<i64>().expect("validated atlas");
                let xy = id & XY_MASK;
                match occupied.get(&xy) {
                    Some((min, _)) if *min == id => !found.contains_key(s),
                    Some((other, 1)) => {
                        found.contains_key(s) || alternate_heights.get(&xy) != Some(other)
                    }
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
        off_atlas,
        off_atlas_over_budget,
    })
}

fn possible_sectors(field_id: i64) -> Vec<String> {
    const AXIS_BITS: u32 = 21;
    const PERIOD: i64 = 1 << (AXIS_BITS - 1);
    const MASK: i64 = (1 << AXIS_BITS) - 1;
    const MAP_MIN: i64 = -1_270_000;
    const MAP_MAX: i64 = 1_168_400;
    let axis = |raw: i64| {
        let remainder = raw & (PERIOD - 1);
        let negative = raw & PERIOD != 0;
        let wraps = if negative { [-2, -1, 0] } else { [0, 1, 2] };
        wraps
            .into_iter()
            .map(move |wrap| remainder + wrap * PERIOD)
            // The sign is taken before quantization, so a negative value can
            // round to zero. Include that edge without mixing other signs.
            .filter(move |value| (MAP_MIN..MAP_MAX).contains(value) && (!negative || *value <= 0))
            .map(|value| ((value - MAP_MIN) * 9 / (MAP_MAX - MAP_MIN)) as u8)
    };
    let mut sectors = Vec::new();
    // Funcom stores 20 coordinate bits and a separate sign bit. List every
    // in-bounds alias with that sign, not a single decoded coordinate.
    for y in axis((field_id >> AXIS_BITS) & MASK) {
        for x in axis(field_id & MASK) {
            sectors.push(format!("{}{}", char::from(b'I' - y), x + 1));
        }
    }
    sectors
}

fn off_atlas_candidates(
    batch: &FieldBatch,
    cycle: &Cycle,
    now: DateTime<Utc>,
) -> Vec<OffAtlasCandidate> {
    let Some(clock) = batch.clock else {
        return Vec::new();
    };
    let mut same_xy = HashMap::<i64, usize>::new();
    for row in &batch.off_atlas {
        *same_xy.entry(row.field_id & XY_MASK).or_default() += 1;
    }
    // Candidates are only projected into this response. No cross-refresh
    // cache, automatic pin insertion or promotion to a confirmed active pit.
    batch
        .off_atlas
        .iter()
        .filter(|row| {
            same_xy.get(&(row.field_id & XY_MASK)) == Some(&1)
                && clock.in_cycle(row.token, cycle, now)
        })
        .filter_map(|row| {
            let sectors = possible_sectors(row.field_id);
            (!sectors.is_empty()).then(|| OffAtlasCandidate {
                id: format!("saved-field-{:016x}", row.field_id as u64),
                sectors,
                remaining_resource_units: row.remaining.to_string(),
            })
        })
        .collect()
}

// At most one prior good snapshot for the selected tab. Taking it before
// touching the VM discards it on any failed/incomplete/unsupported read.
struct Previous {
    scope: u64,
    seen: Instant,
    fields: HashMap<String, Field>,
    active: HashMap<String, String>,
    // Confirm only fresh depletion of a previously observed event. A missing
    // ledger row (including a complete empty ledger) proves no runtime state.
    depleted: HashSet<String>,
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
    let mut depleted = HashSet::new();
    if let Some(old) = old {
        for (id, f) in &fields {
            let prior_occupancy = old.occupancy.as_ref().and_then(|seen| {
                let xy = id.parse::<i64>().ok()? & XY_MASK;
                seen.get(&xy)
            });
            if prior_occupancy.is_some_and(|(_, count)| *count > 1) {
                continue; // a conflicting prior sample cannot establish a transition
            }
            let prior = old.fields.get(id);
            if f.remaining == 0 {
                if old.active.contains_key(id)
                    && prior.is_some_and(|p| p.token == f.token && p.remaining > 0)
                {
                    depleted.insert(id.clone());
                }
                continue;
            }
            let continuous = prior.is_some_and(|p| {
                p.token == f.token && p.remaining >= f.remaining && p.remaining > 0
            });
            if let Some(key) = old.active.get(id).filter(|_| continuous) {
                active.insert(id.clone(), key.clone());
            } else if (prior.is_none()
                && (!f.covered_height
                    || old.occupancy.as_ref().is_some_and(|o| {
                        let xy = id.parse::<i64>().expect("validated field ID") & XY_MASK;
                        !o.contains_key(&xy)
                    })))
                || prior.is_some_and(|p| {
                    p.remaining == 0
                        || (p.token == f.token && p.remaining > f.remaining)
                        || (p.token != f.token && f.remaining >= p.remaining)
                })
            {
                // Latest balance alone may be retained. A new or replaced
                // deposit, or harvesting in this same cycle, is evidence.
                // Never assume a field must be active.
                active.insert(id.clone(), format!("{id}-{:x}-{generation}", f.token));
            }
        }
    }
    Previous {
        scope,
        seen: now,
        fields,
        active,
        depleted,
        occupancy: None,
        coverage_retry: None,
    }
}
fn classify(p: &Previous, id: &str) -> (State, Option<String>) {
    match (p.fields.get(id), p.active.get(id)) {
        (Some(f), Some(token)) if f.remaining > 0 => (State::Active, Some(token.clone())),
        (Some(f), _) if f.remaining == 0 && p.depleted.contains(id) => (State::Inactive, None),
        _ => (State::Unknown, None),
    }
}
fn observed_field_id(p: &Previous, s: &Site) -> Option<String> {
    let id = s.lookup()?;
    let n = id.parse::<i64>().expect("validated atlas");
    match p.occupancy.as_ref().map(|o| o.get(&(n & XY_MASK))) {
        Some(Some((only, 1))) => Some(only.to_string()),
        Some(_) => None,             // no saved row or ambiguous heights
        None => Some(id.to_owned()), // exact hits remain usable without coverage
    }
}

fn site_reading(p: Option<&Previous>, s: &Site) -> (State, Option<String>) {
    p.and_then(|p| observed_field_id(p, s).map(|id| classify(p, &id)))
        .unwrap_or((State::Unknown, None))
}

fn confirm_current_cycle(reading: &mut Previous, clock: FarmClock, c: &Cycle, now: DateTime<Utc>) {
    for (id, f) in &reading.fields {
        if f.remaining > 0 && clock.in_cycle(f.token, c, now) {
            reading
                .active
                .entry(id.clone())
                .or_insert_with(|| format!("{id}-{:x}", f.token));
        }
    }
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
        .filter_map(Site::lookup)
        .map(|s| (s.parse::<i64>().expect("validated atlas") & XY_MASK).to_string())
        .collect::<Vec<_>>()
        .join(",");
    let coverage = try_coverage && !xys.is_empty();
    let off_atlas = coverage && can_check_off_atlas(l);
    format!("{CONTEXT}\nEXPECTED_RUN='{}'\nEXPECTED_BUILD='{}'\nEXPECTED_PART={}\nEXPECTED_DIM={}\nFIELD_IDS='{{{ids}}}'\nFIELD_MAP='DeepDesert'\nNEED_CLOCK={clock}\nSPATIAL_XYS='{{{xys}}}'\nNEED_COVERAGE={coverage}\nNEED_OFF_ATLAS={off_atlas}\n{FIELDS}\n{SQL}\nRADAR_SQL\n",c.run,c.build,c.partition,c.dimension)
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
    let info = match transport::probe(
        &request,
        format!("{CONTEXT}\n{}\n", storm::insert_filter(LAYOUT)),
    )
    .await
    {
        Ok(v) => v,
        Err(e) => return Ok(unavailable(e)),
    };
    let checked_at = Utc::now();
    let Some(c) = parse_cycle(&info, checked_at) else {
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
    let (storm_log_status, last_storm_started_at) =
        storm::read(&info, &c, key.finish(), checked_at);
    let mut snapshot = RadarSnapshot {
        collected_at: iso_ms(checked_at),
        valid_until: Some(iso(c.end)),
        layout_key: Some(format!("{:016x}", key.finish())),
        layout_label: Some(format!("Layout {:02}", c.layout)),
        last_storm_started_at,
        storm_log_status,
        note: None,
        pits: Vec::new(),
        off_atlas_candidates: Vec::new(),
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
                    snapshot.off_atlas_candidates = off_atlas_candidates(&batch, &c, now);
                    if batch.off_atlas_over_budget {
                        snapshot.note = Some(
                            "Too many large-sized saved records to report off-atlas candidates safely."
                                .into(),
                        );
                    }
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
                        confirm_current_cycle(&mut s, clock, &c, now);
                    }
                    s
                });
            }
            Err(reason) => {
                if reason == transport::CONTEXT_UNAVAILABLE {
                    // The fields probe saw the previously checked instance go
                    // away. Do not display storm evidence from the old scope.
                    snapshot.last_storm_started_at = None;
                    snapshot.storm_log_status = storm::StormLogStatus::Unavailable;
                }
                snapshot.note = Some(reason.into());
            }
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
            readings.as_ref().and_then(|reading| {
                let id = observed_field_id(reading, p)?;
                reading.fields.get(&id).map(|f| f.remaining.to_string())
            })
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
        if snapshot.note.is_none() && snapshot.pits.iter().any(|p| p.state == State::Unknown) {
            let note = if reading.coverage_retry.is_some() {
                "The resource ledger is over the safe read limit. Unconfirmed pits stay unknown."
            } else {
                "The radar reads saved field records. An unsaved blow can be active in-game; an unknown pit is not confirmed inactive."
            };
            snapshot.note = Some(note.into());
        }
    }
    *PREVIOUS.lock().map_err(|_| "Radar state is unavailable.")? = readings;
    snapshot.collected_at = iso_ms(Utc::now());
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
    fn packed_xy(x: i64, y: i64) -> i64 {
        const SIGN: i64 = 1 << 20;
        let axis = |cm: i64| (cm & (SIGN - 1)) | if cm < 0 { SIGN } else { 0 };
        axis(x) | (axis(y) << 21)
    }

    #[test]
    fn off_atlas_sector_conversion_handles_unambiguous_and_wrapped_axes() {
        assert_eq!(possible_sectors(packed_xy(-500_000, 350_000)), ["D3"]);
        assert_eq!(
            possible_sectors(packed_xy(1_100_000, -1_100_000) | (1 << 42)),
            ["I5", "I9", "E5", "E9"]
        );
        assert_eq!(possible_sectors(packed_xy(0, 350_000)), ["D5", "D9"]);
        assert_eq!(
            possible_sectors(packed_xy(-(1 << 20), 350_000)),
            ["D1", "D5"]
        );
        assert_eq!(
            possible_sectors(packed_xy(1_168_400, -1_270_000)),
            ["I6", "F6"]
        );
        assert_eq!(
            possible_sectors(packed_xy(1_168_399, -1_270_001)),
            ["F6", "F9"]
        );
    }

    #[test]
    fn layout_six_i5_native_edge_key_matches_changing_saved_field() {
        let a = atlas(ATLAS).unwrap();
        let l = a
            .layouts
            .iter()
            .find(|l| l.build == OFF_ATLAS_BUILD && l.layout == 6)
            .unwrap();
        let c = parse_cycle(
            &context()
                .replace("12345-0-shipping", OFF_ATLAS_BUILD)
                .replace("layout 05", "layout 06"),
            now(),
        )
        .unwrap();
        let i5 = l
            .pits
            .iter()
            .find(|s| ((s.x * 9.0) as u8, (s.y * 9.0) as u8) == (4, 0))
            .unwrap();
        // Derived from the reviewed I5 lattice XY (-101600, -1117600);
        // the test height, times and balances below are synthetic.
        const I5_XY: i64 = 0x03de_4c1e_7320;
        assert_eq!(packed_xy(-101_600, -1_117_600), I5_XY);
        assert_eq!(
            i5.lookup().unwrap().parse::<i64>().unwrap() & XY_MASK,
            I5_XY
        );
        assert_eq!(possible_sectors(I5_XY), ["I1", "I5", "E1", "E5"]);

        let id = (1_234_i64 << 42) | I5_XY;
        let start = Instant::now();
        let read = |seconds, balance, previous| {
            let checked_at = now() + chrono::TimeDelta::seconds(seconds);
            let origin = c.start.timestamp() - 60;
            let rows = format!(
                "clock|{origin}|120000000|{}\noccupied|{I5_XY}|{id}|1\ncovered-field|{I5_XY}|{id}|59|{balance}\ncoverage-complete\nradar-complete",
                checked_at.timestamp()
            );
            let batch = observations(&rows, l, &c, checked_at).unwrap();
            assert!(off_atlas_candidates(&batch, &c, checked_at).is_empty());
            let mut reading = observe(
                1,
                start + Duration::from_secs(seconds as u64),
                checked_at.timestamp_millis(),
                batch.fields,
                previous,
            );
            reading.occupancy = batch.occupancy;
            // The time range crosses the reset, so it cannot independently
            // prove freshness. The balance transition must do that instead.
            confirm_current_cycle(&mut reading, batch.clock.unwrap(), &c, checked_at);
            reading
        };
        let first = read(0, 2_300_000, None);
        assert_eq!(site_reading(Some(&first), i5), (State::Unknown, None));
        let second = read(60, 2_100_000, Some(first));
        assert_eq!(observed_field_id(&second, i5), Some(id.to_string()));
        let (state, event) = site_reading(Some(&second), i5);
        assert_eq!(state, State::Active);
        assert!(event.is_some());
        assert_eq!(second.fields[&id.to_string()].remaining, 2_100_000);
        for other in l.pits.iter().filter(|s| !std::ptr::eq(*s, i5)) {
            assert_eq!(site_reading(Some(&second), other), (State::Unknown, None));
        }
    }

    #[test]
    fn full_current_cycle_off_atlas_record_stays_separate_from_mapped_pits() {
        let a = atlas(ATLAS).unwrap();
        let l = a.layouts.iter().find(|l| l.layout == 5).unwrap();
        let c = parse_cycle(
            &context().replace("12345-0-shipping", OFF_ATLAS_BUILD),
            now(),
        )
        .unwrap();
        assert!(can_check_off_atlas(l));
        let origin = c.start.timestamp() - 1000;
        let id = packed_xy(-500_000, 350_000);
        let clock = format!("clock|{origin}|0|{}", now().timestamp());
        let wire = |timer, amount| {
            format!("{clock}\noff-atlas|{id}|{timer}|{amount}\ncoverage-complete\nradar-complete")
        };
        let batch = observations(&wire(1100, 2_500_000), l, &c, now()).unwrap();
        assert!(batch.fields.is_empty());
        let candidates = off_atlas_candidates(&batch, &c, now());
        assert_eq!(candidates.len(), 1);
        assert_eq!(candidates[0].sectors, ["D3"]);
        assert_eq!(candidates[0].remaining_resource_units, "2500000");
        for token in [900, now().timestamp() - origin + 1] {
            let other = observations(&wire(token, 2_500_000), l, &c, now()).unwrap();
            assert!(off_atlas_candidates(&other, &c, now()).is_empty());
        }
        let no_clock = format!("off-atlas|{id}|1100|2500000\ncoverage-complete\nradar-complete");
        let batch = observations(&no_clock, l, &c, now()).unwrap();
        assert!(off_atlas_candidates(&batch, &c, now()).is_empty());
        for units in [0, 150_000, 2_500_001] {
            assert!(observations(&wire(1100, units), l, &c, now()).is_none());
        }
    }

    #[test]
    fn off_atlas_requires_full_coverage_and_refuses_ambiguous_rows() {
        let a = atlas(ATLAS).unwrap();
        let l = a.layouts.iter().find(|l| l.layout == 5).unwrap();
        let c = parse_cycle(
            &context().replace("12345-0-shipping", OFF_ATLAS_BUILD),
            now(),
        )
        .unwrap();
        let reading = |rows: &str| observations(rows, l, &c, now());
        let id = packed_xy(-500_000, 350_000);
        let row = format!("off-atlas|{id}|1100|2500000");
        let clock = format!(
            "clock|{}|0|{}",
            c.start.timestamp() - 1000,
            now().timestamp()
        );
        assert!(reading(&format!("{row}\ncoverage-over-budget\nradar-complete")).is_none());
        assert!(reading(&format!("{row}\nradar-complete")).is_none());
        assert!(reading(&format!("{row}\n{row}\ncoverage-complete\nradar-complete")).is_none());
        assert!(reading(&format!(
            "{row}\noff-atlas-over-budget\ncoverage-complete\nradar-complete"
        ))
        .is_none());
        let capped = reading("off-atlas-over-budget\ncoverage-complete\nradar-complete").unwrap();
        assert!(capped.off_atlas_over_budget && capped.off_atlas.is_empty());
        let other_height = id | (1 << 42);
        let ambiguous = reading(&format!(
            "{clock}\n{row}\noff-atlas|{other_height}|1100|2500000\ncoverage-complete\nradar-complete"
        ))
        .unwrap();
        assert!(off_atlas_candidates(&ambiguous, &c, now()).is_empty());
        let excess = (0..=OFF_ATLAS_LIMIT)
            .map(|i| format!("off-atlas|{}|1100|2500000", id + i as i64))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(reading(&format!("{excess}\ncoverage-complete\nradar-complete")).is_none());
        let known_xy = l.pits[0].lookup().unwrap().parse::<i64>().unwrap() & XY_MASK;
        assert!(reading(&format!(
            "off-atlas|{known_xy}|1100|2500000\ncoverage-complete\nradar-complete"
        ))
        .is_none());
        assert!(observations(
            &format!("{row}\ncoverage-complete\nradar-complete"),
            &sample(),
            &c,
            now()
        )
        .is_none());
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
            source.replace(
                row,
                &format!(
                    "{row},{}",
                    row.replace("9007199254740993", "9011597301252097")
                        .replace("0.5", "0.6")
                ),
            ), // same packed XY with a different height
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
                    covered_height: false,
                },
            )])
        };
        let mut snap = observe(1, start, 100, rows(300), None);
        assert_eq!(classify(&snap, "pit"), (State::Unknown, None));
        assert_eq!(classify(&snap, "other"), (State::Unknown, None));
        snap = observe(1, start, 101, rows(300), Some(snap));
        assert_eq!(classify(&snap, "pit"), (State::Unknown, None));
        snap = observe(1, start, 102, rows(270), Some(snap));
        let active = classify(&snap, "pit");
        assert_eq!(active.0, State::Active);
        snap = observe(1, start, 103, rows(270), Some(snap));
        assert_eq!(classify(&snap, "pit"), active);
        snap = observe(1, start, 104, rows(0), Some(snap));
        assert_eq!(classify(&snap, "pit"), (State::Inactive, None));
        snap = observe(1, start, 104, rows(0), Some(snap));
        assert_eq!(classify(&snap, "pit"), (State::Unknown, None));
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
    fn an_observed_replacement_gets_a_new_identity_but_a_missing_row_is_unknown() {
        let start = Instant::now();
        let rows = |token| {
            HashMap::from([(
                "11".to_string(),
                Field {
                    token,
                    remaining: 500,
                    covered_height: false,
                },
            )])
        };
        let beginning = observe(1, start, 1, HashMap::new(), None);
        let first = observe(1, start, 2, rows(20), Some(beginning));
        let (first_state, first_key) = classify(&first, "11");
        assert_eq!(first_state, State::Active);
        let replaced = observe(1, start, 3, rows(30), Some(first));
        let (new_state, new_key) = classify(&replaced, "11");
        assert_eq!(new_state, State::Active);
        assert_ne!(first_key, new_key);
        let missing = observe(1, start, 4, HashMap::new(), Some(replaced));
        assert_eq!(classify(&missing, "11"), (State::Unknown, None));
    }
    #[test]
    fn absent_saved_records_never_prove_inactivity() {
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
            depleted: HashSet::new(),
            occupancy: None,
            coverage_retry: None,
        };
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
        s.fields.insert(
            "1".into(),
            Field {
                token: 5,
                remaining: 2500,
                covered_height: false,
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
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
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
                covered_height: false,
            },
        );
        s.occupancy.as_mut().unwrap().insert(1, (1, 2));
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
        s.fields.get_mut("1").unwrap().remaining = 0;
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
        s.occupancy.as_mut().unwrap().insert(1, (1, 1));
        assert_eq!(site_reading(Some(&s), &site), (State::Unknown, None));
        s.depleted.insert("1".into());
        assert_eq!(site_reading(Some(&s), &site), (State::Inactive, None));
    }
    #[test]
    fn all_saved_rows_missing_leave_every_large_pit_unknown() {
        let parsed = atlas(ATLAS).unwrap();
        let l = parsed.layouts.iter().find(|l| l.layout == 5).unwrap();
        let c = parse_cycle(&context(), now()).unwrap();
        let batch = observations("coverage-complete\nradar-complete", l, &c, now()).unwrap();
        let mut reading = observe(1, Instant::now(), 1, batch.fields, None);
        reading.occupancy = batch.occupancy;
        assert_eq!(l.pits.len(), 5);
        for s in &l.pits {
            assert_eq!(site_reading(Some(&reading), s), (State::Unknown, None));
        }
    }
    #[test]
    fn alternate_height_can_confirm_untouched_current_cycle_spice_on_first_sight() {
        let mut l = sample();
        l.activity_model = Some("boundedUniverseClock".into());
        let candidate = l.pits[0].field_id.clone().unwrap();
        let id = candidate.parse::<i64>().unwrap() + (1_i64 << 42);
        let xy = id & XY_MASK;
        let c = parse_cycle(&context(), now()).unwrap();
        let clock = FarmClock {
            origin: (c.start.timestamp() - 1000) as f64,
            downtime_us: 60_000_000,
            db_now: now().timestamp() as f64,
        };
        for (token, expected) in [(1100, State::Active), (900, State::Unknown)] {
            let rows = format!("occupied|{xy}|{id}|1\ncovered-field|{xy}|{id}|{token}|2345\ncoverage-complete\nradar-complete");
            let batch = observations(&rows, &l, &c, now()).unwrap();
            // After one over-budget refresh, newly visible heights aren't
            // assumed to be new spawns. The clock can independently confirm.
            let at = Instant::now();
            let old = observe(1, at, 1, HashMap::new(), None);
            let mut reading = observe(1, at, 2, batch.fields, Some(old));
            reading.occupancy = batch.occupancy;
            assert_eq!(site_reading(Some(&reading), &l.pits[0]).0, State::Unknown);
            assert_eq!(
                observed_field_id(&reading, &l.pits[0]),
                Some(id.to_string())
            );
            assert_eq!(reading.fields[&id.to_string()].remaining, 2345);
            confirm_current_cycle(&mut reading, clock, &c, now());
            let (status, event) = site_reading(Some(&reading), &l.pits[0]);
            assert_eq!(status, expected);
            if status == State::Active {
                assert!(event.unwrap().starts_with(&format!("{id}-")));
            }
        }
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
        let later_height = format!("covered-field|{xy}|{n2}|2|300");
        for invalid in [
            format!("occupied|{xy}|{n2}|1\ncoverage-complete\nradar-complete"),
            format!("{later_height}\ncoverage-complete\nradar-complete"),
            format!("{later_height}\ncoverage-over-budget\nradar-complete"),
            format!("occupied|{xy}|{n2}|2\n{later_height}\ncoverage-complete\nradar-complete"),
            format!("occupied|{xy}|{n2}|1\n{later_height}\n{later_height}\ncoverage-complete\nradar-complete"),
            format!("occupied|{xy}|{n}|1\n{candidate}|1|200\ncovered-field|{xy}|{n}|1|200\ncoverage-complete\nradar-complete"),
        ] {
            assert!(read(&invalid).is_none(), "{invalid}");
        }
        assert!(read(&format!(
            "occupied|{xy}|{n2}|1\n{later_height}\ncoverage-complete\nradar-complete"
        ))
        .is_some());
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
        for candidate in &result.off_atlas_candidates {
            println!("Off-atlas candidate: {}", candidate.sectors.join(" or "));
        }
        assert!(!result.pits.is_empty(), "No verified layout returned");
        assert!(
            result.note.as_deref().is_none_or(|note| {
                note.starts_with("The radar reads saved field records.")
                    || note.starts_with("The resource ledger is over the safe read limit.")
                    || note.starts_with("Too many large-sized saved records")
            }),
            "The saved field snapshot did not complete"
        );
        assert!(
            states.values().all(|s| *s != State::Inactive),
            "A single saved reading cannot confirm fresh depletion"
        );
        if let Ok(expected) = std::env::var("DUNE_RADAR_EXPECT_ACTIVE") {
            assert!(
                states.get(&expected) == Some(&State::Active),
                "Expected active sector was not confirmed"
            );
        }
        if let Ok(expected) = std::env::var("DUNE_RADAR_EXPECT_CANDIDATE") {
            assert!(
                result
                    .off_atlas_candidates
                    .iter()
                    .any(|candidate| candidate.sectors == [expected.as_str()]),
                "Expected unique off-atlas sector was not reported as a candidate"
            );
            assert!(
                !states.contains_key(&expected),
                "Candidate was promoted to a mapped pit"
            );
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
            "NEED_OFF_ATLAS=false",
            "FIELD_IDS='{9007199254740993,9007199254740994}'",
        ] {
            assert!(cmd.contains(guard), "{guard}");
        }
        assert!(cmd.contains(&format!("LIMIT {}", COVERAGE_ROW_LIMIT + 1)));
        assert!(cmd.contains(&format!(
            "count(*) < {} AS complete",
            COVERAGE_ROW_LIMIT + 1
        )));
        let a = atlas(ATLAS).unwrap();
        let l = a.layouts.iter().find(|l| l.layout == 5).unwrap();
        let c = parse_cycle(
            &context().replace("12345-0-shipping", OFF_ATLAS_BUILD),
            now(),
        )
        .unwrap();
        assert!(fields_script(&c, l, true).contains("NEED_OFF_ATLAS=true"));
        assert!(fields_script(&c, l, false).contains("NEED_OFF_ATLAS=false"));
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
