import { useState } from "react";
import type { Capacity, RemoteServerStatus, RemoteServerRecord } from "../types/server";
import { checkCapacity } from "../services/tauri";
import { CAPACITY_TTL, headroom } from "../utils/dashboard-maps";
import { remoteServerActionRequest } from "../utils/remote-server";
import { recordSnapshot } from "../utils/dashboard-history";

const capacityCache = new Map<string, Capacity>();
export function useMapCapacity(
  server: RemoteServerRecord,
  actionableStatus: RemoteServerStatus | undefined,
  now: number,
  busyLabel?: string,
) {
  const [check, setCheck] = useState<Capacity | undefined>(() => capacityCache.get(server.id));
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState(false);
  const fresh =
    check && now - check.checkedAt < CAPACITY_TTL && actionableStatus && !failed ? check : undefined;
  const available = headroom(fresh);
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

  const disabled =
    !!busyLabel || !actionableStatus || checking || (!!check && now - check.checkedAt < 30000);
  return { fresh, available, failed, checking, disabled, measure };
}
