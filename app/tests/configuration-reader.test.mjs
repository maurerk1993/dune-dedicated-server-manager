import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import library from "../src/data/configuration.json" with { type: "json" };

const bash = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "/bin/bash";
const script = readFileSync(
  new URL("../src-tauri/src/commands/configuration.sh", import.meta.url),
  "utf8",
).replaceAll("\r", "");
const keys = Object.entries(library)
  .map(([key, def]) =>
    [key, def.earlier ? "v" : "s", def.rule.includes(",") ? def.rule.toLowerCase() : ""].join(":"),
  )
  .join(" ");

test(
  "read-only shell projects only reviewed scalars and placement",
  { skip: !existsSync(bash) },
  () => {
    // Run only the fixed awk block on synthetic stdin, never sudo or kubectl.
    const code = script.split('-v src="$id" \'')[1].split('\' "$file"')[0];
    assert.ok(code.includes("count>192"));
    const run = (src, input) => {
      const result = spawnSync(
        bash,
        ["-c", 'awk -v keys="$1" -v src="$2" "$3"', "check", keys, src, code],
        { input, encoding: "utf8", timeout: 5000 },
      );
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim().replaceAll("\r", "");
    };
    assert.equal(
      run(
        "engine",
        [
          "\uFEFF [ConsoleVariables]",
          ";Sandstorm.Enabled=0",
          " unrelated=text",
          " DUNE.GlobalMiningOutputMultiplier = 1.50 ; comment",
          "dune.globalminingoutputmultiplier=2",
          "Paths=unused",
          "Paths=unused",
          "Sandstorm.Enabled=private-text",
          "[Other]",
          "Sandstorm.Enabled=true",
        ].join("\r\n"),
      ),
      [
        "V Dune.GlobalMiningOutputMultiplier 1 1.50",
        "V Dune.GlobalMiningOutputMultiplier 1 2",
        "V Sandstorm.Enabled 1 ?",
        "V Sandstorm.Enabled 0 true",
      ].join("\n"),
    );
    assert.equal(
      run(
        "generated",
        "[/Script/DuneSandbox.UserServerCustomSettings]\nPVPMode=Limited\nCombatXp=0\n",
      ),
      "V PVPMode 1 limited\nV CombatXp 1 0",
    );
    assert.equal(run("game", "[ConsoleVariables]\nSandstorm.Enabled=1"), "V Sandstorm.Enabled 0 1");
  },
);
