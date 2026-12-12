import { Flex } from "@radix-ui/themes";
import { ActivityLogIcon } from "@radix-ui/react-icons";

import type { Update } from "../../services/updater";
import type { RemoteServerRecord, RemoteServerStatus } from "../../types/server";
import type { ActivePage } from "../../types/ui";
import type { UpdateStatus } from "../../types/update";
import TopNav from "./TopNav";
import UpdateHeaderControl from "./UpdateHeaderControl";

export type HeaderProps = {
  showLogs: boolean;
  toggleLogs: () => void;
  activePage: ActivePage;
  servers: RemoteServerRecord[];
  statuses: Record<string, RemoteServerStatus>;
  statusErrors: Record<string, string>;
  busyMap: Record<string, string>;
  onOpenServersList: () => void;
  onOpenServer: (serverId: string) => void;
  onAddServer: () => void;
  updateStatus: UpdateStatus;
  update: Update | null;
  updateProgress: string | null;
  onCheckUpdate: () => void;
  onOpenUpdate: () => void;
};

export default function Header({
  showLogs,
  toggleLogs,
  activePage,
  servers,
  statuses,
  statusErrors,
  busyMap,
  onOpenServersList,
  onOpenServer,
  onAddServer,
  updateStatus,
  update,
  updateProgress,
  onCheckUpdate,
  onOpenUpdate,
}: HeaderProps) {
  return (
    <Flex asChild align="center" justify="between" px="4" py="1" className="app-header">
      <header>
        <Flex align="center" gap="4">
          <Flex align="center" gap="3">
            <span className="app-glyph" aria-hidden>
              D
            </span>
            <Flex direction="column" gap="0">
              <span className="app-title">Dune Dedicated Server Manager</span>
            </Flex>
          </Flex>
          <TopNav
            activePage={activePage}
            servers={servers}
            statuses={statuses}
            statusErrors={statusErrors}
            busyMap={busyMap}
            onOpenServersList={onOpenServersList}
            onOpenServer={onOpenServer}
            onAddServer={onAddServer}
          />
        </Flex>
        <Flex align="center" gap="3" className="dusk-tools">
          <UpdateHeaderControl
            status={updateStatus}
            update={update}
            progress={updateProgress}
            onCheck={onCheckUpdate}
            onOpenUpdate={onOpenUpdate}
          />
          <button
            className="dusk-log"
            aria-label="Activity log"
            aria-pressed={showLogs}
            onClick={toggleLogs}
          >
            <ActivityLogIcon />
            <span>Activity log</span>
          </button>
        </Flex>
      </header>
    </Flex>
  );
}
