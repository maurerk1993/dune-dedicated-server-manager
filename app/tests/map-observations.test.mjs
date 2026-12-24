import test from "node:test";
import assert from "node:assert/strict";
import { mapRows } from "../src/utils/dashboard-maps.ts";
import {
  observeMaps,
  observation,
  mapHistory,
  interruptMaps,
  forgetMaps,
} from "../src/utils/map-observations.ts";

const base = Date.UTC(2026, 0, 1);
const ts = (s) => base + s * 1000;
const iso = (s) => new Date(ts(s)).toISOString();
const identity = { partition: 9, map: "Example", label: "Example" };
function sample(id, s, changes = {}, counts = {}) {
  const row = {
    ...identity,
    phase: "Pending",
    createdAt: iso(0),
    reporter: "example",
    assigned: false,
    memoryBlocked: true,
    ...changes,
  };
  const ready = row.phase === "Running";
  const demand = {
    partition: 9,
    phase: "Demand",
    queued: 0,
    actual: 0,
    inGracePeriod: 0,
    inTransit: 0,
    ...counts,
  };
  const maps = mapRows({
    collectedAt: iso(s),
    battlegroup: {
      serverStats: ready
        ? [
            {
              map: "Example #9",
              rawMap: "Example",
              serverName: row.reporter,
              partitionIndex: 9,
              players: "0",
              phase: "Running",
              ready: "true",
            },
          ]
        : [],
    },
    mapFacts: [row, demand],
  });
  assert.equal(maps.length, 1);
  observeMaps(id, maps, ts(s));
  return { m: maps[0], o: observation(id, maps[0], ts(s)), h: mapHistory(id, maps[0], ts(s)) };
}
const running = {
  phase: "Running",
  assigned: true,
  startedAt: iso(20),
  memoryBlocked: false,
  restarts: 0,
};
test("restart placeholders have separate keys, clocks and no partition-zero demand", () => {
  const serverStats = ["Basin", "Overmap", "Desert"].map((rawMap) => ({
    rawMap,
    map: rawMap + " #0",
    partitionIndex: 0,
    serverName: "shared",
    players: "",
    ready: "false",
    phase: "Initializing",
  }));
  const mapFacts = serverStats.map(({ rawMap }, i) => ({
    map: rawMap,
    partition: 0,
    reporter: i ? "boot-" + i : "shared",
    phase: "Running",
    startedAt: iso(i),
  }));
  mapFacts.push({ phase: "Demand", partition: 0, actual: 3, queued: 2 });
  const read = (stats) =>
    mapRows(
      { collectedAt: iso(10), battlegroup: { serverStats: stats }, mapFacts },
      { demand: { 0: [3, 2] } },
    );
  const rows = read(serverStats);
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows.map((m) => m.key)).size, 3);
  assert.deepEqual(
    rows.map((m) => m.seconds),
    [10, 9, 8],
  );
  assert.deepEqual(
    rows.map((m) => m.row.map),
    ["Basin", "Overmap", "Desert"],
  );
  assert.ok(rows.every((m) => m.state === "Initializing" && m.queue === null && m.online === null));
  assert.deepEqual(
    read([...serverStats].reverse())
      .reverse()
      .map((m) => m.key),
    rows.map((m) => m.key),
  );
});

test("identical placeholders stay distinct and valid instances of one map stay independent", () => {
  const stat = {
    rawMap: "Example",
    map: "Example",
    players: "",
    ready: "false",
    phase: "Initializing",
  };
  const boot = mapRows({ battlegroup: { serverStats: [stat, stat] } });
  assert.equal(boot.length, 2);
  assert.notEqual(boot[0].key, boot[1].key);
  const serverStats = [1, 31].map((partitionIndex) => ({
    ...stat,
    partitionIndex,
    serverName: "shared",
    ready: "true",
    phase: "Running",
    players: "0",
  }));
  const mapFacts = [
    { map: "Example", partition: 31, reporter: "shared", phase: "Running" },
    { map: "Old", partition: 1, reporter: "shared", phase: "Failed" },
  ];
  const rows = mapRows({ battlegroup: { serverStats }, mapFacts });
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].key, rows[1].key);
  assert.equal(rows[0].pod, undefined);
  assert.equal(rows[1].pod, mapFacts[0]);
  assert.ok(rows.every((m) => m.state === "Running · empty"));
});

test("a stale pod cannot claim a partition already assigned to a different map", () => {
  const boot = {
    rawMap: "Starting",
    map: "Starting",
    ready: "false",
    phase: "Initializing",
    players: "",
  };
  const live = {
    rawMap: "Live",
    map: "Live #17",
    partitionIndex: 17,
    ready: "true",
    phase: "Running",
    players: "3",
  };
  const mapFacts = [
    { map: "Starting", partition: 17, reporter: "old", phase: "Running" },
    { phase: "Demand", partition: 17, actual: 3, queued: 1 },
  ];
  for (const serverStats of [
    [boot, live],
    [live, boot],
  ]) {
    const rows = mapRows({ battlegroup: { serverStats }, mapFacts });
    assert.equal(rows.length, 2);
    const starting = rows.find((m) => m.row.rawMap === "Starting");
    assert.equal(starting.pod, undefined);
    assert.equal(starting.online, null);
    assert.equal(starting.queue, null);
    assert.equal(rows.find((m) => m.row.rawMap === "Live").online, 3);
  }
});

