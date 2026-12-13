import { defineConfig } from "@antelopejs/interface-core/config";

export default defineConfig({
  name: "auth-jwt-test",
  cacheFolder: ".antelope/cache",
  modules: {
    local: {
      source: { type: "local", path: "." },
      config: { secret: "test-secret-key-for-jwt-of-at-least-32-bytes" },
    },
    api: {
      source: {
        type: "package",
        package: "@antelopejs/api",
        version: "1.7.14-next.210.g2631300",
      },
      config: {
        publicBaseUrl: "http://127.0.0.1:5010",
        servers: [{ protocol: "http", host: "127.0.0.1", port: 5010 }],
      },
    },
  },
  test: {
    folder: "dist/test",
  },
});
