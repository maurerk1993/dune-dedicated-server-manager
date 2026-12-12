import { useMemo, useState } from "react";
import { ArchiveIcon, BarChartIcon, CalendarIcon, LayersIcon } from "@radix-ui/react-icons";
import { managementApi } from "../../services/management";
import type { RemoteServerStatus } from "../../types/server";
import {
  nextRestart,
  readSamples,
  series,
  rememberSchedule,
  schedules,
  type Sample,
} from "../../utils/dashboard-history";
import { formatDuration } from "../../utils/dashboard";
import { gib, GIB } from "../../utils/dashboard-maps";

const windows = { "1h": 1, "6h": 6, "24h": 24, "7d": 168 };
const fields = {
  cpu: "CPU",
  physical: "Physical RAM",
  reserved: "Reserved RAM",
  disk: "Storage",
  players: "Players",
};
function History({ id, now }: { id: string; now: number }) {
  const [range, setRange] = useState<keyof typeof windows>("1h");
  const [field, setField] = useState<keyof Omit<Sample, "time">>("cpu");
  const start = now - windows[range] * 3600000;
  const points = series(readSamples(id), field, start, now);
  const scale = field === "cpu" ? 100 : Math.max(1, ...points.map((p) => p.value));
  const format = (value: number) =>
    field === "cpu"
      ? Math.round(value) + "%"
      : field === "players"
        ? String(value)
        : gib(value, 1) + " GiB";
  const time = (t: number) =>
    new Date(t).toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  const plot = points.map((p) => ({
    x: ((p.time - start) / (now - start)) * 300,
    y: 48 - (p.value / scale) * 44,
    gap: p.gap,
  }));
  return (
    <section className="dusk-box dusk-tile">
      <h3>
        <BarChartIcon />
        Resource history
      </h3>
      <div className="dusk-ranges">
        {(Object.keys(windows) as (keyof typeof windows)[]).map((k) => (
          <button key={k} aria-pressed={range === k} onClick={() => setRange(k)}>
            {k}
          </button>
        ))}
      </div>
      <select
        aria-label="History metric"
        value={field}
        onChange={(e) => setField(e.target.value as keyof typeof fields)}
      >
        {Object.entries(fields).map(([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ))}
      </select>
      {points.length < 2 ? (
        <span>
          {field === "reserved"
            ? "Requires two capacity checks in this period."
            : "Collecting · two samples needed"}
        </span>
      ) : (
        <>
          <div className="dusk-between">
            <span>Peak {format(Math.max(...points.map((p) => p.value)))}</span>
            <strong>Last {format(points[points.length - 1].value)}</strong>
          </div>
          <svg
            viewBox="0 0 300 52"
            className="dusk-chart"
            role="img"
            aria-label={fields[field] + " over " + range + "; breaks indicate missing readings"}
          >
            <path
              d={plot.map((p) => (p.gap ? "M" : "L") + p.x + " " + p.y).join(" ")}
              stroke="currentColor"
              strokeWidth={2}
              fill="none"
            />
            {plot.map((p, i) =>
              p.gap || plot[i + 1]?.gap || i === plot.length - 1 ? (
                <circle key={i} cx={p.x} cy={p.y} r={2} fill="currentColor" />
              ) : null,
            )}
          </svg>
          <div className="dusk-between">
            <span>{time(start)}</span>
            <span>Now</span>
          </div>
        </>
      )}
    </section>
  );
}
export default function DashboardInsights({
  id,
  status,
  tunnelId,
  now,
  disabled,
}: {
  id: string;
  status?: RemoteServerStatus;
  tunnelId?: string | null;
  now: number;
  disabled: boolean;
}) {
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  const schedule = tunnelId ? schedules.get(id) : undefined;
  const minute = Math.floor(now / 60000);
  const next = useMemo(
    () => (schedule ? nextRestart(schedule, minute * 60000) : null),
    [schedule, minute],
  );
  const h = status?.hostMetrics;
  async function read() {
    if (!tunnelId || reading || disabled) return;
    setReading(true);
    try {
      rememberSchedule(id, await managementApi.getConfig(tunnelId));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setReading(false);
    }
  }
  const outdated = failed || disabled || (schedule && now - schedule.readAt > 3600000);
  return (
    <div className="dusk-tiles">
      <section className="dusk-box dusk-tile">
        <h3>
          <CalendarIcon />
          Next event
        </h3>
        <strong>
          {!tunnelId
            ? "Management unavailable"
            : outdated
              ? "Schedule unavailable"
              : schedule?.restartRequired
                ? "Schedule change pending"
                : schedule?.restartEnabled === false
                  ? "Daily restart off"
                  : next
                    ? "Daily restart · in " + formatDuration((next - now) / 1000)
                    : "Schedule not verified"}
        </strong>
        {next && schedule && !outdated && (
          <span>
            {new Date(next).toLocaleString(undefined, {
              weekday: "short",
              hour: "numeric",
              minute: "2-digit",
              timeZone: schedule.restartTz,
              timeZoneName: "short",
            })}{" "}
            · Scheduled
          </span>
        )}
        {tunnelId && (
          <button className="dusk-link" disabled={reading || disabled} onClick={read}>
            {reading ? "Reading…" : schedule ? "Refresh schedule" : "Read schedule"}
          </button>
        )}
      </section>
      <History id={id} now={now} />
      <section className="dusk-box dusk-tile">
        <h3>
          <ArchiveIcon />
          Dune storage
        </h3>
        <strong>
          {h ? gib(h.diskUsedBytes, 1) + " / " + gib(h.diskTotalBytes, 1) + " GiB" : "Unavailable"}
        </strong>
        {h && (
          <>
            <progress aria-label="Disk usage" max={h.diskTotalBytes} value={h.diskUsedBytes} />
            <span>{((h.diskTotalBytes - h.diskUsedBytes) / GIB).toFixed(1)} GiB unused</span>
          </>
        )}
        <span>Breakdown not reported</span>
      </section>
      <section className="dusk-box dusk-tile">
        <h3>
          <LayersIcon />
          Versions
        </h3>
        <div className="dusk-between">
          Server build <strong>{status?.package.installedBuildId || "Unknown"}</strong>
        </div>
        <div className="dusk-between">
          Latest build <strong>Not checked</strong>
        </div>
        <div className="dusk-between">
          VM kernel <strong>{h?.kernel || "Unknown"}</strong>
        </div>
        <div className="dusk-between">
          Last update <strong>Unverified</strong>
        </div>
      </section>
    </div>
  );
}
