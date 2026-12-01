import { loadEnvFile } from "node:process";

export function loadLocalEnv(...names: string[]): void {
  for (const name of names) {
    try { loadEnvFile(name); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}

export function localServerPort(): number {
  return Number(process.env.IELTS_SERVER_PORT ?? 4173);
}
