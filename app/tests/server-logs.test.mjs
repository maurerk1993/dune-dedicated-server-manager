import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { remaining, prune, alias, diagnostics, displayTime } from "../src/utils/server-logs.ts";
const event = {
  source: "director",
  code: "login",
  level: "Info",
  player: 1,
  time: Date.parse("2026-01-01T12:00:00Z"),
};
test("count, byte and absolute time fences evict the oldest first", () => {
  const input = {
    events: Array.from({ length: 1020 }, (_, i) => ({ ...event, time: event.time + i })),
    sources: ["director"],
    limited: false,
  };
  const trimmed = prune(input);
  assert.equal(trimmed.events.length, 1000);
  assert.equal(trimmed.events[999].time, event.time + 20);
  assert.ok(trimmed.limited);
  assert.deepEqual(prune(input, 100).events, [input.events[1019]]);
  assert.equal(remaining(1000, 900999), 1);
  assert.equal(remaining(1000, 901000), 0);
  assert.equal(remaining(1000, 950000), 0);
});
test("Eastern daylight time changes; UTC remains available", () => {
  const t = Date.parse("2026-03-08T07:00:00Z");
  assert.match(displayTime(t - 1000, false, true), /1:59:59 AM EST/);
  assert.match(displayTime(t, false, true), /3:00:00 AM EDT/);
  assert.match(displayTime(t, true, true), /7:00:00 AM UTC/);
  assert.equal(alias(27), "Player AA");
});
test("sharing uses approved fields only and relative times", () => {
  const e = { ...event, level: "Error", code: "timeout", raw: "PRIVATE" };
  const txt = diagnostics(
    [
      e,
      { ...e, time: e.time + 4700 },
      { ...e, source: "PRIVATE" },
      { ...e, level: "PRIVATE" },
      { ...e, code: "PRIVATE" },
      { ...e, code: "constructor" },
    ],
    true,
    "PRIVATE",
  );
  assert.match(txt, /\+4s   Director · Error · Response timed out/);
  assert.doesNotMatch(txt, /PRIVATE|constructor|Player|2026|12:00/);
  assert.match(txt, /Matching events: 2/);
});

const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/bin/bash";
test(
  "projector links exact IDs only; never prints input messages",
  { skip: !existsSync(bash) },
  () => {
    const script = readFileSync(
      new URL("../src-tauri/src/commands/server_logs.sh", import.meta.url),
      "utf8",
    ).replaceAll("\r", "");
    const awk = script.split("} | awk '")[1].trim().slice(0, -1);
    const input =
      [
        'director Login request PlayerId="abcdef0012345678"',
        "map1 Error: travel failed player_id: ABCDEF0012345678",
        "gateway PlayerId=abcdef0012345678more",
        "map2 PlayerId=0",
        "map3 UserId=1234 PlayerId=456",
        "map4 AccountId=1234 token=PRIVATE",
        "director PlayerId=1234",
        "map4 AccountId=1234",
        "database LOG: checkpoint complete PRIVATE",
        "kubernetes Warning BackOff",
        "gateway UserId=12345678-1234-abcd-1234-123456789012",
      ]
        .map((x) => x.replace(" ", " 2026-01-01T12:00:00Z "))
        .join("\n") + "\n";
    const r = spawnSync(bash, ["-c", 'awk "$1"', "fixture", awk], {
      input,
      encoding: "utf8",
      timeout: 5000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.doesNotMatch(r.stdout, /PRIVATE|abcdef|1234/);
    assert.match(r.stdout, /Error travel_failed 1/);
    assert.match(r.stdout, /Info checkpoint_end 0/);
    assert.match(r.stdout, /Warning backoff 0/);
    assert.deepEqual(
      r.stdout
        .trim()
        .split(/\r?\n/)
        .map((l) => l.split(" ").pop()),
      ["1", "1", "0", "0", "0", "0", "2", "3", "0", "0", "4", "complete"],
    );
  },
);
