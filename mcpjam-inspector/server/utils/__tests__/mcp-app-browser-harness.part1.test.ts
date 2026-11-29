import { describe, it, expect, beforeAll, afterEach, vi } from "vitest";
import { build } from "esbuild";
import {
  McpAppBrowserHarness,
  ChromiumNotInstalledError,
  cspSourceMatchesUrl,
  injectCspMeta,
  isBlockedEgressHost,
  isChromiumInstalled,
  pushBoundedDiagnostic,
  MAX_DIAGNOSTIC_ENTRIES,
  MAX_DIAGNOSTIC_ENTRY_CHARS,
  type McpAppBrowserHarnessOptions,
} from "../mcp-app-browser-harness";

/**
 * Bundle a guest widget fixture (TS using the real ext-apps App SDK) into a
 * self-contained browser IIFE, then wrap it as widget HTML. Using the real
 * guest SDK exercises the actual ui/initialize handshake against the harness's
 * production host bridge.
 */
async function bundleGuest(source: string): Promise<string> {
  const r = await build({
    stdin: { contents: source, resolveDir: process.cwd(), loader: "ts" },
    bundle: true,
    format: "iife",
    platform: "browser",
    target: "es2022",
    write: false,
    logLevel: "silent",
  });
  return r.outputFiles[0].text;
}

function guestHtml(js: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"></head><body><script>${js}</script></body></html>`;
}

// A guest that completes the handshake and renders a clickable button whose
// center sits at the workspace app-panel center (960,420). Clicking it calls a server tool.
const BUTTON_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-button", version: "1.0.0" });
(async () => {
  await app.connect();
  const b = document.createElement("button");
  b.id = "ok";
  b.textContent = "Reserve seat";
  b.style.cssText = "position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:200px;height:60px;font-size:18px";
  b.addEventListener("click", () => {
    app.callServerTool({ name: "reserve", arguments: { seat: 12 } }).catch(() => {});
  });
  document.body.appendChild(b);
})();
`;

// A guest that completes the handshake but paints nothing -> blank_screenshot.
const BLANK_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-blank", version: "1.0.0" });
app.connect().catch(() => {});
`;

// A guest that handshakes immediately but only PAINTS after a delay — mimics a
// data/CDN-driven widget (e.g. Excalidraw) that finishes loading well after the
// bridge handshake completes. The blank-first-frame must not classify as blank.
const DELAYED_PAINT_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-delayed", version: "1.0.0" });
(async () => {
  await app.connect();
  await new Promise((r) => setTimeout(r, 600));
  const d = document.createElement("div");
  d.textContent = "painted late";
  d.style.cssText = "font-size:40px;padding:60px";
  document.body.appendChild(d);
})();
`;

// Plain HTML with no guest SDK: paints text but never handshakes -> bridge_timeout.
const STATIC_NO_BRIDGE_HTML = `<!doctype html><html><head><meta charset="utf-8"></head><body><p style="font-size:24px;padding:20px">Static content, no bridge handshake</p></body></html>`;

// A guest exercising scripted interaction steps: a text input (by testId), a
// "Save" button (by role+name) that reveals "Saved!" text and calls a server
// tool. Drives the runScriptedStep selector + assertion paths.
const SCRIPTED_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-scripted", version: "1.0.0" });
(async () => {
  await app.connect();
  const input = document.createElement("input");
  input.setAttribute("data-testid", "name");
  input.style.cssText = "display:block;font-size:18px;margin:20px";
  document.body.appendChild(input);

  const status = document.createElement("div");
  status.id = "status";
  status.style.cssText = "font-size:24px;padding:20px";
  document.body.appendChild(status);

  const btn = document.createElement("button");
  btn.textContent = "Save";
  btn.style.cssText = "font-size:18px;padding:10px;margin:20px";
  btn.addEventListener("click", () => {
    status.textContent = "Saved!";
    app.callServerTool({ name: "persist", arguments: {} }).catch(() => {});
  });
  document.body.appendChild(btn);
})();
`;

