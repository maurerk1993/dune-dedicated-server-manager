import type {
  Capacity,
  MapFact,
  RemoteBattlegroupServerStat,
  RemoteServerStatus,
} from "../types/server";

export const GIB = 2 ** 30;
export const gib = (n: number, digits = 2) => Number((n / GIB).toFixed(digits)).toString();
export const CAPACITY_TTL = 120_000;
export function headroom(check?: Capacity) {
  return check?.allocatable == null || check.reserved == null
    ? null
    : Math.max(0, check.allocatable - check.reserved);
}
export function fit(request: number | null | undefined, available: number | null) {
  if (!request || available == null) return "Unknown";
  if (request <= available) return "Fits by memory";
  const delta = request - available;
  return "Short by " + (delta < GIB / 100 ? "<0.01" : gib(delta)) + " GiB";
}
export type MapStatus =
  | "Waiting for memory"
  | "Pending"
  | "Playing"
  | "Reconnect grace"
  | "In transit"
  | "Queued"
  | "Running · empty"
  | "Initializing"
  | "Stopping"
  | "Stopped"
  | "Failed"
  | "Unknown"
  | "Running";
const confirmed = (s?: string) => /^(true|1|yes|ready)$/i.test(s?.trim() ?? "");
const notReady = (s?: string) => /^(false|0|no|not ?ready)$/i.test(s?.trim() ?? "");
function classify(
  row: RemoteBattlegroupServerStat,
  pod: MapFact | undefined,
  online: number | null,
  queue: number | null,
): MapStatus {
  const phases = [row.phase, row.gamePhase, pod?.phase].filter(Boolean).join(" ");
  if (/failed|error|crash|fatal|unhealthy|degraded/i.test(phases)) return "Failed";
  if (pod?.phase === "Stopping") return "Stopping";
  if (online) return "Playing";
  if (pod?.memoryBlocked && !pod.assigned && pod.phase === "Pending") return "Waiting for memory";
  if (/stopping|terminating|shutting.?down/i.test(phases)) return "Stopping";
  if (pod?.phase === "Pending" && !pod.assigned) return "Pending";
  if (pod?.phase === "Pending" && pod.assigned) return "Initializing";
  if (!pod?.startedAt && /pending|unschedulable|waiting/i.test(phases)) return "Pending";
  if (
    pod?.phase === "Stopped" ||
    (!pod?.startedAt && /stopped|offline|terminated|shutdown|suspended/i.test(phases))
  ) {
    return queue ? "Pending" : "Stopped";
  }
  if (pod?.phase === "Pending" || notReady(row.ready) || notReady(row.runtimeReady))
    return "Initializing";
  if (confirmed(row.ready) || confirmed(row.runtimeReady))
    return online === null ? "Running" : "Running · empty";
  if (pod?.startedAt || /starting|initializ|loading|landscape|booting/i.test(phases))
    return "Initializing";
  return queue ? "Pending" : "Unknown";
}
export function mapRows(status?: RemoteServerStatus, check?: Capacity) {
  const facts = status?.mapFacts ?? [];
  const pods = facts.filter(
    (p) => p.reporter || (p.map && p.partition != null && p.phase !== "Stopped"),
  );
  const used = new Set<MapFact>();
  const rows = status?.battlegroup.serverStats ?? [];
  const result = rows.map((row, index) => {
    const id = row.partitionIndex;
    const pod = row.serverName ? pods.find((p) => p.reporter === row.serverName) : undefined;
    const candidates =
      id == null ? [] : pods.filter((p) => p.partition === id && (!p.map || p.map === row.rawMap));
    // A starting operator row may only have a placeholder ordinal. Prefer the
    // single scaling target for that map, never a positional or fuzzy match.
    const early =
      !row.serverName &&
      row.rawMap &&
      !confirmed(row.ready) &&
      (id == null || id === 0) &&
      rows.filter((r) => r.rawMap === row.rawMap).length === 1
        ? pods.filter(
            (p) =>
              p.map === row.rawMap && p.partition != null && p.partition > 0 && p.phase !== "Stopped",
          )
        : [];
    const match =
      pod ??
      (!row.serverName && candidates.length === 1
        ? candidates[0]
        : early.length === 1
          ? early[0]
          : undefined);
    if (match) used.add(match);
    const part = match?.partition ?? id;
    const effective =
      part != null && part !== id
        ? {
            ...row,
            partitionIndex: part,
            map: (match?.label || row.map.replace(/ #\d+$/, "")) + " #" + part,
          }
        : row;
    const unique = part != null && part > 0;
    return build(
      effective,
      match,
      unique ? "map:" + part : "report:" + (row.serverName || row.map + index),
    );
  });
  for (const fact of facts) {
    if (!fact.map || used.has(fact) || fact.phase === "Demand") continue;
    if (
      !fact.reporter &&
      result.some(
        (r) =>
          r.row.rawMap === fact.map &&
          (fact.phase === "Stopped" || r.row.partitionIndex === fact.partition),
      )
    )
      continue;
    if (fact.reporter && fact.phase === "Stopped") continue;
    if (fact.partition != null && result.some((r) => r.row.partitionIndex === fact.partition)) continue;
    const duplicate = result.filter((r) => r.row.rawMap === fact.map);
    if (
      duplicate.length &&
      fact.partition == null &&
      !fact.memoryBlocked &&
      !["Failed", "Pending"].includes(fact.phase)
    )
      continue;
    const label = (fact.label || fact.map) + (fact.partition != null ? " #" + fact.partition : "");
    result.push(
      build(
        {
          map: label,
          rawMap: fact.map,
          partitionIndex: fact.partition,
          phase: fact.phase,
          ready: "",
          players: "",
          age: "",
        },
        fact,
        fact.partition != null ? "map:" + fact.partition : "extra:" + (fact.reporter || fact.map),
      ),
    );
  }
  return result;

  function build(row: RemoteBattlegroupServerStat, pod: MapFact | undefined, key: string) {
    const partition = row.partitionIndex;
    const demand =
      partition == null
        ? undefined
        : facts.find((p) => p.phase === "Demand" && p.partition === partition);
    const last = partition == null ? undefined : check?.demand[partition];
    const queue = demand?.queued ?? last?.[1] ?? null;
    const runtime = /^\d+$/.test(row.players.trim()) ? Number(row.players) : null;
    const online = demand?.actual ?? runtime;
    const transit = demand?.inTransit ?? null;
    const grace = demand?.inGracePeriod ?? null;
    const base = classify(row, pod, online, queue);
    const state: MapStatus =
      base === "Running · empty" || base === "Running"
        ? grace
          ? "Reconnect grace"
          : transit
            ? "In transit"
            : queue
              ? "Queued"
              : base
        : base;
    const running = [
      "Running",
      "Running · empty",
      "Playing",
      "Reconnect grace",
      "In transit",
      "Queued",
    ].includes(state);
    const waiting = state === "Pending" || state === "Waiting for memory";
    const urgent = state === "Failed" || state === "Waiting for memory";
    const priority = urgent
      ? 0
      : online
        ? 1
        : queue || waiting
          ? 2
          : state === "Stopped"
            ? 5
            : state === "Running · empty"
              ? 4
              : 3;
    const since = Date.parse((waiting ? pod?.createdAt : pod?.startedAt) ?? "");
    const seconds = (Date.parse(status?.collectedAt ?? "") - since) / 1000;
    return {
      row,
      pod,
      key,
      state,
      queue,
      online,
      runtime,
      directorOnline: demand?.actual,
      transit,
      grace,
      running,
      urgent,
      waiting,
      priority,
      sampledQueue: demand?.queued == null && last?.[1] != null,
      seconds: Number.isFinite(seconds) && seconds >= 0 ? seconds : null,
      restarts: pod?.restarts ?? row.restarts ?? null,
    };
  }
}
export type DashboardMap = ReturnType<typeof mapRows>[number];
export type SortKey = "priority" | "map" | "status" | "online" | "queue" | "time" | "request";
export function sortMaps(maps: DashboardMap[], sort: SortKey, desc: boolean) {
  const value = (m: DashboardMap) =>
    ({
      priority: m.priority,
      map: m.row.map,
      status: m.state,
      online: m.online,
      queue: m.queue,
      time: m.seconds,
      request: m.pod?.requestBytes ?? null,
    })[sort];
  return [...maps].sort((a, b) => {
    const x = value(a),
      y = value(b);
    if (x == null || y == null) return Number(x == null) - Number(y == null);
    return (
      (desc ? -1 : 1) *
      (typeof x === "number" ? x - Number(y) : x.localeCompare(String(y), undefined, { numeric: true }))
    );
  });
}
