import { useState, type ReactNode } from "react";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  CounterClockwiseClockIcon,
  Cross2Icon,
  LayersIcon,
  GlobeIcon,
  SunIcon,
  CubeIcon,
  RowsIcon,
  ArrowDownIcon,
  ArrowUpIcon,
} from "@radix-ui/react-icons";
import {
  fit,
  gib,
  headroom,
  sortMaps,
  type DashboardMap,
  type SortKey,
} from "../../utils/dashboard-maps";
import { formatDuration } from "../../utils/dashboard";
import { formatMapPhase } from "../../utils/map-status";
import type { Capacity } from "../../types/server";

export function MapMark({ name }: { name: string }) {
  const Icon = /desert/i.test(name)
    ? SunIcon
    : /overmap/i.test(name)
      ? GlobeIcon
      : /polar/i.test(name)
        ? ClockIcon
        : /pit/i.test(name)
          ? LayersIcon
          : /arrakeen|harko/i.test(name)
            ? CubeIcon
            : RowsIcon;
  return (
    <span className="dusk-mark">
      <Icon aria-hidden />
    </span>
  );
}

function MapDetails({
  map: m,
  capacity,
  collectedAt,
  onClose,
  onMaps,
}: {
  map: DashboardMap;
  capacity?: Capacity;
  collectedAt?: string;
  onClose: () => void;
  onMaps?: () => void;
}) {
  const room = headroom(capacity);
  const podAge = (Date.parse(collectedAt ?? "") - Date.parse(m.pod?.createdAt ?? "")) / 1000;
  const request = m.pod?.requestBytes;
  const estimate = fit(request, room);
  return (
    <aside className="dusk-box dusk-inspector" aria-label="Map details">
      <header>
        <span>Map details</span>
        <button aria-label="Close map details" onClick={onClose}>
          <Cross2Icon />
        </button>
      </header>
      <div>
        <h3>{m.row.map}</h3>
        <strong className={m.urgent ? "dusk-warning" : ""}>{m.state}</strong>
      </div>
      {m.pod?.memoryBlocked && (
        <p>
          The scheduler reported insufficient memory for this map. A queue is separate from players
          already online.
        </p>
      )}
      <dl>
        <dt>Online / queued</dt>
        <dd>
          {m.online ?? "—"} / {m.queue ?? "—"}
        </dd>
        <dt>Map request</dt>
        <dd>{request ? gib(request) + " GiB" : "Not reported"}</dd>
        {room !== null && capacity && (
          <>
            <dt>Node allocatable</dt>
            <dd>{gib(capacity.allocatable!)} GiB</dd>
            <dt>Already reserved</dt>
            <dd>{gib(capacity.reserved!)} GiB</dd>
            <dt>Unreserved</dt>
            <dd>{gib(room)} GiB</dd>
          </>
        )}
      </dl>
      {(m.waiting || m.state === "Stopped") && !m.pod?.assigned && (
        <div className="dusk-inset">
          {request && room != null ? (
            <>
              <div className="dusk-fill">
                <i style={{ width: Math.min(100, (100 * room) / request) + "%" }} />
              </div>
              <strong>{estimate}</strong>
              <p>Memory only. Other scheduling constraints can still prevent startup.</p>
            </>
          ) : !request ? (
            "No confirmed map memory request. Capacity is unknown."
          ) : (
            "Check capacity for a memory estimate. Available physical RAM may already be reserved."
          )}
        </div>
      )}
      <dl>
        <dt>Process uptime</dt>
        <dd>{m.waiting ? "—" : formatDuration(m.seconds)}</dd>
        <dt>Pod age</dt>
        <dd>{formatDuration(podAge)}</dd>
        <dt>Restarts</dt>
        <dd>{m.restarts ?? "—"}</dd>
        <dt>Game phase</dt>
        <dd>{formatMapPhase(m.row.gamePhase) || "—"}</dd>
        <dt>Operator</dt>
        <dd>{formatMapPhase(m.row.phase) || "—"}</dd>
        <dt>Map ID</dt>
        <dd>{m.row.rawMap || "—"}</dd>
      </dl>
      {onMaps && (
        <button className="dusk-link" onClick={onMaps}>
          Open Maps <ChevronRightIcon />
        </button>
      )}
    </aside>
  );
}

