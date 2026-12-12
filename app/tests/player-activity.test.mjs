import test from "node:test";
import assert from "node:assert/strict";
import {
  ActivityWindow,
  DAY,
  MAX_EVENTS,
  MAX_BYTES,
  activityStats,
  connection,
  mapLabel,
  serverTime,
} from "../src/utils/player-activity.ts";

const clock = Date.UTC(2026, 0, 2);
const player = (online = "Offline", extra = {}) => ({
  characterId: "9007199254740993",
  online,
  partitionId: 7,
  name: "Fixture",
  flsId: "mock",
  session: { sampledAt: clock, graceUntil: clock + 10000, loginAt: clock - 5000, map: "The Pit" },
  ...extra,
});
test("grace uses server time and an explicit offline state, never a recent logout alone", () => {
  assert.equal(connection(player("Online")), "Online");
  assert.equal(connection(player("LoggingOut")), "Logging out");
  assert.equal(connection(player("Pending")), "Unknown");
  assert.equal(connection(player(), 9999), "Slot held");
  assert.equal(connection(player(), 10000), "Offline");
  assert.equal(connection(player("Offline", { session: undefined })), "Offline");
  assert.equal(serverTime(player(), 5000), clock + 5000);
});
test("legacy rows use only a unique partition match", () => {
  const row = player("Online", { session: null });
  const stat = { partitionIndex: 7, map: "Deep Desert #7" };
  const status = { battlegroup: { serverStats: [stat] } };
  assert.equal(mapLabel(row, status), "Deep Desert #7");
  status.battlegroup.serverStats.push(stat);
  assert.equal(mapLabel(row, status), "");
  assert.equal(mapLabel(player(), status), "The Pit #7");
});
test("a repeated snapshot, hidden player or search change never invents a disconnect", () => {
  const log = new ActivityWindow();
  const row = player("Online");
  log.observe("a", [row], undefined, clock);
  log.observe("a", [row], undefined, clock + 1);
  log.observe("a", [], undefined, clock + 2);
  log.observe("b", [row], undefined, clock + 3);
  const history = log.recent("a", row.characterId, clock + 4);
  assert.equal(history.length, 1);
  assert.equal(history[0].map, "The Pit #7");
  assert.ok(!JSON.stringify(history).includes("Fixture"));
  assert.ok(!JSON.stringify(history).includes("mock"));
  log.forget("b");
  assert.deepEqual(log.recent("b", row.characterId, clock + 5), []);
  assert.equal(log.recent("a", row.characterId, clock + DAY).length, 0);
});
test("one oldest-first budget applies across all servers, including byte-heavy records", () => {
  for (const server of ["sample", "界".repeat(300)]) {
    const log = new ActivityWindow();
    const row = player("Online");
    for (let i = 0; i < 700; i++) {
      log.observe(server + (i % 2), [{ ...row, partitionId: i }], undefined, clock + i);
    }
    const events = [0, 1].flatMap((n) => log.recent(server + n, row.characterId, clock + 999));
    if (server === "sample") assert.equal(events.length, MAX_EVENTS);
    else assert.ok(events.length < MAX_EVENTS);
    assert.ok(Buffer.byteLength(JSON.stringify(events)) <= MAX_BYTES);
    assert.ok(events.some((e) => e.at === clock + 699));
    assert.ok(events.every((e) => e.at >= clock + 700 - events.length));
  }
});
test("peak ignores gaps and old data; busiest hour needs comparable coverage", () => {
  const sparse = [
    { time: clock - 5, players: 4 },
    { time: clock - DAY - 1, players: 50 },
    { time: clock, players: null },
  ];
  assert.deepEqual(activityStats(sparse, clock), { peak: 4, busiest: null });
  const hour = 3600000;
  for (let i = 0; i < 16; i++)
    for (const n of [2, 3]) sparse.push({ time: clock - n * hour + i * 120000, players: n });
  assert.deepEqual(activityStats(sparse, clock), { peak: 4, busiest: clock - 3 * hour });
});
test("an idle window expires observations even when the tab is closed", (t) => {
  const prior = globalThis.window;
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: clock });
  globalThis.window = {};
  try {
    const log = new ActivityWindow();
    const row = player("Online");
    log.observe("a", [row], undefined, clock);
    t.mock.timers.tick(DAY);
    // Ask for a time inside the retention window: the timer actually removed it.
    assert.deepEqual(log.recent("a", row.characterId, clock + 1), []);
  } finally {
    if (prior === undefined) delete globalThis.window;
    else globalThis.window = prior;
  }
});
