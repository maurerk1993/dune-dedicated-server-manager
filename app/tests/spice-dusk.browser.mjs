// Run against the local Vite app. No Tauri process, real profiles or server access.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = "http://127.0.0.1:1420";
  await page.route("**/*", (r) =>
    new URL(r.request().url()).origin === origin ? r.continue() : r.abort(),
  );
  await page.addInitScript(() => {
    const server = {
      type: "ubuntu",
      name: "Sietch Meridian",
      id: "demo",
      host: "example.invalid",
      keyPath: "fixture",
      user: "example",
      namespace: "demo",
      battlegroupName: "demo",
      phase: "Healthy",
    };
    localStorage.setItem("dune-manager.remote-servers", JSON.stringify([server]));
    localStorage.setItem("dune-manager.active-page", JSON.stringify({ activeServerId: server.id }));
    const Gi = 2 ** 30;
    const readings = Array.from({ length: 81 }, (_, i) => ({
      time: Date.now() - (162 - i * 2) * 60000,
      players: [1, 2, 4, 5, 4, 2, 0, 1, 3, 5, 8, 6, 4, 7, 3, 6, 3][Math.floor(i / 5)],
      cpu: 14 + 5 * Math.cos(i / 4),
      physical: (25 + Math.sin(i / 4)) * Gi,
      disk: (118 + i / 100) * Gi,
      reserved: null,
    }));
    localStorage.setItem("dune-manager.samples.v1:" + server.id, JSON.stringify(readings));
    const rows = [
      ["Polar Sink", 44, 0, 3, 14],
      ["Hagga Basin", 1, 2, 46, 12],
      ["The Pit", 30, 1, 6, 2],
      ["Deep Desert", 8, 0, 46, 15],
      ["Overmap", 2, 0, 46, 2],
      ["Arrakeen", 3, 0, 8, 4],
    ];
    const ago = (m) => new Date(Date.now() - m * 60000).toISOString();
    const maps = rows.map(([map, id, online, time, request], i) => ({
      map,
      reporter: "demo-" + id,
      partition: id,
      phase: i ? "Running" : "Pending",
      memoryBlocked: !i,
      assigned: !!i,
      requestBytes: request * Gi,
      limitBytes: request * Gi,
      memoryBytes: i ? [0, 10.2, 1.4, 9.5, 1.3, 2.1][i] * Gi : null,
      mode: [1, 4].includes(i) ? "Always running" : "On demand",
      scheduledAt: i ? ago(time + 0.25) : null,
      readyAt: i ? ago(time - 0.75) : null,
      exitReason: i === 2 ? "Clean exit" : null,
      exitCode: i === 2 ? 0 : null,
      createdAt: ago(i === 2 ? 14 : time + 0.5),
      startedAt: i ? ago(time) : null,
      restarts: i === 2 ? 1 : 0,
    }));
    for (const map of [
      "Harko Village",
      "Imperial Testing Station No. 197",
      "Testing Station",
      "Social Hub",
    ])
      maps.push({ phase: "Stopped", label: map, map, requestBytes: 4 * Gi });
    for (const [, id, actual] of rows) {
      maps.push({
        phase: "Demand",
        partition: id,
        actual,
        queued: id === 44 ? 1 : 0,
        inTransit: id === 8 ? 1 : 0,
        inGracePeriod: id === 3 ? 1 : 0,
      });
    }
    const components = [
      "Database",
      "Database utilities",
      "Message Queue",
      "Director",
      "Gateway",
      "Text Router",
      "File Browser",
    ].map((name) => ({
      name,
      logKey: name.toLowerCase(),
      category: "system",
      componentKind: "pod-group",
      state: "Ready",
      tone: "green",
      summary: "Ready",
      details: [],
      readyPods: 1,
      totalPods: 1,
      restartCount: 0,
    }));
    window.calls = [];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      unregisterCallback: () => {},
      invoke: async (cmd) => {
        window.calls.push(cmd);
        // During a server-side restart, several maps may briefly share the
        // unassigned partition and even a reporter from the previous join.
        if (window.restarting && ["remote_server_status", "remote_server_components"].includes(cmd)) {
          const booting = window.restarting === "boot";
          const serverStats = ["Basin", "Overmap", "Desert"].map((rawMap, i) => ({
            rawMap,
            map: rawMap + " #" + (booting ? 0 : i + 1),
            partitionIndex: booting ? 0 : i + 1,
            serverName: booting ? "shared" : "ready-" + i,
            players: "0",
            phase: booting ? "Initializing" : "Running",
            ready: String(!booting),
            age: "",
          }));
          if (cmd === "remote_server_status")
            return {
              collectedAt: ago(0),
              package: {},
              battlegroup: {
                phase: "Healthy", directorPhase: "Healthy", serverGroupPhase: "Running",
                serverStats, stop: false,
              },
            };
          return {
            components,
            maps: serverStats.map((row, i) => ({
              map: row.rawMap,
              reporter: booting && i ? "boot-" + i : row.serverName,
              partition: row.partitionIndex,
              phase: "Running",
              startedAt: ago(booting ? 0.2 : 10),
              assigned: true,
            })),
          };
        }
        switch (cmd) {
          case "detect_remote_ubuntu_servers":
            return [server];
          case "remote_server_status":
            if (window.fail) throw Error("Simulated disconnect");
            return {
              collectedAt: ago(0),
              package: { installedBuildId: "Example" },
              hostMetrics: {
                memoryTotalBytes: 48 * Gi,
                memoryAvailableBytes: 19 * Gi,
                memoryUsedBytes: 29 * Gi,
                cpuUsagePercent: 33,
                swapUsedBytes: 0,
                swapTotalBytes: 0,
                diskUsedBytes: 152 * Gi,
                diskTotalBytes: 200 * Gi,
                uptimeSeconds: 532800,
              },
              battlegroup: {
                stop: false,
                phase: "Healthy",
                directorPhase: "Healthy",
                serverGroupPhase: "Running",
                uptime: "46m",
                serverStats: rows.map(([map, id, players], i) => ({
                  map: map + " #" + id,
                  rawMap: map,
                  partitionIndex: id,
                  serverName: "demo-" + id,
                  simulationFps: i ? 30 : null,
                  phase: i ? "Running" : "Pending",
                  players: String(players),
                  ready: String(!!i),
                  age: "2h",
                })),
              },
            };
          case "remote_server_components":
            return { components, maps };
          case "dashboard_capacity":
            return {
              allocatable: 50331648 * 1024,
              reserved: 36416 * 2 ** 20,
              demand: Object.fromEntries(rows.map(([, id, n], i) => [id, [n, i ? 0 : 1]])),
            };
          case "management_service_status":
            return { installed: true, active: true, installedVersion: "Example" };
          case "management_service_bundled_version":
            return "Example";
          case "ms_get_config":
            return { restartEnabled: true, restartHour: 4, restartMinute: 30, restartTz: "UTC" };
          case "start_server_tunnel":
            return {};
          default:
            return null;
        }
      },
    };
  });
  await page.goto(origin);
  await page.locator(".server-tab-label").first().click();
  const screenshot = async (name) => {
    if (process.env.DASHBOARD_OUT)
      await page.screenshot({ path: process.env.DASHBOARD_OUT + "/" + name + ".png" });
  };
  await page
    .getByText("Waiting for memory", { exact: true })
    .waitFor()
    .catch(async (e) => {
      console.log(
        (await page.locator("body").innerText()).slice(0, 500),
        await page.evaluate(() => calls.slice(0, 15)),
      );
      throw e;
    });
  assert.equal(await page.evaluate(() => calls.includes("dashboard_capacity")), false);
  const card = page.locator(".rh-card");
  const metric = card.getByLabel("History metric");
  assert.equal(await metric.inputValue(), "players");
  await metric.selectOption("reserved");
  await card.getByText(/recorded only when you check capacity/).waitFor();
  await metric.selectOption("players");
  await page.getByText("Check capacity", { exact: true }).click();
  await page
    .getByText(/1.56 GiB/)
    .first()
    .waitFor();
  const fit = async (n) => {
    const bounds = await page
      .locator(".dusk-table tbody tr")
      .evaluateAll((rows) => rows.map((r) => r.getBoundingClientRect().bottom));
    assert.ok(bounds[n - 1] <= page.viewportSize().height, JSON.stringify(bounds));
    assert.equal(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <= innerWidth &&
          [
            ...document.querySelectorAll(
              ".dusk-stats,.dusk-table,.dusk-maps,.dusk-main,.dusk-maphead,.server-detail-hero",
            ),
          ].every((n) => n.scrollWidth <= n.clientWidth + 2),
      ),
      true,
    );
  };
  await screenshot("desktop");
  await fit(5);
  const dot = async (state) =>
    page
      .locator('.dusk-phase[data-state="' + state + '"] i')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  const green = await dot("Playing");
  assert.notEqual(green, "rgba(0, 0, 0, 0)");
  assert.equal(await dot("Running · empty"), green);
  await card.getByRole("button", { name: "6h", exact: true }).click();
  assert.ok((await card.locator(".rh-plot text").count()) >= 5);
  assert.equal(await card.locator(".rh-summary strong").last().innerText(), "8");
  const capture = async (el, name) => {
    if (process.env.HISTORY_OUT)
      await el.screenshot({
        path: process.env.HISTORY_OUT + "/" + name + ".png",
        animations: "disabled",
      });
  };
  await capture(card, "history-card");
  await capture(page.locator(".dusk-table"), "history-maps");
  await card.getByRole("button", { name: "Expand resource history" }).click();
  const modal = page.getByRole("dialog", { name: "Resource history" });
  await modal.getByRole("button", { name: "7d", exact: true }).click();
  await capture(modal, "history-week");
  await modal.getByRole("button", { name: "Fit data" }).click();
  const chart = modal.getByRole("slider");
  await chart.press("Home");
  await chart.press("ArrowRight");
  assert.equal(await chart.getAttribute("aria-valuenow"), "2");
  await chart.hover();
  await modal.locator(".rh-tip").waitFor();
  await capture(modal, "history-expanded");
  for (const width of [1440, 960, 640, 390]) {
    await page.setViewportSize({ width, height: 840 });
    const fits = (el) => el.scrollWidth <= el.clientWidth + 2;
    assert.ok(await card.evaluate(fits));
    assert.ok(await modal.evaluate(fits));
    if (width === 390) await capture(modal, "history-narrow");
  }
  const choice = modal.getByLabel("History metric");
  await choice.selectOption("reserved");
  assert.equal(await modal.locator(".rh-summary strong").first().innerText(), "35.563 GiB");
  assert.equal(await modal.getByRole("slider").getAttribute("aria-valuemax"), "1");
  await choice.selectOption("cpu");
  assert.match(await modal.locator(".rh-plot").textContent(), /%/);
  await choice.selectOption("physical");
  assert.match(await modal.locator(".rh-plot").textContent(), /GiB/);
  await choice.selectOption("disk");
  assert.match(await modal.locator(".rh-plot").textContent(), /GiB/);
  await page.keyboard.press("Escape");
  await modal.waitFor({ state: "hidden" });
  assert.equal(await metric.inputValue(), "disk");
  assert.equal(
    await card.getByRole("button", { name: "7d", exact: true }).getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await page.evaluate(() => calls.filter((c) => c === "dashboard_capacity").length),
    1,
  );
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.locator(".server-detail-tab-content:visible").evaluate((el) => (el.scrollTop = 0));
  await page.getByText("See why").click();
  await page.getByText("Already reserved").waitFor();
  await screenshot("details");
  await page.getByRole("button", { name: /The Pit/ }).click();
  await page.getByText("14m", { exact: true }).waitFor();
  await page.getByLabel("Close map details").click();
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.getByRole("button", { name: /^All 10/ }).click();
  assert.equal(await dot("Stopped"), "rgba(0, 0, 0, 0)");
  await fit(8);
  await screenshot("wide");
  await page.getByRole("button", { name: /Active \+ waiting/ }).click();
  await page.getByText("Read schedule").click();
  await page.getByText(/Daily restart · in/).waitFor();
  await page.locator(".server-detail-tab-content:visible").evaluate((el) => (el.scrollTop = 0));
  for (const width of [1280, 960, 640, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await screenshot("width-" + width);
    await fit(width > 900 ? 5 : 2);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  const openMaps = async () => page.getByRole("tab", { name: "Maps", exact: true }).click();
  await openMaps();
  const table = page.getByRole("table", { name: "Map instances" });
  await table.waitFor();
  const layout = async () => {
    assert.deepEqual(
      await page
        .locator(
          ".dm-main, .dm-box, .dm-grid, .dm-counters, .dm-menu, .dm-switch, .dm-rowhead, .dm-alert",
        )
        .evaluateAll((ns) =>
          ns
            .filter((n) => n.scrollWidth > n.clientWidth + 2)
            .map((n) => [n.className, n.scrollWidth, n.clientWidth]),
        ),
      [],
    );
  };
  await layout();
  await screenshot("maps-desktop");
  assert.equal(await table.locator("tbody tr").count(), 6);
  await page.getByRole("button", { name: "See why" }).click();
  const info = page.getByRole("complementary", { name: "Map details" });
  await info.getByText(/1.56 GiB/).waitFor();
  await screenshot("maps-detail");
  await info.getByText("Resources", { exact: true }).click();
  await info.getByText("Configured limit").waitFor();
  assert.equal(await info.getByRole("button", { name: "Recheck capacity" }).isDisabled(), true);
  await table.getByRole("button", { name: /Deep Desert/ }).click();
  await info.getByText("Lifecycle", { exact: true }).click();
  await info.getByText("Process started", { exact: true }).waitFor();
  await screenshot("maps-launch");
  await table.getByRole("button", { name: /The Pit/ }).click();
  await info.getByText("History", { exact: true }).click();
  await info.getByText(/Clean exit/).waitFor();
  await page.getByRole("button", { name: /^All 10/ }).click();
  assert.equal(await table.locator("tbody tr").count(), 10);
  await table.getByRole("button", { name: /Testing Station No/ }).click();
  for (const width of [1440, 1152, 1024, 900, 767, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    await layout();
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.getByRole("button", { name: "Close map details" }).click();
  assert.equal(
    await page.evaluate(() => calls.filter((c) => c === "dashboard_capacity").length),
    1,
  );
  await page.getByRole("tab", { name: "Dashboard", exact: true }).click();
  // Keep the same tab mounted across each snapshot, just as for auto-refresh.
  for (const tab of ["Dashboard", "Maps"]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    const panel = page.getByRole("tabpanel", { name: tab, exact: true });
    const body = panel.locator("tbody");
    for (const stage of ["boot", "ready", "boot", "ready"]) {
      await page.evaluate((stage) => (window.restarting = stage), stage);
      await page.getByText("Refresh", { exact: true }).first().click();
      const expected = stage === "boot" ? "Initializing" : "Running · empty";
      await body.getByText(expected, { exact: true }).first().waitFor();
      await panel.getByRole("button", { name: /^Active \+ waiting 3$/ }).waitFor();
      const count = await body.locator("tr").count();
      assert.equal(count, 3, tab + " " + stage + ": counted 3 but rendered " + count);
      assert.equal(await body.getByText(expected, { exact: true }).count(), 3);
      if (stage === "ready") assert.doesNotMatch(await body.innerText(), /#0|Initializing/);
    }
  }
  await page.evaluate(() => (window.restarting = null));
  await page.getByRole("tab", { name: "Dashboard", exact: true }).click();
  await page.getByText("Refresh", { exact: true }).first().click();
  await page.getByText("Waiting for memory", { exact: true }).waitFor();
  await page.evaluate(() => (window.fail = true));
  await page.getByText("Refresh", { exact: true }).first().click();
  await page.getByText(/latest refresh failed/i).waitFor();
  assert.equal(await page.locator(".dusk-table tbody tr").count(), 6);
  assert.equal(
    await page
      .locator(".dashboard-control-section")
      .getByRole("button", { name: "Restart", exact: true })
      .isDisabled(),
    true,
  );
  assert.equal(await page.getByRole("button", { name: "Stop BattleGroup" }).isDisabled(), true);
  assert.deepEqual(
    await page.evaluate(() =>
      calls.filter((c) => /battlegroup|trigger_run|set_config|restart_|install_management/.test(c)),
    ),
    [],
  );
  await openMaps();
  await page.getByText("Refresh failed.", { exact: true }).waitFor();
  assert.equal(await page.getByRole("button", { name: "Stop BattleGroup" }).isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: real dashboard shell, guarded one-shot diagnostics, map inspection, row budgets, narrow layouts, schedule, stale controls, no server actions",
  );
} finally {
  await browser.close();
}
