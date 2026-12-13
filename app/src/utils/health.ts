import type { Sample } from "./dashboard-history";

export type HealthSection = "checks" | "images" | "history";
export type GameImage = {
  kind: "image";
  build: number;
  refs: number;
  running: number;
  bytes: number;
  cached: number | null;
};
export type Cleanup = { kind: "cleanup"; start: number; end: number; count: number };
export type Reading =
  | { kind: "disk"; total: number; used: number; available: number } // df -Pk, in KiB
  | { kind: "pressure"; active: boolean }
  | { kind: "kernel"; running: string; installed: string; alpine: string }
  | { kind: "database"; ready: boolean }
  | { kind: "replicas"; total: number; ready: number }
  | {
      kind: "operations";
      pending: number;
      dumping: number;
      oldest: number | null;
      failed: number;
      last_failed: boolean | null;
    }
  | { kind: "backup"; start: number; end: number }
  | { kind: "archive"; bytes: number; modified: number }
  | {
      kind: "players";
      online: number | null;
      queued: number | null;
      traveling: number | null;
      grace: number | null;
    }
  | { kind: "footprint"; compressed: number; extracted: number }
  | GameImage
  | Cleanup;

export type Snapshot = { time: number; rows: Reading[]; incomplete: boolean };
export type Tone = "ok" | "warn" | "unknown" | "info";
export type Check = {
  title: string;
  subtitle: string;
  reading: string;
  status: string;
  tone: Tone;
  details?: [string, string][];
  note?: string;
};
const day = 86400000;
export const gib = (bytes: number) => (bytes / 2 ** 30).toFixed(2) + " GiB";
export const when = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
export function diskUsage(d: Extract<Reading, { kind: "disk" }>) {
  const usable = d.used + d.available;
  return usable ? Math.ceil((100 * d.used) / usable) : null;
}

// Use existing bounded dashboard samples only. Do not extrapolate through cleanups,
// long gaps or step changes such as a new multi-GiB game image.
export function forecast(samples: Sample[], usable: number, now: number) {
  const points = samples.filter((p) => p.disk != null && p.time <= now && now - p.time <= 7 * day);
  const last = points[points.length - 1],
    first = points[0];
  if (!last || points.length < 12 || last.time - first.time < day || now - last.time > 3600000)
    return "More samples needed";
  if (
    points.some(
      (p, i) =>
        i > 0 &&
        (p.time - points[i - 1].time > 8 * 3600000 ||
          Math.abs(p.disk! - points[i - 1].disk!) > usable * 0.02),
    )
  )
    return "Trend interrupted";
  const rate = ((last.disk! - first.disk!) * day) / (last.time - first.time);
  if (rate <= 0) return "No net growth";
  const threshold = [80, 90, 100].find((t) => last.disk! < (usable * t) / 100);
  if (!threshold) return "No headroom";
  const days = Math.ceil(((usable * threshold) / 100 - last.disk!) / rate);
  return (
    (days > 90 ? "Over 90" : "≈ " + days) +
    (days === 1 ? " day" : " days") +
    " to " +
    threshold +
    "%"
  );
}

