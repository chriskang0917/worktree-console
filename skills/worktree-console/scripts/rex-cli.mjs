// Rex through its `rex` command: what is open, what each terminal runs, and typing into one. Free of lib.mjs, so the
// auto-handoff hook can load it.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { terminalTab } from "../../../hooks/terminal-env.mjs";
import { ompDraftOf } from "./omp.mjs";
import { sessionStore } from "./session-store.mjs";

export const NAME = "rex";
export const REMOTE_CONTROL = "/remote-control";
export const DEFAULT_LABEL = /^Window [0-9a-f]{8}$/;
// Tabs the console opened: the only ones it renames, and where their sessions are found.
export const REX_TABS = sessionStore("rex-sessions.json");
const BLOCK = /^block:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TERMINAL = "com.superlogical.terminal";
const STATUS = new Set(["idle", "working", "blocked", "done"]);
const PROMPT_LINES = 25;
const NOT_FOUND = 3;
const LOCK_STALE_MS = 60_000;

export const rexBin = () => process.env.REX_BIN || "rex";
export const selfBlock = () => {
  const tab = terminalTab();
  return tab?.kind === NAME ? tab.handle : null;
};

const sleepSync = (ms) => ms > 0 && Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const pollMs = () => Number(process.env.REX_POLL_MS ?? 500);
const enterMs = () => Number(process.env.REX_ENTER_MS ?? 500);
const settleMs = () => Number(process.env.REX_SETTLE_MS ?? 10_000);
const failed = (code) => ({ ok: false, code });

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// Never starts a Rex server. Exit 3 means the named thing isn't there; any other failure means Rex can't be read.
export function runRex(args, { input = "", raw = false } = {}) {
  const env = { ...process.env };
  for (const k of ["REX_SESSION", "REX_CLIENT"]) delete env[k];
  const res = spawnSync(rexBin(), ["--autostart=false", ...args], { encoding: "utf8", env, input, timeout: Number(process.env.REX_TIMEOUT_MS ?? 15_000), killSignal: "SIGKILL", maxBuffer: 128 * 1024 * 1024 });
  if (res.status === NOT_FOUND) return failed("not_found");
  if (res.error || res.status !== 0) return failed("unreachable");
  if (raw) return { ok: true, text: res.stdout };
  const result = parse(res.stdout);
  return result ? { ok: true, result } : failed("unreachable");
}

// `-b` alone is looked up in the caller's own Rex session only; a full block id after `-s` names the session holding it.
const at = (block) => ["-s", block, "-b", block];
const call = (block, method) => runRex(["block", "call", ...at(block), method]);

function listSessions() {
  const res = runRex(["ls", "--json"]);
  const list = res.ok ? res.result.sessions : null;
  if (!Array.isArray(list) || list.some((s) => typeof s?.session_id !== "string")) return failed("unreachable");
  return { ok: true, sessions: list.map((s) => ({ id: s.session_id, label: s.label ?? null })) };
}

function windowsOf(session) {
  const res = runRex(["session", "inspect", session, "--json"]);
  if (!res.ok) return res;
  // A session whose tabs are all closed stays listed while an app shows it, with neither field in the reply.
  const empty = res.result.session_id === session && !res.result.windows && !res.result.active_window_id;
  const windows = empty ? [] : res.result.windows;
  if (!Array.isArray(windows) || windows.some((w) => typeof w?.window_id !== "string" || !Array.isArray(w.layers) || w.layers.some((l) => !Array.isArray(l?.blocks)))) return failed("unreachable");
  return {
    ok: true,
    windows: windows.map((w) => ({
      id: w.window_id,
      label: w.label ?? null,
      blocks: w.layers.flatMap((l) => l.blocks).filter((b) => b.creator_name === TERMINAL).map((b) => b.block_id),
    })),
  };
}

// Every session with its tabs and terminals, sessions in id order. A listing without this process's own terminal is a
// broken one: nothing in it may pass for closed.
export function rexTree() {
  const ls = listSessions();
  if (!ls.ok) return ls;
  const sessions = [];
  for (const s of ls.sessions) {
    const got = windowsOf(s.id);
    if (got.ok) sessions.push({ ...s, windows: got.windows });
    else {
      const again = got.code === "not_found" ? listSessions() : null;
      if (!again?.ok || again.sessions.some((x) => x.id === s.id)) return failed("unreachable");
    }
  }
  const self = process.env.WORKTREE_CONSOLE_NO_SELF ? null : selfBlock();
  if (self && !tabIn(sessions, self)) return failed("unreachable");
  return { ok: true, sessions: sessions.sort((a, b) => (a.id < b.id ? -1 : 1)) };
}

export function tabIn(sessions, block) {
  for (const session of sessions) for (const window of session.windows) if (window.blocks.includes(block)) return { session, window };
  return null;
}

// Of several sessions with the same name, the lowest id.
export const sessionNamed = (sessions, name) => sessions.find((s) => s.label === name) ?? null;

