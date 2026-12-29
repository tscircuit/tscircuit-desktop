import "../../src/index.css";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import type { DesktopBridge } from "@t3tools/contracts";
import { render } from "../../test/render";
import { formatImportAssumption } from "@t3tools/shared/circuithub/api";
import { CircuithubQuotePanel } from "../../src/tscircuit/CircuithubQuotePanel";

const { requestBrowser } = vi.hoisted(() => ({ requestBrowser: vi.fn() }));
vi.mock(import("../../src/tscircuit/circuithubBrowser"), () => ({
  requestCircuithubBrowser: requestBrowser,
}));
const account = {
  connected: false,
  displayName: null,
  expiresAt: null,
  loginPending: false,
  persistent: false,
  progress: null,
};
const props = {
  projectName: "board",
  run: 1,
  circuitJsonText: null,
  ready: true,
  files: async () => ({}),
};
function withDesktopBridge(value: Pick<DesktopBridge, "circuithub"> | undefined) {
  const descriptor = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  Object.defineProperty(window, "desktopBridge", { value, configurable: true });
  return {
    [Symbol.dispose]() {
      if (descriptor) Object.defineProperty(window, "desktopBridge", descriptor);
      else Reflect.deleteProperty(window, "desktopBridge");
      requestBrowser.mockReset();
    },
  };
}

