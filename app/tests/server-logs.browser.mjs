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
  const origin = "https://logs.invalid";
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
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text) => {
          window.copied = text;
        },
      },
    });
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
          case "recent_server_logs":
            if (window.rejectRead) throw Error("PRIVATE");
            if (window.hold)
              await new Promise((resolve) => {
                window.release = resolve;
              });
            return {
              limited: false,
              sources: ["director", "gateway", "map1", "map2", "database", "kubernetes"],
              events: Array.from({ length: 22 }, (_, i) => ({
                source: ["map2", "director", "gateway", "map2", "map1", "database", "kubernetes"][
                  i % 7
                ],
                time: Date.now() - i * 2400,
                level: i === 3 ? "Error" : i === 2 ? "Warning" : "Info",
                code:
                  i >= 7
                    ? "message"
                    : [
                        "arrival",
                        "travel",
                        "refused",
                        "timeout",
                        "login",
                        "checkpoint_end",
                        "started",
                      ][i],
                player: i === 0 || i === 1 || i === 3 || i === 4 ? 1 : i === 8 ? 2 : 0,
                raw: "PRIVATE",
              })),
            };
          case "save_diagnostics":
            window.saved = args.report;
            return true;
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
  await page.clock.install();
  await page.goto(origin);
  await page.locator(".server-tab-label").first().click();
  const tab = page.getByRole("tab", { name: "Logs", exact: true });
  await tab.click();
  const panel = page.locator(".dm-logs");
  const click = async (name) => panel.getByRole("button", { name, exact: true }).click();
  const count = () =>
    page.evaluate(() => window.calls.filter((x) => x === "recent_server_logs").length);

  assert.equal(await count(), 0);
  await click("Load recent logs");
  await panel.getByText("What it means").waitFor();
  assert.match(await panel.locator("aside").innerText(), /Response timed out/);
  await panel.getByLabel("Display timezone").selectOption("UTC");
  assert.match(await panel.locator("aside").innerText(), /UTC/);
  await click("Next");
  await click("Previous");
  await panel.getByLabel("Severity").selectOption("key");
  assert.equal(await panel.locator("tbody tr").count(), 8);
  await click("Reset");
  await panel.getByLabel("Search events").fill("timed out");
  assert.equal(await panel.locator("tbody tr").count(), 1);
  await click("Reset");
  await click("Trace Player A");
  assert.equal(await panel.locator("tbody tr").count(), 4);
  assert.doesNotMatch(await panel.locator("tbody").innerText(), /Gateway/);
  await panel.getByLabel("Player", { exact: true }).selectOption("2");
  assert.equal(await panel.locator("tbody tr").count(), 1);
  await click("Timeline");
  await panel.getByLabel("Severity").selectOption("Error");
  await click("Review diagnostics");
  const preview = await panel.locator("pre").innerText();
  assert.match(preview, /Matching events: 1/);
  assert.doesNotMatch(preview, /PRIVATE|Player A|Meridian|example/);
  await click("Copy for Codex");
  await click("Save for Funcom");
  assert.deepEqual(await page.evaluate(() => [window.saved, window.copied]), [preview, preview]);
  await click("Back to events");
  await click("Reset");

  for (const w of [1440, 1090, 850, 480, 360]) {
    await page.setViewportSize({ width: w, height: 900 });
    for (const mode of ["Timeline", "Player trace", "Share diagnostics"]) {
      await click(mode);
      const problem = await panel.evaluate((el) =>
        [el, ...el.querySelectorAll(".roster,.work,.block,.tools,.head,.bar,.report,.actions")]
          .filter((x) => x.scrollWidth > x.clientWidth + 2)
          .map((x) => [x.className, x.scrollWidth, x.clientWidth]),
      );
      assert.deepEqual(problem, [], w + " " + mode + JSON.stringify(problem));
      if (w === 1440 && process.env.LOGS_SCREENSHOTS)
        await page.screenshot({ path: process.env.LOGS_SCREENSHOTS + "/built-" + mode + ".png" });
    }
  }
  assert.equal(await count(), 1);
  await page.clock.fastForward(901000);
  await panel.getByText(/Sample expired/).waitFor();
  assert.equal(await panel.locator("pre,tbody").count(), 0);
  await page.evaluate(() => {
    window.hold = true;
  });
  await click("Load recent logs");
  await click("Clear");
  await page.evaluate(() => {
    window.release();
    window.hold = false;
    window.rejectRead = true;
  });
  await page.clock.fastForward(31000);
  await click("Load recent logs");
  await panel.getByText(/Logs unavailable/).waitFor();
  assert.doesNotMatch(await panel.locator("div.content").innerText(), /PRIVATE|Response timed out/);
  await page.evaluate(() => {
    window.rejectRead = false;
  });
  await page.clock.fastForward(31000);
  await click("Load recent logs");
  await panel.locator("tbody").waitFor();
  await page.getByRole("tab", { name: "Health", exact: true }).click();
  await tab.click();
  await panel.getByText("No sample in memory").waitFor();
  assert.equal(await count(), 4);
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /PRIVATE|Response timed out|Player A/,
  );
  assert.deepEqual(errors, []);
  console.log(
    "Logs: manual load, trace, filters, safe exports, five widths, expiry, late replies, failure and navigation passed.",
  );
} finally {
  await browser.close();
}
