// Only these fixed labels are eligible for display, search, or sharing.
export const origins = {
  director: "Director",
  gateway: "Gateway",
  database: "Database",
  kubernetes: "Kubernetes",
  map1: "Map 1",
  map2: "Map 2",
  map3: "Map 3",
  map4: "Map 4",
  map5: "Map 5",
};

export function explain(event: LogEvent) {
  return (
    advice[event.code] ??
    (event.code === "message" || event.code === "cluster"
      ? [
          "Only the source and severity are available. The original message stays on the server.",
          "Compare nearby events and check Pods for repeated problems.",
        ]
      : [
          "The service recorded this step. A single event cannot establish the final outcome.",
          "Review later events for the same source or player.",
        ])
  );
}
export function diagnostics(rows: LogEvent[], limited: boolean, version: string) {
  const focus = prune({ sources: [], events: rows, limited }).events;
  const issues = focus.filter((r) => r.level !== "Info");
  const list = [
    ...issues.slice(0, 20),
    ...focus.filter((r) => r.level === "Info").slice(0, Math.max(0, 20 - issues.length)),
  ].sort((a, b) => a.time - b.time);
  const issue = issues[0] ?? focus[0];
  const start = list[0]?.time ?? 0;
  return [
    "Dune Manager diagnostics",
    "Desktop: " + (/^\d+\.\d+\.\d+$/.test(version) ? version : "unknown"),
    "Scope: manual sample, not full history" + (limited ? " (coverage limited)" : ""),
    "Matching events: " +
      focus.length +
      " · Errors: " +
      issues.filter((r) => r.level === "Error").length +
      " · Warnings: " +
      issues.filter((r) => r.level === "Warning").length,
    "",
    "Recent events (relative time)",
    ...list.map(
      (r) =>
        "+" +
        Math.floor((r.time - start) / 1000) +
        "s   " +
        origins[r.source] +
        " · " +
        r.level +
        " · " +
        titles[r.code],
    ),
    "",
    "Review: " + (issue ? explain(issue)[1] : "No events to review."),
  ].join("\n");
}
export const titles = {
  message: "Service message",
  memory: "Memory exhaustion reported",
  refused: "Connection refused",
  timeout: "Response timed out",
  travel_failed: "Map transfer failed",
  login_failed: "Login unsuccessful",
  disconnect: "Connection closed",
  logout: "Logout recorded",
  arrival: "Transfer completion reported",
  travel: "Map travel activity",
  login: "Login activity",
  login_request: "Login request",
  checkpoint: "Database checkpoint started",
  checkpoint_end: "Database checkpoint completed",
  delay: "Map tick delay",
  cluster: "Cluster event",
  backoff: "Retry delayed",
  failedscheduling: "Placement failed",
  unhealthy: "Health probe failed",
  failedmount: "Volume mount failed",
  killing: "Container stopping",
  started: "Container started",
  pulled: "Image available",
  created: "Container created",
  scheduled: "Pod scheduled",
  evicted: "Pod evicted",
};
export type LogEvent = {
  time: number;
  source: keyof typeof origins;
  level: "Info" | "Warning" | "Error";
  code: keyof typeof titles;
  player: number;
};
export type LogSample = { sources: LogEvent["source"][]; limited: boolean; events: LogEvent[] };
export const lifetime = 15 * 60 * 1000;
export const remaining = (loaded: number, now: number) =>
  Math.max(0, Math.min(lifetime, loaded + lifetime - now));

export function prune(input: LogSample, maxBytes = 1024 * 1024): LogSample {
  const events: LogEvent[] = [];
  let budget = maxBytes;
  const encoder = new TextEncoder();
  for (const { source, level, code, time, player } of [...input.events].sort(
    (a, b) => b.time - a.time,
  )) {
    if (
      !Object.prototype.hasOwnProperty.call(origins, source) ||
      !Object.prototype.hasOwnProperty.call(titles, code) ||
      !["Info", "Warning", "Error"].includes(level) ||
      !Number.isSafeInteger(time) ||
      time <= 0 ||
      time > 8640000000000000 ||
      !Number.isInteger(player) ||
      player < 0 ||
      player > 1080
    )
      continue;
    const item = { source, level, code, time, player };
    budget -= encoder.encode(JSON.stringify(item)).length + 1;
    if (events.length >= 1000 || budget < 0) break;
    events.push(item);
  }
  return {
    events,
    limited: input.limited || events.length < input.events.length,
    sources: Object.keys(origins).filter((s) =>
      input.sources.includes(s as LogEvent["source"]),
    ) as LogSample["sources"],
  };
}
export function alias(n: number): string {
  if (!n) return "Unlinked";
  let letters = "";
  for (; n > 0; n = Math.floor((n - 1) / 26))
    letters = String.fromCharCode(65 + ((n - 1) % 26)) + letters;
  return "Player " + letters;
}
export function displayTime(t: number, utc: boolean, full = false) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: utc ? "UTC" : "America/New_York",
    ...(full ? { month: "short", day: "numeric", timeZoneName: "short" } : {}),
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(t);
}

const advice: Partial<Record<LogEvent["code"], [string, string]>> = {
  timeout: [
    "A response took too long. A busy destination or a short interruption could cause this.",
    "Look for a later completion for the same player. Check map readiness if it repeats.",
  ],
  refused: [
    "The destination was not accepting connections.",
    "Check Gateway and Director readiness in Pods and compare times with any restart.",
  ],
  travel_failed: [
    "The game reported a transfer problem. This alone does not tell us where the character ended up.",
    "Review the player trace for a later arrival and check both maps in Maps.",
  ],
  login_failed: [
    "The game rejected or could not complete a login.",
    "Check for a later login and compare Gateway readiness before changing permissions.",
  ],
  memory: [
    "The service mentioned an out-of-memory condition. A container limit and host pressure are different issues.",
    "Check Health and the pod restart reason. Do not change memory reservations based on this line alone.",
  ],
  delay: [
    "A map reported a slow simulation tick. A single delay can be temporary.",
    "Check whether delays repeat and compare host CPU and RAM in Dashboard.",
  ],
  checkpoint: [
    "PostgreSQL began saving a consistent point in its data. This is normally routine.",
    "Check for a later completion or a database warning.",
  ],
  checkpoint_end: [
    "PostgreSQL finished a checkpoint. This is not a backup.",
    "No action is normally needed.",
  ],
  backoff: [
    "Kubernetes is waiting before another attempt. This might involve startup or an image pull.",
    "Review Pods for repeated restarts or image problems.",
  ],
  failedscheduling: [
    "Kubernetes could not place a pod. Resource requests or placement rules may prevent startup.",
    "Check pod readiness and the manual RAM estimate in Maps.",
  ],
  unhealthy: [
    "A container did not pass a health probe. This can happen during startup.",
    "Look for later readiness in Pods before taking action.",
  ],
  failedmount: [
    "A pod could not attach storage.",
    "Check storage in Health and look for repeated mount warnings.",
  ],
  evicted: [
    "Kubernetes removed a pod, possibly due to resource pressure.",
    "Check Health for storage pressure and Pods for a ready replacement.",
  ],
  disconnect: [
    "A connection ended. The event alone cannot distinguish a normal exit from an interruption.",
    "Check for a logout or later login with the same direct identifier.",
  ],
};
