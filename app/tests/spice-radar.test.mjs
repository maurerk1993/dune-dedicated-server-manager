import assert from "node:assert/strict";
import test from "node:test";
import { acceptRadar, formatFieldBalance, formatStormElapsed, radarActivitySummary, radarDeadline, radarFresh, radarRemaining, radarSector, singleFlightRadar, RADAR_MAX_AGE_MS } from "../src/utils/spice-radar.ts";

const now = Date.UTC(2030, 0, 1);
const iso = n => new Date(n).toISOString();
const pit = { id: "test-pit", state: "active", x: 0.50, y: 0.40, activityKey: "test-event" };
const snapshot = (changes = {}) => ({ collectedAt: iso(now), layoutKey: "sample-cycle", layoutLabel: "Sample", validUntil: iso(now + 86400000), note: null, stormLogStatus: "sampled", pits: [pit], ...changes });

test("storm timer accepts only past UTC observations on a current scoped reading", () => {
  const start = now - 1842_000;
  const first = acceptRadar(null, snapshot({ lastStormStartedAt: iso(start) }), now);
  assert.equal(first.lastStormMs, start);
  assert.equal(first.snapshot.stormLogStatus, "sampled");
  assert.equal(acceptRadar(first, snapshot({ lastStormStartedAt: iso(start).replace("Z", "+00:00") }), now).lastStormMs, start);
  for (const value of [undefined, null, now, "", "2029-02-30T12:00:00Z", "2029-12-30", "2029-12-30T15:31:04", iso(now + 1000)]) {
    const reading = acceptRadar(first, snapshot({ lastStormStartedAt: value }), now);
    assert.equal(reading.lastStormMs, null);
    assert.equal(reading.snapshot.stormLogStatus, value == null ? "sampled" : "unavailable");
    assert.equal(reading.snapshot.pits[0].state, "active");
  }
  assert.equal(acceptRadar(first, snapshot({ layoutKey: "different-run", lastStormStartedAt: null }), now).lastStormMs, null);
  assert.equal(acceptRadar(first, snapshot({ layoutKey: null, validUntil: null, pits: [], lastStormStartedAt: iso(start) }), now).lastStormMs, null);
  assert.equal(acceptRadar(first, snapshot({ collectedAt: iso(now - 2000), lastStormStartedAt: iso(now - 1000) }), now).lastStormMs, null);
});

test("only a scoped, successful storm-log sample may report that no start was found", () => {
  const event = iso(now - 1800000);
  const previous = acceptRadar(null, snapshot({ lastStormStartedAt: event }), now);
  for (const status of ["unavailable", undefined, null, "unknown"]) {
    for (const timestamp of [null, event]) {
      const reading = acceptRadar(previous, snapshot({ stormLogStatus: status, lastStormStartedAt: timestamp }), now);
      assert.equal(reading.lastStormMs, null, "do not carry over a stale time or accept one from an unavailable source");
      assert.equal(reading.snapshot.stormLogStatus, "unavailable");
    }
  }
  assert.equal(acceptRadar(previous, snapshot({ layoutKey: null, validUntil: null, pits: [] }), now).snapshot.stormLogStatus, "unavailable");
  assert.throws(() => acceptRadar(previous, snapshot({ validUntil: iso(now) }), now), /Expired/);
});

test("storm clock reports elapsed time, never a countdown", () => {
  for (const [seconds, expected] of [[0, "0s"], [2, "2s"], [60, "1m 00s"], [1122, "18m 42s"], [3601, "1h 00m 01s"], [90061, "1d 01h 01m 01s"]]) {
    assert.equal(formatStormElapsed(now - seconds * 1000, now), expected);
  }
  assert.equal(formatStormElapsed(now + 5000, now), null);
  assert.equal(formatStormElapsed(NaN, now), null);
});

test("mapped sites with missing activity are not reported as zero active or confirmed inactive", () => {
  const summary = (...states) => radarActivitySummary(states.map(state => ({ state })));
  assert.equal(summary(), "No verified locations to display");
  assert.equal(summary(...Array(5).fill("unknown")), "5 large pits · No active pit confirmed · 5 unknown");
  assert.equal(summary("inactive", "unknown"), "2 large pits · No active pit confirmed · 1 unknown");
  assert.equal(summary("active", "unknown"), "2 large pits · 1 confirmed active · 1 unknown");
  assert.equal(summary("inactive"), "1 large pit · Confirmed inactive");
  assert.equal(summary("inactive", "inactive"), "2 large pits · All confirmed inactive");
  assert.equal(summary("inactive", "active"), "2 large pits · 1 active");
});

test("field units stay exact and are shown only for a confirmed active field", () => {
  assert.equal(radarRemaining({...pit, remainingResourceUnits:"9007199254740993"}, "en-US"), "9,007,199,254,740,993");
  for (const value of [undefined, null, 1200, "", "001", "-1", "3.5", "oops"]) {
    assert.equal(radarRemaining({...pit, remainingResourceUnits:value}), null);
  }
  for (const state of ["inactive", "unknown"]) {
    assert.equal(radarRemaining({...pit, state, remainingResourceUnits:"1000"}), null);
  }
});

