export const RADAR_POLL_MS = 60_000;
export const RADAR_MAX_AGE_MS = 90_000;
export const RADAR_ROWS = "IHGFEDCBA";

export type SpicePit = {
  id: string;
  x: number; // Fraction across the map, west to east.
  y: number; // Fraction down the map, north to south.
  state: "active" | "inactive" | "unknown";
  activityKey?: string | null;
  remainingResourceUnits?: string | null;
};

export type OffAtlasCandidate = {
  id: string;
  sectors: string[]; // Alternatives for one reading, not distinct pits.
  remainingResourceUnits: string;
};

export type SpiceRadarSnapshot = {
  collectedAt: string;
  layoutKey: string | null; // Identifies the cycle as well as the layout.
  layoutLabel: string | null;
  validUntil: string | null; // Rotation boundary, not the next refresh time.
  note: string | null;
  lastStormStartedAt?: string | null; // Observed Deep Desert weather event, UTC.
  stormLogStatus?: "sampled" | "unavailable"; // Missing on earlier collectors; never assume a successful sample.
  pits: SpicePit[];
  offAtlasCandidates?: OffAtlasCandidate[];
};

export type RadarReading = { snapshot: SpiceRadarSnapshot; firstSeen: Map<string, number>; lastStormMs: number | null };

const fraction = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1;
const index = (fraction: number) => Math.min(8, Math.floor(fraction * 9));
export function radarSector(pit: Pick<SpicePit, "x" | "y">) {
  return RADAR_ROWS[index(pit.y)] + (index(pit.x) + 1);
}

/** Report only what this reading confirms about the mapped pits. */
export function radarActivitySummary(pits: ReadonlyArray<Pick<SpicePit, "state">>) {
  if (!pits.length) return "No verified locations to display";
  const active = pits.filter(pit => pit.state === "active").length;
  const unknown = pits.filter(pit => pit.state === "unknown").length;
  const count = `${pits.length} large ${pits.length === 1 ? "pit" : "pits"}`;
  if (unknown) {
    const confirmed = active ? `${active} confirmed active` : "No active pit confirmed";
    return `${count} · ${confirmed} · ${unknown} unknown`;
  }
  return active ? `${count} · ${active} active` : `${count} · ${pits.length === 1 ? "Confirmed inactive" : "All confirmed inactive"}`;
}

function isFieldBalance(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{0,18}$/.test(value) && BigInt(value) <= 9223372036854775807n;
}

/** Keep the database's integer exact and don't imply a harvest yield or a worm-threat percentage. */
export function formatFieldBalance(value: string, locale?: string) {
  return BigInt(value).toLocaleString(locale);
}

export function radarRemaining(pit: SpicePit, locale?: string) {
  return pit.state === "active" && isFieldBalance(pit.remainingResourceUnits)
    ? formatFieldBalance(pit.remainingResourceUnits, locale) : null;
}

// A malformed optional reading must not hide confirmed pits, become a second
// pit at the same ID, or turn an ambiguous position into one definite sector.
function normalizeCandidates(snapshot: SpiceRadarSnapshot): OffAtlasCandidate[] {
  const raw = snapshot.offAtlasCandidates;
  if (!snapshot.layoutKey || !snapshot.validUntil || !Array.isArray(raw)) return [];
  const used = new Set(snapshot.pits.map(p => p.id));
  const repeated = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row.id !== "string") continue;
    if (used.has(row.id)) repeated.add(row.id);
    used.add(row.id);
  }
  return raw.filter(row =>
    row && typeof row.id === "string" && row.id.trim() && !repeated.has(row.id) &&
    isFieldBalance(row.remainingResourceUnits) && Array.isArray(row.sectors) && row.sectors.length > 0 &&
    row.sectors.every(sector => typeof sector === "string" && /^[A-I][1-9]$/.test(sector))
  ).map(row => ({ id: row.id, sectors: [...new Set(row.sectors)], remainingResourceUnits: row.remainingResourceUnits }));
}