// A guest whose button sends a `ui/message` follow-up (the MCP Apps affordance
// for a widget to add a user message to the chat). Drives the harness's
// onSendFollowUp capture path.
const FOLLOWUP_GUEST_SRC = `
import { App } from "@modelcontextprotocol/ext-apps";
const app = new App({ name: "fixture-followup", version: "1.0.0" });
(async () => {
  await app.connect();
  const btn = document.createElement("button");
  btn.textContent = "Show cart";
  btn.style.cssText = "font-size:18px;padding:10px;margin:20px";
  btn.addEventListener("click", () => {
    app.sendMessage({
      role: "user",
      content: [{ type: "text", text: "Show my cart" }],
    }).catch(() => {});
  });
  document.body.appendChild(btn);
})();
`;

let buttonHtml = "";
let blankHtml = "";
let delayedHtml = "";
let scriptedHtml = "";
let followupHtml = "";

beforeAll(async () => {
  buttonHtml = guestHtml(await bundleGuest(BUTTON_GUEST_SRC));
  blankHtml = guestHtml(await bundleGuest(BLANK_GUEST_SRC));
  delayedHtml = guestHtml(await bundleGuest(DELAYED_PAINT_GUEST_SRC));
  scriptedHtml = guestHtml(await bundleGuest(SCRIPTED_GUEST_SRC));
  followupHtml = guestHtml(await bundleGuest(FOLLOWUP_GUEST_SRC));
}, 60_000);

const harnesses: McpAppBrowserHarness[] = [];
function makeHarness(
  overrides: Partial<McpAppBrowserHarnessOptions> = {}
): McpAppBrowserHarness & { calls: Array<{ name: string }> } {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const callTool = vi.fn(
    async (_serverId: string, name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return { content: [{ type: "text", text: "ok" }] };
    }
  );
  const h = new McpAppBrowserHarness({
    callTool,
    readResource: vi.fn(),
    // Small paintTimeoutMs keeps the genuinely-blank fixture fast (it waits the
    // whole paint budget before concluding blank).
    budgets: {
      renderTimeoutMs: 1200,
      settleTimeoutMs: 1200,
      paintTimeoutMs: 800,
    },
    ...overrides,
  }) as McpAppBrowserHarness & { calls: typeof calls };
  h.calls = calls;
  harnesses.push(h);
  return h;
}

afterEach(async () => {
  while (harnesses.length) {
    await harnesses.pop()!.dispose();
  }
});

// Render/interaction/CSP suites below launch a real Chromium; run them only
// where one is installed (CI + the hosted image), skip in browser-less envs.
// The "Chromium gating" suite is intentionally NOT gated — it mocks the
// missing-binary path and must always run.
const CHROMIUM_AVAILABLE = await isChromiumInstalled();

describe("McpAppBrowserHarness — Chromium gating", () => {
  it("records browser_unavailable when Chromium is not installed", async () => {
    // Force the binary-missing path by overriding the launcher loader.
    class NoChromiumHarness extends McpAppBrowserHarness {
      protected async loadChromium() {
        return {
          executablePath: () => "/nonexistent/path/to/chromium",
          launch: async () => {
            throw new Error("should not launch");
          },
        } as never;
      }
    }
    const h = new NoChromiumHarness({
      callTool: async () => ({ content: [] }),
      readResource: vi.fn(),
    });
    harnesses.push(h);
    const obs = await h.renderWidget({
      toolCallId: "tc-x",
      toolName: "show",
      serverId: "s1",
      html: "<html><body>hi</body></html>",
    });
    expect(obs.status).toBe("browser_unavailable");
    expect(ChromiumNotInstalledError).toBeTypeOf("function");
  });
});

describe("McpAppBrowserHarness — collectVideo (fail-soft + idempotent)", () => {
  it("returns null when the harness never launched, and stays a no-op", async () => {
    const h = new McpAppBrowserHarness({
      callTool: async () => ({ content: [] }),
      readResource: vi.fn(),
    });
    harnesses.push(h);
    // No render → no page/video → null, never throws.
    expect(await h.collectVideo()).toBeNull();
    // Memoized: a second call (and a later dispose) is a safe no-op.
    expect(await h.collectVideo()).toBeNull();
    await expect(h.dispose()).resolves.toBeUndefined();
    expect(await h.collectVideo()).toBeNull();
  });
});

