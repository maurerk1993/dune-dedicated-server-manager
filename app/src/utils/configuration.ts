import definitions from "../data/configuration.json" with { type: "json" };
import type { MapFact } from "../types/server";

export const sourceNames = {
  custom: "UserServerCustomSettings.ini",
  generated: "ServerCustomSettings.ini",
  engine: "UserEngine.ini",
  game: "UserGame.ini",
  template: "Funcom template",
};
export type Source = keyof typeof sourceNames;
export type Setting = { key: string; value: string | null; placed: boolean };
export type FileReading = { source: Source; modified: number | null; rows: Setting[] };
export type ConfigSnapshot = { checked: number; build: string; files: FileReading[] };
type Definition = { name: string; group: string; rule: string; help: string; earlier?: string };
export const library: Record<string, Definition> = definitions;
// The customization ranges are reference information from the vendor template,
// not clamps. The console defaults are from an earlier binary inventory.
export const referenceBuild = "2124138-0-shipping";
export const overlaps: [string, string][] = [
  ["GatheringAmount", "Dune.GlobalMiningOutputMultiplier"],
  ["GatheringAmount", "Dune.GlobalVehicleMiningOutputMultiplier"],
  ["LandsraadSpecializationXpMultiplier", "dw.LandsraadMissionRewardMultiplierSpecializationXP"],
  ["LandsraadFactionStandingMultiplier", "dw.LandsraadMissionRewardMultiplierFactionXP"],
  ["FuelBurnTimeMultiplier", "dw.FuelBurningMultiplier"],
  ["bAllowSandstorms", "Sandstorm.Enabled"],
  ["bAllowSandworms", "sandworm.dune.Enabled"],
];

export function range(rule: string) {
  if (rule.includes(":")) return rule.replace(":", "–");
  if (rule === "bool") return "Off / On";
  if (rule.includes(",")) return rule.split(",").join(" / ");
  return "Unknown";
}

export function display(key: string, value?: string | null) {
  if (value == null) return "—";
  if (library[key].rule === "bool") return value === "1" ? "On" : "Off";
  return value;
}

function validate(key: string, value: string | null) {
  const { rule } = library[key];
  if (value == null) return "Unrecognized value. Original text withheld.";
  if ((rule === "int" || key === "FiefdomLimit") && !Number.isInteger(+value))
    return "Expected a whole number.";
  if (rule.includes(":")) {
    const [min, max] = rule.split(":").map(Number);
    if (+value < min || +value > max) return "Outside the reference range of " + range(rule) + ".";
  }
  return null;
}
export function inspect(files: FileReading[] = []) {
  const items = files.flatMap((f) => f.rows.map((row) => ({ ...row, source: f.source })));
  const results = Object.entries(library).map(([key, def]) => {
    const hits = items.filter((v) => v.key === key);
    const template = hits.find((v) => v.source === "template" && v.placed)?.value;
    const records = hits.filter((v) => v.source !== "template");
    const problems = new Set<string>();
    for (const r of records) {
      const file = sourceNames[r.source];
      if (!r.placed) problems.add(file + ": Unexpected file or section.");
      if (records.filter((other) => other.source === r.source).length > 1)
        problems.add(file + ": Duplicate scalar key.");
      const issue = validate(key, r.value);
      if (issue) problems.add(file + ": " + issue);
    }
    const unique = new Set(records.map((r) => r.value));
    if (unique.size > 1) problems.add("Values disagree. Runtime precedence is unknown.");
    const value = unique.size === 1 ? records[0].value : null;
    return { key, ...def, template, records, value, problems };
  });
  const byKey = new Map(results.map((r) => [r.key, r]));
  for (const [a, b] of overlaps) {
    const x = byKey.get(a)!,
      y = byKey.get(b)!;
    if (x.value == null || y.value == null) continue;
    if (x.rule === "bool" ? x.value !== y.value : x.value !== "1" && y.value !== "1") {
      x.problems.add("Also configured: " + y.name + ". Combined behavior unverified.");
      y.problems.add("Also configured: " + x.name + ". Combined behavior unverified.");
    }
  }
  return results
    .map((r) => ({
      ...r,
      issues: [...r.problems],
      check: r.problems.size
        ? "Review"
        : !r.records.length
          ? "Reference"
          : r.rule.includes(":")
            ? "In range"
            : r.rule === "number" || r.rule === "int"
              ? "File only"
              : "Recognized",
    }))
    .sort(
      (a, b) =>
        Number(b.check === "Review") - Number(a.check === "Review") ||
        Number(!!b.records.length) - Number(!!a.records.length),
    );
}
export type Finding = ReturnType<typeof inspect>[number];

export function matches(r: Finding, query: string) {
  return [
    r.key,
    r.name,
    r.group,
    r.help,
    r.template,
    r.earlier,
    range(r.rule),
    r.value,
    ...r.records.map((s) => sourceNames[s.source]),
    r.earlier ? referenceBuild : "template",
  ]
    .join(" ")
    .toLowerCase()
    .includes(query.trim().toLowerCase());
}

// Compare user edits only. Generated files may be rewritten during startup.
export function startupClues(files: FileReading[], maps?: MapFact[]) {
  const running =
    maps?.filter(
      (m) => m.phase === "Running" && m.startedAt && Number.isFinite(Date.parse(m.startedAt)),
    ) ?? [];
  return files.flatMap((f) => {
    if (!f.modified || f.source === "generated" || f.source === "template") return [];
    const edited = f.modified * 1000;
    const older = running.filter((m) => Date.parse(m.startedAt!) < edited);
    return older.length
      ? [
          {
            file: sourceNames[f.source],
            edited,
            maps: older.map((m) => m.label || m.map || "Running map"),
          },
        ]
      : [];
  });
}
