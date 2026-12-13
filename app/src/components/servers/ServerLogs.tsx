import { memo, useEffect, useRef, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckCircledIcon,
  ClockIcon,
  CopyIcon,
  Cross2Icon,
  CrossCircledIcon,
  CubeIcon,
  DownloadIcon,
  ExclamationTriangleIcon,
  GlobeIcon,
  InfoCircledIcon,
  LayersIcon,
  ListBulletIcon,
  LockClosedIcon,
  PersonIcon,
  ReaderIcon,
  UpdateIcon,
  MagnifyingGlassIcon,
  ChevronRightIcon,
  StackIcon,
  TrashIcon,
} from "@radix-ui/react-icons";
import { version } from "../../../package.json";
import type { RemoteServerRecord } from "../../types/server";
import { recentServerLogs, saveDiagnostics } from "../../services/tauri";
import { remoteServerActionRequest } from "../../utils/remote-server";
import {
  origins,
  titles,
  alias,
  displayTime,
  remaining,
  prune,
  diagnostics,
  explain,
  type LogEvent,
  type LogSample,
} from "../../utils/server-logs";
import "../../server-logs.css";

const modes = ["Timeline", "Player trace", "Share diagnostics"] as const;
const pageSize = 12;
function Source({ event }: { event: LogEvent }) {
  const Icon = event.source.startsWith("map")
    ? GlobeIcon
    : event.source === "database"
      ? StackIcon
      : event.source === "kubernetes"
        ? CubeIcon
        : LayersIcon;
  return (
    <span className="source">
      <Icon />
      {origins[event.source]}
    </span>
  );
}
function Severity({ event }: { event: LogEvent }) {
  const Icon =
    event.level === "Error"
      ? CrossCircledIcon
      : event.level === "Warning"
        ? ExclamationTriangleIcon
        : InfoCircledIcon;
  return (
    <span className={"tag " + event.level}>
      <Icon />
      {event.level}
    </span>
  );
}