type Props = {
  maps: DashboardMap[];
  handle: ReactNode;
  selected: string | null;
  select: (id: string | null) => void;
  capacity?: Capacity;
  collectedAt?: string;
  onMaps?: () => void;
  stale: boolean;
};
export default function DashboardMaps({
  maps,
  handle,
  selected,
  select,
  capacity,
  collectedAt,
  onMaps,
  stale,
}: Props) {
  const [all, setAll] = useState(false);
  const [sort, setSort] = useState<SortKey>("priority");
  const [desc, setDesc] = useState(false);
  const active = maps.filter((m) => m.state !== "Stopped");
  const rows = sortMaps(all ? maps : active, sort, desc);
  const current = rows.find((m) => m.key === selected);
  const heading = (key: SortKey, label: string, cls = "") => (
    <th
      scope="col"
      className={cls}
      aria-sort={sort === key ? (desc ? "descending" : "ascending") : undefined}
    >
      <button
        onClick={() => {
          setSort(key);
          setDesc(sort === key && !desc);
        }}
      >
        {label}
        {sort === key && (desc ? <ArrowDownIcon /> : <ArrowUpIcon />)}
      </button>
    </th>
  );
  const reset = () => {
    setSort("priority");
    setDesc(false);
  };
  const close = () => {
    select(null);
    document.querySelector<HTMLButtonElement>(".dusk-table button[aria-expanded=true]")?.focus();
  };
  return (
    <div className={"dusk-main" + (current ? " with-inspector" : "")}>
      <section className="dusk-box dusk-maps">
        <div className="dusk-maphead">
          <h2>{handle}Maps and players</h2>
          <div className="dusk-choice">
            <button aria-pressed={!all} onClick={() => setAll(false)}>
              Active + waiting <small>{active.length}</small>
            </button>
            <button aria-pressed={all} onClick={() => setAll(true)}>
              All <small>{maps.length}</small>
            </button>
          </div>
          <button className="dusk-sort" onClick={reset} aria-label="Sort by priority">
            <RowsIcon />
            <span>{sort === "priority" ? "Priority" : "Reset sort"}</span>
          </button>
        </div>
        <table className="dusk-table" aria-label={stale ? "Last known map status" : "Map status"}>
          <thead>
            <tr>
              {heading("map", "Map / instance")}
              {heading("status", "Status")}
              {heading("online", "Online", "numeric")}
              {heading("queue", rows.some((m) => m.sampledQueue) ? "Queue*" : "Queue", "numeric queued")}
              {heading("time", "Time", "elapsed")}
              {heading("request", "RAM request", "numeric ram")}
              <th aria-label="Details" />
            </tr>
          </thead>
          <tbody>
            {rows.map((m) => {
              const name = m.row.map.replace(/\s+#\d+$/, "");
              const instance = m.row.partitionIndex;
              const request = m.pod?.requestBytes;
              const expanded = m.key === selected;
              const toggle = () => select(expanded ? null : m.key);
              return (
                <tr key={m.key} data-urgent={m.urgent} data-selected={expanded} onClick={toggle}>
                  <td>
                    <button
                      className="dusk-name"
                      aria-expanded={expanded}
                      onClick={(e) => {
                        e.stopPropagation();
                        toggle();
                      }}
                    >
                      <MapMark name={name} />
                      <span>
                        {instance == null ? m.row.map : name}
                        {instance != null && <small> #{instance}</small>}
                      </span>
                    </button>
                  </td>
                  <td>
                    <span className="dusk-phase" data-state={m.state}>
                      {m.waiting ? <ClockIcon /> : <i />}
                      {m.state}
                    </span>
                    {m.state === "Stopped" && (
                      <small className="dusk-extra">{fit(request, headroom(capacity))}</small>
                    )}
                    {m.queue != null && m.queue > 0 && (
                      <small className="dusk-narrow">{m.queue} queued</small>
                    )}
                  </td>
                  <td className="numeric" data-occupied={!!m.online}>
                    {m.online ?? "—"}
                  </td>
                  <td className="numeric queued" data-waiting={!!m.queue}>
                    {m.queue ?? "—"}
                  </td>
                  <td className="elapsed">
                    {m.seconds == null ? (
                      "—"
                    ) : (
                      <>
                        {formatDuration(m.seconds)} <small>{m.waiting ? "waiting" : "uptime"}</small>
                      </>
                    )}
                    {!!m.restarts && <CounterClockwiseClockIcon aria-label="Process restarted" />}
                  </td>
                  <td className="numeric ram">{request ? gib(request) + " GiB" : "—"}</td>
                  <td>{expanded ? <ChevronDownIcon /> : <ChevronRightIcon />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {!rows.length && (
          <div className="dashboard-empty">
            {maps.length ? "All reported maps are idle." : "No map information has been reported yet."}
          </div>
        )}
        <footer>
          {maps.length > active.length && (
            <button className="dusk-link" onClick={() => setAll(!all)}>
              <ChevronDownIcon />
              {all ? "Hide on-demand maps" : "Show " + (maps.length - active.length) + " on-demand maps"}
            </button>
          )}
          {rows.some((m) => m.sampledQueue) && <span>* At last capacity check</span>}
          {rows.some((m) => !!m.restarts) && (
            <span>
              <CounterClockwiseClockIcon /> Process restarted
            </span>
          )}
          {!rows.some((m) => m.queue != null) && <span>— Not reported</span>}
          {onMaps && (
            <button className="dusk-link" onClick={onMaps}>
              Open Maps <ChevronRightIcon />
            </button>
          )}
        </footer>
      </section>
      {current && (
        <MapDetails
          map={current}
          capacity={capacity}
          collectedAt={collectedAt}
          onClose={close}
          onMaps={onMaps}
        />
      )}
    </div>
  );
}
