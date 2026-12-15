import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { BarChartIcon, Cross2Icon, EnterFullScreenIcon } from "@radix-ui/react-icons";
import { Dialog } from "@radix-ui/themes";
import {
  historyTicks,
  readSamples,
  series,
  type Metric,
  type Reading,
} from "../../utils/dashboard-history";
import { GIB } from "../../utils/dashboard-maps";
import "../../resource-history.css";

const windows = { "1h": 1, "6h": 6, "24h": 24, "7d": 168 };
type Period = keyof typeof windows;
const metrics: Record<Metric, string> = {
  players: "Players",
  cpu: "CPU",
  physical: "Physical RAM",
  reserved: "Reserved RAM",
  disk: "Storage",
};
const local = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

function unit(field: Metric) {
  return field === "players" ? "" : field === "cpu" ? "%" : " GiB";
}
function valueText(value: number, field: Metric) {
  return Number(value.toFixed(field === "cpu" || field === "players" ? 1 : 3)) + unit(field);
}

// Only a few SVG paths, even when the whole week contains thousands of readings.
function traces(
  points: Reading[],
  x: (time: number) => number,
  y: (value: number) => number,
  baseline: number,
  stepped: boolean,
) {
  let line = "",
    area = "",
    dots = "";
  let left = 0;
  points.forEach((point, index) => {
    const px = x(point.time),
      py = y(point.value);
    const end = index === points.length - 1 || points[index + 1].gap;
    if (point.gap) left = px;
    const command = point.gap
      ? "M" + px + " " + py
      : stepped
        ? "H" + px + "V" + py
        : "L" + px + " " + py;
    line += command;
    area += command;
    if (end) area += "V" + baseline + "H" + left + "Z";
    if (point.gap || end) dots += "M" + px + " " + py + "h0.01";
  });
  return { line, area, dots };
}

