import type { Plugin } from "vite-plus";

export function viewerCachePlugin(): Plugin {
  return {
    name: "tscircuit:viewer-cache",
    apply: "serve",
    configureServer(server) {
      const viewer = `${server.config.base}tscircuit-viewer/`;
      const bundles = new Set([`${viewer}runframe.min.js`, `${viewer}viewer-assets.js`]);
      server.middlewares.use((request, response, next) => {
        // Concurrent reloads of the large mutable bundle can fail Chromium's disk cache,
        // leaving an iframe without its script (ERR_CACHE_WRITE_FAILURE).
        if (bundles.has(request.url?.split("?")[0] ?? ""))
          response.setHeader("Cache-Control", "no-store");
        next();
      });
    },
  };
}
