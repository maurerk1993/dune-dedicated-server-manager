import type { DashboardMap } from "./dashboard-maps";

const week = 7 * 86400000;
const maxGap = 120000;
const prefix = "dune-manager.map-events.v1:";
type EventKind = "ready" | "failed" | "stopped" | "restart";
const reasons = ["Clean exit", "Out of memory", "Process error", "Non-zero exit", "Cause unknown"];
type Entry = {
  reason?: string;
  map: string;
  time: number;
  kind: EventKind;
  duration?: number;
  exits?: number;
};
type Observation = {
  first: number;
  last: number;
  identity: string;
  created?: string | null;
  started?: string | null;
  state: string;
  queued?: number;
  initializing?: number;
  ready?: number;
  entered?: number;
  stopping?: number;
  empty?: number;
  drained?: number;
  possible?: boolean;
  hadQueue?: boolean;
  progress: number;
  stage: string;
  restarts?: number | null;
  launching: boolean;
};
const current = new Map<string, Map<string, Observation>>();
const events = new Map<string, Entry[]>();
const mapName = (m: DashboardMap) => m.row.rawMap || m.pod?.map || m.row.map.replace(/ #\d+$/, "");
function read(id: string) {
  const cache = events.get(id);
  if (cache) return cache;
  let rows: Entry[] = [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(prefix + id) || "[]");
    if (Array.isArray(raw))
      rows = raw
        .slice(-1000)
        .filter(
          (e) =>
            e &&
            typeof e.map === "string" &&
            (e.reason === undefined || reasons.includes(e.reason)) &&
            Number.isFinite(e.time) &&
            ["ready", "stopped", "failed", "restart"].includes(e.kind) &&
            [e.duration, e.exits].every((v) => v === undefined || (Number.isFinite(v) && v >= 0)),
        );
  } catch {
    /* Session-only history when local storage is unavailable. */
  }
  events.set(id, rows);
  return rows;
}
export function forgetMaps(id: string) {
  current.delete(id);
  events.delete(id);
  try {
    localStorage.removeItem(prefix + id);
  } catch {
    /* optional storage */
  }
}
export function interruptMaps(id: string) {
  current.delete(id);
}

// Consume only successful server snapshots. A gap, new pod or new process
// breaks continuity. Never store player data, pod names, or raw diagnostics.
export function observeMaps(id: string, maps: DashboardMap[], at: number) {
  if (!Number.isFinite(at)) return;
  const prev = current.get(id);
  const next = new Map<string, Observation>();
  const old = read(id);
  const history = old.filter((e) => e.time >= at - week && e.time <= at);
  let changed = history.length !== old.length;
  for (const m of maps) {
    const identity = mapName(m);
    const previous = prev?.get(m.key);
    const valid =
      previous && previous.identity === identity && at >= previous.last && at - previous.last <= maxGap
        ? previous
        : undefined;
    const created = m.pod?.createdAt,
      started = m.pod?.startedAt;
    const reset =
      !valid ||
      valid.state === "Stopped" ||
      (valid.state === "Failed" && m.state !== "Failed") ||
      !!(valid.created && valid.created !== created) ||
      !!(valid.started && started && valid.started !== started);
    const prior = reset ? undefined : valid;
    const launching = m.waiting || m.state === "Initializing";
    const stage = m.state + ":" + (m.row.gamePhase || "");
    const o: Observation = prior
      ? { ...prior }
      : { identity, first: at, last: at, state: m.state, progress: at, stage, launching };
    const event = (
      kind: EventKind,
      extra: Partial<Pick<Entry, "duration" | "exits" | "reason">> = {},
    ) => {
      if (!/^[\w .:-]{1,128}$/.test(identity)) return;
      history.push({ map: identity, time: at, kind, ...extra });
      changed = true;
    };
    if (
      valid &&
      valid.created &&
      valid.created === created &&
      m.restarts != null &&
      valid.restarts != null &&
      m.restarts > valid.restarts
    )
      event("restart", {
        exits: m.restarts - valid.restarts,
        reason:
          m.restarts - valid.restarts === 1 && m.pod?.exitReason && reasons.includes(m.pod.exitReason)
            ? m.pod.exitReason
            : undefined,
      });
    if (m.state === "Stopped") continue;
    if (m.state === "Unknown") continue;
    if (m.state === "Failed" && prior?.launching) event("failed");
    if (o.stage !== stage) o.progress = at;
    if (m.state === "Stopping") o.stopping ??= at;
    if (m.queue != null && m.queue > 0) {
      o.queued ??= at;
      o.hadQueue = true;
    }
    if (m.state === "Initializing") o.initializing ??= at;
    const ready =
      [m.row.ready, m.row.runtimeReady].some((v) => /^(true|1|ready|yes)$/i.test(v || "")) &&
      ![m.row.ready, m.row.runtimeReady].some((v) => /^(false|0|no|not ?ready)$/i.test(v || ""));
    if (ready && m.running && !o.ready) {
      o.ready = at;
      if (prior?.launching) event("ready", { duration: at - o.first });
    }
    if (m.online) o.entered ??= at;
    const quiet =
      m.online === 0 &&
      m.directorOnline === 0 &&
      !m.runtime &&
      m.queue === 0 &&
      m.transit === 0 &&
      m.grace === 0 &&
      !m.sampledQueue;
    o.empty = quiet && m.state === "Running · empty" ? (o.empty ?? at) : undefined;
    const blocked =
      m.waiting &&
      !m.pod?.assigned &&
      (m.pod?.memoryBlocked || m.pod?.issue === "No eligible node reported");
    o.drained = quiet && o.hadQueue && blocked ? (o.drained ?? at) : undefined;
    o.possible = o.drained !== undefined && at - o.drained >= 60000;
    if (!launching || m.online || m.grace || m.transit) o.hadQueue = false;
    Object.assign(o, {
      last: at,
      created,
      started: started ?? prior?.started,
      state: m.state,
      restarts: m.restarts,
      stage,
      launching,
    });
    next.set(m.key, o);
  }
  // A stopped definition often has no partition. Match only an explicit
  // stopped record; disappearing rows or failed refreshes are not proof.
  if (prev)
    for (const [key, p] of prev) {
      if (next.has(key) || at - p.last > maxGap || at < p.last || !/^[-\w .:]{1,128}$/.test(p.identity))
        continue;
      if (maps.some((m) => m.state === "Stopped" && mapName(m) === p.identity)) {
        history.push({ map: p.identity, time: at, kind: "stopped" });
        changed = true;
      }
    }
  current.set(id, next);
  if (changed) {
    const bounded = history.slice(-1000);
    events.set(id, bounded);
    try {
      localStorage.setItem(prefix + id, JSON.stringify(bounded));
    } catch {
      /* session only */
    }
  }
}
export function observation(id: string, m: DashboardMap, at: number) {
  const o = current.get(id)?.get(m.key);
  return o?.last === at && o.identity === mapName(m) ? o : undefined;
}
export function mapHistory(id: string, m: DashboardMap, now: number) {
  const list = read(id).filter((e) => e.map === mapName(m) && e.time >= now - week && e.time <= now);
  const launches = list.filter((e) => e.kind === "ready");
  const times = launches.map((e) => e.duration ?? 0);
  return {
    count: times.length,
    average: times.length ? times.reduce((a, b) => a + b, 0) / times.length : null,
    longest: times.length ? Math.max(...times) : null,
    last: launches[launches.length - 1]?.time,
    failed: list.filter((e) => e.kind === "failed").length,
    restarts: list.reduce((s, e) => s + (e.exits ?? 0), 0),
    recent: list.slice(-4).reverse(),
  };
}
