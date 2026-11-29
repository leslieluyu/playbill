import { defineConfig } from "astro/config";

export default defineConfig({
  trailingSlash: "ignore",
  vite: {
    server: {
      proxy: {
        "/api": {
          target: "http://127.0.0.1:8797",
          changeOrigin: true,
          // Keep SSE (/api/recommend?stream=1) from being buffered.
          configure: (proxy) => {
            proxy.on("proxyReq", (proxyReq, req) => {
              if (req.url?.includes("/api/recommend") && req.url.includes("stream=1")) {
                proxyReq.setHeader("Accept", "text/event-stream");
              }
            });
          },
        },
      },
    },
  },
});
