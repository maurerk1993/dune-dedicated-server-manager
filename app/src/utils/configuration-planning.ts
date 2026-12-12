export const scenarios = [
  {
    name: "Personal mining",
    key: "GatheringAmount",
    extra: "Dune.GlobalMiningOutputMultiplier",
    unit: "units",
    mode: "multiply",
  },
  {
    name: "Vehicle mining",
    key: "GatheringAmount",
    extra: "Dune.GlobalVehicleMiningOutputMultiplier",
    unit: "units",
    mode: "multiply",
  },
  {
    name: "Landsraad contribution",
    key: "LandsraadContributionMultiplier",
    unit: "points",
    mode: "multiply",
  },
  {
    name: "Landsraad specialization XP",
    key: "LandsraadSpecializationXpMultiplier",
    extra: "dw.LandsraadMissionRewardMultiplierSpecializationXP",
    unit: "XP",
    mode: "multiply",
  },
  {
    name: "Landsraad faction standing",
    key: "LandsraadFactionStandingMultiplier",
    extra: "dw.LandsraadMissionRewardMultiplierFactionXP",
    unit: "standing",
    mode: "multiply",
  },
  {
    name: "House Scrip",
    key: "dw.LandsraadMissionRewardMultiplierHouseCredit",
    unit: "Scrip",
    mode: "multiply",
  },
  { name: "Resource respawn", key: "ResourceRespawnSpeed", unit: "minutes", mode: "divide" },
  { name: "Loot respawn", key: "LootRespawnSpeed", unit: "minutes", mode: "delay" },
] as const;

export function estimate(
  scenario: (typeof scenarios)[number],
  base: string,
  factor: string,
  other: string,
) {
  const second = "extra" in scenario ? other : "1";
  if (
    ![base, factor, second].every((n) => /^(?:\d+\.?\d*|\.\d+)$/.test(n) && +n <= 1000000) ||
    +base <= 0 ||
    (["divide", "delay"].includes(scenario.mode) && +factor < 0.1)
  )
    return null;
  const first = scenario.mode === "divide" ? +base / +factor : +base * +factor;
  const combined = first * +second;
  return Number.isFinite(combined) && combined <= Number.MAX_SAFE_INTEGER
    ? { first, combined }
    : null;
}

export type RequestLine = { name: string; bytes: number | null };
export function budget(lines: RequestLine[], available: number | null) {
  if (!lines.length || lines.some((l) => !Number.isSafeInteger(l.bytes) || Number(l.bytes) <= 0))
    return null;
  const requested = lines.reduce((sum, l) => sum + l.bytes!, 0);
  if (!Number.isSafeInteger(requested)) return null;
  return {
    requested,
    remaining: available == null || !Number.isSafeInteger(available) ? null : available - requested,
  };
}
