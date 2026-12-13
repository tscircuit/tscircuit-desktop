import type { ScopedThreadRef } from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { expect, it } from "vite-plus/test";
import { act, render } from "../../test/render";
import { useRightPanelStore } from "../../src/rightPanelStore";
import { ThreadPanelLink } from "../../src/tscircuit/ThreadPanelLink";

it("opens a linked estimate only for the thread matching the current route", async () => {
  useRightPanelStore.setState({ byThreadKey: {} });
  const first = { environmentId: "test", threadId: "first" } as ScopedThreadRef;
  const second = { environmentId: "test", threadId: "second" } as ScopedThreadRef;
  await using screen = await render(<ThreadPanelLink threadRef={first} />, {
    router: "/test/first?panel=order",
  });
  const state = (ref: ScopedThreadRef) =>
    useRightPanelStore.getState().byThreadKey[scopedThreadKey(ref)];
  expect(state(first)?.activeSurfaceId).toBe("order");
  await act(() => screen.router!.navigate({ href: "/test/second?panel=circuithub-estimate" }));
  expect(state(second)).toBeUndefined();
  expect(state(first)?.activeSurfaceId).toBe("order");
  await screen.rerender(<ThreadPanelLink threadRef={second} />);
  expect(state(second)?.activeSurfaceId).toBe("circuithub-estimate");
  useRightPanelStore.getState().closeAllSurfaces(second);
  await screen.rerender(<ThreadPanelLink threadRef={second} />);
  expect(state(second)?.surfaces ?? []).toHaveLength(0);
  await act(() => screen.router!.navigate({ href: "/test/second?panel=terminal" }));
  expect(state(second)?.surfaces ?? []).toHaveLength(0);
});
