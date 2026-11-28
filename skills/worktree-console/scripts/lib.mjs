import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { clip, isConsoleSession, readEvents, transcriptFor, writeManaged } from "./log.mjs";
import { CACHE_HANDOFF_TEXT, KEEPALIVE_REPLY, KEEPALIVE_TEXT, TAKEOVER_HEAD } from "../../../hooks/keepalive-text.mjs";
import { maybeTerminals, terminals } from "./terminals.mjs";
import { stopDigest } from "./summary-read.mjs";
import { endingOf, missedEnding } from "./ending.mjs";
export { replyKey } from "./summary-read.mjs";
export { endingOf };
import { digestLayers } from "../../../hooks/digest.mjs";

export { orcaBin, runOrca } from "./terminals.mjs";

export const LABEL = {
  busy: "🔄 執行中",
  waiting: "💬 等待回應",
  permission: "🔐 等待授權",
  done: "⏸ 回覆完畢",
  idle: "💤 閒置",
};

// herdr mode adds a sixth state: herdr says the session is stuck and its transcript cannot tell on what.
export const LABELS = { ...LABEL, anomaly: "⚠️ session 異常，需手動排程" };

const URGENCY = ["anomaly", "permission", "busy", "waiting", "done", "idle"];
const NEEDS_YOU = new Set(["anomaly", "permission", "waiting", "done"]);
const CELL_MAX = 30;
export const BOARD_WIDTH = 100;
export const STAGE = { idle: "未開工", planning: "規劃中", implementing: "實作中", pushed: "已推送" };
const PLAN_DIR = "docs/dev-flow";
const NOT_PLAN = [":(top)", `:(top,exclude)${PLAN_DIR}`];
const BOARD_HEAD = ["狀態", "票號", "摘要", "階段", "最後動態"];
const MIN_CLIP = 8;
const KEY_STOPWORDS = new Set(["release", "hotfix", "v", "rc", "build", "version"]);
const MENU_TOOL = "AskUserQuestion";
const menuOpen = (agent) => agent?.toolName === MENU_TOOL && agent.state !== "done";
// A stop whose report quotes the reply as typed: not a menu, a permission prompt or an anomaly.
export const textStop = (status, session = null) => ["waiting", "done"].includes(status?.kind) && !status.menu && !menuOpen(session?.agent);
const NICKNAME = /^[a-z]{3,8}$/i;
export const ALIAS = /^[a-z]{3,5}$/;
const CLIP_BRANCH = 8;

export function consoleHome() {
  return process.env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console");
}

const REGISTRY = "consoles.json";

function readRegistry() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(consoleHome(), REGISTRY), "utf8"));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function isConsole(handle) {
  return !!handle && readRegistry().includes(handle);
}

// Handles of other console sessions; `register` records this one (only a real console, see isConsoleSession)
// and drops handles Orca no longer lists.
export function consoleHandles(terminals, self, register = false) {
  const alive = new Set(terminals.map((t) => t.handle));
  const handles = readRegistry().filter((h) => alive.has(h));
  if (register && self.handle && isConsoleSession()) {
    try {
      fs.mkdirSync(consoleHome(), { recursive: true });
      fs.writeFileSync(path.join(consoleHome(), REGISTRY), JSON.stringify([...new Set([...handles, self.handle])]));
    } catch {}
  }
  return new Set(handles.filter((h) => h !== self.handle));
}

const ARCHIVE = "archive.json";

// Orca and herdr consoles share the record files; each only prunes its own records, and unmarked ones predate herdr.
export const ownRecord = (rec, source) => (rec?.source ?? "orca") === source;

export function readArchive() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(consoleHome(), ARCHIVE), "utf8"));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function writeArchive(list) {
  fs.mkdirSync(consoleHome(), { recursive: true });
  fs.writeFileSync(path.join(consoleHome(), ARCHIVE), JSON.stringify(list, null, 2));
}

const DISPOSABLE = "disposable.json";

// Throwaway sessions the console opened: a temporary worktree (kind "worktree") or an extra tab in a kept worktree (kind "tab").
export function readDisposable() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(consoleHome(), DISPOSABLE), "utf8"));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

export function writeDisposable(list) {
  fs.mkdirSync(consoleHome(), { recursive: true });
  fs.writeFileSync(path.join(consoleHome(), DISPOSABLE), JSON.stringify(list, null, 2));
}

const NAMES = "nicknames.json";

// Nicknames the console's model gave worktrees with no ticket or Orca nickname (or sharing a ticket), by worktree path.
export function readNames() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(consoleHome(), NAMES), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function writeNames(names) {
  fs.mkdirSync(consoleHome(), { recursive: true });
  fs.writeFileSync(path.join(consoleHome(), NAMES), JSON.stringify(names, null, 2));
}

// A name you give a session doubles as its tag, so it must read as one word and clash with no other tag or repo.
export const NAME = /^[a-z0-9-]{2,20}$/;

export function nameProblem(name, rows, repos, self = null) {
  if (!NAME.test(name)) return "名稱只收英文小寫、數字、-，2～20 字元";
  const lower = name.toLowerCase();
  const repo = repos.find((r) => r.name.toLowerCase() === lower);
  if (repo) return `和 repo「${repo.name}」同名`;
  const saved = Object.entries(readNames()).filter(([p]) => p !== self?.path && fs.existsSync(p)).flatMap(([, n]) => [n.name, n.nickname]);
  const tags = rows.filter((r) => r !== self).flatMap((r) => [r.label, r.base, r.ticket, r.nickname, r.alias, r.given, r.branch.replace(/^(.*\/)?ask-/, "")]);
  const hit = [...saved, ...tags].find((t) => (t ?? "").toLowerCase() === lower);
  return hit ? `和既有的名稱或代號「${hit}」重複` : null;
}

export function saveName(row, name) {
  const names = Object.fromEntries(Object.entries(readNames()).filter(([p]) => fs.existsSync(p)));
  const prev = names[row.path]?.branch === row.branch ? names[row.path] : {};
  writeNames({ ...names, [row.path]: { ...prev, name, branch: row.branch, repo: row.repo, at: Date.now() } });
}

const RENAMES = "renames.json";

// `/rename` waiting for a session to stop, by handle; the watcher sends it.
export function readRenames() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(consoleHome(), RENAMES), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function writeRenames(value) {
  fs.mkdirSync(consoleHome(), { recursive: true });
  fs.writeFileSync(path.join(consoleHome(), RENAMES), JSON.stringify(value, null, 2));
}

export function queueRename(handle, name, source) {
  if (handle) writeRenames({ ...readRenames(), [handle]: { name, source, at: Date.now() } });
}

export const STOPPED = new Set(["done", "idle"]);

// Sends every queued `/rename` whose session has stopped; a handle no longer listed drops its entry.
export function flushRenames(rows, terminals, manager) {
  const queue = readRenames();
  const handles = Object.keys(queue).filter((h) => ownRecord(queue[h], manager.name));
  if (handles.length === 0) return [];
  const alive = new Set(terminals.map((t) => t.handle));
  const sessions = new Map(rows.flatMap((r) => r.sessions.filter((s) => s.handle).map((s) => [s.handle, s])));
  const sent = [];
  for (const h of handles) {
    const s = sessions.get(h);
    if (!s && alive.has(h)) continue;
    if (s && !STOPPED.has(s.agent?.state)) continue;
    if (s && !manager.send(h, `/rename ${queue[h].name}`, { enter: true }).ok) continue;
    if (s) sent.push({ handle: h, name: queue[h].name });
    delete queue[h];
  }
  writeRenames(queue);
  return sent;
}

export function readConfig() {
  try {
    return JSON.parse(fs.readFileSync(path.join(consoleHome(), "config.json"), "utf8"));
  } catch {
    return null;
  }
}

const SHORT_WORDS = { frontend: "fe", backend: "be" };
const WORD_SEP = /[-_.]/;

// What tells apart one tag in several repos: `config.json` repoAbbreviations first, else each repo name without the words
// all of them start with, frontend/backend cut to fe/be; full repo names when two would still read the same.
export function repoSuffixes(names, abbr = readConfig()?.repoAbbreviations ?? {}) {
  const words = names.map((n) => n.split(WORD_SEP));
  let same = 0;
  while (same < Math.min(...words.map((w) => w.length)) - 1 && words.every((w) => w[same].toLowerCase() === words[0][same].toLowerCase())) same++;
  const rest = (n) => {
    let s = n;
    for (let i = 0; i < same; i++) s = s.slice(s.search(WORD_SEP) + 1);
    return s.split(/([-_.])/).map((w) => SHORT_WORDS[w.toLowerCase()] ?? w).join("");
  };
  const short = names.map((n) => (typeof abbr?.[n] === "string" && abbr[n] ? abbr[n] : rest(n)));
  const distinct = new Set(short.map((s) => s.toLowerCase())).size === names.length;
  return new Map(names.map((n, i) => [n, distinct ? short[i] : n]));
}

const TASKS = "tasks.json";
export const TASK_MAX = 15;

// Task titles the console wrote when it opened a session, by paneKey.
export function readTasks() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(consoleHome(), TASKS), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function writeTasks(tasks) {
  fs.mkdirSync(consoleHome(), { recursive: true });
  fs.writeFileSync(path.join(consoleHome(), TASKS), JSON.stringify(tasks, null, 2));
}

function applyDisposable(rows) {
  const list = readDisposable();
  const tasks = readTasks();
  for (const row of rows) {
    row.disposable = list.find((d) => d.kind === "worktree" && d.path === row.path) ?? null;
    for (const s of row.sessions) {
      const tab = list.find((d) => d.kind === "tab" && d.paneKey === s.paneKey);
      s.disposable = !!row.disposable || !!tab;
      s.task = tasks[s.paneKey]?.title ?? tab?.title ?? null;
    }
  }
}

const ASKING = new Set(["waiting", "permission"]);

// Marks archived sessions; a new 💬 or 🔐 stop lifts the archive, and a worktree that is gone takes its records with it.
function applyArchive(rows, source) {
  const list = readArchive();
  if (list.length === 0) return;
  const byPath = new Map(rows.map((r) => [r.path, r]));
  const keep = [];
  for (const a of list) {
    if (!ownRecord(a, source)) {
      keep.push(a);
      continue;
    }
    const row = byPath.get(a.path);
    if (!row) continue;
    const s = row.sessions.find((x) => x.paneKey === a.paneKey);
    if (s && ASKING.has(s.status.kind) && (s.status.kind !== a.kind || (s.agent?.stateStartedAt ?? null) !== a.since)) continue;
    if (s) s.archived = true;
    keep.push(a);
  }
  if (keep.length !== list.length) {
    try {
      writeArchive(keep);
    } catch {}
  }
}

export { KEEPALIVE_REPLY, KEEPALIVE_TEXT } from "../../../hooks/keepalive-text.mjs";
const KEEPALIVE = "keepalive.json";

const keepaliveReply = (text) => String(text ?? "").replace(/[\s。.!！]/g, "") === KEEPALIVE_REPLY;

// A session kept alive is judged by the stop it had before the keepalive, never by its 「收到」 turn.
export function judgedStatus(s, keepalive = {}) {
  const rec = keepalive[s.paneKey];
  if (!s.realStatus && rec?.status && rec.phase !== "fresh" && keepaliveReply(s.status?.text)) return rec.status;
  return s.status;
}

export function readKeepalive() {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(consoleHome(), KEEPALIVE), "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function writeKeepalive(state) {
  try {
    fs.mkdirSync(consoleHome(), { recursive: true });
    const file = path.join(consoleHome(), KEEPALIVE);
    fs.writeFileSync(`${file}.${process.pid}.tmp`, JSON.stringify(state, null, 2));
    fs.renameSync(`${file}.${process.pid}.tmp`, file);
  } catch {}
}

// The keepalive and cache handoff messages the watcher sends are not replies from you.
export function watcherPrompt(prompt) {
  const text = (prompt ?? "").trim();
  return !!text && (text === KEEPALIVE_TEXT || text === CACHE_HANDOFF_TEXT);
}

export const takeoverPrompt = (prompt) => (prompt ?? "").trim().startsWith(TAKEOVER_HEAD);