type ChartProps = {
  field: Metric;
  points: Reading[];
  start: number;
  end: number;
  expanded: boolean;
};
function Chart({ field, points, start, end, expanded }: ChartProps) {
  const box = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 320, height: 150 });
  const [cursor, setCursor] = useState<number | null>(null);
  const fillId = useId();
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width && height) resize({ width, height });
    });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  const { width, height } = size;
  const last = points.length - 1;
  const shown = cursor === null ? last : Math.min(last, cursor);
  const selected = points[shown];
  const geometry = useMemo(() => {
    const values = points.map((p) => p.value);
    const ticks = historyTicks(field, Math.min(...values), Math.max(...values), expanded);
    const lo = ticks[0],
      hi = ticks[ticks.length - 1];
    const labels = ticks.map((n) => n + unit(field));
    const left = 10 + Math.max(...labels.map((s) => s.length)) * (expanded ? 7.5 : 6.8);
    const right = Math.max(left + 1, width - 9);
    const top = 12,
      bottom = height - 32;
    const x = (t: number) =>
      Number((left + ((t - start) / (end - start)) * (right - left)).toFixed(2));
    const y = (v: number) => Number((bottom - ((v - lo) / (hi - lo)) * (bottom - top)).toFixed(2));
    const days = Math.floor((end - start) / 86400000);
    const byDay = days >= 2;
    const intervals = Math.max(
      1,
      Math.min(expanded ? 8 : 4, byDay ? days : 8, Math.floor((right - left) / (byDay ? 83 : 88))),
    );
    const times = Array.from(
      { length: intervals + 1 },
      (_, i) => start + ((end - start) * i) / intervals,
    );
    return {
      ticks,
      labels,
      left,
      right,
      top,
      bottom,
      x,
      y,
      byDay,
      times,
      ...traces(points, x, y, bottom, field === "players"),
    };
  }, [points, start, end, width, height, field, expanded]);
  const { left, right, top, bottom, x, y, ticks, labels, times, byDay } = geometry;
  const cx = x(selected.time),
    cy = y(selected.value);

  function inspect(clientX: number) {
    const px = clientX - box.current!.getBoundingClientRect().left;
    const time = start + ((end - start) * (px - left)) / (right - left);
    let a = 0,
      b = last;
    while (a < b) {
      const mid = Math.floor((a + b) / 2);
      if (points[mid].time < time) a = mid + 1;
      else b = mid;
    }
    const i = a > 0 && time - points[a - 1].time < points[a].time - time ? a - 1 : a;
    // Don't give an empty stretch the appearance of a sampled value.
    setCursor(Math.abs(x(points[i].time) - px) > Math.max(14, (right - left) / 30) ? null : i);
  }

  return (
    <div
      ref={box}
      className="rh-plot"
      role="slider"
      tabIndex={0}
      aria-label={metrics[field] + " history, use arrow keys to inspect readings"}
      aria-valuemin={1}
      aria-valuemax={points.length}
      aria-valuenow={shown + 1}
      aria-valuetext={local.format(selected.time) + ": " + valueText(selected.value, field)}
      onPointerMove={(e) => inspect(e.clientX)}
      onPointerDown={(e) => inspect(e.clientX)}
      onPointerLeave={(e) => {
        if (e.pointerType !== "touch") setCursor(null);
      }}
      onBlur={() => setCursor(null)}
      onKeyDown={(e) => {
        const steps: Record<string, number> = {
          ArrowLeft: shown - 1,
          ArrowRight: shown + 1,
          ArrowUp: shown + 1,
          ArrowDown: shown - 1,
          Home: 0,
          End: last,
          PageUp: shown + 10,
          PageDown: shown - 10,
        };
        if (Object.prototype.hasOwnProperty.call(steps, e.key)) {
          e.preventDefault();
          setCursor(Math.max(0, Math.min(last, steps[e.key])));
        }
      }}
    >
      <svg width="100%" height="100%" aria-hidden="true">
        <defs>
          <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".26" />
            <stop offset="1" stopColor="currentColor" stopOpacity=".025" />
          </linearGradient>
        </defs>
        {ticks.map((v, i) => (
          <g key={v}>
            <line x1={left} x2={right} y1={y(v)} y2={y(v)} className="rh-grid" />
            <text x={left - 9} y={y(v) + 4} textAnchor="end">
              {labels[i]}
            </text>
          </g>
        ))}
        {times.map((t, i) => (
          <g key={i}>
            <line
              x1={x(t)}
              x2={x(t)}
              y1={top}
              y2={bottom}
              className="rh-grid"
              strokeDasharray="3 5"
            />
            <text
              x={x(t)}
              y={height - 7}
              textAnchor={i === 0 ? "start" : i === times.length - 1 ? "end" : "middle"}
            >
              {(byDay ? date : clock).format(t)}
            </text>
          </g>
        ))}

        <path d={geometry.area} fill={"url(#" + fillId + ")"} />
        <path
          d={geometry.line}
          fill="none"
          stroke="currentColor"
          strokeWidth={expanded ? 2.5 : 2}
          strokeLinejoin="round"
        />
        <path
          d={geometry.dots}
          fill="none"
          stroke="currentColor"
          strokeLinecap="round"
          strokeWidth={expanded ? 6 : 4}
        />
        {cursor !== null && (
          <line x1={cx} x2={cx} y1={top} y2={bottom} stroke="currentColor" strokeDasharray="4 3" />
        )}
        <circle
          cx={cx}
          cy={cy}
          r={expanded ? 5 : 4}
          fill="currentColor"
          stroke="var(--color-bg-base)"
          strokeWidth="2"
        />
      </svg>
      {cursor !== null && (
        <div
          className="rh-tip"
          aria-hidden="true"
          style={{
            left: cx,
            top: cy,
            transform:
              "translate(" +
              (cx > width / 2 ? "calc(-100% - 10px)" : "10px") +
              ", " +
              (cy > height / 2 ? "-100%" : "0") +
              ")",
          }}
        >
          <strong>
            {valueText(selected.value, field)}
            {field === "players" ? (selected.value === 1 ? " player" : " players") : ""}
          </strong>
          {local.format(selected.time)}
        </div>
      )}
    </div>
  );
}

