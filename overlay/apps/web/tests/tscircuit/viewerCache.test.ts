import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { FetchHttpClient, HttpClient } from "effect/http";
import { createServer } from "vite-plus";
import { expect } from "vite-plus/test";
import { viewerCachePlugin } from "../../vite/viewerCache";

it.layer(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer), { excludeTestServices: true })(
  "viewer cache",
  (it) => {
    it.effect.each(["/", "/nested/"])(
      "serves viewer bundles without disk caching through Vite's public middleware (base=%s)",
      (base) =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "viewer-cache-" });
          const publicDir = path.join(root, "public/tscircuit-viewer");
          yield* fs.makeDirectory(publicDir, { recursive: true });
          const files = ["runframe.min.js", "viewer-assets.js", "unrelated.js"];
          for (const file of files)
            yield* fs.writeFileString(path.join(publicDir, file), "self.viewer = true;");
          const server = yield* Effect.acquireRelease(
            Effect.promise(() =>
              createServer({
                configFile: false,
                root,
                base,
                plugins: [viewerCachePlugin()],
                server: { host: "127.0.0.1", port: 0 },
              }),
            ),
            (server) => Effect.promise(() => server.close()),
          );
          yield* Effect.promise(() => server.listen());
          const address = server.httpServer?.address();
          if (!address || typeof address === "string") throw new Error("Vite did not open a port");
          for (const file of files) {
            const response = yield* HttpClient.get(
              `http://127.0.0.1:${address.port}${base}tscircuit-viewer/${file}?v=test`,
            );
            expect(response.status).toBe(200);
            expect(yield* response.text).toBe("self.viewer = true;");
            expect(response.headers["cache-control"]).toBe(
              file === "unrelated.js" ? "no-cache" : "no-store",
            );
          }
        }),
    );
  },
);
