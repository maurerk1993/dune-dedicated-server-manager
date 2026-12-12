import { invoke } from "@tauri-apps/api/core";

import type {
  ClusterDto,
  CommandSpec,
  HealthDto,
  HistoryDto,
  HouseScripGrantDto,
  HouseScripPreviewDto,
  HouseScripReceiptDto,
  ItemCatalogCheckDto,
  ItemCatalogExportDto,
  ItemCatalogStatusDto,
  ItemDto,
  LogDto,
  ManagementConnRequest,
  ManagementInstallRequest,
  ManagementInstallResult,
  ManagementServiceStatus,
  PlayerDto,
  RecentMapDto,
  PlayerLocationDto,
  PlayerSpecializationDto,
  PublishResultDto,
  RunDto,
  JourneyNodeDto,
  ScheduleConfig,
  ScheduleConfigUpdate,
  SkillModuleDto,
  VehicleDto,
  WelcomeGrantDto,
  XpEventTagDto,
} from "../types/management";

export const managementService = {
  install: (req: ManagementInstallRequest) =>
    invoke<ManagementInstallResult>("install_management_service", { request: req }),
  uninstall: (req: ManagementConnRequest) =>
    invoke<void>("uninstall_management_service", { request: req }),
  status: (req: ManagementConnRequest) =>
    invoke<ManagementServiceStatus>("management_service_status", { request: req }),
  bundledVersion: () => invoke<string>("management_service_bundled_version"),
  restart: (req: ManagementConnRequest) =>
    invoke<void>("restart_management_service", { request: req }),
};

