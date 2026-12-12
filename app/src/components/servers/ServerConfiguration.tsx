import { useEffect, useMemo, useRef, useState } from "react";
import {
  historyFor,
  profileKey,
  type Revision,
  retention,
} from "../../utils/configuration-history";
import { ConfigHistory, MultiplierPlanner, MemoryPlanner } from "./ConfigurationTools";
import {
  ArrowRightIcon,
  CheckCircledIcon,
  ChevronRightIcon,
  Cross2Icon,
  ExclamationTriangleIcon,
  InfoCircledIcon,
  LockClosedIcon,
  MagnifyingGlassIcon,
  MixerHorizontalIcon,
  ReaderIcon,
  UpdateIcon,
} from "@radix-ui/react-icons";
import type { RemoteServerRecord, RemoteServerStatus } from "../../types/server";
import { checkConfiguration } from "../../services/tauri";
import { remoteServerActionRequest } from "../../utils/remote-server";
import { isSnapshotStale } from "../../utils/dashboard";
import {
  display,
  inspect,
  matches,
  range,
  referenceBuild,
  sourceNames,
  startupClues,
  type ConfigSnapshot,
  type Finding,
} from "../../utils/configuration";
import "../../configuration.css";

type Props = {
  server: RemoteServerRecord;
  status?: RemoteServerStatus;
  statusError?: string;
  busyLabel?: string;
  now: number;
};
function Details({ item, close }: { item: Finding; close: () => void }) {
  const { key, name, group, rule, records, issues, earlier, template, help } = item;
  return (
    <aside className="dm-box" aria-label="Setting details" aria-live="polite">
      <div className="dm-title">
        <div className="dm-flex">
          <span className="dm-kicker">{group}</span>
          <button onClick={close} aria-label="Close details">
            <Cross2Icon />
          </button>
        </div>
        <h2>{name}</h2>
        <code>{key}</code>
        <p>{help}</p>
      </div>
      <div className="dm-detail">
        {issues.length > 0 ? (
          <div className="cfg-notice warn">
            <strong>Review</strong>
            {issues.map((issue) => (
              <p key={issue}>{issue}</p>
            ))}
            <p>The game may use, limit or ignore a setting.</p>
          </div>
        ) : (
          <div className="cfg-notice">
            <InfoCircledIcon /> {records.length ? "File evidence only" : "Reference only"}
            <p>
              {records.length
                ? "A saved value does not prove the running game applied it."
                : "No value observed in the checked files."}
            </p>
          </div>
        )}
        <h4>File values</h4>
        {records.length === 0 && <small>Not observed</small>}
        {records.slice(0, 8).map((r, i) => (
          <div className="dm-pair" key={i}>
            <span>
              {sourceNames[r.source]}
              {r.source === "custom" ? " (user)" : r.source === "generated" ? " (generated)" : ""}
            </span>
            <b>{r.value == null ? "Unrecognized" : display(key, r.value)}</b>
          </div>
        ))}
        {records.length > 8 && <small>+ {records.length - 8} more entries</small>}
        <div className="dm-pair">
          <span>Running value</span>
          <b>Not verified</b>
        </div>
        <h4>Reference</h4>
        <div className="dm-pair">
          <span>{earlier ? "Earlier default" : "Installed template"}</span>
          <b>{display(key, earlier ?? template)}</b>
        </div>
        <div className="dm-pair">
          <span>Range / options</span>
          <b>{range(rule)}</b>
        </div>
        <small>
          {earlier
            ? "Inventory build " + referenceBuild + " · current support unverified."
            : "Ranges from Funcom’s template reference. Template values are not runtime defaults."}
        </small>
        <h4>Expected user file</h4>
        <code>
          {earlier ? "UserEngine.ini" : "UserServerCustomSettings.ini"}
          <br />
          {earlier ? "[ConsoleVariables]" : "[/Script/DuneSandbox.UserServerCustomSettings]"}
        </code>
      </div>
    </aside>
  );
}

