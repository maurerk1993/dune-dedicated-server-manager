import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { diskUsage, evaluate, forecast, transitions } from "../src/utils/health.ts";

const time = 1800000000000;
function sample(...replace) {
  const rows = [
    { kind: "disk", total: 200, used: 100, available: 90 },
    { kind: "pressure", active: false },
    { kind: "database", ready: true },
    { kind: "replicas", total: 1, ready: 1 },
    { kind: "operations", pending: 0, dumping: 0, last_failed: false, failed: 1, oldest: null },
    { kind: "players", online: 0, queued: 0, traveling: 0, grace: 0 },
    { kind: "backup", start: time / 1000 - 10, end: time / 1000 - 2 },
    { kind: "archive", modified: time / 1000 - 3, bytes: 100 },
    { kind: "kernel", alpine: "3.20", running: "6.0", installed: "6.0" },
    { kind: "image", build: 901, running: 1, refs: 1 },
  ].map((r) => replace.find((v) => v.kind === r.kind) ?? r);
  return { time, rows, incomplete: false };
}
test("usable disk excludes reserved blocks; low space is not Kubernetes pressure", () => {
  assert.equal(diskUsage({ total: 200, used: 150, available: 40 }), 79);
  assert.equal(diskUsage({ total: 200, used: 0, available: 0 }), null);
  const res = evaluate(sample({ kind: "disk", total: 200, used: 180, available: 10 }), time);
  assert.equal(res.tone, "warn");
  assert.equal(res.pressure.active, false);
  assert.match(res.summary, /no disk pressure/);
  assert.equal(
    evaluate(sample({ kind: "pressure", active: true }), time).checks[0].status,
    "Disk pressure",
  );
});
test("missing fields, empty inventory and stale checks never produce a clear verdict", () => {
  assert.equal(evaluate(sample(), time).tone, "ok");
  assert.equal(evaluate({ time, rows: [], incomplete: true }, time).tone, "unknown");
  assert.equal(evaluate(sample(), time + 120000).stale, true);
  assert.equal(evaluate(sample({ kind: "players", online: 0 }), time).tone, "unknown");
  assert.equal(evaluate(sample({ kind: "players", online: 0, traveling: 1 }), time).tone, "warn");
  assert.equal(
    evaluate(sample({ kind: "kernel", installed: "b", running: "a" }), time).tone,
    "warn",
  );
});
test("active operations, readiness and dump evidence are independent", () => {
  assert.equal(evaluate(sample(), time).checks[2].status, "File found");
  for (const file of [
    { bytes: 0, modified: time / 1000 },
    { bytes: 200, modified: time / 1000 - 3600 },
  ]) {
    assert.equal(
      evaluate(sample({ kind: "archive", ...file }), time).checks[2].status,
      "Unverified",
    );
  }
  const busy = evaluate(
    sample({ kind: "operations", dumping: 1, pending: 1, oldest: time / 1000 - 2400 }),
    time,
  );
  assert.equal(busy.checks[1].status, "Check job");
  assert.equal(busy.checks[2].status, "Running");
  assert.equal(
    evaluate(sample({ kind: "replicas", total: 0, ready: 0 }), time).checks[1].tone,
    "warn",
  );
  assert.equal(
    evaluate(sample({ kind: "operations", last_failed: true, pending: 0, dumping: 0 }), time)
      .checks[2].tone,
    "warn",
  );
});
test("only actual warning transitions enter session history", () => {
  const old = { ...sample(), time: time - 60000 };
  const issue = sample({ kind: "database", ready: false });
  assert.equal(transitions(old, sample()).length, 0);
  assert.equal(transitions(undefined, issue).length, 0);
  assert.equal(transitions(old, issue)[0].tone, "warn");
  assert.equal(transitions(issue, { ...sample(), time: time + 30000 })[0].tone, "ok");
});
test("bounded forecast resists sparse readings, downloads and cleanup", () => {
  const points = Array.from({ length: 25 }, (_, i) => ({
    time: time - (24 - i) * 3600000,
    disk: 500 + i * 5,
  }));
  assert.match(forecast(points, 1000, time), /2 days to 80%/);
  assert.equal(forecast(points.slice(20), 1000, time), "More samples needed");
  points[8].disk = 900;
  assert.equal(forecast(points, 1000, time), "Trend interrupted");
});
test("manual health scripts do not run updater, runtime writes or bulk scans", () => {
  for (const file of ["health", "health_images", "health_history"]) {
    const text = readFileSync(
      new URL("../src-tauri/src/commands/" + file + ".sh", import.meta.url),
      "utf8",
    );
    assert.doesNotMatch(
      text,
      /\b(?:rmi|prune|delete|patch|restart|shutdown|psql|curl|wget|apply|exec|du|find|mktemp)\b(?!,)/,
    );
    assert.doesNotMatch(text, /kubectl (?!get )/);
  }
});
