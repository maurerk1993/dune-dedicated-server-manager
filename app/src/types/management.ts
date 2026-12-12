export type ManagementInstallRequest = {
  host: string;
  user: string;
  keyPath?: string;
  port?: number;
  commandAuthToken?: string;
};

export type ManagementConnRequest = {
  host: string;
  user: string;
  keyPath?: string;
  port?: number;
};

export type ManagementInstallResult = {
  installed: boolean;
  started: boolean;
  initSystem: string;
  installedVersion: string | null;
  message: string;
};

export type ManagementServiceStatus = {
  installed: boolean;
  active: boolean;
  initSystem: string;
  installedVersion: string | null;
  bundledVersion: string;
  journalTail: string;
};

export type InstallProgressEvent = {
  step: string;
  status: "pending" | "running" | "ok" | "error";
  message: string | null;
};

export const INSTALL_STEPS: ReadonlyArray<{ id: string; label: string }> = [
  { id: "stop-old", label: "Stop existing service" },
  { id: "prepare-host", label: "Prepare host directories" },
  { id: "upload-binary", label: "Upload binary" },
  { id: "write-token", label: "Write command-auth token" },
  { id: "install-init", label: "Install init unit" },
  { id: "start-service", label: "Start service" },
  { id: "verify", label: "Verify" },
];

export type HealthDto = {
  ok: boolean;
  version: string;
  now: string;
};

export type RunDto = {
  id: number;
  taskId: string;
  trigger: "scheduled" | "manual" | "startup";
  dryRun: boolean;
  status: "running" | "success" | "failed" | "skipped";
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  error: string | null;
};

export type LogDto = {
  id: number;
  createdAt: string;
  level: "info" | "warn" | "error";
  message: string;
  taskId: string | null;
  runId: number | null;
};

export type FieldKind = "string" | "int" | "float" | "bool" | "select" | "text";

export type SelectOption = {
  value: string;
  label: string;
};

export type FieldSpec = {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  default?: unknown;
  helper?: string;
  options?: SelectOption[];
};

export type Category =
  | "items"
  | "movement"
  | "broadcast"
  | "progression"
  | "player"
  | "journey"
  | "exec";

export type CommandSpec = {
  id: string;
  label: string;
  category: Category;
  destructive?: boolean;
  needsPlayer: boolean;
  allowAllPlayers: boolean;
  describe: string;
  fields: FieldSpec[];
};

export type ItemDto = {
  id: string;
  name: string;
  category: string;
  source: string;
  availability?: "referenceOnly";
  aliases?: string[];
  gradeable?: boolean;
  tier?: number | null;
  stackMax?: number | null;
};

export type ItemCatalogSummaryDto = {
  source: string;
  itemCount: number;
  gradeableCount: number;
  stackableCount: number;
  catalogHash: string;
};

export type ItemCatalogMetadataDto = {
  source: string;
  sourceUrl: string | null;
  sourceVersion: string | null;
  sourceHash: string;
  catalogHash: string;
  appliedAt: string;
  itemCount: number;
  gradeableCount: number;
  stackableCount: number;
};

export type ItemCatalogChangeDto = {
  id: string;
  before: ItemDto;
  after: ItemDto;
  fields: string[];
};

export type ItemCatalogDiffDto = {
  current: ItemCatalogSummaryDto;
  candidate: ItemCatalogSummaryDto;
  sourceUrl: string | null;
  sourceVersion: string | null;
  added: ItemDto[];
  removed: ItemDto[];
  changed: ItemCatalogChangeDto[];
  warnings: string[];
  blockingErrors: string[];
};

export type ItemCatalogStatusDto = {
  active: ItemCatalogSummaryDto;
  bundled: ItemCatalogSummaryDto;
  overrideMeta: ItemCatalogMetadataDto | null;
  overrideError: string | null;
};

export type ItemCatalogCheckDto = {
  diff: ItemCatalogDiffDto;
  catalog: unknown;
  sourceUrl: string | null;
  sourceVersion: string | null;
};

export type ItemCatalogExportDto = {
  catalogJson: string;
  suggestedFileName: string;
  summary: ItemCatalogSummaryDto;
};

export type VehicleDto = {
  id: string;
  actor_class: string;
  templates: string[];
};

