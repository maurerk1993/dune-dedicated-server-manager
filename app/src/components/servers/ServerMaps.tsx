import { useRef, useState, type ReactNode } from "react";
import {
  ArrowRightIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  ClockIcon,
  CounterClockwiseClockIcon,
  Cross2Icon,
  ExclamationTriangleIcon,
  InfoCircledIcon,
  LayersIcon,
  PersonIcon,
  StackIcon,
  TimerIcon,
} from "@radix-ui/react-icons";
import type { RemoteServerRecord, RemoteServerStatus } from "../../types/server";
import { type DashboardMap, mapRows, sortMaps, gib, fit, headroom } from "../../utils/dashboard-maps";
import { observation, mapHistory } from "../../utils/map-observations";
import { formatMapPhase, formatReadiness } from "../../utils/map-status";
import { formatDuration, formatSnapshotAge, isSnapshotStale } from "../../utils/dashboard";
import { useMapCapacity } from "../../hooks/useMapCapacity";
import { MapMark } from "./DashboardMaps";
import BattlegroupControl from "./BattlegroupControl";

export type ServerMapsProps = {
  server: RemoteServerRecord;
  now: number;
  status?: RemoteServerStatus;
  statusError?: string;
  busyLabel?: string;
  onStartBattlegroup: () => void;
  onStopBattlegroup: () => void;
};
const tabs = ["Overview", "Resources", "Lifecycle", "History"] as const;
type Tab = (typeof tabs)[number];
const mem = (v?: number | null) => (v == null ? "—" : gib(v) + " GiB");
const time = (v?: number | string | null) =>
  v != null && Number.isFinite(+new Date(v))
    ? new Date(v).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
      })
    : "—";
const elapsed = (ms: number) =>
  !Number.isFinite(ms) || ms < 0
    ? "—"
    : ms >= 3600000
      ? formatDuration(ms / 1000)
      : [ms >= 60000 ? Math.floor(ms / 60000) + "m" : "", Math.floor((ms / 1000) % 60) + "s"]
          .filter(Boolean)
          .join(" ");
