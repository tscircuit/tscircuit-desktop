import { ALTIUM_EXTENSIONS, altiumExtension } from "@t3tools/shared/altium";
import { KICAD_EXTENSIONS, kiCadExtension } from "@t3tools/shared/kicad";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { PICK_ALTIUM_FILE_CHANNEL, PICK_KICAD_FILE_CHANNEL } from "../ipc/channels.ts";

function nativeFilePicker(
  channel: string,
  name: string,
  extensions: readonly string[],
  extensionOf: (path: string) => string | undefined,
) {
  return DesktopIpc.makeIpcMethod({
    channel,
    payload: Schema.Undefined,
    result: Schema.NullOr(Schema.Struct({ workspaceRoot: Schema.String, name: Schema.String })),
    handler: Effect.fn(`desktop.ipc.pick${name}File`)(function* () {
      const dialog = yield* ElectronDialog.ElectronDialog;
      const windows = yield* ElectronWindow.ElectronWindow;
      const [selected] = yield* dialog.pickFiles({
        owner: yield* windows.focusedMainOrFirst,
        defaultPath: Option.none(),
        filters: [{ name: `${name} files`, extensions: [...extensions] }],
        multiple: false,
      });
      if (!selected || !extensionOf(selected)) return null;
      const path = yield* Path.Path;
      return { workspaceRoot: path.dirname(selected), name: path.basename(selected) };
    }),
  });
}

export const pickKiCadFile = nativeFilePicker(
  PICK_KICAD_FILE_CHANNEL,
  "KiCad",
  KICAD_EXTENSIONS,
  kiCadExtension,
);
export const pickAltiumFile = nativeFilePicker(
  PICK_ALTIUM_FILE_CHANNEL,
  "Altium",
  ALTIUM_EXTENSIONS,
  altiumExtension,
);
