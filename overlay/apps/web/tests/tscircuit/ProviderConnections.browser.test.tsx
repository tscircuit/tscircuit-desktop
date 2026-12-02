import "../../src/index.css";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  ProviderInstanceId,
  type ProviderAuthState,
  type ServerProvider,
} from "@t3tools/contracts";
import { deriveProviderInstanceEntries } from "../../src/providerInstances";
import { ProviderModelPicker } from "../../src/components/chat/ProviderModelPicker";
import { render } from "../../test/render";
import { ProviderAuthenticationSection } from "../../src/components/settings/ProviderAuthenticationSection";

const state = vi.hoisted(() => ({
  auth: null as ProviderAuthState | null,
  baseUrl: "https://private.example.com",
  start: vi.fn(),
  respond: vi.fn(),
  cancel: vi.fn(),
  logout: vi.fn(),
  copy: vi.fn(),
  open: vi.fn(),
  canManage: true,
}));
vi.mock(import("../../src/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      providerAuthState: () => ({}),
      startProviderAuth: "start",
      respondProviderAuth: "respond",
      completeProviderAuth: "complete",
      cancelProviderAuth: "cancel",
      logoutProviderAuth: "logout",
    },
  } as never;
});
vi.mock(import("../../src/state/query"), async (original) => {
  const actual = await original();
  return { ...actual, useEnvironmentQuery: () => ({ data: state.auth, error: null }) } as never;
});
vi.mock(import("../../src/state/environments"), async (original) => {
  const actual = await original();
  return { ...actual, useEnvironmentHttpBaseUrl: () => state.baseUrl } as never;
});
vi.mock(import("../../src/state/session"), async (original) => {
  const actual = await original();
  return { ...actual, useEnvironmentScope: () => state.canManage } as never;
});
vi.mock(import("../../src/state/use-atom-command"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useAtomCommand: (command: string) => {
      if (command === "start") return state.start;
      if (command === "respond") return state.respond;
      if (command === "cancel") return state.cancel;
      if (command === "logout") return state.logout;
      return async () => ({ _tag: "Success", value: null });
    },
  } as never;
});
vi.mock(import("../../src/hooks/useCopyToClipboard"), async (original) => {
  const actual = await original();
  return { ...actual, writeTextToClipboard: (...args: unknown[]) => state.copy(...args) } as never;
});
vi.mock(import("../../src/localApi"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    ensureLocalApi: () => ({
      shell: { openExternal: state.open },
      dialogs: { confirm: async () => true },
    }),
  } as never;
});

const environmentId = EnvironmentId.make("private-test");
const instanceId = ProviderInstanceId.make("codex");
function setup() {
  state.canManage = true;
  state.respond.mockReset().mockResolvedValue({ _tag: "Success", value: null });
  state.start.mockReset().mockResolvedValue({ _tag: "Success", value: null });
  state.cancel.mockReset().mockResolvedValue({ _tag: "Success", value: null });
  state.logout.mockReset().mockResolvedValue({ _tag: "Success", value: null });
  state.copy.mockReset().mockResolvedValue(undefined);
  state.open.mockReset().mockResolvedValue(undefined);
  state.baseUrl = "https://private.example.com";
  state.auth = {
    instanceId,
    phase: "idle",
    flowId: null,
    authorizationUrl: null,
    expiresAt: null,
    message: null,
    credentialOwner: "provider",
    interaction: null,
    methods: [
      { id: "browser", name: "Browser on this computer", description: null, type: "agent" },
      { id: "device", name: "Device authorization", description: null, type: "agent" },
    ],
  };
}
const provider = {
  instanceId,
  driver: "codex",
  installed: true,
  enabled: true,
  auth: { status: "unauthenticated", canLogout: true },
  setup: { canInstall: false, canAuthenticate: true },
} as ServerProvider;
const content = (connected = false) => (
  <section className="mx-auto max-w-3xl rounded-xl border bg-background p-6 text-foreground">
    <h1 className="mb-6 text-xl">Providers</h1>
    <ProviderAuthenticationSection
      environmentId={environmentId}
      environmentLabel="Private testing workspace"
      instanceId={instanceId}
      provider={
        connected
          ? {
              ...provider,
              auth: { status: "authenticated", canLogout: true, email: "test@example.com" },
            }
          : provider
      }
      readOnly={false}
    />
  </section>
);

