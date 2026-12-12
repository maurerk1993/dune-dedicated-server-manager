import type { PlayerDto } from "../types/management";
import type { Sample } from "./dashboard-history";
import type { RemoteServerStatus } from "../types/server";

export const DAY = 86_400_000;
export const MAX_EVENTS = 500;
export const MAX_BYTES = 256 * 1024;
export const connections = ["Online", "Slot held", "Logging out", "Offline", "Unknown"] as const;
type Connection = (typeof connections)[number];

export function serverTime(row: PlayerDto, elapsed: number) {
  const sample = row.session?.sampledAt;
  return sample && Number.isFinite(sample) ? sample + Math.max(0, elapsed) : null;
}

export function connection(row: PlayerDto, elapsed = 0): Connection {
  switch (row.online.trim().toLowerCase()) {
    case "online":
      return "Online";
    case "loggingout":
      return "Logging out";
    case "offline": {
      const now = serverTime(row, elapsed);
      const end = row.session?.graceUntil;
      return now && end && Number.isFinite(end) && end > now ? "Slot held" : "Offline";
    }
    default:
      return "Unknown";
  }
}

export function mapLabel(row: PlayerDto, status?: RemoteServerStatus) {
  const part = row.partitionId;
  const matches =
    part == null
      ? []
      : (status?.battlegroup.serverStats?.filter((m) => m.partitionIndex === part) ?? []);
  const name =
    row.session?.map?.trim() || (matches.length === 1 ? matches[0].map.replace(/ #\d+$/, "") : "");
  if (!name) return "";
  return part == null ? name : name + " #" + part;
}

export function activityStats(samples: Sample[], now: number) {
  let peak: number | null = null;
  const hours = new Map<number, { count: number; sum: number }>();
  for (const { time, players } of samples) {
    if (
      time < now - DAY ||
      time > now ||
      players == null ||
      !Number.isFinite(players) ||
      players < 0
    )
      continue;
    peak = Math.max(peak ?? 0, players);
    const start = time - (time % 3600000);
    const slot = hours.get(start) ?? { count: 0, sum: 0 };
    slot.count++;
    slot.sum += players;
    hours.set(start, slot);
  }
  // Only compare complete hour windows with at least half of the expected two-minute samples.
  const candidates = [...hours].filter(
    ([start, v]) => v.count >= 15 && start >= now - DAY && start + 3600000 <= now,
  );
  candidates.sort((a, b) => b[1].sum / b[1].count - a[1].sum / a[1].count);
  const busiest = candidates.length >= 2 && candidates[0][1].sum > 0 ? candidates[0][0] : null;
  return { peak, busiest };
}

type Observation = {
  server: string;
  character: string;
  at: number;
  state: Connection;
  map: string;
  login: number | null;
};

// One app-wide budget, not a growing collection of per-server or per-player logs.
// Never persist events, names, FLS IDs, raw messages, or query results.
export class ActivityWindow {
  private entries: { value: Observation; size: number }[] = [];
  private bytes = 0;
  private timer?: ReturnType<typeof setTimeout>;

  private schedule() {
    clearTimeout(this.timer);
    const first = this.entries[0];
    if (first && typeof window !== "undefined") {
      this.timer = setTimeout(
        () => {
          this.expire(Date.now());
          this.schedule();
        },
        Math.max(1, first.value.at + DAY - Date.now()),
      );
    }
  }

  private expire(now: number) {
    while (this.entries.length && this.entries[0].value.at <= now - DAY) this.removeFirst();
    if (this.entries.length && this.entries[this.entries.length - 1].value.at > now) {
      this.entries = [];
      this.bytes = 0;
    }
  }

  private removeFirst() {
    this.bytes -= this.entries.shift()!.size;
  }

  forget(server: string) {
    this.entries = this.entries.filter((e) => e.value.server !== server);
    this.bytes = this.entries.reduce((sum, e) => sum + e.size, 0);
    this.schedule();
  }

  observe(server: string, rows: PlayerDto[], status: RemoteServerStatus | undefined, at: number) {
    this.expire(at);
    const last = new Map<string, Observation>();
    for (const { value } of this.entries)
      if (value.server === server) last.set(value.character, value);
    const encoder = new TextEncoder();
    for (const row of rows) {
      const character = row.characterId;
      if (!character || !/^[1-9]\d{0,18}$/.test(character)) continue;
      const state = connection(row);
      if (state === "Unknown") continue;
      const map = state === "Online" ? mapLabel(row, status).slice(0, 96) : "";
      const login = row.session?.loginAt ?? null;
      const prev = last.get(character);
      if (prev?.state === state && (!map || prev.map === map) && prev.login === login) continue;
      const value = { server, character, state, map, at, login };
      const size = encoder.encode(JSON.stringify(value)).length + 2;
      if (size > MAX_BYTES) continue;
      while (this.entries.length >= MAX_EVENTS || this.bytes + size > MAX_BYTES) this.removeFirst();
      this.entries.push({ value, size });
      this.bytes += size;
      last.set(character, value);
    }
    this.schedule();
  }

  recent(server: string, character: string | undefined, now: number) {
    return this.entries
      .filter(
        ({ value: e }) =>
          e.server === server && e.character === character && e.at > now - DAY && e.at <= now,
      )
      .map((e) => e.value)
      .reverse();
  }
}

export const playerActivity = new ActivityWindow();
