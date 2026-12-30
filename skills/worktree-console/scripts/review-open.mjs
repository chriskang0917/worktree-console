// Starts the review page's server when none runs and asks it to show itself; light enough for a hook to import.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { logDir } from "./review.mjs";

const SERVER = fileURLToPath(new URL("./review-page.mjs", import.meta.url));
const stateDir = () => path.join(logDir(), ".state");
export const pageFile = () => path.join(stateDir(), "review-page.json");
export const requestFile = () => path.join(stateDir(), "review-page-open.json");
export const pageOff = () => process.env.WORKTREE_CONSOLE_REVIEW_PAGE === "off";

export function ownVersion() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../../../.claude-plugin/plugin.json", import.meta.url), "utf8")).version ?? "0";
  } catch {
    return "0";
  }
}

const newer = (a, b) => String(a).localeCompare(String(b), "en", { numeric: true }) > 0;

// The running server: its pid, port, version and whether a browser has the page open; null when the record is stale.
export function runningPage() {
  try {
    const v = JSON.parse(fs.readFileSync(pageFile(), "utf8"));
    const ps = spawnSync("ps", ["-o", "command=", "-p", String(v.pid)], { encoding: "utf8" });
    return ps.status === 0 && ps.stdout.includes("review-page.mjs") ? v : null;
  } catch {
    return null;
  }
}

// What a server or background worker inherits: no Claude session of its own, and never the tab it was started from.
export function detachedEnv() {
  const env = { ...process.env, WORKTREE_CONSOLE_NO_SELF: "1" };
  for (const k of Object.keys(env)) if (/^(CLAUDECODE|CLAUDE_CODE_SESSION_ID|CLAUDE_CODE_ENTRYPOINT|CLAUDE_CODE_CHILD_SESSION|NODE_OPTIONS)$/.test(k)) delete env[k];
  return env;
}

export function spawnDetached(script, args) {
  const p = spawn(process.execPath, [script, ...args], { detached: true, stdio: "ignore", env: detachedEnv(), cwd: logDir() });
  p.on("error", () => {});
  p.unref();
}

export const NOT_OPENED = "審核頁打不開：再說一次「開審核頁」；還是不行，就是 127.0.0.1:4517 被別的程式占用，先關掉它";

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Opens a tab unless the page is open already; `focus` is the worktree (and session) to stop at.
// With `wait` it returns the page's address, without the one-time key: that goes to the browser only.
export function showPage({ focus = null, session = null, wait = false } = {}) {
  if (pageOff()) return null;
  try {
    fs.mkdirSync(stateDir(), { recursive: true });
    const tmp = `${requestFile()}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify({ at: Date.now(), focus, session }));
    fs.renameSync(tmp, requestFile());
    let live = runningPage();
    if (live && newer(ownVersion(), live.version)) {
      process.kill(live.pid, "SIGTERM");
      sleep(300);
      live = null;
    }
    if (!live) spawnDetached(SERVER, []);
    if (!wait) return null;
    for (let i = 0; i < 80 && !live; i++) {
      sleep(100);
      live = runningPage();
    }
    return live ? `http://127.0.0.1:${live.port}/` : null;
  } catch {
    return null;
  }
}

const PREP = fileURLToPath(new URL("./review-prep.mjs", import.meta.url));
const PREP_OFF = () => process.env.WORKTREE_CONSOLE_REVIEW_PREP === "off";

// Pictures, plain words and two follow-ups for one item, made in the background so the page has them before anyone looks.
export function startPrep(wt, n) {
  if (PREP_OFF()) return;
  try {
    fs.mkdirSync(stateDir(), { recursive: true });
    spawnDetached(PREP, [wt.path, String(n)]);
  } catch {}
}
