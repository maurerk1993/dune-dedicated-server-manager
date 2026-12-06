import { useCallback, useEffect, useId, useRef, useState } from "react";
import { AlertDialog, Badge, Box, Button, Flex, Text, TextField } from "@radix-ui/themes";
import { managementApi } from "../../services/management";
import type { HouseScripPreviewDto, HouseScripReceiptDto, PlayerDto } from "../../types/management";
import {
  exactCharacterId,
  exactWalletInteger,
  HOUSE_SCRIP_CONFIRM,
  HOUSE_SCRIP_LIMIT,
  HOUSE_SCRIP_PREVIEW_MS,
  houseScripAmount,
  isHouseScripReceipt,
  makeHouseScripGrant,
} from "../../utils/house-scrip";
import Combobox from "./Combobox";

type ExactPlayer = PlayerDto & { characterId: string };
type Preview = { data: HouseScripPreviewDto; readStartedAt: number };

function balanceLabel(value: string | null) {
  return exactWalletInteger(value) ? BigInt(value).toLocaleString() : "Unavailable";
}

function responseMessage(error: unknown): string | null {
  // Tauri wraps an HTTP error as status and JSON. Never display a raw tunnel
  // error or echoed URL (which can contain the private character ID).
  const message = String(error);
  const start = message.indexOf("{");
  if (start !== -1) {
    try {
      const obj: unknown = JSON.parse(message.slice(start));
      if (typeof obj === "object" && obj !== null && "error" in obj && typeof obj.error === "string") {
        return obj.error.slice(0, 350);
      }
    } catch {
      // An unexpected response is not evidence of successful delivery.
    }
  }
  return null;
}

