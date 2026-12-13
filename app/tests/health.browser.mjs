// Run from app/ after npm run build. All routes are intercepted. No Tauri process, real profiles or server access.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const origin = "https://health.invalid";
  await page.route("**/*", (r) =>
    new URL(r.request().url()).origin === origin
      ? r.fulfill({
          path: "dist/" + (new URL(r.request().url()).pathname.slice(1) || "index.html"),
        })
      : r.abort(),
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
    const maps = [],
      components = [];
    window.calls = [];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      unregisterCallback: () => {},
      invoke: async (cmd, args) => {
        window.calls.push(cmd);
        switch (cmd) {
          case "health_snapshot":
            window.calls.push("section-" + args.section);
            if (window.failHealth) throw Error("Offline");
            if (args.section === "images")
              return [
                ...Array.from({ length: 5 }, (_, i) => ({
                  kind: "image",
                  build: 10010 - i,
                  running: i ? 0 : 2,
                  refs: i ? 0 : 2,
                  bytes: 4 * Gi,
                  cached: Math.floor(Date.now() / 1000) - i * 86400,
                })),
                { kind: "footprint", compressed: 15 * Gi, extracted: 17 * Gi },
              ];
            if (args.section === "history")
              return [{ kind: "cleanup", start: 1750000000, end: 1750000010, count: 9 }];
            return [
              {
                kind: "disk",
                total: 100 * 1024 * 1024,
                used: 90 * 1024 * 1024,
                available: 6 * 1024 * 1024,
              },
              { kind: "pressure", active: false },
              { kind: "database", ready: true },
              { kind: "replicas", total: 1, ready: 1 },
              {
                kind: "operations",
                pending: 0,
                dumping: 0,
                failed: 0,
                last_failed: false,
                oldest: null,
              },
              { kind: "backup", start: 1750000042, end: 1750000049 },
              { kind: "archive", bytes: 6 * 2 ** 20, modified: 1750000048 },
              {
                kind: "kernel",
                running: "6.1.0-0-virt",
                installed: "6.1.0-0-virt",
                alpine: "3.21",
              },
              { kind: "players", online: 0, queued: 0, traveling: 0, grace: 0 },
            ];
          case "detect_remote_ubuntu_servers":
            return [server];
          case "remote_server_status":
            if (window.fail) throw Error("Simulated disconnect");
            return {
              collectedAt: new Date().toISOString(),
              package: { installedBuildId: "Example" },
              battlegroup: {
                stop: false,
                phase: "Healthy",
                directorPhase: "Healthy",
                serverGroupPhase: "Running",
                serverStats: [],
              },
            };
          case "remote_server_components":
            return { components, maps };
          case "dashboard_capacity":
            return null;
          case "management_service_status":
            return { installed: true, active: true, installedVersion: "Example" };
          case "management_service_bundled_version":
            return "Example";
          case "ms_get_config":
            return {};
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
  const tab = page.getByRole("tab", { name: "Health", exact: true });
  await tab.click();
  const panel = page.locator(".dm-main.health");
  const click = async (name) => panel.getByRole("button", { name, exact: true }).click();
  const count = () =>
    page.evaluate(() => window.calls.filter((x) => x === "health_snapshot").length);
  assert.equal(await count(), 0);
  await click("Run checks");
  await panel.getByText("Shared storage").waitFor();
  assert.equal(await count(), 2);
  assert.match(await panel.innerText("aside"), /94% used/);
  for (const w of [1440, 1090, 850, 480, 360]) {
    await page.setViewportSize({ width: w, height: 840 });
    for (const mode of ["Checks", "Game images", "Incidents"]) {
      await click(mode);
      const overflow = await panel.evaluate((el) =>
        [
          el,
          ...el.querySelectorAll(".health-list,.dm-rowhead,aside,table,td,th,.dm-alert,.dm-grid"),
        ]
          .filter((x) => x.clientWidth && x.scrollWidth > x.clientWidth + 2)
          .map((x) => [x.tagName, x.className, x.scrollWidth, x.clientWidth]),
      );
      assert.deepEqual(overflow, [], mode + " " + w + " overflow: " + JSON.stringify(overflow));
      if (w === 1440 && process.env.HEALTH_SCREENSHOTS)
        await panel.screenshot({ path: process.env.HEALTH_SCREENSHOTS + "/" + mode + ".png" });
    }
  }
  assert.equal(await count(), 2);
  await click("Check cleanup history");
  await panel.getByText("Automatic image cleanup").waitFor();
  assert.match(await panel.innerText("aside"), /10 seconds/);
  assert.equal(await count(), 3);
  await click("Checks");
  await panel.locator('tr[data-id="4"] button').click();
  assert.equal(await panel.locator("tbody tr").count(), 5);
  await click("Close details");
  await click("Game images");
  await page.evaluate(() => {
    window.failHealth = true;
    const original = Date.now;
    Date.now = () => original() + 40000;
  });
  await click("Checks");
  await click("Run checks");
  await panel.getByText("Check failed").waitFor();
  assert.match(await panel.innerText("aside"), /94% used/);
  assert.equal(await count(), 4);
  assert.deepEqual(errors, []);
  console.log("Health browser checks passed.");
} finally {
  await browser.close();
}
