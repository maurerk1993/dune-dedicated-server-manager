import React from "react";
import { createRoot } from "react-dom/client";
import { Theme } from "@radix-ui/themes";
import { mockIPC } from "@tauri-apps/api/mocks";
import AdminTab from "../src/components/management/AdminTab";
import "@radix-ui/themes/styles.css";
import "../src/styles.css";

const sameAccount = {
  flsId: "fake-shared-account",
  name: "Sample",
  level: null,
  lastSeen: "",
  partitionId: null,
  accountId: 2,
  pawnId: 3,
  controllerId: 4,
};
const fixtures = [
  {...sameAccount, characterId:"9007199254740993", online:"Offline"},
  {...sameAccount, characterId:"9007199254740994", online:"Online"},
];
declare global {
  interface Window {
    houseScripTest: { posts: Record<string, unknown>[]; loseReply: boolean; balance: string };
  }
}
window.houseScripTest = { posts: [], loseReply: false, balance: "9007199254740999" };

mockIPC(async (command, args) => {
  if (command === "ms_history") return [];
  if (command === "ms_list_commands") return [{
    id:"HouseScrip", label:"House Script", category:"progression", needsPlayer:true,
    allowAllPlayers:false, describe:"Grant Landsraad currency.", fields:[],
  }];
  if (command === "ms_search_players") return fixtures;
  if (command === "ms_house_scrip" && args && "characterId" in args) {
    const character = fixtures.find(row => row.characterId === args.characterId);
    if (!character) throw new Error("Fixture: unexpected character");
    return character.online === "Offline"
      ? { eligible:true, controllerId:"9007199254740995", balance:window.houseScripTest.balance, reason:null,
          characterId:character.characterId, playerName:character.name }
      : { eligible:false, controllerId:null, balance:null, reason:"The player is still online.",
          characterId:character.characterId, playerName:character.name };
  }
  if (command === "ms_grant_house_scrip" && args && "request" in args) {
    const req = args.request as Record<string, unknown>;
    window.houseScripTest.posts.push(req);
    const previousBalance = window.houseScripTest.balance;
    const balance = (BigInt(previousBalance) + BigInt(Number(req.amount))).toString();
    window.houseScripTest.balance = balance;
    if (window.houseScripTest.loseReply) throw new Error("Fixture: response lost");
    return { playerName:"Sample", characterId:req.characterId, controllerId:req.controllerId,
      amount:req.amount, previousBalance, balance };
  }
  throw new Error(`Unexpected IPC command: ${command}`);
});

createRoot(document.getElementById("root")!).render(
  <React.StrictMode><Theme><AdminTab tunnelId="fixture-only" /></Theme></React.StrictMode>,
);