function Share({ report, empty, back }: { report: string; empty: boolean; back: () => void }) {
  const [result, setResult] = useState("");
  const [saving, setSaving] = useState(false);
  async function output(file: boolean) {
    setSaving(true);
    setResult("");
    try {
      if (file) setResult((await saveDiagnostics(report)) ? "Summary saved." : "Save canceled.");
      else {
        await navigator.clipboard.writeText(report);
        setResult("Copied to clipboard.");
      }
    } catch {
      setResult(
        file
          ? "Could not save. Choose a new .txt file name."
          : "Could not copy. Select the preview to copy manually.",
      );
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="columns">
      <section className="report">
        <div className="block">
          <div className="line">
            <h3>Diagnostic summary</h3>
            <span className="safe">
              <CheckCircledIcon />
              Sanitized preview
            </span>
          </div>
          <p>
            Only the text below is included. Up to 20 recent events from your selection,
            prioritizing errors and warnings.
          </p>
          <pre className="facts">{report}</pre>
          <div className="actions">
            <button onClick={back}>Back to events</button>
            <button disabled={empty || saving} onClick={() => void output(true)}>
              <DownloadIcon />
              Save for Funcom
            </button>
            <button
              className="primary"
              disabled={empty || saving}
              onClick={() => void output(false)}
            >
              <CopyIcon />
              Copy for Codex
            </button>
          </div>
          <p role="status">{result}</p>
        </div>
      </section>
      <aside>
        <div className="block">
          <div className="label">
            <LockClosedIcon />
            What stays private
          </div>
          {[
            "Names, player IDs and aliases",
            "Addresses, paths and server identifiers",
            "Passwords, keys and tokens",
            "Raw messages and exact timestamps",
          ].map((t) => (
            <div key={t} className="pick">
              <CheckCircledIcon />
              {t}
            </div>
          ))}
          <div className="privacy">
            <strong>Nothing is sent automatically.</strong>
            <p>
              Copy puts this text on your clipboard. Save creates one text file where you choose.
              These copies are outside automatic pruning.
            </p>
          </div>
        </div>
      </aside>
    </div>
  );
}

function EventBrowser({ sample, utc }: { sample: LogSample; utc: boolean }) {
  const [trace, setTrace] = useState(false),
    [sharing, setSharing] = useState(false);
  const [player, setPlayer] = useState(0);
  const [query, setQuery] = useState(""),
    [source, setSource] = useState(""),
    [level, setLevel] = useState("");
  const [ascending, setAscending] = useState(false),
    [page, setPage] = useState(0);
  const [selection, choose] = useState<LogEvent | null | undefined>(undefined);
  const players = Array.from(new Set(sample.events.map((r) => r.player).filter(Boolean))).sort(
    (a, b) => a - b,
  );
  const target = player || players[0];
  const search = query.trim().toLowerCase();
  const rows = sample.events.filter((r) =>
    trace
      ? !!target && r.player === target
      : (!source || (source === "maps" ? r.source.startsWith("map") : source === r.source)) &&
        (!level ||
          (level === "key"
            ? r.code !== "message" || r.level !== "Info" || r.player > 0
            : level === "issues"
              ? r.level !== "Info"
              : level === r.level)) &&
        [titles[r.code], origins[r.source], r.level, alias(r.player)]
          .join(" ")
          .toLowerCase()
          .includes(search),
  );
  if (trace || ascending) rows.reverse();
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize);
  const current =
    selection === undefined ? (visible.find((r) => r.level === "Error") ?? visible[0]) : selection;
  const details = current && explain(current);
  const index = current ? rows.indexOf(current) : 0;
  const neighbors = rows.slice(Math.max(0, index - 1), index + 2).sort((a, b) => a.time - b.time);
  const errors = rows.filter((r) => r.level === "Error").length;
  const warnings = rows.filter((r) => r.level === "Warning").length;
  const coverage =
    sample.limited ||
    sample.sources.length < 5 ||
    !["director", "gateway", "database", "kubernetes"].every((s) =>
      sample.sources.some((x) => x === s),
    ) ||
    !sample.sources.some((s) => s.startsWith("map"));
  function reset(i = 0) {
    setPage(i);
    choose(undefined);
  }
  function mode(i: number, id = 0) {
    setSharing(i === 2);
    if (i !== 2) {
      setTrace(i === 1);
      setPlayer(id);
      reset();
    }
  }
  const which = sharing ? 2 : trace ? 1 : 0;
  return (
    <>
      <div className="bar">
        <div className="switch" role="group" aria-label="Log views">
          {modes.map((m, i) => (
            <button key={m} aria-pressed={which === i} onClick={() => mode(i)}>
              {[<ListBulletIcon />, <PersonIcon />, <LockClosedIcon />][i]}
              {m}
            </button>
          ))}
        </div>
        <span className={coverage ? "Warning" : "subtle"}>
          {coverage ? "Limited coverage · " : ""}
          {sample.sources.length} {sample.sources.length === 1 ? "source" : "sources"} read
        </span>
      </div>
      {sharing ? (
        <Share
          report={diagnostics(rows, coverage, version)}
          empty={!rows.length}
          back={() => setSharing(false)}
        />
      ) : (
        <div className={"work" + (current ? "" : " closed")}>
          <section className="roster">
            {trace ? (
              <>
                <div className="trace-controls">
                  <label htmlFor="player">Player</label>
                  <select
                    id="player"
                    disabled={!target}
                    value={target ?? 0}
                    onChange={(e) => {
                      setPlayer(Number(e.target.value));
                      reset();
                    }}
                  >
                    {!players.length && <option value="0">No direct matches</option>}
                    {players.map((n) => (
                      <option key={n} value={n}>
                        {alias(n)}
                      </option>
                    ))}
                  </select>
                  <span id="matches">
                    {rows.length} direct {rows.length === 1 ? "match" : "matches"}
                  </span>
                </div>
                <div id="journey">
                  <div className="kicker">Activity in this sample</div>
                  <div className="flow">
                    {rows.length > 0 && (
                      <>
                        <span className="node">{titles[rows[0].code]}</span>
                        {rows.length > 1 && (
                          <>
                            <ChevronRightIcon />
                            <span className="node">{titles[rows[rows.length - 1].code]}</span>
                          </>
                        )}
                      </>
                    )}
                  </div>
                  <p>
                    Only exact matches to one labeled ID. Aliases reset on each load. Separate
                    account and character IDs stay separate. Timing alone never links a player.
                  </p>
                </div>
              </>
            ) : (
              <div id="filters">
                <label className="field">
                  <MagnifyingGlassIcon />
                  <input
                    type="search"
                    value={query}
                    maxLength={100}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      reset();
                    }}
                    placeholder="Search events"
                    aria-label="Search events"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </label>
                <select
                  value={source}
                  aria-label="Source"
                  onChange={(e) => {
                    setSource(e.target.value);
                    reset();
                  }}
                >
                  <option value="">All sources</option>
                  <option value="maps">All maps</option>
                  {sample.sources.map((s) => (
                    <option value={s} key={s}>
                      {origins[s]}
                    </option>
                  ))}
                </select>
                <select
                  value={level}
                  aria-label="Severity"
                  onChange={(e) => {
                    setLevel(e.target.value);
                    reset();
                  }}
                >
                  <option value="">All levels</option>
                  <option value="key">Key events</option>
                  <option value="issues">Warnings &amp; errors</option>
                  <option>Error</option>
                  <option>Warning</option>
                  <option>Info</option>
                </select>
                <button
                  id="reset"
                  onClick={() => {
                    setQuery("");
                    setLevel("");
                    setSource("");
                    setAscending(false);
                    reset();
                  }}
                >
                  Reset
                </button>
              </div>
            )}
            {visible.length ? (
              <table aria-label={trace ? "Player events" : "Server events"}>
                <thead>
                  <tr>
                    <th aria-sort={trace || ascending ? "ascending" : "descending"}>
                      {trace ? (
                        "Time"
                      ) : (
                        <button
                          onClick={() => {
                            setAscending(!ascending);
                            reset();
                          }}
                        >
                          Time {ascending ? <ArrowUpIcon /> : <ArrowDownIcon />}
                        </button>
                      )}
                    </th>
                    <th>Source</th>
                    <th>Level</th>
                    <th>Event</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((r, i) => (
                    <tr key={i} className={r === current ? "picked" : ""} onClick={() => choose(r)}>
                      <td className="time" title={displayTime(r.time, utc, true)}>
                        {displayTime(r.time, utc)}
                      </td>
                      <td>
                        <Source event={r} />
                      </td>
                      <td>
                        <Severity event={r} />
                      </td>
                      <td>
                        <button aria-expanded={current === r}>
                          {titles[r.code]}
                          {r.player && !trace ? " · " + alias(r.player) : ""}
                        </button>
                      </td>
                      <td>
                        <ChevronRightIcon />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="empty">No matching events in this sample.</div>
            )}
            <div className="foot">
              <span>
                {visible.length ? page * pageSize + 1 : 0}–{page * pageSize + visible.length} of{" "}
                {rows.length} · {trace || ascending ? "Oldest first" : "Newest first"}
              </span>
              <span className="tags">
                <span className="Error">
                  {errors} {errors === 1 ? "error" : "errors"}
                </span>
                <span className="Warning">
                  {warnings} {warnings === 1 ? "warning" : "warnings"}
                </span>
              </span>
              {rows.length > pageSize && (
                <span className="tools">
                  <button disabled={!page} onClick={() => reset(page - 1)}>
                    Previous
                  </button>
                  <button
                    disabled={(page + 1) * pageSize >= rows.length}
                    onClick={() => reset(page + 1)}
                  >
                    Next
                  </button>
                </span>
              )}
            </div>
          </section>
          {current && details && (
            <aside aria-label="Event details" aria-live="polite">
              <div className="block">
                <div className="line">
                  <span className="kicker">Event details</span>
                  <button className="close" aria-label="Close details" onClick={() => choose(null)}>
                    <Cross2Icon />
                  </button>
                </div>
                <h3>{titles[current.code]}</h3>
                <div className="tags">
                  <Severity event={current} />
                  <Source event={current} />
                  {alias(current.player)}
                </div>
                <div className="context">
                  <ClockIcon />
                  {displayTime(current.time, utc, true)}
                </div>
              </div>
              <div className="block">
                <div className="label">
                  <InfoCircledIcon />
                  What it means
                </div>
                <p>{details[0]}</p>
                <div className="panelnote">
                  <div className="label">What to check</div>
                  <p>{details[1]}</p>
                </div>
              </div>
              <div className="block">
                <div className="label">
                  {trace ? "Nearby in this trace" : "Nearby in this selection"}
                </div>
                {neighbors.map((r, i) => (
                  <div key={i} className={"context" + (r === current ? " this" : "")}>
                    <span className="time">{displayTime(r.time, utc)}</span>
                    <span>{titles[r.code]}</span>
                  </div>
                ))}
                {!trace && current.player !== 0 && (
                  <button className="wide" onClick={() => mode(1, current.player)}>
                    Trace {alias(current.player)}
                    <PersonIcon />
                  </button>
                )}
                <button className="wide" onClick={() => mode(2)}>
                  Review diagnostics
                  <ChevronRightIcon />
                </button>
              </div>
            </aside>
          )}
        </div>
      )}
      <div className="subtle">
        Sources read: {sample.sources.map((s) => origins[s]).join(", ") || "None"}. Map numbers are
        local to this sample. Only recognized categories are described; original messages stay on
        the server.
      </div>
    </>
  );
}