describe.skipIf(!CHROMIUM_AVAILABLE)("McpAppBrowserHarness — render classification", () => {
  it("classifies a handshaking, painting widget as rendered", async () => {
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "tc-1",
      toolName: "show_seats",
      serverId: "s1",
      html: buttonHtml,
      resourceUri: "ui://widget/seats",
    });
    expect(obs.status).toBe("rendered");
    expect(obs.bridgeInitialized).toBe(true);
    expect(obs.screenshotBase64 && obs.screenshotBase64.length).toBeGreaterThan(
      0
    );
    // screenshot within the byte budget (256 KiB default).
    const bytes = Buffer.from(obs.screenshotBase64!, "base64").byteLength;
    expect(bytes).toBeLessThanOrEqual(256 * 1024);
  }, 30_000);

  it("records a .webm and collectVideo returns its non-empty bytes", async () => {
    // The ONLY test that exercises the real Playwright close-then-read ordering
    // in collectVideo (capture video ref → close context to flush → readFile).
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "tc-vid",
      toolName: "show_seats",
      serverId: "s1",
      html: buttonHtml,
      resourceUri: "ui://widget/seats",
    });
    expect(obs.status).toBe("rendered");

    const video = await h.collectVideo();
    expect(video).not.toBeNull();
    expect(video!.byteLength).toBeGreaterThan(0);
    // WebM/Matroska EBML magic — proves a real, decodable container was flushed.
    expect(Array.from(video!.subarray(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);

    // Idempotent: a second call returns the cached bytes (context already closed).
    const again = await h.collectVideo();
    expect(again).toEqual(video);
  }, 30_000);

  it("classifies static HTML that never handshakes as bridge_timeout", async () => {
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "tc-2",
      toolName: "static",
      serverId: "s1",
      html: STATIC_NO_BRIDGE_HTML,
    });
    expect(obs.status).toBe("bridge_timeout");
    expect(obs.bridgeInitialized).toBe(false);
  }, 30_000);

  it("classifies a handshaking-but-empty widget as blank_screenshot", async () => {
    const h = makeHarness();
    const obs = await h.renderWidget({
      toolCallId: "tc-3",
      toolName: "blank",
      serverId: "s1",
      html: blankHtml,
    });
    expect(obs.status).toBe("blank_screenshot");
    expect(obs.bridgeInitialized).toBe(true);
  }, 30_000);

  it("still classifies blank when the settle wait can outlast the paint budget", async () => {
    // paintTimeoutMs <= settleTimeoutMs: the upfront networkidle wait could
    // consume the whole budget. The paint poll must still run at least once and
    // decide on a real frame — otherwise a blank widget falls through to
    // "rendered". (Pins the Bugbot "paint deadline before polling" fix.)
    const h = makeHarness({
      budgets: {
        renderTimeoutMs: 1200,
        settleTimeoutMs: 1200,
        paintTimeoutMs: 1,
      },
    });
    const obs = await h.renderWidget({
      toolCallId: "tc-3b",
      toolName: "blank",
      serverId: "s1",
      html: blankHtml,
    });
    expect(obs.status).toBe("blank_screenshot");
    expect(obs.bridgeInitialized).toBe(true);
  }, 30_000);

  it("waits for a late paint instead of snapshotting a blank first frame", async () => {
    // The widget handshakes immediately but only paints ~600ms later. Sampling
    // blankness the instant the bridge handshakes (the old behavior) would
    // mislabel it blank_screenshot; the paint budget must let it settle so a
    // data/CDN-driven widget isn't a false negative based on load timing.
    const h = makeHarness({
      budgets: {
        renderTimeoutMs: 1500,
        settleTimeoutMs: 1200,
        paintTimeoutMs: 3000,
      },
    });
    const obs = await h.renderWidget({
      toolCallId: "tc-late",
      toolName: "late",
      serverId: "s1",
      html: delayedHtml,
    });
    expect(obs.status).toBe("rendered");
    expect(obs.bridgeInitialized).toBe(true);
  }, 30_000);

  it("tears down a non-kept widget before mounting the next one", async () => {
    const h = makeHarness();
    // First widget rendered without keepMounted -> must be torn down in-page.
    const first = await h.renderWidget({
      toolCallId: "seq-1",
      toolName: "first",
      serverId: "s1",
      html: buttonHtml,
    });
    expect(first.status).toBe("rendered");
    expect(h.hasRenderedWidget()).toBe(false);

    // A second render in the same page mounts cleanly (prior bridge disposed).
    const second = await h.renderWidget({
      toolCallId: "seq-2",
      toolName: "second",
      serverId: "s1",
      html: buttonHtml,
      keepMounted: true,
    });
    expect(second.status).toBe("rendered");
    expect(h.hasRenderedWidget()).toBe(true);
    const page = (h as unknown as { page: import("playwright").Page }).page;
    expect(await page.locator("[data-host-workspace-app-panel] iframe").count()).toBe(1);
    expect(await page.locator("iframe").count()).toBe(1);
    expect(await page.locator("[data-widget-placeholder]").count()).toBe(1);
    expect(await page.locator("h1, ol").count()).toBe(0);
    const panelBox = await page.locator("[data-host-workspace-app-panel]").boundingBox();
    expect(panelBox?.x).toBeGreaterThan(600);
    expect(panelBox?.width).toBeLessThan(650);

  }, 30_000);

  it("reports screenshot_failed when the frame can't fit the byte budget", async () => {
    // A 1-byte cap is unsatisfiable even at the lowest JPEG quality, so
    // captureScreenshot throws and the render fails closed rather than emit an
    // oversized image.
    const h = makeHarness({
      budgets: {
        renderTimeoutMs: 1200,
        settleTimeoutMs: 600,
        screenshotMaxBytes: 1,
      },
    });
    const obs = await h.renderWidget({
      toolCallId: "tiny-1",
      toolName: "show_seats",
      serverId: "flights",
      html: buttonHtml,
      keepMounted: true,
    });
    expect(obs.status).toBe("screenshot_failed");
    expect(obs.screenshotBase64).toBeUndefined();
    // A failed render is not kept mounted.
    expect(h.getMountedWidgetId()).toBeNull();
    expect(h.hasRenderedWidget()).toBe(false);
  }, 30_000);
});

