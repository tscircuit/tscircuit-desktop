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


const state = vi.hoisted(() => ({
  auth: null as ProviderAuthState | null,
  baseUrl: "https://private.example.com",
  start: vi.fn(),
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


vi.mock(import("../../src/components/chat/ModelPickerContent"), async () => {
  return await import("../../src/components/chat/ModelPickerContentBefore");
});
it("captures model picker sign-in before the change", async () => {
  setup();
  await using screen = await render(picker());
  await screen.getByRole("button", { name: "Choose model" }).click();
  await expect.element(page.getByRole("button", { name: "Open provider setup" })).toBeVisible();
  const popup = page.getByRole("dialog");
  await page.viewport(1000, 600);
  await page.screenshot({ element: popup.element(), path: "__screenshots__/provider-connections/before-wide.png" });
  await page.viewport(420, 700);
  await page.screenshot({ element: popup.element(), path: "__screenshots__/provider-connections/before-narrow.png" });
});
