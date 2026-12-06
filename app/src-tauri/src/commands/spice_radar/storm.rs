use std::sync::Mutex;

use chrono::{DateTime, NaiveDateTime, SecondsFormat, Utc};
use serde::Serialize;

use super::Cycle;

const FILTER: &str = include_str!("storm.awk");
const LOG_TIME: &str = "%Y.%m.%d-%H.%M.%S:%3f";

// Keep exactly one verified event, in memory only. Busy server logs may move
// the matching line outside the tail before the next storm or refresh.
static LAST_STORM: Mutex<StormMemory> = Mutex::new(StormMemory { last: None });

pub(super) fn insert_filter(layout_script: &str) -> String {
    layout_script.replace("@STORM_FILTER@", FILTER)
}

pub(super) fn is_weather_key(key: &str) -> bool {
    matches!(key, "container-start" | "storm-tail" | "storm-start")
}

fn singleton<'a>(text: &'a str, key: &str) -> Result<Option<&'a str>, ()> {
    let mut values = text.lines().filter_map(|line| {
        let (name, value) = line.split_once(' ').unwrap_or((line, ""));
        (name == key).then_some(value)
    });
    let value = values.next();
    if values.next().is_some() {
        return Err(());
    }
    Ok(value)
}

fn event_timestamp(value: &str, cycle: &Cycle) -> Option<DateTime<Utc>> {
    let mut parts = value.split(' ');
    let time = parts.next()?;
    let partition = parts.next()?;
    let dimension = parts.next()?;
    if partition != cycle.partition.to_string()
        || dimension != cycle.dimension.to_string()
        || parts.next().is_some()
    {
        return None;
    }
    let parsed = NaiveDateTime::parse_from_str(time, LOG_TIME)
        .ok()?
        .and_utc();
    (parsed.format(LOG_TIME).to_string() == time && parsed.timestamp_subsec_nanos() < 1_000_000_000)
        .then_some(parsed)
}

