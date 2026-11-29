import { KICAD_EXTENSIONS, kiCadExtension } from "@t3tools/shared/kicad";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";

import { PICK_KICAD_FILE_CHANNEL } from "../ipc/channels.ts";

export const pickKiCadFile = DesktopIpc.makeIpcMethod({
  channel: PICK_KICAD_FILE_CHANNEL,
  payload: Schema.Undefined,
  result: Schema.NullOr(Schema.Struct({ workspaceRoot: Schema.String, name: Schema.String })),
  handler: Effect.fn("desktop.ipc.pickKiCadFile")(function* () {
    const dialog = yield* ElectronDialog.ElectronDialog;
    const windows = yield* ElectronWindow.ElectronWindow;
    const [selected] = yield* dialog.pickFiles({
      owner: yield* windows.focusedMainOrFirst,
      defaultPath: Option.none(),
      filters: [{ name: "KiCad files", extensions: [...KICAD_EXTENSIONS] }],
      multiple: false,
    });
    if (!selected || !kiCadExtension(selected)) return null;
    const path = yield* Path.Path;
    return { workspaceRoot: path.dirname(selected), name: path.basename(selected) };
  }),
});
