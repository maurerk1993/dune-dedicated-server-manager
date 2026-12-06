import { useEffect, useRef, useState } from "react";
import { getRemoteSpiceRadar } from "../../services/tauri";
import type { RemoteServerRecord } from "../../types/server";
import { remoteServerActionRequest } from "../../utils/remote-server";
import {
  acceptRadar, formatFieldBalance, RADAR_POLL_MS, RADAR_ROWS, radarActivitySummary, radarDeadline, radarRemaining, radarSector, singleFlightRadar,
  type RadarReading, type SpicePit, type SpiceRadarSnapshot,
} from "../../utils/spice-radar";
import ActionButton from "../ui/ActionButton";
import RadarStormTimer from "./RadarStormTimer";
import "./spice-radar.css";

const getSnapshot = singleFlightRadar<SpiceRadarSnapshot>();
const clock = (timestamp: number) => new Date(timestamp).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const stateLabels = { active: "Active", inactive: "Inactive", unknown: "Status unknown" };

export default function ServerSpiceRadar({ server }: { server: RemoteServerRecord }) {
  const request = remoteServerActionRequest(server);
  const target = JSON.stringify([server.id, request]);
  return <RadarSession key={target} target={target} request={request} />;
}

function RadarSession({ target, request }: { target: string; request: ReturnType<typeof remoteServerActionRequest> }) {
  // The parent remounts the session whenever any connection parameter changes.
  const connection = useRef(request);
  const refresh = useRef<() => void>(() => {});
  const [reading, setReading] = useState<RadarReading | null>(null);
  const [message, setMessage] = useState("Checking the current rotation…");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let stopped = false;
    let generation = 0;
    let loading = false;
    let last: RadarReading | null = null;
    let poll: number | undefined;
    let expiry: number | undefined;

    const clearReading = (reason: string) => {
      window.clearTimeout(expiry);
      last = null;
      setReading(null);
      setMessage(reason);
    };
    const check = async () => {
      if (stopped || document.hidden || loading) return;
      window.clearTimeout(poll);
      loading = true;
      setBusy(true);
      const current = generation;
      try {
        const snapshot = await getSnapshot(target, () => getRemoteSpiceRadar(connection.current));
        if (stopped || current !== generation || document.hidden) return;
        const now = Date.now();
        last = acceptRadar(last, snapshot, now);
        setReading(last);
        setMessage(snapshot.note ?? "");
        window.clearTimeout(expiry);
        expiry = window.setTimeout(() => clearReading("Last reading expired. Checking the current rotation is required."), radarDeadline(snapshot) - now);
      } catch {
        if (!stopped && current === generation && !document.hidden) {
          clearReading("Status unknown. The radar could not confirm a current reading from the server.");
        }
      } finally {
        if (!stopped && current === generation) {
          loading = false;
          setBusy(false);
          if (!document.hidden) poll = window.setTimeout(check, RADAR_POLL_MS);
        }
      }
    };
    const visibility = () => {
      if (document.hidden) {
        generation++;
        loading = false;
        window.clearTimeout(poll);
        clearReading("Waiting for a current reading.");
        setBusy(false);
      } else {
        void check();
      }
    };
    refresh.current = check;
    void check();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      stopped = true;
      refresh.current = () => {};
      window.clearTimeout(expiry);
      window.clearTimeout(poll);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [target]);

  return (
    <section className="spice-radar" aria-label="Spice Radar">
      <div className="spice-radar-heading">
        <div>
          <div className="dashboard-section-title">Spice Radar</div>
          <h2>Deep Desert</h2>
          <div className="spice-radar-caption">Large ringmouth spice pits · Updates every minute while visible</div>
        </div>
        <ActionButton busy={busy} pendingLabel="Checking radar" onClick={() => refresh.current()}>Refresh radar</ActionButton>
      </div>
      <RadarStormTimer start={reading?.lastStormMs ?? null} sampled={reading?.snapshot.stormLogStatus === "sampled"} />
      <RadarMap key={reading?.snapshot.layoutKey ?? ""} reading={reading} note={message} />
    </section>
  );
}