// From the watcher's message until you reply, the session keeps showing the stop it kept alive (same text, same place in the focus queue);
// a permission prompt or an open menu still shows. A session that took over from an expiring cache is flagged `recycled` until you reply to it.
export function applyKeepalive(rows, state = readKeepalive()) {
  for (const row of rows) {
    for (const s of row.sessions) {
      const rec = state[s.paneKey];
      if (!rec || !s.agent || s.archived) continue;
      if (rec.phase === "fresh") {
        s.recycled = !s.agent.prompt || takeoverPrompt(s.agent.prompt);
        continue;
      }
      if (!watcherPrompt(s.agent.prompt) || s.agent.stateStartedAt === rec.stopAt) continue;
      s.since = rec.stopAt;
      if (["busy", "done", "waiting"].includes(s.status.kind) && !s.status.menu && !menuOpen(s.agent) && rec.status) {
        s.realStatus = s.status;
        s.status = { ...rec.status };
      }
    }
  }
}

// A handoff that started on a stop waiting for you keeps showing that stop: on the old tab when the handoff failed, until you reply there;
// on the new tab until you reply to it, unless it is waiting on you with a stop of its own.
export function applyHandoff(rows, events = handoffEvents({ pending: true })) {
  for (const ev of events) {
    if (!ev.reply || (ev.status !== "failed" && ev.status !== "done")) continue;
    for (const row of rows) {
      for (const s of row.sessions) {
        const pane = ev.status === "failed" ? ev.oldPaneKey : ev.question ? ev.newPaneKey : null;
        if (!pane || s.paneKey !== pane || !s.agent || s.archived) continue;
        const prompt = typedPrompt(String(s.agent.prompt ?? "")).trim();
        const stopAt = s.agent.stateStartedAt;
        const kept = ev.status === "failed" ? !(typeof stopAt === "number" && stopAt > (ev.updatedAt ?? 0)) : takeoverPrompt(prompt) || (!!ev.goal && prompt.startsWith("/goal "));
        if (!kept) {
          if (s.status?.kind !== "busy") settleHandoff(ev);
          continue;
        }
        if (!["done", "waiting"].includes(s.status?.kind) || s.status.menu || menuOpen(s.agent)) continue;
        // Under /goal the new tab may finish or ask on its own; only a stop with no ending line shows the question again.
        if (ev.status === "done" && !takeoverPrompt(prompt) && endingOf(s.status.text)) continue;
        s.realStatus ??= s.status;
        s.status = { kind: ev.question ? "waiting" : "done", text: ev.status === "done" ? ev.question : ev.reply };
      }
    }
  }
}

// You replied to the tab the handoff record was kept for: the record may go once it is past its day.
function settleHandoff(ev) {
  if (ev.settled || !ev.file) return;
  try {
    const { file, stale, ...rest } = ev;
    fs.writeFileSync(file, JSON.stringify({ ...rest, settled: true }));
    ev.settled = true;
  } catch {}
}

const HANDOFF_TTL = 24 * 60 * 60 * 1000;
const HOLD_MAX = 30 * HANDOFF_TTL;

function handoffDir() {
  return path.join(process.env.AUTO_HANDOFF_HOME || path.join(os.homedir(), ".config", "claude-handoff"), "events");
}

// Records the auto-handoff Stop hook writes while a session hands over to a new tab; stale ones are dropped.
// A record past its day is dropped, unless it still keeps a stop waiting for you that you have not answered (up to HOLD_MAX);
// `pending` lists those too.
export function handoffEvents({ pending = false } = {}) {
  let files;
  try {
    files = fs.readdirSync(handoffDir()).filter((f) => f.endsWith(".json"));
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    const file = path.join(handoffDir(), f);
    try {
      const ev = JSON.parse(fs.readFileSync(file, "utf8"));
      const age = Date.now() - (ev.updatedAt ?? 0);
      if (age <= HANDOFF_TTL) out.push({ ...ev, file });
      else if (ev.reply && !ev.settled && ["failed", "done"].includes(ev.status) && age <= HOLD_MAX) {
        if (pending) out.push({ ...ev, file, stale: true });
      } else fs.rmSync(file, { force: true });
    } catch {}
  }
  return out;
}

export function markHandoffReported(ev) {
  try {
    const { file, ...rest } = ev;
    fs.writeFileSync(file, JSON.stringify({ ...rest, reported: true }));
  } catch {}
}

// Old tab from the moment it starts writing the note, new tab until the switch is confirmed.
function handoffHidden(events) {
  const handles = new Set();
  const panes = new Set();
  for (const ev of events) {
    if (ev.status === "failed") continue;
    if (ev.oldHandle) handles.add(ev.oldHandle);
    if (ev.oldPaneKey) panes.add(ev.oldPaneKey);
    if (ev.status !== "switching") continue;
    if (ev.newHandle) handles.add(ev.newHandle);
    if (ev.newPaneKey) panes.add(ev.newPaneKey);
  }
  return { handles, panes };
}

export function git(cwd, args) {
  const res = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return { ok: res.status === 0, out: (res.stdout || "").trim(), err: (res.stderr || "").trim() };
}

export function stripRef(branch) {
  return (branch || "").replace(/^refs\/heads\//, "");
}

export function realpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function paragraphs(text) {
  return (text || "")
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*\n/)
    .map((p) => p.split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== ""))
    .filter((p) => p.length > 0);
}

const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const isTableRow = (line) => TABLE_ROW.test(line);

// Paragraphs without markdown table rows, for the one line a board cell or the band shows.
function proseParagraphs(text) {
  return paragraphs(text).map((p) => p.filter((l) => !isTableRow(l))).filter((p) => p.length > 0);
}

function clipChars(text, max = CELL_MAX) {
  const chars = Array.from((text || "").replace(/\s+/g, " ").trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

const WIDE = /[\u1100-\u115F\u2E80-\u303E\u3041-\u33FF\u3400-\u4DBF\u4E00-\u9FFF\uA000-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6\u{1F000}-\u{1FAFF}\u{20000}-\u{3FFFD}]|\p{Emoji_Presentation}/u;
const ZERO = /[\u200B-\u200F\uFE00-\uFE0F]|\p{Mn}/u;

function charWidth(ch) {
  return ZERO.test(ch) ? 0 : WIDE.test(ch) ? 2 : 1;
}

// Terminal columns: CJK and emoji count as 2, so does a symbol drawn as emoji (followed by U+FE0F).
export function displayWidth(text) {
  const chars = Array.from(String(text ?? ""));
  return chars.reduce((n, ch, i) => n + (chars[i + 1] === "\uFE0F" && charWidth(ch) === 1 ? 2 : charWidth(ch)), 0);
}

// Clips an escaped table cell to `max` columns, never splitting an escaped pipe.
function clipWidth(text, max) {
  const tokens = String(text ?? "").match(/\\\||[\s\S]/gu) ?? [];
  if (displayWidth(text) <= max) return tokens.join("");
  let out = "";
  let used = 0;
  for (const t of tokens) {
    const w = displayWidth(t);
    if (used + w > max - 1) break;
    out += t;
    used += w;
  }
  return `${out}…`;
}

function sentences(text) {
  return (text || "").split(/(?<=[。！？!?])|(?<=\.)\s+/).map((x) => x.trim()).filter(Boolean);
}

// Reply lines outside fenced code blocks and quote boxes.
export function proseLines(text) {
  const out = [];
  let fenced = false;
  for (const line of (text || "").replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && !/^\s*>/.test(line)) out.push(line);
  }
  return out;
}

function lastLineAt(lines) {
  let i = lines.length - 1;
  while (i >= 0 && !lines[i].trim()) i--;
  return i;
}


// What a stop without the ending line says when it waits on the user. 「跟我說」「告訴我」 are left out: they mostly close a report politely.
const DECIDE = new RegExp(
  [
    "(?<!不用|不必|不需要|無須)等你",
    "請你",
    "由你",
    "你決定",
    "你確認",
    "你選",
    "請決定",
    "請確認",
    "請選",
    "(?:說|回|回我|按)[「『][^」』]+[」』]",
    "送出決定",
    "(?:審核頁|確認頁)[^。\\n]{0,20}?(?:按|勾|選|決定|送出|確認|審)",
    "(?<!不需|不)要你",
    "你同意",
    "你拍板",
    "(?<!期)待你",
    "回\\s*[a-zA-Z](?:\\s*[／/、,，或]\\s*[a-zA-Z])+",
  ].join("|"),
);

// 「沒有需要你決定的事項」「不需要你介入」: a clause that says nothing waits on you.
const NOT_YOU = /(?:沒有|沒|無須|無需|不需要?|不用|不必)(?:需要|要|等)?你[^，。；！？,.;!?\n]*/g;

export function awaitsDecision(text) {
  return asksNearEnd(text, (p) => DECIDE.test(p.join("\n").replace(NOT_YOU, "")));
}

// The fourth layer of this very stop's recap: true for 要你決定, false for 下一步, null while there is none.
export function digestDecides(session, home = consoleHome()) {
  if (!session?.handle) return null;
  try {
    const layers = digestLayers(stopDigest(home, session).text);
    if (layers?.some((l) => l.key === "decide")) return true;
    if (layers?.some((l) => l.key === "next")) return false;
  } catch {}
  return null;
}

const FINISHED_TTL_MS = 2000;
const finishedCache = new Map();

// A stop ending in 已完成: { closable, dirty, unpushed } from git, read again at most every 2 s; null for any other stop, an unreadable worktree
// or one with no origin to push to.
// The remote branch of the same name decides what is pushed, not the tracking branch; without one, any origin ref holding HEAD does.
export function finishedState(row, status, now = Date.now()) {
  if (!row?.path || !["done", "waiting"].includes(status?.kind) || endingOf(status.text)?.wait !== false) return null;
  const hit = finishedCache.get(row.path);
  if (hit && now - hit.at < FINISHED_TTL_MS) return hit.value;
  let value = null;
  const st = git(row.path, ["status", "--porcelain"]);
  if (st.ok && git(row.path, ["remote", "get-url", "origin"]).ok) {
    const remote = row.branch && git(row.path, ["rev-parse", "--verify", "-q", `refs/remotes/origin/${row.branch}`]).ok ? `refs/remotes/origin/${row.branch}` : null;
    const ahead = git(row.path, remote ? ["rev-list", "--count", `${remote}..HEAD`] : ["rev-list", "--count", "HEAD", "--not", "--remotes=origin"]);
    if (ahead.ok) {
      const dirty = st.out ? st.out.split("\n").filter(Boolean).length : 0;
      const unpushed = Number(ahead.out) || 0;
      value = { closable: dirty === 0 && unpushed === 0, dirty, unpushed };
    }
  }
  finishedCache.set(row.path, { at: now, value });
  return value;
}

// The session's own ending line decides first; without one, 💬, a menu, 🔐 and ⚠️ wait, and a ⏸ stop goes by the fourth layer of its
// recap, or without one by whether it asks in words. 已完成 with changes left to commit or push still waits on you.
export function awaitsUser(status, { row = null, session = null, home } = {}) {
  const kind = status?.kind;
  if (kind === "permission" || kind === "anomaly" || (kind === "waiting" && status.menu)) return true;
  if (kind !== "waiting" && kind !== "done") return false;
  const ending = endingOf(status.text);
  if (ending) return ending.wait || finishedState(row, status)?.closable === false;
  // A missed question costs more than an extra one listed, so a recap never takes a 💬 question off the list.
  if (kind === "waiting") return true;
  // Asked once for the ending line and still without it: listed, whatever the recap says.
  if (missedEnding(home ?? consoleHome(), session?.handle, status.text)) return true;
  const digest = session ? digestDecides(session, home) : null;
  if (digest !== null) return digest;
  return awaitsDecision(status.text);
}

// 已完成, nothing to commit and the remote branch holds the last commit.
export const closable = (row, session) => finishedState(row, session?.status)?.closable === true;

export const YOUR_TURN = "輪到你";

// A 💬 or ⏸ stop that awaitsUser holds waits on you; 🔐 and ⚠️ wait too but keep their own labels.
export function yourTurn(row, session) {
  const status = session?.status;
  return (status?.kind === "waiting" || status?.kind === "done") && awaitsUser(status, { row, session });
}

// How a stop shows everywhere: what yourTurn holds reads 輪到你; the kind inside stays as it was.
export function turnLabel(row, session, { board = false } = {}) {
  if (yourTurn(row, session)) return `${board ? "💬" : "◆"} ${YOUR_TURN}`;
  return LABELS[session?.status?.kind];
}

export function withoutEnding(text) {
  if (!endingOf(text)) return text || "";
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines.slice(0, lastLineAt(lines)).join("\n");
}

const NOTE = /^[\s*_-]*(?:備註|附註|註[:：]|補充|另外|順帶|順便一提|提醒|小提醒|PS\b|P\.S\.|※)/i;
const HR = /^\s*(?:([-*_])\1{2,}|─{3,})\s*$/;
const isNote = (p) => NOTE.test(p[0]) || p.every((l) => /^\s*#/.test(l) || HR.test(l));

// Walks back from the last paragraph outside code and quotes, past trailing notes and the ending line, over at most four paragraphs.
export function asksNearEnd(text, asks) {
  const paras = [];
  let cur = [];
  for (const l of proseLines(withoutEnding(text))) {
    if (l.trim()) cur.push(l);
    else if (cur.length) (paras.push(cur), (cur = []));
  }
  if (cur.length) paras.push(cur);
  for (let i = paras.length - 1; i >= Math.max(0, paras.length - 4); i--) {
    if (asks(paras[i])) return true;
    if (!isNote(paras[i])) return false;
  }
  return false;
}

// The last paragraph holds a ？ or ? line that is not a table row or a heading.
export function asksAtEnd(text) {
  return asksNearEnd(text, (p) => p.some((l) => /[?？]/.test(l) && !isTableRow(l) && !/^\s*#/.test(l)));
}

function askLines(text) {
  return proseLines(text).filter((l) => /[?？]/.test(l) && !isTableRow(l)).map((l) => l.trim());
}

// A 第 N 題 heading or a, b, c options ask outright; plain sentences ask only when the last paragraph does.
export function asksUser(text) {
  if (askLines(text).length === 0) return false;
  return /\*\*第\s*\d+\s*題[:：]/.test(text) || textOptionLabels(text).length > 0 || asksAtEnd(text);
}

// Returns { kind, text, tool, input, menu } for one ps agent; text/input are verbatim.
export function agentStatus(agent) {
  const state = agent?.state;
  if (state === "anomaly") return { kind: "anomaly", text: "", raw: agent.herdr?.raw ?? null, screen: agent.screen ?? [] };
  if (state === "working") return { kind: "busy", text: agent.prompt ?? "" };
  if ((state === "waiting" || state === "blocked") && agent.toolName === MENU_TOOL) {
    return { kind: "waiting", menu: parseMenu(agent.toolInput), text: "", ...(agent.menuLead ? { lead: agent.menuLead } : {}) };
  }
  if (state === "waiting" || state === "blocked") {
    const input = typeof agent.toolInput === "string" ? agent.toolInput : agent.toolInput ? JSON.stringify(agent.toolInput, null, 2) : "";
    return { kind: "permission", tool: agent.toolName ?? "tool", input };
  }
  if (state === "done") {
    const text = paragraphs(agent.lastAssistantMessage).map((p) => p.join("\n")).join("\n\n");
    return { kind: asksUser(agent.finalMessage ?? text) ? "waiting" : "done", text };
  }
  return { kind: "idle", text: "" };
}

export function parseMenu(input) {
  let value = input;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  return Array.isArray(value?.questions) && value.questions.length > 0 ? value.questions : null;
}

export function lastActivity(status) {
  if (status.kind === "anomaly") return clipChars(`herdr 回報 ${status.raw ?? "?"}，讀不到對話紀錄`);
  if (status.kind === "busy") return clipChars(status.text) || "—";
  if (status.kind === "permission") return clipChars(`${status.tool} ${status.input}`);
  if (status.kind === "waiting" && status.menu) return clipChars(status.menu[0].question);
  if (status.kind === "waiting") return clipChars(askedLine(status.text) ?? (proseParagraphs(status.text).at(-1) ?? []).at(-1)) || "—";
  if (status.kind === "done") return clipChars(sentences((proseParagraphs(status.text).at(-1) ?? []).join(" ")).at(-1)) || "—";
  return "—";
}

export function claudeProjectDir(worktreePath) {
  const base = process.env.CLAUDE_PROJECTS_DIR || path.join(os.homedir(), ".claude", "projects");
  return path.join(base, worktreePath.replace(/[^a-zA-Z0-9]/g, "-"));
}

function recentTranscripts(worktreePath) {
  const dir = claudeProjectDir(worktreePath);
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).map((f) => path.join(dir, f));
  } catch {
    return [];
  }
  files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  return files.slice(0, 20);
}

function readEntries(file) {
  const entries = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {}
  }
  return entries;
}

// Orca does not expose AskUserQuestion input; read the pending call from the session's Claude Code transcript.
function menuFromTranscript(worktreePath, prompt) {
  const pending = [];
  for (const file of recentTranscripts(worktreePath)) {
    const hit = pendingMenu(file);
    if (hit) pending.push(hit);
  }
  const want = (prompt || "").trim();
  const match = want ? pending.find((p) => p.prompts.some((x) => x.includes(want) || want.includes(x))) : null;
  return match ?? (pending.length === 1 ? pending[0] : null);
}

function pendingMenu(file) {
  let call = null;
  let lead = "";
  const prompts = [];
  for (const entry of readEntries(file)) {
    const content = entry.message?.content;
    if (entry.type === "user" && typeof content === "string") (prompts.push(content.trim()), (lead = ""));
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (entry.type === "assistant" && part.type === "text" && part.text?.trim()) lead = lead ? `${lead}\n${part.text.trim()}` : part.text.trim();
      if (entry.type === "assistant" && part.type === "tool_use") {
        call = part.name === MENU_TOOL ? { ...part, lead } : null;
        lead = "";
      }
      if (entry.type === "user" && part.type === "tool_result" && part.tool_use_id === call?.id) call = null;
      if (entry.type === "user" && part.type === "text" && part.text) (prompts.push(part.text.trim()), (lead = ""));
    }
  }
  const questions = parseMenu(call?.input);
  return questions ? { questions, prompts, lead: call.lead } : null;
}