test("off-atlas balances stay separate from pits, first-seen times, and active counts", () => {
  const candidate = { id: "example-field", sectors: ["H2", "G1", "H2"], remainingResourceUnits: "9007199254740993" };
  const reading = acceptRadar(null, snapshot({ pits: [{ ...pit, state: "unknown" }], offAtlasCandidates: [candidate] }), now);
  assert.deepEqual(reading.snapshot.offAtlasCandidates, [{ ...candidate, sectors: ["H2", "G1"] }]);
  assert.equal(formatFieldBalance(reading.snapshot.offAtlasCandidates[0].remainingResourceUnits, "en-US"), "9,007,199,254,740,993");
  assert.equal(reading.firstSeen.size, 0);
  assert.equal(radarActivitySummary(reading.snapshot.pits), "1 large pit · No active pit confirmed · 1 unknown");
});

test("missing or unusable optional candidates never invalidate a confirmed reading", () => {
  const candidate = { id: "example-field", sectors: ["D2"], remainingResourceUnits: "100000" };
  const read = raw => acceptRadar(null, snapshot({ offAtlasCandidates: raw }), now);
  for (const raw of [undefined, null, {}, [], [null, {}], [candidate, candidate], [{ ...candidate, id: pit.id }],
    [{ ...candidate, remainingResourceUnits: "9223372036854775808" }], [{ ...candidate, remainingResourceUnits: 100 }],
    [{ ...candidate, sectors: "D2" }], [{ ...candidate, sectors: ["D2", "X9"] }], [{ ...candidate, sectors: [] }]]) {
    const reading = read(raw);
    assert.deepEqual(reading.snapshot.offAtlasCandidates, []);
    assert.equal(reading.snapshot.pits[0].state, "active");
  }
  assert.deepEqual(read([{}, candidate]).snapshot.offAtlasCandidates, [candidate]);
  const unscoped = snapshot({ layoutKey: null, validUntil: null, pits: [], offAtlasCandidates: [candidate] });
  assert.deepEqual(acceptRadar(null, unscoped, now).snapshot.offAtlasCandidates, []);
});

test("grid orientation and edge coordinates match the Deep Desert sectors", () => {
  for (const [x, y, sector] of [[0, 0, "I1"], [1, 0, "I9"], [0, 1, "A1"], [1, 1, "A9"], [0.5, 0.4, "F5"]]) {
    assert.equal(radarSector({ x, y }), sector);
  }
});
test("rotation, age and invalid timestamps expire a reading", () => {
  const expiring = snapshot({validUntil:iso(now+20)});
  assert.equal(radarDeadline(expiring),now+20);
  assert.ok(!radarFresh(expiring,now+20));
  assert.ok(!radarFresh(snapshot(),now+RADAR_MAX_AGE_MS));
  for (const bad of [snapshot({validUntil:"bad"}),snapshot({collectedAt:"bad"}), snapshot({collectedAt:iso(now+3600000)})]) {
    assert.throws(()=>acceptRadar(null,bad,now));
  }
});
test("unknown layout cannot leak previous pins and malformed coordinates cannot turn into real sites", () => {
  const reading = acceptRadar(null,snapshot(),now);
  const empty = acceptRadar(reading,snapshot({layoutKey:null,pits:[]}),now);
  assert.equal(empty.snapshot.pits.length,0);
  assert.equal(empty.firstSeen.size,0);
  for(const invalid of [snapshot({layoutKey:null}),snapshot({validUntil:null}),snapshot({pits:[{...pit,x:1.01}]}),snapshot({pits:[pit,pit]}),snapshot({pits:[{...pit,state:"offline"}]})]){
    assert.throws(()=>acceptRadar(null,invalid,now));
  }
});
test("first observed time is local, continuous, and scoped to the event and rotation", () => {
  const first = acceptRadar(null,snapshot(),now);
  const next = snapshot({collectedAt:iso(now+60000)});
  assert.equal(acceptRadar(first,next,now+60000).firstSeen.get(pit.id),now);
  for(const change of [{layoutKey:"new-cycle"}, {pits:[{...pit,activityKey:"different-event"}]}]){
    assert.equal(acceptRadar(first,{...next,...change},now+60000).firstSeen.get(pit.id),now+60000);
  }
  for(const state of ["unknown","inactive"]){
    const lost = acceptRadar(first,snapshot({pits:[{...pit,state}]}),now);
    assert.equal(lost.firstSeen.size,0);
    assert.equal(acceptRadar(lost,next,now+60000).firstSeen.get(pit.id),now+60000);
  }
  const delayed = now+RADAR_MAX_AGE_MS+1;
  assert.equal(acceptRadar(first,snapshot({collectedAt:iso(delayed)}),delayed).firstSeen.get(pit.id),delayed);
});
test("simultaneous checks share a read for their target and a failed read can retry", async () => {
  const check = singleFlightRadar();
  let calls=0, finish;
  const request=()=>{calls++; return new Promise(resolve=>{finish=resolve;});};
  const a=check("first",request), b=check("first",request);
  assert.equal(a,b);
  await Promise.resolve();
  assert.equal(calls,1);
  assert.equal(await check("different",async()=>"other"),"other");
  finish("done");
  assert.equal(await a,"done");
  await assert.rejects(check("first",async()=>{throw Error("failed");}));
  assert.equal(await check("first",async()=>"recovered"),"recovered");
});
