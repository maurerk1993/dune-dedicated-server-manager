import React from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import ServerSpiceRadar from "../src/components/servers/ServerSpiceRadar";
import type { RemoteServerRecord } from "../src/types/server";
import "../src/styles.css";

declare global { interface Window { mode: string; reads: number; closeRadar: () => void; } }
window.mode = "fresh";
window.reads = 0;
const sampleStorm = new Date(Date.now() - (18 * 60 + 42) * 1000).toISOString();
mockIPC(async cmd => {
  if (cmd !== "remote_spice_radar") throw Error("Unexpected command");
  window.reads++;
  if (window.mode === "offline") throw Error("Simulated outage");
  const at = Date.now(), mode = window.mode;
  const pits = mode === "rotate"
    ? [{ id: "sample-next", x: .98, y: .03, state: "unknown" }, { id: "sample-other", x: .01, y: .90, state: "inactive" }]
    : [{ id: "sample-1", x: .5, y: .4, state: "active", activityKey: "sample-event" },
       { id: "sample-2", x: .03, y: .96, state: "inactive" }];
  return { layoutKey: mode === "rotate" ? "sample-next" : "sample-cycle", layoutLabel: "Sample",
    collectedAt: new Date(at).toISOString(), validUntil: new Date(at + (mode === "expire" ? 3000 : 86400000)).toISOString(),
    stormLogStatus: mode === "no-log" ? "unavailable" : mode === "legacy" ? undefined : "sampled",
    lastStormStartedAt: mode === "rotate" || mode === "no-storm" ? null : mode === "malformed" ? "invalid" : sampleStorm,
    offAtlasCandidates: mode === "rotate" || mode === "expire" ? [
      { id: "example-a", sectors: ["D3", "G7"], remainingResourceUnits: "9007199254740993" },
      { id: "example-b", sectors: ["B3"], remainingResourceUnits: "240000" },
    ] : mode === "malformed" ? [{ id: "bad", sectors: ["G10"], remainingResourceUnits: true }] : undefined,
    note: mode === "rotate" ? "Sample: one site has no reliable activity reading." : null, pits };
});
const fixture: RemoteServerRecord = { type: "ubuntu", id: "sample", name: "Sample", host: "example.invalid", user: "",
  keyPath: "", namespace: "", battlegroupName: "", worldUniqueName: "", phase: "" };
const root = createRoot(document.getElementById("root")!);
window.closeRadar = () => root.render(null);
root.render(<React.StrictMode><ServerSpiceRadar server={fixture} /></React.StrictMode>);