describe.skipIf(!CHROMIUM_AVAILABLE)("McpAppBrowserHarness — interaction", () => {
  it("dispatches a widget-initiated tools/call from a click", async () => {
    const h = makeHarness();
    const render = await h.renderWidget({
      toolCallId: "tc-int",
      toolName: "show_seats",
      serverId: "flights",
      html: buttonHtml,
      keepMounted: true,
    });
    expect(render.status).toBe("rendered");
    expect(h.hasRenderedWidget()).toBe(true);

    const result = await h.executeAction({
      toolCallId: "tc-int",
      action: { action: "left_click", coordinate: [960, 420] },
    });

    expect(result.widgetToolCalls.length).toBe(1);
    expect(result.widgetToolCalls[0]).toMatchObject({
      name: "reserve",
      ok: true,
    });
    expect(
      result.screenshotBase64 && result.screenshotBase64.length
    ).toBeGreaterThan(0);
    // dispatched through the injected callTool with the widget's serverId.
    expect(h.calls).toEqual([{ name: "reserve", args: { seat: 12 } }]);
  }, 30_000);

  it("returns 'no_rendered_widget' when acting on an unmounted tool call", async () => {
    const h = makeHarness();
    // Launch via a cheap render so the page exists, but don't keep it mounted.
    await h.renderWidget({
      toolCallId: "tc-gone",
      toolName: "show",
      serverId: "s1",
      html: blankHtml,
    });
    const result = await h.executeAction({
      toolCallId: "tc-gone",
      action: { action: "screenshot" },
    });
    expect(result.note).toBe("no_rendered_widget");
    expect(result.widgetToolCalls).toEqual([]);
  }, 30_000);

  it("drops the prior kept widget's mount on a second kept render", async () => {
    const h = makeHarness();
    await h.renderWidget({
      toolCallId: "kept-1",
      toolName: "first",
      serverId: "s1",
      html: buttonHtml,
      keepMounted: true,
    });
    await h.renderWidget({
      toolCallId: "kept-2",
      toolName: "second",
      serverId: "s1",
      html: buttonHtml,
      keepMounted: true,
    });
    // The page shows only kept-2 now; acting on kept-1 must NOT drive it.
    const stale = await h.executeAction({
      toolCallId: "kept-1",
      action: { action: "left_click", coordinate: [960, 420] },
    });
    expect(stale.note).toBe("no_rendered_widget");
    // kept-2 is the live widget.
    const live = await h.executeAction({
      toolCallId: "kept-2",
      action: { action: "left_click", coordinate: [960, 420] },
    });
    expect(live.widgetToolCalls.map((c) => c.name)).toEqual(["reserve"]);
  }, 30_000);

  it("force-dismisses the widget once the per-widget step cap is reached", async () => {
    const h = makeHarness({
      budgets: {
        renderTimeoutMs: 1200,
        settleTimeoutMs: 600,
        maxBrowserStepsPerWidget: 1,
      },
    });
    const render = await h.renderWidget({
      toolCallId: "cap-1",
      toolName: "show_seats",
      serverId: "flights",
      html: buttonHtml,
      keepMounted: true,
    });
    expect(render.status).toBe("rendered");
    // getMountedWidgetId is the single source of truth for the live widget.
    expect(h.getMountedWidgetId()).toBe("cap-1");

    // First action consumes the only allowed step.
    const first = await h.executeAction({
      toolCallId: "cap-1",
      action: { action: "left_click", coordinate: [960, 420] },
    });
    expect(first.note).toBeUndefined();

    // Second action is over the step cap -> force-dismiss + distinct note.
    const second = await h.executeAction({
      toolCallId: "cap-1",
      action: { action: "screenshot" },
    });
    expect(second.note).toBe("step_budget_exceeded");
    // The widget is torn down: no longer live, and further actions no-op.
    expect(h.getMountedWidgetId()).toBeNull();
    expect(h.hasRenderedWidget()).toBe(false);
    const third = await h.executeAction({
      toolCallId: "cap-1",
      action: { action: "screenshot" },
    });
    expect(third.note).toBe("no_rendered_widget");
  }, 30_000);
});

