// Which Claude session runs in a tab, for the managers that never report one: the id the console started it with.
// Free of lib.mjs, which waits for the auto-handoff hook that loads this.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readEvents, transcriptFor, transcriptOf } from "./log.mjs";

const consoleHome = () => process.env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console");

const mtime = (f) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return -1;
  }
};

export function sessionStore(name) {
  const file = () => path.join(consoleHome(), name);
  const all = () => {
    try {
      return JSON.parse(fs.readFileSync(file(), "utf8"));
    } catch {
      return {};
    }
  };
  return {
    record: (handle) => all()[handle] ?? null,
    remember(handle, sessionId, cwd) {
      try {
        fs.mkdirSync(consoleHome(), { recursive: true });
        fs.writeFileSync(file(), JSON.stringify({ ...all(), [handle]: { sessionId, cwd, at: new Date().toISOString() } }, null, 2));
      } catch {}
    },
    // The one the console started the tab with, or the one the console-log hook registered for it, whichever wrote last
    // (a /clear starts a new one only the hook sees). Without a transcript yet, the started one.
    idOf(handle, events = readEvents()) {
      const rec = all()[handle] ?? null;
      const hooked = transcriptFor(handle, events);
      const files = [rec?.sessionId ? transcriptOf(rec.sessionId) : null, hooked && fs.existsSync(hooked) ? hooked : null].filter(Boolean);
      const newest = files.sort((a, b) => mtime(b) - mtime(a))[0];
      return newest ? path.basename(newest, ".jsonl") : rec?.sessionId ?? null;
    },
  };
}