export const managementApi = {
  health: (tunnelId: string) => invoke<HealthDto>("ms_health", { tunnelId }),
  listRuns: (tunnelId: string, limit?: number, task?: string) =>
    invoke<RunDto[]>("ms_list_runs", { tunnelId, limit, task }),
  listLogs: (tunnelId: string, limit?: number, runId?: number) =>
    invoke<LogDto[]>("ms_list_logs", { tunnelId, limit, runId }),
  triggerRun: (tunnelId: string, task: string, options?: Record<string, unknown>) =>
    invoke<{ ok: boolean; task: string }>("ms_trigger_run", { tunnelId, task, options }),
  listCommands: (tunnelId: string) =>
    invoke<CommandSpec[]>("ms_list_commands", { tunnelId }),
  searchItems: (tunnelId: string, q: string, limit?: number) =>
    invoke<ItemDto[]>("ms_search_items", { tunnelId, q, limit }),
  itemCatalogStatus: (tunnelId: string) =>
    invoke<ItemCatalogStatusDto>("ms_item_catalog_status", { tunnelId }),
  itemCatalogCheck: (tunnelId: string, sourceUrl?: string) =>
    invoke<ItemCatalogCheckDto>("ms_item_catalog_check", { tunnelId, sourceUrl }),
  itemCatalogApply: (
    tunnelId: string,
    catalog: unknown,
    sourceUrl: string | null,
    sourceVersion: string | null,
    confirmRemovals: boolean,
  ) =>
    invoke<ItemCatalogStatusDto>("ms_item_catalog_apply", {
      tunnelId,
      catalog,
      sourceUrl,
      sourceVersion,
      confirmRemovals,
    }),
  itemCatalogRevert: (tunnelId: string) =>
    invoke<ItemCatalogStatusDto>("ms_item_catalog_revert", { tunnelId }),
  itemCatalogExport: (tunnelId: string) =>
    invoke<ItemCatalogExportDto>("ms_item_catalog_export", { tunnelId }),
  writeItemCatalogExport: (path: string, contents: string) =>
    invoke<void>("write_item_catalog_export", { path, contents }),
  searchVehicles: (tunnelId: string, q: string, limit?: number) =>
    invoke<VehicleDto[]>("ms_search_vehicles", { tunnelId, q, limit }),
  searchSkillModules: (tunnelId: string, q: string, limit?: number) =>
    invoke<SkillModuleDto[]>("ms_search_skill_modules", { tunnelId, q, limit }),
  searchJourneyNodes: (tunnelId: string, q: string, limit?: number) =>
    invoke<JourneyNodeDto[]>("ms_search_journey_nodes", { tunnelId, q, limit }),
  searchXpEventTags: (tunnelId: string, q: string, limit?: number) =>
    invoke<XpEventTagDto[]>("ms_search_xp_event_tags", { tunnelId, q, limit }),
  getConfig: (tunnelId: string) => invoke<ScheduleConfig>("ms_get_config", { tunnelId }),
  setConfig: (tunnelId: string, config: ScheduleConfigUpdate) =>
    invoke<{ ok: boolean }>("ms_set_config", { tunnelId, config }),
  listTimezones: (tunnelId: string) => invoke<string[]>("ms_list_timezones", { tunnelId }),
  searchPlayers: (tunnelId: string, q: string, limit?: number) =>
    invoke<PlayerDto[]>("ms_search_players", { tunnelId, q, limit }),
  roster: (tunnelId: string, q: string) =>
    invoke<PlayerDto[]>("ms_search_players", { tunnelId, q, limit: 200, roster: true }),
  recentPlayerMaps: (tunnelId: string, characterId: string) =>
    invoke<RecentMapDto[]>("ms_player_maps", { tunnelId, characterId }),
  playerLocation: (tunnelId: string, flsId: string) =>
    invoke<PlayerLocationDto>("ms_player_location", { tunnelId, flsId }),
  specialization: (tunnelId: string, flsId: string) =>
    invoke<PlayerSpecializationDto>("ms_specialization", { tunnelId, flsId }),
  houseScrip: (tunnelId: string, characterId: string) =>
    invoke<HouseScripPreviewDto>("ms_house_scrip", { tunnelId, characterId }),
  grantHouseScrip: (tunnelId: string, request: HouseScripGrantDto) =>
    invoke<HouseScripReceiptDto>("ms_grant_house_scrip", { tunnelId, request }),
  setSpecializationLevel: (
    tunnelId: string,
    flsId: string,
    trackType: string,
    level: number,
  ) =>
    invoke<PublishResultDto>("ms_set_specialization_level", {
      tunnelId,
      flsId,
      trackType,
      level,
    }),
  grantQualityItem: (
    tunnelId: string,
    flsId: string,
    itemId: string,
    quantity: number,
    quality: number,
  ) =>
    invoke<PublishResultDto>("ms_grant_quality_item", {
      tunnelId,
      flsId,
      itemId,
      quantity,
      quality,
    }),
  cluster: (tunnelId: string) => invoke<ClusterDto>("ms_cluster", { tunnelId }),
  history: (tunnelId: string, limit?: number) =>
    invoke<HistoryDto[]>("ms_history", { tunnelId, limit }),
  welcomeGrants: (tunnelId: string, limit?: number) =>
    invoke<WelcomeGrantDto[]>("ms_welcome_grants", { tunnelId, limit }),
  retryWelcomeGrant: (
    tunnelId: string,
    playerId: string,
    packageVersion: string,
    accountId: number,
  ) =>
    invoke<{ ok: boolean; removed: number }>("ms_welcome_grant_retry", {
      tunnelId,
      playerId,
      packageVersion,
      accountId,
    }),
  sendWelcomeWhisper: (
    tunnelId: string,
    recipientPlayerId: string,
    sourcePlayerId: string,
    message: string,
  ) =>
    invoke<PublishResultDto>("ms_welcome_whisper", {
      tunnelId,
      recipientPlayerId,
      sourcePlayerId,
      message,
    }),
  publish: (tunnelId: string, command: string, fields: Record<string, unknown>) =>
    invoke<PublishResultDto>("ms_publish", { tunnelId, command, fields }),
};
