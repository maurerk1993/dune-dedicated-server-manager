import { test } from "node:test";
import assert from "node:assert/strict";
import {
  inspect,
  matches,
  startupClues,
  referenceBuild,
  library,
} from "../src/utils/configuration.ts";

const row = (key, value, placed = true) => ({ key, value, placed });
const file = (source, ...rows) => ({ source, modified: 200, rows });
const get = (items, key) => items.find((x) => x.key === key);

test("separates references, generated and user entries; accepts exact endpoints", () => {
  const items = inspect([
    file(
      "generated",
      row("LandsraadContributionMultiplier", "12"),
      row("LootRespawnSpeed", "0.1"),
      row("GlobalXpMultiplier", "10"),
    ),
    file("custom", row("GlobalXpMultiplier", "10")),
    file("template", row("GlobalXpMultiplier", "1"), row("CombatXp", "1")),
  ]);
  assert.equal(get(items, "GlobalXpMultiplier").template, "1");
  assert.equal(get(items, "GlobalXpMultiplier").value, "10");
  assert.equal(get(items, "GlobalXpMultiplier").check, "In range");
  assert.equal(get(items, "LootRespawnSpeed").check, "In range");
  assert.equal(get(items, "CombatXp").check, "Reference");
  assert.equal(get(items, "LandsraadContributionMultiplier").check, "Review");
  assert.equal(items.filter((x) => x.issues.length).length, 1);
  assert.ok(matches(get(items, "Dune.GlobalMiningOutputMultiplier"), referenceBuild));
  assert.ok(matches(get(items, "GatheringAmount"), "0.1–10"));
  assert.equal(items.length, Object.keys(library).length);
});

test("conflicts, type failures, duplicates, misplaced values and overlap are not silently resolved", () => {
  const items = inspect([
    file(
      "generated",
      row("GatheringAmount", "3"),
      row("CraftingCost", "2"),
      row("FiefdomLimit", "1.1"),
    ),
    file(
      "engine",
      row("Dune.GlobalMiningOutputMultiplier", "2"),
      row("Dune.GlobalVehicleMiningOutputMultiplier", "1"),
    ),
    file(
      "custom",
      row("CraftingCost", "1"),
      row("CombatXp", "2"),
      row("CombatXp", "2"),
      row("NPCHealth", null),
    ),
    file("game", row("GlobalXpMultiplier", "2", false)),
  ]);
  for (const key of [
    "GatheringAmount",
    "Dune.GlobalMiningOutputMultiplier",
    "CraftingCost",
    "CombatXp",
    "FiefdomLimit",
    "NPCHealth",
    "GlobalXpMultiplier",
  ])
    assert.equal(get(items, key).check, "Review", key);
  assert.equal(get(items, "CraftingCost").value, null);
  assert.equal(get(items, "Dune.GlobalVehicleMiningOutputMultiplier").check, "File only");
});

test("only dated running maps and user edits provide startup clues", () => {
  const files = ["game", "generated", "template"].map((s) => file(s));
  const facts = [
    { label: "Example", phase: "Running", startedAt: new Date(100000).toISOString() },
    { phase: "Running", startedAt: new Date(250000).toISOString() },
    { phase: "Stopped", startedAt: new Date(50000).toISOString() },
    { phase: "Running", startedAt: "unknown" },
  ];
  assert.deepEqual(startupClues(files, facts), [
    { file: "UserGame.ini", edited: 200000, maps: ["Example"] },
  ]);
  assert.deepEqual(startupClues(files), []);
});
