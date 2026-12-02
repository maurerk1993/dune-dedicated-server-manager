import type { RemoteServerComponent } from "../types/server";

// Mirrors only the explicitly supported map targets in Tauri's
// component_pod_selection. Discovering a map isn't authorization to act on it.
const supportedMapTargets = new Set([
  "map-survival-1", "map-overmap", "map-deepdesert", "map-social-arrakeen", "map-social-harkovillage",
]);

export function supportsPodActions(component: Pick<RemoteServerComponent, "category" | "logKey">) {
  return component.category !== "map" || supportedMapTargets.has(component.logKey);
}

export const mapPodActionNotice = "Status only: per-map logs and restart are not supported for this map.";
