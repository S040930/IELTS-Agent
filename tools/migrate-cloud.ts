import { Client } from "@neondatabase/serverless";
import { loadLocalEnv } from "../server/local-env.js";
import { PostgresLearningStore } from "../server/postgres-store.js";

loadLocalEnv(".env.local", ".env");
if (!process.env.DATABASE_URL) throw new Error("请配置 DATABASE_URL。");
const client = new Client(process.env.DATABASE_URL);
await client.connect();
try {
  await new PostgresLearningStore(client).initialize();
  console.log("Neon 数据库结构已初始化；现有学习表未清空。");
} finally { await client.end(); }
