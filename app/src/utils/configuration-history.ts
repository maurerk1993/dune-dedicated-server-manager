import definitions from "../data/configuration.json" with { type: "json" };
import type { ConfigSnapshot, Source } from "./configuration";

const storageKey = "dune-manager.configuration-history.v1";
export const retention = 30 * 86400000;
const maximum = 256 * 1024;
const sources: Source[] = ["engine", "game", "custom", "generated", "template"];
type Values = Record<string, string[]>;
export type Revision = { profile: string; checked: number; build: string; values: Values };
type HistoryStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// Bind history to the attached profile, not its display name, connection string or address.
export async function profileKey(id: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

function safeValue(key: string, s: string) {
  const rule = definitions[key as keyof typeof definitions].rule;
  return (
    s === "?" ||
    (rule.includes(",")
      ? rule.split(",").includes(s)
      : rule === "bool"
        ? s === "1" || s === "0"
        : s.length <= 40 && /^-?\d+(\.\d+)?$/.test(s) && Number.isFinite(+s))
  );
}

function sanitize(data: unknown, now: number): Revision | null {
  if (!data || typeof data !== "object") return null;
  const { profile, checked, build, values } = data as Revision;
  if (
    typeof profile !== "string" ||
    !/^[a-f0-9]{64}$/.test(profile) ||
    !Number.isSafeInteger(checked) ||
    checked > now ||
    now - checked >= retention ||
    !values ||
    typeof values !== "object"
  )
    return null;
  const clean: Values = {};
  for (const id of Object.keys(values).sort()) {
    const [source, key, ...other] = id.split("/");
    const parts = values[id];
    if (
      other.length ||
      !sources.includes(source as Source) ||
      !Object.hasOwnProperty.call(definitions, key) ||
      !Array.isArray(parts) ||
      !parts.length ||
      parts.length > 192
    )
      return null;
    if (
      !parts.every(
        (v) => typeof v === "string" && safeValue(key, v.startsWith("!") ? v.slice(1) : v),
      )
    )
      return null;
    clean[id] = parts;
  }
  return {
    profile,
    checked,
    build:
      typeof build === "string" && /^\d{1,12}([.-]\d{1,10}){0,4}(-shipping)?$/i.test(build)
        ? build
        : "",
    values: clean,
  };
}

export function revision(profile: string, snapshot: ConfigSnapshot) {
  const values: Values = {};
  for (const f of snapshot.files)
    for (const r of f.rows) {
      (values[f.source + "/" + r.key] ??= []).push((r.placed ? "" : "!") + (r.value ?? "?"));
    }
  return sanitize(
    { profile, checked: snapshot.checked, build: snapshot.build, values },
    snapshot.checked,
  );
}

// Newest first. Retain only changes; update the most recent observation time
// when a repeat check sees the same build and identical reviewed values.
export function prune(input: unknown, now: number) {
  const result: Revision[] = [];
  let bytes = 4;
  if (!Array.isArray(input)) return result;
  for (const r of input
    .map((item) => sanitize(item, now))
    .filter((r): r is Revision => !!r)
    .sort((a, b) => b.checked - a.checked)) {
    const prev = result.filter((p) => p.profile === r.profile);
    if (prev.length >= 20) continue;
    if (
      prev.length &&
      prev[prev.length - 1].build === r.build &&
      JSON.stringify(prev[prev.length - 1].values) === JSON.stringify(r.values)
    )
      continue;
    const cost = 2 * (JSON.stringify(r).length + 1);
    if (bytes + cost > maximum) break;
    bytes += cost;
    result.push(r);
    if (result.length === 60) break;
  }
  return result;
}

// The only persistent data is the bounded, re-validated scalar projection.
export function historyFor(
  profile = "",
  change?: ConfigSnapshot | "clear",
  store?: HistoryStore,
  now = Date.now(),
) {
  try {
    const db = store ?? window.localStorage;
    const raw = db.getItem(storageKey);
    let input: unknown;
    if (raw && raw.length <= maximum / 2) {
      try {
        input = JSON.parse(raw);
      } catch {
        input = [];
      }
    }
    const rows = Array.isArray(input) ? input : [];
    if (change && change !== "clear") {
      const next = revision(profile, change);
      if (!next) return null;
      rows.unshift(next);
    }
    const cleaned = prune(rows, now).filter((r) => change !== "clear" || r.profile !== profile);
    const encoded = JSON.stringify(cleaned);
    if (!cleaned.length && raw != null) db.removeItem(storageKey);
    else if (cleaned.length && encoded !== raw) db.setItem(storageKey, encoded);
    return cleaned.filter((r) => r.profile === profile);
  } catch {
    return null;
  }
}

export function compare(before: Revision, after: Revision, related: [string, string][]) {
  if (before.profile !== after.profile) return [];
  const ids = [...new Set([...Object.keys(before.values), ...Object.keys(after.values)])];
  const changes = ids.flatMap((id) => {
    const from = before.values[id],
      to = after.values[id];
    if (JSON.stringify(from) === JSON.stringify(to)) return [];
    const [source, key] = id.split("/");
    return [
      {
        source: source as Source,
        key,
        from,
        to,
        kind: !from ? "Added" : !to ? "Removed" : "Changed",
      },
    ];
  });
  return changes.map((c) => {
    const candidate =
      c.kind === "Removed"
        ? changes.find(
            (other) =>
              other.kind === "Added" &&
              other.key !== c.key &&
              related.some((pair) => pair.includes(c.key) && pair.includes(other.key)),
          )
        : undefined;
    return { ...c, possible: candidate?.key };
  });
}
