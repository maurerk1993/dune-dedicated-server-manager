import { useEffect, useState } from "react";
import { formatStormElapsed } from "../../utils/spice-radar";

const localClock = new Intl.DateTimeFormat(undefined, {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
});

export default function RadarStormTimer({ start, sampled }: { start: number | null; sampled: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    // RadarSession clears the reading when hidden and unmounts off-tab.
    if (start === null || document.hidden) return;
    setNow(Date.now());
    const timer = window.setInterval(() => { if (!document.hidden) setNow(Date.now()); }, 1000);
    return () => window.clearInterval(timer);
  }, [start]);

  const elapsed = start === null ? null : formatStormElapsed(start, now);
  return (
    <div className="spice-storm-timer" role="group" aria-label="Last sandstorm started">
      <span>Last sandstorm started</span>
      {elapsed !== null && start !== null ? (
        <>
          <strong role="timer" aria-live="off">{elapsed} ago</strong>
          <time dateTime={new Date(start).toISOString()}>{localClock.format(start)} local</time>
        </>
      ) : <span>{sampled && start === null ? "No start found in the sampled log" : "Storm log unavailable"}</span>}
    </div>
  );
}