it("connects automatically after browser authorization without asking for a callback URL", async () => {
  using _bridge = withDesktopBridge(undefined);
  const authorizationUrl =
    "https://app.circuithub.com/oauth/authorize?redirect_uri=https://preview.example/api/circuithub/callback&state=nonce";
  let connected = false;
  let loginPending = false;
  requestBrowser.mockImplementation(async (request) => {
    if (request.action === "login") loginPending = true;
    return {
      ok: true,
      account: { ...account, connected, loginPending: loginPending && !connected },
      quote: null,
      error: null,
      authorizationUrl: connected ? null : authorizationUrl,
    };
  });
  await using screen = await render(
    <div>
      <CircuithubQuotePanel {...props} />
    </div>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Sign in to CircuitHub", exact: true }).click();
  await expect
    .element(screen.getByRole("link", { name: "Authorize CircuitHub" }))
    .toHaveAttribute("href", authorizationUrl);
  expect(screen.container.querySelector('input[type="password"]')).toBeNull();
  connected = true;
  await screen.getByText("Account details", { exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Disconnect", exact: true }))
    .toBeVisible();
  expect(requestBrowser.mock.calls.some(([request]) => request.action === "complete_login")).toBe(
    false,
  );
});

it("makes the native authorization handler the primary desktop action", async () => {
  const native = vi.fn(async () => ({
    ok: true,
    account: { ...account, loginPending: false },
    quote: null,
    error: null,
  }));
  using _bridge = withDesktopBridge({ circuithub: native });
  await using screen = await render(
    <div>
      <CircuithubQuotePanel {...props} />
    </div>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Sign in to CircuitHub", exact: true }).click();
  expect(native).toHaveBeenCalledWith({ action: "login" });
  expect(requestBrowser).not.toHaveBeenCalled();
  expect(screen.container.querySelector('a[href="https://app.circuithub.com/"]')).toBeNull();
});

it.each(["browser", "desktop"] as const)(
  "requires classification for new projects and permits project fallback via %s",
  async (runtime) => {
    using _bridge = withDesktopBridge(
      runtime === "desktop" ? { circuithub: requestBrowser } : undefined,
    );
    const connectedAccount = {
      ...account,
      connected: true,
      displayName: "abse",
      expiresAt: 1,
      scope: "read design issues",
    };
    requestBrowser.mockImplementation(async (request) => ({
      ok: request.action !== "create",
      account: connectedAccount,
      quote: null,
      error:
        request.action === "create"
          ? "CircuitHub rejected POST /upload-sessions/session-1/import (HTTP 400): Check project details"
          : null,
      workspaces:
        request.action === "workspaces"
          ? [
              { slug: "seveibar", name: "Seve's team" },
              { slug: "another-team", name: "Another team" },
            ]
          : undefined,
    }));
    await using screen = await render(
      <div>
        <CircuithubQuotePanel
          {...props}
          files={async () => ({
            "board.kicad_pcb": "pcb",
            "board.kicad_sch": "schematic",
            "board.kicad_pro": "project",
          })}
        />
      </div>,
      { router: false },
    );
    await screen.getByRole("combobox", { name: "Workspace", exact: true }).click();
    await page.getByRole("option", { name: "Seve's team (seveibar)", exact: true }).click();
    await expect.element(screen.getByLabelText("Existing project ID (optional)")).toBeVisible();
    await expect
      .element(screen.getByRole("combobox", { name: "Export classification", exact: true }))
      .toHaveTextContent("Choose a classification");
    await expect
      .element(screen.getByRole("button", { name: "Get quote", exact: true }))
      .toBeDisabled();
    await screen.getByLabelText("Existing project ID (optional)").fill("123");
    await expect
      .element(screen.getByRole("button", { name: "Quote new revision", exact: true }))
      .toBeEnabled();
    await expect
      .element(screen.getByRole("combobox", { name: "Export classification", exact: true }))
      .toHaveAttribute("aria-required", "false");
    await expect
      .element(screen.getByRole("combobox", { name: "Export classification", exact: true }))
      .toHaveTextContent("Use existing project classification");
    await screen.getByRole("button", { name: "Quote new revision", exact: true }).click();
    expect(requestBrowser).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "create",
        projectId: 123,
        exportClassification: "",
        quantities: [5],
      }),
    );
    await screen.getByLabelText("Existing project ID (optional)").fill("");
    await expect
      .element(screen.getByRole("button", { name: "Get quote", exact: true }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("combobox", { name: "Export classification", exact: true }))
      .toHaveAttribute("aria-required", "true");
    await expect
      .element(screen.getByRole("combobox", { name: "Export classification", exact: true }))
      .toHaveTextContent("Choose a classification");
    await expect
      .element(screen.getByRole("combobox", { name: "Board quantity", exact: true }))
      .toHaveTextContent("5");
    await screen.getByRole("combobox", { name: "Export classification", exact: true }).click();
    await page.getByRole("option", { name: "EAR99", exact: true }).click();
    await screen.getByRole("button", { name: "Get quote", exact: true }).click();
    await page
      .getByRole("textbox", { name: "CircuitHub project name", exact: true })
      .fill("Voltage divider v2");
    await page.getByRole("button", { name: "Create project and get quote", exact: true }).click();
    expect(requestBrowser).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "create",
        workspace: "seveibar",
        exportClassification: "EAR99",
        quantities: [5],
      }),
    );
    await expect
      .element(
        screen.getByText(
          "CircuitHub rejected POST /upload-sessions/session-1/import (HTTP 400): Check project details",
          {
            exact: true,
          },
        ),
      )
      .toBeVisible();
    await screen.getByRole("combobox", { name: "Board quantity", exact: true }).click();
    await page.getByRole("option", { name: "10", exact: true }).click();
    await screen.getByRole("combobox", { name: "Export classification", exact: true }).click();
    await page.getByRole("option", { name: "Not export controlled", exact: true }).click();
    await screen.getByRole("button", { name: "Get quote", exact: true }).click();
    await page
      .getByRole("textbox", { name: "CircuitHub project name", exact: true })
      .fill("Voltage divider v2");
    await page.getByRole("button", { name: "Create project and get quote", exact: true }).click();
    expect(requestBrowser).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "create",
        workspace: "seveibar",
        exportClassification: "not_export_controlled",
        quantities: [10],
      }),
    );
    await screen.getByRole("combobox", { name: "Board quantity", exact: true }).click();
    await page.getByRole("option", { name: "Custom quantity", exact: true }).click();
    const customQuantity = screen.getByRole("spinbutton", {
      name: "Custom board quantity",
      exact: true,
    });
    for (const value of ["", "0", "1.5", "100001"]) {
      await customQuantity.fill(value);
      await expect
        .element(screen.getByRole("button", { name: "Get quote", exact: true }))
        .toBeDisabled();
    }
    await customQuantity.fill("75");
    await screen.getByRole("combobox", { name: "Export classification", exact: true }).click();
    await page.getByRole("option", { name: "Other classification (ECCN)", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Get quote", exact: true }))
      .toBeDisabled();
    await screen.getByLabelText("Custom export classification", { exact: true }).fill("3A001");
    await screen.getByRole("button", { name: "Get quote", exact: true }).click();
    await page
      .getByRole("textbox", { name: "CircuitHub project name", exact: true })
      .fill("Voltage divider v2");
    await page.getByRole("button", { name: "Create project and get quote", exact: true }).click();
    expect(requestBrowser).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "create",
        workspace: "seveibar",
        exportClassification: "3A001",
        quantities: [75],
      }),
    );
  },
);

