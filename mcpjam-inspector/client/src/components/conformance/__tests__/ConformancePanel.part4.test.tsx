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

describe("ConformanceTab (part 4)", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });


  it("shows a server's logo on its card, and initials without one", () => {
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={vi.fn()}
        lastRuns={{
          alpha: createRunListItem("srv_a"),
          beta: createRunListItem("srv_b"),
        }}
        onViewRun={vi.fn()}
        serverIcons={{ alpha: "https://example.test/alpha.png" }}
      />,
    );

    const [alphaCard, betaCard] = within(
      screen.getByRole("list", { name: "Servers" }),
    ).getAllByRole("listitem");
    expect(alphaCard!.querySelector("img")).toHaveAttribute(
      "src",
      "https://example.test/alpha.png",
    );
    expect(alphaCard).toHaveTextContent("Protocol · 2025-11-25");
    expect(betaCard!.querySelector("img")).toBeNull();
    expect(betaCard).toHaveTextContent("Be");
  });


  it("keeps the card starting while its run connects the server", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    const beta = createHttpServer({ name: "beta" });
    const connected = createDeferred<"ready">();
    const onConnectServer = vi.fn(() => connected.promise);
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
        lastRuns={{
          alpha: createRunListItem("srv_a"),
          beta: createRunListItem("srv_b"),
        }}
        onViewRun={vi.fn()}
        onLoadServerDefaults={vi.fn(async () => ({
          selection: {},
          inputs: {},
        }))}
        serverDefaults={{ alpha: {}, beta: {} }}
      />,
    );

    fireEvent.click(
      within(screen.getByRole("list", { name: "Servers" })).getByRole(
        "button",
        { name: "Run alpha" },
      ),
    );

    // The defaults are in and the run is connecting alpha: the card still
    // says which one is starting. The run view mounted anew, so the list is
    // looked up again.
    await waitFor(() => expect(onConnectServer).toHaveBeenCalled());
    const starting = await waitFor(() =>
      within(screen.getByRole("list", { name: "Servers" })).getByRole(
        "button",
        { name: "Starting alpha" },
      ),
    );
    const list = screen.getByRole("list", { name: "Servers" });
    expect(starting).toBeDisabled();
    expect(starting).toHaveTextContent("Starting...");
    // alpha still reports "disconnected" here; the other Run stays off anyway,
    // since it would replace the run that is connecting.
    const other = within(list).getByRole("button", { name: "Run beta" });
    expect(other).toBeDisabled();
    expect(other).toHaveTextContent(/^Run$/);

    await act(async () => connected.resolve("ready"));
  });


  it("saves the checks picked for a run as defaults, and Settings opens on them", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={onSaveServerDefaults}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    fireEvent.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    expect(onSaveServerDefaults).toHaveBeenCalledWith(
      "alpha",
      expect.objectContaining({ tasks: [] }),
      {},
    );
    await screen.findByRole("button", { name: /^(Run again|Running\.\.\.)$/ });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );

    // The checks that still need a tool stay picked in the defaults, so they
    // run once a tool is set.
    expect(onSaveServerDefaults.mock.calls[0]![1].protocol).toBeUndefined();

    // The saved row has not come back yet: Settings shows the run's picks.
    // Its protocol checks that need a tool show unchecked, so the suite's box
    // shows a dash: every check picked, not every one able to run.
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
    expect(screen.getByRole("checkbox", { name: "Run Tasks" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
    expect(
      screen.getByRole("checkbox", { name: "Run Protocol" }),
    ).toHaveAttribute("data-state", "indeterminate");
    expect(
      screen.getByRole("button", { name: /^Protocol.*checks selected$/ }),
    ).not.toHaveTextContent(/(^|\D)0\/\d+ checks selected/);
  });


  it("goes back to History when the setup steps are cancelled", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        history={<p>History table</p>}
      />,
    );
    await runToCompletion();

    fireEvent.click(screen.getByTestId("conformance-run-back"));
    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByText("History table")).toBeInTheDocument();

    // Overview, after a finished run, is the page's home again.
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }));
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });


  it("keeps Settings closed until the saved defaults have loaded", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    const props = {
      server: alpha,
      servers: [alpha],
      onSelectServer: vi.fn(),
      onSaveServerDefaults,
      serverDefaults: { alpha: { tasks: [] } },
    };
    const { rerender } = render(<ConformanceTab {...props} />);
    await runToCompletion();
    // The setup's run saved its picks; only what follows counts here.
    onSaveServerDefaults.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(
      screen.getByRole("heading", { name: "alpha Conformance Settings" }),
    ).toBeInTheDocument();

    // The defaults reload: Settings would start from "everything" and a
    // change would save over them, so it closes and cannot be opened.
    rerender(<ConformanceTab {...props} serverDefaultsLoaded={false} />);
    expect(
      screen.queryByRole("heading", { name: "alpha Conformance Settings" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "Settings" })).toBeDisabled();
    expect(onSaveServerDefaults).not.toHaveBeenCalled();

    // Loaded again: it comes back on the saved defaults.
    rerender(<ConformanceTab {...props} serverDefaultsLoaded />);
    expect(screen.getByRole("checkbox", { name: "Run Tasks" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
  });


  it("opens a server's Settings from the run, saves each change, and keeps the run", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSaveServerDefaults = vi.fn(async () => {});
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={onSaveServerDefaults}
      />,
    );
    await runToCompletion();

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(
      screen.getByRole("heading", { name: "alpha Conformance Settings" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Default Checks")).toBeInTheDocument();
    // Counts read "picked of total" here.
    expect(
      screen.getByRole("button", { name: /^OAuth.*checks selected$/ }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("checkbox", { name: "Run OAuth" }));
    expect(onSaveServerDefaults).toHaveBeenCalledWith(
      "alpha",
      expect.objectContaining({
        oauth: false,
      }),
      {},
    );

    // Back to the run, which is still there.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Back" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
  });


  it("connects a server as soon as it is picked in step 1", async () => {
    const user = userEvent.setup();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({
      name: "beta",
      connectionStatus: "disconnected",
    });
    const onConnectServer = vi.fn(async () => "ready" as const);
    const error = vi.spyOn(toast, "error");
    const loading = vi.spyOn(toast, "loading");
    const success = vi.spyOn(toast, "success");
    const { rerender } = render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    // alpha is connected already: nothing to do on open.
    expect(onConnectServer).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    await user.click(serverRow("beta"));
    expect(onConnectServer).toHaveBeenCalledWith("beta", { signIn: false });
    // One toast says it is connecting, then settles into the result.
    expect(loading).toHaveBeenCalledWith("Connecting beta...");
    // Not while beta is still loading into the session.
    expect(success).not.toHaveBeenCalled();
    const connectedBeta = createHttpServer({ name: "beta" });
    rerender(
      <ConformanceTab
        server={alpha}
        servers={[alpha, connectedBeta]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    await waitFor(() =>
      expect(success).toHaveBeenCalledWith("beta connected", {
        id: loading.mock.results[0]!.value,
      }),
    );
    expect(error).not.toHaveBeenCalled();
    error.mockRestore();
    loading.mockRestore();
    success.mockRestore();
  });


  it("reads no failure for a server named like an object built-in", async () => {
    // `in` would find the inherited `constructor` and loop on clearing it.
    const server = createHttpServer({ name: "constructor" });
    render(
      <ConformanceTab
        server={server}
        serverTimeouts={{}}
        servers={[server]}
        onSelectServer={vi.fn()}
        onConnectServer={vi.fn(async () => "ready" as const)}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(
      screen.getByRole("heading", { name: "Set what you'd like to test" }),
    ).toBeInTheDocument();
  });


  it("names the server and offers Retry or Edit when the connect fails", async () => {
    const server = createHttpServer({
      name: "alpha",
      connectionStatus: "failed",
      lastError: "connect ECONNREFUSED 127.0.0.1:3000",
    });
    const onConnectServer = vi.fn(async () => "failed" as const);
    const onEditServer = vi.fn();
    const error = vi.spyOn(toast, "error");
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
        onEditServer={onEditServer}
      />,
    );

    // Opening step 1 connects the page's server in the background.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(`Couldn't connect to "alpha"`);
    expect(alert).toHaveTextContent("connect ECONNREFUSED 127.0.0.1:3000");
    expect(error).toHaveBeenCalledWith(
      "Couldn't connect to alpha. Retry below, or edit its connection.",
      expect.objectContaining({ id: expect.anything() }),
    );
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

    fireEvent.click(
      within(alert).getByRole("button", { name: "Edit connection" }),
    );
    expect(onEditServer).toHaveBeenCalledWith("alpha");
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(onConnectServer).toHaveBeenCalledTimes(2));
    expect(onConnectServer).toHaveBeenLastCalledWith("alpha", {
      signIn: false,
    });
  });


  it("keeps Run enabled with no servers, and the setup says to add one", () => {
    render(
      <ConformanceTab server={null} servers={[]} onSelectServer={vi.fn()} />,
    );

    // Run in the header and under the prompt, both enabled.
    const runButtons = screen.getAllByRole("button", { name: RUN_LABEL });
    expect(runButtons).toHaveLength(2);
    for (const button of runButtons) expect(button).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: "Add server" }),
    ).not.toBeInTheDocument();

    fireEvent.click(runButtons[0]);
    expect(
      screen.getByText("Add a server to run conformance checks."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });


  it("shows a not-applicable reason only when its row is open, in neutral", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "modern-server-discover",
            category: "protocol",
            title: "Modern Server Discovery",
            description: "server/discover returns the supported protocol versions, capabilities, and server identity.",
            status: "skipped",
            skipReason: "not-applicable",
            durationMs: 0,
            error: {
              message:
                "Not applicable to the legacy era (run pinned to 2025-11-25)",
            },
          },
        ],
      }),
    });
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    fireEvent.click(suiteHeader("protocol"));

    // Shut, an era skip stays in the inert content without a row preview.
    const reason = screen.getByText(/Not applicable to the legacy era/);
    expect(isCollapsed(reason)).toBe(true);

    clickRow("Modern Server Discovery");
    expect(isCollapsed(reason)).toBe(false);
    expect(reason).toHaveClass("text-muted-foreground");
    expect(reason).not.toHaveClass("text-red-600");
  });


  it("leaves the flagged update check out of a whole-suite Tasks run", async () => {
    enabledFlags.delete("conformance-tasks-update-check");
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(mockRunTasks).toHaveBeenCalledWith(
      "http-server",
      expect.objectContaining({
        checkIds: MCP_TASKS_CHECK_IDS.filter(
          (id) => id !== "tasks-update-ack-shape",
        ),
      }),
    );
  });


  it("threads a pinned protocol version into the protocol and OAuth runs", async () => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const server = createHttpServer();
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );

    // The version is picked in the setup steps.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await user.click(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    );
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));
    await continueSetup();
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    await waitFor(() => {
      expect(mockRunProtocol).toHaveBeenLastCalledWith("http-server", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        protocolVersion: "2026-07-28",
      });
    });
    await waitFor(() => {
      expect(mockStartOAuth).toHaveBeenLastCalledWith(
        expect.objectContaining({
          oauthProfile: expect.objectContaining({
            protocolVersion: "2026-07-28",
          }),
        }),
      );
    });
  });


  it("shows a running suite as running, not as the not-yet-run catalog", async () => {
    const pending = createDeferred<{
      success: true;
      result: MCPConformanceResult;
    }>();
    setupSuccessfulRunMocks();
    mockRunProtocol.mockReturnValue(pending.promise);

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    // The catalog line would read "not run yet", which is exactly wrong
    // while the run is live.
    await screen.findByText(/Running \d+ checks/);
    expect(within(suiteHeader("protocol")).getByText("RUNNING")).toBeDefined();
    expect(screen.queryByText(/checks in this suite\. Not run yet/)).toBeNull();

    pending.resolve({ success: true, result: createProtocolResult() });
    await waitFor(() => {
      expect(within(suiteHeader("protocol")).getByText("PASSED")).toBeDefined();
    });
  });


  it("offers the authorization page and a skip when the browser blocks the popup", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue(null as unknown as Window);
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize",
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    // The blocked-window dialog asks; the note at the top of the run would
    // repeat the same message and buttons, so it waits until the window opens.
    await screen.findByRole("alertdialog");
    expect(screen.queryByTestId("conformance-oauth-prompt")).toBeNull();
    expect(
      screen.queryByText("Waiting for browser authorization..."),
    ).toBeNull();
    // The OAuth suite warns too: a spinner there reads as a run that never
    // finishes (CQT-97).
    expect(
      screen.getByTestId("conformance-oauth-suite-blocked"),
    ).toBeDefined();

    // Opening it again from a click is what a popup blocker lets through. The
    // blocked-window dialog sits over the page, so its button is the one in
    // reach.
    openSpy.mockReturnValue({} as unknown as Window);
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: "Open sign-in page",
      }),
    );
    expect(openSpy).toHaveBeenLastCalledWith(
      "https://auth.example.com/authorize",
      expect.stringMatching(/^oauth_authorization_/),
      expect.any(String),
    );
    await screen.findByText("Waiting for browser authorization...");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    openSpy.mockRestore();
  });


  it("keeps OAuth skipped when a callback already submitting finishes after the skip", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    const submit = createDeferred<{ success: boolean }>();
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize?state=st-1",
    });
    mockSubmitCode.mockReturnValue(submit.promise);
    mockCompleteOAuth.mockResolvedValue({
      phase: "complete",
      result: createOAuthResult(),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    await screen.findByText("Waiting for browser authorization...");

    window.dispatchEvent(
      new MessageEvent("message", {
        origin: window.location.origin,
        data: { type: "OAUTH_CALLBACK", code: "auth-code", state: "st-1" },
      }),
    );
    await waitFor(() => expect(mockSubmitCode).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Skip OAuth" }));
    submit.resolve({ success: true });
    await submit.promise;

    const header = await waitFor(() =>
      screen
        .getByText("OAuth was skipped, so it is not scored for this run.")
        .closest("button"),
    );
    expect(within(header!).getByText("NOT APPLICABLE")).toBeDefined();
    expect(mockCompleteOAuth).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });


  it("expands failed apps rows and shows description, warnings, and errors", async () => {
    setupSuccessfulRunMocks({
      apps: createAppsResult({
        passed: false,
        checks: [
          {
            id: "ui-tool-metadata-valid",
            category: "tools",
            title: "UI Tool Metadata Valid",
            description: "Apps detail body",
            status: "failed",
            durationMs: 2,
            details: { toolName: "render_card" },
            warnings: ["Missing optional output template"],
            error: { message: "Required tool metadata is missing" },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // A failing suite opens itself.
    expect(suiteHeader("apps").getAttribute("aria-expanded")).toBe("true");
    clickRow("UI Tool Metadata Valid");

    expect(isCollapsed(screen.getByText("Apps detail body"))).toBe(false);
    expect(screen.getByText("Warnings")).toBeInTheDocument();
    expect(
      screen.getByText("Missing optional output template"),
    ).toBeInTheDocument();
    // Once: the row's message box is the only place it appears, open or shut.
    expect(
      screen.getAllByText("Required tool metadata is missing"),
    ).toHaveLength(1);
  });


  it("collapses expanded rows when conformance is rerun", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Rerun detail body",
            status: "passed",
            durationMs: 1,
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    fireEvent.click(suiteHeader("protocol"));

    clickRow("Ping");
    expect(isCollapsed(screen.getByText("Rerun detail body"))).toBe(false);

    await runToCompletion();

    expect(isCollapsed(screen.getByText("Rerun detail body"))).toBe(true);
    expect(
      screen
        .getByRole("button", { name: /^Ping/ })
        .getAttribute("aria-expanded"),
    ).toBe("false");
  });


  it("renders a no-auth server's OAuth suite as not applicable, not failed", async () => {
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        passed: false,
        outcome: "not-applicable",
        summary: "No login required: the server answered without a token.",
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // The reason replaces the suite's description, under a neutral chip
    // rather than a red failure, in the words a saved run uses too.
    const header = screen
      .getByText("OAuth doesn't apply: this server needs no login.")
      .closest("button")!;
    expect(within(header).getByText("NOT APPLICABLE")).toBeDefined();
    expect(within(header).queryByText("FAILED")).toBeNull();

    // Shut by default, but it opens to the suite's checks so the reader can
    // see what it covers.
    expect(header.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(
      screen.getByText(/checks in this suite\. None apply to this server\./),
    ).toBeDefined();
  });


  it("blames sign-in only for the scored checks it blocked", async () => {
    const refused = {
      category: "core",
      description: "Needs a session.",
      status: "skipped",
      skipReason: "could-not-run",
      durationMs: 0,
      details: { authorizationRequired: true, statusCode: 401 },
    } as const;
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        passed: false,
        outcome: "incomplete",
        checks: [
          { ...refused, id: "server-initialize", title: "Server Initialize" },
          // Refused too, but unscored, so it is not in `couldNotRun`.
          { ...refused, id: "wire-schema-valid", title: "Wire schema" },
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Ping.",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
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

    expect(
      screen.getByText(
        "Incomplete. 1 check could not run because sign-in failed. 1 more could not run. Reconnect the server and run again.",
      ),
    ).toBeDefined();
  });


  it("badges an incomplete tasks run distinctly from a passing one", async () => {
    setupSuccessfulRunMocks();
    mockRunTasks.mockResolvedValue({
      success: true,
      result: createTasksResult({ passed: false, outcome: "incomplete" }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(within(suiteHeader("tasks")).getByText("INCOMPLETE")).toBeDefined();
  });


  it("shows which URLs were probed on a failed OAuth step", async () => {
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        passed: false,
        outcome: "failed",
        summary:
          "OAuth conformance failed at Request Resource Metadata: Resource server does not implement OAuth 2.0 Protected Resource Metadata.",
        steps: [
          {
            step: "request_resource_metadata",
            title: "Request Resource Metadata",
            summary: "The client requests RFC9728 resource metadata.",
            status: "failed",
            durationMs: 34,
            logs: [],
            httpAttempts: [
              {
                step: "request_resource_metadata",
                timestamp: 1712700000000,
                request: {
                  method: "GET",
                  url: "https://example.com/.well-known/oauth-protected-resource/mcp",
                  headers: {},
                },
                response: { status: 404, statusText: "Not Found", headers: {} },
                duration: 12,
              },
              {
                step: "request_resource_metadata",
                timestamp: 1712700000001,
                request: {
                  method: "GET",
                  url: "https://example.com/.well-known/oauth-protected-resource",
                  headers: {},
                },
                response: { status: 404, statusText: "Not Found", headers: {} },
                duration: 22,
              },
            ],
            error: {
              message:
                "Resource server does not implement OAuth 2.0 Protected Resource Metadata.",
            },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    clickRow("Request Resource Metadata");

    // Both fallback probes are named, so the reader knows what to implement.
    expect(isCollapsed(screen.getByText("Requests tried"))).toBe(false);
    expect(
      screen.getByText(
        "https://example.com/.well-known/oauth-protected-resource/mcp",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        "https://example.com/.well-known/oauth-protected-resource",
      ),
    ).toBeDefined();
    expect(screen.getAllByText("404").length).toBe(2);
  });

});

describe("ConformanceTab blocked sign-in window", () => {
  const AUTH_URL = "https://auth.example.com/authorize?client_id=c";
  const DIALOG_TITLE = "Your browser blocked the sign-in window";

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setupAuthorizationNeeded() {
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: AUTH_URL,
    });
  }

  it("asks in a dialog when the browser blocks the sign-in window", async () => {
    setupAuthorizationNeeded();
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText(DIALOG_TITLE)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        "OAuth checks need you to sign in to http-server. The other checks keep running.",
      ),
    ).toBeInTheDocument();
    // It opens on its own, so a stray key must not land on Skip OAuth.
    await waitFor(() =>
      expect(
        within(dialog).getByRole("button", { name: "Open sign-in page" }),
      ).toHaveFocus(),
    );
  });

  it("keeps the dialog open when the browser blocks the window again", async () => {
    setupAuthorizationNeeded();
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Open sign-in page" }),
    );

    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
  });

  it("skips OAuth from the dialog", async () => {
    setupAuthorizationNeeded();
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    const dialog = await screen.findByRole("alertdialog");

    fireEvent.click(within(dialog).getByRole("button", { name: "Skip OAuth" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(
      screen.getByText("OAuth was skipped, so it is not scored for this run."),
    ).toBeInTheDocument();
  });

  it("shows no dialog when the sign-in window opens", async () => {
    setupAuthorizationNeeded();
    vi.spyOn(window, "open").mockReturnValue({} as Window);
    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    expect(
      await screen.findByText("Waiting for browser authorization..."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
  it("keeps local Tasks overrides when saved server inputs load and Settings saves", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const local = {
      tasksProbe: { toolName: "default-job" },
      tasksOverrides: {
        "tasks-inline-result": {
          toolName: "custom-job",
          arguments: { fast: true },
        },
      },
    };
    window.localStorage.setItem(
      "mcpjam.conformance.probes.v1:alpha",
      JSON.stringify(local),
    );
    const selection = {
      protocol: [],
      apps: [],
      tasks: ["tasks-inline-result"],
      oauth: false,
    } satisfies import("@/hooks/use-conformance-run").ConformanceSelection;
    const save = vi.fn(
      async (_name: string, _selection: unknown, _inputs?: unknown) => {},
    );
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        serverInputs={{ alpha: { tasksProbe: { toolName: "shared-job" } } }}
        serverDefaults={{ alpha: selection }}
        onLoadServerDefaults={vi.fn(async () => ({
          selection,
          inputs: { tasksProbe: { toolName: "shared-job" } },
        }))}
        onSaveServerDefaults={save}
      />,
    );
    await waitFor(() =>
      expect(mockRunTasks).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({
          toolName: "default-job",
          checkOverrides: {
            "tasks-inline-result": {
              toolName: "custom-job",
              toolArguments: { fast: true },
            },
          },
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Run OAuth" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    expect(save.mock.calls.at(-1)?.[2]).not.toHaveProperty("tasksOverrides");
    expect(
      JSON.parse(
        window.localStorage.getItem("mcpjam.conformance.probes.v1:alpha")!,
      ),
    ).toEqual(local);
  });

});


it("keeps completed suites and ignores late results after a shared timeout, including parked OAuth", async () => {
  vi.useFakeTimers();
  try {
    setupSuccessfulRunMocks();
    let finishApps: (value: unknown) => void = () => {};
    mockRunApps.mockImplementation(() => new Promise((resolve) => { finishApps = resolve; }));
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-timeout",
      authorizationUrl: "https://auth.example/authorize",
    });
    const server = createHttpServer();
    const { result } = renderHook(() => useConformanceRun({
      server, runTimeoutSeconds: 1, deferOAuthAuthorization: true,
    }));
    await act(async () => { void result.current.runAll(); });
    expect(result.current.protocol.status).toBe("done");
    expect(result.current.apps.status).toBe("running");
    expect(result.current.oauth.status).toBe("needs-authorization");
    await act(async () => { vi.advanceTimersByTime(1_000); });
    expect(result.current.protocol.status).toBe("done");
    expect(result.current.apps.status).toBe("error");
    expect(result.current.oauth.status).toBe("unavailable");
    expect(result.current.oauth.skipped).toBe(true);
    await act(async () => { finishApps({ success: true, result: createAppsResult() }); });
    expect(result.current.apps.status).toBe("error");
    expect(result.current.apps.error).toBe("Run timed out after 1 seconds");
  } finally {
    vi.useRealTimers();
  }
});


it("does not dispatch later suites when the deadline expires after preflight", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(0);
    setupSuccessfulRunMocks();
    vi.mocked(checkConformanceConnection).mockImplementationOnce(async () => {
      // Move the wall clock without firing the timer: dispatch must notice expiry.
      vi.setSystemTime(1_000);
      return { status: "ready", protocolVersion: "2025-11-25" };
    });
    const server = createHttpServer();
    const { result } = renderHook(() => useConformanceRun({ server, runTimeoutSeconds: 1 }));
    await act(async () => { await result.current.runAll(); });
    expect(mockRunProtocol).not.toHaveBeenCalled();
    expect(mockRunApps).not.toHaveBeenCalled();
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
    for (const suite of [result.current.protocol, result.current.apps, result.current.tasks, result.current.oauth]) {
      expect(suite.status).toBe("error");
      expect(suite.error).toBe("Run timed out after 1 seconds");
    }
  } finally {
    vi.useRealTimers();
  }
});


it("sets a saved server's run timeout in Settings and runs with it", async () => {
  setupSuccessfulRunMocks();
  const alpha = createHttpServer({ name: "alpha" });
  const saveTimeout = vi.fn(async (_name: string, _seconds: number | null) => {});
  render(<ConformanceTab
    server={alpha}
    servers={[alpha]}
    persist={{ projectId: "project-1" }}
    isSavedServer={() => true}
    onSelectServer={vi.fn()}
    onSaveServerDefaults={vi.fn(async () => {})}
    serverDefaults={{ alpha: {} }}
    serverTimeouts={{}}
    onSaveServerTimeout={saveTimeout}
  />);
  await runToCompletion();
  expect(mockRunProtocol).toHaveBeenLastCalledWith(
    "alpha",
    expect.objectContaining({ runTimeoutSeconds: 300 }),
  );

  fireEvent.click(screen.getByRole("button", { name: "Settings" }));
  const field = screen.getByLabelText("Total run timeout (seconds)");
  expect(field).toHaveValue(300);
  fireEvent.change(field, { target: { value: "90" } });
  fireEvent.blur(field);
  await waitFor(() => expect(saveTimeout).toHaveBeenCalledWith("alpha", 90));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "Back" })).toBeEnabled(),
  );
  fireEvent.click(screen.getByRole("button", { name: "Back" }));

  await runToCompletion();
  expect(mockRunProtocol).toHaveBeenLastCalledWith(
    "alpha",
    expect.objectContaining({ runTimeoutSeconds: 90 }),
  );
});


it.each(["lands", "fails"])(
  "runs with a timeout whose save is still in flight, and drops it if the save %s badly",
  async (outcome) => {
    // Back works while the timeout saves, so Run again can start before the
    // save lands: the run must already use the new value.
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const save = createDeferred<void>();
    const saveTimeout = vi.fn(
      (_name: string, _seconds: number | null) => save.promise,
    );
    const error = vi.spyOn(toast, "error").mockImplementation(() => "");
    try {
      render(<ConformanceTab
        server={alpha}
        servers={[alpha]}
        persist={{ projectId: "project-1" }}
        isSavedServer={() => true}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={vi.fn(async () => {})}
        serverDefaults={{ alpha: {} }}
        serverTimeouts={{}}
        onSaveServerTimeout={saveTimeout}
      />);
      await runToCompletion();

      fireEvent.click(screen.getByRole("button", { name: "Settings" }));
      const field = screen.getByLabelText("Total run timeout (seconds)");
      fireEvent.change(field, { target: { value: "90" } });
      fireEvent.blur(field);
      await waitFor(() => expect(saveTimeout).toHaveBeenCalledWith("alpha", 90));
      fireEvent.click(screen.getByRole("button", { name: "Back" }));

      // The save has not landed yet.
      await runToCompletion();
      expect(mockRunProtocol).toHaveBeenLastCalledWith(
        "alpha",
        expect.objectContaining({ runTimeoutSeconds: 90 }),
      );

      if (outcome === "fails") {
        await act(async () => save.reject(new Error("offline")));
        expect(error).toHaveBeenCalledWith(
          "Could not save the run timeout. Try again.",
        );
        // Not saved, so the next run is back on the default.
        await runToCompletion();
        expect(mockRunProtocol).toHaveBeenLastCalledWith(
          "alpha",
          expect.objectContaining({ runTimeoutSeconds: 300 }),
        );
      } else {
        await act(async () => save.resolve());
        await runToCompletion();
        expect(mockRunProtocol).toHaveBeenLastCalledWith(
          "alpha",
          expect.objectContaining({ runTimeoutSeconds: 90 }),
        );
      }
    } finally {
      error.mockRestore();
    }
  },
);


it("runs an unsaved project server, or one with no project, on the default timeout", async () => {
  setupSuccessfulRunMocks();
  // A value the old setup clock left behind is no longer read.
  window.localStorage.setItem("mcpjam:conformance:timeout:local", "90");
  try {
    const unsaved = createHttpServer({ name: "unsaved" });
    const view = render(<ConformanceTab
      server={unsaved}
      servers={[unsaved]}
      persist={{ projectId: "project-1" }}
      isSavedServer={() => false}
      onSelectServer={vi.fn()}
    />);
    await runToCompletion();
    expect(mockRunProtocol).toHaveBeenLastCalledWith(
      "unsaved",
      expect.objectContaining({ runTimeoutSeconds: 300 }),
    );
    view.unmount();

    const local = createHttpServer({ name: "local" });
    render(<ConformanceTab
      server={local}
      servers={[local]}
      onSelectServer={vi.fn()}
    />);
    await runToCompletion();
    expect(mockRunProtocol).toHaveBeenLastCalledWith(
      "local",
      expect.objectContaining({ runTimeoutSeconds: 300 }),
    );
  } finally {
    window.localStorage.removeItem("mcpjam:conformance:timeout:local");
  }
});


it("rejects a late suite response before a delayed deadline timer fires", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(0);
    setupSuccessfulRunMocks();
    let finishApps: (value: unknown) => void = () => {};
    mockRunApps.mockImplementation(() => new Promise((resolve) => { finishApps = resolve; }));
    const server = createHttpServer();
    const { result } = renderHook(() => useConformanceRun({ server, runTimeoutSeconds: 1 }));
    await act(async () => { void result.current.runAll(); });
    expect(result.current.protocol.status).toBe("done");
    await act(async () => {
      vi.setSystemTime(1_001);
      finishApps({ success: true, result: createAppsResult() });
    });
    expect(result.current.apps.status).toBe("error");
    expect(result.current.apps.verdict).toBe("incomplete");
    expect(result.current.pooledScore?.outcome).toBe("incomplete");
    expect(result.current.protocol.status).toBe("done");
  } finally {
    vi.useRealTimers();
  }
});


it("leaves unstarted public-score OAuth unscored at the default deadline", async () => {
  vi.useFakeTimers();
  try {
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "deferred-score",
      authorizationUrl: "https://auth.example/authorize",
    });
    const server = createHttpServer();
    const { result } = renderHook(() =>
      useConformanceRun({ server, deferOAuthAuthorization: true }),
    );
    await act(async () => {
      await result.current.runAll();
    });
    const completedScore = result.current.pooledScore;
    expect(result.current.oauth.status).toBe("needs-authorization");
    await act(async () => {
      vi.advanceTimersByTime(300_000);
    });
    expect(result.current.pooledScore).toEqual(completedScore);
    expect(cancelOAuthConformance).toHaveBeenCalledWith("deferred-score");
    expect(result.current.oauth).toMatchObject({
      status: "unavailable",
      skipped: true,
    });
    expect(result.current.oauth.authorizationUrl).toBeUndefined();
    expect(result.current.oauth.unavailableReason).toContain(
      "Run again to authorize",
    );
    await act(async () => {
      result.current.authorizeOAuth();
    });
    expect(mockStartOAuth).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("still marks actively waiting OAuth incomplete when the run expires", async () => {
  vi.useFakeTimers();
  try {
    setupSuccessfulRunMocks();
    vi.spyOn(window, "open").mockReturnValue({} as Window);
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "active-auth",
      authorizationUrl: "https://auth.example/authorize",
    });
    const server = createHttpServer();
    const { result } = renderHook(() =>
      useConformanceRun({ server, runTimeoutSeconds: 1 }),
    );
    await act(async () => {
      await result.current.runAll();
    });
    expect(result.current.oauth.status).toBe("running");
    await act(async () => {
      vi.advanceTimersByTime(1_000);
    });
    expect(result.current.oauth.verdict).toBe("incomplete");
    expect(result.current.oauth.error).toBe("Run timed out after 1 seconds");
  } finally {
    vi.useRealTimers();
  }
});
