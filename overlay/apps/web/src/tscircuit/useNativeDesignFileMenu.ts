import { useMessages, msg } from "gt-react";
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

type DesignFormat = "KiCad" | "Altium";
type LocalWorkspace = ReturnType<typeof useOpenLocalWorkspace>;

async function openNativeFile(
  bridge: NonNullable<Window["desktopBridge"]>,
  workspace: LocalWorkspace,
  format: DesignFormat,
) {
  const platform = bridge.getClientPlatform();
  if (!workspace.ready || !isActivationPlatform(platform)) {
    throw new Error("Connect to this computer’s local environment and try again.");
  }
  const file = await (format === "Altium" ? bridge.pickAltiumFile() : bridge.pickKiCadFile());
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
}

export function useNativeDesignFileMenu(workspace: LocalWorkspace) {
  const resolveMessage = useMessages();
  const picking = useRef(false);
  const open = useEffectEvent((format: DesignFormat) => {
    const bridge = window.desktopBridge;
    if (!bridge || picking.current) return;
    picking.current = true;
    void openNativeFile(bridge, workspace, format)
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: resolveMessage(msg`Couldn’t open the ${{ format: String(format) }} file`),
          description:
            error instanceof Error
              ? error.message
              : resolveMessage(msg("The file could not be opened.")),
        });
      })
      .finally(() => {
        picking.current = false;
      });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the native File menu while the desktop shell is mounted
  useEffect(() => {
    const kiCad = registerMenuAction("open-kicad-file", () => void open("KiCad"));
    const altium = registerMenuAction("open-altium-file", () => void open("Altium"));
    return () => {
      kiCad();
      altium();
    };
  }, []);
}
