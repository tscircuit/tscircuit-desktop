import type { ScopedThreadRef } from "@t3tools/contracts";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { rightPanelHostRef, useRightPanelStore } from "~/rightPanelStore";
import { isThreadRoutePathname } from "~/threadRoutes";

export function ThreadPanelLink({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const handled = useRef<string | null>(null);
  const location = useLocation({
    select: (current) => ({
      key: current.state.__TSR_key ?? current.href,
      pathname: current.pathname,
      search: current.searchStr,
    }),
    structuralSharing: true,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the linked surface once the router shows its matching thread
  useEffect(() => {
    if (handled.current === location.key || !isThreadRoutePathname(location.pathname, threadRef))
      return;
    const panel = new URLSearchParams(location.search).get("panel");
    if (panel !== "order" && panel !== "circuithub-estimate") return;
    handled.current = location.key;
    useRightPanelStore.getState().open(rightPanelHostRef(threadRef), panel);
  }, [location, threadRef]);
  return null;
}
