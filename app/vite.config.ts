import react from "@vitejs/plugin-react";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Dev/test-only secret channel (inherited from dysnomia-ai-core-ng):
 * Parses `app/.env` server-side and exposes bare (non-VITE_) vars via
 * `virtual:dys-dev-env`. Active ONLY during `serve` (vite dev / vitest);
 * production builds resolve to `{}` so secrets can never enter `dist/`.
 */
function dysDevEnv(): Plugin {
  const VIRTUAL = "virtual:dys-dev-env";
  let serving = false;
  return {
    name: "dys-dev-env",
    configResolved(cfg) {
      serving = cfg.command === "serve";
    },
    resolveId(id) {
      if (id === VIRTUAL) return "\0" + VIRTUAL;
      return undefined;
    },
    load(id) {
      if (id !== "\0" + VIRTUAL) return undefined;
      if (!serving) return "export const DEV_ENV = {};";
      const out: Record<string, string> = {};
      try {
        const envPath = fileURLToPath(new URL("./.env", import.meta.url));
        if (fs.existsSync(envPath)) {
          for (const line of fs.readFileSync(envPath, "utf8").split("\n")) {
            if (line.trim().startsWith("#")) continue;
            const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
            if (m && m[1] && !m[1].startsWith("VITE_") && m[2] && m[2].length > 0) {
              out[m[1]] = m[2];
            }
          }
        }
      } catch {
        /* no .env — empty is the honest dev state */
      }
      return `export const DEV_ENV = ${JSON.stringify(out)};`;
    },
  };
}

export default defineConfig({
  plugins: [react(), dysDevEnv()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
  },
  server: {
    fs: {
      allow: [fileURLToPath(new URL("..", import.meta.url))],
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/pixi.js/") || id.includes("node_modules/@pixi/")) {
            return "vendor-pixi";
          }
          if (id.includes("node_modules/react-dom/") || id.includes("node_modules/react/") || id.includes("node_modules/scheduler/")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/viem/") || id.includes("node_modules/abitype/") || id.includes("node_modules/ox/")) {
            return "vendor-viem";
          }
          if (id.includes("node_modules/@langchain/") || id.includes("node_modules/langgraph/")) {
            return "vendor-langgraph";
          }
          return undefined;
        },
      },
    },
  },
});