export type SkillModuleDto = {
  id: string;
  name: string;
  category: string;
  maxLevel: number;
};

export type JourneyNodeDto = {
  id: string;
  label: string;
  card: string;
  category: string;
};

export type XpEventTagDto = {
  id: string;
  family: string;
  constant: string;
};

export type ScheduleConfig = {
  restartHour: number;
  restartMinute: number;
  restartWarningFrequencySecs: number;
  restartWarningDurationSecs: number;
  restartTz: string;
  /** Optional so older service builds read as undefined; treat it as enabled. */
  restartEnabled?: boolean;
  welcomeMessageEnabled: boolean;
  welcomePackageEnabled: boolean;
  welcomePackageVersion: string;
  welcomePackageActionsJson: string;
  /** Backward-compatible alias returned by older service builds. */
  welcomePackageItemsJson: string;
  welcomeWhisperSourcePlayer: string;
  welcomeMessage: string;
  restartRequired: boolean;
};

export type ScheduleConfigUpdate = Partial<{
  restartHour: number;
  restartMinute: number;
  restartWarningFrequencySecs: number;
  restartWarningDurationSecs: number;
  restartTz: string;
  restartEnabled: boolean;
  welcomeMessageEnabled: boolean;
  welcomePackageEnabled: boolean;
  welcomePackageVersion: string;
  welcomePackageActionsJson: string;
  /** Older service builds accept this; newer builds map it to actions. */
  welcomePackageItemsJson: string;
  welcomeWhisperSourcePlayer: string;
  welcomeMessage: string;
}>;

export type PlayerLocationDto = {
  x: number;
  y: number;
  z: number;
  dimensionIndex: number | null;
  partitionId: number | null;
  /// Pawn actor class — e.g. "…BP_DunePlayerCharacter_C". Useful sanity.
  source: string;
};

export type RestartNoticeOptions = {
  leadSecs?: number;
  frequencySecs?: number;
  durationSecs?: number;
  title?: string;
  body?: string;
};

export type PlayerDto = {
  flsId: string;
  name: string;
  online: string;
  lastSeen: string;
  level: number | null;
  partitionId: number | null;
  accountId: number;
  pawnId: number;
  controllerId: number;
  /** Exact DB character key, not an account ID or an IEEE-754 number. */
  characterId?: string;
  session?: {
    sampledAt: number;
    loginAt: number | null;
    graceUntil: number | null;
    map: string | null;
  };
};

export type RecentMapDto = { map: string; lastActiveAt: number };

export type HouseScripPreviewDto = {
  characterId: string;
  controllerId: string | null;
  playerName: string;
  balance: string | null;
  eligible: boolean;
  reason: string | null;
};

export type HouseScripGrantDto = {
  characterId: string;
  controllerId: string;
  expectedBalance: string;
  amount: number;
  confirm: string;
};

export type HouseScripReceiptDto = {
  characterId: string;
  controllerId: string;
  playerName: string;
  previousBalance: string;
  balance: string;
  amount: number;
};

export type AdminPlayerTargetDto = {
  flsId: string;
  name: string;
  online: string;
  accountId: number;
  pawnId: number;
  controllerId: number;
};

export type SpecializationTrackDto = {
  trackType: string;
  xp: number;
  level: number;
  xpMax: number;
  levelMax: number;
};

export type PlayerSpecializationDto = {
  player: AdminPlayerTargetDto;
  tracks: SpecializationTrackDto[];
  keystonesTotal: number;
  keystonesMax: number;
};

export type ClusterDto = {
  namespace: string;
  mqPod: string;
  dbPod: string | null;
  serviceVersion: string;
};

export type HistoryDto = {
  id: number;
  createdAt: string;
  command: string;
  payload: Record<string, unknown>;
  ok: boolean;
  message: string | null;
};

export type WelcomeGrantDto = {
  playerId: string;
  packageVersion: string;
  accountId: number;
  characterName: string | null;
  status: "pending" | "granted" | "failed";
  detectedAt: string;
  updatedAt: string;
  grantedAt: string | null;
  attempts: number;
  lastOnlineStatus: string | null;
  firstOnlineAt: string | null;
  lastError: string | null;
};

export type PublishResultDto = {
  ok: boolean;
  command: string;
  output: string;
  error: string | null;
  inner: Record<string, unknown>;
};
