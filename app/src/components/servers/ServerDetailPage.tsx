import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Box, Flex, Tabs, Text, DropdownMenu } from "@radix-ui/themes";
import {
  DashboardIcon,
  HeartIcon,
  ReaderIcon,
  GlobeIcon,
  CubeIcon,
  PersonIcon,
  GearIcon,
  ArchiveIcon,
  CalendarIcon,
  UpdateIcon,
  MixerHorizontalIcon,
  ChevronDownIcon,
  ClockIcon,
} from "@radix-ui/react-icons";
import { formatSnapshotAge } from "../../utils/dashboard";

import type { RemoteServerComponent, RemoteServerRecord, RemoteServerStatus } from "../../types/server";
import type { LogRow } from "../../types/log";
import type {
  CustomTunnelStartRequest,
  ServerTunnelStartRequest,
  ServerTunnelStatus,
} from "../../types/tunnel";
import type { ServerAutoRefreshInterval, ServerSubPage } from "../../types/ui";
import { isManagementSubPage } from "../../types/ui";
import { resolveServerStatus } from "../../utils/remote-server";
import ActionButton from "../ui/ActionButton";
import StatusPill from "../ui/StatusPill";
import ServerAutoRefreshControl from "./ServerAutoRefreshControl";
import ServerDashboard from "./ServerDashboard";
import ServerMaps from "./ServerMaps";
import ServerConfiguration from "./ServerConfiguration";
import ServerHealth from "./ServerHealth";
import ServerLogs from "./ServerLogs";
import ServerPods from "./ServerPods";
import AdminTab, { type AdminTabPrefill } from "../management/AdminTab";
import AutomatedTasksTab from "../management/AutomatedTasksTab";
import UsersTab from "../management/UsersTab";
import WelcomePackageTab from "../management/WelcomePackageTab";
import { isManagementReady, useManagementStatus } from "../management/useManagementStatus";
import { useManagementTunnel } from "../management/useManagementTunnel";

export type ServerDetailPageProps = {
  server: RemoteServerRecord;
  sub: ServerSubPage;
  onSubChange: (sub: ServerSubPage) => void;
  status?: RemoteServerStatus;
  statusError?: string;
  busyLabel?: string;
  components: RemoteServerComponent[];
  componentLogs: Record<string, string>;
  componentLogBusy: Record<string, boolean>;
  componentRestartBusy: Record<string, boolean>;
  tunnels: Record<string, ServerTunnelStatus>;
  tunnelBusy: Record<string, boolean>;
  autoRefreshEnabled: boolean;
  autoRefreshIntervalSeconds: ServerAutoRefreshInterval;
  onRefresh: () => void;
  onToggleAutoRefresh: () => void;
  onAutoRefreshIntervalChange: (intervalSeconds: ServerAutoRefreshInterval) => void;
  onRemove: () => void;
  onStartBattlegroup: () => void;
  onStopBattlegroup: () => void;
  onRestartBattlegroup: () => void;
  onStartTunnel: (request: ServerTunnelStartRequest) => void;
  onStartCustomTunnel: (request: CustomTunnelStartRequest, name: string) => void;
  onStopTunnel: (tunnelId: string) => void;
  onOpenTunnel: (tunnel: ServerTunnelStatus) => void;
  onRefreshComponentLog: (component: RemoteServerComponent) => void;
  onRestartComponent: (component: RemoteServerComponent) => void;
  appendLogRow: (row: LogRow) => void;
};