function userTexts(entry) {
  const content = entry.message?.content;
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) => {
    if (part.type === "text") return [part.text ?? ""];
    if (part.type !== "tool_result") return [];
    if (typeof part.content === "string") return [part.content];
    return Array.isArray(part.content) ? part.content.filter((c) => c.type === "text").map((c) => c.text ?? "") : [];
  });
}

function instructionText(entry) {
  if (entry.type !== "user" || entry.isMeta || entry.isCompactSummary) return null;
  const content = entry.message?.content;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n") : "";
  if (!text.trim() || /^<(task-notification|local-command-)/.test(text.trimStart())) return null;
  return text.trim();
}

export function lastInstruction(entries) {
  let last = null;
  for (const entry of entries) last = instructionText(entry) ?? last;
  return last;
}

const HEAD_BYTES = 512 * 1024;

// The first thing typed into the session; only the head of the transcript is read.
export function firstInstruction(file) {
  if (!file) return null;
  let head;
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = fs.readSync(fd, buf, 0, HEAD_BYTES, 0);
    fs.closeSync(fd);
    head = buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  }
  for (const line of head.split("\n")) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    const text = instructionText(entry);
    if (text) return typedPrompt(text);
  }
  return null;
}

const TICKET_ID = "[A-Za-z][A-Za-z0-9]{0,9}-\\d+";
const SLASH_HEAD = /^\/[\w:.-]+\s*/;
const GOAL_HEAD = /^本次任務依\s*\S*?([^/\s]+?)(?:\.md)?\s*執行(?:[:：]|$)/;
const TICKET_HEAD = new RegExp(`^${TICKET_ID}\\s*(?:[（(]\\s*母票\\s*${TICKET_ID}\\s*[）)])?\\s*[:：]?\\s*`);
const NICK_HEAD = /^[A-Za-z]{3,8}\s*[:：]\s*/;
const BRIEF_TAIL = /[；;]\s*slug\s*用[\s\S]*$/;

// A first instruction without its shell: the slash command, ticket and parent ticket, and the fixed brief the console appends.
export function stripPrompt(text) {
  let s = typedPrompt(String(text ?? "")).replace(/\s+/g, " ").trim().replace(SLASH_HEAD, "");
  const goal = s.match(GOAL_HEAD);
  if (goal) return goal[1];
  s = TICKET_HEAD.test(s) ? s.replace(TICKET_HEAD, "") : s.replace(NICK_HEAD, "");
  return s.replace(BRIEF_TAIL, "").trim();
}

export const CARD_FIRST_MAX = 40;

function clipColumns(text, max) {
  if (displayWidth(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const ch of Array.from(text)) {
    if (used + displayWidth(ch) > max) break;
    out += ch;
    used += displayWidth(ch);
  }
  return `${out}…`;
}

// What tells apart sessions sharing a worktree on a card: the console's task title, else the stripped first instruction, else the start of the last reply.
export function sessionCaption(session, first) {
  if (session.task) return clipChars(session.task, TASK_MAX);
  const bare = stripPrompt(first);
  if (bare) return clipColumns(bare, CARD_FIRST_MAX);
  const last = (session.agent?.lastAssistantMessage ?? "").trim();
  return last ? promptHead(last, 20) : null;
}

const REPO_LEAD_MIN = 3;

// `<repo 名稱開頭> <問題>`: a session tag wins; otherwise the word must be the start of exactly one repo name (a full name always counts).
export function repoLead(word, repos, rows = []) {
  const w = String(word ?? "").trim();
  if (matchSessions(rows, w).length > 0) return { match: "session" };
  const lower = w.toLowerCase();
  const exact = repos.filter((r) => r.name.toLowerCase() === lower);
  if (exact.length === 1) return { match: "one", repo: exact[0] };
  if (Array.from(w).length < REPO_LEAD_MIN || !/^[\w.-]+$/.test(w)) return { match: "none" };
  const hits = repos.filter((r) => r.name.toLowerCase().startsWith(lower));
  if (hits.length === 1) return { match: "one", repo: hits[0] };
  return hits.length > 1 ? { match: "many", repos: hits } : { match: "none" };
}

const LAUNCHED = /Async agent launched[\s\S]*?agentId: ([\w-]+)|Workflow launched in background\. Task ID: ([\w-]+)/;

function pendingTasks(entries) {
  const open = new Set();
  for (const entry of entries) {
    if (entry.type !== "user") continue;
    for (const text of userTexts(entry)) {
      for (const id of open) {
        if (text.includes(`<task-id>${id}</task-id>`) || text.includes(`"task_id":"${id}"`)) open.delete(id);
      }
      const hit = text.match(LAUNCHED);
      if (hit) open.add(hit[1] ?? hit[2]);
    }
  }
  return open.size;
}

const PROMPT_MAX = 200;

// Transcripts store a slash command as <command-name>/x</command-name><command-args>y</command-args>; Orca keeps the typed `/x y`.
export function typedPrompt(text) {
  const name = text.match(/<command-name>([^<]*)<\/command-name>/);
  if (!name) return text;
  return `${name[1]} ${text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? ""}`.trim();
}

// Orca clips `prompt` at 200 chars, so a full-length prompt only has to be a prefix of the instruction.
function samePrompt(instruction, want) {
  if (instruction === null) return false;
  const have = squash(typedPrompt(instruction));
  const need = squash(typedPrompt(want));
  return have === need || (Array.from(want).length >= PROMPT_MAX && have.startsWith(need));
}

// Unknown counts as running: no registered transcript, no prompt, no transcript whose last instruction is the prompt, or unreadable.
// Several matches settle only when none of them has background work left.
function subagentsRunning(worktreePath, prompt, handle) {
  try {
    const registered = transcriptFor(handle);
    if (registered && fs.existsSync(registered)) return pendingTasks(readEntries(registered)) > 0;
    const want = (prompt || "").trim();
    if (!want) return true;
    const matches = recentTranscripts(worktreePath).map(readEntries).filter((e) => samePrompt(lastInstruction(e), want));
    return matches.length === 0 || matches.some((e) => pendingTasks(e) > 0);
  } catch {
    return true;
  }
}

// Orca reports `working` while only background work runs after the main turn ended; trust mainAgent then.
export function sessionStatus(agent, worktreePath, handle = null, now = Date.now()) {
  const settled =
    agent?.state === "working" &&
    agent.workingMode === "monitoring" &&
    agent.mainAgent?.state === "done" &&
    !subagentsRunning(worktreePath, agent.prompt, handle);
  const a = settled ? { ...agent, state: "done" } : agent;
  if (a?.state === "done" && !agent.herdr && turnRunning(sessionTranscript(handle, worktreePath, agent.prompt)) === true) return { kind: "busy", text: agent.prompt ?? "" };
  const since = settled ? agent.mainAgent.stateStartedAt : agent?.stateStartedAt;
  if (a?.state === "done" && goalRunning(a, worktreePath, handle, now - (typeof since === "number" ? since : -Infinity))) {
    return { kind: "busy", text: agent.prompt ?? "" };
  }
  return withApiError(withMenu(agentStatus(a), a, worktreePath), a, handle);
}

const TRANSCRIPT_TAIL_BYTES = 256 * 1024;
const LOG_REUSE_MS = 2000;
let logged = null;

// Every stopped session asks which transcript its tab runs; one read of the log serves a whole poll.
function loggedTranscript(handle) {
  if (!logged || Date.now() - logged.at > LOG_REUSE_MS) logged = { at: Date.now(), events: readEvents() };
  return transcriptFor(handle, logged.events);
}

// A turn the API refused leaves Orca an empty last message or an earlier failed tool's output; the transcript holds the error itself.
function withApiError(status, agent, handle) {
  if (agent?.state !== "done" || !handle) return status;
  const error = lastApiError(loggedTranscript(handle));
  return error ? { kind: "done", text: `⚠️ ${error}` } : status;
}

function lastApiError(file) {
  if (!file) return null;
  try {
    const fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= (start > 0 ? 1 : 0); i--) {
      let e;
      try {
        e = JSON.parse(lines[i]);
      } catch {
        continue;
      }
      if (e.type !== "assistant" || e.isSidechain) continue;
      if (!e.isApiErrorMessage) return null;
      const content = e.message?.content;
      const text = typeof content === "string" ? content : (content ?? []).filter((p) => p.type === "text").map((p) => p.text).join("\n");
      return text.trim() || "API Error";
    }
  } catch {}
  return null;
}