it("asks for a new project name, supports cancel and duplicate recovery, then reuses the project for revisions", async () => {
  using _bridge = withDesktopBridge(undefined);
  let creations = 0;
  let prices = 0;
  const connectedAccount = { ...account, connected: true, scope: "read design issues" };
  requestBrowser.mockImplementation(async (request) => {
    const duplicate = request.action === "create" && ++creations === 1;
    const revisionId =
      request.action === "refresh" ? request.revisionId : 24 + Math.max(0, creations - 2);
    const priced = request.action === "refresh";
    return {
      ok: !duplicate,
      account: connectedAccount,
      error: duplicate ? "A project with this name already exists" : null,
      errorCode: duplicate ? "project_name_conflict" : undefined,
      workspaces:
        request.action === "workspaces" ? [{ slug: "seveibar", name: "Seve's team" }] : undefined,
      quote:
        (request.action === "create" && !duplicate) || priced
          ? {
              projectId: 12,
              revisionId,
              camReady: true,
              ...(!priced
                ? {
                    importAssumptions: [{ tag: "bom_columns", contents: ["MPN"] }].map(
                      formatImportAssumption,
                    ),
                  }
                : {}),
              requestedQuantities: [5],
              pendingQuantities: priced ? [] : [5],
              quotes: priced
                ? [
                    {
                      id: ++prices,
                      quantity: 5,
                      currency: "USD",
                      status: prices === 1 ? "pending" : "ready",
                      orderable: true,
                      blockers: [],
                      offers: [
                        {
                          id: 1,
                          service: "Standard",
                          total: "125",
                          unitPrice: "25",
                          ships: "Dec 12",
                          checkoutUrl: "https://app.circuithub.com/quote/1",
                        },
                      ],
                    },
                  ]
                : [],
              unresolvedParts: [],
            }
          : null,
    };
  });
  await using screen = await render(
    <div>
      <CircuithubQuotePanel
        {...props}
        files={async () => ({
          "board.kicad_pcb": "pcb",
          "board.kicad_sch": "schematic",
          "board.kicad_pro": "project",
        })}
      />
    </div>,
    { router: false },
  );
  await screen.getByRole("combobox", { name: "Export classification", exact: true }).click();
  await page.getByRole("option", { name: "EAR99", exact: true }).click();
  await screen.getByRole("button", { name: "Get quote", exact: true }).click();
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(creations).toBe(0);
  await screen.getByRole("button", { name: "Get quote", exact: true }).click();
  await page
    .getByRole("textbox", { name: "CircuitHub project name", exact: true })
    .fill("Motor controller");
  await page.getByRole("button", { name: "Create project and get quote", exact: true }).click();
  await expect
    .element(page.getByRole("dialog", { name: "Name your CircuitHub project" }))
    .toBeVisible();
  await expect
    .element(
      page.getByText(
        "A project with this name already exists in this workspace. Choose another name.",
        { exact: true },
      ),
    )
    .toBeVisible();
  await page
    .getByRole("textbox", { name: "CircuitHub project name", exact: true })
    .fill("Motor controller v2");
  await page.getByRole("button", { name: "Create project and get quote", exact: true }).click();
  expect(requestBrowser).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "create",
      projectTitle: "Motor controller v2",
      projectName: "board",
    }),
  );
  await screen.getByText("Import notes", { exact: true }).click();
  await expect.element(screen.getByText("BOM columns: MPN.", { exact: true })).toBeVisible();
  expect(screen.container.textContent).not.toContain('"tag":"bom_columns"');
  const serviceCell = screen.getByRole("cell", { name: /^Standard\b/ });
  await expect.element(serviceCell).toBeVisible();
  expect(requestBrowser).toHaveBeenCalledWith({
    action: "refresh",
    projectId: 12,
    revisionId: 24,
    quantities: [5],
  });
  await screen.getByText("5 boards · Details", { exact: true }).click();
  await expect.element(screen.getByText("Origin not provided", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Not provided", { exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "Review in CircuitHub" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Refresh prices", exact: true }).click();
  await expect.element(screen.getByRole("link", { name: "Review in CircuitHub" })).toBeVisible();
  await screen.getByRole("button", { name: "Quote new revision", exact: true }).click();
  expect(requestBrowser).toHaveBeenCalledWith(
    expect.objectContaining({ action: "create", projectId: 12 }),
  );
  await expect
    .element(page.getByRole("dialog", { name: "Name your CircuitHub project" }))
    .not.toBeInTheDocument();
});