export function radarDeadline(snapshot: SpiceRadarSnapshot) {
  const lastCheck = Date.parse(snapshot.collectedAt) + RADAR_MAX_AGE_MS;
  return snapshot.validUntil === null ? lastCheck : Math.min(lastCheck, Date.parse(snapshot.validUntil));
}

export function radarFresh(snapshot: SpiceRadarSnapshot, now: number) {
  return Date.parse(snapshot.collectedAt) <= now + 5_000 && now < radarDeadline(snapshot);
}

function stormStartMs(value: string, latest: number) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)$/.test(value)) return null;
  const at = Date.parse(value);
  // Date.parse may roll an impossible date (e.g. February 30) into March.
  return Number.isFinite(at) && at <= latest && new Date(at).toISOString().slice(0, 19) === value.slice(0, 19) ? at : null;
}

export function formatStormElapsed(start: number, now: number): string | null {
  if (!Number.isFinite(start) || !Number.isFinite(now) || now < start) return null;
  const seconds = Math.floor((now - start) / 1000);
  const minutes = Math.floor(seconds / 60), hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);
  const pad = (n: number) => String(n).padStart(2, "0");
  if (days) return `${days}d ${pad(hours % 24)}h ${pad(minutes % 60)}m ${pad(seconds % 60)}s`;
  if (hours) return `${hours}h ${pad(minutes % 60)}m ${pad(seconds % 60)}s`;
  if (minutes) return `${minutes}m ${pad(seconds % 60)}s`;
  return `${seconds}s`;
}

/** A failed/incomplete read can never turn a previously active pit gray. */
export function acceptRadar(previous: RadarReading | null, snapshot: SpiceRadarSnapshot, now: number): RadarReading {
  if (!radarFresh(snapshot, now)) throw new Error("Expired radar snapshot");
  if (!Array.isArray(snapshot.pits) || ((!snapshot.layoutKey || !snapshot.validUntil) && snapshot.pits.length) ||
      new Set(snapshot.pits.map(p => p.id)).size !== snapshot.pits.length ||
      snapshot.pits.some(p => !p.id || !fraction(p.x) || !fraction(p.y) || !["active", "inactive", "unknown"].includes(p.state))) {
    throw new Error("Invalid radar snapshot");
  }
  const sampledAt = Date.parse(snapshot.collectedAt);
  const continuous = previous && snapshot.layoutKey && previous.snapshot.layoutKey === snapshot.layoutKey &&
    radarFresh(previous.snapshot, sampledAt) && sampledAt >= Date.parse(previous.snapshot.collectedAt);
  // The collector owns last-seen retention for its verified rotation and
  // container. A null reading must supersede a previously displayed start.
  const sampledLog = snapshot.layoutKey && snapshot.validUntil && snapshot.stormLogStatus === "sampled";
  const lastStormMs = sampledLog && snapshot.lastStormStartedAt != null
    ? stormStartMs(snapshot.lastStormStartedAt, Math.min(now, sampledAt)) : null;
  // A rejected timestamp is not evidence that the sampled log contained no start.
  const stormLogStatus = sampledLog && (snapshot.lastStormStartedAt == null || lastStormMs !== null)
    ? "sampled" : "unavailable";
  const firstSeen = new Map<string, number>();
  for (const pit of snapshot.pits) {
    if (pit.state !== "active") continue;
    const old = continuous ? previous.snapshot.pits.find(p => p.id === pit.id) : undefined;
    const since = old?.state === "active" && old.activityKey === pit.activityKey
      ? previous?.firstSeen.get(pit.id) : undefined;
    firstSeen.set(pit.id, since ?? sampledAt);
  }
  return { snapshot: { ...snapshot, stormLogStatus, offAtlasCandidates: normalizeCandidates(snapshot) }, firstSeen, lastStormMs };
}

/** Coalesce manual, automatic and remount requests. Entries contain only pending work. */
export function singleFlightRadar<T>() {
  const pending = new Map<string, Promise<T>>();
  return (target: string, fetch: () => Promise<T>) => {
    const current = pending.get(target);
    if (current) return current;
    const next = Promise.resolve().then(fetch).finally(() => pending.delete(target));
    pending.set(target, next);
    return next;
  };
}
