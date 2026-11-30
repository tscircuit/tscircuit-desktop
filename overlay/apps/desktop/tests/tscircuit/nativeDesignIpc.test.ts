import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { expect, vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as DesktopEnvironment from "../../src/app/DesktopEnvironment.ts";
import * as DesktopConfig from "../../src/app/DesktopConfig.ts";
import * as ElectronDialog from "../../src/electron/ElectronDialog.ts";
import * as ElectronSafeStorage from "../../src/electron/ElectronSafeStorage.ts";
import * as ElectronShell from "../../src/electron/ElectronShell.ts";
import * as ElectronWindow from "../../src/electron/ElectronWindow.ts";
import * as DesktopIpc from "../../src/ipc/DesktopIpc.ts";
import {
  CIRCUITHUB_CHANNEL,
  PICK_KICAD_FILE_CHANNEL,
  PICK_ALTIUM_FILE_CHANNEL,
} from "../../src/ipc/channels.ts";
import { installCircuithub } from "../../src/tscircuit/circuithub/ipc.ts";
import { pickKiCadFile, pickAltiumFile } from "../../src/tscircuit/pickNativeDesignFile.ts";

it.effect(
  "serves KiCad and Altium selection alongside CircuitHub status on distinct trusted IPC channels",
  () =>
    Effect.gen(function* () {
      using network = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        throw new Error("This offline IPC regression must not contact a provider.");
      });
      const mainFrame = {};
      const trusted = { sender: { id: 1 }, senderFrame: mainFrame };
      const guest = { sender: { id: 2 }, senderFrame: {} };
      const handlers = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
      const picks: ElectronDialog.ElectronDialogPickFilesInput[] = [];
      const ipc = DesktopIpc.make(
        {
          removeHandler: (channel) => void handlers.delete(channel),
          handle: (channel, handler) => void handlers.set(channel, handler),
          removeAllListeners: () => {},
          on: () => {},
        },
        (event) => Effect.succeed(event.sender.id === 1 && event.senderFrame === mainFrame),
      );
      const services = Layer.mergeAll(
        Layer.succeed(DesktopIpc.DesktopIpc, ipc),
        DesktopEnvironment.layer({
          dirname: "/offline-test/apps/desktop/dist-electron",
          homeDirectory: "/offline-test/home",
          platform: "linux",
          processArch: "x64",
          appVersion: "0.0.0",
          appPath: "/offline-test/app",
          isPackaged: false,
          resourcesPath: "/offline-test/resources",
          runningUnderArm64Translation: false,
        }).pipe(Layer.provide(Layer.mergeAll(Path.layer, DesktopConfig.layerTest({})))),
        Layer.mock(ElectronDialog.ElectronDialog, {
          pickFiles: (input) => {
            picks.push(input);
            return Effect.succeed([
              input.filters[0]?.name === "Altium files"
                ? "/fixtures/Voltage divider.PcbDoc"
                : "/fixtures/Voltage divider.kicad_pcb",
            ]);
          },
        }),
        Layer.mock(ElectronWindow.ElectronWindow, {
          focusedMainOrFirst: Effect.succeedNone,
        }),
        Layer.mock(ElectronSafeStorage.ElectronSafeStorage, {
          isEncryptionAvailable: Effect.succeed(false),
          selectedStorageBackend: Effect.succeedNone,
        }),
        Layer.mock(ElectronShell.ElectronShell, {}),
        FileSystem.layerNoop({ exists: () => Effect.succeed(false) }),
      );
      yield* Effect.gen(function* () {
        yield* ipc.handle(pickKiCadFile);
        yield* ipc.handle(pickAltiumFile);
        yield* installCircuithub();
        assert.deepEqual(
          [...handlers.keys()].sort(),
          [CIRCUITHUB_CHANNEL, PICK_KICAD_FILE_CHANNEL, PICK_ALTIUM_FILE_CHANNEL].sort(),
        );
        const selection = yield* Effect.promise(() =>
          Promise.resolve(handlers.get(PICK_KICAD_FILE_CHANNEL)!(trusted, undefined)),
        );
        assert.deepEqual(selection, {
          workspaceRoot: "/fixtures",
          name: "Voltage divider.kicad_pcb",
        });
        assert.deepEqual(picks[0]?.filters, [
          {
            name: "KiCad files",
            extensions: ["kicad_pcb", "kicad_sch", "kicad_mod", "kicad_sym", "kicad_pro"],
          },
        ]);
        const altium = yield* Effect.promise(() =>
          Promise.resolve(handlers.get(PICK_ALTIUM_FILE_CHANNEL)!(trusted, undefined)),
        );
        assert.deepEqual(altium, { workspaceRoot: "/fixtures", name: "Voltage divider.PcbDoc" });
        assert.deepEqual(picks[1]?.filters, [
          { name: "Altium files", extensions: ["pcbdoc", "schdoc", "prjpcb"] },
        ]);
        const status = yield* Effect.promise(() =>
          Promise.resolve(handlers.get(CIRCUITHUB_CHANNEL)!(trusted, { action: "status" })),
        );
        expect(status).toMatchObject({
          ok: true,
          account: { connected: false },
          quote: null,
          error: null,
        });
        for (const channel of [
          PICK_KICAD_FILE_CHANNEL,
          PICK_ALTIUM_FILE_CHANNEL,
          CIRCUITHUB_CHANNEL,
        ]) {
          const rejected = yield* Effect.promise(() =>
            Promise.resolve(
              handlers.get(channel)!(
                guest,
                channel === CIRCUITHUB_CHANNEL ? { action: "status" } : undefined,
              ),
            ).then(
              () => false,
              () => true,
            ),
          );
          assert.isTrue(rejected);
        }
        assert.lengthOf(picks, 2);
        assert.strictEqual(network.mock.calls.length, 0);
      }).pipe(Effect.provide(services), Effect.scoped);
      assert.strictEqual(handlers.size, 0);
    }).pipe(Effect.provide(Path.layer)),
);
