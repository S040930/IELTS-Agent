import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { defineConfig, transformWithEsbuild, type Plugin } from "vite";
import { loadLocalEnv, localServerPort } from "./server/local-env.js";

const buildTarget = "es2022";

// Same-origin static scripts keep the strict `script-src 'self'` CSP working for
// the pre-paint theme bootstrap and the speaking recorder AudioWorklet.
function staticScriptPlugin(name: string, asset: string, sourcePath: string): Plugin {
  const compile = async () => {
    const source = await readFile(sourcePath, "utf8");
    const result = await transformWithEsbuild(source, sourcePath, { format: "iife", target: buildTarget, minify: true });
    return result.code;
  };
  return {
    name,
    configureServer(server) {
      server.middlewares.use(`/${asset}`, async (_request, response, next) => {
        try {
          response.setHeader("Content-Type", "text/javascript; charset=utf-8");
          response.end(await compile());
        } catch (error) {
          next(error);
        }
      });
    },
    async generateBundle() {
      this.emitFile({ type: "asset", fileName: asset, source: await compile() });
    },
  };
}

const themeScript = staticScriptPlugin(
  "theme-script", "initialize-theme.js", fileURLToPath(new URL("./src/services/theme.ts", import.meta.url)),
);
const recorderWorklet = staticScriptPlugin(
  "speaking-recorder-worklet", "speaking-recorder-worklet.js",
  fileURLToPath(new URL("./src/workers/speaking-recorder-worklet.ts", import.meta.url)),
);

export default defineConfig(({ command }) => {
  if (command === "serve") loadLocalEnv(".env");
  const target = `http://127.0.0.1:${localServerPort()}`;
  return {
    plugins: [themeScript, recorderWorklet],
    server: {
      host: "127.0.0.1",
      port: 5173,
      strictPort: true,
      proxy: { "/api": target, "/plugin-assets": target, "/media": target },
    },
    build: { target: buildTarget },
  };
});

