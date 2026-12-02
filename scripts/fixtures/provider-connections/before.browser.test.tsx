import "../../src/index.css";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import {
  EnvironmentId,
  ProviderInstanceId,
  type ProviderAuthState,
  type ServerProvider,
} from "@t3tools/contracts";
import { render } from "../../test/render";
import { ProviderAuthenticationSection } from "../../src/components/settings/ProviderAuthenticationSectionBefore";

const state = vi.hoisted(() => ({
  auth: null as ProviderAuthState | null,
  baseUrl: "https://private.example.com",
  start: vi.fn(),
  cancel: vi.fn(),
  logout: vi.fn(),
  copy: vi.fn(),
  open: vi.fn(),
}));
vi.mock(import("../../src/state/server"), async (original) => {
  const actual = await original();
  return { ...actual, serverEnvironment: { ...actual.serverEnvironment,
    providerAuthState: () => ({}), startProviderAuth: "start", respondProviderAuth: "respond", completeProviderAuth: "complete", cancelProviderAuth: "cancel", logoutProviderAuth: "logout",
  } } as never;
});
vi.mock(import("../../src/state/query"), async (original) => {
  const actual = await original();
  return { ...actual, useEnvironmentQuery: () => ({ data: state.auth, error: null }) } as never;
});
vi.mock(import("../../src/state/environments"), async (original) => {
  const actual = await original();
  return { ...actual, useEnvironmentHttpBaseUrl: () => state.baseUrl } as never;
});
vi.mock(import("../../src/state/use-atom-command"), async (original) => {
  const actual = await original();
  return { ...actual, useAtomCommand: (command: string) => {
    if (command === "start") return state.start;
    if (command === "cancel") return state.cancel;
    if (command === "logout") return state.logout;
    return async () => ({ _tag: "Success", value: null });
  } } as never;
});
vi.mock(import("../../src/hooks/useCopyToClipboard"), async (original) => {
  const actual = await original();
  return { ...actual, writeTextToClipboard: (...args: unknown[]) => state.copy(...args) } as never;
});
vi.mock(import("../../src/localApi"), async (original) => {
  const actual = await original();
  return { ...actual, ensureLocalApi: () => ({ shell: { openExternal: state.open }, dialogs: { confirm: async () => true } }) } as never;
});

const environmentId = EnvironmentId.make("private-test");
const instanceId = ProviderInstanceId.make("codex");
function setup() {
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

it("captures the previous device authorization UI", async () => {
  setup();
  state.auth = { ...state.auth!, phase: "waiting", flowId: "flow-1", interaction: { type: "deviceCode", id: "step-1", url: "https://auth.openai.com/codex/device", userCode: "TEST-1234" } };
  // This screenshot fixture needs no routing context.
  await using screen = await render(content(), { router: false });
  await expect.element(screen.getByRole("button", { name: "Open browser" })).toBeVisible();
  await page.viewport(1000, 600);
  await page.screenshot({ element: screen.container, path: "__screenshots__/provider-connections/before-wide.png" });
  await page.viewport(420, 700);
  await page.screenshot({ element: screen.container, path: "__screenshots__/provider-connections/before-narrow.png" });
});
