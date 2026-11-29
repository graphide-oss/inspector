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

describe("ConformanceTab (part 3)", () => {
  // The page writes the active tab to `?view=`; start each test without it.
  afterEach(() => {
    window.history.replaceState(null, "", "/");
  });


  it("shows no number when nothing was applicable", async () => {
    const notApplicable = (id: string) => ({
      id,
      category: "tools" as const,
      title: id,
      description: id,
      status: "skipped" as const,
      skipReason: "not-applicable" as const,
      durationMs: 0,
    });
    setupSuccessfulRunMocks({
      protocol: createProtocolResult({
        checks: [notApplicable("tools-list")],
      }),
      apps: createAppsResult({
        checks: [notApplicable("ui-tools-present")],
      }),
      oauth: createOAuthResult({ passed: false, outcome: "not-applicable" }),
    });
    mockRunTasks.mockResolvedValue({
      success: true,
      result: createTasksResult({
        checks: [
          {
            ...notApplicable("tasks-invalid-task-id-rejected"),
            category: "lifecycle",
          },
        ],
      }),
    });

    render(<ConformanceTab server={createHttpServer()} />);
    await runToCompletion();

    // Every check ran and none applied: a percentage would be noise dressed
    // as a number, so the card says so in words.
    expect(
      screen.getByText("Nothing applicable to score on this server."),
    ).toBeInTheDocument();
    expect(screen.queryByText("%")).toBeNull();
    const protocolHeader = screen.getByText(SUITE_COPY.protocol.title).closest("button")!;
    expect(within(protocolHeader).getByText("NOT APPLICABLE")).toBeInTheDocument();
    const appsHeader = screen.getByText(SUITE_COPY.apps.title).closest("button")!;
    expect(within(appsHeader).getByText("NOT APPLICABLE")).toBeInTheDocument();
    expect(
      within(appsHeader).getByText("Apps doesn't apply to this server."),
    ).toBeInTheDocument();
    expect(appsHeader).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(appsHeader);
    expect(appsHeader).toHaveAttribute("aria-expanded", "true");
  });


  it("opens the run when a run starts from History", async () => {
    setupSuccessfulRunMocks();
    render(
      <ConformanceTab
        server={createHttpServer()}
        history={<p>History table</p>}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "History" }));
    expect(screen.getByRole("tabpanel")).toHaveTextContent("History table");

    // On History only the header offers Run.
    await clickRun();

    // The run's own header, whose Back leads to History.
    expect(screen.getByTestId("conformance-run-back")).toHaveTextContent(
      "Conformance History",
    );
    expect(screen.queryByRole("button", { name: "History" })).toBeNull();
    expect(screen.queryByText("History table")).toBeNull();
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
  });


  it("keeps the URL on the tab, so a refresh after Run lands on the run", async () => {
    setupSuccessfulRunMocks();
    // Arrived from a run's page, which links back with `?view=history`.
    window.history.replaceState(null, "", "/conformance?view=history");
    render(
      <ConformanceTab
        server={createHttpServer()}
        history={<p>History table</p>}
      />,
    );
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await runToCompletion();
    expect(window.location.search).toBe("");

    // The run started from History, so Back goes there.
    fireEvent.click(screen.getByTestId("conformance-run-back"));
    expect(window.location.search).toBe("?view=history");
    expect(screen.getByRole("tab", { name: "History" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // The sidebar's plain `/conformance` link: the page follows the address.
    act(() => {
      window.history.pushState({}, "", "/conformance");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });


  it("picks the first connected server when nothing usable is selected", () => {
    const onSelectServer = vi.fn();
    const servers = [
      createHttpServer({ name: "alpha" }),
      createHttpServer({ name: "beta" }),
    ];
    render(
      <ConformanceTab
        server={null}
        servers={servers}
        onSelectServer={onSelectServer}
      />,
    );
    expect(onSelectServer).toHaveBeenCalledWith("alpha");
  });


  it("keeps a run in flight when its server is removed, but blocks a new one", async () => {
    const pending = createDeferred<{
      success: true;
      result: MCPConformanceResult;
    }>();
    setupSuccessfulRunMocks();
    mockRunProtocol.mockReturnValue(pending.promise);
    const onSelectServer = vi.fn();
    const server = createHttpServer({ name: "alpha" });
    const { rerender } = render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={onSelectServer}
      />,
    );
    await clickRun();
    await screen.findByText(/Running \d+ checks/);

    // The server is removed mid-run and the project has no other.
    rerender(
      <ConformanceTab
        server={server}
        servers={[]}
        onSelectServer={onSelectServer}
      />,
    );
    pending.resolve({ success: true, result: createProtocolResult() });
    await waitFor(() => {
      expect(within(suiteHeader("protocol")).getByText("PASSED")).toBeDefined();
    });

    const info = vi.spyOn(toast, "info");
    mockRunProtocol.mockClear();
    // Run again runs this server directly, which the page no longer offers.
    await clickRun();
    expect(info).toHaveBeenCalledWith(
      "Add a server to run conformance checks.",
    );
    expect(mockRunProtocol).not.toHaveBeenCalled();
    info.mockRestore();
  });


  it("runs only the suites and checks picked in step 2", async () => {
    setupSuccessfulRunMocks();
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

    // Every suite starts fully picked.
    const appsBox = screen.getByRole("checkbox", { name: "Run Apps" });
    expect(appsBox).toHaveAttribute("data-state", "checked");

    // Leave one Apps check out: the suite's box goes unchecked, and the
    // count says how many of the suite's checks are left.
    const appsRow = appsBox.closest("label")!.parentElement!.parentElement!;
    const appsChecks = within(appsRow)
      .getAllByRole("checkbox")
      .filter((box) => box !== appsBox);
    const dropped = appsChecks[0]!;
    fireEvent.click(dropped);
    expect(appsBox).toHaveAttribute("data-state", "unchecked");
    expect(appsRow).toHaveTextContent(
      `${appsChecks.length - 1}/${appsChecks.length} checks selected`,
    );

    // Leave Tasks and OAuth out entirely.
    fireEvent.click(screen.getByRole("checkbox", { name: "Run Tasks" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Run OAuth" }));
    expect(screen.getByRole("checkbox", { name: "Run OAuth" })).toHaveAttribute(
      "data-state",
      "unchecked",
    );

    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    await waitFor(() => expect(mockRunApps).toHaveBeenCalled());
    const appsCall = mockRunApps.mock.calls[0]!;
    expect(appsCall[0]).toBe("alpha");
    const appsIds = (appsCall[1] as { checkIds: string[] }).checkIds;
    expect(appsIds).toHaveLength(appsChecks.length - 1);
    // The whole protocol suite was picked, so it runs without a list.
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith("alpha", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
        protocolVersion: "2025-11-25",
      }),
    );
    expect(mockRunTasks).not.toHaveBeenCalled();
    expect(mockStartOAuth).not.toHaveBeenCalled();
    // Tasks and OAuth read as left out, not as not applicable.
    await waitFor(() =>
      expect(screen.getAllByText("NOT SELECTED")).toHaveLength(2),
    );
    expect(
      screen.getAllByText("Not selected for this run, so it is not scored."),
    ).toHaveLength(2);
  });


  it("runs once from the setup steps under StrictMode's double mount", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    render(
      <StrictMode>
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          onSelectServer={vi.fn()}
        />
      </StrictMode>,
    );

    // The undone first mount must not cancel the run and leave every suite
    // idle: the run goes through, once.
    await runToCompletion();
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    expect(screen.getAllByText("PASSED").length).toBeGreaterThan(0);
  });


  it("starts a requested run once, on the Overview, even from the History tab", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const onSelectServer = vi.fn();
    window.history.replaceState(
      null,
      "",
      "/conformance?view=history&run=alpha",
    );
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={onSelectServer}
        history={<p>History table</p>}
      />,
    );

    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(1));
    // Started once: a second start would replace the first, which a slower
    // render lets begin, and leave behind as a cancelled run.
    expect(onSelectServer).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe("");
    expect(screen.queryByText("History table")).toBeNull();
  });


  it("keeps setup edits as a draft until Run and discards them on Cancel", async () => {
    const alpha = createHttpServer({ name: "alpha" });
    const save = vi.fn();
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={vi.fn(async () => ({
          selection: {},
          inputs: {},
        }))}
        onSaveServerDefaults={save}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    fireEvent.click(await screen.findByRole("checkbox", { name: "Run Tasks" }));
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(save).not.toHaveBeenCalled();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Run again" })).toBeNull();
  });


  it("blocks Run again after an input load error and recovers through Retry", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const defaults = { selection: { tasks: [], oauth: false }, inputs: {} };
    const load = vi
      .fn()
      .mockResolvedValueOnce(defaults)
      .mockRejectedValueOnce(new Error("bad saved inputs"))
      .mockResolvedValue(defaults);
    window.history.replaceState(null, "", "/conformance?run=alpha");
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={load}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Run again" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load your saved inputs. Try again.",
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    fireEvent.click(retry);
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alert")).toBeNull();
  });


  it("keeps Run again available when another server's defaults fail", async () => {
    setupSuccessfulRunMocks();
    const alpha = createHttpServer({ name: "alpha" });
    const beta = createHttpServer({ name: "beta" });
    const load = vi.fn(async (name: string) => {
      if (name === "alpha") throw new Error("offline");
      return { selection: { apps: [], tasks: [], oauth: false }, inputs: {} };
    });
    const props = {
      servers: [alpha, beta],
      onSelectServer: vi.fn(),
      onLoadServerDefaults: load,
    };
    window.history.replaceState(null, "", "/conformance?run=beta");
    render(<ConformanceTab server={beta} {...props} />);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );
    expect(mockRunProtocol).toHaveBeenCalledTimes(1);
    act(() => {
      window.history.replaceState(null, "", "/conformance?run=alpha");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled();
    fireEvent.click(retry);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(3));
    await screen.findByRole("button", { name: "Retry" });
    expect(load.mock.calls.map(([name]) => name)).toEqual([
      "beta",
      "alpha",
      "alpha",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Run again" }));
    await waitFor(() => expect(mockRunProtocol).toHaveBeenCalledTimes(2));
    expect(load).toHaveBeenLastCalledWith("beta");
    expect(mockRunProtocol.mock.calls.map(([name]) => name)).toEqual([
      "beta",
      "beta",
    ]);
    expect(screen.queryByRole("alert")).toBeNull();
  });


  it("keeps setup on the same screen with Retry after an input read fails", async () => {
    const alpha = createHttpServer({ name: "alpha" });
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("bad saved inputs"))
      .mockResolvedValue({ selection: {}, inputs: {} });
    render(
      <ConformanceTab
        server={alpha}
        servers={[alpha]}
        onSelectServer={vi.fn()}
        onLoadServerDefaults={load}
      />,
    );
    fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
    await continueSetup();
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load your saved inputs. Try again.",
    );
    expect(screen.queryByRole("button", { name: RUN_LABEL })).toBeNull();
    expect(mockRunProtocol).not.toHaveBeenCalled();
    fireEvent.click(retry);
    expect(
      await screen.findByRole("button", { name: RUN_LABEL }),
    ).toBeEnabled();
    expect(mockRunProtocol).not.toHaveBeenCalled();
  });


  it("runs the protocol revision chosen on an Overview card with saved checks", async () => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
    const server = createHttpServer({ name: "alpha" });
    const load = vi.fn(async () => ({
      selection: { protocol: ["ping" as const], apps: [], tasks: [], oauth: false },
      inputs: {},
    }));
    render(
      <ConformanceTab
        server={server}
        servers={[server]}
        onSelectServer={vi.fn()}
        lastRuns={{ alpha: createRunListItem("srv_a") }}
        onViewRun={vi.fn()}
        onLoadServerDefaults={load}
      />,
    );
    await user.click(
      screen.getByRole("combobox", { name: "Protocol version for alpha" }),
    );
    await user.click(screen.getByRole("option", { name: "2025-03-26" }));
    await user.click(screen.getByRole("button", { name: "Run alpha" }));

    expect(load).toHaveBeenCalledWith("alpha");
    expect(checkConformanceConnection).toHaveBeenCalledExactlyOnceWith(
      "alpha",
      "2025-03-26",
    );
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({
          checkIds: ["ping"],
          protocolVersion: "2025-03-26",
        }),
      ),
    );
  });

  it.each([false, true])("opens checks for a new protocol input only when it is unset (saved: %s)", async (saved) => {
    const user = userEvent.setup();
    setupSuccessfulRunMocks();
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
            // An input the 2025 revisions never offered. The output schema
            // check is not one any more: it runs there too.
            protocol: ["modern-logs-require-log-level"],
            protocolAdvice: [],
            apps: [],
            tasks: [],
            oauth: false,
          },
          inputs: saved ? { logProbe: { toolName: "echo" } } : {},
        })}
      />,
    );
    await user.click(
      screen.getByRole("combobox", { name: "Protocol version for alpha" }),
    );
    await user.click(screen.getByRole("option", { name: "2026-07-28" }));
    await user.click(screen.getByRole("button", { name: "Run alpha" }));

    if (!saved) {
      expect(
        await screen.findByRole("heading", { name: "Set what you'd like to test" }),
      ).toBeVisible();
      expect(mockRunProtocol).not.toHaveBeenCalled();
      const run = screen.getByRole("button", { name: RUN_LABEL });
      await waitFor(() => expect(run).toBeEnabled());
      await user.click(run);
    }
    await waitFor(() =>
      expect(mockRunProtocol).toHaveBeenCalledWith(
        "alpha",
        expect.objectContaining({
          protocolVersion: "2026-07-28",
          checkIds: ["modern-logs-require-log-level"],
        }),
      ),
    );
  });


  it("counts only the suites the run covers in its progress", async () => {
    setupSuccessfulRunMocks();
    mockRunProtocol.mockReturnValue(new Promise(() => {}));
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
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    // Tasks and OAuth are left out: two suites, Apps done, Protocol going.
    expect(
      await screen.findByText(
        "Running conformance checks. 1 of 2 suites done.",
      ),
    ).toBeInTheDocument();
  });


  it("runs an unchecked OAuth check but leaves it out of the score", async () => {
    const left = OAUTH_CATALOG[0]!;
    setupSuccessfulRunMocks({
      oauth: createOAuthResult({
        passed: false,
        outcome: "failed",
        steps: [
          {
            step: left.id as OAuthConformanceResult["steps"][number]["step"],
            title: left.title,
            summary: "…",
            status: "failed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
            error: { message: "profile shape is wrong" },
          },
          {
            step: "oauth_token_format",
            title: "Token Format",
            summary: "…",
            status: "passed",
            durationMs: 1,
            logs: [],
            httpAttempts: [],
          },
        ],
      }),
    });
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
    fireEvent.click(
      screen.getByRole("button", { name: /^OAuth.*checks selected$/ }),
    );
    fireEvent.click(
      screen.getByRole("checkbox", { name: `Run ${left.title}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));

    // Saved with the server's defaults, and the flow still ran.
    expect(onSaveServerDefaults).toHaveBeenCalledWith(
      "alpha",
      expect.objectContaining({ oauthUnscored: [left.id] }),
      {},
    );
    await waitFor(() => expect(mockStartOAuth).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
    );

    // The failed step reads as unscored, and does not fail the run.
    fireEvent.click(suiteHeader("oauth"));
    const row = screen.getByText(left.title).closest("button")!;
    expect(within(row).getByText("unscored")).toBeInTheDocument();
    // Its failure is reported, not counted: grey, not red. It shows once open.
    expect(within(row).queryByText("profile shape is wrong")).toBeNull();
    fireEvent.click(row);
    const message = screen.getByText("profile shape is wrong");
    expect(message).toHaveClass("text-muted-foreground");
    expect(message).not.toHaveClass("text-red-600");
    expect(screen.queryByText(/^Not conformant\./)).toBeNull();
    // The suite's badge follows the score, not the unscored failure.
    expect(
      within(suiteHeader("oauth")).getByText("PASSED"),
    ).toBeInTheDocument();
    expect(within(suiteHeader("oauth")).queryByText("FAILED")).toBeNull();
  });


  describe("tools the checks may call", () => {
    beforeEach(() => {
      mockListTools.mockResolvedValue({
        tools: [
          { name: "delete_row", annotations: { destructiveHint: true } },
          {
            name: "echo",
            annotations: { readOnlyHint: true },
            inputSchema: {
              type: "object",
              properties: { message: { type: "string" } },
            },
          },
          {
            name: "weather",
            annotations: { readOnlyHint: true },
            outputSchema: {
              type: "object",
              properties: { temperature: { type: "number" } },
            },
          },
        ],
      });
    });

    /** Setup on 2026-07-28, where the checks that call a tool run. */
    async function toStep2(pin = "2026-07-28") {
      const user = userEvent.setup();
      const alpha = createHttpServer({ name: "alpha" });
      render(
        <ConformanceTab
          server={alpha}
          servers={[alpha]}
          onSelectServer={vi.fn()}
        />,
      );
      fireEvent.click(screen.getAllByRole("button", { name: RUN_LABEL })[0]);
      if (pin !== "auto") {
        await user.click(
          screen.getByRole("combobox", { name: "Select protocol version" }),
        );
        await user.click(screen.getByRole("option", { name: pin }));
      }
      await continueSetup();
    }

    /** The field a tool dropdown sits in, with its arguments and level. */
    const fieldOf = (combobox: HTMLElement) =>
      within(combobox.parentElement as HTMLElement);

    /** Setup to step 2 with the Protocol suite open. */
    async function openProtocolChecks() {
      await toStep2();
      fireEvent.click(
        screen.getByRole("button", { name: /^Protocol.*checks selected$/ }),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: "Tool that emits logs" }),
        ).toBeEnabled(),
      );
    }

    it.each([
      {
        suite: "Protocol",
        field: "Tool that emits logs",
        row: "Logs Require A Log Level",
        missing: "2 optional checks need input",
        ready: "1 optional check needs input",
      },
      {
        suite: "Tasks",
        field: "Tool that creates a task",
        row: "Result Type Discipline",
        missing: "11 optional checks need input",
        ready: undefined,
      },
    ])(
      "keeps required-argument badges in $suite until arguments are valid",
      async ({ suite, field, row, missing, ready }) => {
        mockListTools.mockResolvedValue({
          tools: [
            {
              name: "echo",
              annotations: { readOnlyHint: true },
              inputSchema: {
                type: "object",
                properties: { projectId: { type: "string" } },
                required: ["projectId"],
              },
            },
          ],
        });
        const user = userEvent.setup();
        await toStep2();
        const header = screen.getByRole("button", {
          name: new RegExp(`^${suite}.*checks selected$`),
        });
        fireEvent.click(header);
        const tool = screen.getByRole("combobox", { name: field });
        await waitFor(() => expect(tool).toBeEnabled());
        await user.click(tool);
        await user.click(
          screen.getByRole("option", { name: toolOption("echo", "read-only") }),
        );
        const checkRow = screen.getByRole("button", {
          name: new RegExp(`^${row}`),
        });
        expect(checkRow).toHaveTextContent("Needs input");
        expect(
          within(header).getByText(inputBadge(missing)),
        ).toBeInTheDocument();

        // Filled in through the form built from the tool's input schema.
        const args = fieldOf(tool).getByPlaceholderText("Enter projectId");
        fireEvent.change(args, { target: { value: "project-1" } });
        expect(checkRow).toHaveTextContent("Input set");
        if (ready)
          expect(
            within(header).getByText(inputBadge(ready)),
          ).toBeInTheDocument();
        else expect(within(header).queryByText(/needs? input/)).toBeNull();

        // An emptied required box is not sent, so the check needs input again.
        fireEvent.change(args, { target: { value: "" } });
        expect(checkRow).toHaveTextContent("Needs input");
        fireEvent.click(header);
        expect(header).toHaveAttribute("aria-expanded", "false");
        expect(
          within(header).getByText(inputBadge(missing)),
        ).toBeInTheDocument();
      },
    );

    it.each([
      {
        suite: "Protocol",
        field: "Tool that emits logs",
        row: "Logs Require A Log Level",
      },
      {
        suite: "Tasks",
        field: "Tool that creates a task",
        row: "Result Type Discipline",
      },
    ])(
      "clears $suite badges after manual selection when the schema cannot be checked",
      async ({ suite, field, row }) => {
        mockListTools.mockResolvedValue({
          tools: [
            {
              name: "echo",
              annotations: { readOnlyHint: true },
              inputSchema: {
                type: "object",
                properties: {
                  d: { type: "string", pattern: "^\\d{4}\\-\\d{2}$" },
                },
              },
            },
          ],
        });
        const user = userEvent.setup();
        await toStep2();
        const header = screen.getByRole("button", {
          name: new RegExp(`^${suite}.*checks selected$`),
        });
        fireEvent.click(header);
        const tool = screen.getByRole("combobox", { name: field });
        await waitFor(() => expect(tool).toBeEnabled());
        const checkRow = screen.getByRole("button", {
          name: new RegExp(`^${row}`),
        });
        expect(checkRow).toHaveTextContent("Needs input");
        await user.click(tool);
        await user.click(
          screen.getByRole("option", { name: toolOption("echo", "read-only") }),
        );
        expect(checkRow).toHaveTextContent("Input set");
        // An optional argument: untick skip, then fill it in.
        fireEvent.click(fieldOf(tool).getByRole("checkbox", { name: "skip" }));
        fireEvent.change(fieldOf(tool).getByPlaceholderText("Enter d"), {
          target: { value: "2026-11" },
        });
        expect(checkRow).toHaveTextContent("Input set");
        fireEvent.click(header);
        if (suite === "Tasks")
          expect(within(header).queryByText(/needs? input/)).toBeNull();
        else
          expect(
            within(header).getByText(
              inputBadge("1 optional check needs input"),
            ),
          ).toBeInTheDocument();
      },
    );

    it("sends the output check's tool on its own", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      await user.click(
        screen.getByRole("combobox", { name: "Tool to check output" }),
      );
      // Only tools that declare an output schema can be graded.
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(
        ["Not set", "weather·read-only"],
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() =>
        expect(mockRunProtocol).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining({
            probes: { toolCallProbe: { toolName: "weather" } },
          }),
        ),
      );
    });

    it("asks under the check which tool to call, and runs with it", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();

      // One field per tool, under the check that calls it.
      expect(
        screen.getByRole("combobox", { name: "Tool that asks for input" }),
      ).toBeInTheDocument();
      // The log level shows only once a tool is picked.
      expect(
        screen.queryByRole("combobox", { name: "Log level to request" }),
      ).toBeNull();

      const logs = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await user.click(logs);
      // Read-only tools first, and a warning on one that may modify data.
      const options = screen.getAllByRole("option").map((o) => o.textContent);
      expect(options).toEqual([
        "Not set",
        "echo·read-only",
        "weather·read-only",
        "delete_row·may modify data",
      ]);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      // A form from the tool's input schema; message is optional, so it
      // starts skipped.
      fireEvent.click(fieldOf(logs).getByRole("checkbox", { name: "skip" }));
      fireEvent.change(fieldOf(logs).getByPlaceholderText("Enter message"), {
        target: { value: "hi" },
      });
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeEnabled();

      // The level the log level advice asks for: the SDK's default until
      // picked.
      const level = screen.getByRole("combobox", {
        name: "Log level to request",
      });
      expect(level).toHaveTextContent("warning");
      await user.click(level);
      await user.click(screen.getByRole("option", { name: "info" }));

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      const sent = {
        probes: {
          logProbe: {
            toolName: "echo",
            arguments: { message: "hi" },
            level: "info",
          },
        },
      };
      await waitFor(() =>
        expect(mockRunProtocol).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining(sent),
        ),
      );

      // Kept for the server: Run again calls the same tool.
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "Run again" })).toBeEnabled(),
      );
      mockRunProtocol.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Run again" }));
      await waitFor(() =>
        expect(mockRunProtocol).toHaveBeenCalledWith(
          "alpha",
          expect.objectContaining(sent),
        ),
      );
    });

    it("lists the tool's own arguments as fields", async () => {
      const user = userEvent.setup();
      await openProtocolChecks();
      const logs = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await user.click(logs);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      expect(fieldOf(logs).getByText("message")).toBeInTheDocument();
      expect(
        fieldOf(logs).getByPlaceholderText("Enter message"),
      ).toBeInTheDocument();
      expect(fieldOf(logs).queryByRole("switch")).toBeNull();
    });

    it("flags the checks that need an input before the suite is opened", async () => {
      const user = userEvent.setup();
      await toStep2();

      // Closed: the header says how many picked checks still need one.
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      expect(header).toHaveAttribute("aria-expanded", "false");
      expect(
        within(header).getByText(inputBadge("3 optional checks need input")),
      ).toBeInTheDocument();
      // The protocol suite runs without these tools, so the badge says so.
      expect(within(header).getByText("optional").tagName).toBe("EM");

      fireEvent.click(header);
      // Three protocol checks, the log advice, and eleven Tasks checks.
      expect(screen.getAllByText("Needs input")).toHaveLength(15);
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: "Tool that emits logs" }),
        ).toBeEnabled(),
      );
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      expect(screen.getAllByText("Input set")).toHaveLength(2);
      expect(screen.getAllByText("Needs input")).toHaveLength(13);
      expect(
        within(header).getByText(inputBadge("2 optional checks need input")),
      ).toBeInTheDocument();
    });

    it("shows checks that need input unchecked until they have it", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await toStep2();

      // Three protocol checks still need a tool: the count leaves them out,
      // so the suite's box shows a dash.
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      const [, picked, total] = header
        .textContent!.match(/(\d+)\/(\d+) checks selected/)!
        .map(Number);
      expect(picked).toBe(total! - 3);
      const suiteBox = screen.getByRole("checkbox", { name: "Run Protocol" });
      expect(suiteBox).toHaveAttribute("data-state", "indeterminate");

      fireEvent.click(header);
      const logsCheck = screen.getByRole("checkbox", {
        name: "Run Logs Require A Log Level",
      });
      expect(logsCheck).toHaveAttribute("data-state", "unchecked");
      expect(logsCheck).toBeDisabled();

      // The box toggles: the dash leaves the suite out, and selecting all
      // again shakes the needs-input tag as it comes back.
      const badge = inputBadge("3 optional checks need input");
      expect(within(header).getByText(badge)).not.toHaveClass(
        "animate-needs-input-shake",
      );
      fireEvent.click(suiteBox);
      expect(header).toHaveTextContent(`0/${total} checks selected`);
      expect(suiteBox).toHaveAttribute("data-state", "unchecked");
      expect(within(header).queryByText(/needs? input/)).toBeNull();
      fireEvent.click(suiteBox);
      expect(header).toHaveTextContent(
        `${total! - 3}/${total} checks selected`,
      );
      expect(suiteBox).toHaveAttribute("data-state", "indeterminate");
      expect(within(header).getByText(badge)).toHaveClass(
        "animate-needs-input-shake",
      );

      // The tool field stays under the locked check, so it can still be set.
      const logs = screen.getByRole("combobox", {
        name: "Tool that emits logs",
      });
      await waitFor(() => expect(logs).toBeEnabled());
      await user.click(logs);
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      expect(logsCheck).toHaveAttribute("data-state", "checked");
      expect(logsCheck).toBeEnabled();
      expect(header).toHaveTextContent(
        `${total! - 2}/${total} checks selected`,
      );
      expect(suiteBox).toHaveAttribute("data-state", "indeterminate");

      // The run still sends the checks without a tool, so the result reports
      // them as not run for want of input, like Run again does.
      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      const { checkIds } = mockRunProtocol.mock.calls[0]![1] as {
        checkIds?: string[];
      };
      expect(checkIds).toBeUndefined();
    });

    it("shades the output check when no tool declares an output schema", async () => {
      const user = userEvent.setup();
      mockListTools.mockResolvedValue({
        tools: [{ name: "echo", annotations: { readOnlyHint: true } }],
      });
      await toStep2();
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      fireEvent.click(header);
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", { name: "Tool that emits logs" }),
        ).toBeEnabled(),
      );

      // Nothing to grade, so the check does not apply: no field, no tag, no
      // count. It stays picked, so it runs once a tool declares a schema.
      expect(
        screen.queryByRole("combobox", { name: "Tool to check output" }),
      ).toBeNull();
      const box = screen.getByRole("checkbox", {
        name: "Run Tool Output Schema Honored",
      });
      expect(box).toBeChecked();
      const row = box.closest("label")!.parentElement!;
      expect(row).toHaveClass("opacity-50");
      await user.hover(within(row).getByText("Tool Output Schema Honored"));
      expect(await screen.findByRole("tooltip")).toHaveTextContent(
        "No tool on this server declares an output schema, so this check does not apply.",
      );
      expect(
        within(header).getByText(inputBadge("2 optional checks need input")),
      ).toBeInTheDocument();
    });

    it("asks only for the output tool on Auto, where the 2026-07-28 checks do not run", async () => {
      await toStep2("auto");
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      // Auto negotiates a 2025 revision. The output schema rule is in
      // 2025-06-18 and 2025-11-25, so that check runs and needs its tool.
      expect(
        within(header).getByText(inputBadge("1 optional check needs input")),
      ).toBeInTheDocument();
      fireEvent.click(header);
      // Tasks needs its tool on Auto as before; the output check is one more.
      expect(screen.getAllByText("Needs input")).toHaveLength(12);
      expect(
        screen.getByRole("combobox", { name: "Tool to check output" }),
      ).toBeInTheDocument();
      // The tools only 2026-07-28 checks call are still not asked for.
      expect(
        screen.queryByRole("combobox", { name: "Tool that emits logs" }),
      ).toBeNull();
      expect(
        screen.queryByRole("combobox", { name: "Tool that asks for input" }),
      ).toBeNull();
    });

    it("asks for no protocol tool on 2025-03-26, which has no outputSchema", async () => {
      await toStep2("2025-03-26");
      const header = screen.getByRole("button", {
        name: /^Protocol.*checks selected$/,
      });
      expect(within(header).queryByText(/need(s)? input/)).toBeNull();
      fireEvent.click(header);
      expect(
        screen.queryByRole("combobox", { name: "Tool to check output" }),
      ).toBeNull();
      expect(
        screen.queryByRole("checkbox", { name: "Run Tool Output Schema Honored" }),
      ).toBeNull();
    });

    it.each(["2025-06-18", "2025-11-25"])(
      "asks for the output tool on %s, where the rule exists too",
      async (pin) => {
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Protocol.*checks selected$/,
        });
        fireEvent.click(header);
        // Picked, and waiting on its tool: the app shows such a row unchecked
        // and locked until a tool is set, as it does on 2026-07-28.
        expect(
          screen.getByRole("checkbox", { name: "Run Tool Output Schema Honored" }),
        ).toBeDisabled();
        expect(
          within(header).getByText(inputBadge("1 optional check needs input")),
        ).toBeInTheDocument();
        expect(
          screen.getByRole("combobox", { name: "Tool to check output" }),
        ).toBeInTheDocument();
        expect(
          screen.queryByRole("combobox", { name: "Tool that emits logs" }),
        ).toBeNull();
      },
    );

    it.each([
      ["auto", undefined],
      ["2025-11-25", undefined],
      ["2026-07-28", undefined],
      ["2026-07-28", "required"],
      ["2026-07-28", "optional"],
    ])(
      "flags missing Tasks inputs on %s with task support %s even when the suite is closed",
      async (pin, taskSupport) => {
        if (taskSupport) {
          mockListTools.mockResolvedValue({
            tools: [
              {
                name: "echo",
                annotations: { readOnlyHint: true },
                execution: { taskSupport },
              },
            ],
          });
        }
        const user = userEvent.setup();
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Tasks.*checks selected$/,
        });
        expect(header).toHaveAttribute("aria-expanded", "false");
        expect(
          within(header).getByText(inputBadge("11 optional checks need input")),
        ).toBeInTheDocument();
        expect(within(header).getByText("optional").tagName).toBe("EM");

        const suite = screen.getByRole("checkbox", { name: "Run Tasks" });
        // Every check is picked and the rest wait on input: the box shows a
        // dash, a click leaves the suite out, and the next picks every check
        // again with the tag shaking.
        expect(suite).toHaveAttribute("data-state", "indeterminate");
        fireEvent.click(suite);
        expect(suite).toHaveAttribute("data-state", "unchecked");
        expect(within(header).queryByText(/needs? input/)).toBeNull();
        fireEvent.click(suite);
        expect(suite).toHaveAttribute("data-state", "indeterminate");
        expect(
          within(header).getByText(inputBadge("11 optional checks need input")),
        ).toHaveClass("animate-needs-input-shake");

        fireEvent.click(header);
        const tool = await screen.findByRole("combobox", {
          name: "Tool that creates a task",
        });
        await waitFor(() => expect(tool).toBeEnabled());
        const taskRow = screen.getByRole("button", {
          name: /^Undeclared Task Creation Refused/,
        });
        expect(taskRow).toHaveTextContent("Needs input");
        // A picked check without its tool sits the run out: shown unchecked,
        // and locked until the tool is set.
        const typeCheck = screen.getByRole("checkbox", {
          name: "Run Result Type Discipline",
        });
        expect(typeCheck).toHaveAttribute("data-state", "unchecked");
        expect(typeCheck).toBeDisabled();
        await user.click(
          screen.getByRole("combobox", { name: "Tool that creates a task" }),
        );
        await user.click(
          screen.getByRole("option", { name: toolOption("echo", "read-only") }),
        );
        expect(within(header).queryByText(/needs? input/)).toBeNull();
        expect(taskRow).toHaveTextContent("Input set");
        expect(typeCheck).toHaveAttribute("data-state", "checked");
        expect(typeCheck).toBeEnabled();

        await user.click(
          screen.getByRole("combobox", { name: "Tool that creates a task" }),
        );
        await user.click(screen.getByRole("option", { name: "Not set" }));
        expect(taskRow).toHaveTextContent("Needs input");
        fireEvent.click(header);
        expect(header).toHaveAttribute("aria-expanded", "false");
        expect(
          within(header).getByText(inputBadge("11 optional checks need input")),
        ).toBeInTheDocument();
      },
    );

    it.each([
      ["auto", "required"],
      ["auto", "optional"],
      ["2025-11-25", "required"],
      ["2025-11-25", "optional"],
    ])(
      "does not require a Tasks input on %s when a tool advertises %s task support",
      async (pin, taskSupport) => {
        mockListTools.mockResolvedValue({
          tools: [
            {
              name: "create_task",
              execution: { taskSupport },
              inputSchema: { type: "object", properties: {} },
              annotations: { readOnlyHint: true },
            },
          ],
        });
        const user = userEvent.setup();
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Tasks.*checks selected$/,
        });
        await waitFor(() =>
          expect(within(header).queryByText(/needs? input/)).toBeNull(),
        );
        fireEvent.click(header);
        const taskRow = screen.getByRole("button", {
          name: /^Result Type Discipline/,
        });
        expect(within(taskRow).queryByText("Needs input")).toBeNull();
        const tool = screen.getByRole("combobox", {
          name: "Tool that creates a task",
        });
        await waitFor(() => expect(tool).toBeEnabled());
        expect(tool).toHaveTextContent("Not set");

        await user.click(tool);
        await user.click(
          screen.getByRole("option", { name: toolOption("create_task", "read-only") }),
        );
        expect(taskRow).toHaveTextContent("Input set");
        await user.click(tool);
        await user.click(screen.getByRole("option", { name: "Not set" }));
        expect(within(taskRow).queryByText("Needs input")).toBeNull();
        expect(within(header).queryByText(/needs? input/)).toBeNull();
      },
    );

    it.each(["auto", "2025-11-25"])(
      "keeps Tasks warnings on %s when the runner's automatic tool needs arguments",
      async (pin) => {
        mockListTools.mockResolvedValue({
          tools: [
            {
              name: "z_create",
              execution: { taskSupport: "required" },
              inputSchema: {
                type: "object",
                properties: { message: { type: "string" } },
                required: ["message"],
              },
            },
            {
              name: "a_create",
              execution: { taskSupport: "required" },
              inputSchema: { type: "object", properties: {} },
            },
            {
              name: "optional_create",
              execution: { taskSupport: "optional" },
              inputSchema: { type: "object", properties: {} },
            },
          ],
        });
        await toStep2(pin);
        const header = screen.getByRole("button", {
          name: /^Tasks.*checks selected$/,
        });
        fireEvent.click(header);
        await waitFor(() =>
          expect(
            screen.getByRole("combobox", {
              name: "Tool that creates a task",
            }),
          ).toBeEnabled(),
        );
        expect(
          within(header).getByText(inputBadge("11 optional checks need input")),
        ).toBeInTheDocument();
        expect(
          screen.getByRole("button", {
            name: /^Result Type Discipline/,
          }),
        ).toHaveTextContent("Needs input");
      },
    );

    it("still requires a Tasks input when a tool forbids task execution", async () => {
      mockListTools.mockResolvedValue({
        tools: [{ name: "echo", execution: { taskSupport: "forbidden" } }],
      });
      await toStep2("2025-11-25");
      const header = screen.getByRole("button", {
        name: /^Tasks.*checks selected$/,
      });
      fireEvent.click(header);
      await waitFor(() =>
        expect(
          screen.getByRole("combobox", {
            name: "Tool that creates a task",
          }),
        ).toBeEnabled(),
      );
      expect(
        within(header).getByText(inputBadge("11 optional checks need input")),
      ).toBeInTheDocument();
    });

    it("asks once for the shared Tasks tool and its answers", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await toStep2("auto");
      fireEvent.click(
        screen.getByRole("button", { name: /^Tasks.*checks selected$/ }),
      );
      const tool = await screen.findByRole("combobox", {
        name: "Tool that creates a task",
      });
      await waitFor(() => expect(tool).toBeEnabled());
      // One field: the other checks that call it point to it.
      expect(
        screen.getAllByRole("combobox", { name: "Tool that creates a task" }),
      ).toHaveLength(1);
      expect(
        screen.getAllByRole("checkbox", { name: "Use suite default" }).length,
      ).toBeGreaterThan(0);
      // The answers need a tool first.
      expect(
        screen.queryByRole("textbox", {
          name: "Answers to the task's questions (optional)",
        }),
      ).toBeNull();

      await user.click(tool);
      await user.click(screen.getByRole("option", { name: toolOption("echo", "read-only") }));

      const answers = screen.getByRole("textbox", {
        name: "Answers to the task's questions (optional)",
      });
      fireEvent.change(answers, { target: { value: "[1]" } });
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeDisabled();
      // The message is tied to the box, so a screen reader reads it too.
      expect(answers).toHaveAccessibleDescription(/Enter a JSON object/);
      // Past the routes' cap the run would only get a 400.
      fireEvent.change(answers, {
        target: { value: JSON.stringify({ confirm: "x".repeat(10_001) }) },
      });
      expect(answers).toHaveAccessibleDescription(/under 10,000 characters/);
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeDisabled();
      fireEvent.change(answers, {
        target: { value: '{"confirm": {"action": "accept"}}' },
      });
      expect(screen.getByRole("button", { name: RUN_LABEL })).toBeEnabled();

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() =>
        expect(mockRunTasks).toHaveBeenCalledWith("alpha", {
        runTimeoutSeconds: 300,
        remainingRunTimeoutMs: expect.any(Number),
        signal: expect.any(AbortSignal),
          toolName: "echo",
          protocolVersion: "2025-11-25",
          inputResponses: { confirm: { action: "accept" } },
        }),
      );
    });

    it("keeps the shared answers box when the flagged update check is hidden", async () => {
      enabledFlags.delete("conformance-tasks-update-check");
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await toStep2("auto");
      fireEvent.click(
        screen.getByRole("button", { name: /^Tasks.*checks selected$/ }),
      );
      const tool = await screen.findByRole("combobox", {
        name: "Tool that creates a task",
      });
      await waitFor(() => expect(tool).toBeEnabled());
      await user.click(tool);
      await user.click(screen.getByRole("option", { name: toolOption("echo", "read-only") }));

      expect(
        screen.queryByText(TASKS_CHECK_CATALOG["tasks-update-ack-shape"].title),
      ).toBeNull();
      expect(
        screen.queryByRole("textbox", {
          name: "Answers to the task's questions (optional)",
        }),
      ).toBeInTheDocument();
    });

    it("lists the tools once for every field, across pages", async () => {
      mockListTools.mockReset();
      mockListTools
        .mockResolvedValueOnce({
          tools: [{ name: "echo", annotations: { readOnlyHint: true } }],
          nextCursor: "page-2",
        })
        .mockResolvedValueOnce({
          tools: [{ name: "ask_user", annotations: { readOnlyHint: true } }],
        });
      const user = userEvent.setup();
      await openProtocolChecks();

      await user.click(
        screen.getByRole("combobox", { name: "Tool that asks for input" }),
      );
      expect(
        screen.getByRole("option", { name: toolOption("ask_user", "read-only") }),
      ).toBeInTheDocument();
      // Two fields, two pages: one call per page, not one per field.
      expect(mockListTools).toHaveBeenCalledTimes(2);
      expect(mockListTools).toHaveBeenLastCalledWith(
        expect.objectContaining({ cursor: "page-2" }),
      );
    });

    it("says when the server pages past what can be listed", async () => {
      // Never stops paging: the list stops at its cap and says so.
      mockListTools.mockReset();
      mockListTools.mockResolvedValue({
        tools: [{ name: "echo", annotations: { readOnlyHint: true } }],
        nextCursor: "more",
      });
      await openProtocolChecks();

      expect(mockListTools).toHaveBeenCalledTimes(50);
      expect(
        screen.getAllByText(/lists more tools than can be shown here/)[0],
      ).toBeInTheDocument();
    });

    it("never sends a tool for a check left out of the run", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      // The check and the advice that would call it are left out.
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Logs Require A Log Level" }),
      );
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Log Level Filtering" }),
      );
      expect(
        screen.queryByRole("combobox", { name: "Tool that emits logs" }),
      ).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      expect(mockRunProtocol.mock.calls[0]![1]).not.toHaveProperty("probes");
      expect(mockRunProtocol.mock.calls[0]![1].readinessIds).not.toContain(
        "readiness-log-level-filtering",
      );
    });

    it("lists the advice under the checks, and moves the log tool to it when only it calls the tool", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();
      // Protocol, Tasks and OAuth each list theirs; Apps has none.
      expect(
        screen.getAllByText(/^Advice: \d+ tips?, run with the checks above\.$/),
      ).toHaveLength(3);
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      // Under the advice row: its own dropdown, filled with the check's tool,
      // and the level.
      expect(
        screen.getByRole("checkbox", {
          name: "Use the tool from Logs Require A Log Level",
        }),
      ).toBeChecked();
      expect(
        screen.getByRole("combobox", {
          name: "Tool that emits logs for Log Level Filtering",
        }),
      ).toHaveTextContent("echo");
      expect(
        screen.getByRole("combobox", { name: "Log level to request" }),
      ).toBeInTheDocument();

      // Only the advice calls it now, so the tool field moves to its row.
      fireEvent.click(
        screen.getByRole("checkbox", { name: "Run Logs Require A Log Level" }),
      );
      expect(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      ).toHaveTextContent("echo");
      // Another advice left out is not asked for.
      fireEvent.click(
        screen.getByRole("checkbox", {
          name: "Run Explicit Session Termination",
        }),
      );

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      const sent = mockRunProtocol.mock.calls[0]![1];
      expect(sent.probes).toEqual({ logProbe: { toolName: "echo" } });
      expect(sent.checkIds).not.toContain("modern-logs-require-log-level");
      expect(sent.readinessIds).toContain("readiness-log-level-filtering");
      expect(sent.readinessIds).not.toContain("readiness-session-termination");
    });

    it("lets the advice pick its own log tool, and sends it with the run", async () => {
      const user = userEvent.setup();
      setupSuccessfulRunMocks();
      await openProtocolChecks();
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );

      const inherit = screen.getByRole("checkbox", {
        name: "Use the tool from Logs Require A Log Level",
      });
      const adviceTool = screen.getByRole("combobox", {
        name: "Tool that emits logs for Log Level Filtering",
      });
      await user.click(adviceTool);
      await user.click(
        screen.getByRole("option", { name: toolOption("weather", "read-only") }),
      );
      expect(inherit).not.toBeChecked();
      expect(adviceTool).toHaveTextContent("weather");
      // The check keeps its own tool.
      expect(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      ).toHaveTextContent("echo");

      fireEvent.click(screen.getByRole("button", { name: RUN_LABEL }));
      await waitFor(() => expect(mockRunProtocol).toHaveBeenCalled());
      expect(mockRunProtocol.mock.calls[0]![1].probes).toEqual({
        logProbe: { toolName: "echo" },
        logLevelOverride: { toolName: "weather" },
      });
    });

    it("drops and brings back the advice with the suite's box", async () => {
      const user = userEvent.setup();
      await openProtocolChecks();
      // The advice calls the logs tool, so it can run once that is set.
      await user.click(
        screen.getByRole("combobox", { name: "Tool that emits logs" }),
      );
      await user.click(
        screen.getByRole("option", { name: toolOption("echo", "read-only") }),
      );
      const suite = screen.getByRole("checkbox", { name: "Run Protocol" });
      const advice = screen.getByRole("checkbox", {
        name: "Run Log Level Filtering",
      });
      expect(advice).toHaveAttribute("data-state", "checked");

      // Two protocol checks still need a tool, so the box shows a dash. A
      // click leaves the suite out, advice included; the next picks it all
      // back and shakes the needs-input tag.
      expect(suite).toHaveAttribute("data-state", "indeterminate");
      fireEvent.click(suite);
      expect(suite).toHaveAttribute("data-state", "unchecked");
      expect(advice).toHaveAttribute("data-state", "unchecked");
      fireEvent.click(suite);
      expect(suite).toHaveAttribute("data-state", "indeterminate");
      expect(advice).toHaveAttribute("data-state", "checked");
      expect(advice).toBeEnabled();
      expect(
        screen.getByText(inputBadge("2 optional checks need input")),
      ).toHaveClass("animate-needs-input-shake");
    });
  });

});