function SpiceMark({ state }: { state: SpicePit["state"] }) {
  return (
    <svg viewBox="0 0 32 32" className="spice-mark" data-state={state} aria-hidden="true">
      <path className="spice-diamond" d="M16 2 30 16 16 30 2 16Z" />
      {state === "unknown" ? <text x="16" y="21" textAnchor="middle">?</text> : (
        <g className="spice-grains">
          <path d="M11 10.5h10M7.5 14h17" fill="none" strokeWidth="2" />
          <circle cx="13" cy="18.5" r="1.4" /><circle cx="19" cy="18.5" r="1.4" /><circle cx="16" cy="22" r="1.4" />
        </g>
      )}
    </svg>
  );
}

function RadarMap({ reading, note }: { reading: RadarReading | null; note: string }) {
  const [openPit, setOpenPit] = useState<string | null>(null);
  const snapshot = reading?.snapshot;
  const pits = snapshot?.pits ?? [];
  const candidates = snapshot?.offAtlasCandidates ?? [];
  const pit = pits.find(p => p.id === openPit);
  const since = pit && reading?.firstSeen.get(pit.id);
  const remaining = pit && radarRemaining(pit);
  return (
    <>
      <div className="spice-radar-summary" role="status">
        <strong>{radarActivitySummary(pits)}</strong>
        <span>{[snapshot?.layoutLabel, snapshot && `Checked ${clock(Date.parse(snapshot.collectedAt))}`].filter(Boolean).join(" · ")}</span>
      </div>
      {pits.length > 0 && note && <p className="spice-radar-caption" role="status">{note}</p>}
      {candidates.length > 0 && (
        <section className="spice-radar-candidates" aria-labelledby="spice-candidates-title">
          <h3 id="spice-candidates-title">Saved readings outside known pits</h3>
          <p>Not confirmed in-game. A saved balance does not establish the field’s size or whether it is active.</p>
          <ul>
            {candidates.map(candidate => (
              <li key={candidate.id}>
                <strong>{candidate.sectors.length === 1 ? "Possible sector:" : "Possible sectors:"} {candidate.sectors.join(" or ")}</strong>
                <span>{formatFieldBalance(candidate.remainingResourceUnits)} saved field units</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <div className="spice-radar-map" role="group" aria-label="Deep Desert map, columns 1 to 9 west to east, rows I to A north to south"
        onPointerDown={event => { if (!(event.target as Element).closest(".spice-pin")) setOpenPit(null); }}
        onKeyDown={event => { if (event.key === "Escape") setOpenPit(null); }}>
        <div className="spice-columns" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <span key={i}>{i + 1}</span>)}</div>
        <div className="spice-rows" aria-hidden="true">{[...RADAR_ROWS].map(row => <span key={row}>{row}</span>)}</div>
        <div className="spice-field">
          {!pits.length && <div className="spice-unavailable">{note || "The current large-pit layout has not been verified."}</div>}
          {pits.map(p => (
            <button type="button" className="spice-pin" key={p.id} style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }}
              aria-label={`${radarSector(p)}, large spice pit, ${stateLabels[p.state]}`}
              aria-describedby={pit?.id === p.id ? "spice-radar-detail" : undefined}
              onPointerEnter={e => { if (e.pointerType !== "touch") setOpenPit(p.id); }}
              onPointerLeave={e => { if (e.pointerType !== "touch" && document.activeElement !== e.currentTarget) setOpenPit(null); }}
              onFocus={() => setOpenPit(p.id)} onBlur={() => setOpenPit(null)} onClick={() => setOpenPit(p.id)}>
              <SpiceMark state={p.state} />
            </button>
          ))}
          {pit && (
            <div id="spice-radar-detail" role="tooltip" className="spice-tooltip"
              style={{ left: `clamp(0px, calc(${pit.x * 100}% - var(--tip-width) / 2), calc(100% - var(--tip-width)))`,
                ...(pit.y < 0.5 ? { top: `calc(${pit.y * 100}% + 19px)` } : { bottom: `calc(${(1 - pit.y) * 100}% + 19px)` }) }}>
              <strong>{radarSector(pit)} · Large spice pit</strong>
              <span>{stateLabels[pit.state]}</span>
              {pit.state === "unknown" && <span>No current reading confirms whether this pit is active or inactive.</span>}
              {since !== undefined && <span>First seen active at {clock(since)}</span>}
              {remaining && <span>Field units remaining: {remaining}</span>}
            </div>
          )}
        </div>
      </div>
      <div className="spice-radar-legend">
        {(["active", "inactive", "unknown"] as const).map(state => <span key={state}><SpiceMark state={state} />{stateLabels[state]}</span>)}
      </div>
    </>
  );
}