it.each([
  {
    status: "ready",
    orderable: false,
    checkoutUrl: "https://app.circuithub.com/quote/1",
    manualQuoteReasons: [],
    expected: "Not orderable",
  },
  {
    status: "ready",
    orderable: true,
    checkoutUrl: null,
    manualQuoteReasons: [],
    expected: "No review link",
  },
  {
    status: "manual_quote_required",
    orderable: false,
    checkoutUrl: null,
    manualQuoteReasons: [{ code: "board_capabilities", message: "Board requires manual pricing." }],
    expected: "Board requires manual pricing.",
  },
  {
    status: "manual_quote_required",
    orderable: false,
    checkoutUrl: null,
    manualQuoteReasons: undefined,
    expected: "Manual quote required",
  },
])(
  "handles $status with orderable=$orderable and review link=$checkoutUrl",
  async ({ status, orderable, checkoutUrl, manualQuoteReasons, expected }) => {
    using _bridge = withDesktopBridge(undefined);
    const manual = status === "manual_quote_required";
    requestBrowser.mockImplementation(async (request) => ({
      ok: true,
      account: { ...account, connected: true, scope: "read design issues" },
      workspaces:
        request.action === "workspaces" ? [{ slug: "seveibar", name: "Seve's team" }] : undefined,
      error: null,
      quote:
        request.action === "create"
          ? {
              projectId: 12,
              revisionId: 24,
              camReady: true,
              unresolvedParts: [],
              quotes: [
                {
                  id: 1,
                  quantity: 1,
                  currency: "USD",
                  status,
                  orderable,
                  manualQuoteReasons,
                  blockers: orderable || manual ? [] : ["insufficient_stock"],
                  offers: manual
                    ? []
                    : [
                        {
                          id: 1,
                          service: "Standard",
                          total: "125",
                          unitPrice: "125",
                          ships: "Dec 12",
                          checkoutUrl,
                        },
                      ],
                },
              ],
            }
          : null,
    }));
    await using screen = await render(<CircuithubQuotePanel {...props} />, { router: false });
    await screen.getByRole("combobox", { name: "Board quantity", exact: true }).click();
    await page.getByRole("option", { name: "1", exact: true }).click();
    await screen.getByRole("combobox", { name: "Export classification", exact: true }).click();
    await page.getByRole("option", { name: "EAR99", exact: true }).click();
    await screen.getByRole("button", { name: "Get quote", exact: true }).click();
    await page
      .getByRole("textbox", { name: "CircuitHub project name" })
      .fill("Vendor quote regression");
    await page.getByRole("button", { name: "Create project and get quote" }).click();
    await expect.element(screen.getByText(expected, { exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("link", { name: "Review in CircuitHub" }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText(/Preliminary prices:/)).not.toBeInTheDocument();
    expect(requestBrowser).toHaveBeenCalledWith(
      expect.objectContaining({ action: "create", quantities: [1] }),
    );
    if (manual) {
      await expect
        .element(screen.getByText("Contact CircuitHub for manual review.", { exact: true }))
        .toBeVisible();
      await screen.getByText("About manual review", { exact: true }).click();
      await expect
        .element(
          screen.getByText("Requesting this quote again will not resolve the review.", {
            exact: true,
          }),
        )
        .toBeVisible();
      await expect
        .element(screen.getByText(/Refresh after CircuitHub finishes processing/))
        .not.toBeInTheDocument();
    } else {
      await expect.element(screen.getByText("Prices ready", { exact: true })).toBeVisible();
    }
  },
);

it("resumes saved multi-quantity checkpoints one quantity at a time without uploading", async () => {
  using _bridge = withDesktopBridge(undefined);
  const records: import("../../src/tscircuit/quoteHistory").SavedQuote[] = [];
  const history = {
    load: async () => [...records],
    save: async (record: import("../../src/tscircuit/quoteHistory").SavedQuote) => {
      records.unshift(record);
    },
  };
  const checkpoint = {
    projectId: 12,
    revisionId: 24,
    camReady: true,
    unresolvedParts: [],
    quotes: [],
    requestedQuantities: [1, 5, 10],
    pendingQuantities: [1, 5, 10],
  };
  const connected = { ...account, connected: true, scope: "read design issues" };
  let failed = false;
  requestBrowser.mockImplementation(async (request) => {
    const base = { ok: true, account: connected, error: null, quote: null };
    if (request.action === "workspaces")
      return { ...base, workspaces: [{ slug: "team", name: "Team" }] };
    if (request.action === "create") return { ...base, quote: checkpoint };
    if (request.action === "refresh") {
      expect(records[0]?.result.revisionId).toBe(24);
      expect(request.quantities).toHaveLength(1);
      const quantity = request.quantities[0];
      if (quantity === 5 && !failed) {
        failed = true;
        return {
          ...base,
          ok: false,
          error: "Quantity 5 timed out",
          quote: {
            ...checkpoint,
            recoveryError: "Quantity 5 timed out",
            requestedQuantities: [5],
            pendingQuantities: [5],
          },
        };
      }
      return {
        ...base,
        quote: {
          ...checkpoint,
          pendingQuantities: [],
          quotes: [
            {
              id: quantity,
              quantity,
              currency: "USD",
              status: "ready",
              orderable: false,
              blockers: [],
              offers: [],
            },
          ],
        },
      };
    }
    return base;
  });
  records.push({
    version: 1,
    id: "legacy-quote",
    savedAt: "2026-12-01T10:00:00Z",
    sourceFile: "board",
    sourceHash: null,
    workspace: "team",
    projectTitle: "Recovery board",
    exportClassification: "EAR99",
    result: {
      ...checkpoint,
      pendingQuantities: [5, 10],
      quotes: [
        {
          id: 1,
          quantity: 1,
          currency: "USD",
          status: "ready",
          orderable: false,
          blockers: [],
          offers: [],
        },
      ],
    },
  });
  const files = vi.fn(async () => ({}));
  {
    await using screen = await render(
      <CircuithubQuotePanel {...props} files={files} history={history} />,
      { router: false },
    );
    await expect
      .element(screen.getByRole("combobox", { name: "Board quantity", exact: true }))
      .toHaveTextContent("5");
    await screen.getByRole("button", { name: "Refresh prices", exact: true }).click();
    await expect.element(screen.getByText("Quantity 5 timed out", { exact: true })).toBeVisible();
    expect(records[0]?.result.quotes.map((quote) => quote.quantity)).toEqual([1]);
    expect(records[0]?.result.pendingQuantities?.toSorted((a, b) => a - b)).toEqual([5, 10]);
  }
  await using restored = await render(
    <CircuithubQuotePanel {...props} files={files} history={history} />,
    { router: false },
  );
  await expect
    .element(restored.getByRole("combobox", { name: "Board quantity", exact: true }))
    .toHaveTextContent("5");
  await restored.getByRole("button", { name: "Refresh prices", exact: true }).click();
  await expect
    .element(restored.getByRole("button", { name: "Refresh prices", exact: true }))
    .toBeEnabled();
  expect(records[0]?.result.quotes.map((quote) => quote.quantity)).toEqual([1, 5]);
  expect(records[0]?.result.pendingQuantities).toEqual([10]);
  await restored.getByRole("combobox", { name: "Board quantity", exact: true }).click();
  await page.getByRole("option", { name: "10", exact: true }).click();
  await restored.getByRole("button", { name: "Refresh prices", exact: true }).click();
  await expect
    .element(restored.getByRole("button", { name: "Refresh prices", exact: true }))
    .toBeEnabled();
  expect(records[0]?.result.quotes.map((quote) => quote.quantity)).toEqual([1, 5, 10]);
  expect(records[0]?.result.pendingQuantities).toEqual([]);
  expect(files).not.toHaveBeenCalled();
  expect(requestBrowser.mock.calls.filter(([request]) => request.action === "create")).toHaveLength(
    0,
  );
});