const GOAL_GRACE_MS = 60 * 1000;
const GOAL_MAX_MS = 5 * 60 * 1000;
const GOAL_FOOTER = /^\s{10,}\S{0,2}\s*\/goal active\b/;
const GOAL_FOOTER_LINES = 10;

// A stop between /goal judge rounds counts as running: transcript and footer both must say /goal is on, either
// alone decides when the other is unreadable, neither readable holds the stop 60s; a stop past 5 minutes never.
function goalRunning(agent, worktreePath, handle, elapsed) {
  if (elapsed >= GOAL_MAX_MS) return false;
  const file = agent.transcript && fs.existsSync(agent.transcript) ? agent.transcript : goalTranscript(handle, worktreePath, agent.prompt);
  const logged = file ? goalInTranscript(file) : null;
  if (logged === false) return false;
  const shown = goalOnScreen(handle);
  if (shown !== null) return shown;
  return logged === true || elapsed < GOAL_GRACE_MS;
}

export function sessionTranscript(handle, worktreePath, prompt) {
  return goalTranscript(handle, worktreePath, prompt);
}

function goalTranscript(handle, worktreePath, prompt) {
  const logged = transcriptFor(handle);
  if (logged && fs.existsSync(logged)) return logged;
  const want = (prompt || "").trim();
  if (!want) return null;
  try {
    const hits = recentTranscripts(worktreePath).filter((f) => samePrompt(lastInstruction(readEntries(f)), want));
    return hits.length === 1 ? hits[0] : null;
  } catch {
    return null;
  }
}

// Whether the session read prompt.md (Read or Bash) after the instruction that starts with `expect`.
export function promptReadAfter(file, expect) {
  let entries;
  try {
    entries = readEntries(file);
  } catch {
    return false;
  }
  const start = entries.findIndex((e) => instructionText(e)?.startsWith(expect));
  if (start < 0) return false;
  return entries.slice(start + 1).some((e) => {
    const content = e.type === "assistant" ? e.message?.content : null;
    if (!Array.isArray(content)) return false;
    return content.some((part) => {
      if (part.type !== "tool_use") return false;
      const target = part.name === "Read" ? part.input?.file_path : part.name === "Bash" ? part.input?.command : null;
      return typeof target === "string" && /prompt\.md/.test(target);
    });
  });
}

// true while the last goal_status is unmet, false without one, null when unreadable.
export function goalInTranscript(file) {
  let lines;
  try {
    lines = fs.readFileSync(file, "utf8").split("\n");
  } catch {
    return null;
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"goal_status"')) continue;
    try {
      const e = JSON.parse(lines[i]);
      if (e.type === "attachment" && e.attachment?.type === "goal_status") return e.attachment.met === false;
    } catch {}
  }
  return false;
}