const picker = (connected = false, openSettings = () => {}) => {
  const snapshot: ServerProvider = {
    ...provider,
    version: null,
    status: connected ? "ready" : "error",
    checkedAt: "2026-01-01T00:00:00.000Z",
    auth: { status: connected ? "authenticated" : "unauthenticated" },
    models: connected
      ? [{ slug: "test-model", name: "Test model", isCustom: false, capabilities: {} }]
      : [],
    slashCommands: [],
    skills: [],
  };
  const entries = deriveProviderInstanceEntries([snapshot]);
  return (
    <ProviderModelPicker
      environmentId={environmentId}
      activeInstanceId={instanceId}
      model="test-model"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map([[instanceId, entries[0]!.models]])}
      onInstanceModelChange={vi.fn()}
      onOpenProviderSetup={openSettings}
      triggerAriaLabel="Choose model"
    />
  );
};

it("guides remote authorization in the UI and detects connection without terminal input", async () => {
  setup();
  // The authentication section needs no route or navigation context.
  await using screen = await render(content(), { router: false });
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  expect(state.start).toHaveBeenCalledWith({
    environmentId,
    input: { instanceId, methodId: "device" },
  });
  state.auth = {
    ...state.auth!,
    phase: "waiting",
    flowId: "flow-1",
    interaction: {
      type: "deviceCode",
      id: "step-1",
      url: "https://auth.openai.com/codex/device",
      userCode: "TEST-1234",
    },
  };
  await screen.rerender(content());
  await screen.getByRole("button", { name: "Copy authorization code" }).click();
  expect(state.copy).toHaveBeenCalledWith("TEST-1234", "Provider authorization code");
  // Device sign-in must be a real browser link, not an async popup or a remote shell call.
  const authorizationLink = screen.getByRole("link", { name: "Open browser" });
  await expect
    .element(authorizationLink)
    .toHaveAttribute("href", "https://auth.openai.com/codex/device");
  await expect.element(authorizationLink).toHaveAttribute("target", "_blank");
  expect(state.open).not.toHaveBeenCalled();
  state.auth = { ...state.auth!, phase: "succeeded", interaction: null, authorizationUrl: null };
  await screen.rerender(content(true));
  await expect.element(screen.getByRole("button", { name: "Sign out", exact: true })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Copy authorization code" }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Sign out", exact: true }).click();
  await vi.waitFor(() =>
    expect(state.logout).toHaveBeenCalledWith({ environmentId, input: { instanceId } }),
  );
});

it("uses automatic browser callbacks when Codex runs on the same computer", async () => {
  setup();
  state.baseUrl = "http://127.0.0.1:5833";
  // The authentication section needs no route or navigation context.
  await using screen = await render(content(), { router: false });
  await screen.getByRole("button", { name: "Sign in", exact: true }).click();
  expect(state.start).toHaveBeenCalledWith({
    environmentId,
    input: { instanceId, methodId: "browser" },
  });
});

