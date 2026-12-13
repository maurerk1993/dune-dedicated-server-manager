import { useState, useSyncExternalStore, type ReactNode } from "react";
import {
  ArrowRightIcon,
  ArchiveIcon,
  CheckCircledIcon,
  ChevronRightIcon,
  ClockIcon,
  Cross2Icon,
  CubeIcon,
  DesktopIcon,
  ExclamationTriangleIcon,
  InfoCircledIcon,
  LayersIcon,
  LockClosedIcon,
  PersonIcon,
  StackIcon,
  UpdateIcon,
  CheckIcon,
} from "@radix-ui/react-icons";
import type { RemoteServerRecord } from "../../types/server";
import { checkHealth } from "../../services/tauri";
import { remoteServerActionRequest } from "../../utils/remote-server";
import { readSamples } from "../../utils/dashboard-history";
import {
  evaluate,
  forecast,
  gib,
  transitions,
  when,
  type Cleanup,
  type Incident,
  type Snapshot,
  type Tone,
} from "../../utils/health";
import "../../health.css";

type Mode = "Checks" | "Game images" | "Incidents";
type Report = ReturnType<typeof evaluate>;
type Session = {
  snapshot?: Snapshot;
  changes?: Incident[];
  cleanups?: Cleanup[];
  checkedHistory?: number;
  error?: string;
  historyError?: string;
};

// Keep manual results through tab switches without writing a new file or storing logs.
const cache = new Map<string, Session>();
const subscribers = new Set<() => void>();
const subscribe = (fn: () => void) => {
  subscribers.add(fn);
  return () => {
    subscribers.delete(fn);
  };
};
let revision = 0,
  checking = "",
  nextScan = 0,
  nextHistory = 0;
function notify() {
  revision++;
  subscribers.forEach((fn) => fn());
}
async function collect(server: RemoteServerRecord, history: boolean) {
  const time = Date.now();
  if (checking || time < (history ? nextHistory : nextScan)) return;
  const previous = cache.get(server.id) ?? {};
  checking = history ? "history" : "checks";
  if (history) nextHistory = time + 300000;
  else nextScan = time + 30000;
  notify();
  const request = remoteServerActionRequest(server);
  let result: Session;
  try {
    if (history) {
      const rows = await checkHealth(request, "history");
      result = {
        ...previous,
        cleanups: rows.filter((r) => r.kind === "cleanup"),
        checkedHistory: time,
        historyError: undefined,
      };
    } else {
      const rows = await checkHealth(request, "checks");
      let incomplete = false;
      try {
        rows.push(...(await checkHealth(request, "images")));
      } catch {
        incomplete = true;
      }
      const snapshot = { rows, time, incomplete };
      const changes = [...transitions(previous.snapshot, snapshot), ...(previous.changes ?? [])]
        .filter((i) => time - i.at < 7 * 86400000)
        .slice(0, 40);
      result = { ...previous, snapshot, changes, error: undefined };
    }
  } catch {
    result = history
      ? {
          ...previous,
          historyError: "Cleanup records unavailable. Earlier events may be incomplete.",
        }
      : { ...previous, error: "Could not complete checks. Any previous readings below are stale." };
  }
  cache.delete(server.id);
  cache.set(server.id, result);
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  checking = "";
  notify();
}
const icons = [DesktopIcon, StackIcon, ArchiveIcon, PersonIcon, LayersIcon, DesktopIcon, CheckIcon];
function Badge({ tone, children }: { tone: Tone; children: ReactNode }) {
  const Icon =
    tone === "warn" ? ExclamationTriangleIcon : tone === "ok" ? CheckCircledIcon : InfoCircledIcon;
  return (
    <span className={"health-badge " + tone}>
      <Icon />
      {children}
    </span>
  );
}
function Pair({ name, value, swatch }: { name: string; value: ReactNode; swatch?: string }) {
  return (
    <div className="health-pair">
      <span>
        {swatch && <i className={swatch} />}
        {name}
      </span>
      <b>{value}</b>
    </div>
  );
}
function Meter({ parts, label }: { parts: [string, number][]; label: string }) {
  return (
    <div className="health-meter" role="img" aria-label={label}>
      {parts
        .filter((p) => p[1] > 0)
        .map(([name, n]) => (
          <span key={name} className={name} style={{ flex: n }} />
        ))}
    </div>
  );
}
function Jump({ go, mode }: { go: (mode: Mode) => void; mode: Mode }) {
  return (
    <button className="health-jump" onClick={() => go(mode)}>
      {mode === "Game images"
        ? "View game images"
        : mode === "Checks"
          ? "View storage"
          : "View cleanup history"}
      <ArrowRightIcon />
    </button>
  );
}

