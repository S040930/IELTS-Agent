import { resolve } from "node:path";
import { cleanupLocalSpeakingTemp } from "../server/services/speaking-temp-cleanup.js";

const dataDirectory = resolve(process.env.IELTS_DATA_DIR ?? ".data");
const counts = await cleanupLocalSpeakingTemp(dataDirectory);
process.stdout.write(
  `Speaking temp cleanup: ${counts.exams} exams, ${counts.objects} batch objects, ${counts.orphans} orphan objects.\n`,
);
