import type { BadgeTone } from "./ui";

export type RemoteServerKind = "ubuntu";

export type RemoteServerPackageStatus = {
  installedBuildId?: string | null;
  battlegroupVersion?: string | null;
  liveBattlegroupVersion?: string | null;
  operatorVersion?: string | null;
};

export type RemoteBattlegroupStatus = {
  stop: boolean;
  phase: string;
  databasePhase?: string;
  /** Gateway phase column from the vendor wrapper. */
  serverGroupPhase: string;
  directorPhase: string;
  uptime?: string;
  serverStats?: RemoteBattlegroupServerStat[];
};

export type RemoteBattlegroupServerStat = {
  map: string;
  rawMap?: string;
  sietch?: string;
  partitionIndex?: number | null;
  dimension?: number | null;
  phase: string;
  ready: string;
  players: string;
  age: string;
  gamePhase?: string;
  runtimeReady?: string;
  simulationFps?: number | null;
  battlegroupLeader?: boolean | null;
  restarts?: number | null;
  serverName?: string;
  gamePort?: number | null;
  igwPort?: number | null;
};

export type RemoteHostMetrics = {
  kernel?: string | null;
  memoryAvailableBytes?: number | null;
  memoryUsedBytes: number;
  memoryTotalBytes: number;
  swapUsedBytes: number;
  swapTotalBytes: number;
  cpuUsagePercent?: number | null;
  loadAverageOne?: number | null;
  diskUsedBytes: number;
  diskTotalBytes: number;
  uptimeSeconds: number;
};

export type RemoteServerStatus = {
  mapFacts?: MapFact[];
  battlegroup: RemoteBattlegroupStatus;
  package: RemoteServerPackageStatus;
  collectedAt: string;
  hostMetrics?: RemoteHostMetrics | null;
};

export type MapFact = {
  reporter?: string | null;
  partition?: number | null;
  map?: string | null;
  label?: string | null;
  phase: string;
  memoryBlocked?: boolean;
  assigned?: boolean;
  inTransit?: number | null;
  inGracePeriod?: number | null;
  mode?: "Always running" | "On demand" | "Disabled" | null;
  memoryBytes?: number | null;
  limitBytes?: number | null;
  scheduledAt?: string | null;
  readyAt?: string | null;
  issue?: string | null;
  exitReason?: string | null;
  exitAt?: string | null;
  exitCode?: number | null;
  requestBytes?: number | null;
  createdAt?: string | null;
  startedAt?: string | null;
  restarts?: number | null;
  actual?: number | null;
  queued?: number | null;
};

export type Capacity = {
  allocatable: number | null;
  reserved: number | null;
  demand: Record<string, [number | null, number | null]>;
  checkedAt: number;
};

export type RemoteServerComponent = {
  name: string;
  logKey: string;
  category: "system" | "map";
  componentKind: "pod-group" | "operator-resource";
  state: string;
  tone: BadgeTone;
  summary: string;
  details: string[];
  readyPods?: number | null;
  totalPods?: number | null;
  restartCount: number;
  cpuMillicores?: number | null;
  memoryBytes?: number | null;
};

export type RemoteServerRecord = {
  type: RemoteServerKind;
  id: string;
  name: string;
  host: string;
  user: string;
  keyPath: string;
  port?: number;
  namespace: string;
  battlegroupName: string;
  worldUniqueName: string;
  phase: string;
};
