import { test } from "node:test";
import assert from "node:assert/strict";
import {
  historyFor,
  revision,
  retention,
  compare,
  profileKey,
  prune,
} from "../src/utils/configuration-history.ts";
import { overlaps } from "../src/utils/configuration.ts";
import { estimate, budget, scenarios } from "../src/utils/configuration-planning.ts";

const id = await profileKey("synthetic"),
  other = await profileKey("elsewhere");
const shot = (checked, value = "1", build = "123-0-shipping") => ({
  checked,
  build,
  files: [{ source: "generated", rows: [{ key: "GatheringAmount", value, placed: true }] }],
});
function storage() {
  let text = null;
  return {
    getItem: () => text,
    setItem: (_, s) => {
      text = s;
    },
    removeItem: () => {
      text = null;
    },
  };
}

test("profile-specific changes, repeated checks, builds, expiry and clear", () => {
  const db = storage();
  const save = (k, s) => historyFor(k, s, db, s.checked);
  assert.equal(save(id, shot(1)).length, 1);
  assert.equal(save(id, shot(2)).length, 1);
  save(other, shot(3, "2"));
  const updates = save(id, shot(4, "1", "124-0-shipping"));
  assert.equal(updates.length, 2);
  assert.equal(updates[1].checked, 2);
  assert.deepEqual(compare(updates[1], updates[0], overlaps), []);
  assert.equal(save(id, shot(5, "0")).length, 3);
  assert.equal(historyFor(id, "clear", db, 6).length, 0);
  assert.equal(historyFor(other, undefined, db, 7).length, 1);
  assert.equal(historyFor(other, undefined, db, retention + 3).length, 0);
  assert.equal(db.getItem(), null);
});
test("history only accepts recognized sources, scalar values and sanitized build labels", () => {
  const db = storage();
  assert.equal(revision(id, shot(1, "untrusted")), null);
  assert.equal(revision(id, shot(1, "1", "untrusted")).build, "");
  const bad = shot(1);
  bad.files[0].rows[0].key = "Unrelated";
  assert.equal(revision(id, bad), null);
  db.setItem("", "malformed");
  assert.deepEqual(historyFor(id, undefined, db, 8), []);
  assert.equal(db.getItem(), null);
  assert.equal(
    historyFor(id, undefined, {
      getItem() {
        throw new Error();
      },
    }),
    null,
  );
});
test("oldest first pruning respects per-profile, global count and storage limits", () => {
  const profiles = [id, other, fixtureId(3), fixtureId(4)];
  function fixtureId(n) {
    return String(n).repeat(64);
  }
  const rows = Array.from({ length: 100 }, (_, i) => revision(profiles[i % 4], shot(i, String(i))));
  const history = prune(rows, 101);
  assert.equal(history.length, 60);
  assert.equal(history[0].checked, 99);
  assert.equal(
    prune(
      rows.filter((r) => r.profile === id),
      101,
    ).length,
    20,
  );
  for (const r of rows) r.values["generated/CombatXp"] = Array(192).fill("1234567890.1");
  const big = prune(rows, 101);
  assert.ok(JSON.stringify(big).length * 2 <= 256 * 1024);
  assert.ok(big.length > 0 && big.length < 60);
});
test("compare only within a profile and flag related replacements tentatively", () => {
  const a = revision(id, shot(2));
  const b = revision(id, shot(3, "2"));
  assert.equal(compare(a, b, overlaps)[0].kind, "Changed");
  assert.deepEqual(compare(a, revision(other, shot(3, "3")), overlaps), []);
  b.values = { "engine/Dune.GlobalMiningOutputMultiplier": ["3"] };
  const changed = compare(a, b, overlaps);
  assert.deepEqual(
    changed.map((x) => x.kind),
    ["Removed", "Added"],
  );
  assert.equal(changed[0].possible, "Dune.GlobalMiningOutputMultiplier");
});
test("scenario calculations separate stacking and opposite respawn directions", () => {
  const calc = (name, factor, other = "1") =>
    estimate(
      scenarios.find((s) => s.name === name),
      "100",
      factor,
      other,
    );
  assert.deepEqual(calc("Vehicle mining", "2", "3"), { first: 200, combined: 600 });
  assert.equal(calc("Landsraad specialization XP", "5", "5").combined, 2500);
  assert.equal(calc("Landsraad contribution", "0").first, 0);
  assert.equal(calc("House Scrip", "2", "12").first, 200);
  assert.equal(calc("Loot respawn", "2").first, 200);
  assert.equal(calc("Resource respawn", "2").first, 50);
  for (const v of ["", "NaN", "-1", "0", "0.001", "1e32"])
    assert.equal(calc("Resource respawn", v), null);
});
test("unknown requests and expired capacity never yield a positive fit", () => {
  assert.equal(budget([], 10), null);
  assert.equal(budget([{ bytes: null }], 10), null);
  assert.equal(budget([{ bytes: 9 }], null).remaining, null);
  assert.equal(budget([{ bytes: 5 }, { bytes: 7 }], 10).remaining, -2);
  assert.equal(budget([{ bytes: 7 }], -1).remaining, -8);
});
