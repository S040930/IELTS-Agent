import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, transformWithEsbuild, type Plugin } from "vite";
import { loadLocalEnv, localServerPort } from "./server/local-env.js";

const buildTarget = "es2022";
const themeSource = fileURLToPath(new URL("./src/services/theme.ts", import.meta.url));
const themeAsset = "initialize-theme.js";

async function compileTheme() {
  const source = await readFile(themeSource, "utf8");
  const result = await transformWithEsbuild(source, themeSource, { format: "iife", target: buildTarget, minify: true });
  return result.code;
}

const themeScript: Plugin = {
  name: "theme-script",
  configureServer(server) {
    server.middlewares.use(`/${themeAsset}`, async (_request, response, next) => {
      try {
        const code = await compileTheme();
        response.setHeader("Content-Type", "text/javascript; charset=utf-8");
        response.end(code);
      } catch (error) {
        next(error);
      }
    });
  },
  async generateBundle() {
    this.emitFile({ type: "asset", fileName: themeAsset, source: await compileTheme() });
  },
};

export default defineConfig(({ command }) => {
  if (command === "serve") loadLocalEnv(".env");
  const target = `http://127.0.0.1:${localServerPort()}`;
  return {
    plugins: [themeScript],
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      proxy: { "/api": target, "/plugin-assets": target, "/media": target },
    },
    build: { target: buildTarget },
  };
});