function count(rows: DashboardMap[], value: (m: DashboardMap) => number | null | undefined) {
  const values = rows.map(value);
  const known = values.filter((v): v is number => v != null);
  return known.length
    ? known.reduce((s, n) => s + n, 0) + (values.length === known.length ? "" : "+")
    : "—";
}
function Badge({ m }: { m: DashboardMap }) {
  const tone = m.urgent ? "block" : m.online ? "play" : m.grace || m.transit ? "grace" : "empty";
  return (
    <span className={"dm-badge " + tone}>
      {m.waiting ? <ClockIcon /> : m.grace ? <CounterClockwiseClockIcon /> : <b className="dm-dot" />}
      {m.state}
    </span>
  );
}
function label(m: DashboardMap) {
  const id = m.row.partitionIndex;
  return (
    <>
      {id == null ? m.row.map : m.row.map.replace(/ #\d+$/, "")}
      {id != null && <span className="dm-id"> #{id}</span>}
    </>
  );
}
function warning(m: DashboardMap, id: string, at: number) {
  const o = observation(id, m, at);
  if (o?.possible)
    return "Possible abandoned startup. Previously queued, now no demand across repeated checks.";
  if (m.urgent || m.pod?.issue)
    return m.pod?.issue || (m.state === "Failed" ? "Failed to start or run" : "Waiting for memory");
  if (o && (m.waiting || m.state === "Initializing") && at - o.progress >= 300000)
    return "No startup progress observed for " + elapsed(at - o.progress) + ". Cause not reported.";
  return null;
}

export default function ServerMaps({
  server,
  now,
  status,
  statusError,
  busyLabel,
  onStartBattlegroup,
  onStopBattlegroup,
}: ServerMapsProps) {
  const [all, setAll] = useState(false);
  const [selected, select] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("Overview");
  const table = useRef<HTMLTableElement>(null);
  const panel = useRef<HTMLElement>(null);
  const at = Date.parse(status?.collectedAt ?? "");
  const valid = status && !statusError && Number.isFinite(at) && !isSnapshotStale(status, now);
  const capacity = useMapCapacity(server, valid ? status : undefined, now, busyLabel);
  const maps = sortMaps(mapRows(status, capacity.fresh), "priority", false);
  const active = maps.filter((m) => m.state !== "Stopped");
  const running = active.filter((m) => m.running);
  const rows = all ? maps : active;
  const chosen = rows.find((m) => m.key === selected);
  const target = valid ? active.find((m) => warning(m, server.id, at)) : undefined;
  const room = headroom(capacity.fresh);
  const size = target?.pod?.requestBytes;
  const short =
    target?.pod?.memoryBlocked && room != null && size && size > room ? fit(size, room) : null;
  const usage = running.map((m) => m.pod?.memoryBytes);
  const ram =
    usage.length && usage.every((v): v is number => v != null)
      ? gib(
          usage.reduce((a, b) => a + b, 0),
          1,
        )
      : "—";
  function open(m: DashboardMap) {
    const closing = chosen?.key === m.key;
    select(closing ? null : m.key);
    setTab("Overview");
    if (!closing)
      requestAnimationFrame(() => {
        panel.current?.focus({ preventScroll: true });
        const pane = panel.current;
        if (!pane) return;
        const viewport = pane.closest(".server-detail-tab-content")?.getBoundingClientRect();
        const top = pane.getBoundingClientRect().top;
        if (viewport && (top < viewport.top || top > viewport.bottom - 160))
          pane.scrollIntoView({ block: "start" });
      });
  }
  function close() {
    const b = table.current?.querySelector<HTMLButtonElement>("button[aria-expanded=true]");
    select(null);
    b?.focus();
  }
  function switchAll(value: boolean) {
    setAll(value);
    if (!value && chosen?.state === "Stopped") select(null);
  }
  const stat = (mark: ReactNode, name: string, v: ReactNode, detail: string) => (
    <div>
      <span>
        {mark}
        {name}
      </span>
      <strong>{v}</strong>
      <small>{detail}</small>
    </div>
  );
  return (
    <div className={"dm-main" + (chosen ? " dm-open" : "")}>
      {!valid && (status || statusError) && (
        <div className="maps-snapshot-warning" role="status">
          <strong>{statusError ? "Refresh failed." : "Stale snapshot."}</strong>{" "}
          {formatSnapshotAge(status?.collectedAt, now)} · Last known values only. Refresh before acting.
        </div>
      )}
      <div className="dm-counters">
        {stat(
          <LayersIcon />,
          "Running maps",
          active.length ? running.length : "—",
          active.some((m) => m.online != null)
            ? active.filter((m) => m.online).length +
                (active.some((m) => m.online == null) ? "+" : "") +
                " occupied"
            : "Occupancy unknown",
        )}
        {stat(
          <PersonIcon />,
          "Online",
          count(active, (m) => m.online),
          "Connected",
        )}
        {stat(
          <TimerIcon />,
          "Queued",
          count(active, (m) => m.queue),
          active.filter((m) => m.urgent).length + " flagged",
        )}
        {stat(
          <ArrowRightIcon />,
          "In transit",
          count(active, (m) => m.transit),
          "Traveling",
        )}
        {stat(
          <CounterClockwiseClockIcon />,
          "Reconnect",
          count(active, (m) => m.grace),
          "In grace",
        )}
        {stat(<StackIcon />, "Map RAM", ram, "GiB in use")}
      </div>
      {target && (
        <div className="dm-alert" role="status">
          <ExclamationTriangleIcon />
          <div>
            <b>
              {target.row.map} · {warning(target, server.id, at)}
            </b>{" "}
            <span>
              {target.queue != null ? target.queue + " queued" : "Queue unknown"}
              {short && " · " + short + " at last check"}
            </span>
          </div>
          <button onClick={() => open(target)}>{chosen === target ? "Hide details" : "See why"}</button>
        </div>
      )}
      <div className="dm-grid">
        <div className="dm-box dm-tablebox">
          <div className="dm-rowhead">
            <h2>Map instances</h2>
            <div className="dm-switch">
              <button aria-pressed={!all} onClick={() => switchAll(false)}>
                Active + waiting <span>{active.length}</span>
              </button>
              <button aria-pressed={all} onClick={() => switchAll(true)}>
                All <span>{maps.length}</span>
              </button>
            </div>
          </div>
          {rows.length ? (
            <table ref={table} aria-label="Map instances">
              <thead>
                <tr>
                  {[
                    "Map / instance",
                    "Status",
                    "Online",
                    "Queue",
                    "RAM used",
                    "Request",
                    "Time",
                    "FPS",
                    "Mode",
                    "",
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr
                    key={m.key}
                    className={m === chosen ? "dm-selected" : ""}
                    data-id={m.key}
                    onClick={() => open(m)}
                  >
                    <td>
                      <button aria-expanded={m === chosen} aria-label={"Inspect " + m.row.map}>
                        <MapMark name={m.row.map} />
                        <span>{label(m)}</span>
                      </button>
                    </td>
                    <td>
                      <Badge m={m} />
                    </td>
                    <td>{m.online ?? "—"}</td>
                    <td className={m.queue ? "gold" : ""}>
                      {m.queue ?? "—"}
                      {m.sampledQueue ? "*" : ""}
                    </td>
                    <td>{mem(m.pod?.memoryBytes)}</td>
                    <td>{mem(m.pod?.requestBytes)}</td>
                    <td>
                      <span className="dm-time">
                        {formatDuration(m.seconds)}
                        {!!m.restarts && <CounterClockwiseClockIcon aria-label="Process restarted" />}
                      </span>
                    </td>
                    <td>{m.row.simulationFps?.toFixed(1) ?? "—"}</td>
                    <td>{m.pod?.mode ?? "Unknown"}</td>
                    <td>{chosen === m ? <ChevronDownIcon /> : <ChevronRightIcon />}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="dashboard-empty">
              {maps.length ? "All reported maps are idle." : "No map information reported yet."}
            </div>
          )}
          <div className="dm-foot">
            {maps.length > active.length && (
              <button onClick={() => switchAll(!all)}>
                {all ? "Hide stopped maps" : "Show " + (maps.length - active.length) + " stopped maps"}
              </button>
            )}
            <span>— Unknown · + Partial{rows.some((m) => m.sampledQueue) ? " · * Last check" : ""}</span>
            <span>
              <CounterClockwiseClockIcon /> Process restarted
            </span>
          </div>
        </div>
        {chosen && (
          <aside
            ref={panel}
            className="dm-box"
            tabIndex={-1}
            aria-label="Map details"
            onKeyDown={(e) => {
              if (e.key === "Escape") close();
            }}
          >
            <div className="dm-title">
              <div className="dm-flex">
                <span className="dm-kicker">{valid ? "Map details" : "Last known state"}</span>
                <button onClick={close} aria-label="Close map details">
                  <Cross2Icon />
                </button>
              </div>
              <h2>{label(chosen)}</h2>
              <div className="dm-mode">
                <Badge m={chosen} />
                <span>{chosen.pod?.mode ?? "Unknown mode"}</span>
              </div>
            </div>
            <div className="dm-menu">
              {tabs.map((t) => (
                <button key={t} aria-pressed={t === tab} onClick={() => setTab(t)}>
                  {t}
                </button>
              ))}
            </div>
            <div className="dm-detail">
              <Inspector
                id={server.id}
                m={chosen}
                tab={tab}
                at={at}
                now={now}
                valid={!!valid}
                capacity={capacity}
              />
            </div>
          </aside>
        )}
      </div>
      <BattlegroupControl
        status={status}
        statusError={statusError || (!valid ? "Unavailable" : undefined)}
        busyLabel={busyLabel}
        onStart={onStartBattlegroup}
        onStop={onStopBattlegroup}
      />
    </div>
  );
}
type InspectorProps = {
  id: string;
  m: DashboardMap;
  tab: Tab;
  at: number;
  now: number;
  valid: boolean;
  capacity: ReturnType<typeof useMapCapacity>;
};
function Inspector({ id, m, tab, at, now, valid, capacity }: InspectorProps) {
  const o = observation(id, m, at);
  const { row, pod } = m;
  const room = capacity.available;
  const wait = m.waiting && !pod?.assigned;
  const issue = valid && warning(m, id, at);
  const message = (s: string, hot = false) => (
    <div className={"dm-note" + (hot ? " hot" : "")}>
      {hot ? <ExclamationTriangleIcon /> : <InfoCircledIcon />}
      <div>{s}</div>
    </div>
  );
  const pair = (k: string, v: ReactNode) => (
    <div className="dm-pair">
      <span>{k}</span>
      <b>{v ?? "—"}</b>
    </div>
  );
  const estimate = fit(pod?.requestBytes, room);
  const scheduled = wait || m.state === "Stopped";
  const check = (
    <>
      {capacity.fresh && (
        <>
          {pair("Node allocatable", mem(capacity.fresh.allocatable))}
          {pair("Already reserved", mem(capacity.fresh.reserved))}
          {pair("Unreserved", mem(room))}
        </>
      )}
      {scheduled && pair("By memory only", <span className="gold">{estimate}</span>)}
      {scheduled &&
        !pod?.requestBytes &&
        message("No confirmed request. A configured limit is not a reservation.")}
      {capacity.fresh && (
        <div className="dm-tip">
          Checked {elapsed(Math.max(0, now - capacity.fresh.checkedAt))} ago · expires after 2m
        </div>
      )}
      {(capacity.failed || (capacity.fresh && room == null)) &&
        message("Capacity unavailable. Requires one ready node and complete readings.")}
      <button className="dm-check" onClick={capacity.measure} disabled={capacity.disabled}>
        {capacity.checking ? "Checking…" : capacity.fresh ? "Recheck capacity" : "Check capacity"}
      </button>
    </>
  );
  if (tab === "Overview")
    return (
      <>
        <h4>Player counts</h4>
        <div className="dm-people">
          {[m.online, m.queue, m.transit, m.grace].map((n, i) => (
            <div key={i}>
              <b>{n ?? "—"}</b>
              <span>{["Online", "Queued", "In transit", "In grace"][i]}</span>
            </div>
          ))}
        </div>
        {m.sampledQueue && <div className="dm-tip">Queue from last capacity check.</div>}
        {issue && message(issue, true)}
        {wait && (
          <>
            {pair("Map request", mem(pod?.requestBytes))}
            {check}
          </>
        )}
        {valid &&
          o?.empty != null &&
          pod?.mode === "On demand" &&
          message(
            "Observed empty for at least " + elapsed(at - o.empty) + ". Shutdown deadline not verified.",
          )}
        {m.grace ? message("Reconnect slots are not active players.") : null}
        <h4>Game server</h4>
        {pair("Game phase", formatMapPhase(row.gamePhase) || "Not reported")}
        {pair("Operator phase", formatMapPhase(row.phase) || "Not reported")}
        {pair(
          "Runtime / operator",
          formatReadiness(row.runtimeReady) + " / " + formatReadiness(row.ready),
        )}
        {pair("Simulation", row.simulationFps == null ? null : row.simulationFps.toFixed(1) + " FPS")}
        {pair("Process uptime", formatDuration((at - Date.parse(pod?.startedAt ?? "")) / 1000))}
        {pair("Pod age", formatDuration((at - Date.parse(pod?.createdAt ?? "")) / 1000))}
        {pair("Restarts", m.restarts)}
        <details className="dm-tip">
          <summary>Technical details</summary>
          {pair("Map ID", row.rawMap)}
          {pair("Sietch", row.sietch || null)}
          {pair("Partition", row.partitionIndex)}
          {pair("Dimension", row.dimension)}
          {pair(
            "Role",
            row.battlegroupLeader == null ? null : row.battlegroupLeader ? "Leader" : "Worker",
          )}
          {pair("Game / IGW ports", (row.gamePort ?? "—") + " / " + (row.igwPort ?? "—"))}
          {pair("Reporter", row.serverName || pod?.reporter)}
        </details>
      </>
    );
  if (tab === "Resources")
    return (
      <>
        <h4>Map memory</h4>
        {pair("RAM in use", mem(pod?.memoryBytes))}
        {pair("Memory request", mem(pod?.requestBytes))}
        {pair("Configured limit", mem(pod?.limitBytes))}
        {pod?.memoryBytes != null && !!pod.limitBytes && (
          <>
            <div className="dm-meter">
              <span style={{ width: Math.min(100, (pod.memoryBytes / pod.limitBytes) * 100) + "%" }} />
            </div>
            <div className="dm-tip">
              {Math.round((pod.memoryBytes / pod.limitBytes) * 100)}% of limit
            </div>
          </>
        )}
        <h4>Scheduling</h4>
        {check}
        {message(
          scheduled
            ? "A memory fit does not guarantee scheduling."
            : "Existing assignments are included in reservations.",
        )}
      </>
    );
  if (tab === "Lifecycle") {
    const steps: [string, number | string | null | undefined, string][] = [
      ["Queue first seen", o?.queued, "Observed"],
      ["Pod created", pod?.createdAt, "Reported"],
      ["Pod scheduled", pod?.scheduledAt, "Reported"],
      ["Process started", pod?.startedAt, "Reported"],
      ["Initializing", o?.initializing, "Observed"],
      ["Pod ready", pod?.readyAt, "Reported"],
      ["Game ready", o?.ready, "Observed"],
      ["First player online", o?.entered, "Observed"],
      ["Stopping", o?.stopping, "Observed"],
    ];
    const known = steps
      .filter(([, t]) => t != null && time(t) !== "—")
      .sort((a, b) => +new Date(a[1]!) - +new Date(b[1]!));
    return (
      <>
        <h4>Current launch</h4>
        <ol className="dm-rail">
          {known.map(([name, date, source]) => (
            <li key={name}>
              <div>
                <b>{name}</b>
                <small>{source}</small>
              </div>
              <time>{time(date)}</time>
            </li>
          ))}
        </ol>
        {issue && message(issue, true)}
        {message(
          known.length
            ? "Reported times come from the server. Observed times are when this desktop first saw a change."
            : "No verified launch times for this instance.",
        )}
      </>
    );
  }
  const h = mapHistory(id, m, now);
  return (
    <>
      <h4>Last 7 days · This desktop</h4>
      {pair("Observed starts to ready", h.count)}
      {pair("Average startup", elapsed(h.average ?? NaN))}
      {pair("Longest startup", elapsed(h.longest ?? NaN))}
      {pair("Failed starts", h.failed)}
      {pair("Last successful launch", time(h.last))}
      {pair("Observed restarts", h.restarts)}
      <h4>Current pod</h4>
      {pair("Restarts", m.restarts)}
      {pod?.exitReason
        ? message(
            [
              pod.exitReason,
              pod.exitCode != null ? "Exit code " + pod.exitCode : null,
              pod.exitAt && time(pod.exitAt),
            ]
              .filter(Boolean)
              .join(" · "),
            pod.exitReason === "Out of memory",
          )
        : message("No verified termination reason.")}
      {!!h.recent.length && <h4>Recent events</h4>}
      {h.recent.map((e, i) => (
        <div key={i}>
          {pair(
            {
              ready: "Ready",
              failed: "Failed start",
              restart: e.reason ?? "Restarted",
              stopped: "Stopped",
            }[e.kind],
            time(e.time),
          )}
        </div>
      ))}
      <div className="dm-tip">
        Approximate times from observed transitions only. Missed refreshes can leave gaps.
      </div>
    </>
  );
}
