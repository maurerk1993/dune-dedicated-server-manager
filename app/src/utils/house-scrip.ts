import type { HouseScripGrantDto, HouseScripPreviewDto, HouseScripReceiptDto } from "../types/management";

export const HOUSE_SCRIP_LIMIT = 1_000_000;
export const HOUSE_SCRIP_PREVIEW_MS = 60_000;
export const HOUSE_SCRIP_CONFIRM = "GRANT HOUSE SCRIP";
const MAX_I64 = 9_223_372_036_854_775_807n;

export function exactWalletInteger(value: unknown): value is string {
  return typeof value === "string" && /^(0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= MAX_I64;
}

export function exactCharacterId(value: unknown): value is string {
  return exactWalletInteger(value) && value !== "0";
}

export function houseScripAmount(value: string): number | null {
  if (!/^[1-9][0-9]{0,6}$/.test(value)) return null;
  const amount = Number(value);
  return amount <= HOUSE_SCRIP_LIMIT ? amount : null;
}

type Preview = { data: HouseScripPreviewDto; readStartedAt: number };

export function makeHouseScripGrant(
  preview: Preview | null,
  characterId: string,
  amountText: string,
  confirm: string,
  now: number,
): HouseScripGrantDto | null {
  const amount = houseScripAmount(amountText);
  if (!preview || amount === null || confirm !== HOUSE_SCRIP_CONFIRM) return null;
  const { data, readStartedAt } = preview;
  const age = now - readStartedAt;
  if (!Number.isFinite(age) || age < 0 || age >= HOUSE_SCRIP_PREVIEW_MS || data.eligible !== true ||
      !exactCharacterId(characterId) || data.characterId !== characterId || !exactCharacterId(data.controllerId) ||
      !exactWalletInteger(data.balance) || BigInt(data.balance) + BigInt(amount) > MAX_I64) return null;
  return { characterId, controllerId: data.controllerId, expectedBalance: data.balance, amount, confirm };
}

export function isHouseScripReceipt(receipt: HouseScripReceiptDto | null, request: HouseScripGrantDto) {
  return receipt !== null &&
    typeof receipt.playerName === "string" && receipt.playerName.trim() !== "" &&
    receipt.characterId === request.characterId &&
    receipt.controllerId === request.controllerId &&
    receipt.amount === request.amount &&
    receipt.previousBalance === request.expectedBalance &&
    exactWalletInteger(receipt.balance) &&
    BigInt(receipt.balance) === BigInt(request.expectedBalance) + BigInt(request.amount);
}