const TURN_ENDS = "turn-ends";
const INTERRUPTED = /^\[Request interrupted by user/;
const LOCAL_COMMAND = /^<(command-name|command-message|local-command-)/;

// When the Stop hook last saw this session's turn end; null without a record.
export function turnEndAt(sessionId) {
  try {
    const at = JSON.parse(fs.readFileSync(path.join(consoleHome(), TURN_ENDS, `${sessionId}.json`), "utf8")).at;
    return typeof at === "number" ? at : null;
  } catch {
    return null;
  }
}

const entryText = (e) => {
  const content = e.message?.content;
  return (typeof content === "string" ? content : Array.isArray(content) ? content.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n") : "").trim();
};

// What a model turn writes: replies, tool results and prompts, not a local command (/model), a hook's meta note,
// or what lands after the turn without starting one (a transcript-only notification, an idle compaction summary).
export function turnEntry(e) {
  if (e.isSidechain || e.isMeta || e.queueTranscriptOnly || e.isCompactSummary || (e.type !== "user" && e.type !== "assistant")) return null;
  const at = Date.parse(e.timestamp ?? "");
  const time = Number.isNaN(at) ? null : at;
  if (e.type === "assistant") return { at: time, stopped: !!e.isApiErrorMessage };
  const text = entryText(e);
  if (LOCAL_COMMAND.test(text)) return null;
  return { at: time, stopped: INTERRUPTED.test(text) };
}

// Over once the Stop hook wrote its end after the last entry, or the turn was interrupted or failed (no Stop then); null without a record.
export function turnOver(last, end) {
  if (end === null) return null;
  if (!last || last.stopped || last.at === null) return true;
  return end >= last.at;
}

function lastTurnEntry(file) {
  try {
    const fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TRANSCRIPT_TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    fs.closeSync(fd);
    const lines = buf.toString("utf8").split("\n");
    for (let i = lines.length - 1; i >= (start > 0 ? 1 : 0); i--) {
      try {
        const hit = turnEntry(JSON.parse(lines[i]));
        if (hit) return hit;
      } catch {}
    }
  } catch {}
  return null;
}

// Orca says done: still running while the transcript holds entries past the Stop hook's last turn end; null without a record.
function turnRunning(file) {
  if (!file) return null;
  const over = turnOver(lastTurnEntry(file), turnEndAt(path.basename(file, ".jsonl")));
  return over === null ? null : !over;
}

export function goalOnScreen(handle) {
  const manager = maybeTerminals();
  if (!handle || !manager) return null;
  const res = manager.readScreen(handle);
  const tail = res.ok ? res.terminal?.tail : null;
  return Array.isArray(tail) ? tail.slice(-GOAL_FOOTER_LINES).some((l) => GOAL_FOOTER.test(l)) : null;
}

function withMenu(status, agent, worktreePath) {
  if (status.kind !== "waiting" || status.menu || agent?.toolName !== MENU_TOOL || agent?.state === "done") return status;
  const hit = menuFromTranscript(worktreePath, agent.prompt);
  return { ...status, menu: hit?.questions ?? null, ...(hit?.lead ? { lead: hit.lead } : {}) };
}

export function pickUrgent(statuses) {
  if (statuses.length === 0) return { kind: "idle", text: "" };
  return [...statuses].sort((a, b) => URGENCY.indexOf(a.kind) - URGENCY.indexOf(b.kind))[0];
}

export function needsYou(kind) {
  return NEEDS_YOU.has(kind);
}

function linkedIssueId(value) {
  if (!value) return null;
  if (typeof value === "string") return value.toUpperCase();
  return (value.identifier || value.id || null)?.toUpperCase() ?? null;
}

const KEY_NUM = /(?:^|[^a-z0-9])([a-z][a-z0-9]{0,9})-(\d+)(?!\d|[-.]\d)/gi;

// Ticket keys: from linked Linear issues, plus branch prefixes seen with at least two distinct numbers.
export function ticketKeys(linkedIds, branches) {
  const keys = new Set(linkedIds.filter(Boolean).map((id) => id.split("-")[0].toUpperCase()));
  const numbers = new Map();
  for (const branch of branches) {
    for (const m of branch.matchAll(KEY_NUM)) {
      const key = m[1].toUpperCase();
      if (KEY_STOPWORDS.has(m[1].toLowerCase())) continue;
      if (!numbers.has(key)) numbers.set(key, new Set());
      numbers.get(key).add(m[2]);
    }
  }
  for (const [key, nums] of numbers) if (nums.size >= 2) keys.add(key);
  return keys;
}

export function ticketFromBranch(branch, keys) {
  for (const m of (branch || "").matchAll(KEY_NUM)) {
    const key = m[1].toUpperCase();
    if (keys.has(key)) return { ticket: `${key}-${m[2]}`, end: m.index + m[0].length };
  }
  return null;
}

function shortBranch(branch, keys) {
  const hit = ticketFromBranch(branch, keys);
  const rest = hit ? branch.slice(hit.end).replace(/^[-_/]+/, "") : "";
  return rest || branch;
}

// What a worktree is called until the console names it: the branch without its type prefix, cut to 8 columns with "…".
export function clipBranch(branch) {
  const rest = Array.from((branch || "").replace(/^[^/]+\//, ""));
  if (rest.length <= CLIP_BRANCH) return rest.join("");
  return `${rest.slice(0, CLIP_BRANCH).join("").replace(/[-_/.]+$/, "")}…`;
}

export function mainCheckout(p) {
  const common = git(p, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  return common.ok ? realpath(path.dirname(common.out)) : realpath(p);
}

export function gitWorktrees(repo) {
  const res = git(repo, ["worktree", "list", "--porcelain"]);
  if (!res.ok) return [];
  const rows = [];
  let cur = null;
  for (const line of res.out.split("\n")) {
    if (line.startsWith("worktree ")) {
      cur = { path: realpath(line.slice(9)), branch: "", isMain: rows.length === 0 };
      rows.push(cur);
    } else if (line.startsWith("branch ") && cur) cur.branch = stripRef(line.slice(7));
  }
  return rows;
}

export function selfInfo(terminals, handle = maybeTerminals()?.selfHandle() ?? null) {
  const t = handle ? terminals.find((x) => x.handle === handle) : null;
  return {
    handle: handle || null,
    paneKey: t ? `${t.tabId}:${t.leafId}` : null,
    worktreePath: t?.worktreePath ? realpath(t.worktreePath) : null,
  };
}

export function repoBase(p, baseRef) {
  const candidates = [];
  if (baseRef) candidates.push(baseRef, `origin/${baseRef}`);
  const head = git(p, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  if (head.ok) candidates.push(head.out);
  for (const c of candidates) if (git(p, ["rev-parse", "--verify", "--quiet", `${c}^{commit}`]).ok) return c;
  return null;
}

export function gitFacts(p, baseRef) {
  const unpushedOut = git(p, ["rev-list", "HEAD", "--not", "--remotes"]).out;
  const unpushed = unpushedOut ? unpushedOut.split("\n").length : 0;
  const base = repoBase(p, baseRef);
  const ahead = base ? Number(git(p, ["rev-list", "--count", `${base}..HEAD`]).out || 0) : unpushed;
  return { unpushed, ahead, base };
}

export function runFolder(p, branch) {
  return path.join(p, PLAN_DIR, (branch || "").replace(/\//g, "-"));
}

// Where the v2/v3 dev-flow keeps a branch's run folder outside the repo.
export function homeRunFolder(repo, branch) {
  const home = process.env.SARA_DEV_FLOW_HOME || path.join(os.homedir(), ".sara-dev-flow");
  return path.join(home, repo, (branch || "").replace(/\//g, "-"));
}

function frontmatter(file) {
  let text;
  try {
    text = fs.readFileSync(file, "utf8").replace(/\r\n?/g, "\n");
  } catch {
    return null;
  }
  const m = text.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  return m ? m[1] : "";
}

// Git facts for the stage column; files under docs/dev-flow/ are planning, not code.
// `repo` is the main checkout's folder name, the same one dev-flow files its run folders under.
export function stageFacts(p, baseRef, branch, repo = path.basename(mainCheckout(p))) {
  const lines = (args) => git(p, args).out.split("\n").filter(Boolean).length;
  const base = repoBase(p, baseRef);
  const folders = branch ? [runFolder(p, branch), homeRunFolder(repo, branch)].filter((f) => fs.existsSync(f)) : [];
  const approved = folders.some((f) => /^status:\s*["']?approved["']?\s*$/m.test(frontmatter(path.join(f, "plan.md")) ?? ""));
  const unpushed = lines(["rev-list", "HEAD", "--not", "--remotes", "--", ...NOT_PLAN]);
  return {
    dirty: lines(["status", "--porcelain", "--untracked-files=all", "--", ...NOT_PLAN]) > 0,
    unpushed,
    ahead: base ? lines(["rev-list", `${base}..HEAD`, "--", ...NOT_PLAN]) : unpushed,
    hasBase: !!base,
    upstream: git(p, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).ok,
    runFolder: folders.length > 0,
    planApproved: approved,
  };
}

// The goal file's 「實作方案」 line once a flow has taken over: null without a goal file.
export function goalPlan(main, id) {
  if (!main || !id) return null;
  let text;
  try {
    text = fs.readFileSync(path.join(main, ".goals", `${id.toLowerCase()}.md`), "utf8");
  } catch {
    return null;
  }
  const line = text.split(/\r?\n/).find((l) => l.includes("實作方案")) ?? "";
  return { handedOff: /直接實作|-spec\.md/.test(line) };
}

export function deriveStage(input) {
  return stageWithSource(input).stage;
}

// deriveStage plus the fact that decided it, for `console.mjs stage`.
export function stageWithSource({ facts, goal = null, comment = "" }) {
  const at = (stage, source) => ({ stage, source });
  if (facts.dirty) return at(STAGE.implementing, "dirty");
  const pushed = facts.hasBase === false ? facts.upstream && facts.unpushed === 0 : facts.ahead > 0 && facts.unpushed === 0;
  if (pushed) return at(STAGE.pushed, "pushed");
  if (facts.ahead > 0) return at(STAGE.implementing, "ahead");
  if (facts.planApproved) return at(STAGE.implementing, "dev-flow-plan");
  if (goal?.handedOff) return at(STAGE.implementing, "goal-file");
  if (facts.runFolder) return at(STAGE.planning, "dev-flow-plan");
  if (goal) return at(STAGE.planning, "goal-file");
  if (/define-goal|interview/i.test(comment || "")) return at(STAGE.planning, "interview-comment");
  return at(STAGE.idle, "none");
}

function linearTitle(id) {
  return maybeTerminals()?.linearIssue(id)?.title ?? null;
}

// Every worktree of every repo the terminal manager knows (plus git-only worktrees of the launch repo), with sessions
// and ticket ids. Throws when the manager is unreachable, or when the console runs in neither Orca nor herdr.
export function collect(repoArg = null, { withStage = true, withTitles = false, register = false } = {}) {
  const manager = terminals();
  const launch = repoArg ? mainCheckout(realpath(repoArg)) : null;
  const snap = manager.snapshot();
  const repos = snap.repos.map((r) => ({ id: r.id, name: r.displayName || path.basename(r.path), main: realpath(r.path) }));
  const terminalRows = snap.terminals.map((t) => ({ ...t, realPath: t.worktreePath ? realpath(t.worktreePath) : null }));
  const self = selfInfo(terminalRows, manager.selfHandle());
  const handoff = handoffHidden(handoffEvents());
  const hidden = new Set([self.handle, ...consoleHandles(terminalRows, self, register), ...handoff.handles].filter(Boolean));
  const hiddenPanes = new Set([...terminalRows.filter((t) => hidden.has(t.handle)).map((t) => `${t.tabId}:${t.leafId}`), ...handoff.panes]);
  const claude = terminalRows.filter((t) => (t.agentIdentity === "claude" || t.agentIdentity === "omp") && !hidden.has(t.handle));

  const orcaByPath = new Map(snap.worktrees.map((w) => [realpath(w.path), w]));
  const psByPath = new Map(snap.ps.map((w) => [realpath(w.path), w]));
  const launchRepo = launch ? repos.find((r) => r.main === launch) ?? null : null;
  const byPath = new Map();
  if (launch) {
    for (const g of gitWorktrees(launch)) byPath.set(g.path, { path: g.path, branch: g.branch, isMain: g.isMain, repoId: launchRepo?.id ?? null });
  }
  for (const [p, w] of [...orcaByPath, ...psByPath]) {
    if (!byPath.has(p)) byPath.set(p, { path: p, branch: stripRef(w.branch), isMain: !!w.isMainWorktree, repoId: w.repoId ?? null });
  }

  const rows = [];
  for (const row of byPath.values()) {
    if (!fs.existsSync(row.path)) continue;
    const o = orcaByPath.get(row.path);
    const p = psByPath.get(row.path);
    const info = repos.find((r) => r.id === row.repoId) ?? (launch && row.repoId === null ? { name: path.basename(launch), main: launch } : null);
    const agents = (p?.agents ?? []).filter((a) => !hiddenPanes.has(a.paneKey));
    const here = claude.filter((t) => t.realPath === row.path);
    const sessions = buildSessions(agents, here, row.path);
    const statuses = agents.map((a) => ({ ...sessions.find((s) => s.paneKey === a.paneKey).status, agent: a }));
    rows.push({
      ...row,
      repo: info?.name ?? p?.repo ?? path.basename(row.path),
      main: info?.main ?? null,
      linkedId: linkedIssueId(o?.linkedLinearIssue ?? p?.linkedLinearIssue),
      unmanaged: !o && !p,
      displayName: o?.displayName ?? p?.displayName ?? row.branch,
      baseRef: o?.baseRef ?? null,
      comment: o?.comment ?? p?.comment ?? "",
      agents,
      statuses,
      status: o || p ? pickUrgent(statuses) : { kind: "idle", text: "" },
      handles: here.map((t) => ({ handle: t.handle, paneKey: `${t.tabId}:${t.leafId}` })),
      sessions,
    });
  }
  const order = (r) => {
    const i = repos.findIndex((x) => x.id === r.repoId);
    return i < 0 ? repos.length : i;
  };
  rows.sort((a, b) => order(a) - order(b));

  const mains = [...new Set(rows.filter((r) => r.sessions.length > 0).map((r) => r.main ?? mainCheckout(r.path)))];
  const recent = mains.flatMap((m) => {
    const res = git(m, ["for-each-ref", "--sort=-committerdate", "--count=50", "--format=%(refname:short)", "refs/heads"]);
    return res.ok ? res.out.split("\n") : [];
  });
  const linked = [...orcaByPath.values(), ...psByPath.values()].map((w) => linkedIssueId(w.linkedLinearIssue));
  const keys = ticketKeys(linked, [...rows.filter((r) => !r.unmanaged).map((r) => r.branch), ...recent]);
  for (const r of rows) r.ticket = r.linkedId ?? ticketFromBranch(r.branch, keys)?.ticket ?? null;
  applyArchive(rows, manager.name);
  applyKeepalive(rows);
  applyHandoff(rows);
  applyDisposable(rows);

  const data = { repo: launch, main: launch, launchRepo: launchRepo?.name ?? (launch ? path.basename(launch) : null), repos, rows, self, keys, terminals: terminalRows };
  decorate(data, { withStage, withTitles });
  manager.audit(rows);
  manager.publish?.(data, { register });
  if (register) writeManaged(managedState(data, [...hidden]));
  return data;
}

// Worktrees, repos and tabs the console manages, for the logging hooks and scripts that only know a path or handle.
function managedState(data, consoles) {
  const rows = data.rows.filter((r) => !r.unmanaged);
  return {
    script: fileURLToPath(new URL("./console.mjs", import.meta.url)),
    consoles,
    repos: data.repos.map((r) => ({ name: r.name, main: r.main })),
    worktrees: rows.map((r) => ({ path: r.path, repo: r.repo, ticket: r.label, main: !!r.isMain })),
    handles: Object.fromEntries(
      rows.flatMap((r) => r.sessions.filter((s) => s.handle).map((s) => [s.handle, { repo: r.repo, ticket: sessionTag(r, s), paneKey: s.paneKey, path: r.path }])),
    ),
  };
}

// The same label in several repos: a ticket gets the repo's short form after it (`PROJ-1-fe`), anything else a `<repo>/`
// prefix; board rows count against board rows, the rest against everything. Names and console nicknames are unique across repos.
export function decorate(data, { withStage = true, withTitles = false } = {}) {
  const { rows, keys } = data;
  const names = readNames();
  const counts = new Map();
  const dupKey = (r) => `${r.repo}\u0000${r.ticket}`;
  for (const r of rows) if (r.ticket && !r.unmanaged) counts.set(dupKey(r), (counts.get(dupKey(r)) ?? 0) + 1);
  for (const r of rows) {
    const saved = names[r.path]?.branch === r.branch ? names[r.path] : null;
    r.given = saved?.name ?? null;
    r.nickname = !r.given && !r.ticket && r.displayName !== r.branch && NICKNAME.test(r.displayName ?? "") ? r.displayName : null;
    r.shared = !!r.ticket && counts.get(dupKey(r)) > 1;
    r.alias = !r.given && !r.isMain && !r.nickname && (!r.ticket || r.shared) && saved?.nickname ? saved.nickname : null;
    const clip = !r.isMain && r.sessions.length > 0;
    r.id = r.given ?? r.ticket ?? r.nickname ?? r.alias ?? (clip ? clipBranch(r.branch) : r.branch);
    r.base = r.shared && !r.given ? `${r.ticket}(${r.alias ?? (clip ? clipBranch : (b) => b)(shortBranch(r.branch, keys))})` : r.id;
  }
  const prefixed = (r) => !r.alias && !r.given;
  const reposBy = (list) => {
    const map = new Map();
    for (const r of list.filter(prefixed)) map.set(r.base.toUpperCase(), (map.get(r.base.toUpperCase()) ?? new Set()).add(r.repo));
    return map;
  };
  const shown = reposBy(rows.filter((r) => r.sessions.length > 0));
  const all = reposBy(rows);
  const suffixes = new Map();
  const suffix = (repos, repo) => {
    const key = [...repos].sort().join("\u0000");
    if (!suffixes.has(key)) suffixes.set(key, repoSuffixes([...repos].sort()));
    return suffixes.get(key).get(repo);
  };
  for (const r of rows) {
    const repos = prefixed(r) ? (r.sessions.length > 0 ? shown : all).get(r.base.toUpperCase()) : null;
    r.label = !(repos?.size > 1) ? r.base : r.ticket ? `${r.base}-${suffix(repos, r.repo)}` : `${r.repo}/${r.base}`;
    if (r.sessions.length === 0) continue;
    if (withStage && !r.stage) r.stage = stageOf(r);
    if (withTitles) fillTitle(r, keys);
  }
  return data;
}

// Worktrees on the board still waiting for the console to give them a nickname.
export function unnamedRows(rows) {
  return rows.filter((r) => r.sessions.length > 0 && !r.unmanaged && !r.isMain && !r.given && !r.nickname && !r.alias && (!r.ticket || r.shared));
}

export function nameLines(rows) {
  const list = unnamedRows(rows);
  if (list.length === 0) return [];
  return [`待取暱稱：${list.map((r) => `${r.branch}（${r.repo}）`).join("、")}`];
}

export function fillTitle(r, keys) {
  if (r.title) return;
  const title = r.linkedId ? linearTitle(r.linkedId) : null;
  const fallback = r.displayName && r.displayName !== r.branch && !r.nickname ? r.displayName : shortBranch(r.branch, keys);
  r.title = title ?? (fallback === r.id ? "—" : fallback);
}

function buildSessions(agents, terminals, worktreePath) {
  const byPane = new Map();
  for (const a of agents) byPane.set(a.paneKey, { paneKey: a.paneKey, agent: a, handle: null, createdAt: null });
  for (const t of terminals) {
    const paneKey = `${t.tabId}:${t.leafId}`;
    const s = byPane.get(paneKey) ?? { paneKey, agent: null, handle: null, createdAt: null };
    s.handle = t.handle;
    s.createdAt = t.createdAt ?? null;
    byPane.set(paneKey, s);
  }
  const order = (s) => (typeof s.createdAt === "number" ? s.createdAt : Number.POSITIVE_INFINITY);
  const sessions = [...byPane.values()].sort((x, y) => order(x) - order(y) || (x.paneKey < y.paneKey ? -1 : x.paneKey > y.paneKey ? 1 : 0));
  sessions.forEach((s, i) => {
    s.n = sessions.length >= 2 ? i + 1 : null;
    s.status = s.agent ? sessionStatus(s.agent, worktreePath, s.handle) : { kind: "idle", text: "" };
  });
  return sessions;
}

export function sessionTag(row, session) {
  return session?.n ? `${row.label}#${session.n}` : row.label;
}

export function promptHead(prompt, max = 20) {
  const chars = Array.from((prompt || "").replace(/\s+/g, " ").trim());
  if (chars.length === 0) return "（無）";
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

// Empty prompt (e.g. a resumed session) falls back to what the session last said.
export function sessionHint(agent, max = 20) {
  if ((agent?.prompt || "").trim()) return promptHead(agent.prompt, max);
  const last = paragraphs(agent?.lastAssistantMessage).at(-1);
  return last ? `說：${promptHead(last.join(" "), max)}` : "（無）";
}

export function stageOf(row) {
  const goal = goalPlan(row.main ?? mainCheckout(row.path), row.ticket ?? row.nickname);
  const repo = row.main ? path.basename(row.main) : undefined;
  return deriveStage({ facts: stageFacts(row.path, row.baseRef, row.branch, repo), goal, comment: row.comment });
}

export function snapshot(rows) {
  const snap = new Map();
  for (const r of rows) for (const s of r.sessions) if (s.agent) snap.set(s.paneKey, s.status.kind);
  return snap;
}

export function formatBaseline(snap) {
  return [...snap].map(([k, v]) => `${k}=${v}`).join(",");
}

export function parseBaseline(text) {
  const snap = new Map();
  for (const part of (text || "").split(",")) {
    const i = part.lastIndexOf("=");
    if (i > 0) snap.set(part.slice(0, i), part.slice(i + 1));
  }
  return snap;
}

const TITLE = { waiting: "等你回應", menu: "等你選擇", permission: "等你授權", done: "回覆完畢", anomaly: "session 異常，需手動排程" };
const RECOMMENDED = /recommended|建議|推薦/i;

export const isRecommended = (o) => RECOMMENDED.test(`${o.label} ${o.description ?? ""}`);

function cell(text) {
  return String(text ?? "").replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|");
}

// A quote box around the text, with each markdown table left outside it so it is still drawn as a table.
function quote(text) {
  const lines = String(text || "").split("\n");
  const out = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) fenced = !fenced;
    if (!fenced && isTableRow(l) && TABLE_RULE.test(lines[i + 1] ?? "")) {
      let end = i + 2;
      while (end < lines.length && isTableRow(lines[end])) end++;
      while (out.at(-1) === ">") out.pop();
      if (out.length > 0 && out.at(-1) !== "") out.push("");
      out.push(...lines.slice(i, end).map((r) => r.trim()), "");
      i = end - 1;
      while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
      continue;
    }
    out.push(l.trim() ? `> ${l}` : ">");
  }
  while (out.at(-1) === "") out.pop();
  return out;
}

// One table row per claude session; worktrees without a session stay off the board.
function boardRows(rows) {
  const keepalive = readKeepalive();
  return rows.flatMap((row) =>
    row.sessions.map((session) => ({
      repo: row.repo,
      tag: sessionTag(row, session),
      title: row.title ?? "—",
      stage: row.stage ?? "—",
      kind: session.status.kind,
      archived: !!session.archived,
      state: turnLabel(row, { ...session, status: judgedStatus(session, keepalive) }, { board: true }),
      activity: lastActivity(session.status),
    })),
  );
}

// A ticket still being aligned in the console conversation, shown as the last row of its repo's table.
export function aligningRow(ticket, title, repo) {
  return { repo, tag: ticket, title: title || "—", stage: STAGE.idle, kind: "waiting", state: `💬 ${YOUR_TURN}`, activity: "等你確認開工" };
}

// The prompt the console reads when it loads: your own copy in the console home wins over the one shipped here.
export function promptFile() {
  const custom = path.join(consoleHome(), "prompt.md");
  const found = fs.existsSync(custom);
  const file = found ? custom : fileURLToPath(new URL("../references/prompt.md", import.meta.url));
  return { file, custom: found, interview: /^## 需求訪談\s*$/m.test(fs.readFileSync(file, "utf8")) };
}

// Splits the columns left after state/tag/stage between summary and last activity, so every row fits `width`.
function fitBoard(cells, width) {
  const widest = (i) => Math.max(displayWidth(BOARD_HEAD[i]), ...cells.map((c) => displayWidth(c[i])));
  const frame = 3 * BOARD_HEAD.length + 1;
  const room = width - frame - widest(0) - widest(1) - widest(3);
  const need = [widest(2), widest(4)];
  let [title, activity] = need;
  if (title + activity > room) {
    const half = Math.floor(room / 2);
    title = need[0] <= half ? need[0] : need[1] <= room - half ? room - need[1] : half;
    activity = room - title;
  }
  title = Math.max(title, MIN_CLIP);
  activity = Math.max(activity, MIN_CLIP);
  return cells.map((c) => [c[0], c[1], clipWidth(c[2], title), c[3], clipWidth(c[4], activity)]);
}

// One table per repo, each under a line with the repo name; idle and archived sessions only count in one line below the whole board.
export function boardLines(rows, extra = [], width = BOARD_WIDTH) {
  const list = [...boardRows(rows), ...extra];
  if (list.length === 0) return ["目前沒有 claude session"];
  const out = [];
  for (const repo of new Set(list.map((r) => r.repo))) {
    const shown = list.filter((r) => r.repo === repo && r.kind !== "idle" && !r.archived);
    if (out.length > 0) out.push("");
    out.push(`**${repo}**`, "");
    if (shown.length === 0) {
      out.push("全部閒置／封存");
      continue;
    }
    const cells = fitBoard(shown.map((r) => [r.state, r.tag, r.title, r.stage, r.activity].map(cell)), width);
    out.push(`| ${BOARD_HEAD.join(" | ")} |`, "| --- | --- | --- | --- | --- |", ...cells.map((c) => `| ${c.join(" | ")} |`));
  }
  const tally = hiddenTally(list);
  return tally ? [...out, "", tally] : out;
}

// `封存 N 個、閒置 M 個` across every repo; a zero part is left out, and nothing at all when both are zero.
export function hiddenTally(list) {
  const archived = list.filter((r) => r.archived).length;
  const idle = list.filter((r) => !r.archived && r.kind === "idle").length;
  return [archived ? `封存 ${archived} 個` : "", idle ? `閒置 ${idle} 個` : ""].filter(Boolean).join("、");
}

// After replies land in `exclude`: the reply list while any question or permission still waits, else the full board.
export function afterSendLines(rows, exclude, extra = []) {
  const items = pendingItems(rows, exclude);
  if (items.some((x) => x.session.status.kind !== "done")) return pendingLines(items);
  return boardLines(rows, extra);
}

const PENDING_HEAD = ["狀態", "代號", "問題", "選項", "建議"];
const RECOMMENDED_MARK = /\s*[(（]\s*(recommended|建議|推薦)\s*[)）]/gi;
const OPTION_MARK = /\s*[(（]\s*(?:recommended|我的建議|建議|推薦)\s*[)）]/i;
const MARK_NEXT = "(?=\\s*[(（]\\s*(?:[Rr]ecommended|我的建議|建議|推薦)\\s*[)）])";
const OPTION_HEAD = new RegExp(
  `^\\s*(?:[-*+]\\s+)?(?:\\*\\*\\s*(?:([A-Za-z])(?:\\s*[.)）:：、]\\s*|\\s*(\\*\\*)|${MARK_NEXT})|(\\d{1,2})(?:\\s*[.)）:：、]\\s*|\\s*(\\*\\*)|${MARK_NEXT}|\\s+))|([A-Za-z]|\\d{1,2})(?:\\s*[.)）:：、]\\s*|${MARK_NEXT}))`,
);
const OPTION_STOP = /[，：。—（,:(]/;
const OPTION_MAX = 16;
const SUGGEST = /(?:我建議|建議是|建議答案|建議(?=選|[:：])|推薦)\s*(?:選擇|選|用)?\s*[:：]?\s*\**\s*([^。！!\n*]+)/;
const NEXT_STEP = /下一步建議\s*(?:是)?\s*[:：]?\s*\**\s*([^。！!\n*]+)/;
// `B`, `a`, `2` or a combination like `A＋C`, ending the suggestion or followed by punctuation.
const REC_CODE = /^([A-Za-z]|\d{1,2})(?:\s*[＋+、和]\s*(?:[A-Za-z]|\d{1,2}))*(?=$|[\s，。,.：:；;！!）)]*$|[，。,.：:；;！!）)])/;
const TOPIC = /^\s*\**\s*第\s*[一二三四五六七八九十\d]+\s*題/;
const TOPIC_NUM = /第\s*([一二三四五六七八九十\d]+)\s*題/;
const PICK = /選哪|哪一(?:個|種|項)|哪個|哪幾(?:個|項)|你要哪|選\s*\**\s*[A-Za-z\d]{1,2}\s*\**\s*還是|要選\s*\**\s*[A-Za-z\d]{1,2}(?![A-Za-z\d])/;
const LETTERS = "abcdefghijklmnopqrstuvwxyz";
const SHEET_ITEM = /^(?:\*\*)?\d{1,2}(?:\*\*)?[.)、]\s/;
const SHEET_OPEN = /^\s*(?:\*\*)?\s*待決定\s*\d{1,2}\s*[：:]/;
const SHEET_SETTLED = /^\s*(?:\*\*)?\s*已決定\s*(?:\*\*)?\s*$/;

// 需求訪談's batch sheet: the last「第 N 題」names 批改單. When it is split into 已決定 and 待決定 only the「待決定 N：」lines need an answer; an older sheet lists every question as 1. 2. 3.
export function batchSheet(text) {
  const prose = proseLines(text);
  const at = prose.findLastIndex((l) => TOPIC.test(l));
  if (at < 0 || !prose[at].includes("批改單")) return null;
  const rest = prose.slice(at + 1);
  const open = rest.filter((l) => SHEET_OPEN.test(l));
  const split = open.length > 0 || rest.some((l) => SHEET_SETTLED.test(l));
  const items = split ? open : rest.filter((l) => SHEET_ITEM.test(l));
  const red = items.filter((l) => l.includes("🔴")).length;
  const label = split ? "批改單 待決定" : "批改單";
  return { title: prose[at].trim(), count: items.length, red, summary: `${label} ${items.length} 題（🔴 ${red} 題要你看）` };
}

// The line a board cell, the band and a stop record show for a text question: a batch sheet's count, else the last line asking.
function askedLine(text) {
  return batchSheet(text)?.summary ?? askLines(text).at(-1);
}

// Options are shown as a, b, c everywhere; the digits are kept for switching questions on the focus band.
const letter = (i) => LETTERS[i] ?? String(i + 1);

function menuEntries(tag, questions) {
  const entries = questions.map((q, i) => {
    const options = q.options ?? [];
    const rec = options.findIndex((o) => isRecommended(o));
    const name = (o) => String(o.label ?? "").replace(RECOMMENDED_MARK, "").trim();
    return {
      code: questions.length > 1 ? `${tag}${String.fromCodePoint(0x2460 + i)}` : tag,
      question: q.question ?? "",
      options: [...options.map((o, j) => `${letter(j)} ${name(o)}`), "其他"].join("／"),
      suggest: rec >= 0 ? `${letter(rec)} ${name(options[rec])}` : "—",
    };
  });
  return { entries };
}

// Up to 8 CJK characters (16 columns); longer ends in「…」.
function clipOption(text) {
  if (displayWidth(text) <= OPTION_MAX) return text;
  let out = "";
  for (const ch of Array.from(text)) {
    if (displayWidth(out + ch) > OPTION_MAX) break;
    out += ch;
  }
  return `${out}…`;
}

// `- **A**：…`, `1. **粗體**，…`, `2. 文字，…` → { code, label, marked }: label is the bold part, else the text up to the first ，：。—（.
export function optionLine(line) {
  if (isTableRow(line)) return tableOption(line);
  const m = String(line).match(OPTION_HEAD);
  if (!m) return null;
  const code = m[1] ?? m[3] ?? m[5];
  if (/^[i-z]$/.test(code)) return null;
  const insideBold = /^\s*(?:[-*+]\s+)?\*\*/.test(line) && !(m[2] ?? m[4]);
  const rest = line.slice(m[0].length);
  const marked = OPTION_MARK.test(rest);
  const plain = rest.replace(OPTION_MARK, "");
  let label;
  if (insideBold && /^\s*\*\*/.test(plain)) label = plain.replace(/^\s*\*\*\s*/, "").split(OPTION_STOP)[0];
  else if (insideBold) label = plain.split("**")[0].replace(/^\s*[:：、.]+\s*/, "");
  else if (/^\s*[:：、.]*\s*\*\*/.test(plain)) label = plain.replace(/^\s*[:：、.]*\s*\*\*/, "").split("**")[0];
  else label = plain.replace(/^\s*[:：、.]+\s*/, "").split(OPTION_STOP)[0];
  return { code, label: label.replace(/\*\*/g, "").trim(), marked };
}

// `| **B** | 方案 | 說明 |`: a table row whose first cell is a code; its label is the next non-empty cell.
function tableOption(line) {
  const cells = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim());
  const code = cells[0].replace(/\*\*/g, "").replace(/[.)）:：、]$/, "").trim();
  if (!/^(?:[A-Za-z]|\d{1,2})$/.test(code) || /^[i-z]$/.test(code)) return null;
  const rest = cells.slice(1);
  const marked = rest.some((c) => OPTION_MARK.test(c));
  const label = (rest.find((c) => c.replace(OPTION_MARK, "").replace(/\*\*/g, "").trim()) ?? "").replace(OPTION_MARK, "").replace(/\*\*/g, "");
  return { code, label: label.split(OPTION_STOP)[0].trim(), marked };
}

const family = (code) => (/\d/.test(code) ? "digit" : /[a-z]/.test(code) ? "lower" : "upper");

// Every list of two or more option lines; blank and indented lines stay inside a list, a switch between numbers, capitals and small letters starts a new one.
function optionLists(prose) {
  const lists = [];
  let group = [];
  const flush = () => {
    const seen = new Set();
    const list = group.filter((o) => !seen.has(o.code) && seen.add(o.code));
    if (list.length >= 2) lists.push(list);
    group = [];
  };
  for (const line of prose) {
    const hit = optionLine(line);
    if (hit && group.length > 0 && family(hit.code) !== family(group[0].code)) flush();
    if (hit) group.push(hit);
    else if (line.trim() && !/^\s/.test(line)) flush();
  }
  flush();
  return lists;
}

// Two or more「第 N 題」, or two or more lettered option lists (a numbered background list is not a question).
export function asksSeveral(text) {
  const prose = proseLines(text);
  return prose.filter((l) => TOPIC.test(l)).length >= 2 || optionLists(prose).filter((g) => family(g[0].code) !== "digit").length >= 2;
}

// The option list of a text reply and which one the child suggested: { list, at, code, said, groups }, `at` -1 when none is listed.
// Several「第 N 題」each listing options (a batch sheet aside) make `groups`, one per question; `list` is then 全照建議 and 要改, or nothing when a question has no suggestion.
function textChoices(text) {
  const groups = batchSheet(text) ? [] : topicGroups(proseLines(text));
  if (groups.length < 2) return lastTopicChoices(text);
  if (groups.some((g) => g.at < 0)) return { list: [], at: -1, code: null, said: undefined, groups };
  const all = groups.map((g) => `${g.num} ${g.code}`).join("、");
  const [one, two] = groups;
  const other = one.list.find((o) => o.code !== one.code).code;
  const list = [
    { code: all, label: `全照建議（${all}）` },
    { code: null, label: `要改：逐題回，例如「${one.num} ${other}、${two.num} ${two.code}」` },
  ];
  return { list, at: 0, code: all, said: undefined, groups };
}

// Each「第 N 題」 up to the next one that lists options: { num, list, at, code }, num as the child wrote it; one with no suggestion still counts, with `at` -1.
function topicGroups(prose) {
  const starts = prose.flatMap((l, i) => (TOPIC.test(l) ? [i] : []));
  return starts
    .map((s, k) => {
      const part = prose.slice(s, starts[k + 1]);
      const picked = pickChoices(part);
      return { num: prose[s].match(TOPIC_NUM)[1], ...picked, list: picked.list.length > 0 ? picked.list : (optionLists(part).at(-1) ?? []) };
    })
    .filter((g) => g.list.length > 0);
}

// Only after the last「第 N 題」.
function lastTopicChoices(text) {
  let prose = proseLines(text);
  const topic = prose.findLastIndex((l) => TOPIC.test(l));
  if (topic >= 0) prose = prose.slice(topic);
  return pickChoices(prose);
}

// Only when the child asks to pick (選哪個…), names a listed code as its suggestion or marks an option（建議）; a list of reasons or a yes/no question gives no options.
function pickChoices(prose) {
  const said = prose.filter((l) => !/[?？]/.test(l) && !optionLine(l)).map((l) => l.match(SUGGEST)?.[1].trim()).filter(Boolean).at(-1);
  const rec = said?.match(REC_CODE);
  const lists = optionLists(prose);
  let list = [];
  const marked = lists.filter((g) => g.some((o) => o.marked)).at(-1);
  if (rec) list = lists.filter((g) => g.some((o) => o.code === rec[1])).at(-1) ?? [];
  else if (marked) list = marked;
  else if (prose.some((l) => /[?？]/.test(l) && PICK.test(l)) && new Set(lists.map((g) => family(g[0].code))).size === 1) list = lists.at(-1) ?? [];
  const single = rec && rec[0].trim() === rec[1] ? rec[1] : null;
  const code = list.find((o) => o.marked)?.code ?? (single && list.length > 0 ? single : null);
  const at = code ? list.findIndex((o) => o.code === code) : -1;
  return { list, at, code, said };
}

// The options a text question lists, with their labels whole (the board clips them).
export const textOptionLabels = (text) => textChoices(text).list.map((o) => o.label ?? "");

// Options and the child's own suggestion are only read from fixed phrasings; anything else stays "—".
function textEntry(tag, text) {
  const { list, at, code, said } = textChoices(text);
  const pick = at >= 0 ? letter(at) : code;
  const suggest = pick ?? said;
  return {
    entries: [
      {
        code: tag,
        question: askedLine(text) ?? "—",
        options: list.length > 0 ? list.map((o, i) => (o.label ? `${letter(i)} ${clipOption(o.label)}` : letter(i))).join("／") : "—",
        suggest: suggest || "—",
      },
    ],
    choices: list.map((o) => o.code),
  };
}

// A reply as the child expects it: a, b, c become its own option codes (`B`, `2`), or the menu's numbers.
export function childAnswer(item, text) {
  const t = String(text ?? "").trim();
  const at = (s) => (/^[a-z]$/i.test(s) ? LETTERS.indexOf(s.toLowerCase()) : -1);
  if (item.kind === "menu") return t.split(/[；;]/).map((p) => (at(p.trim()) >= 0 ? String(at(p.trim()) + 1) : p.trim())).join("；");
  if (item.kind === "text" && at(t) >= 0 && at(t) < (item.choices?.length ?? 0)) return item.choices[at(t)] ?? t;
  return t;
}

// ⏸: the next step the child wrote in its last paragraph as 「下一步建議…」.
function doneEntry(tag, status) {
  const said = (proseParagraphs(withoutEnding(status.text)).at(-1) ?? []).join("\n").match(NEXT_STEP)?.[1].trim();
  return { entries: [{ code: tag, question: lastActivity(status), options: "—", suggest: said || "—" }] };
}

function pendingEntry(tag, status, agent) {
  if (status.kind === "done") return doneEntry(tag, status);
  if (status.kind === "anomaly") return { entries: [{ code: tag, question: TITLE.anomaly, options: "—", suggest: "—" }] };
  if (status.kind === "permission") {
    return { entries: [{ code: tag, question: `${status.tool} ${status.input}`, options: "允許／拒絕", suggest: "—" }] };
  }
  if (status.menu) return menuEntries(tag, status.menu);
  if (menuOpen(agent)) {
    return { entries: [{ code: tag, question: "（讀不到選單內容）", options: "—", suggest: "—" }] };
  }
  return textEntry(tag, status.text);
}

// A turn that ended without a question still waits on you, whatever the stage.
function awaitsYou(row, session) {
  const kind = session.status.kind;
  return kind === "anomaly" || kind === "waiting" || kind === "permission" || (kind === "done" && !!row.stage);
}

// Fields of a stop event: what the session waits on (permission: tool and first 80 chars) and its own suggestion.
export function stopFields(row, session) {
  const status = session.status;
  const base = { repo: row.repo, ticket: sessionTag(row, session), handle: session.handle, paneKey: session.paneKey, status: status.kind };
  if (status.kind === "permission") return { ...base, question: clip(`${status.tool} ${clip(status.input, 80) ?? ""}`), suggestion: null };
  if (status.kind === "anomaly") return { ...base, question: TITLE.anomaly, suggestion: null };
  if (status.menu) {
    const recs = status.menu.map((q) => (q.options ?? []).find((o) => isRecommended(o))?.label ?? null);
    return {
      ...base,
      question: clip(status.menu.map((q) => q.question ?? "").join(" / ")),
      suggestion: recs.some(Boolean) ? clip(recs.map((r) => r ?? "—").join("；")) : null,
    };
  }
  if (status.kind === "done") return { ...base, question: clip(lastSentence(status.text)), suggestion: null };
  const said = proseLines(status.text).filter((l) => !/[?？]/.test(l)).map((l) => l.match(SUGGEST)?.[1].trim()).filter(Boolean).at(-1);
  return { ...base, question: clip(askedLine(status.text) ?? lastSentence(status.text)), suggestion: said ? clip(said) : null };
}

function lastSentence(text) {
  return sentences((proseParagraphs(text).at(-1) ?? []).join(" ")).at(-1) ?? "";
}

// Sessions in ⚠️, 💬, 🔐, or ⏸, in board order with ⚠️ first; `exclude` holds tags just replied to.
export function pendingItems(rows, exclude = new Set()) {
  const items = [];
  for (const row of rows) {
    for (const session of row.sessions) {
      if (session.archived || !awaitsYou(row, session)) continue;
      const tag = sessionTag(row, session);
      if (exclude.has(tag)) continue;
      const kind = ["permission", "anomaly"].includes(session.status.kind) ? session.status.kind : menuOpen(session.agent) ? "menu" : "text";
      items.push({ tag, row, session, kind, ...pendingEntry(tag, session.status, session.agent) });
    }
  }
  return items.sort((a, b) => (b.kind === "anomaly") - (a.kind === "anomaly"));
}

// Shrinks the widest of the remaining columns first until the row fits.
function shareRoom(needs, room) {
  let level = Math.max(...needs);
  while (level > MIN_CLIP && needs.reduce((n, x) => n + Math.min(x, level), 0) > room) level--;
  return needs.map((x) => Math.min(x, level));
}

// Shortens every option's label alike before dropping any, so each a, b, c stays readable in a narrow column.
function clipOptions(text, max) {
  if (displayWidth(text) <= max) return text;
  const parts = text.split("／").map((p) => {
    const m = p.match(/^([a-z]) (.+)$/);
    return m ? { code: m[1], label: m[2] } : { code: p, label: null };
  });
  const fit = (label, level) => (displayWidth(label) <= level ? label : clipWidth(label.replace(/…$/, ""), level));
  const draw = (level) => parts.map((p) => (p.label ? `${p.code} ${fit(p.label, level)}` : p.code)).join("／");
  for (let level = Math.max(...parts.map((p) => displayWidth(p.label ?? ""))); level >= 3; level--) {
    if (displayWidth(draw(level)) <= max) return draw(level);
  }
  return clipWidth(draw(3), max);
}

function pendingLines(items, width = BOARD_WIDTH) {
  const rows = items.flatMap((x) =>
    x.entries.map((e) => [turnLabel(x.row, x.session), e.code, e.question, e.options, e.suggest].map(cell)),
  );
  const widest = (i) => Math.max(displayWidth(PENDING_HEAD[i]), ...rows.map((c) => displayWidth(c[i])));
  const room = width - (3 * PENDING_HEAD.length + 1) - widest(0) - widest(1);
  const caps = shareRoom([2, 3, 4].map(widest), room);
  return [
    "### 📋 待回覆",
    "",
    `| ${PENDING_HEAD.join(" | ")} |`,
    `|${" --- |".repeat(PENDING_HEAD.length)}`,
    ...rows.map((c) => `| ${[c[0], c[1], ...caps.map((w, k) => (k === 1 ? clipOptions(c[3], w) : clipWidth(c[k + 2], w)))].join(" | ")} |`),
  ];
}

export function pendingBlock(rows, exclude = new Set()) {
  const items = pendingItems(rows, exclude);
  return items.length > 0 ? pendingLines(items) : [];
}

// Pending todo tickets as a 代號｜票號｜標題 table (代號 a, b, c…) clipped to `width`; nothing at all when there are none.
export function todoLines(issues, width = BOARD_WIDTH) {
  if (issues.length === 0) return [];
  const ids = issues.map((i) => cell(i.identifier));
  const room = width - 10 - displayWidth("代號") - Math.max(displayWidth("票號"), ...ids.map(displayWidth));
  return [
    "### 待開工",
    "",
    "| 代號 | 票號 | 標題 |",
    "| --- | --- | --- |",
    ...issues.map((i, k) => `| ${String.fromCharCode(97 + k)} | ${ids[k]} | ${clipWidth(cell(i.title), room)} |`),
  ];
}

function stamp(ms) {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, "0");
  return `${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

// A two-column-plus table clipped to `width`: every column but `flex` keeps its text, `flex` takes what is left.
function plainTable(head, rows, flex, width = BOARD_WIDTH) {
  const cells = rows.map((r) => r.map(cell));
  const widest = (i) => Math.max(displayWidth(head[i]), ...cells.map((c) => displayWidth(c[i])));
  const fixed = head.reduce((n, _, i) => (i === flex ? n : n + widest(i)), 0);
  const room = Math.max(MIN_CLIP, width - (3 * head.length + 1) - fixed);
  return [
    `| ${head.join(" | ")} |`,
    `| ${head.map(() => "---").join(" | ")} |`,
    ...cells.map((c) => `| ${c.map((x, i) => (i === flex ? clipWidth(x, room) : x)).join(" | ")} |`),
  ];
}

// Archived sessions still in Orca, oldest archive first; nothing when there are none.
export function archivedLines(rows, list = readArchive()) {
  const hits = [];
  for (const a of list) {
    const row = rows.find((r) => r.path === a.path);
    const session = row?.sessions.find((s) => s.paneKey === a.paneKey && s.archived);
    if (session) hits.push([sessionTag(row, session), row.title ?? a.title ?? "—", stamp(a.at)]);
  }
  return hits.length > 0 ? ["### 封存", "", ...plainTable(["代號", "摘要", "封存時間"], hits, 1)] : [];
}

function menuLines(questions) {
  const lines = [];
  questions.forEach((q, i) => {
    if (i > 0) lines.push("");
    const head = questions.length > 1 ? `第 ${i + 1} 題 **${q.header ?? ""}**　` : q.header ? `**${q.header}**　` : "";
    lines.push(`> ${head}${q.question ?? ""}${q.multiSelect ? "（可複選）" : ""}`, "");
    lines.push("| # | 選項 | 說明 |", "| --- | --- | --- |");
    (q.options ?? []).forEach((o, j) => {
      const label = isRecommended(o) ? `**${cell(o.label)}**` : cell(o.label);
      lines.push(`| ${letter(j)} | ${label} | ${cell(o.description ?? "")} |`);
    });
    lines.push(`| ${letter((q.options ?? []).length)} | 其他 | 自行輸入 |`);
  });
  return lines;
}

export function reportLines(row, status, session = null, { again = false } = {}) {
  const tag = sessionTag(row, session);
  const repeat = again ? "（先前已回報，尚未回覆）" : "";
  const turn = yourTurn(row, session ?? { status });
  const lines = [turn ? `### ◆ ${tag} ${YOUR_TURN}${repeat}` : `### ${LABELS[status.kind].split(" ")[0]} ${tag} ${TITLE[status.kind]}${repeat}`, ""];
  if (status.kind === "waiting" && status.menu) return [...lines, ...(status.lead ? [...quote(status.lead), ""] : []), ...menuLines(status.menu)];
  if (status.kind === "waiting" && menuOpen(session?.agent)) {
    return [...lines, "> （讀不到選單內容，請到 Orca 分頁查看）"];
  }
  if (status.kind === "permission") return [...lines, `> **${status.tool}**`, ...quote(status.input)];
  if (status.kind === "anomaly") {
    const screen = (status.screen ?? []).filter((l) => l.trim());
    const where = session?.handle ? `請到 herdr 分頁 ${session.handle} 看畫面後手動處理` : "請到 herdr 分頁看畫面後手動處理";
    return [...lines, `> herdr 回報 ${status.raw ?? "?"}，但讀不到這個 session 的對話紀錄，分不出在等什麼；${where}。`, "", "子 session 畫面：", "```", ...(screen.length > 0 ? screen : ["（讀不到畫面）"]), "```"];
  }
  const { list, at, groups = [] } = status.kind === "waiting" ? textChoices(status.text) : { list: [] };
  const choices = (list, at) => list.map((o, i) => `- ${letter(i)}. ${o.label || o.code}${i === at ? "（建議）" : ""}`);
  const blocks = groups.length > 0 ? groups.map((g) => [`第 ${g.num} 題`, ...choices(g.list, g.at)]) : [];
  if (list.length > 0) blocks.push(groups.length > 0 ? ["整體", ...choices(list, -1)] : choices(list, at));
  return [...lines, ...quote(status.text || "（沒有輸出）"), ...blocks.flatMap((b) => ["", ...b])];
}

export function reportBlock(reports, rows) {
  const list = pendingBlock(rows);
  return [...reports.flatMap((r) => [...r, "", "---", ""]), ...boardLines(rows), ...(list.length > 0 ? ["", ...list] : [])];
}

// One line per finished handoff, labelled like the board (the worktree the session ran in), or 中控台 when the console handed off.
export function handoffLines(rows, events) {
  return events
    .filter((ev) => ["done", "failed"].includes(ev.status) && !ev.reported)
    .map((ev) => {
      const cwd = realpath(ev.cwd ?? "");
      const row = rows.filter((r) => cwd === r.path || cwd.startsWith(`${r.path}${path.sep}`)).sort((a, b) => b.path.length - a.path.length)[0];
      const label = ev.isConsole ? "中控台" : row?.label ?? path.basename(cwd);
      const tagged = ev.isConsole ? { ...row, label } : row;
      if (ev.status === "failed") return { ev, row: tagged, line: `[${label}] 自動交棒失敗：卡在「${ev.step ?? "未知步驟"}」，舊 session 保留` };
      if (ev.cache) return { ev, row: tagged, line: `[${label}] 已自動交棒（快取將到期）` };
      return { ev, row: tagged, line: ev.percent == null ? `[${label}] 已交棒（手動）` : `[${label}] 已自動交棒（context ${ev.percent}%）` };
    });
}

export function parseQuery(query) {
  const m = String(query).trim().match(/^(.+?)#(\d+)$/);
  return m ? { base: m[1], n: Number(m[2]) } : { base: String(query).trim(), n: null };
}

// Each hit is { row, session }; session is null only for a worktree with no claude session.
export function matchSessions(rows, query) {
  const { base, n } = parseQuery(query);
  const hits = [];
  for (const row of matchRows(rows, base)) {
    if (n !== null) {
      const session = row.sessions.find((s) => (s.n ?? 1) === n);
      if (session) hits.push({ row, session });
    } else if (row.sessions.length === 0) hits.push({ row, session: null });
    else for (const session of row.sessions) hits.push({ row, session });
  }
  return hits;
}

// An exact tag wins; `<repo>/<rest>` narrows to that repo; otherwise ticket, number, branch or tag without the repo prefix.
function matchRows(rows, query) {
  const q = String(query).trim();
  const exact = rows.filter((r) => r.label.toUpperCase() === q.toUpperCase());
  if (exact.length > 0) return exact;
  const slash = q.indexOf("/");
  const scoped = slash > 0 ? rows.filter((r) => (r.repo ?? "").toUpperCase() === q.slice(0, slash).toUpperCase()) : [];
  return scoped.length > 0 ? looseMatch(scoped, q.slice(slash + 1)) : looseMatch(rows, q);
}

function looseMatch(rows, q) {
  if (/^\d+$/.test(q)) return rows.filter((r) => r.ticket && r.ticket.split("-")[1] === q);
  const upper = q.toUpperCase();
  return rows.filter((r) => r.ticket === upper || r.branch === q || (r.base ?? r.label).toUpperCase() === upper || [r.given, r.nickname, r.alias].some((n) => n?.toUpperCase() === upper));
}

const RULE = /^─{20,}/;
const QUEUED = /ctrl\+enter to send now/;
const VIEW_PAGE = /^\s*Esc to (close|go back|cancel|exit)\b/i;
const PASTED = /\[Pasted text #\d+/;
const SPINNER = /^\S\s+\S.*…\s*\(\d+[hms]\b/;
export const UNSEEN = "畫面上沒看到這句話";
const NEEDLE_MAX = 40;
const squash = (text) => String(text ?? "").replace(/\s+/g, "");

// The newest user prompt block; a prompt whose `❯` line scrolled off shows up as the leading unmarked block.
function lastPrompt(lines) {
  let found = null;
  let current = null;
  let leading = true;
  for (const line of lines) {
    if (line.startsWith("❯")) found = current = [line.slice(1)];
    else if (/^\S/.test(line)) current = null;
    else if (current) current.push(line);
    else if (leading) found = current = [line];
    if (/^\S/.test(line)) leading = false;
  }
  return found;
}

// `terminal` is `orca terminal read --screen` result.terminal. Verdicts: delivered, queued,
// retry (not the chat screen, so the transcript above is stale: Esc then resend once), failed (chat screen without the text).
export function deliveryVerdict(terminal, text) {
  const lines = terminal?.tail ?? [];
  const draft = terminal?.draft ?? "";
  if (terminal?.omp) return ompVerdict(draft, text);
  const rules = lines.flatMap((l, i) => (RULE.test(l) ? [i] : []));
  const view = lines.slice((rules.at(-1) ?? lines.length) + 1).some((l) => VIEW_PAGE.test(l));
  const [a, b] = rules.length >= 2 ? rules.slice(-2) : [-1, -1];
  const inputBox = a >= 0 && lines[a + 1]?.startsWith("❯") && b - a <= 12;
  const chat = inputBox && !view;
  if (!chat) return { verdict: "retry", reason: view ? "畫面停在檢視頁" : "畫面上看不到對話輸入框" };
  const block = lastPrompt(lines.slice(0, a)) ?? [];
  const needle = squash(text).slice(-NEEDLE_MAX);
  const queued = block.some((l) => QUEUED.test(l));
  if (needle && squash(block.filter((l) => !QUEUED.test(l)).join("")).includes(needle)) {
    return { verdict: queued ? "queued" : "delivered" };
  }
  if (PASTED.test(draft)) return { verdict: "failed", reason: "被當成貼上內容收起，還留在輸入框" };
  if (needle && squash(draft).includes(needle)) return { verdict: "failed", reason: "還留在輸入框沒送出" };
  return { verdict: "failed", reason: UNSEEN };
}

// omp's chat area has no prompt marker to find the text by, so only the input box is read; the transcript decides the rest.
function ompVerdict(draft, text) {
  const needle = squash(text).slice(-NEEDLE_MAX);
  if (needle && squash(draft).includes(needle)) return { verdict: "failed", reason: "還留在輸入框沒送出" };
  return { verdict: "failed", reason: UNSEEN };
}

// The transcript's newest instruction holds the text sent, even when the screen folded it into a paste.
export function promptHolds(prompt, text) {
  const needle = squash(text).slice(-NEEDLE_MAX);
  return !!needle && squash(prompt).includes(needle);
}

// A spinner line such as `✢ Moonwalking… (3s · …)` means the child is mid-turn.
export function screenRunning(lines) {
  return (lines ?? []).some((l) => SPINNER.test(l));
}
