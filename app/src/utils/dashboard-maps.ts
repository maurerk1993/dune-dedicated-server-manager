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
  // Zero is a temporary startup marker, not a partition shared by all maps.
  const facts = (status?.mapFacts ?? []).map((p) =>
    p.partition === 0 ? { ...p, partition: null } : p,
  );
  const pods = facts.filter(
    (p) =>
      p.phase !== "Demand" &&
      (p.reporter || (p.map && p.partition != null && p.phase !== "Stopped")),
  );
  const used = new Set<MapFact>();
  const keyCounts = new Map<string, number>();
  const rows = status?.battlegroup.serverStats ?? [];
  // A stale startup pod cannot claim another row's assigned partition,
  // even when the startup row comes first in the response.
  const assigned = new Set(rows.map((r) => r.partitionIndex));
  const result = rows.map((stat) => {
    const row =
      stat.partitionIndex === 0
        ? { ...stat, partitionIndex: null, serverName: "", map: stat.map.replace(/ #0$/, "") }
        : stat;
    const id = row.partitionIndex;
    // Operator and pod snapshots may straddle the restart. Never attach the
    // same pod twice, or trust a reporter that contradicts the map or instance.
    const candidates = pods.filter((p) => {
      if (used.has(p) || (p.map && row.rawMap && p.map !== row.rawMap)) return false;
      if (id == null && p.partition != null && assigned.has(p.partition)) return false;
      if (row.serverName)
        return (
          p.reporter === row.serverName && (id == null || p.partition == null || p.partition === id)
        );
      if (id != null) return p.partition === id && (!p.map || p.map === row.rawMap);
      // Only a unique starting row can claim a single pod or scale target by map.
      return (
        !!row.rawMap &&
        p.map === row.rawMap &&
        !confirmed(row.ready) &&
        p.phase !== "Stopped" &&
        p.phase !== "Stopping" &&
        rows.filter((r) => r.rawMap === row.rawMap).length === 1
      );
    });
    const match = candidates.length === 1 ? candidates[0] : undefined;
    if (match) used.add(match);
    const part = match?.partition ?? id;
    if (part != null) assigned.add(part);
    const effective =
      part != null && part !== id
        ? {
            ...row,
            partitionIndex: part,
            map: (match?.label || row.map.replace(/ #\d+$/, "")) + " #" + part,
          }
        : row;
    return build(effective, match);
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
    if (fact.partition != null && result.some((r) => r.row.partitionIndex === fact.partition))
      continue;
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
      ),
    );
  }
  return result;

  function build(row: RemoteBattlegroupServerStat, pod: MapFact | undefined) {
    const partition = row.partitionIndex;
    // Both tables and their observation history use this identity. Even
    // indistinguishable placeholders must not share a React key.
    const identity =
      partition != null
        ? "map:" + partition
        : "boot:" +
          JSON.stringify([row.rawMap || row.map, row.dimension, pod?.reporter || row.serverName]);
    const occurrence = keyCounts.get(identity) ?? 0;
    keyCounts.set(identity, occurrence + 1);
    const key = occurrence ? identity + ":" + occurrence : identity;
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
      (typeof x === "number"
        ? x - Number(y)
        : x.localeCompare(String(y), undefined, { numeric: true }))
    );
  });
}
