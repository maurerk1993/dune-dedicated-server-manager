import { useState } from "react";
import DashboardLayout from "./DashboardLayout";
import {
  Cross2Icon,
  ExclamationTriangleIcon,
  PersonIcon,
  GlobeIcon,
  CubeIcon,
  StackIcon,
  LayersIcon,
  LightningBoltIcon,
  ArchiveIcon,
  ClockIcon,
  ChevronRightIcon,
} from "@radix-ui/react-icons";

import type { RemoteServerComponent, RemoteServerRecord, RemoteServerStatus } from "../../types/server";
import type {
  CustomTunnelStartRequest,
  ServerTunnelStartRequest,
  ServerTunnelStatus,
} from "../../types/tunnel";
import {
  attentionFingerprint,
  buildAttentionItems,
  cpuTone,
  formatDuration,
  formatPercent,
  formatSnapshotAge,
  isSnapshotStale,
  resourceTone,
  summarizeServices,
  usagePercent,
} from "../../utils/dashboard";
import {
  readDashboardAttentionDismissal,
  writeDashboardAttentionDismissal,
} from "../../services/storage";
import {
  isDirectorReadyPhase,
  phaseTone,
  remoteServerActionRequest,
  remoteServerDefaultUser,
} from "../../utils/remote-server";
import Metric from "../ui/Metric";
import BattlegroupControl from "./BattlegroupControl";
import DashboardMaps from "./DashboardMaps";
import DashboardInsights from "./DashboardInsights";
import { CAPACITY_TTL, fit, gib, headroom, mapRows } from "../../utils/dashboard-maps";
import { checkCapacity } from "../../services/tauri";

import { recordSnapshot } from "../../utils/dashboard-history";
import type { Capacity } from "../../types/server";
import ServerTunnelControls from "./ServerTunnelControls";
import CustomTunnelControls from "./CustomTunnelControls";
import ManagementServiceCard from "../management/ManagementServiceCard";
import type { ManagementStatusState } from "../management/useManagementStatus";
import type { LogRow } from "../../types/log";

import ServerServiceGrid from "./ServerServiceGrid";

const capacityCache = new Map<string, Capacity>();

export type ServerDashboardProps = {
  now?: number;
  onMaps?: () => void;
  tunnelId?: string | null;
  resetTarget?: HTMLElement | null;
  server: RemoteServerRecord;
  status?: RemoteServerStatus;
  statusError?: string;
  components: RemoteServerComponent[];
  busyLabel?: string;
  tunnels: Record<string, ServerTunnelStatus>;
  tunnelBusy: Record<string, boolean>;
  managementStatus: ManagementStatusState;
  onRefreshManagement: () => Promise<void>;
  appendLogRow: (row: LogRow) => void;
  onStartBattlegroup: () => void;
  onStopBattlegroup: () => void;
  onRestartBattlegroup: () => void;
  onStartTunnel: (request: ServerTunnelStartRequest) => void;
  onStartCustomTunnel: (request: CustomTunnelStartRequest, name: string) => void;
  onStopTunnel: (tunnelId: string) => void;
  onOpenTunnel: (tunnel: ServerTunnelStatus) => void;
};

/**
 * Per-server Dashboard sub-tab: status hero metrics, per-map server-stats
 * table, lifecycle action row (start/stop/restart), and tunnel controls.
 */
