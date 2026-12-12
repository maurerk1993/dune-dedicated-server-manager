import { useEffect, useRef, useState } from "react";
import { DropdownMenu } from "@radix-ui/themes";
import {
  ArrowRightIcon,
  ChevronRightIcon,
  ChevronDownIcon,
  ClockIcon,
  CounterClockwiseClockIcon,
  Cross2Icon,
  ExclamationTriangleIcon,
  ExitIcon,
  MagnifyingGlassIcon,
  PersonIcon,
  PinRightIcon,
  ResumeIcon,
  PauseIcon,
  UpdateIcon,
  ActivityLogIcon,
  LockClosedIcon,
} from "@radix-ui/react-icons";
import { managementApi } from "../../services/management";
import type { PlayerDto, RecentMapDto } from "../../types/management";
import type { RemoteServerStatus } from "../../types/server";
import { copyTextToClipboard } from "../../utils/clipboard";
import { formatDuration, isSnapshotStale } from "../../utils/dashboard";
import { readSamples } from "../../utils/dashboard-history";
import { mapRows } from "../../utils/dashboard-maps";
import {
  activityStats,
  connection,
  connections,
  mapLabel,
  playerActivity,
  serverTime,
} from "../../utils/player-activity";
import type { AdminTabPrefill } from "./AdminTab";
import "../../users.css";

export type UsersTabProps = {
  tunnelId: string;
  serverId: string;
  status?: RemoteServerStatus;
  statusError?: string;
  busy: boolean;
  onSwitchToAdmin: (prefill: AdminTabPrefill) => void;
};

const keyOf = (row: PlayerDto) =>
  row.characterId ? "character:" + row.characterId : "account:" + row.flsId;
const stamp = (at?: number | null) =>
  at && at > 0 && Number.isFinite(new Date(at).getTime())
    ? new Date(at).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";
const lastSeen = (row: PlayerDto) => Date.parse(row.lastSeen.trim().replace(" ", "T") + "Z");
const initials = (row: PlayerDto) =>
  row.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join("")
    .toUpperCase() || "?";

function Badge({ state }: { state: ReturnType<typeof connection> }) {
  const tone =
    state === "Online"
      ? "play"
      : state === "Slot held"
        ? "grace"
        : state === "Logging out"
          ? "gold"
          : "empty";
  return (
    <span className={"dm-badge " + tone}>
      {state === "Slot held" ? (
        <CounterClockwiseClockIcon />
      ) : state === "Logging out" ? (
        <ExitIcon />
      ) : (
        <b className="dm-dot" />
      )}
      {state}
    </span>
  );
}

