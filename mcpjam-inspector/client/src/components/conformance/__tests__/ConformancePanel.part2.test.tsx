import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  act,
  render,
  renderHook,
  screen,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import type {
  MCPConformanceResult,
  MCPAppsConformanceResult,
  MCPTasksConformanceResult,
  ConformanceResult as OAuthConformanceResult,
} from "@mcpjam/sdk";
import type { ServerWithName } from "@/hooks/use-app-state";

const { enabledFlags } = vi.hoisted(() => ({
  enabledFlags: new Set<string>(),
}));

vi.mock("posthog-js/react", () => ({
  useFeatureFlagEnabled: (key: string) => enabledFlags.has(key),
}));

// Home cards subscribe to each run for suite scores. These tests render
// the home without a Convex client, so the suite rows stay empty.
vi.mock("convex/react", () => ({
  useQuery: (_query: unknown, args: Record<string, unknown> | "skip") =>
    args !== "skip" && args.protocolVersion ? { page: [] } : undefined,
}));

vi.mock("../PersistConformanceRun", () => ({ PersistConformanceRun: () => null }));

const mockRunProtocol = vi.fn();
const mockRunApps = vi.fn();
const mockRunTasks = vi.fn();
const mockStartOAuth = vi.fn();
const mockSubmitCode = vi.fn();
const mockCompleteOAuth = vi.fn();

vi.mock("@/lib/apis/conformance-connection-api", () => ({
  checkConformanceConnection: vi.fn(
    async (_server: string, version: string) => ({
      status: "ready",
      protocolVersion: version === "auto" ? "2025-11-25" : version,
    }),
  ),
}));

vi.mock("@/lib/apis/mcp-conformance-api", () => ({
  cancelOAuthConformance: vi.fn(async () => ({ success: true })),
  runProtocolConformance: (...args: unknown[]) => mockRunProtocol(...args),
  runAppsConformance: (...args: unknown[]) => mockRunApps(...args),
  runTasksConformance: (...args: unknown[]) => mockRunTasks(...args),
  startOAuthConformance: (...args: unknown[]) => mockStartOAuth(...args),
  submitOAuthConformanceCode: (...args: unknown[]) => mockSubmitCode(...args),
  completeOAuthConformance: (...args: unknown[]) => mockCompleteOAuth(...args),
}));

// Group scheduling and aggregation are covered by run-task-conformance-groups.test.ts.
// These panel tests supply the completed suite report.
vi.mock("@/hooks/run-task-conformance-groups", () => ({
  runTaskConformanceGroups: async (
    server: string,
    options: Record<string, unknown>,
    _isActive: () => boolean,
    remainingBudget: () => Record<string, unknown>,
  ) => (await mockRunTasks(server, { ...options, ...remainingBudget() })).result,
}));

// Step 2 lists a server's tools for the checks that must call one.
const mockListTools = vi.fn(async () => ({ tools: [] as unknown[] }));
vi.mock("@/lib/apis/mcp-tools-api", () => ({
  listTools: (...args: unknown[]) => mockListTools(...args),
}));

vi.mock("@/components/oauth/utils", () => ({
  deriveOAuthProfileFromServer: () => ({
    serverUrl: "https://test.com",
    clientId: "",
    clientSecret: "",
    scopes: "",
    customHeaders: [],
    protocolVersion: "2025-11-25",
    registrationStrategy: "cimd",
  }),
}));

import { cancelOAuthConformance } from "@/lib/apis/mcp-conformance-api";
import { useConformanceRun } from "@/hooks/use-conformance-run";
import { checkConformanceConnection } from "@/lib/apis/conformance-connection-api";
import { toast } from "@/lib/toast";
import { MCP_TASKS_CHECK_IDS, TASKS_CHECK_CATALOG } from "@mcpjam/sdk/browser";
import { OAUTH_CATALOG } from "../conformance-catalogs";
import { ConformanceTab } from "../ConformanceTab";
import { useConformanceRunRequest } from "../conformance-run-request";
import {
  ConformanceServerPicker,
  ProtocolVersionSelect,
  RUN_LABEL,
} from "../ConformancePageChrome";
import { notApplicableSubtitle, SUITE_COPY } from "../conformance-ui";

/** A tool option: its name, then its safety badge. */
const toolOption = (name: string, tag: string) =>
  new RegExp(`^${name}\\s*·\\s*${tag}$`);

function createProtocolResult(
  overrides: Partial<MCPConformanceResult> = {},
): MCPConformanceResult {
  return {
    passed: true,
    serverUrl: "https://example.com/mcp",
    summary: "Protocol summary",
    durationMs: 5,
    checks: [],
    categorySummary: {
      core: { total: 0, passed: 0, failed: 0, skipped: 0 },
      protocol: { total: 0, passed: 0, failed: 0, skipped: 0 },
      tools: { total: 0, passed: 0, failed: 0, skipped: 0 },
      prompts: { total: 0, passed: 0, failed: 0, skipped: 0 },
      resources: { total: 0, passed: 0, failed: 0, skipped: 0 },
      security: { total: 0, passed: 0, failed: 0, skipped: 0 },
      transport: { total: 0, passed: 0, failed: 0, skipped: 0 },
    },
    ...overrides,
  };
}