function ImageDetail({ data, go }: { data: Report; go: (m: Mode) => void }) {
  const { estimate: e, active, images } = data;
  const cached = images.filter((i) => !i.refs).length;
  return (
    <>
      <section>
        {e ? (
          <>
            <div className="health-big">≈ {gib(e.compressed + e.extracted)}</div>
            <small>Estimated across {cached} older versions</small>
            <Meter
              parts={[
                ["packed", e.compressed],
                ["unpacked", e.extracted],
              ]}
              label="Compressed and extracted files"
            />
            <Pair name="Compressed layers" value={gib(e.compressed)} swatch="packed" />
            <Pair name="Extracted game files" value={gib(e.extracted)} swatch="unpacked" />
            <p>The running build is excluded. Shared layers count only once.</p>
          </>
        ) : (
          <p>
            {images.length
              ? cached +
                " versions without container references. A separate footprint could not be verified."
              : "Game image inventory unavailable."}
          </p>
        )}
      </section>
      <section>
        <h4>Running game</h4>
        <Pair name="Build" value={active.map((i) => i.build).join(", ") || "Not detected"} />
        <Pair
          name="Game containers"
          value={images.length ? active.reduce((n, i) => n + i.running, 0) + " running" : "Unknown"}
        />
      </section>
      <section>
        <h4>Automatic cleanup</h4>
        <p>
          Kubernetes decides when to remove unused images. A cached version may be needed for
          rollback.
        </p>
        <div className="health-info">Estimated storage is not guaranteed free space.</div>
        <Jump go={go} mode="Incidents" />
      </section>
    </>
  );
}
function Storage({
  data,
  session,
  id,
  go,
}: {
  data: Report;
  session: Session;
  id: string;
  go: (m: Mode) => void;
}) {
  const { disk: d, pressure, percent, images, estimate: e } = data;
  const last = session.cleanups?.[0];
  const reserved = d ? d.total - d.available - d.used : 0;
  const result =
    d && session.snapshot
      ? forecast(readSamples(id), (d.available + d.used) * 1024, session.snapshot.time)
      : "Unknown";
  return (
    <>
      <section>
        {d ? (
          <>
            <div className="health-inline">
              <strong className="health-big">{gib(d.available * 1024)}</strong> available
              {percent !== null && (
                <Badge tone={percent >= 80 ? "warn" : "ok"}>{percent}% used</Badge>
              )}
            </div>
            <Meter
              parts={[
                ["used", d.used],
                ["reserved", reserved],
                ["free", d.available],
              ]}
              label="Shared volume space"
            />
            <Pair name="Used by the VM" value={gib(d.used * 1024)} swatch="used" />
            <Pair name="Reserved by Linux" value={gib(reserved * 1024)} swatch="reserved" />
            <Pair name="Available to services" value={gib(d.available * 1024)} swatch="free" />
            <p>{gib(d.total * 1024)} total. Usage excludes reserved space.</p>
            <Pair name="Growth estimate" value={result} />
          </>
        ) : (
          <p>Shared volume not identified. Free space is unknown.</p>
        )}
      </section>
      <section>
        <h4>Kubernetes</h4>
        <Pair
          name="Disk pressure"
          value={!pressure ? "Unknown" : pressure.active ? "Active" : "None reported"}
        />
        <Pair name="Image cleanup" value="Managed by Kubernetes" />
        <Pair
          name="Last cleanup seen"
          value={last ? when(last.end) : session.cleanups ? "None in sample" : "Not checked"}
        />
        <Jump go={go} mode="Incidents" />
      </section>
      <section>
        <h4>Game images</h4>
        <Pair
          name="Versions on disk"
          value={
            images.length
              ? images.length + " total · " + data.active.length + " running"
              : "Unknown"
          }
        />
        {e && <Pair name="Older versions" value={"≈ " + gib(e.compressed + e.extracted)} />}
        <Jump go={go} mode="Game images" />
      </section>
    </>
  );
}
function Timeline({ event, go }: { event: Cleanup; go: (m: Mode) => void }) {
  return (
    <>
      <section>
        <p>{new Date(event.start * 1000).toLocaleDateString()} · Local time</p>
        <ol className="health-timeline">
          <li>
            {new Date(event.start * 1000).toLocaleTimeString()}
            <b>Kubernetes began reclaiming space</b>
          </li>
          <li>
            {new Date(event.end * 1000).toLocaleTimeString()}
            <b>Disk pressure relieved without evicting pods</b>
          </li>
        </ol>
      </section>
      <section>
        <h4>Outcome</h4>
        <Pair name="Duration" value={event.end - event.start + " seconds"} />
        <Pair name="Images selected" value={event.count} />
        <Pair name="Pods evicted" value="None" />
        <Pair name="Space recovered" value="Not measured" />
        <p>Counts include all container images, not just game builds.</p>
      </section>
      <section>
        <h4>Source</h4>
        <p>Recent Kubernetes log entries. The year is inferred. No raw logs are saved.</p>
        <Jump mode="Checks" go={go} />
      </section>
    </>
  );
}

