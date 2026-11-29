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

describe("ConformanceTab (part 1)", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("explains an unsupported version above the live score without changing results", async () => {
    setupSuccessfulRunMocks({ protocol: createProtocolResult({
      passed: false,
      protocolVersion: "2026-07-28",
      checks: [{ id: "completion-complete", category: "protocol", title: "Completion", description: "Completion", status: "failed", durationMs: 1,
        error: { message: 'MCP server "http-server" doesn\'t support MCP protocol version 2026-07-28, which this client is pinned to. It offers 2025-06-18.' } }],
    }) });
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("http-server doesn’t support 2026-07-28. Checks requiring that version could not run.");
    expect(alert).toHaveTextContent("Server offers: 2025-06-18.");
    expect(screen.getAllByText("Completion").length).toBeGreaterThan(0);
  });


  it("reads suites that ran no checks as incomplete, not as nothing applicable", async () => {
    // Zero checks establishes nothing, so the SDK scores it incomplete.
    setupSuccessfulRunMocks();

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(
      screen.getByText("Incomplete. No check finished, so there is no score."),
    ).toBeInTheDocument();
  });


  it("opens on the first-run prompt for an HTTP server", () => {
    render(<ConformanceTab server={createHttpServer()} />);

    expect(
      screen.getByRole("heading", { name: "Conformance" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Run your first conformance check"),
    ).toBeInTheDocument();
    // The header's Run and the prompt's Run.
    expect(screen.getAllByRole("button", { name: RUN_LABEL })).toHaveLength(2);
    // Suites appear only once a run starts.
    expect(screen.queryByText(SUITE_COPY.protocol.description)).toBeNull();
  });


  it("moves between Overview and History with the arrow keys", async () => {
    const user = userEvent.setup();
    render(
      <ConformanceTab
        server={createHttpServer()}
        history={<p>History table</p>}
      />,
    );

    const overview = screen.getByRole("tab", { name: "Overview" });
    const history = screen.getByRole("tab", { name: "History" });
    // Roving focus: only the active tab is in the tab order.
    expect(overview).toHaveAttribute("tabindex", "0");
    expect(history).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel")).toHaveAttribute(
      "aria-labelledby",
      overview.id,
    );

    overview.focus();
    await user.keyboard("{ArrowRight}");

    expect(history).toHaveFocus();
    expect(history).toHaveAttribute("aria-selected", "true");
    expect(history).toHaveAttribute(
      "aria-controls",
      "conformance-panel-history",
    );
    expect(overview).not.toHaveAttribute("aria-controls");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("History table");

    // Wraps around at either end.
    await user.keyboard("{ArrowRight}");
    expect(overview).toHaveFocus();
  });


  it("stays on History when Run has no server to run", async () => {
    const info = vi.spyOn(toast, "info");
    // A selection the page does not offer: Run asks for a server instead.
    render(
      <ConformanceTab
        server={createHttpServer({ name: "removed" })}
        servers={[]}
        onSelectServer={vi.fn()}
        history={<p>History table</p>}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "History" }));

    await clickRun();
    expect(
      screen.getByText("Add a server to run conformance checks."),
    ).toBeInTheDocument();
    expect(info).not.toHaveBeenCalled();
    expect(mockRunProtocol).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    info.mockRestore();
  });


  it("asks for a server instead of running when none is selected", async () => {
    const info = vi.spyOn(toast, "info");
    render(<ConformanceTab server={null} />);

    expect(
      screen.getByText("Run your first conformance check"),
    ).toBeInTheDocument();
    await clickRun();

    expect(info).toHaveBeenCalledWith(
      "Add a server to run conformance checks.",
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();
    info.mockRestore();
  });


  it("treats a selection the page no longer offers as no server", async () => {
    const info = vi.spyOn(toast, "info");
    // The selected server was removed and the project has no other.
    render(
      <ConformanceTab
        server={createHttpServer({ name: "gamma" })}
        servers={[]}
        onSelectServer={vi.fn()}
      />,
    );

    await clickRun();

    // Run opens the setup steps, which say what is missing.
    expect(
      screen.getByText("Add a server to run conformance checks."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
    expect(info).not.toHaveBeenCalled();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    info.mockRestore();
  });


  it("keeps a connected selection and remembers it", () => {
    const onSelectServer = vi.fn();
    render(
      <ConformanceTab
        server={createHttpServer({ name: "beta" })}
        servers={[
          createHttpServer({ name: "alpha" }),
          createHttpServer({ name: "beta" }),
        ]}
        onSelectServer={onSelectServer}
      />,
    );
    expect(onSelectServer).not.toHaveBeenCalled();
    expect(
      window.localStorage.getItem("mcpjam.conformance.lastServer.v1"),
    ).toBe("beta");
  });


  it("opens the setup steps from Run, and Cancel goes back without running", () => {
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);

    expect(
      screen.getByRole("heading", { name: "Check for conformance" }),
    ).toBeInTheDocument();
    const steps = screen.getByRole("list", { name: "Conformance setup" });
    expect(
      within(steps).getByText("Choose server and protocol"),
    ).toBeInTheDocument();
    expect(within(steps).getByText("Select what to test")).toBeInTheDocument();
    // The page's server comes preselected, on the negotiated version.
    expect(screen.getByRole("button", { name: SERVER_FIELD })).toHaveTextContent(
      "alpha",
    );
    expect(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    ).toHaveTextContent("Protocol · Auto");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      screen.getByText("Run your first conformance check"),
    ).toBeInTheDocument();
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });


  it("keeps Run off in step 2 until something is picked", async () => {
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();

    for (const suite of ["Protocol", "Apps", "Tasks", "OAuth"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: `Run ${suite}` }));
    }
    expect(screen.getByRole("button", { name: RUN_LABEL })).toBeDisabled();

    fireEvent.click(screen.getByRole("checkbox", { name: "Run Apps" }));
    expect(screen.getByRole("button", { name: RUN_LABEL })).toBeEnabled();
  });


  it("runs the server and version chosen in the setup steps", async () => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    const onSelectServer = vi.fn();
    const { rerender } = render(
      <ConformanceTab
        server={alpha}
        servers={[alpha, beta]}
        onSelectServer={onSelectServer}
      />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    await user.click(serverRow("beta"));
    await user.click(
      screen.getByRole("combobox", { name: "Select protocol version" }),
    );
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));
    await continueSetup();
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    expect(onSelectServer).toHaveBeenCalledWith("beta");
    // Nothing runs against alpha while the selection catches up.
    expect(mockRunProtocol).not.toHaveBeenCalled();
    rerender(
      <ConformanceTab
        server={beta}
        servers={[alpha, beta]}
        onSelectServer={onSelectServer}
      />,
    );
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith("beta", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        protocolVersion: "2026-07-28",
      }),
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
  });


  it("waits for shared defaults before a saved rerun and sends its inputs once", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const defaults =
      createDeferred<
        import("@/hooks/use-conformance-server-data").ConformanceDefaults
      >();
    const load = vi.fn(() => defaults.promise);
    window.history.replaceState(
      null,
      "",
      "/conformance?view=history&run=alpha",
    );
    render(
      <StrictMode>
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          onSelectServer={vi.fn()}
          onLoadServerDefaults={load}
          history={<p>History</p>}
        />
      </StrictMode>,
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();
    await act(async () =>
      defaults.resolve({
        selection: {
          protocol: ["ping"],
          apps: [],
          tasks: ["tasks-update-ack-shape"],
          oauth: false,
        },
        inputs: {
          tasksProbe: {
            toolName: "job",
            arguments: { count: 2 },
            inputResponses: { confirm: true },
          },
        },
      }),
    );
    await waitFor(() =>
      expect(mockRunTasks).toHaveBeenCalledWith("alpha", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        checkIds: ["tasks-update-ack-shape"],
        protocolVersion: "2025-11-25",
        toolName: "job",
        toolArguments: { count: 2 },
        inputResponses: { confirm: true },
      }),
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    expect(mockRunTasks).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("");
  });

  it.each(["success", "failure"])(
    "ignores a stale defaults %s after switching setup servers",
    async (outcome) => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      const alpha = createHttpServer({ name: "alpha" });
      const beta = createHttpServer({ name: "beta" });
      const defaults =
        createDeferred<
          import("@/hooks/use-conformance-server-data").ConformanceDefaults
        >();
      const load = vi.fn((name: string) =>
        name === "alpha"
          ? defaults.promise
          : Promise.resolve({
              selection: {
                protocol: [],
                apps: [],
                tasks: ["tasks-update-ack-shape"],
                oauth: false,
              },
              inputs: {
                tasksProbe: {
                  toolName: "beta-job",
                  arguments: { count: 2 },
                  inputResponses: { confirm: true },
                },
              },
            }),
      );
      const onSelectServer = vi.fn();
      const props = {
        servers: [alpha, beta],
        onSelectServer,
        onLoadServerDefaults: load,
      };
      const { rerender } = render(<ConformanceTab server={alpha} {...props} />);
      fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
      await continueSetup();
      expect(load).toHaveBeenCalledWith("alpha");
      await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
      await user.click(serverRow("beta"));
      await act(async () => {
        if (outcome === "failure") defaults.reject(new Error("offline"));
        else
          defaults.resolve({
            selection: { tasks: [], oauth: false },
            inputs: { tasksProbe: { toolName: "alpha-job" } },
          });
      });
      await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
      expect(screen.queryByRole("alert")).toBeNull();
      expect(mockRunProtocol).not.toHaveBeenCalled();
      expect(mockRunTasks).not.toHaveBeenCalled();
      await continueSetup();
      await waitFor(() => expect(load).toHaveBeenLastCalledWith("beta"));
      fireEvent.click(await screen.findByRole("button", { name: RUN_LABEL }));
      expect(onSelectServer).toHaveBeenCalledWith("beta");
      rerender(<ConformanceTab server={beta} {...props} />);
      await waitFor(() =>
        expect(mockRunTasks).toHaveBeenCalledWith("beta", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
          checkIds: ["tasks-update-ack-shape"],
          protocolVersion: "2025-11-25",
          toolName: "beta-job",
          toolArguments: { count: 2 },
          inputResponses: { confirm: true },
        }),
      );
      expect(mockRunProtocol).not.toHaveBeenCalled();
      expect(mockRunTasks).toHaveBeenCalledTimes(1);
    },
  );


  it("lists servers with runs, and Run goes straight to a run with their defaults", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSelectServer = vi.fn();
    const onViewRun = vi.fn();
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
        onSelectServer={onSelectServer}
        lastRuns={{ alpha: lastRun }}
        onViewRun={onViewRun}
        serverDefaults={{ alpha: { tasks: [], oauth: false } }}
      />,
    );

    const card = screen.getByRole("list", { name: "Servers" });
    expect(card).toHaveTextContent("alpha");
    expect(card).toHaveTextContent("Protocol · Auto");
    expect(card).toHaveTextContent(/Last run/);
    expect(
      within(card).getByRole("img", { name: "100%. 22 passed of 22" }),
    ).toBeInTheDocument();
    expect(card).toHaveTextContent("100%");
    expect(card).not.toHaveTextContent("22/22");

    fireEvent.click(
      within(card).getByRole("button", { name: "View last run" }),
    );
    expect(onViewRun).toHaveBeenCalledWith("run_9");

    // No setup steps: it runs with the server's default checks.
    fireEvent.click(within(card).getByRole("button", { name: "Run alpha" }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
  });


  it("says which card is starting while every Run waits on its defaults", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    const defaults =
      createDeferred<
        import("@/hooks/use-conformance-server-data").ConformanceDefaults
      >();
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
        onLoadServerDefaults={vi.fn(() => defaults.promise)}
        serverDefaults={{ alpha: {}, beta: {} }}
      />,
    );

    const list = screen.getByRole("list", { name: "Servers" });
    fireEvent.click(within(list).getByRole("button", { name: "Run alpha" }));

    const starting = within(list).getByRole("button", {
      name: "Starting alpha",
    });
    expect(starting).toBeDisabled();
    expect(starting).toHaveAttribute("aria-busy", "true");
    expect(starting).toHaveTextContent("Starting...");
    // The other card stays off, since a second Run would replace this one,
    // but it does not claim to be starting.
    const other = within(list).getByRole("button", { name: "Run beta" });
    expect(other).toBeDisabled();
    expect(other).not.toHaveAttribute("aria-busy");
    expect(other).toHaveTextContent(/^Run$/);

    await act(async () => defaults.resolve({ selection: {}, inputs: {} }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
  });


  it("shows progress, not a score, until the run finishes", async () => {
    setupSuccessfulRunMocks();
    // Protocol never answers: the run stays going.
    mockRunProtocol.mockReturnValue(new Promise(() => {}));
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
      />,
    );
    await clickRun();

    expect(
      await screen.findByText(
        /^Running conformance checks\. \d of 4 suites done\.$/,
      ),
    ).toBeInTheDocument();
    // Apps and Tasks finished, yet no headline number claims a result.
    await waitFor(() => expect(mockRunTasks).toHaveBeenCalled());
    expect(screen.queryByText(/^\d+\/\d+ · partial$/)).toBeNull();
    expect(screen.queryByText("Conformant.")).toBeNull();
  });


  it("starts step 2 from the server's default checks", async () => {
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        serverDefaults={{ alpha: { tasks: [], oauth: false } }}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();

    expect(screen.getByRole("checkbox", { name: "Run Tasks" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
    expect(screen.getByRole("checkbox", { name: "Run OAuth" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );
    expect(
      screen.getByRole("checkbox", { name: "Run Protocol" }),
    ).toHaveAttribute("data-state", "checked");
  });


  it("runs again with the checks changed in Settings", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const { rerender } = render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onSaveServerDefaults={vi.fn(async () => {})}
      />,
    );
    await runToCompletion();
    expect(mockRunTasks).toHaveBeenCalledTimes(1);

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

    // Run again picks up the change before the save comes back.
    await runToCompletion();
    expect(mockRunProtocol).toHaveBeenCalledTimes(2);
    expect(mockRunTasks).toHaveBeenCalledTimes(1);
    expect(screen.getByText("NOT SELECTED")).toBeInTheDocument();
  });


  it("waits for the saved defaults before step 2", () => {
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        serverDefaultsLoaded={false}
        onSaveServerDefaults={vi.fn(async () => {})}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  });


  it("keeps at least one check in Settings", async () => {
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
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    await waitFor(() => expect(screen.queryByText("Counting checks")).toBeNull());
    onSaveServerDefaults.mockClear();

    for (const suite of ["Protocol", "Apps", "Tasks", "OAuth"]) {
      fireEvent.click(screen.getByRole("checkbox", { name: `Run ${suite}` }));
    }

    // The last box would leave nothing to run: refused, not saved.
    expect(error).toHaveBeenCalledWith("Keep at least one check selected.");
    expect(onSaveServerDefaults).toHaveBeenCalledTimes(3);
    expect(screen.getByRole("checkbox", { name: "Run OAuth" })).toHaveAttribute(
      "data-state",
      "checked",
    );
    error.mockRestore();
  });


  it("offers only Run before the first run", () => {
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
      />,
    );
    // One Run in the header and one under the prompt, and nothing else: the
    // server and protocol pickers join once a run has started.
    expect(screen.getAllByRole("button", { name: RUN_LABEL })).toHaveLength(2);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
  });


  it("shows the run header once a run has started", async () => {
    setupSuccessfulRunMocks();
    const server = createHttpServer({ name: "alpha" });
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        history={<p>History table</p>}
      />,
    );
    await runToCompletion();

    // Back and the server's name, then Run again and when it ran; no
    // Overview/History tabs and no pickers in the run's header.
    expect(screen.getByTestId("conformance-run-back")).toHaveTextContent(
      "Conformance",
    );
    expect(screen.getByRole("heading", { name: "alpha" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Overview" })).toBeNull();
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
    expect(screen.getByText(/ · UI$/)).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    // No save target, so no Settings.
    expect(
      screen.queryByRole("button", { name: "Settings" }),
    ).not.toBeInTheDocument();
  });


  it("lists the project's servers not loaded yet, and connects one from step 1", async () => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onConnectServer = vi.fn(async () => "ready" as const);
    const props = {
      onSelectServer: vi.fn(),
      onConnectServer,
      projectServerNames: ["alpha", "notion"],
    };
    const { rerender } = render(
      <ConformanceTab server={alpha} servers={[alpha]} {...props} />,
    );

    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await user.click(screen.getByRole("button", { name: SERVER_FIELD }));
    // Listed as not connected; picking it connects it.
    await user.click(serverRow("notion"));
    expect(onConnectServer).toHaveBeenCalledWith("notion", { signIn: false });
    expect(screen.getByRole("button", { name: SERVER_FIELD })).toHaveTextContent(
      "notion",
    );
    expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();

    // Connected: the session loads it, and the steps go on.
    const notion = createHttpServer({ name: "notion" });
    rerender(
      <ConformanceTab server={alpha} servers={[alpha, notion]} {...props} />,
    );
    await waitFor(() => expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled());
  });


  it("connects the page's server when it arrives after step 1 opened", async () => {
    const onConnectServer = vi.fn(async () => "ready" as const);
    const props = { onSelectServer: vi.fn(), onConnectServer };
    // The server list is still loading when Run opens the steps.
    const { rerender } = render(
      <ConformanceTab server={null} servers={[]} {...props} />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    expect(onConnectServer).not.toHaveBeenCalled();

    const alpha = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    rerender(<ConformanceTab server={alpha} servers={[alpha]} {...props} />);
    await waitFor(() =>
      expect(onConnectServer).toHaveBeenCalledWith("alpha", { signIn: false }),
    );
    expect(onConnectServer).toHaveBeenCalledTimes(1);
  });


  it("connects a server that dropped before Run again, then runs", async () => {
    setupSuccessfulRunMocks();
    const connected = createHttpServer({ name: "alpha" });
    const onConnectServer = vi.fn(async () => "ready" as const);
    const { rerender } = render(
      <ConformanceTab
        server={connected}
        servers={[connected]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    await runToCompletion();
    mockRunProtocol.mockClear();

    // Dropped after the first run: Run again connects it before running.
    const dropped = { ...connected, connectionStatus: "disconnected" as const };
    rerender(
      <ConformanceTab
        server={dropped}
        servers={[dropped]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() =>
      expect(onConnectServer).toHaveBeenCalledWith("alpha", { signIn: false }),
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();

    rerender(
      <ConformanceTab
        server={connected}
        servers={[connected]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
  });


  it("asks to sign in again when the connect needs reauthorization", async () => {
    const server = createHttpServer({
      name: "alpha",
      connectionStatus: "disconnected",
    });
    const onConnectServer = vi.fn(async () => "reauth" as const);
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        onConnectServer={onConnectServer}
      />,
    );

    // Opening step 1 connects the page's server in the background.
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("It needs you to sign in again.");

    // Retrying would hit the same missing sign-in, so the button opens it.
    expect(
      within(alert).queryByRole("button", { name: "Retry" }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(onConnectServer).toHaveBeenLastCalledWith("alpha", {
        signIn: true,
      }),
    );
  });


  it("lists protocol versions newest first, after Auto", async () => {
    const user = userEvent.setup();
    render(<ProtocolVersionSelect value="auto" onChange={vi.fn()} />);
    await user.click(
      screen.getByRole("combobox", { name: "Protocol version" }),
    );
    const versions = screen
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(versions[0]).toBe("Auto (negotiated)");
    const dated = versions.slice(1);
    expect(dated).toEqual([...dated].sort().reverse());
    expect(dated[0]).toBe("2026-07-28");
  });


  it("shows every suite once a run starts", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    for (const suite of ["protocol", "apps", "tasks", "oauth"] as const) {
      expect(
        within(suiteHeader(suite)).getByText(SUITE_COPY[suite].title),
      ).toBeInTheDocument();
    }
  });


  it("falls back to Overview when ?view=history has no History tab", () => {
    window.history.replaceState(null, "", "/?view=history");
    try {
      render(<ConformanceTab server={createHttpServer()} />);

      // No history was passed, so there is no tab to return from.
      expect(screen.queryByRole("tab", { name: "History" })).toBeNull();
      expect(
        screen.getByText("Run your first conformance check"),
      ).toBeInTheDocument();
    } finally {
      window.history.replaceState(null, "", "/");
    }
  });


  it("marks Protocol and OAuth as not applicable for stdio servers", async () => {
    setupSuccessfulRunMocks();
    render(<ConformanceTab server={createStdioServer()} />);
    await runToCompletion();

    // Both suites share the same reason from the SDK's canRunConformance.
    expect(
      screen.getAllByText(/requires an HTTP transport/i).length,
    ).toBeGreaterThanOrEqual(2);
    expect(screen.getAllByText("NOT APPLICABLE").length).toBeGreaterThanOrEqual(
      2,
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });


  it("opens an errored suite on its error and what it would have run", async () => {
    setupSuccessfulRunMocks();
    mockRunProtocol.mockRejectedValue(new Error("protocol endpoint down"));
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(within(suiteHeader("protocol")).getByText("ERROR")).toBeDefined();
    expect(screen.getByText("protocol endpoint down")).toBeInTheDocument();
    expect(
      screen.getByText(/checks in this suite\. Not run yet/),
    ).toBeInTheDocument();

    // The row shows the canonical title; the explanation stays shut until
    // the row itself is opened.
    const explanation = screen.getByText("Server responds to ping requests.");
    expect(isCollapsed(explanation)).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: /^Ping/ }));

    expect(isCollapsed(explanation)).toBe(false);
  });


  it("replaces the catalog with real results once a suite runs", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Round trip",
            status: "passed",
            durationMs: 1,
          },
        ],
      }),
    });
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(screen.getByText("Round trip")).toBeInTheDocument();
    expect(screen.queryByText(/checks in this suite\. Not run yet/)).toBeNull();
  });


  it("asks for sign-in at the top of the run, not in the OAuth suite at its end", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    // Held back, so the run is on screen before sign-in is needed.
    const oauthStart = createDeferred<{
      phase: "authorization_needed";
      sessionId: string;
      authorizationUrl: string;
    }>();
    setupSuccessfulRunMocks();
    mockStartOAuth.mockReturnValue(oauthStart.promise);

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();
    // The live region is there, empty, before sign-in is needed, so filling it
    // is announced; inserted with its text, it may not be.
    const announcement = await screen.findByTestId(
      "conformance-oauth-announcement",
    );
    expect(announcement.getAttribute("role")).toBe("status");
    expect(announcement.textContent).toBe("");
    oauthStart.resolve({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "https://auth.example.com/authorize",
    });

    // Below the fold, a run waiting on sign-in looked like one that never
    // stops loading (CQT-97).
    await screen.findByText("Waiting for browser authorization...");
    const prompt = screen.getByTestId("conformance-oauth-prompt");
    expect(screen.getByTestId("conformance-oauth-announcement")).toBe(
      announcement,
    );
    expect(announcement.textContent).toBe(
      "This run is waiting for you to sign in.",
    );
    expect(
      prompt.compareDocumentPosition(suiteHeader("protocol")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(prompt).getByRole("button", { name: "Open sign-in page" }),
    ).toBeDefined();
    expect(
      within(prompt).getByRole("button", { name: "Skip OAuth" }),
    ).toBeDefined();
    // One prompt: the OAuth suite points at it rather than repeating it.
    expect(
      screen.getAllByRole("button", { name: "Skip OAuth" }),
    ).toHaveLength(1);
    expect(
      screen.getByText(
        "Waiting for sign-in. Use the prompt at the top of the run.",
      ),
    ).toBeDefined();
    openSpy.mockRestore();
  });


  it("never opens an authorization URL that is not http or https", async () => {
    const openSpy = vi
      .spyOn(window, "open")
      .mockReturnValue({} as unknown as Window);
    setupSuccessfulRunMocks();
    mockStartOAuth.mockResolvedValue({
      phase: "authorization_needed",
      sessionId: "session-1",
      authorizationUrl: "javascript:alert(document.domain)",
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await clickRun();

    await screen.findByText(/authorization URL is not an http or https/);
    expect(openSpy).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Open sign-in page" }),
    ).toBeNull();
    openSpy.mockRestore();
  });


  it("keeps a passing suite shut until it is opened", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "ping",
            category: "core",
            title: "Ping",
            description: "Round trip",
            status: "passed",
            durationMs: 1,
          },
        ],
      }),
    });
    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    const header = suiteHeader("protocol");
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(isCollapsed(screen.getByText("Ping"))).toBe(true);

    fireEvent.click(header);

    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(isCollapsed(screen.getByText("Ping"))).toBe(false);
  });


  it("allows skipped protocol rows to expand", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [
          {
            id: "logging-set-level",
            category: "core",
            title: "Logging Set Level",
            description: "Skipped detail body",
            status: "skipped",
            durationMs: 0,
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    fireEvent.click(suiteHeader("protocol"));

    clickRow("Logging Set Level");

    expect(isCollapsed(screen.getByText("Skipped detail body"))).toBe(false);
  });


  it("expands OAuth rows for passed and failed steps", async () => {
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        steps: [
          {
            step: "oauth_invalid_client",
            title: "OAuth Check: Invalid Client",
            summary: "Reject an invalid client during token exchange.",
            status: "passed",
            durationMs: 12,
            logs: [],
            httpAttempts: [],
            teachableMoments: [
              "Authorization servers should reject unknown clients.",
            ],
          },
          {
            step: "oauth_invalid_redirect",
            title: "OAuth Check: Invalid Redirect URI",
            summary: "Reject mismatched redirect URIs at the token endpoint.",
            status: "failed",
            durationMs: 14,
            logs: [],
            httpAttempts: [],
            error: { message: "Server accepted the mismatched redirect URI." },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();
    fireEvent.click(suiteHeader("oauth"));

    clickRow("OAuth Check: Invalid Client");
    expect(
      isCollapsed(
        screen.getByText("Reject an invalid client during token exchange."),
      ),
    ).toBe(false);
    expect(
      isCollapsed(
        screen.getByText(
          "Authorization servers should reject unknown clients.",
        ),
      ),
    ).toBe(false);

    clickRow("OAuth Check: Invalid Redirect URI");
    expect(
      isCollapsed(
        screen.getByText(
          "Reject mismatched redirect URIs at the token endpoint.",
        ),
      ),
    ).toBe(false);
    expect(
      screen.getAllByText("Server accepted the mismatched redirect URI."),
    ).toHaveLength(1);
  });


  it("turns checks a server refused for credentials into one reconnect notice", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        passed: false,
        outcome: "incomplete",
        checks: [
          {
            id: "server-initialize",
            category: "core",
            title: "Server Initialize",
            description: "Server responds to initialize.",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
            error: {
              message:
                "The server requires authorization (HTTP 401) and this run had no accepted credentials, so this check could not run.",
            },
            details: { authorizationRequired: true, statusCode: 401 },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // A 401 is the server doing its job: INCOMPLETE and the next step, never
    // a red FAILED.
    const header = suiteHeader("protocol");
    expect(within(header).getByText("INCOMPLETE")).toBeDefined();
    expect(within(header).queryByText("FAILED")).toBeNull();
    expect(
      screen.getByText(
        /This server requires sign-in.*the checks that need it could not\s+run/s,
      ),
    ).toBeDefined();
    // The headline names the sign-in rather than judging the server.
    expect(
      screen.getByText(
        "Incomplete. 1 check could not run because sign-in failed. Reconnect the server and run again.",
      ),
    ).toBeDefined();
    expect(
      screen.getByText(
        /Reconnect the server with OAuth.*or update its access\s+token/s,
      ),
    ).toBeDefined();
  });


  it("badges a finished-but-failing suite as failed, not passed", async () => {
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({ passed: false }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // Finishing only says the run ended; a failing suite must not read green.
    const header = suiteHeader("protocol");
    expect(within(header).getByText("FAILED")).toBeDefined();
    expect(within(header).queryByText("PASSED")).toBeNull();
  });


  it("shows Tasks advice the run could not judge as a grey line", async () => {
    setupSuccessfulRunMocks();
    const reason =
      "Not checked: the task didn't fail, so there was no failure reason to look at.";
    mockRunTasks.mockResolvedValue({
      success: true,
      result: createTasksResult({
        uncheckedAdvice: [
          {
            id: "tasks-readiness-failed-status-message",
            title: "Failed Task Status Message",
            reason,
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    expect(screen.getByText("Failed Task Status Message")).toBeDefined();
    expect(screen.getByText(reason)).toHaveClass("text-muted-foreground");
  });


  it("shows why an OAuth step could not run", async () => {
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        passed: false,
        outcome: "incomplete",
        steps: [
          {
            step: "request_resource_metadata",
            title: "Request Resource Metadata",
            summary: "The client requests RFC9728 resource metadata.",
            status: "skipped",
            skipReason: "could-not-run",
            durationMs: 0,
            logs: [],
            httpAttempts: [],
            error: { message: "The authorization server timed out." },
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // The row shows its status; the reason waits for the row to open.
    const row = screen.getByText("Request Resource Metadata").closest("button");
    expect(row).not.toBeNull();
    expect(within(row!).getByText("!")).toBeInTheDocument();
    const reason = "The authorization server timed out.";
    expect(within(row!).queryByText(reason)).toBeNull();
    fireEvent.click(row!);
    expect(screen.getByText(reason).closest("[inert]")).toBeNull();
  });

});
