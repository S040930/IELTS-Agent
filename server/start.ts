import { resolve } from "node:path";
import { createLocalApp } from "./local-app.js";
import { loadLocalEnv, localServerPort } from "./local-env.js";
import { cleanupLocalSpeakingTemp } from "./services/speaking-temp-cleanup.js";

loadLocalEnv(".env");
const { server, close } = await createLocalApp({ production: process.argv.includes("--production") });
void cleanupLocalSpeakingTemp(resolve(process.env.IELTS_DATA_DIR ?? ".data")).catch((error) => {
  console.error("[speaking:cleanup] startup sweep failed", error instanceof Error ? error.message : String(error));
});
const port = localServerPort();
server.listen(port, "127.0.0.1", () => {
  process.stdout.write("IELTS local service listening at http://127.0.0.1:" + port + "\n");
});
let closing = false;
async function shutdown(): Promise<void> {
  if (closing) return;
  closing = true;
  await close();
  process.exit(0);
}
process.on("SIGINT", () => { void shutdown(); });
process.on("SIGTERM", () => { void shutdown(); });