const Events = memo(EventBrowser);

export default function ServerLogs({
  server,
  busy,
}: {
  server: RemoteServerRecord;
  busy: boolean;
}) {
  const [snapshot, setSnapshot] = useState<{ data: LogSample; loaded: number } | null>(null);
  const [loading, setLoading] = useState(false),
    [message, setMessage] = useState("");
  const [utc, setUtc] = useState(false),
    [now, setNow] = useState(Date.now);
  const [cooldown, setCooldown] = useState(0);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  function clear(reason: string) {
    generation.current++;
    setLoading(false);
    setSnapshot(null);
    setMessage(reason);
  }
  const ticking = !!snapshot || cooldown > now;
  useEffect(() => {
    if (!ticking) return;
    const update = () => {
      const t = Date.now();
      setNow(t);
      if (snapshot && !remaining(snapshot.loaded, t)) {
        setSnapshot(null);
        setMessage("Sample expired after 15 minutes. Load a new sample when needed.");
      }
    };
    const timer = window.setInterval(update, 1000);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
    };
  }, [snapshot, ticking]);

  async function load() {
    const ticket = ++generation.current;
    setLoading(true);
    setMessage("");
    setCooldown(Date.now() + 30000);
    setNow(Date.now());
    try {
      const data = prune(await recentServerLogs(remoteServerActionRequest(server)));
      if (ticket !== generation.current) return;
      const loaded = Date.now();
      setNow(loaded);
      setSnapshot({ data, loaded });
      setMessage("");
    } catch (err) {
      if (ticket === generation.current)
        setMessage(
          err === "cooldown" || err === "busy"
            ? "Please wait before repeating this check."
            : "Logs unavailable. Check the connection and running services.",
        );
    } finally {
      if (ticket === generation.current) setLoading(false);
    }
  }
  const wait = Math.max(0, Math.ceil((cooldown - now) / 1000));
  const left = snapshot ? Math.ceil(remaining(snapshot.loaded, now) / 1000) : 0;
  return (
    <div className="dm-logs">
      <div className="content">
        <div className="head">
          <h2>Logs &amp; troubleshooting</h2>
          <span className="lock">
            <LockClosedIcon />
            Read only
          </span>
          <div className="tools">
            {snapshot && (
              <>
                <span className="sample">Loaded {displayTime(snapshot.loaded, utc)}</span>
                <select
                  aria-label="Display timezone"
                  value={utc ? "UTC" : "Eastern time"}
                  onChange={(e) => setUtc(e.target.value === "UTC")}
                >
                  <option>Eastern time</option>
                  <option>UTC</option>
                </select>
              </>
            )}
            <button disabled={!snapshot && !loading} onClick={() => clear("Sample cleared.")}>
              <TrashIcon />
              Clear
            </button>
            <button id="load" onClick={() => void load()} disabled={busy || loading || !!wait}>
              <UpdateIcon />
              {loading ? "Loading…" : wait ? "Reload in " + wait + "s" : "Load recent logs"}
            </button>
          </div>
        </div>
        {message && (
          <div className="Warning" role="status">
            {message}
            {snapshot ? " Showing the previous sample." : ""}
          </div>
        )}
        {snapshot && left > 0 ? (
          <Events key={snapshot.loaded} sample={snapshot.data} utc={utc} />
        ) : (
          <div id="empty" className="empty">
            <ReaderIcon />
            <h3>{loading ? "Reading recent events…" : "No sample in memory"}</h3>
            <p>
              Load recent logs to review Director, Gateway, map, database and Kubernetes events. No
              background collection.
            </p>
          </div>
        )}
        <div className="bottom">
          <span>
            <StackIcon />
            Memory only ·{" "}
            {snapshot
              ? "Clears in " + Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0")
              : "Clears after 15 minutes"}{" "}
            or when leaving Logs
          </span>
          <span>Up to 1,000 events or 1 MiB · Oldest removed first</span>
        </div>
      </div>
    </div>
  );
}
