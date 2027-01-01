// herdr as the console's terminal manager: herdr's own state, read back into the shapes Orca's listings have.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { agentStatus, claudeProjectDir, consoleHome, endingOf, readKeepalive, git, gitWorktrees, goalInTranscript, lastInstruction, realpath, sessionTag, turnEndAt, turnEntry, turnOver, typedPrompt } from "./lib.mjs";
import { transcriptFor } from "./log.mjs";
import { terminalError } from "./terminals.mjs";
import { readDelegated } from "./auto-reply.mjs";
import { claudeEntries, isOmpEntries, ompDraftOf, sessionFile, sessionIdOf } from "./omp.mjs";
import { launchArgv } from "./router.mjs";
import { listedAs, readBumped } from "./waiting-line.mjs";

const MENU_TOOL = "AskUserQuestion";
export const AGENTS = new Set(["claude", "omp"]);
const REPOS = "herdr-repos.json";
const WORKTREES = "herdr-worktrees.json";
export const AUDIT = "herdr-audit.jsonl";
const GRACE = "herdr-grace.json";
const GRACE_KEEP_MS = 24 * 60 * 60 * 1000;
const TAIL_BYTES = 2 * 1024 * 1024;
const ENDED = new Set(["end_turn", "stop_sequence", "max_tokens", "refusal"]);
const INTERRUPTED = /^\[Request interrupted by user/;
const PROMPT_UI = /Do you want to |Enter to select|Esc to cancel/;
const PROMPT_UI_LINES = 25;
const LINEAR = path.join(path.dirname(fileURLToPath(import.meta.url)), "linear.mjs");

export function herdrBin() {
  return process.env.HERDR_BIN || "herdr";
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// herdr prints `{result}` on success (nothing at all for pane send-text/send-keys) and `{error}` on stderr with exit 1;
// `raw` keeps stdout as text (pane read).
export function runHerdr(args, { raw = false } = {}) {
  const res = spawnSync(herdrBin(), args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (res.error) return { ok: false, error: { code: "unreachable", message: res.error.message } };
  if (res.status === 0) {
    if (raw) return { ok: true, text: res.stdout };
    if (!res.stdout.trim()) return { ok: true, result: {} };
    const out = parse(res.stdout);
    if (out && "result" in out) return { ok: true, result: out.result ?? {} };
  }
  const err = parse(res.stderr) ?? parse(res.stdout);
  return { ok: false, error: err?.error ?? { code: "unreachable", message: (res.stderr || res.stdout || "").trim() } };
}

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(consoleHome(), name), "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(name, value) {
  fs.mkdirSync(consoleHome(), { recursive: true });
  fs.writeFileSync(path.join(consoleHome(), name), JSON.stringify(value, null, 2));
}

// Repos the console has met: workspaces herdr had open, and repos a ticket was started in.
export function knownRepos() {
  const list = readJson(REPOS, []);
  return Array.isArray(list) ? list : [];
}

export function rememberRepo(main) {
  const list = knownRepos();
  if (!main || list.some((r) => r.main === main)) return;
  try {
    writeJson(REPOS, [...list, { name: path.basename(main), main }]);
  } catch {}
}

export function repoByName(name) {
  const want = String(name ?? "").trim().toLowerCase();
  return knownRepos().find((r) => r.name.toLowerCase() === want)?.main ?? null;
}

// What the console wrote down when it started a ticket: worktree path → { ticket, displayName, interview }.
export function worktreeRecords() {
  const value = readJson(WORKTREES, {});
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

export function recordWorktree(p, fields) {
  writeJson(WORKTREES, { ...worktreeRecords(), [p]: { ...fields, at: new Date().toISOString() } });
}

export function forgetWorktree(p) {
  const all = worktreeRecords();
  if (!(p in all)) return;
  delete all[p];
  try {
    writeJson(WORKTREES, all);
  } catch {}
}

// herdr's own default for new worktrees, `[worktrees] directory` in its config.
export function worktreeHome() {
  const file = path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config"), "herdr", "config.toml");
  let dir = "~/.herdr/worktrees";
  try {
    const section = fs.readFileSync(file, "utf8").split(/^\[/m).find((s) => s.startsWith("worktrees]"));
    dir = section?.match(/^\s*directory\s*=\s*"([^"]+)"/m)?.[1] ?? dir;
  } catch {}
  return dir.replace(/^~(?=$|\/)/, os.homedir());
}

const inside = (p, root) => p === root || p.startsWith(`${root}${path.sep}`);
const paneCwd = (p) => realpath(p.foreground_cwd || p.cwd || "/");
const worktreeOf = (cwd, paths) => paths.filter((w) => inside(cwd, w)).sort((a, b) => b.length - a.length)[0] ?? null;
// Pane ids count up past p9 as pA, pB…; never reused, so they give the opening order.
const paneOrder = (id) => {
  const n = parseInt(String(id).split(":p")[1] ?? "", 36);
  return Number.isNaN(n) ? Number.POSITIVE_INFINITY : n;
};

const mains = new Map();

function repoMain(cwd) {
  if (!mains.has(cwd)) {
    const res = git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    mains.set(cwd, res.ok ? realpath(path.dirname(res.out)) : null);
  }
  return mains.get(cwd);
}

function herdrSnapshot() {
  const res = runHerdr(["api", "snapshot"]);
  if (!res.ok || !res.result?.snapshot) throw terminalError("herdr", res.error ?? { code: "unreachable" });
  return res.result.snapshot;
}

function findTranscript(sessionId) {
  const base = process.env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), ".claude", "projects");
  try {
    for (const d of fs.readdirSync(base)) {
      const f = path.join(base, d, `${sessionId}.jsonl`);
      if (fs.existsSync(f)) return f;
    }
  } catch {}
  return null;
}

// The session herdr reports in the pane first, then the one the console-log hook registered for it.
function transcriptFile(agent) {
  if (agent.agent === "omp") {
    const own = sessionFile(agent.agent_session);
    if (own) return own;
    const logged = transcriptFor(agent.pane_id);
    return logged && fs.existsSync(logged) ? logged : null;
  }
  if (agent.agent_session?.kind === "path" && fs.existsSync(agent.agent_session.value)) return agent.agent_session.value;
  const id = agent.agent_session?.kind === "id" ? agent.agent_session.value : null;
  if (id) {
    const direct = path.join(claudeProjectDir(agent.cwd || paneCwd(agent)), `${id}.jsonl`);
    if (fs.existsSync(direct)) return direct;
    const found = findTranscript(id);
    if (found) return found;
  }
  const logged = transcriptFor(agent.pane_id);
  return logged && fs.existsSync(logged) ? logged : null;
}

// Last 2 MB of a transcript; null when nothing in it parses.
export function readTranscript(file) {
  let text;
  let truncated = false;
  try {
    const fd = fs.openSync(file, "r");
    try {
      const size = fs.fstatSync(fd).size;
      const start = Math.max(0, size - TAIL_BYTES);
      const buf = Buffer.alloc(size - start);
      fs.readSync(fd, buf, 0, buf.length, start);
      text = buf.toString("utf8");
      if (start > 0) {
        truncated = true;
        text = text.slice(text.indexOf("\n") + 1);
      }
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  let entries = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {}
  }
  if (isOmpEntries(entries)) entries = claudeEntries(entries, sessionIdOf(file));
  return entries.length > 0 ? { entries, truncated } : null;
}

export function promptText(entry) {
  const content = entry.message?.content;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n") : "";
  return text.trim();
}

export function isPrompt(entry) {
  const text = promptText(entry);
  return !entry.isMeta && !!text && !INTERRUPTED.test(text) && !/^<(task-notification|local-command-)/.test(text);
}

// Where the main conversation stands: fresh (no instruction yet), running, tool (a call without its result), replied.
// `text` is everything said since the last instruction, `final` the last message of it; `turn` is the last entry a turn wrote.
export function transcriptState(entries, { truncated = false } = {}) {
  const open = new Map();
  let last = null;
  let turn = null;
  let prompted = truncated;
  let said = [];
  let lead = "";
  let at = null;
  for (const e of entries) {
    if (e.isSidechain || (e.type !== "user" && e.type !== "assistant")) continue;
    const parts = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.type === "user") {
      for (const p of parts) if (p.type === "tool_result") open.delete(p.tool_use_id);
      if (isPrompt(e)) {
        prompted = true;
        said = [];
        lead = "";
      }
    } else {
      for (const p of parts) {
        if (p.type === "text" && p.text?.trim()) lead = lead ? `${lead}\n${p.text.trim()}` : p.text.trim();
        if (p.type === "tool_use") {
          open.set(p.id, { ...p, lead });
          lead = "";
        }
      }
      const text = parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n").trim();
      if (text) said.push(text);
    }
    last = e;
    turn = turnEntry(e) ?? turn;
    const t = Date.parse(e.timestamp ?? "");
    if (!Number.isNaN(t)) at = t;
  }
  const pending = [...open.values()].at(-1) ?? null;
  const ended = last?.type === "assistant" ? ENDED.has(last.message?.stop_reason) : !!last && INTERRUPTED.test(promptText(last));
  const phase = pending ? "tool" : !prompted ? "fresh" : ended ? "replied" : "running";
  return { phase, pending: pending ? { name: pending.name, input: pending.input, lead: pending.lead } : null, text: said.join("\n\n"), final: said.at(-1) ?? "", at, turn, prompt: typedPrompt(lastInstruction(entries) ?? "") };
}

const graceMs = () => Number(process.env.HERDR_GRACE_MS ?? 30_000);

// How long a pane has waited on its transcript (no transcript yet, or herdr's blocked before the tool call is written),
// from the first read that saw it; null clears the wait.
function waitedFor(pane, waiting, now = Date.now()) {
  const all = readJson(GRACE, {});
  const since = all[pane]?.since;
  if (!waiting) {
    if (since === undefined) return 0;
    delete all[pane];
  } else if (typeof since === "number") return now - since;
  else {
    for (const [k, v] of Object.entries(all)) if (now - (v?.since ?? 0) > GRACE_KEEP_MS) delete all[k];
    all[pane] = { since: now };
  }
  try {
    writeJson(GRACE, all);
  } catch {}
  return 0;
}

// The turn is over when the Stop hook says so; without its record, when the transcript's last entry ends the turn.
function turnDone(t, file) {
  return turnOver(t.turn, turnEndAt(sessionIdOf(file))) ?? t.phase === "replied";
}

export function promptOnScreen(lines) {
  return (lines ?? []).slice(-PROMPT_UI_LINES).some((l) => PROMPT_UI.test(l));
}

// A permission request shows its command or file, not the whole input object.
function toolInput(name, input) {
  if (name === MENU_TOOL || !input || typeof input !== "object") return input ?? "";
  return input.command ?? input.file_path ?? input.url ?? input.pattern ?? input;
}

// What the transcript and screen alone say, without herdr's state: the third opinion of the audit.
function inferredKind(t, file, onScreen, asks) {
  if (!t) return "unknown";
  if (t.phase === "fresh") return "idle";
  if (t.phase === "running") return "busy";
  if (t.phase === "tool") return asks(onScreen()) ? (t.pending.name === MENU_TOOL ? "waiting" : "permission") : "busy";
  if (goalInTranscript(file) === true) return "busy";
  return agentStatus({ state: "done", lastAssistantMessage: t.text, finalMessage: t.final }).kind;
}

// The call a blocked session waits on: the transcript's open one, or what the manager says when that one is missing or another
// (a subagent's request shows in the main transcript only as its Agent call).
function waitingCall(pending, ask) {
  if (pending && (pending.name === MENU_TOOL || !ask?.msg || ask.msg.includes(pending.name))) return pending;
  return ask?.kind === "question" ? { name: MENU_TOOL, input: null } : { name: "授權請求", input: ask?.msg || "畫面上開著要人回答的對話框" };
}

// herdr's idle/working/blocked/done/unknown turned into Orca's agent shape. An open menu in the transcript wins over
// whatever herdr says; blocked is told apart by the pending tool; done/idle/unknown count as stopped only once the turn
// is over. A transcript that stays unreadable (or behind herdr's blocked) for 30 s makes the session an anomaly.
// A manager that says what a blocked session waits for passes it as `a.ask`, so nothing has to wait for the transcript;
// `doubt` looks for a prompt on the screen even when the status denies one, and `asks` is how to spot it.
export function herdrAgent(a, readScreen = screenLines, { asks = promptOnScreen, doubt = false, from = "herdr" } = {}) {
  const raw = a.agent_status ?? "unknown";
  const file = transcriptFile(a);
  const read = file ? readTranscript(file) : null;
  const t = read ? transcriptState(read.entries, { truncated: read.truncated }) : null;
  let lines;
  const onScreen = () => (lines ??= readScreen(a.pane_id) ?? []);
  const hidden = doubt && raw !== "blocked" && (!t || t.phase === "tool" || t.phase === "fresh") && asks(onScreen());
  const behind = raw === "blocked" ? t?.phase !== "tool" && !a.ask : raw === "unknown" && !t && !hidden;
  const lost = waitedFor(a.pane_id, behind) >= graceMs();
  let state;
  if (t?.phase === "tool" && t.pending.name === MENU_TOOL) state = "blocked";
  else if (behind) state = lost ? "anomaly" : "working";
  else if (raw === "blocked" || hidden) state = "blocked";
  else if (raw === "working") state = "working";
  else if (!t) state = raw;
  else if (t.phase === "fresh") state = "idle";
  else if (t.phase === "tool") state = asks(onScreen()) ? "blocked" : "working";
  else state = turnDone(t, file) ? "done" : "working";
  const blocked = state === "blocked";
  const call = blocked ? waitingCall(t?.phase === "tool" ? t.pending : null, a.ask) : null;
  return {
    paneKey: a.pane_id,
    state,
    prompt: t?.prompt ?? "",
    lastAssistantMessage: t?.text ?? "",
    finalMessage: t?.final ?? "",
    stateStartedAt: t?.at ?? null,
    toolName: call?.name ?? null,
    toolInput: call ? toolInput(call.name, call.input) : null,
    ...(call?.name === MENU_TOOL && call.lead ? { menuLead: call.lead } : {}),
    transcript: t ? file : null,
    ...(state === "anomaly" ? { screen: onScreen() } : {}),
    herdr: { raw, inferred: inferredKind(t, file, onScreen, asks), transcript: !!t, name: a.name ?? null, from },
  };
}

function ompPane(handle) {
  try {
    return (herdrSnapshot().agents ?? []).some((a) => a.pane_id === handle && a.agent === "omp");
  } catch {
    return false;
  }
}

export function screenLines(handle) {
  const res = runHerdr(["pane", "read", handle, "--source", "visible"], { raw: true });
  return res.ok ? res.text.replace(/\n+$/, "").split("\n").map((l) => l.trimEnd()) : null;
}

// What sits in Claude Code's input box, between the last two rules.
export function draftOf(lines) {
  const omp = ompDraftOf(lines);
  if (omp !== null) return omp;
  const rules = lines.flatMap((l, i) => (/^─{20,}/.test(l) ? [i] : []));
  if (rules.length < 2) return "";
  const [a, b] = rules.slice(-2);
  return lines.slice(a + 1, b).map((l, i) => (i === 0 ? l.replace(/^❯\s?/, "") : l.trim())).join("\n").trim();
}

export function panesIn(snap, worktreePath) {
  return (snap.panes ?? []).filter((p) => inside(paneCwd(p), worktreePath));
}

export const repoName = (worktreePath) => path.basename(repoMain(worktreePath) ?? worktreePath);
const workspaceOrder = (id) => {
  const n = parseInt(String(id).replace(/^w/, ""), 36);
  return Number.isNaN(n) ? Number.POSITIVE_INFINITY : n;
};

// Only the name counts: a pane's folder follows every cd, a workspace's label doesn't.
export function workspaceNamed(snap, name) {
  const ids = (snap.workspaces ?? []).filter((w) => w.label === name).map((w) => w.workspace_id);
  return ids.sort((a, b) => workspaceOrder(a) - workspaceOrder(b))[0] ?? null;
}

const agentName = (pane) => `c-${pane.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`.slice(0, 32);
const ok = (res) => (res.ok ? { ok: true } : { ok: false, code: res.error?.code ?? "unknown" });

export function linear(args) {
  const res = spawnSync(process.execPath, [LINEAR, ...args, "--json"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  return parse(res.stdout) ?? { ok: false, error: { code: "linear-error" } };
}

const titles = new Map();

// A herdr-shaped snapshot (panes, agents, tabs, workspaces) read back into the shapes collect() reads.
// `split` gives a pane's tab id and leaf id, `order` its opening order, `agentOf` turns one claude agent into Orca's agent shape.
export function snapshotFrom(snap, { agents = true, split = herdrSplit, order = paneOrder, agentOf = (a) => herdrAgent(a) } = {}) {
  const panes = snap.panes ?? [];
  for (const main of new Set(panes.map((p) => repoMain(paneCwd(p))).filter(Boolean))) rememberRepo(main);
  const repos = knownRepos().filter((r) => fs.existsSync(r.main));
  const records = worktreeRecords();
  const worktrees = repos.flatMap((r) =>
    gitWorktrees(r.main).map((w) => {
      const rec = records[w.path] ?? {};
      return {
        path: w.path,
        branch: w.branch,
        isMainWorktree: w.isMain,
        repoId: r.main,
        linkedLinearIssue: rec.ticket ?? null,
        displayName: rec.displayName ?? w.branch,
        comment: rec.interview || rec.defineGoal ? "interview" : "",
        baseRef: rec.baseRef ?? null,
      };
    }),
  );
  const paths = worktrees.map((w) => w.path);
  const kinds = new Map((snap.agents ?? []).map((a) => [a.pane_id, a.agent]));
  const tabLabels = new Map((snap.tabs ?? []).map((t) => [t.tab_id, t.label ?? null]));
  const terminals = panes.map((p) => {
    const { tabId, leafId } = split(p.pane_id);
    return {
      handle: p.pane_id,
      tabId,
      leafId,
      worktreePath: worktreeOf(paneCwd(p), paths),
      agentIdentity: kinds.get(p.pane_id) ?? p.agent ?? null,
      createdAt: order(p.pane_id),
      tab: p.tab_id,
      tabLabel: tabLabels.get(p.tab_id) ?? null,
      workspace: p.workspace_id,
    };
  });
  const claude = agents ? (snap.agents ?? []).filter((a) => AGENTS.has(a.agent)) : [];
  const where = new Map(claude.map((a) => [a.pane_id, worktreeOf(paneCwd(a), paths)]));
  const ps = worktrees.map((w) => ({ ...w, agents: claude.filter((a) => where.get(a.pane_id) === w.path).map((a) => agentOf(a)) }));
  return { repos: repos.map((r) => ({ id: r.main, displayName: r.name, path: r.main })), worktrees, ps, terminals };
}

const herdrSplit = (id) => {
  const ws = String(id).split(":")[0];
  return { tabId: ws, leafId: String(id).slice(ws.length + 1) };
};

export const herdrTerminals = {
  name: "herdr",
  selfHandle: () => process.env.HERDR_PANE_ID || null,
  snapshot({ agents = true } = {}) {
    return snapshotFrom(herdrSnapshot(), { agents });
  },
  terminalList() {
    try {
      return { ok: true, terminals: this.snapshot({ agents: false }).terminals };
    } catch (error) {
      return { ok: false, code: error.message };
    }
  },
  ps() {
    try {
      return { ok: true, worktrees: this.snapshot().ps };
    } catch (error) {
      return { ok: false, code: error.message };
    }
  },
  agentAt(paneKey) {
    try {
      const a = (herdrSnapshot().agents ?? []).find((x) => x.pane_id === paneKey && AGENTS.has(x.agent));
      return a ? herdrAgent(a) : null;
    } catch {
      return null;
    }
  },
  agentOf(handle) {
    return this.agentAt(handle);
  },
  // The newest instruction as the transcript stored it: a long paste arrives wrapped in <pasted_content>.
  lastPrompt(handle) {
    let a;
    try {
      a = (herdrSnapshot().agents ?? []).find((x) => x.pane_id === handle);
    } catch {
      return null;
    }
    const file = a ? transcriptFile(a) : null;
    const read = file ? readTranscript(file) : null;
    const last = (read?.entries ?? []).filter((e) => e.type === "user" && !e.isSidechain && isPrompt(e)).at(-1);
    return last ? promptText(last) : null;
  },
  readScreen(handle) {
    const res = runHerdr(["pane", "read", handle, "--source", "visible"], { raw: true });
    if (!res.ok) return { ok: false, code: res.error?.code ?? "unknown" };
    const tail = res.text.replace(/\n+$/, "").split("\n").map((l) => l.trimEnd());
    return { ok: true, terminal: { tail, draft: draftOf(tail), ...(ompDraftOf(tail) !== null ? { omp: true } : {}) } };
  },
  // With Enter it goes through `agent prompt`, which refuses a session waiting at a permission or menu.
  // omp's input box keeps what the user is typing: a send into one that holds a draft would be glued onto it.
  send(handle, text, { enter = false } = {}) {
    if (enter && ompPane(handle)) {
      const draft = ompDraftOf(screenLines(handle) ?? []);
      if (draft) return { ok: false, code: "omp 輸入框有使用者草稿，沒有送出" };
    }
    return ok(enter ? runHerdr(["agent", "prompt", handle, text]) : runHerdr(["pane", "send-text", handle, text]));
  },
  type(handle, text) {
    return ok(runHerdr(["pane", "send-text", handle, text]));
  },
  key(handle, key) {
    return ok(runHerdr(["pane", "send-keys", handle, key]));
  },
  // Every tab it opens has a name, the first one of a new workspace too; `name` is also the Claude Code session's.
  create(worktreePath, { args = [], label = null, name = null, workspace = null, timeoutMs = 60000, backend = null } = {}) {
    let snap;
    try {
      snap = herdrSnapshot();
    } catch (error) {
      return { ok: false, code: error.message };
    }
    const tabLabel = label ?? name ?? path.basename(worktreePath);
    const ws = workspace ?? workspaceNamed(snap, repoName(worktreePath));
    const opened = ws
      ? runHerdr(["tab", "create", "--workspace", ws, "--cwd", worktreePath, "--label", tabLabel, "--no-focus"])
      : runHerdr(["workspace", "create", "--cwd", worktreePath, "--label", repoName(worktreePath), "--no-focus"]);
    const pane = opened.ok ? opened.result?.root_pane?.pane_id : null;
    if (!pane) return { ok: false, code: opened.error?.code ?? "沒有 pane" };
    if (!ws && opened.result?.root_pane?.tab_id) runHerdr(["tab", "rename", opened.result.root_pane.tab_id, tabLabel]);
    const [kind, ...argv] = launchArgv(backend, { name, args });
    const started = runHerdr(["agent", "start", agentName(pane), "--kind", kind, "--pane", pane, "--timeout", String(timeoutMs), ...(argv.length ? ["--", ...argv] : [])]);
    return { ok: true, handle: pane, ready: started.ok, code: started.ok ? null : started.error?.code ?? "unknown" };
  },
  // A named workspace must already exist; without a name the repo's own one, null when it still has to be opened.
  moveTarget(handle, worktreePath, to = null) {
    let snap;
    try {
      snap = herdrSnapshot();
    } catch (error) {
      return { ok: false, code: error.message };
    }
    const name = to ?? repoName(worktreePath);
    const workspace = workspaceNamed(snap, name);
    if (to && !workspace) return { ok: false, code: "no-workspace", name };
    const here = (snap.panes ?? []).find((p) => p.pane_id === handle)?.workspace_id ?? null;
    return { ok: true, name, workspace, already: !!workspace && workspace === here };
  },
  sessionOf(handle) {
    try {
      const a = (herdrSnapshot().agents ?? []).find((x) => x.pane_id === handle);
      if (a?.agent_session?.kind === "path") return sessionIdOf(a.agent_session.value);
      return a?.agent_session?.kind === "id" ? a.agent_session.value : null;
    } catch {
      return null;
    }
  },
  waitReady(handle, ms = 60000) {
    return ok(runHerdr(["agent", "wait", handle, "--until", "idle", "--until", "done", "--timeout", String(ms)]));
  },
  closeWorktree(worktreePath) {
    let snap;
    try {
      snap = herdrSnapshot();
    } catch (error) {
      return { ok: false, code: error.message };
    }
    const self = this.selfHandle();
    for (const p of panesIn(snap, worktreePath).filter((p) => p.pane_id !== self)) {
      const res = runHerdr(["pane", "close", p.pane_id]);
      if (!res.ok) return { ok: false, code: res.error?.code ?? "unknown" };
    }
    return { ok: true };
  },
  closeTab(handle) {
    return ok(runHerdr(["pane", "close", handle]));
  },
  renameTab(handle, label) {
    let snap;
    try {
      snap = herdrSnapshot();
    } catch (error) {
      return { ok: false, code: error.message };
    }
    const tab = (snap.panes ?? []).find((p) => p.pane_id === handle)?.tab_id;
    return tab ? ok(runHerdr(["tab", "rename", tab, label])) : { ok: false, code: "pane_not_found" };
  },
  // A tab still called by its number gets the name of the session in it; the console's own tab is always `console`.
  nameTabs(rows, terminals, self) {
    const done = [];
    for (const { tab, label } of tabRenames(rows, terminals, self)) if (runHerdr(["tab", "rename", tab, label]).ok) done.push({ tab, label });
    return done;
  },
  linearIssue(id) {
    if (!titles.has(id)) {
      const res = linear(["issue", id]);
      titles.set(id, res.ok ? res.issue : null);
    }
    return titles.get(id);
  },
  linearTodo() {
    const res = linear(["todo"]);
    return res.ok ? { ok: true, issues: res.issues ?? [] } : { ok: false, code: res.error?.code ?? "linear-error" };
  },
  audit(rows) {
    auditRows(rows);
  },
};

const AUDIT_LAST = "herdr-audit-last.json";

// A missing file is a first run; anything else unreadable throws, so a broken file never passes for "nothing logged yet".
function readAuditLast(home) {
  let text;
  try {
    text = fs.readFileSync(path.join(home, AUDIT_LAST), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }
  return JSON.parse(text);
}

// One line per session whenever herdr's state, what the console shows, what the transcript and screen say, or whether
// the waiting line lists it changes from the last line written for it. `extra` marks whose reads they are; lines without it are old herdr's.
export function auditRows(rows, extra = {}, home = consoleHome()) {
  let last;
  try {
    last = readAuditLast(home);
  } catch (error) {
    process.stderr.write(`試跑紀錄沒寫：讀不到 ${path.join(home, AUDIT_LAST)}（${error.message}）\n`);
    return;
  }
  let listed = () => null;
  try {
    const delegated = readDelegated();
    const bumped = readBumped();
    const keepalive = readKeepalive();
    listed = (s) => listedAs(s, delegated, bumped, keepalive);
  } catch {}
  const ts = new Date().toISOString();
  const lines = [];
  for (const row of rows) {
    for (const s of row.sessions) {
      const h = s.agent?.herdr;
      if (!h) continue;
      const shown = s.status.kind;
      const waiting = listed(s) === "waiting";
      const handle = s.handle ?? s.paneKey;
      const ticket = sessionTag(row, s);
      const key = [row.repo, ticket, handle].join("\u0000");
      const value = [h.raw, shown, h.inferred, waiting].join("|");
      if (last[key] === value) continue;
      last[key] = value;
      const ending = endingOf(s.status.text);
      lines.push(
        JSON.stringify({
          ts,
          event: "read",
          ...extra,
          repo: row.repo,
          ticket,
          handle,
          herdr: h.raw,
          shown,
          inferred: h.inferred,
          transcript: h.transcript,
          mismatch: mismatch(h.raw, shown, h.inferred),
          waiting,
          ending: ending ? (ending.wait ? "等你" : "已完成") : null,
        }),
      );
    }
  }
  if (lines.length === 0) return;
  try {
    fs.mkdirSync(home, { recursive: true });
    fs.appendFileSync(path.join(home, AUDIT), `${lines.join("\n")}\n`);
    const tmp = path.join(home, `${AUDIT_LAST}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(last));
    fs.renameSync(tmp, path.join(home, AUDIT_LAST));
  } catch {}
}

export const CONSOLE_TAB = "console";

export function tabRenames(rows, terminals, self) {
  const byHandle = new Map(rows.flatMap((r) => r.sessions.filter((s) => s.handle).map((s) => [s.handle, { row: r, session: s }])));
  const out = new Map();
  for (const t of terminals) {
    if (!t.tab || out.has(t.tab)) continue;
    if (t.handle === self) {
      if (t.tabLabel !== CONSOLE_TAB) out.set(t.tab, CONSOLE_TAB);
      continue;
    }
    if (!/^\d+$/.test(String(t.tabLabel ?? "")) || !AGENTS.has(t.agentIdentity)) continue;
    const hit = byHandle.get(t.handle);
    if (!hit) continue;
    const { row } = hit;
    out.set(t.tab, row.given ?? row.ticket ?? (row.branch || path.basename(row.path)));
  }
  return [...out].map(([tab, label]) => ({ tab, label }));
}

const RAW_SHOWN = { working: ["busy"], blocked: ["waiting", "permission"], done: ["done", "waiting"], idle: ["idle", "done", "waiting"], unknown: [] };

export function mismatch(raw, shown, inferred) {
  return shown !== inferred || !(RAW_SHOWN[raw] ?? []).includes(shown);
}

export function recordMisjudge(fields) {
  fs.mkdirSync(consoleHome(), { recursive: true });
  fs.appendFileSync(path.join(consoleHome(), AUDIT), `${JSON.stringify({ ts: new Date().toISOString(), event: "misjudge", ...fields })}\n`);
}