export default function ServerConfiguration({
  server,
  status,
  statusError,
  busyLabel,
  now,
}: Props) {
  const [snapshot, setSnapshot] = useState<ConfigSnapshot>();
  const [page, setPage] = useState("Inspector");
  const [history, setHistory] = useState<Revision[] | null>([]);
  const profile = useRef<string>();
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    void profileKey(server.id)
      .then((id) => {
        if (cancelled) return;
        profile.current = id;
        setHistory(historyFor(id));
      })
      .catch(() => {
        if (!cancelled) setHistory(null);
      });
    return () => {
      cancelled = true;
      mounted.current = false;
    };
  }, [server.id]);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lastTry, setLastTry] = useState(0);
  const [mode, setMode] = useState("Settings");
  const [filter, setFilter] = useState("All checks");
  const [query, setQuery] = useState("");
  const [picked, pick] = useState<string | null>("LandsraadContributionMultiplier");
  const trigger = useRef<HTMLButtonElement | null>(null);
  const valid =
    status &&
    !statusError &&
    Number.isFinite(Date.parse(status.collectedAt)) &&
    !isSnapshotStale(status, now);
  const build =
    status?.package.liveBattlegroupVersion ||
    status?.package.battlegroupVersion ||
    status?.package.installedBuildId ||
    "";
  const stale =
    snapshot && (!valid || failed || snapshot.build !== build || now - snapshot.checked > 300000);
  const items = useMemo(() => inspect(snapshot?.files), [snapshot]);
  const reviews = items.filter((i) => i.issues.length);
  const clues = snapshot && !stale ? startupClues(snapshot.files, status?.mapFacts) : [];
  const rows = items.filter(
    (i) =>
      (mode === "Review" ? i.issues.length : !!i.earlier === (mode === "Console variables")) &&
      (filter === "All checks" ||
        (filter === "In files" ? i.records.length : i.check === filter)) &&
      matches(i, query),
  );
  const chosen = rows.find((r) => r.key === picked);
  const wait = Math.ceil((lastTry + 30000 - now) / 1000);
  async function check() {
    if (pending || busyLabel || !valid || wait > 0) return;
    setPending(true);
    setLastTry(Date.now());
    try {
      const files = await checkConfiguration(remoteServerActionRequest(server));
      if (!mounted.current) return;
      const next = { checked: Date.now(), build, files };
      setHistory(profile.current ? historyFor(profile.current, next) : null);
      setSnapshot(next);
      setFailed(false);
      const first = inspect(files).find((i) => i.records.length);
      setMode(first?.earlier ? "Console variables" : "Settings");
      setQuery("");
      setFilter("All checks");
      pick(first?.key ?? null);
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }
  function changeMode(next: string) {
    setMode(next);
    setQuery("");
    setFilter("All checks");
    pick(
      items.find((i) =>
        next === "Review" ? i.issues.length : !!i.earlier === (next === "Console variables"),
      )?.key ?? null,
    );
  }
  function close() {
    pick(null);
    trigger.current?.focus({ preventScroll: true });
  }
  return (
    <div
      className={"dm-main cfg" + (chosen ? " dm-open" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && chosen) close();
      }}
    >
      <div className="dm-flex cfg-head">
        <h2>Configuration</h2>
        <span className="grace">
          <LockClosedIcon /> Read only
        </span>
        <small role="status">
          {snapshot
            ? (stale ? "Last success · stale" : "Settings checked") +
              " " +
              new Date(snapshot.checked).toLocaleTimeString()
            : "Reference library · no files checked"}
        </small>
        <button
          className="action-btn"
          disabled={pending || !!busyLabel || !valid || wait > 0}
          onClick={check}
        >
          <UpdateIcon />
          {pending ? "Checking…" : wait > 0 ? "Recheck shortly" : "Check settings"}
        </button>
      </div>
      {!valid && <p className="cfg-notice">Refresh the server status to check settings.</p>}
      {failed && (
        <p role="alert" className="cfg-notice warn">
          Could not confirm the shared settings files. No new reading saved.
        </p>
      )}
      <div className="cfg-nav" role="group" aria-label="Configuration tools">
        {["Inspector", "History", "Multipliers", "Memory planner"].map((name) => (
          <button key={name} aria-pressed={name === page} onClick={() => setPage(name)}>
            {name}
          </button>
        ))}
      </div>
      {page === "History" ? (
        <ConfigHistory
          rows={history?.filter((r) => now - r.checked < retention) ?? null}
          clear={() => {
            if (profile.current) setHistory(historyFor(profile.current, "clear"));
          }}
        />
      ) : page === "Multipliers" ? (
        <MultiplierPlanner items={items} />
      ) : page === "Memory planner" ? (
        <MemoryPlanner
          server={server}
          status={valid ? status : undefined}
          now={now}
          busyLabel={busyLabel}
        />
      ) : (
        <>
          {snapshot && (
            <details className="cfg-sources">
              <summary>
                {snapshot.files.filter((f) => f.modified).length} files found ·{" "}
                {snapshot.build || "Unknown build"} · Running values not verified
              </summary>
              {snapshot.files.map((f) => (
                <div key={f.source}>
                  {sourceNames[f.source]} · {f.source} ·{" "}
                  {f.modified
                    ? new Date(f.modified * 1000).toLocaleString() +
                      " · " +
                      f.rows.length +
                      " recognized entries"
                    : "Not found"}
                </div>
              ))}
              <p>Only reviewed keys are checked. Missing optional files are normal.</p>
            </details>
          )}
          {clues.map((c) => (
            <p key={c.file} className="cfg-notice warn">
              {c.file} changed after these maps started: {c.maps.join(", ")}. This doesn’t prove a
              restart is needed.
            </p>
          ))}
          {!!reviews.length && (
            <div className="dm-alert">
              <ExclamationTriangleIcon />
              <strong>
                {reviews.length} {reviews.length === 1 ? "setting" : "settings"} to review
              </strong>
              <span>{stale ? "Previous check" : "Running values not verified"}</span>
              <button onClick={() => changeMode(mode === "Review" ? "Settings" : "Review")}>
                {mode === "Review" ? "All settings" : "Review findings"} <ArrowRightIcon />
              </button>
            </div>
          )}
          <div className="dm-grid">
            <div className="dm-box dm-tablebox">
              <div className="dm-rowhead">
                <div className="dm-switch">
                  {["Settings", "Console variables"].map((tab) => (
                    <button key={tab} aria-pressed={mode === tab} onClick={() => changeMode(tab)}>
                      {tab}{" "}
                      <span>
                        {items.filter((i) => !!i.earlier === (tab === "Console variables")).length}
                      </span>
                    </button>
                  ))}
                </div>
                <label className="cfg-search">
                  <MagnifyingGlassIcon />
                  <input
                    type="search"
                    placeholder="Search name or key"
                    aria-label="Search reference and file values"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                {mode !== "Review" && (
                  <select
                    aria-label="Filter settings"
                    value={filter}
                    onChange={(e) => setFilter(e.target.value)}
                  >
                    {[
                      "All checks",
                      "In files",
                      "Review",
                      "In range",
                      "Recognized",
                      "File only",
                      "Reference",
                    ].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                )}
              </div>
              <table aria-label={mode}>
                <thead>
                  <tr>
                    <th>
                      {mode === "Console variables"
                        ? "Console variable"
                        : mode === "Review"
                          ? "Review"
                          : "Setting"}
                    </th>
                    <th>File value</th>
                    <th>{mode === "Console variables" ? "Earlier default" : "Range / type"}</th>
                    <th>Check</th>
                    <th aria-label="Details" />
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const active = chosen?.key === r.key;
                    return (
                      <tr
                        key={r.key}
                        data-id={r.key}
                        className={active ? "dm-selected" : ""}
                        onClick={(e) => {
                          trigger.current = e.currentTarget.querySelector("button");
                          pick(active ? null : r.key);
                        }}
                      >
                        <td>
                          <button aria-expanded={active}>
                            <span className="dusk-mark">
                              <MixerHorizontalIcon />
                            </span>
                            <span>
                              {r.name}
                              <small>{r.group}</small>
                            </span>
                          </button>
                        </td>
                        <td>
                          {r.value == null && r.records.length
                            ? "Check details"
                            : display(r.key, r.value)}
                        </td>
                        <td>
                          {mode === "Console variables"
                            ? display(r.key, r.earlier)
                            : r.rule.includes(",")
                              ? "Options"
                              : range(r.rule)}
                        </td>
                        <td>
                          <span
                            className={
                              "dm-badge " +
                              (r.issues.length
                                ? "gold"
                                : r.check === "In range" || r.check === "Recognized"
                                  ? "play"
                                  : "grace")
                            }
                          >
                            {r.issues.length ? (
                              <ExclamationTriangleIcon />
                            ) : r.check === "In range" || r.check === "Recognized" ? (
                              <CheckCircledIcon />
                            ) : (
                              <ReaderIcon />
                            )}
                            {r.check}
                          </span>
                        </td>
                        <td>
                          <ChevronRightIcon />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className="dm-foot">
                <span aria-live="polite">
                  {rows.length ? rows.length + " shown" : "No matches"}
                </span>
                <span>Reviewed settings only</span>
              </div>
            </div>
            {chosen && <Details item={chosen} close={close} />}
          </div>
        </>
      )}
    </div>
  );
}