export default function ServerDashboard({
  resetTarget,
  now = Date.now(),
  onMaps,
  tunnelId,
  server,
  status,
  statusError,
  components,
  busyLabel,
  tunnels,
  tunnelBusy,
  managementStatus,
  onRefreshManagement,
  appendLogRow,
  onStartBattlegroup,
  onStopBattlegroup,
  onRestartBattlegroup,
  onStartTunnel,
  onStartCustomTunnel,
  onStopTunnel,
  onOpenTunnel,
}: ServerDashboardProps) {
  const stale = isSnapshotStale(status);
  const actionableStatus = statusError || stale ? undefined : status;
  const battlegroup = status?.battlegroup;
  const directorReady =
    !!actionableStatus && isDirectorReadyPhase(actionableStatus.battlegroup.directorPhase);
  const metrics = status?.hostMetrics;
  const [selected, select] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [check, setCheck] = useState<Capacity | undefined>(() => capacityCache.get(server.id));
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const fresh =
    check && now - check.checkedAt < CAPACITY_TTL && actionableStatus && !failed ? check : undefined;
  const available = headroom(fresh);
  const maps = mapRows(status, fresh);
  const occupied = maps.filter((m) => !!m.online).length;
  const running = maps.filter((m) => m.state.startsWith("Running") || m.state === "Playing").length;
  const reported = maps.filter((m) => m.state !== "Stopped" || !!m.online);
  const known = reported.filter((m) => m.online != null);
  const players = known.reduce((sum, m) => sum + (m.online ?? 0), 0);
  const blocked = maps.filter((m) => m.urgent);
  async function measure() {
    if (checking || !actionableStatus || busyLabel) return;
    setChecking(true);
    try {
      const result = await checkCapacity(remoteServerActionRequest(server));
      capacityCache.set(server.id, result);
      setCheck(result);
      setFailed(false);
      if (result.reserved != null) recordSnapshot(server.id, actionableStatus, result);
    } catch {
      capacityCache.delete(server.id);
      setFailed(true);
    } finally {
      setChecking(false);
    }
  }
  const services = summarizeServices(components);
  const memoryPercent = metrics ? usagePercent(metrics.memoryUsedBytes, metrics.memoryTotalBytes) : null;
  const diskPercent = metrics ? usagePercent(metrics.diskUsedBytes, metrics.diskTotalBytes) : null;
  const attention = buildAttentionItems(status, components, statusError);
  const target = blocked[0];
  if (actionableStatus) {
    for (const m of [...blocked].reverse()) {
      attention.unshift({
        tone: m.state === "Failed" ? "err" : "warn",
        message:
          m.row.map + (m.state === "Failed" ? " failed to start or run." : " is waiting for memory."),
      });
    }
  }
  const health = services.totalServices
    ? services.healthyServices === services.totalServices
      ? "All ready"
      : "Check services"
    : "Not reported";
  const currentAttentionFingerprint = attentionFingerprint(attention);
  const [dismissedAttentionByServer, setDismissedAttentionByServer] = useState<Record<string, string>>(
    {},
  );
  const dismissedAttentionFingerprint =
    dismissedAttentionByServer[server.id] ?? readDashboardAttentionDismissal(server.id);
  const showAttention =
    attention.length > 0 && dismissedAttentionFingerprint !== currentAttentionFingerprint;
  const snapshotLabel = formatSnapshotAge(status?.collectedAt);

  return (
    <DashboardLayout
      resetTarget={resetTarget}
      sections={{
        overview: (handle) => (
          <section className="dusk-box dusk-stats" aria-label="Server overview">
            {handle}
            <div>
              <span>
                <PersonIcon />
                Players online
              </span>
              <strong>
                {known.length ? players + (known.length < reported.length ? "+" : "") : "—"}
              </strong>
              <small>
                {known.length
                  ? occupied + " occupied map" + (occupied === 1 ? "" : "s")
                  : "Not reported"}
              </small>
            </div>
            <div>
              <span>
                <GlobeIcon />
                Running maps
              </span>
              <strong>{maps.length ? running : "—"}</strong>
              <small className={blocked.length ? "dusk-warning" : ""}>
                {blocked.length
                  ? blocked.length + " blocked"
                  : maps.length
                    ? maps.filter((m) => m.waiting).length + " pending"
                    : "Not reported"}
              </small>
            </div>
            <div>
              <span>
                <CubeIcon />
                Services
              </span>
              <strong>
                {services.totalServices ? (
                  <>
                    {services.healthyServices} <em>/ {services.totalServices}</em>
                  </>
                ) : (
                  "—"
                )}
              </strong>
              <small className={health === "All ready" ? "dusk-ok" : ""}>{health}</small>
            </div>
            <div data-tone={resourceTone(memoryPercent)}>
              <span>
                <StackIcon />
                Physical RAM
              </span>
              <strong>
                {metrics ? (
                  <>
                    {gib(metrics.memoryUsedBytes, 1)} <em>/ {gib(metrics.memoryTotalBytes, 1)} GiB</em>
                  </>
                ) : (
                  "—"
                )}
              </strong>
              <small>
                {metrics?.memoryAvailableBytes != null
                  ? gib(metrics.memoryAvailableBytes, 1) + " GiB available"
                  : "Available unknown"}
              </small>
            </div>
            <div>
              <span>
                <LayersIcon />
                Unreserved
              </span>
              <strong>
                {available == null ? (
                  "—"
                ) : (
                  <>
                    {gib(available)} <em>GiB</em>
                  </>
                )}
              </strong>
              <button
                className="dusk-link"
                disabled={
                  !!busyLabel ||
                  !actionableStatus ||
                  checking ||
                  (!!check && now - check.checkedAt < 30000)
                }
                onClick={measure}
                title="One read-only check of node memory, pod requests and map queues. No automatic polling."
              >
                {checking
                  ? "Checking…"
                  : fresh
                    ? Math.max(0, Math.floor((now - fresh.checkedAt) / 1000)) + "s ago · Recheck"
                    : "Check capacity"}
              </button>
            </div>
            <div data-tone={cpuTone(metrics?.cpuUsagePercent)}>
              <span>
                <LightningBoltIcon />
                CPU
              </span>
              <strong>{formatPercent(metrics?.cpuUsagePercent)}</strong>
              {metrics?.cpuUsagePercent != null ? (
                <progress max={100} value={metrics.cpuUsagePercent} aria-label="CPU usage" />
              ) : (
                <small>Not reported</small>
              )}
            </div>
            <div data-tone={resourceTone(diskPercent)}>
              <span>
                <ArchiveIcon />
                Disk
              </span>
              <strong>{formatPercent(diskPercent)}</strong>
              {diskPercent != null ? (
                <progress max={100} value={diskPercent} aria-label="Storage used" />
              ) : (
                <small>Not reported</small>
              )}
            </div>
            <div>
              <span>
                <ClockIcon />
                Host uptime
              </span>
              <strong>{formatDuration(metrics?.uptimeSeconds)}</strong>
              <small>Server: {battlegroup?.uptime || "—"}</small>
            </div>
          </section>
        ),
        services: (handle) => (
          <section className="dashboard-section">
            <div className="dashboard-section-heading">
              <div>
                <div className="dashboard-section-title">{handle}Battlegroup services</div>
                <div className="dashboard-section-subtitle">
                  The Kubernetes pods that keep this Dune battlegroup running.
                </div>
              </div>
              <span className="dashboard-section-summary">
                {services.totalPods > 0
                  ? `${services.readyPods}/${services.totalPods} ready`
                  : "Awaiting refresh"}
              </span>
            </div>
            <ServerServiceGrid components={components} />
          </section>
        ),
        maps: (handle) => (
          <div className="dusk-stack">
            {showAttention && (
              <section className="dusk-alert" aria-label="Needs attention" data-tone={attention[0].tone}>
                <div className="dusk-alert-line">
                  <ExclamationTriangleIcon aria-hidden />
                  <strong>{attention[0].message}</strong>
                  {target && actionableStatus && (
                    <>
                      <span>
                        {target.queue != null ? target.queue + " queued · " : ""}
                        {target.pod?.memoryBlocked && available != null && target.pod.requestBytes
                          ? fit(target.pod.requestBytes, available)
                          : "Review map details"}
                      </span>
                      <button onClick={() => select(selected === target.key ? null : target.key)}>
                        {selected === target.key ? "Hide details" : "See why"}
                        <ChevronRightIcon />
                      </button>
                    </>
                  )}
                  {attention.length > 1 && (
                    <button aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                      {expanded ? "Less" : "+" + (attention.length - 1) + " more"}
                    </button>
                  )}
                  <button
                    aria-label="Dismiss current attention notices"
                    title="Dismiss until notices change"
                    onClick={() => {
                      writeDashboardAttentionDismissal(server.id, currentAttentionFingerprint);
                      setDismissedAttentionByServer((d) => ({
                        ...d,
                        [server.id]: currentAttentionFingerprint,
                      }));
                    }}
                  >
                    <Cross2Icon />
                  </button>
                </div>
                {expanded && attention.slice(1).map((a) => <p key={a.message}>{a.message}</p>)}
              </section>
            )}
            {(failed || (fresh && available == null)) && (
              <div className="dusk-note" role="status">
                Capacity unavailable. A complete reading from a single ready node is required. Physical
                RAM is not scheduling capacity.
              </div>
            )}
            <DashboardMaps
              maps={maps}
              handle={handle}
              selected={selected}
              select={select}
              capacity={fresh}
              collectedAt={status?.collectedAt}
              stale={!actionableStatus}
              onMaps={onMaps}
            />
            <DashboardInsights
              id={server.id}
              status={status}
              now={now}
              tunnelId={tunnelId}
              disabled={!actionableStatus}
            />
          </div>
        ),
        control: (handle) => (
          <BattlegroupControl
            dragHandle={handle}
            status={status}
            statusError={statusError}
            busyLabel={busyLabel}
            includeRestart
            onStart={onStartBattlegroup}
            onStop={onStopBattlegroup}
            onRestart={onRestartBattlegroup}
          />
        ),
        technical: (handle) => (
          <section className="dashboard-section dashboard-technical-section">
            <div className="dashboard-section-heading">
              <div>
                <div className="dashboard-section-title">{handle}Technical details</div>
                <div className="dashboard-section-subtitle">
                  Deployment identifiers and operator-reported phases.
                </div>
              </div>
              <span className="dashboard-section-summary">{snapshotLabel}</span>
            </div>
            <div className="metric-grid">
              <Metric label="Host" value={server.user + "@" + server.host} />
              <Metric label="Operator version" value={status?.package.operatorVersion ?? ""} />
              <Metric
                label="Swap"
                value={
                  metrics
                    ? gib(metrics.swapUsedBytes) + " / " + gib(metrics.swapTotalBytes) + " GiB"
                    : ""
                }
              />
              <Metric label="Load (1 min)" value={metrics?.loadAverageOne?.toFixed(2) ?? ""} />
              <Metric label="Namespace" value={server.namespace || ""} />
              <Metric label="BattleGroup" value={server.battlegroupName || ""} />
              <Metric
                label="Database"
                value={battlegroup?.databasePhase ?? ""}
                tone={battlegroup ? phaseTone(battlegroup.databasePhase ?? "") : "muted"}
              />
              <Metric
                label="Gateway"
                value={battlegroup?.serverGroupPhase ?? ""}
                tone={battlegroup ? phaseTone(battlegroup.serverGroupPhase) : "muted"}
              />
              <Metric
                label="Director"
                value={battlegroup?.directorPhase ?? ""}
                tone={battlegroup ? phaseTone(battlegroup.directorPhase) : "muted"}
              />
              <Metric label="Battlegroup uptime" value={battlegroup?.uptime ?? ""} />
              <Metric label="Steam build" value={status?.package.installedBuildId ?? ""} />
              <Metric label="Running image" value={status?.package.liveBattlegroupVersion ?? ""} />
            </div>
          </section>
        ),
        management: (handle) => (
          <section className="dashboard-section">
            <div className="dashboard-section-title">{handle}Management service</div>
            <div className="dashboard-section-subtitle">
              Status and maintenance for the optional Dune management daemon.
            </div>
            <ManagementServiceCard
              server={server}
              status={managementStatus}
              onRefresh={onRefreshManagement}
              appendLogRow={appendLogRow}
            />
          </section>
        ),
        connections: (handle) => (
          <section className="dashboard-section">
            <div className="dashboard-section-title">{handle}Connections</div>
            <div className="dashboard-section-subtitle">
              Secure local tunnels to battlegroup tools and custom services.
            </div>
            <ServerTunnelControls
              serverKey={server.id}
              namespace={server.namespace}
              host={server.host}
              serverKind={server.type}
              user={server.user || remoteServerDefaultUser(server.type)}
              keyPath={server.keyPath}
              port={server.port}
              canStartDirectorTunnel={
                !!actionableStatus && !actionableStatus.battlegroup.stop && directorReady
              }
              canStartFileBrowserTunnel={!!actionableStatus && !actionableStatus.battlegroup.stop}
              canStartDatabaseTunnel={!!actionableStatus && !actionableStatus.battlegroup.stop}
              canStartPgHeroTunnel={!!actionableStatus && !actionableStatus.battlegroup.stop}
              tunnels={tunnels}
              tunnelBusy={tunnelBusy}
              onStartTunnel={onStartTunnel}
              onStopTunnel={onStopTunnel}
              onOpenTunnel={onOpenTunnel}
            />
            <CustomTunnelControls
              key={server.id}
              serverKey={server.id}
              host={server.host}
              serverKind={server.type}
              user={server.user || remoteServerDefaultUser(server.type)}
              keyPath={server.keyPath}
              port={server.port}
              tunnels={tunnels}
              tunnelBusy={tunnelBusy}
              onStartCustomTunnel={onStartCustomTunnel}
              onStopTunnel={onStopTunnel}
              onOpenTunnel={onOpenTunnel}
            />
          </section>
        ),
      }}
    />
  );
}