it("connects inside the model picker and keeps it open until models arrive", async () => {
  setup();
  const openSettings = vi.fn();
  await using screen = await render(picker(false, openSettings));
  await screen.getByRole("button", { name: "Choose model" }).click();
  await page.getByRole("button", { name: "Sign in with ChatGPT" }).click();
  expect(state.start).toHaveBeenCalledWith({
    environmentId,
    input: { instanceId, methodId: "device" },
  });
  expect(openSettings).not.toHaveBeenCalled();
  state.auth = {
    ...state.auth!,
    phase: "waiting",
    flowId: "flow-1",
    interaction: {
      type: "deviceCode",
      id: "step-1",
      url: "https://auth.openai.com/codex/device",
      userCode: "TEST-1234",
    },
  };
  await screen.rerender(picker(false, openSettings));
  await expect
    .element(page.getByRole("link", { name: "Continue in browser" }))
    .toHaveAttribute("href", "https://auth.openai.com/codex/device");
  await expect.element(page.getByRole("button", { name: "Copy authorization code" })).toBeVisible();
  const popup = page.getByRole("dialog");
  await page.viewport(1000, 600);
  await page.screenshot({
    element: popup.element(),
    path: "__screenshots__/provider-connections/after-wide.png",
  });
  await page.viewport(420, 700);
  await page.screenshot({
    element: popup.element(),
    path: "__screenshots__/provider-connections/after-narrow.png",
  });
  state.auth = { ...state.auth!, phase: "succeeded", interaction: null };
  await screen.rerender(picker(true, openSettings));
  await expect.element(page.getByRole("option", { name: /Test model/ })).toBeVisible();
  expect(openSettings).not.toHaveBeenCalled();
});

it("explains a blocked consent popup without accepting authorization", async () => {
  setup();
  state.auth = {
    ...state.auth!,
    phase: "waiting",
    flowId: "flow-1",
    interaction: {
      type: "browser",
      id: "step-1",
      url: "https://auth.openai.com/codex/device",
      requiresConsent: true,
      acceptsCallback: false,
    },
  };
  // This authentication section has no routing dependency.
  await using screen = await render(content(), { router: false });
  expect(screen.container.querySelector("a[href]")).toBeNull();
  using open = vi.spyOn(window, "open").mockReturnValue(null);
  await screen.getByRole("button", { name: "Open browser" }).click();
  await expect.element(screen.getByText(/Your browser blocked the sign-in tab/)).toBeVisible();
  expect(open).toHaveBeenCalledWith("", "_blank");
  expect(state.respond).not.toHaveBeenCalled();
});

it("keeps model picker sign-in read-only without provider management permission", async () => {
  setup();
  state.canManage = false;
  await using screen = await render(picker());
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("button", { name: "Sign in with ChatGPT" })).toBeDisabled();
  expect(state.start).not.toHaveBeenCalled();
  state.auth = {
    ...state.auth!,
    phase: "waiting",
    flowId: "flow-1",
    interaction: {
      type: "deviceCode",
      id: "step-1",
      url: "https://auth.openai.com/codex/device",
      userCode: "TEST-1234",
    },
  };
  await screen.rerender(picker());
  const authorization = page.getByRole("button", { name: "Continue in browser" });
  await expect.element(authorization).toBeDisabled();
  expect(authorization.element().hasAttribute("href")).toBe(false);
});

it("uses the native shell without exposing an authorization href", async () => {
  setup();
  state.auth = {
    ...state.auth!,
    phase: "waiting",
    flowId: "flow-1",
    interaction: {
      type: "deviceCode",
      id: "step-1",
      url: "https://auth.openai.com/codex/device",
      userCode: "TEST-1234",
    },
  };
  const descriptor = Object.getOwnPropertyDescriptor(window, "desktopBridge");
  using _bridge = {
    [Symbol.dispose]() {
      if (descriptor) Object.defineProperty(window, "desktopBridge", descriptor);
      else Reflect.deleteProperty(window, "desktopBridge");
    },
  };
  // Only bridge presence is needed: the existing LocalApi mock observes the shell call.
  Object.defineProperty(window, "desktopBridge", { configurable: true, value: {} });
  // This authentication section has no routing dependency.
  await using screen = await render(content(), { router: false });
  expect(screen.container.querySelector("a[href]")).toBeNull();
  using open = vi.spyOn(window, "open");
  await screen.getByRole("button", { name: "Open browser" }).click();
  expect(state.open).toHaveBeenCalledWith("https://auth.openai.com/codex/device");
  expect(open).not.toHaveBeenCalled();
});
