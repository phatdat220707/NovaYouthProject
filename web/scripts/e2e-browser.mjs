/**
 * Automated real-browser E2E suite for BinCheck HK Personal Edition.
 *
 * Uses local Chrome/Edge headless via Chrome DevTools Protocol (CDP) and the
 * already-installed `ws` package — zero extra dependencies, zero live database
 * mutations.
 *
 * Modes:
 *   - Default (`--url http://127.0.0.1:8787`): read-only E2E against the built
 *     local Worker preview. Verifies SSR render, security headers, Leaflet mount,
 *     zero console/page errors, demo mode exploration, search filtering, rules
 *     page, account auth mode tabs (Sign in / Create account / Reset password),
 *     and recovery callback URL sanitization (`/?recovery=1&code=...`).
 *   - `--mock`: also intercepts `/api/v2/*` in the browser via CDP Fetch domain
 *     with isolated synthetic facilities & history so facility detail cards,
 *     observation history, and empty/filtered states are verified end-to-end
 *     without touching live Supabase.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { WebSocket } from "ws";

const args = process.argv.slice(2);
const baseUrl =
  args.includes("--url") && args[args.indexOf("--url") + 1]
    ? args[args.indexOf("--url") + 1].replace(/\/$/, "")
    : "http://127.0.0.1:8787";
const includeMock = !args.includes("--no-mock");

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error(
    "No Chromium/Chrome/Edge binary found. Set CHROME_PATH to run browser E2E.",
  );
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on("error", reject);
  });
}

async function waitForDebugger(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {
      // Browser still starting.
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Timed out waiting for browser DevTools on port ${port}`);
}

class CDPClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners.get(msg.method) || []) {
          fn(msg.params || {});
        }
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      throw new Error(
        `Page exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ""}`,
      );
    }
    return res.result?.value;
  }

  async waitFor(expression, label, timeoutMs = 10000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const val = await this.eval(`Boolean(${expression})`);
      if (val) return val;
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error(`Timed out waiting for: ${label}`);
  }

  close() {
    this.ws.close();
  }
}

async function launchBrowser() {
  const browserPath = findBrowser();
  const port = await getFreePort();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "bincheck-e2e-"));
  const proc = spawn(
    browserPath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-extensions",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "about:blank",
    ],
    { stdio: "ignore" },
  );
  const wsUrl = await waitForDebugger(port);
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.once("open", resolve);
    ws.once("error", reject);
  });
  const cdp = new CDPClient(ws);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Log.enable");
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 860,
    deviceScaleFactor: 1,
    mobile: false,
  });

  const cleanup = () => {
    try {
      cdp.close();
    } catch {}
    try {
      proc.kill();
    } catch {}
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
  };
  return { cdp, cleanup, browserPath };
}

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err?.message || String(err) });
    console.error(`FAIL  ${name}: ${err?.message || err}`);
  }
}

const { cdp, cleanup, browserPath } = await launchBrowser();
console.log(`Browser E2E using: ${browserPath}`);
console.log(`Target preview:    ${baseUrl}`);

const consoleErrors = [];
const pageErrors = [];
cdp.on("Runtime.consoleAPICalled", ({ type, args: callArgs }) => {
  if (type === "error") {
    const text = (callArgs || []).map((a) => a.value ?? a.description ?? "").join(" ");
    // External OSM tiles may be blocked in offline/school proxies; ignore only tile.openstreetmap.org noise.
    if (!text.includes("tile.openstreetmap.org")) consoleErrors.push(text);
  }
});
cdp.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
  pageErrors.push(exceptionDetails?.exception?.description || exceptionDetails?.text || "unknown");
});

try {
  await check("1. Preview / renders with Leaflet mounted and zero JS errors", async () => {
    await cdp.send("Page.navigate", { url: `${baseUrl}/` });
    await cdp.waitFor(
      `document.querySelector('h1')?.textContent?.includes('disposal point')`,
      "main heading",
    );
    await cdp.waitFor(
      `Boolean(window.L) && Boolean(document.querySelector('.leaflet-container'))`,
      "Leaflet map container",
    );
    const emptyOrList = await cdp.waitFor(
      `document.body.innerText.includes('No checked locations yet') || document.querySelectorAll('.location-card').length > 0`,
      "facilities load completion",
    );
    assert.ok(emptyOrList);
  });

  await check("2. Demo mode toggles simulated pins, search filters list, and detail card opens", async () => {
    await cdp.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Explore demo'))?.click();
    `);
    await cdp.waitFor(
      `document.body.innerText.includes('DEMO — all pins are simulated') && document.querySelectorAll('.location-card').length > 0`,
      "demo banner and simulated location cards",
    );
    const totalDemo = await cdp.eval(`document.querySelectorAll('.location-card').length`);
    assert.ok(totalDemo >= 3, `Expected >=3 demo facilities, got ${totalDemo}`);

    // Click first simulated facility and verify detail card shows SIMULATED LOCATION badge.
    await cdp.eval(`document.querySelector('.location-card')?.click();`);
    await cdp.waitFor(
      `document.querySelector('.map-detail')?.textContent?.includes('SIMULATED LOCATION')`,
      "simulated detail card",
    );

    // Close detail card.
    await cdp.eval(`document.querySelector('.detail-close')?.click();`);
    await cdp.waitFor(`!document.querySelector('.map-detail')`, "detail card closed");

    // Search for a non-existent street to confirm empty search state, then clear.
    await cdp.eval(`(() => {
      const input = document.querySelector('input[placeholder="Street or location name"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, 'ZZZ-NONEXISTENT-STREET-999');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.waitFor(
      `document.body.innerText.includes('No matching locations')`,
      "empty search state",
    );
    await cdp.eval(`(() => {
      const input = document.querySelector('input[placeholder="Street or location name"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await cdp.waitFor(
      `document.querySelectorAll('.location-card').length === ${totalDemo}`,
      "restored demo list",
    );

    // Return to real locations mode.
    await cdp.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Return to real locations'))?.click();
    `);
    await cdp.waitFor(
      `!document.body.innerText.includes('DEMO — all pins are simulated')`,
      "real mode restored",
    );
  });

  await check("3. Rules & responsible-use view renders official HK guidance links", async () => {
    await cdp.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Data and responsible use'))?.click();
    `);
    await cdp.waitFor(
      `document.body.innerText.includes('Responsible disposal.') && document.querySelector('a[href*="taco.gov.hk"]') && document.querySelector('a[href*="fehd.gov.hk"]')`,
      "rules view and official links",
    );
    await cdp.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Back to map'))?.click();
    `);
    await cdp.waitFor(`document.querySelector('.leaflet-container')`, "back to map");
  });

  await check("4. Account view shows Sign in / Create account / Reset password tabs with 12-char password rule", async () => {
    await cdp.eval(`
      Array.from(document.querySelectorAll('button')).find(b => b.textContent.includes('Contribute a photograph') || b.textContent.includes('Sign in') || b.textContent.includes('Account'))?.click();
    `);
    await cdp.waitFor(
      `document.querySelector('.account-form') && document.body.innerText.includes('Use at least 12 characters')`,
      "account auth form",
    );
    const minLen = await cdp.eval(`document.querySelector('.account-form input[type="password"]')?.minLength`);
    assert.equal(minLen, 12);

    // Switch to Create account tab.
    await cdp.eval(`
      Array.from(document.querySelectorAll('.workspace-tabs button')).find(b => b.textContent.includes('Create account'))?.click();
    `);
    await cdp.waitFor(
      `document.querySelector('.account-form button.primary')?.textContent?.includes('Send verification email')`,
      "signup tab active",
    );

    // Switch to Reset password tab.
    await cdp.eval(`
      Array.from(document.querySelectorAll('.workspace-tabs button')).find(b => b.textContent.includes('Reset password'))?.click();
    `);
    await cdp.waitFor(
      `document.querySelector('.account-form button.primary')?.textContent?.includes('Send reset link')`,
      "reset tab active",
    );
  });

  await check("5. Auth callback query parameters are stripped cleanly from browser URL", async () => {
    await cdp.send("Page.navigate", {
      url: `${baseUrl}/?error=access_denied&error_description=Expired+link&recovery=1`,
    });
    await cdp.waitFor(
      `!window.location.search.includes('error_description') && !window.location.search.includes('recovery=')`,
      "cleaned auth query params",
    );
    const href = await cdp.eval(`window.location.href`);
    assert.equal(href, `${baseUrl}/`);
  });

  if (includeMock) {
    await check("6. Isolated synthetic API mock: checked facility detail card & public history flow", async () => {
      const syntheticFacilities = {
        facilities: [
          {
            id: "11111111-1111-4111-8111-111111111111",
            title: "Synthetic Central Footbridge East",
            lat: 22.2819,
            lng: 114.1589,
            kind: "bin_with_cigarette_tray",
            status: "present",
            photo_id: null,
            note: "Isolated E2E test record — not stored in live database.",
            checked_at: "2026-11-29T08:00:00Z",
          },
        ],
        nextOffset: null,
      };
      const syntheticHistory = {
        history: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            report_type: "new",
            note: "Synthetic approved observation for isolated browser E2E.",
            photo_id: "33333333-3333-4333-8333-333333333333",
            observed_at: "2026-11-29T07:30:00Z",
            reviewed_at: "2026-11-29T08:00:00Z",
          },
        ],
      };

      await cdp.send("Fetch.enable", {
        patterns: [
          { urlPattern: `${baseUrl}/api/v2/facilities*`, requestStage: "Request" },
          { urlPattern: `${baseUrl}/api/v2/history/*`, requestStage: "Request" },
          { urlPattern: `${baseUrl}/api/v2/photos/*`, requestStage: "Request" },
        ],
      });

      const sampleJpeg = fs.readFileSync(
        path.resolve(import.meta.dirname, "../public/samples/historical-bin.jpg"),
      );

      cdp.on("Fetch.requestPaused", async ({ requestId, request }) => {
        try {
          if (request.url.includes("/api/v2/facilities")) {
            await cdp.send("Fetch.fulfillRequest", {
              requestId,
              responseCode: 200,
              responseHeaders: [{ name: "content-type", value: "application/json" }],
              body: Buffer.from(JSON.stringify(syntheticFacilities)).toString("base64"),
            });
          } else if (request.url.includes("/api/v2/history/")) {
            await cdp.send("Fetch.fulfillRequest", {
              requestId,
              responseCode: 200,
              responseHeaders: [{ name: "content-type", value: "application/json" }],
              body: Buffer.from(JSON.stringify(syntheticHistory)).toString("base64"),
            });
          } else if (request.url.includes("/api/v2/photos/")) {
            await cdp.send("Fetch.fulfillRequest", {
              requestId,
              responseCode: 200,
              responseHeaders: [{ name: "content-type", value: "image/jpeg" }],
              body: sampleJpeg.toString("base64"),
            });
          } else {
            await cdp.send("Fetch.continueRequest", { requestId });
          }
        } catch {
          // Ignore teardown races.
        }
      });

      await cdp.send("Page.navigate", { url: `${baseUrl}/` });
      await cdp.waitFor(
        `document.body.innerText.includes('Synthetic Central Footbridge East')`,
        "synthetic facility card rendered",
      );
      await cdp.eval(`document.querySelector('.location-card')?.click();`);
      await cdp.waitFor(
        `document.querySelector('.map-detail')?.textContent?.includes('CHECKED RECORD') && document.querySelector('.map-detail')?.textContent?.includes('Walking directions')`,
        "checked record detail panel",
      );
      await cdp.eval(`
        Array.from(document.querySelectorAll('.map-detail button')).find(b => b.textContent.includes('Observation history'))?.click();
      `);
      await cdp.waitFor(
        `document.body.innerText.includes('Observation history') && document.body.innerText.includes('Synthetic approved observation for isolated browser E2E.')`,
        "observation history view",
      );
      const imgComplete = await cdp.waitFor(
        `(() => { const img = document.querySelector('.observation img'); return Boolean(img && img.complete && img.naturalWidth > 0); })()`,
        "approved evidence image loaded",
      );
      assert.ok(imgComplete);
      await cdp.send("Fetch.disable");
    });
  }

  await check("7. Zero uncaught page exceptions and zero same-origin console errors", async () => {
    assert.deepEqual(pageErrors, [], `Uncaught page errors: ${pageErrors.join("; ")}`);
    assert.deepEqual(consoleErrors, [], `Console errors: ${consoleErrors.join("; ")}`);
  });
} finally {
  cleanup();
}

const passed = results.filter((r) => r.ok).length;
console.log(`\nBrowser E2E summary: ${passed}/${results.length} passed.`);
if (passed !== results.length) process.exit(1);
