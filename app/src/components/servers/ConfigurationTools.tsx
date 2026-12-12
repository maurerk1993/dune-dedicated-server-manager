import { useState } from "react";
import type { RemoteServerRecord, RemoteServerStatus } from "../../types/server";
import { useMapCapacity } from "../../hooks/useMapCapacity";
import {
  library,
  overlaps,
  sourceNames,
  type Finding,
  display,
  range,
} from "../../utils/configuration";
import { compare, type Revision } from "../../utils/configuration-history";
import { estimate, scenarios, budget } from "../../utils/configuration-planning";
import { gib, GIB, mapRows } from "../../utils/dashboard-maps";

function option(r: Revision) {
  return new Date(r.checked).toLocaleString() + " · " + (r.build || "Unknown build");
}
function values(key: string, rows?: string[]) {
  if (!rows) return "—";
  const shown = rows.slice(0, 4).map((v) => {
    const val = v.replace(/^!/, "");
    return (
      (val === "?" ? "Unrecognized" : display(key, val)) +
      (v.startsWith("!") ? " (unexpected section)" : "")
    );
  });
  return shown.join(", ") + (rows.length > 4 ? " +" + (rows.length - 4) : "");
}
export function ConfigHistory({ rows, clear }: { rows: Revision[] | null; clear: () => void }) {
  const [start, from] = useState<number>();
  const [end, to] = useState<number>();
  const [confirm, setConfirm] = useState(false);
  if (!rows)
    return <p className="cfg-notice">Local history unavailable. Settings checks still work.</p>;
  const after = rows.find((r) => r.checked === end) ?? rows[0];
  const earlier = rows.filter((r) => r.checked < after.checked);
  const before = earlier.find((r) => r.checked === start) ?? earlier[0];
  const changes = before ? compare(before, after, overlaps) : [];
  return (
    <div className="dm-box cfg-tool">
      <div className="dm-flex">
        <h2>Configuration history</h2>
        {rows.length > 0 &&
          (confirm ? (
            <>
              <button
                className="cfg-btn"
                onClick={() => {
                  clear();
                  setConfirm(false);
                }}
              >
                Clear this server’s local history
              </button>
              <button onClick={() => setConfirm(false)}>Cancel</button>
            </>
          ) : (
            <button className="cfg-btn" onClick={() => setConfirm(true)}>
              Clear history…
            </button>
          ))}
      </div>
      <p>
        Stored on this desktop · {rows.length} of 20 revisions · 30 days · 256 KiB shared across
        servers. Identical checks refresh the latest time.
      </p>
      {after && (
        <div className="cfg-fields">
          <label>
            Earlier check
            <select
              value={before?.checked ?? ""}
              disabled={!before}
              onChange={(e) => from(+e.target.value)}
            >
              {!before && <option value="">No earlier reading</option>}
              {earlier.map((r) => (
                <option key={r.checked} value={r.checked}>
                  {option(r)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Later check
            <select
              value={after.checked}
              onChange={(e) => {
                to(+e.target.value);
                from(undefined);
              }}
            >
              {rows.slice(0, Math.max(1, rows.length - 1)).map((r) => (
                <option key={r.checked} value={r.checked}>
                  {option(r)}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
      {!before ? (
        <div className="cfg-notice">
          Use Check settings{" "}
          {after
            ? "after a configuration or build change to compare it with your baseline."
            : "to capture a baseline."}
        </div>
      ) : (
        <>
          <div className="cfg-notice">
            {before.build && after.build && before.build !== after.build ? "Build changed · " : ""}
            {changes.length} {changes.length === 1 ? "difference" : "differences"} in reviewed file
            entries. Added or removed means seen in one check only, not a change in confirmed game
            support.
          </div>
          <table aria-label="Changes between checks">
            <thead>
              <tr>
                <th>Setting / source</th>
                <th>Change</th>
                <th>Before</th>
                <th>After</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((c) => (
                <tr key={c.key + c.source}>
                  <td>
                    {library[c.key].name}
                    <small>{sourceNames[c.source]}</small>
                    {c.possible && (
                      <small className="gold">
                        Possible replacement: {library[c.possible].name} · unverified
                      </small>
                    )}
                  </td>
                  <td>{c.kind}</td>
                  <td>{values(c.key, c.from)}</td>
                  <td>{values(c.key, c.to)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}

const format = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 4 });
export function MultiplierPlanner({ items }: { items: Finding[] }) {
  const [index, select] = useState(0);
  const scenario = scenarios[index];
  const [base, setBase] = useState("100");
  const [factor, setFactor] = useState("1");
  const [other, setOther] = useState("1");
  const extra = "extra" in scenario ? scenario.extra : null;
  const result = estimate(scenario, base, factor, other);
  const rule = library[scenario.key].rule;
  const value = (key: string) => items.find((i) => i.key === key)?.value;
  const outside =
    rule.includes(":") && (+factor < +rule.split(":")[0] || +factor > +rule.split(":")[1]);
  function reset() {
    setBase(scenario.unit === "minutes" ? "60" : "100");
    setFactor("1");
    setOther("1");
  }
  return (
    <div className="dm-box cfg-tool">
      <div className="dm-flex">
        <h2>Multiplier calculator</h2>
        <button className="cfg-btn" onClick={reset}>
          Reset example
        </button>
      </div>
      <p>
        Local estimates only. Start with an example or enter your own numbers. Nothing here changes
        the server.
      </p>
      <div className="cfg-fields">
        <label>
          Scenario
          <select
            value={index}
            onChange={(e) => {
              const i = Number(e.target.value);
              select(i);
              setBase(scenarios[i].unit === "minutes" ? "60" : "100");
              setFactor("1");
              setOther("1");
            }}
          >
            {scenarios.map((s, i) => (
              <option key={s.name} value={i}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Base {scenario.unit}
          <input
            type="number"
            min={0}
            step="any"
            value={base}
            onChange={(e) => setBase(e.target.value)}
          />
        </label>
        <label>
          {library[scenario.key].name} ×
          <input
            type="number"
            min="0"
            step="any"
            value={factor}
            onChange={(e) => setFactor(e.target.value)}
          />
        </label>
        {extra && (
          <label>
            {library[extra].name} ×
            <input
              type="number"
              min="0"
              step="any"
              value={other}
              onChange={(e) => setOther(e.target.value)}
            />
          </label>
        )}
      </div>
      <div className="cfg-result" aria-live="polite">
        {result ? (
          <>
            <div>
              <small>{extra ? "First factor alone" : "Estimated result"}</small>
              <strong>
                {format(result.first)} {scenario.unit}
              </strong>
            </div>
            {extra && (
              <div>
                <small>If both multiply · unverified</small>
                <strong>
                  {format(result.combined)} {scenario.unit}
                </strong>
              </div>
            )}
          </>
        ) : (
          "Use a positive base and nonnegative factors up to 1,000,000. Respawn factors must be at least 0.1."
        )}
      </div>
      {outside && (
        <p className="gold">
          Outside the reference range of {range(rule)}. The game may apply a limit or ignore this
          value.
        </p>
      )}
      <p>
        {library[scenario.key].help}{" "}
        {scenario.mode === "divide"
          ? "Example: base time ÷ factor."
          : scenario.mode === "delay"
            ? "Example: base time × factor."
            : "Example: base amount × factor."}{" "}
        Actual formulas, stacking and rounding are unverified.
      </p>
      {[scenario.key, ...(extra ? [extra] : [])].map((key) => (
        <div className="dm-pair" key={key}>
          <code>{key}</code>
          <span>File: {value(key) ?? "—"}</span>
        </div>
      ))}
    </div>
  );
}

export function MemoryPlanner({
  server,
  status,
  busyLabel,
  now,
}: {
  server: RemoteServerRecord;
  status?: RemoteServerStatus;
  busyLabel?: string;
  now: number;
}) {
  const capacity = useMapCapacity(server, status, now, busyLabel);
  const [selected, setSelected] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const maps = mapRows(status).filter(
    (m) =>
      !m.pod?.assigned &&
      (m.state === "Stopped" || m.state === "Pending" || m.state === "Waiting for memory"),
  );
  const lines = selected.map((key) => {
    const match = maps.filter((m) => m.key === key);
    return {
      name: match[0]?.row.map || "Unavailable",
      bytes: match.length === 1 ? (match[0].pod?.requestBytes ?? null) : null,
    };
  });
  if (custom !== "")
    lines.push({
      name: "Additional request",
      bytes: /^(?:\d+\.?\d*|\.\d+)$/.test(custom) && +custom > 0 ? Math.ceil(+custom * GIB) : null,
    });
  const room =
    capacity.fresh?.allocatable != null && capacity.fresh.reserved != null
      ? capacity.fresh.allocatable - capacity.fresh.reserved
      : null;
  const result = budget(lines, room);
  const left = result?.remaining;
  return (
    <div className="dm-box cfg-tool">
      <div className="dm-flex">
        <h2>Map memory planner</h2>
        <button className="cfg-btn" disabled={capacity.disabled} onClick={capacity.measure}>
          {capacity.checking ? "Checking…" : "Check capacity"}
        </button>
        <button
          className="cfg-btn"
          onClick={() => {
            setSelected([]);
            setCustom("");
          }}
        >
          Clear plan
        </button>
      </div>
      <p>
        Simulate additional requests, not physical RAM use. Already assigned maps are included in
        reservations. This never starts maps or changes allocations.
      </p>
      <div className="cfg-result" aria-live="polite">
        <div>
          <small>Unreserved</small>
          <strong>{room == null ? "Unknown" : gib(room) + " GiB"}</strong>
        </div>
        <div>
          <small>Additional requests</small>
          <strong>
            {result ? gib(result.requested) + " GiB" : lines.length ? "Unknown" : "—"}
          </strong>
        </div>
        <div>
          <small>By memory only</small>
          <strong className={left != null && left < 0 ? "gold" : ""}>
            {left == null
              ? "Unknown"
              : (Math.abs(left) > 0 && Math.abs(left) < GIB / 100 ? "<0.01" : gib(Math.abs(left))) +
                " GiB " +
                (left < 0 ? "short" : "left")}
          </strong>
        </div>
      </div>
      <p>
        {room != null
          ? "Capacity checked " +
            new Date(capacity.fresh!.checkedAt).toLocaleTimeString() +
            " · expires after two minutes. Scheduling is not guaranteed."
          : capacity.failed || capacity.fresh
            ? "Incomplete reading. A single ready node is required."
            : "Check capacity manually for a current estimate."}
      </p>
      {lines.length > 0 && !result && (
        <p className="gold">
          Missing or invalid request. Clear unavailable selections before estimating.
        </p>
      )}
      <div className="cfg-fields">
        <label>
          Additional custom request (GiB)
          <input
            inputMode="decimal"
            placeholder="Optional"
            value={custom}
            onChange={(e) => setCustom(e.target.value)}
          />
        </label>
      </div>
      <h4>Stopped and waiting maps</h4>
      {!maps.length && <small>No unassigned maps reported.</small>}
      {maps.map((m, i) => (
        <label key={m.key + i} className="dm-pair cfg-map">
          <span>
            <input
              type="checkbox"
              checked={selected.includes(m.key)}
              disabled={!m.pod?.requestBytes && !selected.includes(m.key)}
              onChange={(e) =>
                setSelected(
                  e.target.checked ? [...selected, m.key] : selected.filter((k) => k !== m.key),
                )
              }
            />{" "}
            {m.row.map}
          </span>
          <b>{m.pod?.requestBytes ? gib(m.pod.requestBytes) + " GiB" : "Unknown request"}</b>
        </label>
      ))}
    </div>
  );
}