const isClaude = (p) => [p?.name, p?.argv0, p?.script].some((v) => v && path.basename(String(v)) === "claude");
const isOmp = (p) => [p?.name, p?.argv0, p?.script].some((v) => v && path.basename(String(v)) === "omp");

// What a terminal runs and what its program says it is doing. One blocked record, a subagent's included, makes it blocked.
export function blockState(block) {
  const proc = call(block, "process");
  if (!proc.ok) return proc;
  const status = call(block, "program_status");
  if (!status.ok) return status;
  if (!Array.isArray(status.result.records)) return failed("unreachable");
  const { foreground = null, child = null, ancestors = [], last_exit: exit } = proc.result;
  const running = [foreground, ...(ancestors ?? []), child].filter(Boolean);
  const records = status.result.records.filter((r) => !r.owner?.pid || running.some((p) => p.pid === r.owner.pid));
  const reports = records.some((r) => (r.effective_app ?? r.app) === "claude-code");
  const agent = exit ? null : reports || running.some(isClaude) ? "claude" : running.some(isOmp) ? "omp" : null;
  const ask = records.find((r) => r.state === "blocked") ?? null;
  const root = records.find((r) => !r.id) ?? null;
  return {
    ok: true,
    agent,
    exited: !!exit,
    cwd: (agent && running.find(agent === "omp" ? isOmp : isClaude)?.cwd) || foreground?.cwd || child?.cwd || null,
    raw: ask ? "blocked" : STATUS.has(root?.state) ? root.state : "unknown",
    ask: ask ? { kind: ask.kind ?? null, msg: ask.msg ?? "" } : null,
  };
}

// The visible screen: `rex capture` prints the scrollback too.
export function screenLines(block) {
  const size = call(block, "size");
  const res = size.ok ? runRex(["capture", ...at(block)], { raw: true }) : size;
  if (!res.ok) return null;
  const lines = res.text.replace(/\n$/, "").split("\n").map((l) => l.trimEnd());
  return lines.slice(-(size.result.rows || 50)).join("\n").replace(/\n+$/, "").split("\n");
}

// A numbered choice with the cursor on it, and the keys that answer it: a permission prompt, a menu or the trust dialog.
export function promptShown(lines) {
  const tail = (lines ?? []).slice(-PROMPT_LINES);
  return tail.some((l) => /❯\s*\d+\.\s/.test(l)) && tail.some((l) => /\b(esc|enter) to (cancel|exit|select|confirm)\b/i.test(l));
}

const inputBox = (lines) => {
  const rules = (lines ?? []).flatMap((l, i) => (/^─{3,}(.*─)?$/.test(l) ? [i] : []));
  return rules.length >= 2 && /^❯/.test(lines[rules.at(-2) + 1] ?? "") && !promptShown(lines);
};

// Only a full block id reaches Rex, which would also take an id suffix or a label; the console's own tab takes no input.
function refusal(block, text = null) {
  if (!BLOCK.test(block ?? "")) return "要給完整的 block 編號";
  if (block === selfBlock() && text !== REMOTE_CONTROL) return "這是中控台自己的分頁，不送字也不按鍵";
  return null;
}

// Why ordinary text must not go in now; null when the session is at its input box or working.
function notNow(block) {
  const st = blockState(block);
  if (!st.ok) return st.code;
  if (st.exited) return "程式已結束";
  if (!st.agent) return "分頁裡沒有在跑的 agent";
  const lines = screenLines(block);
  if (!lines) return "讀不到畫面";
  if (st.agent === "omp") {
    const draft = ompDraftOf(lines);
    return draft === null ? "狀態不明" : draft ? "omp 輸入框有使用者草稿，沒有送出" : null;
  }
  if (st.raw === "blocked" || promptShown(lines)) return `blocked（${st.ask?.kind === "question" ? "停在選單" : st.ask?.kind === "permission" ? "在等授權" : "在等使用者回應"}）`;
  return st.raw === "unknown" ? "狀態不明" : null;
}

// \r would submit halfway, and an escape sequence would act as a key.
const plain = (text) => String(text).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
const put = (block, text) => {
  const res = runRex(["send", ...at(block)], { input: plain(text), raw: true });
  return res.ok ? { ok: true } : failed(res.code);
};
const press = (block, key) => {
  const res = runRex(["send-key", ...at(block), key], { raw: true });
  return res.ok ? { ok: true } : failed(res.code);
};

// Typed as is rather than pasted: a long paste is folded up, which keeps /goal from running.
export function sendText(block, text) {
  const why = refusal(block, text) ?? notNow(block);
  if (why) return failed(why);
  const typed = put(block, text);
  if (!typed.ok) return typed;
  sleepSync(enterMs());
  const since = notNowAfterTyping(block);
  return since ? failed(`${since}，字已在輸入框，沒有按 Enter`) : press(block, "enter");
}