export function evaluate(snapshot: Snapshot, now: number) {
  const { rows, time, incomplete } = snapshot;
  const disk = rows.find((r) => r.kind === "disk");
  const pressure = rows.find((r) => r.kind === "pressure");
  const db = rows.find((r) => r.kind === "database");
  const pods = rows.find((r) => r.kind === "replicas");
  const ops = rows.find((r) => r.kind === "operations");
  const backup = rows.find((r) => r.kind === "backup");
  const file = rows.find((r) => r.kind === "archive");
  const players = rows.find((r) => r.kind === "players");
  const vm = rows.find((r) => r.kind === "kernel");
  const estimate = rows.find((r) => r.kind === "footprint");
  const images = rows.filter((r) => r.kind === "image").sort((a, b) => b.build - a.build);
  const active = images.filter((i) => i.running > 0);
  const builds = active.map((i) => i.build).join(", ") || "Not detected";
  const percent = disk ? diskUsage(disk) : null;
  const low = percent != null && percent >= 80;
  const replicas = pods ? pods.ready + " / " + pods.total + " ready" : "Unknown";
  const pending = ops?.pending;
  const stalled = ops?.oldest && time / 1000 - ops.oldest > 1800;
  const unhealthy = db?.ready === false || (pods && (!pods.total || pods.ready < pods.total));
  const pendingLabel =
    pending == null ? "Operations unknown" : pending ? pending + " pending" : "No active jobs";
  const verified = !!(
    file &&
    file.bytes > 0 &&
    backup &&
    file.modified >= backup.start - 5 &&
    file.modified <= backup.end + 60
  );
  const counts = [players?.online, players?.queued, players?.traveling, players?.grace];
  const present = counts.some((n) => n != null && n > 0);
  const unknownPlayers = counts.some((n) => n == null);
  const kernel = vm?.installed && vm.running ? vm.installed === vm.running : null;
  const checks: Check[] = [
    {
      title: "Storage",
      subtitle: "Game & database",
      reading: disk
        ? gib(disk.available * 1024) +
          " available · " +
          (percent == null ? "Unknown" : percent + "% used")
        : "Volume unavailable",
      tone: pressure?.active || low ? "warn" : percent == null || !pressure ? "unknown" : "ok",
      status: pressure?.active
        ? "Disk pressure"
        : low
          ? "Low space"
          : percent == null || !pressure
            ? "Incomplete"
            : "Below limit",
    },
    {
      title: "Database",
      subtitle: "Operator & pods",
      reading: replicas + " · " + pendingLabel,
      tone: unhealthy || pending ? "warn" : !pods || !db || !ops ? "unknown" : "ok",
      status: unhealthy
        ? "Not ready"
        : pending
          ? stalled
            ? "Check job"
            : "Busy"
          : !pods || !db || !ops
            ? "Unknown"
            : "Ready",
      details: [
        ["Operator", !db ? "Unknown" : db.ready ? "Ready" : "Not ready"],
        ["Database replicas", replicas],
        ["Operations", pendingLabel],
        ["Oldest pending", ops?.oldest ? when(ops.oldest) : "—"],
        ["Past failed operations", String(ops?.failed ?? "Unknown")],
      ],
      note: stalled
        ? "An operation has been pending for over 30 minutes. Check its progress before maintenance."
        : "Completed operation pods are not database replicas. Readiness uses Kubernetes status, not a database connection.",
    },
    {
      title: "Funcom backups",
      subtitle: "Last completed dump",
      reading: ops?.dumping
        ? "Dump in progress"
        : backup
          ? when(backup.end) + (verified ? " · " + (file.bytes / 2 ** 20).toFixed(1) + " MiB" : "")
          : "No confirmed dump",
      tone: ops?.dumping || ops?.last_failed ? "warn" : verified && ops ? "ok" : "unknown",
      status: ops?.dumping
        ? "Running"
        : ops?.last_failed
          ? "Latest failed"
          : verified && ops
            ? "File found"
            : "Unverified",
      details: [
        ["Last success", backup ? when(backup.end) : "Unknown"],
        ["Container runtime", backup ? backup.end - backup.start + " s" : "Unknown"],
        ["Archive", verified ? "Size & time match" : "Unverified"],
        ["Running or pending dumps", String(ops?.dumping ?? "Unknown")],
        ["Restore tested", "No"],
      ],
      note: "File metadata cannot prove recoverability. Continue using Funcom’s tools for backups and restores.",
    },

    {
      title: "Player activity",
      subtitle: "Director & maps",
      reading: (players?.online ?? "—") + " online · " + (players?.queued ?? "—") + " queued",
      tone: present ? "warn" : unknownPlayers ? "unknown" : "ok",
      status: present ? "In use" : unknownPlayers ? "Unknown" : "Quiet",
      details: ["Online", "Queued", "Traveling", "Reconnect slots"].map((n, i) => [
        n,
        String(counts[i] ?? "Unknown"),
      ]),
      note: "Counts may overlap. Check again before scheduled downtime.",
    },
    {
      title: "Container images",
      subtitle: "Game server builds",
      reading: images.length
        ? images.length + " versions · " + active.length + " running"
        : "Inventory unavailable",
      tone: images.length ? "info" : "unknown",
      status: images.length ? "Inventory" : "Unknown",
    },
    {
      title: "VM & kernel",
      subtitle: "Installed versions",
      reading: vm?.alpine ? "Alpine " + vm.alpine + " · " + vm.running : "Unknown",
      tone: kernel == null ? "unknown" : kernel ? "ok" : "warn",
      status: kernel == null ? "Unknown" : kernel ? "Matched" : "Mismatch",
      details: [
        ["Alpine", vm?.alpine || "Unknown"],
        ["Running kernel", vm?.running || "Unknown"],
        ["Installed kernel", vm?.installed || "Unknown"],
        ["Online updates", "Not checked"],
      ],
      note:
        kernel === false
          ? "A different kernel is installed. Review before scheduling a VM reboot."
          : "This checks local versions only. A match does not mean all available security updates are installed.",
    },
    {
      title: "Compatibility",
      subtitle: "Game & admin tools",
      reading: active.length ? "Build " + builds : "No running build detected",
      tone: active.length === 1 ? "info" : "unknown",
      status: active.length === 1 ? "Build only" : "Unknown",
      details: [
        ["Running build", builds],
        ["Game schema", "Not checked"],
        ["Policy", "Advisory only"],
      ],
      note: "A build number alone does not verify admin commands. Existing safeguards still apply.",
    },
  ];
  const stale = now - time >= 120000 || time > now + 15000;
  const issues = checks.filter((c) => c.tone === "warn");
  const unknown = incomplete || checks.some((c) => c.tone === "unknown");
  const message = stale
    ? "Last reading is stale"
    : pressure?.active
      ? "Kubernetes reports disk pressure"
      : low
        ? "Check disk space before the next game update"
        : issues.length
          ? "Review before maintenance"
          : unknown
            ? "Some checks are incomplete"
            : "No blockers observed";
  const summary = [
    low && disk ? gib(disk.available * 1024) + " available. Patch size unknown." : "",
    pressure?.active === false ? "Kubernetes reports no disk pressure." : "",
    issues.length ? "Review: " + issues.map((c) => c.title).join(", ") + "." : "",
    unknown ? "Some readings unavailable." : "",
    stale ? "Run checks again before relying on these results." : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    checks,
    disk,
    pressure,
    percent,
    images,
    active,
    estimate,
    stale,
    message,
    summary,
    tone: stale ? "unknown" : issues.length ? "warn" : unknown ? "unknown" : "ok",
  };
}

export type Incident = { at: number; title: string; detail: string; tone: Tone; event?: Cleanup };
export function transitions(previous: Snapshot | undefined, current: Snapshot): Incident[] {
  if (!previous || current.time <= previous.time) return [];
  const before = evaluate(previous, previous.time).checks;
  return evaluate(current, current.time).checks.flatMap((c, i) => {
    const prior = before[i];
    if (c.status === prior.status || (prior.tone !== "warn" && c.tone !== "warn")) return [];
    return [
      { at: current.time, title: c.title, detail: prior.status + " → " + c.status, tone: c.tone },
    ];
  });
}
