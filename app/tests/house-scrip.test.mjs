import assert from "node:assert/strict";
import test from "node:test";
import {
  exactCharacterId, exactWalletInteger, houseScripAmount, HOUSE_SCRIP_CONFIRM,
  HOUSE_SCRIP_PREVIEW_MS, isHouseScripReceipt, makeHouseScripGrant,
} from "../src/utils/house-scrip.ts";

const start = 1000;
const characterId = "9007199254740993";
const controllerId = "9007199254740995";
const balance = "9007199254740999";
const preview = {
  readStartedAt: start,
  data: { characterId, controllerId, playerName: "Fixture", balance, eligible: true, reason: null },
};

test("House Scrip keeps large IDs and balances exact and grants one positive whole amount", () => {
  assert.equal(exactCharacterId(characterId), true);
  assert.equal(exactCharacterId(Number(characterId)), false);
  assert.equal(exactCharacterId("0"), false);
  assert.equal(exactWalletInteger("0"), true);
  assert.equal(exactWalletInteger("9223372036854775808"), false);
  assert.equal(houseScripAmount("1"), 1);
  assert.equal(houseScripAmount("1000000"), 1_000_000);
  for (const invalid of ["", "0", "-1", "+1", "1.0", "1e2", "1000001", "01", " 1 ", "1.5", "1,000"]) {
    assert.equal(houseScripAmount(invalid), null, invalid);
  }
  assert.deepEqual(makeHouseScripGrant(preview, characterId, "90", HOUSE_SCRIP_CONFIRM, start), {
    characterId, controllerId, expectedBalance: balance, amount: 90, confirm: HOUSE_SCRIP_CONFIRM,
  });
});

test("House Scrip refuses stale, ineligible, mismatched, overflowing or unconfirmed reviews", () => {
  for (const time of [start - 1, start + HOUSE_SCRIP_PREVIEW_MS, Infinity, NaN]) {
    assert.equal(makeHouseScripGrant(preview, characterId, "1", HOUSE_SCRIP_CONFIRM, time), null);
  }
  assert.equal(makeHouseScripGrant(preview, "9007199254740992", "1", HOUSE_SCRIP_CONFIRM, start), null);
  assert.equal(makeHouseScripGrant(preview, characterId, "1", "grant house scrip", start), null);
  for (const change of [{eligible:false}, {controllerId:null}, {balance:0}, {balance:"9223372036854775807"}]) {
    assert.equal(
      makeHouseScripGrant({...preview, data:{...preview.data, ...change}}, characterId, "1", HOUSE_SCRIP_CONFIRM, start),
      null,
    );
  }
});

test("House Scrip requires a verified read-back before reporting success", () => {
  const request = makeHouseScripGrant(preview, characterId, "91", HOUSE_SCRIP_CONFIRM, start);
  const success = { characterId, controllerId, playerName:"Fixture", previousBalance: balance, balance: "9007199254741090", amount: 91 };
  assert.ok(isHouseScripReceipt(success, request));
  for (const change of [
    {characterId:"1"}, {controllerId:"1"}, {previousBalance:"0"}, {balance:"9007199254741089"}, {amount:92},
  ]) {
    assert.ok(!isHouseScripReceipt({...success,...change}, request));
  }
  assert.ok(!isHouseScripReceipt(null, request));
});