export default function ServerDetailPage(props: ServerDetailPageProps) {
  const {
    server,
    sub,
    onSubChange,
    status,
    statusError,
    busyLabel,
    components,
    componentLogs,
    componentLogBusy,
    componentRestartBusy,
    tunnels,
    tunnelBusy,
    autoRefreshEnabled,
    autoRefreshIntervalSeconds,
    onRefresh,
    onToggleAutoRefresh,
    onAutoRefreshIntervalChange,
    onRemove,
    onStartBattlegroup,
    onStopBattlegroup,
    onRestartBattlegroup,
    onStartTunnel,
    onStartCustomTunnel,
    onStopTunnel,
    onOpenTunnel,
    onRefreshComponentLog,
    onRestartComponent,
    appendLogRow,
  } = props;
  const busy = !!busyLabel;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 10000);
    return () => window.clearInterval(timer);
  }, []);
  const resolved = resolveServerStatus(statusError, status, busy, server);

  const management = useManagementStatus(server, appendLogRow);
  const managementReady = isManagementReady(management.state);
  const tunnelState = useManagementTunnel(server, managementReady);
  const tunnelId = tunnelState.kind === "ready" ? tunnelState.tunnelId : null;
  const [adminPrefill, setAdminPrefill] = useState<AdminTabPrefill>(null);
  const [layoutResetTarget, setLayoutResetTarget] = useState<HTMLDivElement | null>(null);

  const goToAdmin = useCallback(
    (prefill: AdminTabPrefill) => {
      setAdminPrefill(prefill);
      onSubChange("admin");
    },
    [onSubChange],
  );

  // If management goes away (uninstalled / unreachable) while a management
  // sub-page is active, bounce the user back to the dashboard.
  useEffect(() => {
    if (!managementReady && isManagementSubPage(sub)) {
      onSubChange("dashboard");
    }
  }, [managementReady, sub, onSubChange]);

  return (
    <Box className="pane page-pane dusk-page">
      <Flex direction="column" height="100%" minHeight="0">
        <div className="server-detail-hero" data-tone={resolved.tone}>
          <Flex direction="column" gap="1" minWidth="0">
            <Flex align="center" gap="3" wrap="wrap">
              <span className="server-name">{server.name}</span>
              <StatusPill label={resolved.label} tone={resolved.tone} pulse={resolved.pulse} />
              {busyLabel ? <span className="app-title-sub">{busyLabel}</span> : null}
            </Flex>
            <span className="server-host" title={status?.collectedAt}>
              <ClockIcon /> {statusError && status ? "Last success · " : ""}
              {formatSnapshotAge(status?.collectedAt, now)}
            </span>
          </Flex>
          <Flex align="center" gap="2">
            <ActionButton onClick={onRefresh} busy={busy} pendingLabel="Refreshing">
              <UpdateIcon /> Refresh
            </ActionButton>
            <ServerAutoRefreshControl
              enabled={autoRefreshEnabled}
              intervalSeconds={autoRefreshIntervalSeconds}
              onToggle={onToggleAutoRefresh}
              onIntervalChange={onAutoRefreshIntervalChange}
            />
            <DropdownMenu.Root>
              <DropdownMenu.Trigger>
                <button className="action-btn dusk-controls" aria-label="Server controls">
                  <MixerHorizontalIcon />
                  <span>Server controls</span>
                  <ChevronDownIcon />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {sub === "dashboard" &&
                  (
                    [
                      ["control", "Battlegroup control"],
                      ["management", "Management service"],
                      ["connections", "Connections"],
                      ["technical", "Technical details"],
                    ] as const
                  ).map(([id, label]) => (
                    <DropdownMenu.Item
                      key={id}
                      onSelect={() => {
                        const target = document.querySelector<HTMLElement>(
                          '[data-dashboard-section="' + id + '"]',
                        );
                        target?.scrollIntoView({ block: "center" });
                        target
                          ?.querySelector<HTMLButtonElement>(".dashboard-drag-handle")
                          ?.focus({ preventScroll: true });
                      }}
                    >
                      {label}
                    </DropdownMenu.Item>
                  ))}
                <DropdownMenu.Item color="red" disabled={busy} onSelect={onRemove}>
                  Forget server…
                </DropdownMenu.Item>
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          </Flex>
        </div>

        <Tabs.Root
          className="server-detail-tabs"
          value={sub}
          onValueChange={(value) => onSubChange(value as ServerSubPage)}
        >
          <div className="server-detail-tab-bar">
            <Tabs.List size="2" color="amber">
              <Tabs.Trigger value="dashboard">
                <DashboardIcon />
                Dashboard
              </Tabs.Trigger>
              <Tabs.Trigger value="maps">
                <GlobeIcon />
                Maps
              </Tabs.Trigger>
              <Tabs.Trigger value="pods">
                <CubeIcon />
                Pods
              </Tabs.Trigger>
              {managementReady ? (
                <>
                  <Tabs.Trigger value="users">
                    <PersonIcon />
                    Users
                  </Tabs.Trigger>
                  <Tabs.Trigger value="admin">
                    <GearIcon />
                    Admin
                  </Tabs.Trigger>
                  <Tabs.Trigger value="welcome">
                    <ArchiveIcon />
                    Welcome Package
                  </Tabs.Trigger>
                  <Tabs.Trigger value="tasks">
                    <CalendarIcon />
                    Automated tasks
                  </Tabs.Trigger>
                </>
              ) : null}
              <Tabs.Trigger value="configuration">
                <MixerHorizontalIcon />
                Configuration
              </Tabs.Trigger>
              <Tabs.Trigger value="health">
                <HeartIcon />
                Health
              </Tabs.Trigger>
              <Tabs.Trigger value="logs">
                <ReaderIcon />
                Logs
              </Tabs.Trigger>
            </Tabs.List>
            <div ref={setLayoutResetTarget} className="dashboard-reset-slot" />
          </div>

          <Tabs.Content value="dashboard" className="server-detail-tab-content">
            <ServerDashboard
              key={server.id}
              now={now}
              tunnelId={tunnelId}
              onMaps={() => onSubChange("maps")}
              resetTarget={layoutResetTarget}
              server={server}
              status={status}
              statusError={statusError}
              components={components}
              busyLabel={busyLabel}
              tunnels={tunnels}
              tunnelBusy={tunnelBusy}
              managementStatus={management.state}
              onRefreshManagement={management.refresh}
              appendLogRow={appendLogRow}
              onStartBattlegroup={onStartBattlegroup}
              onStopBattlegroup={onStopBattlegroup}
              onRestartBattlegroup={onRestartBattlegroup}
              onStartTunnel={onStartTunnel}
              onStartCustomTunnel={onStartCustomTunnel}
              onStopTunnel={onStopTunnel}
              onOpenTunnel={onOpenTunnel}
            />
          </Tabs.Content>
          <Tabs.Content value="maps" className="server-detail-tab-content">
            <ServerMaps
              key={server.id}
              server={server}
              now={now}
              status={status}
              statusError={statusError}
              busyLabel={busyLabel}
              onStartBattlegroup={onStartBattlegroup}
              onStopBattlegroup={onStopBattlegroup}
            />
          </Tabs.Content>
          <Tabs.Content value="configuration" className="server-detail-tab-content">
            <ServerConfiguration key={server.id} server={server} status={status}
              statusError={statusError} busyLabel={busyLabel} now={now} />
          </Tabs.Content>
          <Tabs.Content value="health" className="server-detail-tab-content">
            <ServerHealth key={server.id} server={server} now={now} busy={busy} />
          </Tabs.Content>
          <Tabs.Content value="logs" className="server-detail-tab-content">
            {sub === "logs" && <ServerLogs key={server.id} server={server} busy={busy} />}
          </Tabs.Content>
          <Tabs.Content value="pods" className="server-detail-tab-content">
            <ServerPods
              serverKey={server.id}
              components={status ? components : []}
              logs={componentLogs}
              logBusy={componentLogBusy}
              restartBusy={componentRestartBusy}
              onRefreshLog={onRefreshComponentLog}
              onRestart={onRestartComponent}
            />
          </Tabs.Content>
          {managementReady ? (
            <>
              <Tabs.Content value="users" className="server-detail-tab-content">
                <ManagementContent tunnelState={tunnelState} tunnelId={tunnelId}>
                  {(id) => (
                    <UsersTab key={JSON.stringify([server.id, id])} tunnelId={id}
                      serverId={server.id} status={status} statusError={statusError}
                      busy={busy} onSwitchToAdmin={goToAdmin} />
                  )}
                </ManagementContent>
              </Tabs.Content>
              <Tabs.Content value="admin" className="server-detail-tab-content">
                <ManagementContent tunnelState={tunnelState} tunnelId={tunnelId}>
                  {(id) => (
                    <AdminTab
                      tunnelId={id}
                      prefill={adminPrefill}
                      onPrefillConsumed={() => setAdminPrefill(null)}
                    />
                  )}
                </ManagementContent>
              </Tabs.Content>
              <Tabs.Content value="tasks" className="server-detail-tab-content">
                <ManagementContent tunnelState={tunnelState} tunnelId={tunnelId}>
                  {(id) => (
                    <AutomatedTasksTab
                      tunnelId={id}
                      server={server}
                      onAfterRestart={management.refresh}
                    />
                  )}
                </ManagementContent>
              </Tabs.Content>
              <Tabs.Content value="welcome" className="server-detail-tab-content">
                <ManagementContent tunnelState={tunnelState} tunnelId={tunnelId}>
                  {(id) => (
                    <WelcomePackageTab
                      tunnelId={id}
                      server={server}
                      onAfterRestart={management.refresh}
                    />
                  )}
                </ManagementContent>
              </Tabs.Content>
            </>
          ) : null}
        </Tabs.Root>
      </Flex>
    </Box>
  );
}

function ManagementContent({
  tunnelState,
  tunnelId,
  children,
}: {
  tunnelState: ReturnType<typeof useManagementTunnel>;
  tunnelId: string | null;
  children: (tunnelId: string) => ReactNode;
}) {
  if (tunnelState.kind === "error") {
    return (
      <Box p="4">
        <Text color="red">Could not open tunnel: {tunnelState.message}</Text>
      </Box>
    );
  }
  if (!tunnelId || tunnelState.kind !== "ready") {
    return (
      <Box p="4">
        <Text color="gray">Opening tunnel to management service…</Text>
      </Box>
    );
  }
  return <>{children(tunnelId)}</>;
}
