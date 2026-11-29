import {
  DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
  DesktopAppActivationPlatform,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useEffect, useEffectEvent, useRef } from "react";

import { toastManager } from "~/components/ui/toast";
import type { useOpenLocalWorkspace } from "~/hooks/useOpenLocalWorkspace";
import { randomUUID } from "~/lib/utils";
import { registerMenuAction } from "~/shortcuts/dispatcher";

const isActivationPlatform = Schema.is(DesktopAppActivationPlatform);

export function useKiCadFileMenu(workspace: ReturnType<typeof useOpenLocalWorkspace>) {
  const picking = useRef(false);
  const open = useEffectEvent(async () => {
    const bridge = window.desktopBridge;
    if (!bridge || picking.current) return;
    picking.current = true;
    try {
      const platform = bridge.getClientPlatform();
      if (!workspace.ready || !isActivationPlatform(platform)) {
        throw new Error("Connect to this computer’s local environment and try again.");
      }
      const file = await bridge.pickKiCadFile();
      if (!file) return;
      const response = await workspace.open(
        {
          version: DESKTOP_APP_ACTIVATION_PROTOCOL_VERSION,
          requestId: randomUUID(),
          type: "open-workspace",
          workspaceRoot: file.workspaceRoot,
          platform,
        },
        file.name,
      );
      if (!response.ok) throw new Error(response.message);
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn’t open the KiCad file",
        description: error instanceof Error ? error.message : "The file could not be opened.",
      });
    } finally {
      picking.current = false;
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the native File menu while the desktop shell is mounted
  useEffect(() => registerMenuAction("open-kicad-file", () => void open()), []);
}