export default function HouseScripPanel({
  tunnelId,
  onHistoryRefresh,
}: {
  tunnelId: string;
  onHistoryRefresh: () => Promise<void>;
}) {
  const amountId = useId();
  const confirmId = useId();
  const [player, setPlayer] = useState<ExactPlayer | null>(null);
  const [amount, setAmount] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loading, setLoading] = useState(false);
  const [granting, setGranting] = useState(false);
  const [review, setReview] = useState<{ preview: Preview; amount: string } | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [receipt, setReceipt] = useState<HouseScripReceiptDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const readSequence = useRef(0);
  const searchSequence = useRef(0);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const refreshButton = useRef<HTMLButtonElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      readSequence.current += 1;
    };
  }, []);

  const loadOptions = useCallback(async (query: string): Promise<ExactPlayer[]> => {
    const sequence = ++searchSequence.current;
    try {
      const results = await managementApi.searchPlayers(tunnelId, query, 30);
      const counts = new Map<string, number>();
      const exact = results.filter((entry): entry is ExactPlayer => exactCharacterId(entry.characterId));
      for (const { characterId } of exact) {
        counts.set(characterId, (counts.get(characterId) ?? 0) + 1);
      }
      if (mounted.current && sequence === searchSequence.current) {
        setSearchError(
          results.length > 0 && exact.length === 0
            ? "The service did not return exact character IDs. Update the management service before granting."
            : null,
        );
      }
      return exact.filter(({ characterId }) => counts.get(characterId) === 1);
    } catch {
      if (mounted.current && sequence === searchSequence.current) {
        setSearchError("Could not search characters. Check the management service connection.");
      }
      return [];
    }
  }, [tunnelId]);

  const readBalance = useCallback(async (target: ExactPlayer | null) => {
    const sequence = ++readSequence.current;
    setPreview(null);
    setReview(null);
    setConfirmation("");
    setError(null);
    setLoading(target !== null);
    if (!target) return;

    const readStartedAt = performance.now();
    try {
      const data = await managementApi.houseScrip(tunnelId, target.characterId);
      if (sequence !== readSequence.current) return;
      if (!data || data.characterId !== target.characterId || typeof data.eligible !== "boolean" ||
          typeof data.playerName !== "string" || !data.playerName.trim() ||
          (data.eligible && (!exactCharacterId(data.controllerId) || !exactWalletInteger(data.balance)))) {
        setError("The service could not verify this character and wallet. No grant is available.");
        return;
      }
      setPreview({ data, readStartedAt });
    } catch (err) {
      if (sequence === readSequence.current) {
        setError(responseMessage(err) ?? "Could not check House Scrip. Refresh the balance before granting.");
      }
    } finally {
      if (sequence === readSequence.current) setLoading(false);
    }
  }, [tunnelId]);

  useEffect(() => {
    if (!preview) return;
    const delay = Math.max(0, preview.readStartedAt + HOUSE_SCRIP_PREVIEW_MS - performance.now());
    const timer = window.setTimeout(() => {
      setPreview(null);
      if (!inFlight.current) {
        setReview(null);
        setConfirmation("");
        setError("The balance check expired. Refresh before granting.");
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [preview]);

  function choosePlayer(_characterId: string, target?: ExactPlayer) {
    if (inFlight.current) return;
    setPlayer(target ?? null);
    setReceipt(null);
    setAmount("");
    void readBalance(target ?? null);
  }

  function openReview() {
    if (inFlight.current || !preview || !player ||
        !makeHouseScripGrant(preview, player.characterId, amount, HOUSE_SCRIP_CONFIRM, performance.now())) return;
    setConfirmation("");
    setReview({ preview, amount });
  }

  async function grant() {
    if (inFlight.current || !review || review.preview !== preview || !player) return;
    const request = makeHouseScripGrant(
      review.preview, player.characterId, review.amount, confirmation, performance.now(),
    );
    if (!request) return;

    inFlight.current = true;
    setGranting(true);
    setError(null);
    setReceipt(null);
    try {
      const next = await managementApi.grantHouseScrip(tunnelId, request);
      if (!isHouseScripReceipt(next, request)) throw new Error("The returned balance could not be verified.");
      if (mounted.current) {
        setReceipt(next);
        setAmount("");
      }
    } catch (err) {
      if (mounted.current) {
        const detail = responseMessage(err);
        setError(
          (detail ? `${detail} ` : "") +
          "No grant was confirmed. Refresh and check the balance before trying again; the app did not retry.",
        );
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) {
        setGranting(false);
        setReview(null);
        setConfirmation("");
        setPreview(null);
        void onHistoryRefresh().catch(() => {});
      }
    }
  }

  const canReview = !!player && !granting && !loading && !!makeHouseScripGrant(
    preview, player.characterId, amount, HOUSE_SCRIP_CONFIRM, performance.now(),
  );

  return (
    <Flex mt="3" direction="column" gap="3">
      <Text size="2" color="gray">
        House Scrip is the Landsraad wallet currency. Grants add to one character’s balance and require the character to be fully offline.
      </Text>
      <Box>
        <Text size="2" weight="medium">Character</Text>
        <Box mt="1">
          <Combobox
            value={player?.characterId ?? ""}
            onChange={choosePlayer}
            loadOptions={loadOptions}
            getOptionValue={(entry) => entry.characterId}
            triggerLabelOverride={(id) => player?.characterId === id ? (player.name || `Character #${id}`) : null}
            renderOption={(entry) => (
              <Flex gap="2" justify="between" align="center">
                <Box>
                  <Text size="2">{entry.name || "(unnamed character)"}</Text>
                  <Text size="1" color="gray" as="div">Character #{entry.characterId}</Text>
                </Box>
                <Badge color={entry.online?.toLowerCase() === "offline" ? "gray" : "amber"}>
                  {entry.online || "Status unknown"}
                </Badge>
              </Flex>
            )}
            placeholder="Pick a character…"
            searchPlaceholder="Search characters…"
            disabled={granting}
          />
        </Box>
        {searchError ? <Text size="1" color="red" role="status">{searchError}</Text> : null}
      </Box>
      {player ? (
        <Flex gap="2" align="center" wrap="wrap">
          <Button ref={refreshButton} size="1" variant="soft" disabled={loading || granting} onClick={() => void readBalance(player)}>
            {loading ? "Checking…" : "Refresh balance"}
          </Button>
          {preview ? (
            <Text size="2" role="status">
              Current balance: <strong>{balanceLabel(preview.data.balance)}</strong>
            </Text>
          ) : null}
        </Flex>
      ) : null}
      {preview && !preview.data.eligible ? (
        <Text size="2" color="amber" role="status">
          {preview.data.reason ?? "This character cannot receive a grant right now."}
        </Text>
      ) : null}
      <Box>
        <Text size="2" weight="medium" as="label" htmlFor={amountId}>House Scrip amount</Text>
        <TextField.Root
          mt="1"
          id={amountId}
          inputMode="numeric"
          maxLength={7}
          placeholder="Enter a whole amount"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          disabled={granting || preview?.data.eligible !== true}
        />
        <Text size="1" color={amount !== "" && houseScripAmount(amount) === null ? "red" : "gray"}>
          Enter a whole number from 1 to {HOUSE_SCRIP_LIMIT.toLocaleString()}.
        </Text>
      </Box>
      {player && preview?.data.eligible && exactWalletInteger(preview.data.balance) &&
        houseScripAmount(amount) !== null && !canReview && !granting && !loading ? (
        <Text size="1" color="amber" role="status">This grant exceeds the supported balance or needs a fresh check.</Text>
      ) : null}
      <Box>
        <Button ref={reviewButton} onClick={openReview} disabled={!canReview}>Review grant</Button>
      </Box>
      {error ? <Text size="2" color="red" role="alert">{error}</Text> : null}
      {receipt ? (
        <Text size="2" color="green" role="status">
          Granted {receipt.amount.toLocaleString()} House Scrip to {receipt.playerName}.
          {" "}Verified balance: {balanceLabel(receipt.balance)}.
        </Text>
      ) : null}
      <AlertDialog.Root
        open={review !== null}
        onOpenChange={(open) => {
          if (!open && !inFlight.current) {
            setReview(null);
            setConfirmation("");
          }
        }}
      >
        <AlertDialog.Content
          maxWidth="450px"
          onEscapeKeyDown={(event) => { if (inFlight.current) event.preventDefault(); }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const button = reviewButton.current;
            (button && !button.disabled ? button : refreshButton.current)?.focus();
          }}
        >
          <AlertDialog.Title>Grant House Scrip?</AlertDialog.Title>
          {review ? (
            <AlertDialog.Description size="2">
              Add {Number(review.amount).toLocaleString()} House Scrip to{" "}
              <strong>{review.preview.data.playerName}</strong>{" "}
              (character #{review.preview.data.characterId}). The current balance is{" "}
              {balanceLabel(review.preview.data.balance)}. The player must stay logged out until the grant is confirmed.
            </AlertDialog.Description>
          ) : null}
          <Box mt="3">
            <Text size="2" as="label" htmlFor={confirmId}>Type {HOUSE_SCRIP_CONFIRM} to confirm</Text>
            <TextField.Root
              mt="1"
              id={confirmId}
              value={confirmation}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setConfirmation(event.target.value)}
              disabled={granting}
            />
          </Box>
          <Flex gap="2" mt="4" justify="end">
            <AlertDialog.Cancel><Button color="gray" variant="soft" disabled={granting}>Cancel</Button></AlertDialog.Cancel>
            <Button disabled={confirmation !== HOUSE_SCRIP_CONFIRM || granting} onClick={() => void grant()}>
              {granting ? "Granting…" : "Grant House Scrip"}
            </Button>
          </Flex>
        </AlertDialog.Content>
      </AlertDialog.Root>
    </Flex>
  );
}