export default function ServerHealth({
  server,
  now,
  busy,
}: {
  server: RemoteServerRecord;
  now: number;
  busy: boolean;
}) {
  useSyncExternalStore(subscribe, () => revision);
  const [mode, setMode] = useState<Mode>("Checks");
  const [focus, select] = useState(0);
  const [filter, setFilter] = useState("");
  const session = cache.get(server.id) ?? {};
  const { snapshot, cleanups, changes, error, historyError } = session;
  const data = snapshot && evaluate(snapshot, now);
  const incidents: Incident[] = [
    ...(cleanups ?? []).map((event) => ({
      at: event.start * 1000,
      title: "Image cleanup",
      detail: "No pods evicted",
      tone: "ok" as const,
      event,
    })),
    ...(changes ?? []).filter((i) => now - i.at < 7 * 86400000),
  ]
    .sort((a, b) => b.at - a.at)
    .filter((i) =>
      (i.title + " " + i.detail + " " + when(i.at / 1000))
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    );
  const checks = mode === "Checks",
    history = mode === "Incidents",
    images = mode === "Game images";
  const go = (m: Mode) => {
    setMode(m);
    select(0);
    setFilter("");
  };
  const incident = incidents[focus];
  const selected = data?.checks[focus];
  const open = focus >= 0 && (history ? !!incident : !!data);
  const topic = history
    ? incident?.event
      ? "Automatic image cleanup"
      : incident?.title
    : images
      ? "Older game images"
      : focus === 0
        ? "Shared storage"
        : selected?.title;
  const blocked = !!checking || busy;
  const current = Date.now();
  const wait = Math.max(0, Math.ceil((nextScan - current) / 1000));
  const historyWait = Math.max(0, Math.ceil((nextHistory - current) / 1000));
  const warning = !!error || data?.stale || data?.tone !== "ok";
  const next = history || images ? "Checks" : "Game images";
  const readHistory = () => {
    select(0);
    setFilter("");
    void collect(server, true);
  };
  const row = (
    i: number,
    Icon: typeof DesktopIcon,
    title: string,
    sub: string,
    value: string,
    tone: Tone,
    tag: string,
  ) => {
    const picked = focus === i;
    return (
      <tr
        key={i}
        className={picked ? "dm-selected" : ""}
        data-id={i}
        onClick={() => {
          if (checks && i === 4) go("Game images");
          else select(picked ? -1 : i);
        }}
      >
        <td>
          <button aria-expanded={picked}>
            <span className="dusk-mark">
              <Icon />
            </span>
            <span>
              {title}
              <small>{sub}</small>
            </span>
          </button>
        </td>
        <td>{value}</td>
        <td>
          <Badge tone={tone}>{tag}</Badge>
        </td>
        <td>
          <ChevronRightIcon />
        </td>
      </tr>
    );
  };

  return (
    <div
      className={"dm-main health" + (open ? " dm-open" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape") select(-1);
      }}
    >
      <div className="health-header">
        <h2>Health &amp; maintenance</h2>
        <span>
          <LockClosedIcon /> Read only
        </span>
        <div className="health-inline">
          <small>{snapshot ? "Checked " + when(snapshot.time / 1000) : "Manual checks"}</small>
          <button
            disabled={blocked || !!wait}
            onClick={() => {
              go("Checks");
              void collect(server, false);
            }}
          >
            <UpdateIcon />
            {checking === "checks" ? "Checking…" : wait ? "Check in " + wait + "s" : "Run checks"}
          </button>
        </div>
      </div>
      <div
        role="status"
        className={"dm-alert" + (!data && !error ? " initial" : warning ? "" : " clear")}
      >
        {(warning && snapshot) || error ? (
          <ExclamationTriangleIcon />
        ) : data ? (
          <CheckCircledIcon />
        ) : (
          <InfoCircledIcon />
        )}
        <div>
          <strong>
            {error ? "Check failed" : (data?.message ?? "Check the server before maintenance")}
          </strong>
          <p>
            {error ||
              data?.summary ||
              "Run checks for storage, database operations, players, game images and kernel versions. No server changes."}
          </p>
        </div>
        {data && (
          <button onClick={() => go(next)}>
            {next === "Checks" ? "View storage" : "View images"}
            <ArrowRightIcon />
          </button>
        )}
      </div>
      <div className="dm-grid">
        <div className="dm-box health-list">
          <div className="dm-rowhead">
            <div className="dm-switch">
              {(["Checks", "Game images", "Incidents"] as const).map((m) => (
                <button key={m} aria-pressed={mode === m} onClick={() => go(m)}>
                  {m}
                </button>
              ))}
            </div>
            {history && (
              <input
                placeholder="Search incidents"
                aria-label="Search incidents"
                value={filter}
                onChange={(e) => {
                  setFilter(e.target.value);
                  select(0);
                }}
              />
            )}
          </div>
          {history && (
            <div className="health-history">
              <button onClick={readHistory} disabled={blocked || !!historyWait}>
                <ClockIcon />
                {checking === "history"
                  ? "Reading…"
                  : historyWait
                    ? "Recheck in " + Math.ceil(historyWait / 60) + "m"
                    : "Check cleanup history"}
              </button>
              <small>
                {session.checkedHistory
                  ? "Checked " + when(session.checkedHistory / 1000)
                  : "Optional · reads up to 36 MiB of the recent Kubernetes log on the VM"}
              </small>
              {historyError && <p role="alert">{historyError}</p>}
            </div>
          )}
          {!data && !history ? (
            <p className="health-placeholder">Select Run checks to see the latest readings.</p>
          ) : history && !incidents.length ? (
            <p className="health-placeholder">
              {filter
                ? "No matching incidents."
                : cleanups
                  ? "No confirmed cleanup in the available sample."
                  : "No changes observed this session. Check cleanup history to include server events."}
            </p>
          ) : images && !data?.images.length ? (
            <p className="health-placeholder">Game image inventory unavailable.</p>
          ) : (
            <table className={images ? "builds" : ""} aria-label={mode}>
              <thead>
                <tr>
                  {(images
                    ? ["Game build", "Cached on", "Image size", "Status"]
                    : history
                      ? ["Observed event", "Impact", "Status", ""]
                      : ["Pre-update check", "Latest reading", "Status", ""]
                  ).map((title) => (
                    <th key={title} scope="col">
                      {title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {checks
                  ? data?.checks.map((c, i) =>
                      row(i, icons[i], c.title, c.subtitle, c.reading, c.tone, c.status),
                    )
                  : images
                    ? data?.images.map((i) => (
                        <tr key={i.build} className={i.running ? "inuse" : ""}>
                          <td>
                            <strong>
                              <CubeIcon /> {i.build}
                            </strong>
                          </td>
                          <td>
                            {i.cached ? new Date(i.cached * 1000).toLocaleDateString() : "Unknown"}
                          </td>
                          <td>{gib(i.bytes)}</td>
                          <td>
                            <Badge tone={i.running ? "ok" : "info"}>
                              {i.running ? "In use" : i.refs ? "Referenced" : "Cached"}
                            </Badge>
                          </td>
                        </tr>
                      ))
                    : incidents.map((i, n) =>
                        row(
                          n,
                          ClockIcon,
                          i.title,
                          when(i.at / 1000),
                          i.detail,
                          i.tone,
                          i.tone === "ok" ? "Recovered" : "Observed",
                        ),
                      )}
              </tbody>
            </table>
          )}
          <div className="dm-foot">
            <span>
              <LockClosedIcon />
              {checks
                ? "Manual checks only. The manager never removes images."
                : images
                  ? "Compressed image sizes can include shared layers."
                  : "Session changes only · up to 32 cleanup events · no raw logs saved"}
            </span>
          </div>
        </div>
        {open && (
          <aside className="dm-box" aria-live="polite" aria-label="Health details">
            <div className="health-title">
              <h2>{topic}</h2>
              <button aria-label="Close details" onClick={() => select(-1)}>
                <Cross2Icon />
              </button>
            </div>
            {history ? (
              incident.event ? (
                <Timeline event={incident.event} go={go} />
              ) : (
                <section>
                  <Badge tone={incident.tone}>{incident.detail}</Badge>
                  <p>
                    Observed {when(incident.at / 1000)} during a manual check. Actual event time may
                    differ.
                  </p>
                </section>
              )
            ) : (
              data &&
              (images ? (
                <ImageDetail data={data} go={go} />
              ) : focus === 0 ? (
                <Storage data={data} session={session} id={server.id} go={go} />
              ) : (
                <section>
                  <Badge tone={selected!.tone}>{selected!.status}</Badge>
                  {selected?.details?.map(([name, value]) => (
                    <Pair name={name} value={value} key={name} />
                  ))}
                  <p>{selected?.note}</p>
                </section>
              ))
            )}
          </aside>
        )}
      </div>
    </div>
  );
}
