import test from "node:test";
import assert from "node:assert/strict";
import { fit, headroom, mapRows, sortMaps, GIB } from "../src/utils/dashboard-maps.ts";
import {
  nextRestart,
  readSamples,
  recordSnapshot,
  forgetSamples,
  series,
  historyTicks,
} from "../src/utils/dashboard-history.ts";

const now = Date.UTC(2026, 0, 2, 12);
const ago = (min) => new Date(now - min * 60000).toISOString();
const example = (pod = {}, row = {}, queued = 1) => ({
  collectedAt: ago(0),
  hostMetrics: { memoryAvailableBytes: 19 * GIB, cpuUsagePercent: 22 },
  battlegroup: {
    serverStats: [
      {
        map: "Polar Sink #44",
        partitionIndex: 44,
        serverName: "current",
        players: "0",
        phase: "Pending",
        ready: "false",
        ...row,
      },
    ],
  },
  mapFacts: [
    { reporter: "older", phase: "Pending", partition: 44, memoryBlocked: true },
    {
      phase: "Pending",
      partition: 44,
      reporter: "current",
      createdAt: ago(3),
      memoryBlocked: true,
      ...pod,
    },
    { partition: 44, phase: "Demand", queued },
  ],
});
test("scheduler reservations and startup estimates are independent of physical RAM", () => {
  const c = { allocatable: 50331648 * 1024, reserved: 36416 * 2 ** 20 };
  assert.equal((headroom(c) / GIB).toFixed(2), "12.44");
  assert.equal(fit(14 * GIB, headroom(c)), "Short by 1.56 GiB");
  c.reserved -= 6 * GIB;
  assert.equal((headroom(c) / GIB).toFixed(2), "18.44");
  assert.equal(fit(14 * GIB, headroom(c)), "Fits by memory");
  assert.equal(fit(GIB + 1, GIB), "Short by <0.01 GiB");
  assert.equal(fit(GIB, null), "Unknown");
  assert.equal(fit(null, 3 * GIB), "Unknown");
});
test("pending stays visible without a queue; never reuse an old pod warning", () => {
  for (const q of [1, 0]) {
    const [m] = mapRows(example({}, {}, q));
    assert.equal(m.queue, q);
    assert.equal(m.state, "Waiting for memory");
    assert.equal(m.seconds, 180);
    assert.equal(m.online, 0);
  }
  const ready = { phase: "Running", assigned: true, memoryBlocked: false, startedAt: ago(2) };
  assert.equal(
    mapRows(example(ready, { phase: "Running", ready: "true" }, 0))[0].state,
    "Running · empty",
  );
  assert.equal(
    mapRows(example({ phase: "Stopped", memoryBlocked: false }, { phase: "Stopped" }, 0))[0].state,
    "Stopped",
  );
  assert.equal(mapRows(example({}, { serverName: "replacement" }, 0))[0].state, "Pending");
});
test("current process uptime, connected counts, grace and restart markers are independent", () => {
  const data = example(
    {
      phase: "Running",
      assigned: true,
      createdAt: ago(14),
      startedAt: ago(6),
      memoryBlocked: false,
      restarts: 1,
    },
    { phase: "Stopping", map: "The Pit", players: "1", ready: "true" },
    0,
  );
  const [m] = mapRows(data);
  assert.equal(m.state, "Playing");
  assert.equal(m.seconds, 360);
  assert.equal(m.restarts, 1);
  data.mapFacts[2].actual = 0;
  data.mapFacts[2].inGracePeriod = 1;
  assert.equal(mapRows(data)[0].online, 0);
  assert.equal(sortMaps([m, mapRows(example())[0]], "priority", false)[0].state, "Waiting for memory");
});
test("history samples once per bucket, retains gaps, expires and never stores server objects", () => {
  const id = "sample";
  for (const t of [ago(11000), ago(8), ago(7.9), ago(0)])
    recordSnapshot(id, { ...example(), collectedAt: t });
  const samples = readSamples(id);
  assert.equal(samples.length, 2);
  assert.ok(!JSON.stringify(samples).includes("Polar"));
  const p = series(samples, "cpu", now - 3600000, now);
  assert.equal(p.length, 2);
  assert.equal(p[1].gap, true);
  assert.deepEqual(series(samples, "reserved", now - 3600000, now), []);
  forgetSamples(id);
  assert.deepEqual(readSamples(id), []);
});
test("a weekly view preserves short player peaks, zero and missing readings", () => {
  const rows = [0, 7, 0, null, 2].map((players, i) => ({ time: now - (4 - i) * 120000, players }));
  const points = series(rows, "players", now - 7 * 86400000, now);
  assert.deepEqual(
    points.map((p) => p.value),
    [0, 7, 0, 2],
  );
  assert.deepEqual(
    points.map((p) => p.gap),
    [true, false, false, true],
  );
});
test("chart ticks cover constant, fractional and whole-person scales", () => {
  for (const expanded of [true, false]) {
    for (const [field, min, max] of [
      ["players", 0, 0],
      ["players", 1, 7],
      ["players", 1, 15],
      ["physical", 3.5, 3.5],
      ["cpu", 2, 99.9],
      ["disk", 107.001, 107.006],
      ["reserved", 12, 48],
    ]) {
      const axis = historyTicks(field, min, max, expanded);
      assert.ok(axis[0] <= min && axis.at(-1) >= max);
      assert.ok(axis.length >= 3 && axis.every((v, i) => !i || v > axis[i - 1]));
      if (field === "players") assert.ok(axis.every(Number.isInteger));
    }
  }
});
test("restart times skip gaps, use the later repeated hour and reject unknown configurations", () => {
  const date = (h, iso) =>
    nextRestart({ restartTz: "America/New_York", restartHour: h, restartMinute: 30 }, Date.parse(iso));
  assert.equal(date(2, "2026-03-08T05:00:00Z"), Date.parse("2026-03-09T06:30:00Z"));
  assert.equal(date(1, "2026-11-01T04:00:00Z"), Date.parse("2026-11-01T06:30:00Z"));
  assert.equal(nextRestart({ restartTz: "invalid", restartHour: 12, restartMinute: 0 }, now), null);
  assert.equal(
    nextRestart({ restartTz: "UTC", restartHour: 12, restartMinute: 0, restartEnabled: false }, now),
    null,
  );
});