type Snapshot = { rows: PlayerDto[]; query: string; at: number };
function useRoster({ serverId, tunnelId, status }: UsersTabProps, query: string) {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [auto, setAuto] = useState(true);
  const [revision, refresh] = useState(0);
  const pending = useRef(false);
  const current = useRef(status);
  current.current = status;
  const polling = useRef(auto);
  polling.current = auto;
  useEffect(() => {
    let disposed = false;
    let timer: number;
    const schedule = (delay: number) => {
      clearTimeout(timer);
      timer = window.setTimeout(load, delay);
    };
    async function load() {
      if (disposed || document.hidden) return;
      if (pending.current) {
        schedule(250);
        return;
      }
      pending.current = true;
      setLoading(true);
      try {
        const rows = await managementApi.roster(tunnelId, query);
        if (!disposed) {
          const at = Date.now();
          playerActivity.observe(serverId, rows, current.current, at);
          setSnapshot({ rows, query, at });
          setError(false);
        }
      } catch {
        if (!disposed) setError(true);
      } finally {
        pending.current = false;
        if (!disposed) {
          setLoading(false);
          if (polling.current)
            timer = window.setTimeout(() => {
              if (polling.current) void load();
            }, 5000);
        }
      }
    }
    function visibility() {
      if (document.hidden) clearTimeout(timer);
      else if (polling.current && !pending.current) schedule(0);
    }
    document.addEventListener("visibilitychange", visibility);
    schedule(query ? 300 : 0);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [serverId, tunnelId, query, revision]);
  return {
    snapshot,
    error,
    loading,
    auto,
    refresh: () => refresh((v) => v + 1),
    toggle: () => {
      setAuto(!auto);
      if (!auto) refresh((v) => v + 1);
    },
  };
}

function Stats({
  status,
  serverId,
  now,
}: Pick<UsersTabProps, "status" | "serverId"> & { now: number }) {
  const maps = mapRows(status).filter((m) => m.state !== "Stopped");
  const total = (field: "online" | "queue" | "transit" | "grace") => {
    const numbers = maps.map((m) => m[field]);
    return numbers.length && numbers.every((n) => n != null)
      ? numbers.reduce((sum, n) => sum + n, 0)
      : "—";
  };
  const { peak, busiest } = activityStats(readSamples(serverId), now);
  return (
    <div className="dm-counters" aria-label="Server totals from the last server refresh">
      <div>
        <span>
          <PersonIcon />
          Online
        </span>
        <strong>{total("online")}</strong>
        <small>Connected</small>
      </div>
      <div>
        <span>
          <ClockIcon />
          Queued
        </span>
        <strong>{total("queue")}</strong>
        <small>Waiting</small>
      </div>
      <div>
        <span>
          <ArrowRightIcon />
          In transit
        </span>
        <strong>{total("transit")}</strong>
        <small>Traveling</small>
      </div>
      <div>
        <span>
          <CounterClockwiseClockIcon />
          Reconnect
        </span>
        <strong>{total("grace")}</strong>
        <small>Slots held</small>
      </div>
      <div>
        <span>
          <ActivityLogIcon />
          Peak online
        </span>
        <strong>{peak ?? "—"}</strong>
        <small>
          Sampled · 24h
          {busiest != null && <span className="du-busy">Busiest hour: {stamp(busiest)}</span>}
        </small>
      </div>
    </div>
  );
}

const tabs = ["Overview", "Activity", "Account"] as const;
const commands = [
  ["Grant item…", "AddItemToInventory"],
  ["Award XP…", "AwardXP"],
  ["Teleport…", "TeleportTo"],
  ["Kick player…", "KickPlayer"],
] as const;

function Details({
  row,
  props,
  elapsed,
  disabled,
  close,
}: {
  row: PlayerDto;
  props: UsersTabProps;
  elapsed: number;
  disabled: boolean;
  close: () => void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("Overview");
  const [maps, setMaps] = useState<RecentMapDto[] | null>();
  const pane = useRef<HTMLElement>(null);
  const { characterId, session } = row;
  const available = !!characterId && !!session;
  const { tunnelId, serverId, status, onSwitchToAdmin } = props;
  useEffect(() => {
    pane.current?.focus({ preventScroll: true });
    pane.current?.scrollIntoView({ block: "nearest" });
  }, []);
  useEffect(() => {
    if (!available || !characterId || disabled || maps !== undefined) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void managementApi.recentPlayerMaps(tunnelId, characterId).then(
        (values) => {
          if (!cancelled) setMaps(values);
        },
        () => {
          if (!cancelled) setMaps(null);
        },
      );
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [characterId, available, tunnelId, disabled, maps]);

  const state = connection(row, elapsed);
  const login = session?.loginAt;
  const now = serverTime(row, elapsed);
  const events = playerActivity.recent(serverId, characterId, Date.now()).slice(0, 8);
  const pair = (label: string, value: string | number) => (
    <div className="dm-pair">
      <span>{label}</span>
      <b>{value}</b>
    </div>
  );

  return (
    <aside className="dm-box du-panel" ref={pane} tabIndex={-1} aria-label="Character details">
      <div className="dm-title">
        <div className="dm-flex">
          <span className="dm-kicker">Character details</span>
          <DropdownMenu.Root>
            <DropdownMenu.Trigger disabled={disabled}>
              <button className="du-control" disabled={disabled}>
                Actions <ChevronDownIcon />
              </button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              <DropdownMenu.Item
                disabled={disabled}
                onSelect={() => {
                  if (!disabled) void copyTextToClipboard(row.flsId);
                }}
              >
                Copy FLS ID
              </DropdownMenu.Item>
              {commands.map(([label, commandId]) => (
                <DropdownMenu.Item
                  key={commandId}
                  color={commandId === "KickPlayer" ? "red" : undefined}
                  disabled={disabled}
                  onSelect={() => {
                    if (!disabled) onSwitchToAdmin({ commandId, values: { PlayerId: row.flsId } });
                  }}
                >
                  {label}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <button onClick={close} aria-label="Close character details">
            <Cross2Icon />
          </button>
        </div>
        <div className="du-name">
          <span className="dusk-mark" aria-hidden>
            {initials(row)}
          </span>
          <div>
            <h2>{row.name || "Unnamed character"}</h2>
            <Badge state={state} />
          </div>
        </div>
      </div>
      <div className="dm-menu">
        {tabs.map((t) => (
          <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      <div className="dm-detail">
        {tab === "Overview" && (
          <>
            {state === "Slot held" && (
              <div className="dm-note du-hold">
                <CounterClockwiseClockIcon />
                <div>
                  <b>
                    {disabled
                      ? "Last reported hold"
                      : "Slot held until " + stamp(session?.graceUntil)}
                  </b>
                  <div>Disconnected. The server reserved a place for this character.</div>
                </div>
              </div>
            )}
            {state === "Logging out" && (
              <div className="dm-note">The server hasn’t confirmed a disconnect yet.</div>
            )}
            {pair(
              state === "Online" ? "Current map" : "Last known map",
              mapLabel(row, status) || "—",
            )}
            {pair("Last login", stamp(login))}
            {state === "Online"
              ? pair(
                  "Since login",
                  now && login && login > 0 ? formatDuration((now - login) / 1000) : "—",
                )
              : pair("Last disconnect", state === "Logging out" ? "—" : stamp(lastSeen(row)))}
          </>
        )}
        {tab === "Activity" && (
          <>
            <h4>Session observations</h4>
            {events.length ? (
              <ol className="dm-rail">
                {events.map((e) => (
                  <li key={e.at}>
                    <span>{e.map || e.state}</span>
                    <time>{stamp(e.at)}</time>
                  </li>
                ))}
              </ol>
            ) : (
              <small>No session changes recorded.</small>
            )}
            <div className="dm-tip">
              Only changes seen while Users refreshes. Cleared on exit or after 24 hours, sooner if
              full.
            </div>
          </>
        )}
        {tab === "Account" ? (
          <>
            {pair("FLS ID", row.flsId)}
            {pair("Level", row.level ?? "—")}
            {pair("Partition", row.partitionId ?? "—")}
            {pair("Connection", state)}
            {pair("Last activity", stamp(lastSeen(row)))}
          </>
        ) : (
          <>
            <h4 className="du-recent">Recent map activity</h4>
            {maps?.length ? (
              maps.map((m) => (
                <div className="dm-pair" key={m.map}>
                  <span>
                    <PinRightIcon /> {m.map}
                  </span>
                  <time>{stamp(m.lastActiveAt)}</time>
                </div>
              ))
            ) : (
              <small>
                {!available || disabled || maps === null
                  ? "Map history unavailable."
                  : maps === undefined
                    ? "Checking recent maps…"
                    : "No map activity recorded in the last seven days."}
              </small>
            )}
            {maps?.length ? (
              <div className="dm-tip">
                Last saved activity per map · Past 7 days · Checked on opening
              </div>
            ) : null}
          </>
        )}
      </div>
    </aside>
  );
}

export default function UsersTab(props: UsersTabProps) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("All statuses");
  const [selected, select] = useState<string>();
  const [now, tick] = useState(Date.now);
  const table = useRef<HTMLTableElement>(null);
  const { status, statusError, busy, serverId } = props;
  const { snapshot, error, auto, loading, toggle, refresh } = useRoster(props, query.trim());
  useEffect(() => {
    const timer = window.setInterval(() => tick(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const age = snapshot ? Math.max(0, now - snapshot.at) : 0;
  const serverStale =
    !status ||
    !!statusError ||
    !Number.isFinite(Date.parse(status.collectedAt)) ||
    isSnapshotStale(status, now);
  const stale = error || age > 30000;
  const searching = snapshot?.query !== query.trim();
  const disabled = stale || serverStale || busy || searching;
  const elapsed = Math.min(age, 30000);
  const rows = snapshot?.rows ?? [];
  const visible = rows
    .filter((row) => filter === "All statuses" || filter === connection(row, elapsed))
    .sort(
      (a, b) =>
        connections.indexOf(connection(a, elapsed)) - connections.indexOf(connection(b, elapsed)),
    );
  const chosen = visible.find((row) => keyOf(row) === selected);
  function close() {
    table.current?.querySelector<HTMLButtonElement>("button[aria-expanded=true]")?.focus();
    select(undefined);
  }

  return (
    <div
      className={"dm-main du-main" + (chosen ? " dm-open" : "")}
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.defaultPrevented && chosen) close();
      }}
    >
      <Stats serverId={serverId} status={status} now={now} />
      {(serverStale || stale) && (
        <div role="status" className="dm-alert">
          <ExclamationTriangleIcon />
          {error
            ? "Roster refresh failed."
            : stale
              ? "Roster is out of date."
              : "Server summary is out of date."}
          <span>
            Actions paused.{" "}
            {serverStale ? "Refresh the server above." : "Refresh the roster to continue."}
          </span>
        </div>
      )}
      {rows.length > 0 && !rows[0].session && (
        <div className="dm-note">
          Basic roster · Login times, reconnect slots and saved map activity require Management
          Service 0.17.0 or newer and a compatible game database.
        </div>
      )}
      <div className="dm-grid">
        <div className="dm-box dm-tablebox">
          <div className="dm-rowhead">
            <h2>
              Characters <small>{visible.length}</small>
            </h2>
            <label className="du-search">
              <MagnifyingGlassIcon />
              <input
                type="search"
                placeholder="Search name or FLS ID"
                aria-label="Search name or FLS ID"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  select(undefined);
                }}
              />
            </label>
            <select
              className="du-control"
              value={filter}
              aria-label="Filter character status"
              onChange={(e) => {
                setFilter(e.target.value);
                select(undefined);
              }}
            >
              {["All statuses", ...connections].map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            <button className="du-control" aria-pressed={auto} onClick={toggle}>
              {auto ? <ResumeIcon /> : <PauseIcon />}Auto {auto ? "5s" : "off"}
            </button>
            <button
              className="du-control"
              aria-label="Refresh roster"
              title="Refresh roster"
              onClick={refresh}
              disabled={loading}
            >
              <UpdateIcon />
            </button>
          </div>

          <table ref={table} aria-label="Character roster">
            <thead>
              <tr>
                <th>Character</th>
                <th>Connection</th>
                <th>Current map</th>
                <th>Since login</th>
                <th>Last disconnect</th>
                <th aria-label="Details" />
              </tr>
            </thead>
            <tbody>
              {visible.map((row) => {
                const key = keyOf(row);
                const state = connection(row, elapsed);
                const online = state === "Online";
                const time = serverTime(row, elapsed);
                const login = row.session?.loginAt;
                const open = chosen === row;
                return (
                  <tr
                    key={key}
                    data-id=""
                    className={open ? "dm-selected" : ""}
                    onClick={() => {
                      if (open) close();
                      else select(key);
                    }}
                  >
                    <td>
                      <button aria-expanded={open}>
                        <span aria-hidden className="dusk-mark dm-glyph">
                          {initials(row)}
                        </span>
                        {row.name || "Unnamed character"}
                      </button>
                    </td>
                    <td>
                      <Badge state={state} />
                    </td>
                    <td>{(online && mapLabel(row, status)) || "—"}</td>
                    <td>
                      {online && time && login && login > 0
                        ? formatDuration((time - login) / 1000)
                        : "—"}
                    </td>
                    <td>
                      {state === "Offline" || state === "Slot held" ? stamp(lastSeen(row)) : "—"}
                    </td>
                    <td>{open ? <ChevronDownIcon /> : <ChevronRightIcon />}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {!visible.length && (
            <div className="dm-detail">
              {loading
                ? "Loading characters…"
                : error
                  ? "Roster unavailable."
                  : "No matching characters."}
            </div>
          )}
          <div className="dm-foot">
            <span aria-live="polite">
              {visible.length} of {rows.length}
              {rows.length === 200 ? "+ · Refine your search" : " characters"}
            </span>
            <span>
              <LockClosedIcon />
              Local time · Session notes stay in memory
            </span>
          </div>
        </div>
        {chosen && (
          <Details
            key={keyOf(chosen)}
            row={chosen}
            props={props}
            elapsed={elapsed}
            disabled={disabled}
            close={close}
          />
        )}
      </div>
    </div>
  );
}
