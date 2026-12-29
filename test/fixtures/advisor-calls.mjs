// Loaded into every child Node through NODE_OPTIONS: writes down each run of the real advisor.mjs, so a test can see what the console asked of it.
import fs from "node:fs";
import { fileURLToPath } from "node:url";

if (process.env.ADVISOR_CALLS_LOG && process.argv[1]?.endsWith("/advisor.mjs")) fs.appendFileSync(process.env.ADVISOR_CALLS_LOG, `${process.argv.slice(2).join(" ")}\n`);

export const callsEnv = (log) => ({ ADVISOR_CALLS_LOG: log, NODE_OPTIONS: `--import=${fileURLToPath(import.meta.url)}` });
export const readCalls = (log) => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