#[derive(Default)]
struct StormMemory {
    last: Option<(u64, DateTime<Utc>)>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum StormLogStatus {
    Sampled,
    Unavailable,
}

impl StormMemory {
    /// Outer `None` means the current source or its timestamps could not be
    /// validated; `Some(None)` means the sample had no confirmed current event.
    fn sample(
        &mut self,
        text: &str,
        cycle: &Cycle,
        scope: u64,
        now: DateTime<Utc>,
    ) -> Option<Option<DateTime<Utc>>> {
        if self.last.is_some_and(|(old, _)| old != scope) {
            self.last = None;
        }
        // No matching event is different from a failed/unsupported tail read.
        // Hold memory during a transient failure, but do not present it as a
        // current check until this same instance's evidence source reads again.
        if singleton(text, "storm-tail").ok()?? != "read" {
            return None;
        }
        let started = singleton(text, "container-start").ok()??;
        if !started.ends_with('Z') || started.as_bytes().get(10) != Some(&b'T') {
            return None;
        }
        let started = DateTime::parse_from_rfc3339(started).ok()?.to_utc();
        let not_future = |at: &DateTime<Utc>| {
            // The host clock is collected after reading the log and is
            // rounded to a whole second; allow an event in that second.
            *at <= now && at.timestamp() <= cycle.server_clock
        };
        if !not_future(&started) || started.timestamp_subsec_nanos() >= 1_000_000_000 {
            return None;
        }
        let in_scope = |at: &DateTime<Utc>| (cycle.start..cycle.end).contains(at) && *at >= started;
        let observed = match singleton(text, "storm-start").ok()? {
            Some(value) => {
                let at = event_timestamp(value, cycle).filter(not_future)?;
                Some(at).filter(in_scope)
            }
            None => None,
        };
        let remembered = self
            .last
            .map(|(_, at)| at)
            .filter(not_future)
            .filter(in_scope);
        let latest = observed.into_iter().chain(remembered).max();
        self.last = latest.map(|at| (scope, at));
        Some(latest)
    }
}

pub(super) fn read(
    text: &str,
    cycle: &Cycle,
    scope: u64,
    now: DateTime<Utc>,
) -> (StormLogStatus, Option<String>) {
    let sample = LAST_STORM
        .lock()
        .ok()
        .and_then(|mut memory| memory.sample(text, cycle, scope, now));
    match sample {
        Some(start) => (
            StormLogStatus::Sampled,
            start.map(|at| at.to_rfc3339_opts(SecondsFormat::Millis, true)),
        ),
        None => (StormLogStatus::Unavailable, None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::spice_radar::parse_cycle;

    const STORM: &str = "storm-start 2030.01.02-04.30.00:250 10 0";
    const TAIL: &str = "container-start 2030-01-02T04:00:00Z\nstorm-tail read";

    fn checked_at() -> DateTime<Utc> {
        "2030-01-02T05:00:00Z".parse().unwrap()
    }

    fn context() -> String {
        format!(
            "context test-build 0 10 containerd://{}\nclock {}\nlayout 05\nstart 2030.01.01-00.00.00\nend 2030.01.08-00.00.00",
            "a".repeat(64),
            checked_at().timestamp()
        )
    }

    fn reading(text: &str) -> Option<Option<DateTime<Utc>>> {
        let cycle = parse_cycle(&context(), checked_at()).unwrap();
        StormMemory::default().sample(text, &cycle, 1, checked_at())
    }

    #[test]
    fn storm_accepts_only_a_strict_utc_event_for_the_checked_instance() {
        let text = format!("{TAIL}\n{STORM}");
        assert_eq!(
            reading(&text)
                .flatten()
                .unwrap()
                .to_rfc3339_opts(SecondsFormat::Millis, true),
            "2030-01-02T04:30:00.250Z"
        );
        for input in [
            text.replace(":250", ":25"),
            text.replace(":250", ":250Z"),
            text.replace(":250", ":250+00:00"),
            text.replace("04.30.00", "04.30.60"), // UTC leap-second text is not emitted by the native clock.
            text.replace("2030.01.02", "2030.02.30"),
            text.replace("04.30.00", "05.00.00"), // 250 ms into the future.
            text.replace("10 0", "0 10"),
            text.replace("10 0", "010 0"),
            text.replace("04:00:00Z", "04:00:00+00:00"),
            text.replace("T04:00:00Z", " 04:00:00Z"),
            text.replace("04:00:00Z", "05:01:00Z"),
            text.replace("storm-tail read", "storm-tail failed"),
            format!("{STORM}\nstorm-tail read"),
            format!("{text}\n{STORM}"),
            format!("{text}\nstorm-tail read"),
        ] {
            assert!(reading(&input).is_none(), "{input}");
        }
        let rotation_start = format!("{context}\n{storm}", context = context(), storm =
            "container-start 2029-12-30T04:00:00Z\nstorm-tail read\nstorm-start 2029.12.31-22.30.00:250 10 0");
        assert_eq!(reading(&rotation_start), Some(None));
        assert_eq!(reading(&text.replace("04.30.00", "03.30.00")), Some(None));
        let cycle = parse_cycle(&context(), checked_at()).unwrap();
        let before_host_clock = Cycle {
            server_clock: cycle.server_clock - 10,
            ..cycle
        };
        assert!(StormMemory::default()
            .sample(
                &text.replace("04.30.00", "04.59.55"),
                &before_host_clock,
                1,
                checked_at()
            )
            .is_none());
    }

    #[test]
    fn storm_sample_distinguishes_unavailable_and_an_empty_valid_log() {
        assert_eq!(reading(TAIL), Some(None));
        assert_eq!(reading(""), None);
        assert_eq!(reading(&format!("{TAIL}\nstorm-start invalid")), None);
        assert_eq!(reading(&format!("{TAIL}\nstorm-start")), None);
        assert_eq!(
            serde_json::to_value(StormLogStatus::Sampled).unwrap(),
            "sampled"
        );
        let snapshot = serde_json::to_value(super::super::unavailable("Unavailable")).unwrap();
        assert_eq!(snapshot["stormLogStatus"], "unavailable");
        assert!(snapshot["lastStormStartedAt"].is_null());
    }

    #[test]
    fn storm_start_and_snapshot_keep_milliseconds_within_the_same_second() {
        let now = checked_at() + chrono::TimeDelta::milliseconds(300);
        let cycle = parse_cycle(&context(), now).unwrap();
        let text = format!("{TAIL}\n{}", STORM.replace("04.30.00", "05.00.00"));
        let storm = StormMemory::default()
            .sample(&text, &cycle, 1, now)
            .flatten()
            .unwrap();
        assert_eq!(super::super::iso_ms(storm), "2030-01-02T05:00:00.250Z");
        assert_eq!(super::super::iso_ms(now), "2030-01-02T05:00:00.300Z");
    }

    #[test]
    fn storm_memory_retains_only_latest_event_and_resets_on_scope_change() {
        let cycle = parse_cycle(&context(), checked_at()).unwrap();
        let mut memory = StormMemory::default();
        let mut poll = |text: &str, scope| memory.sample(text, &cycle, scope, checked_at());
        let baseline = poll(&format!("{TAIL}\n{STORM}"), 1);
        assert!(baseline.flatten().is_some());
        assert_eq!(poll(TAIL, 1), baseline);
        assert_eq!(
            poll(&format!("{TAIL}\n{}", STORM.replace("04.30", "04.29")), 1),
            baseline
        );
        assert_eq!(poll("container-start 2030-01-02T04:00:00Z", 1), None);
        assert_eq!(poll(TAIL, 1), baseline);
        assert_eq!(poll(TAIL, 2), Some(None));
        assert_eq!(poll(TAIL, 1), Some(None));
    }

    #[test]
    fn storm_read_failures_or_duplicate_storm_metadata_do_not_break_spice_context() {
        for text in [
            context(),
            format!("{}\n{TAIL}\n{STORM}", context()),
            format!("{}\n{TAIL}\n{STORM}\nstorm-start garbage", context()),
            format!("{}\n{TAIL}\nstorm-start", context()),
        ] {
            assert_eq!(parse_cycle(&text, checked_at()).unwrap().layout, 5);
        }
        let script = insert_filter(super::super::LAYOUT);
        assert!(script.contains(FILTER));
        assert!(script.contains("timeout -k 1 1 tail -c 524288"));
        assert!(!script.contains("@STORM_FILTER@"));
    }

    #[cfg(unix)]
    #[test]
    fn awk_projects_latest_exact_begin_play_without_returning_raw_logs() {
        use std::{
            io::Write,
            process::{Command, Stdio},
        };

        let mut child = Command::new("awk")
            .args(["-v", "part=10", "-v", "dim=0", FILTER])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(concat!(
            "[2030.01.02-04.33.00:410][ 45][ 23][1234]LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 9 Dimension 0\n",
            "[2030.01.02-04.32.00:410][ 45][ 23][1234]LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 1\n",
            "[2030.01.02-04.39.00:410][ 45]LogSandStorm: Log: Sandstorm BeginPlay on [HaggaBasin] Server 10 Dimension 0\n",
            "[2030.01.02-04.37.00:410][ 45]LogSandStorm: Verbose: The next sandstorm is scheduled for: 2030.01.02-05.35 UTC\n",
            "[2030.01.02-04.35.00:410][ 45]LogSandStorm: Log: Requesting sandstorm spawn\n",
            "[2030.01.02-04.34.00:410]LogCoriolis: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\n",
            "[2030.01.02-04.31.00:410]LogChat: Log: test message LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\n",
            "[2030.01.02-04.31.00:410]LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0 with extra data\n",
            "[2030.01.02-04.42.00:410][ 45][B][1234]LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\n",
            "[2030.01.02-04.43.00:410][ 45][  ][1234]LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\n",
            "[2030.01.02-04.44.00:410][ 45][1 7][1234]LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\n",
            "[2030.01.02-04.45.00:410][ 45][+7][1234]LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\n",
            " [2030.01.02-04.30.00:250][ 45][ 23][1234] LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\r\n",
            "[2030.01.02-04.29.00:410]LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\n",
            "LogSandStorm: Log: Sandstorm BeginPlay on [DeepDesert] Server 10 Dimension 0\n",
        ).as_bytes()).unwrap();
        let output = child.wait_with_output().unwrap();
        assert!(output.status.success());
        assert_eq!(String::from_utf8(output.stdout).unwrap().trim(), STORM);
    }
}