export default function ResourceHistory({ id, now }: { id: string; now: number }) {
  const [field, setField] = useState<Metric>("players");
  const [range, setRange] = useState<Period>("1h");
  const [fit, setFit] = useState(false);
  const samples = readSamples(id);
  const end = Math.max(now, Math.min(Date.now(), samples[samples.length - 1]?.time ?? now));
  const start = end - windows[range] * 3600000;
  const points = useMemo(() => {
    const readings = series(samples, field, start, end);
    if (field === "players" || field === "cpu") return readings;
    return readings.map((p) => ({ ...p, value: p.value / GIB }));
  }, [samples, field, start, end]);
  const first = points[0],
    latest = points[points.length - 1];
  const peak = points.reduce((best, p) => (p.value > best.value ? p : best), first);
  const avg = points.length ? points.reduce((sum, p) => sum + p.value, 0) / points.length : 0;
  const canFit = points.length > 1 && latest.time > first.time;
  const periods = Object.keys(windows) as Period[];
  function contents(expanded: boolean) {
    const zoom = expanded && fit && canFit;
    return (
      <>
        <div className="rh-controls">
          <select
            value={field}
            aria-label="History metric"
            onChange={(e) => {
              setField(e.target.value as Metric);
              setFit(false);
            }}
          >
            {Object.entries(metrics).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
          <div className="dusk-ranges" role="group" aria-label="History period">
            {periods.map((r) => (
              <button
                key={r}
                aria-pressed={range === r}
                onClick={() => {
                  setRange(r);
                  setFit(false);
                }}
              >
                {r}
              </button>
            ))}
          </div>
          {expanded && (
            <button
              className="rh-action"
              disabled={!canFit}
              aria-pressed={zoom}
              onClick={() => setFit(!fit)}
            >
              {zoom ? "Full range" : "Fit data"}
            </button>
          )}
        </div>
        {points.length === 0 ? (
          <div className="rh-empty">
            <strong>No readings in this range</strong>
            {field === "reserved"
              ? "Reserved RAM is recorded only when you check capacity."
              : "Try a longer range or refresh the dashboard."}
          </div>
        ) : (
          <>
            <div className="rh-summary">
              <div>
                Latest<strong>{valueText(latest.value, field)}</strong>
                {expanded && <small>{local.format(latest.time)}</small>}
              </div>
              <div>
                Average<strong>{valueText(avg, field)}</strong>
                {expanded && (
                  <small>
                    {points.length.toLocaleString()} {points.length === 1 ? "reading" : "readings"}
                  </small>
                )}
              </div>
              <div>
                Peak<strong>{valueText(peak.value, field)}</strong>
                {expanded && <small>{local.format(peak.time)}</small>}
              </div>
            </div>
            <Chart
              key={field + range + zoom}
              field={field}
              points={points}
              expanded={expanded}
              start={zoom ? first.time : start}
              end={zoom ? latest.time : end}
            />
            <div className="rh-foot">
              {expanded ? (
                <>
                  <span>
                    {local.format(zoom ? first.time : start)} –{" "}
                    {local.format(zoom ? latest.time : end)} · Local time
                  </span>
                  <span>Hover or use ← → for readings</span>
                </>
              ) : (
                <span>Last reading · {local.format(latest.time)}</span>
              )}
              {points.length === 1 ? (
                <span>1 reading</span>
              ) : (
                points.some((p, i) => i > 0 && p.gap) && <span>Gaps in data</span>
              )}
            </div>
          </>
        )}
      </>
    );
  }
  return (
    <Dialog.Root onOpenChange={() => setFit(false)}>
      <section className="dusk-box dusk-tile rh-card">
        <div className="rh-header">
          <h3>
            <BarChartIcon />
            Resource history
          </h3>
          <Dialog.Trigger>
            <button className="rh-action" aria-label="Expand resource history">
              <EnterFullScreenIcon />
              Expand
            </button>
          </Dialog.Trigger>
        </div>
        {contents(false)}
      </section>
      <Dialog.Content className="rh-dialog" maxWidth="1200px">
        <div className="rh-header">
          <Dialog.Title className="rh-title" mb="0">
            <BarChartIcon />
            Resource history
          </Dialog.Title>
          <Dialog.Close>
            <button className="rh-action" aria-label="Close resource history">
              <Cross2Icon />
              Close
            </button>
          </Dialog.Close>
        </div>
        <Dialog.Description size="2">
          {field === "reserved"
            ? "Based on manual capacity checks only."
            : "Based on saved dashboard refreshes."}{" "}
          Gaps indicate missing readings, not zero usage.
        </Dialog.Description>
        {contents(true)}
      </Dialog.Content>
    </Dialog.Root>
  );
}