describe.skipIf(!CHROMIUM_AVAILABLE)("McpAppBrowserHarness — unmount network-allowance lifecycle", () => {
  const sourcesOf = (h: McpAppBrowserHarness) =>
    (h as unknown as { widgetCspSources: string[] }).widgetCspSources;

  it("keeps the live widget's declared origins when a STALE tool-call is dismissed", async () => {
    const h = makeHarness();
    await h.renderWidget({
      toolCallId: "live-1",
      toolName: "show",
      serverId: "srv",
      html: buttonHtml,
      cspMeta: { connect_domains: ["https://api.allowed.invalid"] },
      keepMounted: true,
    });
    expect(h.getMountedWidgetId()).toBe("live-1");
    expect(sourcesOf(h)).toContain("https://api.allowed.invalid");

    // Dismissing a tool-call that is NOT the live mount (e.g. a carried id that
    // was already replaced) must not strip the current widget's allowances —
    // otherwise its subsequent subresource fetches abort at the route gate.
    await h.dismissWidget("stale-never-mounted");
    expect(h.getMountedWidgetId()).toBe("live-1");
    expect(sourcesOf(h)).toContain("https://api.allowed.invalid");

    // Dismissing the actual live widget DOES clear them (fail closed).
    await h.dismissWidget("live-1");
    expect(h.getMountedWidgetId()).toBeNull();
    expect(sourcesOf(h)).toEqual([]);
  }, 30_000);
});