function createAppsResult(
  overrides: Partial<MCPAppsConformanceResult> = {},
): MCPAppsConformanceResult {
  return {
    passed: true,
    target: "https://example.com/mcp",
    summary: "Apps summary",
    durationMs: 5,
    checks: [],
    categorySummary: {
      tools: { total: 0, passed: 0, failed: 0, skipped: 0 },
      resources: { total: 0, passed: 0, failed: 0, skipped: 0 },
    },
    discovery: {
      toolCount: 0,
      uiToolCount: 0,
      listedResourceCount: 0,
      listedUiResourceCount: 0,
      checkedUiResourceCount: 0,
    },
    ...overrides,
  };
}

function createTasksResult(
  overrides: Partial<MCPTasksConformanceResult> = {},
): MCPTasksConformanceResult {
  return {
    passed: true,
    target: "https://example.com/mcp",
    summary: "Tasks summary",
    durationMs: 5,
    checks: [],
    categorySummary: {
      dispatch: { total: 0, passed: 0, failed: 0, skipped: 0 },
      creation: { total: 0, passed: 0, failed: 0, skipped: 0 },
      lifecycle: { total: 0, passed: 0, failed: 0, skipped: 0 },
    },
    discovery: {
      protocolVersion: "2026-07-28",
      wire: "extension",
      toolCount: 1,
      taskCapableToolCount: 0,
    },
    ...overrides,
  };
}

function createOAuthResult(
  overrides: Partial<OAuthConformanceResult> = {},
): OAuthConformanceResult {
  return {
    passed: true,
    outcome: "passed",
    protocolVersion: "2025-11-25",
    registrationStrategy: "cimd",
    serverUrl: "https://example.com/mcp",
    summary: "OAuth summary",
    durationMs: 5,
    steps: [],
    ...overrides,
  };
}

function setupSuccessfulRunMocks({
  protocol = createProtocolResult(),
  apps = createAppsResult(),
  oauth = createOAuthResult(),
}: {
  protocol?: MCPConformanceResult;
  apps?: MCPAppsConformanceResult;
  oauth?: OAuthConformanceResult;
} = {}) {
  mockRunProtocol.mockResolvedValue({ success: true, result: protocol });
  mockRunApps.mockResolvedValue({ success: true, result: apps });
  mockRunTasks.mockResolvedValue({
    success: true,
    result: createTasksResult(),
  });
  mockStartOAuth.mockResolvedValue({ phase: "complete", result: oauth });
}

function clickRow(title: string) {
  const button = screen.getByText(title).closest("button");
  expect(button).not.toBeNull();
  fireEvent.click(button!);
}

/**
 * Before a run the header and the pre-run prompt both offer Run; either starts
 * it. With a server list, Run opens the setup steps first: continue through
 * both, unless step 1 cannot continue.
 */
async function clickRun() {
  // After a run the run header offers "Run again" instead.
  fireEvent.click(screen.getAllByRole("button", { name: RUN_OR_AGAIN })[0]);
  const next = screen.queryByRole("button", { name: "Continue" });
  if (!next) return;
  if (screen.queryByText(/Finding a protocol version|Connecting with/))
    await waitFor(() => expect(next).toBeEnabled());
  if ((next as HTMLButtonElement).disabled) return;
  fireEvent.click(next);
  fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
}

async function continueSetup() {
  const next = screen.getByRole("button", { name: "Continue" });
  await waitFor(() => expect(next).toBeEnabled());
  fireEvent.click(next);
  // Counts that hang on the server's tools wait for the list to land.
  await waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
}

/** Starts a run and waits until no suite is still running. */
async function runToCompletion() {
  await clickRun();
  // A run from the setup steps starts a tick later, on the run's own page.
  await screen.findByRole("button", {
    name: /^(Run again|Running\.\.\.|Connecting\.\.\.)$/,
  });
  await waitFor(() => {
    expect(screen.queryByText("RUNNING")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: RUN_OR_AGAIN })[0],
    ).toBeEnabled();
  });
}

const RUN_OR_AGAIN = new RegExp(`^(${RUN_LABEL}|Run again)$`);

/** Step 1's server picker, named by its label and then its value. */
const SERVER_FIELD =
  /^Choose the server you want to test for protocol conformance/;

/** A server's row in the open picker: its name, not its Connect. */
function serverRow(name: string) {
  return within(screen.getByRole("dialog"))
    .getAllByRole("button", { name: new RegExp(`${name}$`) })
    .find((button) => !button.getAttribute("aria-label")?.startsWith("Connect"))!;
}

/** A suite's input badge: "optional" is set in its own element. */
function inputBadge(text: string) {
  return (_: string, element: Element | null) =>
    element?.tagName === "SPAN" && element.textContent === text;
}

/** A suite's header row, found by its description (unique, unlike titles). */
function suiteHeader(suite: keyof typeof SUITE_COPY) {
  // A suite that applied to nothing says so in place of its description.
  const button = (
    screen.queryByText(SUITE_COPY[suite].description) ??
    screen.getByText(notApplicableSubtitle(SUITE_COPY[suite].title))
  ).closest("button");
  expect(button).not.toBeNull();
  return button!;
}

/**
 * Collapsed content stays mounted so it can slide shut, marked `inert`
 * instead; "hidden" means inside an inert subtree, not absent.
 */
function isCollapsed(element: HTMLElement) {
  return element.closest("[inert]") !== null;
}

function createDeferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createHttpServer(
  overrides: Partial<ServerWithName> = {},
): ServerWithName {
  return {
    name: "http-server",
    lastConnectionTime: new Date(),
    connectionStatus: "connected",
    enabled: true,
    retryCount: 0,
    config: {
      url: "https://example.com/mcp",
      timeout: 30000,
    },
    ...overrides,
  };
}

const createRunListItem = (id: string) => ({
  _id: id,
  projectId: "proj_1",
  targetKind: "server",
  targetKey: `server:${id}`,
  serverId: id,
  source: "ui",
  verification: "mcpjam_verified" as const,
  status: "completed",
  outcome: "passed" as const,
  incompleteReason: null,
  score: 100,
  applicable: 3,
  passed: 3,
  failed: 0,
  couldNotRun: 0,
  requestedSuites: ["protocol"],
  protocolVersion: "2025-11-25",
  actorLabel: null,
  ciMetadata: null,
  createdAt: Date.UTC(2026, 9, 28, 12),
  completedAt: null,
  durationMs: null,
  sharingEnabled: false,
});

function createStdioServer(
  overrides: Partial<ServerWithName> = {},
): ServerWithName {
  return {
    name: "stdio-server",
    lastConnectionTime: new Date(),
    connectionStatus: "connected",
    enabled: true,
    retryCount: 0,
    config: {
      command: "node",
      args: ["server.js"],
    },
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  enabledFlags.clear();
  // These tests cover the update check and its answers; one below turns it off.
  enabledFlags.add("conformance-tasks-update-check");
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("ConformanceTab (part 2)", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });



  it("shows a pooled score headline with denominator, and readiness advice worth 0 points", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Ping.",
            status: "passed",
            durationMs: 1,
          },
          {
            id: "tools-list",
            category: "tools",
            title: "Tools List",
            description: "List tools.",
            status: "skipped",
            skipReason: "not-applicable",
            durationMs: 0,
          },
        ],
        protocolVersion: "2025-11-25",
        readiness: [
          {
            id: "readiness-deprecated-feature-use",
            title: "Deprecated Feature Use",
            severity: "warning",
            specStrength: "Deprecation Notice",
            message: "Cacheable results advertise ttlMs: 0",
          },
        ],
      } as Partial<MCPConformanceResult>),
      apps: createAppsResult({
        checks: [
          {
            id: "ui-tools-present",
            category: "tools",
            title: "UI Tools Present",
            description: "ui",
            status: "passed",
            durationMs: 1,
          },
        ],
      }),
      oauth: createOAuthResult({
        steps: [
          {
            step: "request_without_token",
            title: "Initial MCP Request",
            summary: "first",
            status: "passed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
          },
        ],
      }),
    });
    mockRunTasks.mockResolvedValue({
      success: true,
      result: createTasksResult({
        checks: [
          {
            id: "tasks-invalid-task-id-rejected",
            category: "lifecycle",
            title: "Invalid Task Id Rejected",
            description: "unknown task id",
            status: "passed",
            durationMs: 1,
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // Pooled: 4/4 applicable across the suites = 100. The deprecation advisory
    // from protocol readiness is listed but worth 0 points.
    expect(screen.getAllByText("100").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("Conformant, with guidance.")).toBeInTheDocument();
    // The denominator travels with the number.
    expect(screen.getByText("4/4")).toBeInTheDocument();

    // The advisory sits in the one container above the
    // suites, closed with a count until opened.
    const advice = screen.getByRole("button", {
      name: /^Additional enhancements/,
    });
    expect(advice).toHaveAttribute("aria-expanded", "false");
    expect(within(advice).getByText("1")).toBeInTheDocument();
    fireEvent.click(advice);
    const row = screen.getByText("Deprecated Feature Use").closest("li")!;
    expect(row).toHaveTextContent(
      "Suggested (Deprecated) Protocol Deprecated Feature Use",
    );
  });


  it("opens the setup steps on arrival with ?setup=1", () => {
    window.history.replaceState(null, "", "/conformance?setup=1");
    render(
      <ConformanceTab
        server={createHttpServer({ name: "removed" })}
        servers={[]}
        onSelectServer={vi.fn()}
      />,
    );
    expect(
      screen.getByText("Add a server to run conformance checks."),
    ).toBeInTheDocument();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    expect(window.location.search).toBe("");
  });


  it("returns to the server last selected here when it is still connected", () => {
    window.localStorage.setItem("mcpjam.conformance.lastServer.v1", "beta");
    const onSelectServer = vi.fn();
    // A selection that is not connected is not one this page can run.
    render(
      <ConformanceTab
        server={createHttpServer({ name: "gamma" })}
        servers={[
          createHttpServer({ name: "alpha" }),
          createHttpServer({ name: "beta" }),
        ]}
        onSelectServer={onSelectServer}
      />,
    );
    expect(onSelectServer).toHaveBeenCalledWith("beta");
  });


  it("stays on a reconnecting selection while another server is connected", () => {
    window.localStorage.setItem("mcpjam.conformance.lastServer.v1", "alpha");
    const onSelectServer = vi.fn();
    render(
      <ConformanceTab
        server={createHttpServer({
          name: "alpha",
          connectionStatus: "connecting",
        })}
        servers={[createHttpServer({ name: "beta" })]}
        onSelectServer={onSelectServer}
      />,
    );

    expect(onSelectServer).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem("mcpjam.conformance.lastServer.v1"),
    ).toBe("alpha");
  });


  it("prefers a connected server over the first when nothing is remembered", () => {
    const onSelectServer = vi.fn();
    render(
      <ConformanceTab
        server={null}
        servers={[
          createHttpServer({ name: "alpha", connectionStatus: "disconnected" }),
          createHttpServer({ name: "beta" }),
        ]}
        onSelectServer={onSelectServer}
      />,
    );
    expect(onSelectServer).toHaveBeenCalledWith("beta");
  });


  it("lists each suite's checks in step 2, and Back keeps step 1's picks", async () => {
    const user = userEvent.setup();
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await user.click(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    );
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));
    await continueSetup();

    expect(
      screen.getByRole("heading", { name: "Set what you'd like to test" }),
    ).toBeInTheDocument();
    const oauth = screen.getByRole("button", {
      name: /^OAuth.*checks selected$/,
    });
    expect(oauth).toHaveTextContent(/\d+\/\d+ checks selected/);
    expect(oauth).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(oauth);
    expect(oauth).toHaveAttribute("aria-expanded", "true");
    // The open suite lists its checks under the same count. OAuth runs as
    // one flow, so a check's box says whether it COUNTS: unchecked, it still
    // runs, unscored.
    const count = oauth.textContent?.match(/(\d+)\/\d+ checks selected/)?.[1];
    const oauthRow = oauth.parentElement!.parentElement!;
    expect(
      within(oauthRow).getByText(
        `${count} checks in this suite. They run together as one sign-in flow, so an unchecked check still runs but does not count toward the score.`,
      ),
    ).toBeInTheDocument();
    const oauthBox = within(oauthRow).getByRole("checkbox", {
      name: "Run OAuth",
    });
    // The OAuth advice has its own box, covered by the suite's.
    const issAdvice = within(oauthRow).getByRole("checkbox", {
      name: "Run Authorization Response iss",
    });
    const oauthChecks = within(oauthRow)
      .getAllByRole("checkbox")
      .filter((box) => box !== oauthBox && box !== issAdvice);
    expect(oauthChecks).toHaveLength(Number(count));
    for (const box of oauthChecks) {
      expect(box).toBeEnabled();
      expect(box).toHaveAttribute("data-state", "checked");
    }
    fireEvent.click(oauthChecks[0]!);
    expect(oauthChecks[0]).toHaveAttribute("data-state", "unchecked");
    // No in-between state: the suite's box is checked only with every check.
    expect(oauthBox).toHaveAttribute("data-state", "unchecked");
    expect(oauth).toHaveTextContent(
      `${Number(count) - 1}/${count} checks selected`,
    );
    // The suite's box puts every check back, then leaves the flow out.
    fireEvent.click(oauthBox);
    expect(oauthChecks[0]).toHaveAttribute("data-state", "checked");
    fireEvent.click(oauthBox);
    for (const box of oauthChecks) {
      expect(box).toHaveAttribute("data-state", "unchecked");
    }
    expect(issAdvice).toHaveAttribute("data-state", "unchecked");
    expect(issAdvice).toBeDisabled();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    ).toHaveTextContent("Protocol · 2026-07-28");
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });


  it("starts the server a saved run's Run again names, with its defaults, once", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        serverDefaults={{ alpha: { tasks: [], oauth: false } }}
      />,
    );

    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(1));
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
    // Dropped, so a refresh does not run it again.
    expect(window.location.search).toBe("");
  });


  it("keeps the selected suites when an unsaved server runs again", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const load = vi.fn();
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        isSavedServer={() => false}
        onLoadServerDefaults={load}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    for (const suite of ["Apps", "Tasks", "OAuth"]) {
      fireEvent.click(
        await screen.findByRole("checkbox", { name: `Run ${suite}` }),
      );
    }
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(2));
    expect(mockRunApps).not.toHaveBeenCalled();
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
  });


  it("does not run with guessed defaults after a failed read and offers Retry", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({
        selection: { tasks: [], oauth: false },
        inputs: {},
      });
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={load}
      />,
    );
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load your saved inputs. Try again.",
    );
    for (const button of screen.getAllByRole("button", { name: RUN_OR_AGAIN }))
      expect(button).toBeDisabled();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    fireEvent.click(retry);
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(1));
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledTimes(2);
  });


  it("keeps other servers runnable after a defaults read fails", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    const betaDefaults =
      createDeferred<
        import("@/hooks/use-conformance-server-data").ConformanceDefaults
      >();
    const load = vi.fn(async (name: string) => {
      if (name === "alpha") throw new Error("offline");
      return betaDefaults.promise;
    });
    const props = {
      servers: [alpha, beta],
      onSelectServer: vi.fn(),
      onLoadServerDefaults: load,
      lastRuns: {
        alpha: createRunListItem("srv_a"),
        beta: createRunListItem("srv_b"),
      },
      onViewRun: vi.fn(),
    };
    const { rerender } = render(<ConformanceTab server={alpha} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Run alpha" }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Run alpha" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run beta" })).toBeEnabled();
    for (const button of screen.getAllByRole("button", { name: RUN_LABEL }))
      expect(button).toBeDisabled();
    fireEvent.click(retry);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    await screen.findByRole("button", { name: "Retry" });
    expect(load.mock.calls.map(([name]) => name)).toEqual(["alpha", "alpha"]);
    expect(mockRunProtocol).not.toHaveBeenCalled();

    rerender(<ConformanceTab server={beta} {...props} />);
    for (const button of screen.getAllByRole("button", { name: RUN_LABEL }))
      expect(button).toBeEnabled();
    expect(screen.getByRole("button", { name: "Run alpha" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Run beta" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Run beta" }));
    expect(load).toHaveBeenLastCalledWith("beta");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "Run alpha" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Starting beta" }),
    ).toBeDisabled();
    await act(async () =>
      betaDefaults.resolve({
        selection: { protocol: ["ping"], apps: [], tasks: [], oauth: false },
        inputs: {},
      }),
    );
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith(
        "beta",
        expect.objectContaining({ checkIds: ["ping"] }),
      ),
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    expect(mockRunApps).not.toHaveBeenCalled();
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(props.onSelectServer).toHaveBeenLastCalledWith("beta");
  });


  it("says so, and runs nothing, when Run again names a server it does not offer", async () => {
    setupSuccessfulRunMocks();
    const info = vi.spyOn(toast, "info");
    const alpha = createHttpServer({ name: "alpha" });
    window.history.replaceState(null, "", "/conformance?run=gone");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(info).toHaveBeenCalledWith(
        "gone is not one of this project's servers.",
      ),
    );
    expect(window.location.search).toBe("");
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });


  it("blocks Run and hides a rejected revision only on that server's Overview card", async () => {
    const user = userEvent.setup();
    const server = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    vi.mocked(checkConformanceConnection).mockResolvedValueOnce({
      status: "unsupported",
      protocolVersion: "2026-07-28",
      supportedVersions: ["2025-11-25"],
    });
    render(
      <ConformanceTab
        server={server}
        servers={[server, beta]}
        onSelectServer={vi.fn()}
        lastRuns={{
          alpha: createRunListItem("srv_a"),
          beta: createRunListItem("srv_b"),
        }}
        onViewRun={vi.fn()}
      />,
    );
    const picker = screen.getByRole("combobox", {
      name: "Protocol version for alpha",
    });
    expect(checkConformanceConnection).not.toHaveBeenCalled();
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));

    expect(
      await screen.findByText(
        "alpha doesn’t support 2026-07-28. Server offers: 2025-11-25.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Run alpha" })).toBeDisabled();
    expect(mockRunProtocol).not.toHaveBeenCalled();

    await user.click(picker);
    expect(screen.queryByRole("option", { name: "2026-07-28" })).toBeNull();
    expect(screen.getByRole("option", { name: "2025-06-18" })).toBeVisible();
    await user.click(screen.getByRole("option", { name: "2025-11-25" }));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run alpha" })).toBeEnabled(),
    );
    await user.click(picker);
    expect(screen.queryByRole("option", { name: "2026-07-28" })).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(
      screen.getByRole("combobox", { name: "Protocol version for beta" }),
    );
    expect(screen.getByRole("option", { name: "2026-07-28" })).toBeVisible();
  });

  it.each([
    {
      version: "2025-03-26",
      protocol: ["tools-x-mcp-header-declarations-valid"],
      tasks: [],
    },
    {
      version: "2025-03-26",
      protocol: ["tools-x-mcp-header-declarations-valid"],
      tasks: ["tasks-update-ack-shape"],
    },
    { version: "2026-07-28", protocol: ["ping"], tasks: [] },
  ] as const)("keeps Overview open when saved checks do not apply ($version, $tasks)", async ({ version, protocol, tasks }) => {
    const user = userEvent.setup();
    const error = vi.spyOn(toast, "error");
    enabledFlags.delete("conformance-tasks-update-check");
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        lastRuns={{ alpha: createRunListItem("srv_a") }}
        onViewRun={vi.fn()}
        onLoadServerDefaults={async () => ({
          selection: {
            protocol: [...protocol],
            apps: [],
            tasks: [...tasks],
            oauth: false,
          },
          inputs: {},
        })}
      />,
    );
    const picker = screen.getByRole("combobox", {
      name: "Protocol version for alpha",
    });
    await user.click(picker);
    await user.click(screen.getByRole("option", { name: version }));
    await user.click(screen.getByRole("button", { name: "Run alpha" }));

    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "No selected checks can run on this protocol version. Open Run conformance checks to choose checks.",
      ),
    );
    expect(picker).toBeVisible();
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });


  it("goes back to the server list from the run's Back", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const lastRun = {
      _id: "run_9",
      projectId: "proj_1",
      targetKind: "server",
      targetKey: "server:srv_1",
      serverId: "srv_1",
      source: "ui",
      verification: "mcpjam_verified" as const,
      status: "completed",
      outcome: "passed" as const,
      incompleteReason: null,
      score: 100,
      applicable: 22,
      passed: 22,
      failed: 0,
      couldNotRun: 0,
      requestedSuites: ["protocol"],
      protocolVersion: null,
      actorLabel: null,
      ciMetadata: null,
      createdAt: Date.UTC(2026, 9, 28, 12),
      completedAt: null,
      durationMs: null,
      sharingEnabled: false,
    };
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        history={<p>History table</p>}
        lastRuns={{ alpha: lastRun }}
        onViewRun={vi.fn()}
      />,
    );
    fireEvent.click(
      within(screen.getByRole("list", { name: "Servers" })).getByRole(
        "button",
        { name: "Run alpha" },
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );

    fireEvent.click(screen.getByTestId("conformance-run-back"));

    // The page's home, not the run it just left.
    expect(screen.getByRole("list", { name: "Servers" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });


  it("rolls a Settings change back when its save fails", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    const error = vi.spyOn(toast, "error");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={onSaveServerDefaults}
      />,
    );
    await runToCompletion();
    expect(mockRunTasks).toHaveBeenCalledTimes(1);

    onSaveServerDefaults.mockRejectedValueOnce(
      new Error("[Request ID: abc] Server Error"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
    fireEvent.click(screen.getByRole("checkbox", { name: "Run Tasks" }));

    // A fixed message, not the raw backend error; the box goes back.
    await waitFor(() =>
      expect(error).toHaveBeenCalledWith(
        "Could not save the default checks and inputs. Try again.",
      ),
    );
    // Once the save settles, the boxes show what is saved again. The Tasks
    // checks that need a tool stay unchecked, so the count shows the others.
    // The restored picks list the server's tools again first, so the count
    // is held back ("Counting checks") for a moment before it lands.
    const tasksHeader = () =>
      screen.getByRole("button", {
        name: /^Tasks.*(checks selected|Counting checks)$/,
      });
    await waitFor(
      () =>
        expect(tasksHeader()).toHaveTextContent(
          /(^|\D)[1-9]\d*\/\d+ checks selected/,
        ),
      { timeout: 5000 },
    );

    // Run again does not use the change that was never saved.
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await runToCompletion();
    expect(mockRunTasks).toHaveBeenCalledTimes(2);
    error.mockRestore();
  });


  it("opens step 2 on the Settings defaults, not the last run's picks", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const props = { server: alpha, servers: [alpha], onSelectServer: vi.fn(), onSaveServerDefaults: vi.fn(async () => {}), history: <p>History table</p> };
    const { rerender } = render(
      <ConformanceTab
        {...props}
      />,
    );
    await runToCompletion();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    rerender(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={vi.fn(async () => {})}
        serverDefaults={{ alpha: { tasks: [], tasksAdvice: [] } }}
        history={<p>History table</p>}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Back" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    // From History, Run opens the setup steps again.
    fireEvent.click(screen.getByTestId("conformance-run-back"));
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();

    expect(screen.getByRole("checkbox", { name: "Run Tasks" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
  });


  it("connects the page's server when step 1 opens, and waits for it", async () => {
    setupSuccessfulRunMocks();
    const disconnected = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    const onConnectServer = vi.fn(async () => "ready" as const);
    const { rerender } = render(
      <ConformanceTab
        server={disconnected}
        servers={[disconnected]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );

    // No Connect to click: it starts connecting in the background.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await waitFor(() =>
      expect(onConnectServer).toHaveBeenCalledWith("alpha", { signIn: false }),
    );
    expect(onConnectServer).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(mockRunProtocol).not.toHaveBeenCalled();

    // The connect lands: the page re-renders with the connected server.
    const connected = createHttpServer({ name: "alpha" });
    rerender(
      <ConformanceTab
        server={connected}
        servers={[connected]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    await continueSetup();
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
  });


  it("lets History start a run with no server picked, as the header does", async () => {
    // History's empty states read the page's run request; without a picked
    // server the page must still provide it, or they lose their Run.
    function HistoryRun() {
      const request = useConformanceRunRequest();
      return request ? (
        <button type="button" onClick={request.run}>
          History run
        </button>
      ) : null;
    }
    const alpha = createHttpServer({ name: "alpha" });
    window.history.replaceState(null, "", "/conformance?view=history");
    render(
      <ConformanceTab
        server={null}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        history={<HistoryRun />}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "History run" }));

    // The same setup steps the header's Run opens.
    expect(
      await screen.findByRole("button", { name: "Continue" }),
    ).toBeInTheDocument();
    window.history.replaceState(null, "", "/");
  });


  it("keeps each server's connect failure when they settle out of order", async () => {
    const user = userEvent.setup();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({
      name: "beta",
      connectionStatus: "disconnected",
    });
    const gamma = createHttpServer({
      name: "gamma",
      connectionStatus: "disconnected",
    });
    const settle: Record<string, (outcome: "failed") => void> = {};
    const onConnectServer = vi.fn(
      (name: string) =>
        new Promise<"failed">((resolve) => (settle[name] = resolve)),
    );
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta, gamma]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    // beta, then gamma: gamma's connect fails first, beta's after it.
    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    await user.click(serverRow("beta"));
    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    await user.click(serverRow("gamma"));
    await act(async () => settle.gamma!("failed"));
    await act(async () => settle.beta!("failed"));

    // gamma is the one picked, and its failure is still the one shown.
    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Couldn't connect to "gamma"`,
    );
  });


  it("clears the connect alert once the server connects some other way", async () => {
    const server = createHttpServer({
      name: "alpha",
      connectionStatus: "failed",
    });
    const props = {
      onSelectServer: vi.fn(),
      onConnectServer: vi.fn(async () => "failed" as const),
      onEditServer: vi.fn(),
    };
    const { rerender } = render(
      <ConformanceTab server={server} servers={[server]} {...props} />,
    );

    // Opening step 1 connects the page's server in the background.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    expect(await screen.findByRole("alert")).toBeInTheDocument();

    // Fixed from Edit connection, which reconnects without the picker.
    const connected = { ...server, connectionStatus: "connected" as const };
    rerender(
      <ConformanceTab server={connected} servers={[connected]} {...props} />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());

    // A later drop is a new state, not the old failure coming back.
    const dropped = { ...server, connectionStatus: "disconnected" as const };
    rerender(
      <ConformanceTab server={dropped} servers={[dropped]} {...props} />,
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });


  it("lists servers with their status, and no Connect", async () => {
    const user = userEvent.setup();
    const alpha = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    const beta = createHttpServer({ name: "beta" });
    const onSelect = vi.fn();
    render(
      <ConformanceServerPicker
        servers={[alpha, beta]}
        selectedName="alpha"
        onSelect={onSelect}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Server" });
    expect(trigger).toHaveTextContent("alpha");
    await user.click(trigger);

    // Servers only: no groups tab, and Add server stays under the list.
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add server" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Disconnected" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Connected" })).toBeInTheDocument();
    // Picking a server connects it, so no row offers Connect.
    expect(screen.queryByRole("button", { name: /^Connect / })).toBeNull();

    await user.click(serverRow("beta"));
    expect(onSelect).toHaveBeenCalledWith("beta");
  });


  it("runs the tasks suite and badges its verdict", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // The whole suite, and no tool, since none was set.
    expect(mockRunTasks).toHaveBeenCalledWith("http-server", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
      protocolVersion: "2025-11-25",
    });
    expect(within(suiteHeader("tasks")).getByText("PASSED")).toBeDefined();
  });


  it("resolves Auto once and forwards that version to Protocol and OAuth", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);

    await clickRun();

    await waitFor(() => {
      expect(mockRunProtocol).toHaveBeenCalledWith("http-server", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        protocolVersion: "2025-11-25",
      });
    });
    await waitFor(() => {
      expect(mockStartOAuth).toHaveBeenCalledWith(
        expect.objectContaining({
          oauthProfile: expect.objectContaining({
            protocolVersion: "2025-11-25",
          }),
        }),
      );
    });
  });


  it("narrows the protocol catalog to the pinned version's era", async () => {
    const user = userEvent.setup();
    const server = createHttpServer();
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();

    // Auto resolves before step 2, so only its negotiated era is listed.
    expect(screen.getByText("Ping")).toBeDefined();
    expect(screen.queryByText("Modern Client Handshake")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    await user.click(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    );
    await user.click(screen.getByRole("option", { name: "2025-06-18" }));
    await continueSetup();

    // A legacy pin drops the modern-only checks entirely.
    expect(screen.queryByText("Modern Client Handshake")).toBeNull();
    expect(screen.getByText("Ping")).toBeDefined();
  });


  it("stays in the run for OAuth between the callback and the result", async () => {
    // A popup that opened: this test is about the callback, not a blocker.
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    const poll = createDeferred<{ phase: string; result?: unknown }>();
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize?state=st-1",
    });
    mockSubmitCode.mockResolvedValue({ success: true });
    mockCompleteOAuth.mockReturnValue(poll.promise);

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    await screen.findByText("Waiting for browser authorization...");
    expect(suiteHeader("oauth").getAttribute("aria-expanded")).toBe("true");

    // The callback lands and the run moves from "waiting" to polling. The
    // suite must still read as a live run, never as the pre-run catalog.
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: { type: "OAUTH_CALLBACK", code: "auth-code", state: "st-1" },
      }),
    );

    await waitFor(() => {
      expect(mockCompleteOAuth).toHaveBeenCalledWith("session-1", { signal: expect.any(AbortSignal) });
    });
    expect(within(suiteHeader("oauth")).getByText("RUNNING")).toBeDefined();
    expect(screen.queryByText(/checks in this suite\. Not run yet/)).toBeNull();

    poll.resolve({ phase: "complete", result: createOAuthResult() });
    await waitFor(() => {
      expect(within(suiteHeader("oauth")).getByText("PASSED")).toBeDefined();
    });
    openSpy.mockRestore();
  });


  it("skips OAuth while it waits, leaving it not scored rather than failed", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize",
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    await screen.findByText("Waiting for browser authorization...");

    fireEvent.click(screen.getByRole("button", { name: "Skip OAuth" }));

    const header = await waitFor(() =>
      screen
        .getByText("OAuth was skipped, so it is not scored for this run.")
        .closest("button"),
    );
    expect(within(header!).getByText("NOT APPLICABLE")).toBeDefined();
    expect(within(header!).queryByText("FAILED")).toBeNull();

    // The checks were skipped, not ruled out, so the list says so.
    fireEvent.click(header!);
    expect(screen.getByText(/checks in this suite\. Not run\./)).toBeDefined();
    expect(screen.queryByText(/None apply to this server/)).toBeNull();

    // A consent that completes late cannot bring the suite back.
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: { type: "OAUTH_CALLBACK", code: "late-code" },
      }),
    );
    expect(mockSubmitCode).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });


  it("runs the OAuth suite without a negative-checks opt-in", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);

    // The negative checks are part of the OAuth suite now — no toggle gates
    // them, and the client sends no opt-in flag.
    expect(screen.queryByText("Run negative OAuth checks")).toBeNull();

    await clickRun();

    await waitFor(() => {
      expect(mockStartOAuth).toHaveBeenCalledTimes(1);
    });
    expect(mockStartOAuth.mock.calls[0][0]).not.toHaveProperty(
      "runNegativeChecks",
    );
  });


  it("expands passed protocol rows and shows descriptions and details", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Protocol detail body",
            status: "passed",
            durationMs: 1,
            details: {
              roundTripMs: 1,
              capabilities: ["tools", "resources"],
            },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    fireEvent.click(suiteHeader("protocol"));

    const body = screen.getByText("Protocol detail body");
    expect(isCollapsed(body)).toBe(true);
    clickRow("Ping");

    expect(isCollapsed(body)).toBe(false);
    expect(isCollapsed(screen.getByText(/Round Trip Ms:/))).toBe(true);
    fireEvent.click(
      within(body.parentElement!).getByRole("button", { name: "More details" }),
    );
    expect(isCollapsed(screen.getByText(/Round Trip Ms:/))).toBe(false);
    expect(screen.getByText(/Round Trip Ms:/)).toBeInTheDocument();
    expect(screen.getByText(/"tools"/)).toBeInTheDocument();
    expect(screen.getByText(/"resources"/)).toBeInTheDocument();
  });


  it("renders warnings on a passed OAuth step without an error banner", async () => {
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        steps: [
          {
            step: "oauth_stale_session_rejection",
            title: "OAuth Check: Stale Session Rejection",
            summary: "Reject unknown session ids with a 4xx.",
            status: "passed",
            durationMs: 9,
            logs: [],
            httpAttempts: [],
            warnings: [
              "Rejected with HTTP 400 (the transport spec prefers 404)",
            ],
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    fireEvent.click(suiteHeader("oauth"));

    clickRow("OAuth Check: Stale Session Rejection");
    const warning = screen.getByText(
      "Rejected with HTTP 400 (the transport spec prefers 404)",
    );
    expect(isCollapsed(warning)).toBe(false);
    expect(screen.getByText("Warnings")).toBeInTheDocument();
    // Warnings render in the muted style, never the red error treatment.
    expect(warning.closest("div")?.className).not.toContain("red");
  });


  it("resets state on server switch and ignores stale async completions", async () => {
    const staleProtocolRun = createDeferred<{
      success: boolean;
      result: MCPConformanceResult;
    }>();

    setupSuccessfulRunMocks();
    mockRunProtocol.mockImplementationOnce(() => staleProtocolRun.promise);

    const serverA = createHttpServer({
      name: "http-server-a",
      config: {
        url: "https://example.com/a",
        timeout: 30000,
      },
    });
    const serverB = createHttpServer({
      name: "http-server-b",
      config: {
        url: "https://example.com/b",
        timeout: 30000,
      },
    });

    const { rerender } = render(<ConformanceTab server={serverA} />);

    await clickRun();
    await waitFor(() => {
      expect(within(suiteHeader("apps")).getByText("PASSED")).toBeDefined();
    });

    rerender(<ConformanceTab server={serverB} />);

    // A new server starts over at the first-run prompt.
    expect(screen.queryByText(SUITE_COPY.apps.description)).toBeNull();
    expect(
      screen.getByText("Run your first conformance check"),
    ).toBeInTheDocument();

    const check = (title: string) => ({
      id: "ping" as const,
      category: "core" as const,
      title,
      description: `${title} body`,
      status: "passed" as const,
      durationMs: 1,
    });
    mockRunProtocol.mockResolvedValueOnce({
      success: true,
      result: createProtocolResult({ checks: [check("Fresh check")] }),
    });

    await clickRun();
    await screen.findByText("Fresh check");

    staleProtocolRun.resolve({
      success: true,
      result: createProtocolResult({ checks: [check("Stale check")] }),
    });

    await waitFor(() => {
      expect(screen.getByText("Fresh check")).toBeInTheDocument();
      expect(screen.queryByText("Stale check")).toBeNull();
    });
  });


  it("shows no reconnect notice when nothing waited on authorization", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(screen.queryByText(/This server requires sign-in/)).toBeNull();
  });


  it("marks a pending failed protocol check unscored and leaves a scored failure unmarked", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        passed: true,
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Ping.",
            status: "failed",
            durationMs: 1,
            error: { message: "pong missing" },
          },
          {
            id: "wire-schema-valid",
            category: "protocol",
            title: "Wire schema is valid",
            description: "Schema check.",
            status: "failed",
            durationMs: 1,
            error: { message: "schema mismatch" },
          },
        ],
        profile: {
          profileId: "mcp-protocol",
          profileVersion: "1",
          manifestDigest: "digest",
          checkerVersion: "1",
          pendingCheckIds: ["wire-schema-valid"],
        },
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    const pendingRow = screen
      .getByText("Wire schema is valid")
      .closest("button");
    expect(pendingRow).toHaveTextContent("unscored");
    expect(
      screen
        .getByTitle(/Unscored checks don't count toward the score/)
        .closest("button"),
    ).toBe(pendingRow);
    // An unscored finding reads as information, not as a failure that counts.
    fireEvent.click(pendingRow!);
    expect(screen.getByText("schema mismatch")).toHaveClass(
      "text-muted-foreground",
    );

    const scoredRow = screen.getByText("Ping").closest("button");
    expect(scoredRow).not.toHaveTextContent("unscored");
    fireEvent.click(scoredRow!);
    expect(screen.getByText("pong missing")).toHaveClass("text-red-600");
  });

});