function notNowAfterTyping(block) {
  const st = blockState(block);
  if (!st.ok) return st.code;
  if (st.agent === "omp") return null;
  if (!st.agent || st.raw === "unknown") return "狀態不明";
  return st.raw === "blocked" || promptShown(screenLines(block)) ? "blocked" : null;
}

// Text without Enter: a menu's own 其他 box takes it, a permission prompt or an unnamed dialog never does.
export function typeText(block, text) {
  const why = refusal(block);
  if (why) return failed(why);
  const st = blockState(block);
  if (!st.ok) return st;
  const question = st.ask?.kind === "question";
  if (!question && (st.raw === "blocked" || promptShown(screenLines(block)))) return failed("blocked（在等授權）");
  return put(block, text);
}

export function pressKey(block, key) {
  const why = refusal(block);
  return why ? failed(why) : press(block, key);
}

function consoleHome() {
  return process.env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console");
}

// One process at a time opens tabs, so two kickoffs never both find the repo's session missing.
function locked(fn) {
  const file = path.join(consoleHome(), "rex-open.lock");
  const deadline = Date.now() + LOCK_STALE_MS;
  fs.mkdirSync(consoleHome(), { recursive: true });
  for (;;) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: "wx" });
      break;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let age = 0;
      try {
        age = Date.now() - fs.statSync(file).mtimeMs;
      } catch {}
      if (age > LOCK_STALE_MS) fs.rmSync(file, { force: true });
      else if (Date.now() >= deadline) return failed("別的開工指令還沒開完分頁");
      else sleepSync(50);
    }
  }
  try {
    return fn();
  } finally {
    fs.rmSync(file, { force: true });
  }
}

// A command that timed out may still have worked, so a tab of that name that wasn't there before is taken as its result.
function lateTab(before, sessionLabel, label) {
  const deadline = Date.now() + settleMs();
  for (;;) {
    const tree = rexTree();
    const found = tree.ok
      ? tree.sessions.filter((s) => s.label === sessionLabel).flatMap((s) => s.windows).find((w) => w.label === label && !before.has(w.id) && w.blocks.length === 1)
      : null;
    if (found) return found.blocks[0];
    if (Date.now() >= deadline) return null;
    sleepSync(pollMs());
  }
}

// A named tab running argv, in the session with that id or else that name (made when missing), behind the tab the
// person is on. claude is on the PATH of an interactive shell only.
// `opened` runs before the next process may open one.
export function openTab({ session = null, sessionLabel = null, label, cwd, argv, opened = () => {} }) {
  return locked(() => {
    const tree = rexTree();
    if (!tree.ok) return tree;
    const into = session ? tree.sessions.find((s) => s.id === session) : sessionNamed(tree.sessions, sessionLabel);
    if (session && !into) return failed("not_found");
    const run = ["-c", cwd, "--interactive", "--json", "--", ...argv];
    const made = into ? runRex(["window", "new", "-s", into.id, label, "--focus=false", ...run]) : runRex(["new", sessionLabel, "--window", label, ...run]);
    const block = (into ? made.result?.block_ids : made.result?.initial_windows?.[0]?.block_ids)?.[0] ?? null;
    if (block) {
      opened(block);
      return { ok: true, block };
    }
    const before = new Set(tree.sessions.flatMap((s) => s.windows.map((w) => w.id)));
    const late = lateTab(before, into ? into.label : sessionLabel, label);
    if (!late) return failed(made.code ?? "沒有 block");
    opened(late);
    return { ok: true, block: late };
  });
}

// Claude reports idle before its input box is drawn, and may report it behind the trust dialog.
export function waitReady(block, ms = 60_000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const st = blockState(block);
    if (st.code === "not_found" || st.exited) return failed("exited");
    if (st.ok) {
      const lines = st.agent ? screenLines(block) : null;
      if (st.agent === "omp" ? ompDraftOf(lines ?? []) !== null : ["idle", "done"].includes(st.raw) && inputBox(lines)) return { ok: true };
    }
    if (Date.now() >= deadline) return failed(st.ok ? "timeout" : st.code);
    sleepSync(pollMs());
  }
}

// Each terminal on its own: a tab goes with its last one, a terminal beside another repo's leaves that one open.
export function closeBlocks(blocks) {
  for (const b of blocks) {
    if (b === selfBlock()) return failed("這是中控台自己的分頁，不關");
    const res = runRex(["block", "close", "-s", b, b], { raw: true });
    if (!res.ok && res.code !== "not_found") return failed(res.code);
  }
  const deadline = Date.now() + settleMs();
  for (;;) {
    const tree = rexTree();
    if (tree.ok && blocks.every((b) => !tabIn(tree.sessions, b))) return { ok: true };
    if (Date.now() >= deadline) return failed(tree.ok ? "still-open" : tree.code);
    sleepSync(pollMs());
  }
}

export function renameWindow(session, window, label) {
  const res = runRex(["window", "rename", "-s", session, window, label], { raw: true });
  return res.ok ? { ok: true } : failed(res.code);
}
