import type { Capacity, RemoteServerStatus } from "../types/server";
import type { ScheduleConfig } from "../types/management";

const minute = 60_000;
const week = 7 * 24 * 60 * minute;
const slot = 2 * minute;
export type Sample = {
  time: number;
  cpu: number | null;
  physical: number | null;
  reserved: number | null;
  disk: number | null;
  players: number | null;
};
const session = new Map<string, Sample[]>();
const key = (id: string) => "dune-manager.samples.v1:" + id;
export function readSamples(id: string): Sample[] {
  const cached = session.get(id);
  if (cached) return cached;
  let samples: Sample[] = [];
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key(id)) ?? "[]");
    if (Array.isArray(data))
      samples = data
        .slice(-5041)
        .filter(
          (p) =>
            p &&
            Number.isFinite(p.time) &&
            ["cpu", "physical", "reserved", "disk", "players"].every(
              (k) => p[k] === null || Number.isFinite(p[k]),
            ),
        );
  } catch {
    /* Private mode: keep a bounded session history instead. */
  }
  session.set(id, samples);
  return samples;
}
export function forgetSamples(id: string) {
  session.delete(id);
  schedules.delete(id);
  try {
    localStorage.removeItem(key(id));
  } catch {
    /* Storage is optional. */
  }
}

// One sample stream per profile, fed by successful refreshes, never by a view timer.
export function recordSnapshot(id: string, status: RemoteServerStatus, capacity?: Capacity) {
  const time = capacity?.checkedAt ?? Date.parse(status.collectedAt);
  if (!Number.isFinite(time)) return;
  const samples = readSamples(id).filter((s) => s.time >= time - week && s.time <= time);
  const prev = samples[samples.length - 1];
  const same = prev && Math.floor(prev.time / slot) === Math.floor(time / slot);
  if (same && !capacity && (prev.physical != null || prev.players != null)) return;
  if (same) samples.pop();
  const host = status.hostMetrics;
  const rows = status.battlegroup.serverStats;
  const existing = same ? prev : undefined;
  samples.push(
    capacity
      ? {
          time,
          cpu: existing?.cpu ?? null,
          physical: existing?.physical ?? null,
          disk: existing?.disk ?? null,
          reserved: capacity.reserved,
          players: existing?.players ?? null,
        }
      : {
          time,
          cpu: host?.cpuUsagePercent ?? null,
          physical: host?.memoryUsedBytes ?? null,
          disk: host?.diskUsedBytes ?? null,
          reserved: existing?.reserved ?? null,
          players:
            rows?.length && rows.every((r) => /^\d+$/.test(r.players))
              ? rows.reduce((sum, r) => sum + Number(r.players), 0)
              : null,
        },
  );
  session.set(id, samples);
  try {
    localStorage.setItem(key(id), JSON.stringify(samples));
  } catch {
    /* Session only. */
  }
}

export function series(samples: Sample[], field: keyof Omit<Sample, "time">, from: number, to: number) {
  const step = Math.max(slot, (to - from) / 120);
  const points = new Map<number, { time: number; value: number; gap: boolean }>();
  let last = -Infinity;
  for (const s of samples) {
    const value = s[field];
    if (value == null || s.time < from || s.time > to) continue;
    const bucket = Math.floor((s.time - from) / step);
    const gap = s.time - last > 5 * minute;
    points.set(bucket, { time: s.time, value, gap: gap || !!points.get(bucket)?.gap });
    last = s.time;
  }
  return [...points.values()];
}

export type RestartSchedule = Pick<
  ScheduleConfig,
  "restartHour" | "restartMinute" | "restartTz" | "restartEnabled" | "restartRequired"
>;
// Match the daemon: skip nonexistent wall times; on a repeated hour use the later instant.
export function nextRestart(schedule: RestartSchedule, now: number): number | null {
  const { restartHour: hour, restartMinute: min, restartTz: zone } = schedule;
  if (
    !zone ||
    schedule.restartEnabled === false ||
    schedule.restartRequired ||
    !Number.isInteger(hour) ||
    !Number.isInteger(min) ||
    hour < 0 ||
    hour > 23 ||
    min < 0 ||
    min > 59
  )
    return null;
  try {
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    const wall = (t: number) => {
      const parts = Object.fromEntries(fmt.formatToParts(t).map((p) => [p.type, Number(p.value)]));
      return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    };
    const day = 86400000;
    const today = Math.floor(wall(now) / day) * day;
    for (let i = 0; i < 4; i++) {
      const target = today + i * day + (hour * 60 + min) * minute;
      const candidates = [-day, 0, day]
        .map((d) => target - (wall(target + d) - (target + d)))
        .filter((t) => t > now && wall(t) === target);
      if (candidates.length) return Math.max(...candidates);
    }
  } catch {
    /* Unknown time zone. */
  }
  return null;
}
export const schedules = new Map<string, RestartSchedule & { readAt: number }>();
export function rememberSchedule(id: string, c: RestartSchedule) {
  const { restartHour, restartMinute, restartTz, restartEnabled, restartRequired } = c;
  schedules.set(id, {
    restartHour,
    restartMinute,
    restartTz,
    restartEnabled,
    restartRequired,
    readAt: Date.now(),
  });
}