test("the scaling target replaces an unassigned startup ordinal without duplicating the row", () => {
  const rows = mapRows({
    collectedAt: iso(5),
    battlegroup: {
      serverStats: [
        {
          rawMap: "Example",
          map: "Example #0",
          partitionIndex: 0,
          players: "",
          ready: "false",
          phase: "Initializing",
        },
      ],
    },
    mapFacts: [
      { ...identity, phase: "Pending", assigned: false, memoryBlocked: true },
      { phase: "Demand", partition: 9, queued: 1, actual: 0 },
    ],
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].row.map, "Example #9");
  assert.equal(rows[0].state, "Waiting for memory");
  assert.equal(rows[0].queue, 1);
});

test("only repeated, complete fresh readings flag possible abandoned startups", () => {
  for (const [i, partial] of [
    { inTransit: 1 },
    { inGracePeriod: 1 },
    { actual: 1 },
    { inTransit: null },
    { actual: null },
    { queued: null },
  ].entries()) {
    const id = "empty" + i;
    assert.equal(sample(id, 0, {}, { queued: 1 }).m.queue, 1);
    assert.equal(sample(id, 15).o.possible, false);
    assert.equal(sample(id, 90, {}, partial).o.possible, false);
  }
  sample("ab", 0, {}, { queued: 2 });
  assert.equal(sample("ab", 10).o.possible, false);
  assert.equal(sample("ab", 70).o.possible, true);
  assert.equal(sample("ab", 80, {}, { queued: 1 }).o.possible, false);
  assert.equal(sample("ab", 200, { createdAt: iso(195) }).o.possible, false);
});
test("launch history follows the partition from scale to runtime, not a group age", () => {
  const id = "history";
  sample(id, 0, {}, { queued: 1 });
  sample(id, 15, { ...running, phase: "Initializing", startedAt: iso(12) });
  const r = sample(id, 30, { ...running, startedAt: iso(12) }, { actual: 1 });
  assert.equal(r.o.queued, ts(0));
  assert.equal(r.o.initializing, ts(15));
  assert.equal(r.o.entered, ts(30));
  assert.equal(r.h.average, 30000);
  assert.equal(r.h.count, 1);
  assert.equal(sample(id, 45, { ...running, startedAt: iso(12) }).h.count, 1);
  assert.equal(sample(id, 60, { ...running, restarts: 1, startedAt: iso(55) }).h.restarts, 1);
  assert.equal(sample(id, 75, { ...running, restarts: 1, startedAt: iso(55) }).h.restarts, 1);
  assert.equal(mapHistory(id, r.m, ts(8 * 86400)).count, 0);
  forgetMaps(id);
  assert.equal(mapHistory(id, r.m, ts(80)).count, 0);
});
test("failed refresh, missing counts and travel interrupt observations", () => {
  const id = "gap";
  sample(id, 0, {}, { queued: 1 });
  interruptMaps(id);
  assert.equal(sample(id, 15, running).h.count, 0);
  assert.equal(sample(id, 45, running).o.empty, ts(15));
  assert.equal(sample(id, 60, running, { inTransit: null }).o.empty, undefined);
  const g = sample(id, 75, running, { inGracePeriod: 1 });
  assert.equal(g.o.empty, undefined);
  assert.equal(g.m.state, "Reconnect grace");
  assert.equal(sample(id, 90, running, { inTransit: 2 }).m.state, "In transit");
  assert.equal(sample(id, 105, running).o.empty, ts(105));
  assert.equal(sample(id, 240, running).o.empty, ts(240));
});

test("exit history stores known reasons only, and explicit shutdown is recorded once", () => {
  const id = "exits";
  sample(id, 20, running);
  const stopped = { phase: "Stopped", reporter: null, partition: null };
  const restart = sample(id, 50, {
    ...running,
    restarts: 1,
    startedAt: iso(45),
    exitReason: "Clean exit",
  });
  assert.equal(restart.h.recent[0].reason, "Clean exit");
  sample(id, 60, stopped);
  const result = sample(id, 70, stopped);
  assert.equal(result.h.recent.filter((e) => e.kind === "stopped").length, 1);
});
test("a failure is counted once and a clean replacement does not inherit the old request", () => {
  const id = "failure";
  sample(id, 0);
  assert.equal(sample(id, 15, { phase: "Failed" }).h.failed, 1);
  assert.equal(sample(id, 30, { phase: "Failed" }).h.failed, 1);
  assert.equal(sample(id, 45, { ...running, createdAt: iso(32), startedAt: iso(34) }).h.count, 0);
});
