import assert from "node:assert/strict";
import test from "node:test";

// Offline spike only. The two verbose format strings were found in the
// reviewed Funcom binary. These are synthetic lines, not observations of
// what a particular server emits or how it formats the interpolated date.
const LOG_PREFIX = /^\[(\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d):(\d{3})\](?:\[\s*\d+\])?\s*LogSandStormManager: Verbose: (.+)$/;
const DATE = /^(\d{4})\.(\d\d)\.(\d\d)-(\d\d)\.(\d\d)\.(\d\d)$/;
const SCHEDULE = /^The next sandstorm is scheduled for: (\d{4}\.\d\d\.\d\d-\d\d\.\d\d\.\d\d) UTC$/;
const NUMBER = "(-?\\d{1,8}(?:\\.\\d{1,4})?)";
const ROUTE = new RegExp(`^Spawning Sandstorm, Start ${NUMBER} ${NUMBER} End ${NUMBER} ${NUMBER}$`);
const MIN = -1_270_000;
const MAX = 1_168_400;

function utc(text, ms = 0) {
  const match = DATE.exec(text);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second, ms));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day && date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute && date.getUTCSeconds() === second
    ? date.valueOf() : null;
}

function clipRoute(start, end) {
  const dx = end[0] - start[0], dy = end[1] - start[1];
  if (!(dx || dy)) return null;
  let from = 0, to = 1;
  for (const [p, q] of [[-dx, start[0] - MIN], [dx, MAX - start[0]],
    [-dy, start[1] - MIN], [dy, MAX - start[1]]]) {
    if (!p && q < 0) return null;
    if (p < 0) from = Math.max(from, q / p);
    if (p > 0) to = Math.min(to, q / p);
  }
  if (from >= to) return null;
  const at = t => [start[0] + t * dx, start[1] + t * dy];
  // X grows east on the grid; Y grows south.
  const bearing = (Math.atan2(dx, -dy) * 180 / Math.PI + 360) % 360;
  return {
    bearing, heading: ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(bearing / 45) % 8],
    visibleStart: at(from), visibleEnd: at(to),
  };
}

function readForecast(lines, { now, runStartedAt, cycleEndsAt, sourceVerified }) {
  const none = { nextAt: null, route: null };
  // The Verbose path/schedule messages do not themselves identify a partition.
  if (!sourceVerified || now < runStartedAt || now >= cycleEndsAt) return none;
  let route = null, at = null, seenAt = null, ambiguous = false;
  for (const line of lines) {
    const log = LOG_PREFIX.exec(line);
    if (!log) continue;
    const stamp = utc(log[1], Number(log[2]));
    if (stamp === null || stamp < runStartedAt || stamp > now) continue;
    const next = SCHEDULE.exec(log[3]);
    if (next) {
      const candidate = utc(next[1]);
      if (seenAt === null || stamp > seenAt) {
        seenAt = stamp;
        ambiguous = false;
        at = candidate !== null && candidate > stamp ? candidate : null;
      } else if (stamp === seenAt && candidate !== at) {
        ambiguous = true;
      }
    }
    const sweep = ROUTE.exec(log[3]);
    if (sweep) {
      const [sx, sy, fx, fy] = sweep.slice(1).map(Number);
      if (route === null || stamp >= route.observedAt) {
        // Geometry is a reported route, never a claim that the storm remains
        // active or a prediction of where its center is now.
        route = { observedAt: stamp, geometry: clipRoute([sx, sy], [fx, fy]) };
      }
    }
  }
  return { nextAt: !ambiguous && at !== null && now < at && at < cycleEndsAt ? at : null,
    route: route?.geometry ?? null };
}

const options = {
  now: Date.parse("2030-01-02T12:16:01Z"),
  runStartedAt: Date.parse("2030-01-02T12:00:00Z"),
  cycleEndsAt: Date.parse("2030-01-08T00:00:00Z"),
  sourceVerified: true,
};
const row = (time, body) => `[2030.01.02-${time}:000][ 12]LogSandStormManager: Verbose: ${body}`;
const schedule = (observed, due) => row(observed, `The next sandstorm is scheduled for: 2030.01.02-${due} UTC`);
const secondsUntil = (nextAt, now) => nextAt === null || nextAt <= now ? null : Math.ceil((nextAt - now) / 1000);

test("offline storm sweep uses signed coordinates and clips the segment, not each point", () => {
  const { route, nextAt } = readForecast([
    row("12.10.01", "Spawning Sandstorm, Start -2270000.0 -1000000.0 End 2168400.0 1000000.0"),
  ], options);
  assert.equal(route.heading, "SE");
  assert.equal(route.visibleStart[0], MIN);
  assert.equal(route.visibleEnd[0], MAX);
  assert.ok(route.visibleStart[1] > -1_000_000 && route.visibleEnd[1] < 1_000_000);
  assert.equal(nextAt, null, "a reported sweep never invents the next time");
  assert.equal(clipRoute([0, 1_000_000], [0, -1_000_000]).heading, "N");
  assert.equal(clipRoute([1_500_000, -50], [1_600_000, 75]), null, "wholly outside");
  assert.equal(clipRoute([20, 20], [20, 20]), null, "zero length");
});

test("offline countdown follows the newest explicit UTC schedule and clears at deadline", () => {
  const { nextAt } = readForecast([
    schedule("12.16.00", "13.10.00"),
    schedule("12.10.00", "13.00.00"),
  ], options);
  assert.equal(nextAt, Date.parse("2030-01-02T13:10:00Z"));
  assert.equal(secondsUntil(nextAt, options.now), 53 * 60 + 59);
  assert.equal(secondsUntil(nextAt, nextAt), null, "not an active-storm indicator");
  assert.equal(readForecast([schedule("12.10.00", "12.15.00")], options).nextAt, null);
});

test("offline forecasts do not cross a restart, uncertain source, or rotation boundary", () => {
  const valid = schedule("12.10.00", "13.00.00");
  for (const bad of [{ sourceVerified: false },
    { runStartedAt: Date.parse("2030-01-02T12:12:00Z") },
    { cycleEndsAt: Date.parse("2030-01-02T12:59:00Z") }]) {
    assert.equal(readForecast([valid], { ...options, ...bad }).nextAt, null);
  }
  assert.equal(readForecast([valid, schedule("12.10.00", "13.02.00")], options).nextAt, null);
  for (const wrong of [valid.replace(" UTC", " EST"), valid.replace("01.02-13", "02.31-13"),
    valid.replace("12.10.00", "12.10.77"),
    row("12.10.00", "Requested a Sandstorm auto-spawn on [DeepDesert] Server 8 Dimension 0")]) {
    assert.equal(readForecast([wrong], options).nextAt, null);
  }
});
