import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { LABELS, consoleHome, displayWidth, endingOf, git, proseLines, sessionTag, withoutEnding } from "./lib.mjs";
import { gitScene } from "./git-scene.mjs";
import { awaitsUser, judgedStatus } from "./waiting-line.mjs";

// What the user told the console about a worktree, keyed by its path: close it once done and merged, hand off once finalised.
const INTENTS = "intents.json";
// Stops the watcher already printed a line for; only the watcher writes it.
const NOTIFIED = "notified.json";
const NOTIFIED_MAX = 500;
export const KINDS = ["close", "start"];
const RECHECK_MS = 5 * 60_000;
const FETCH_MS = 20_000;
const SENTENCE_MAX = 60;

function readObject(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function writeObject(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(value));
    fs.renameSync(tmp, file);
  } catch {}
}

export const readIntents = (home = consoleHome()) => readObject(path.join(home, INTENTS));
const writeIntents = (all, home = consoleHome()) => writeObject(path.join(home, INTENTS), all);

export function setIntent(target, kind, branch, extra = {}) {
  const all = readIntents();
  all[target] = { ...(all[target] ?? {}), [kind]: { at: Date.now(), branch, ...extra } };
  writeIntents(all);
}

export function clearIntents(target, kinds = KINDS) {
  const all = readIntents();
  if (!all[target]) return;
  for (const k of kinds) delete all[target][k];
  if (!KINDS.some((k) => all[target][k])) delete all[target];
  writeIntents(all);
}

// An intent holds only for the branch the worktree had when it was said.
export function intentOf(all, row, kind) {
  const rec = all[row.path]?.[kind];
  return rec && typeof rec === "object" && rec.branch === row.branch ? rec : null;
}

// Drops intents whose worktree is gone or now on another branch.
export function pruneIntents() {
  const all = readIntents();
  let changed = false;
  for (const [target, rec] of Object.entries(all)) {
    const branch = fs.existsSync(target) ? git(target, ["branch", "--show-current"]).out : null;
    for (const k of KINDS) {
      if (rec?.[k] && (branch === null || rec[k].branch !== branch)) {
        delete rec[k];
        changed = true;
      }
    }
    if (!KINDS.some((k) => rec?.[k])) {
      delete all[target];
      changed = true;
    }
  }
  if (changed) writeIntents(all);
}

export const readNotified = (home = consoleHome()) => readObject(path.join(home, NOTIFIED));

export function writeNotified(seen, home = consoleHome()) {
  const kept = Object.entries(seen).sort((a, b) => (a[1]?.at ?? 0) - (b[1]?.at ?? 0)).slice(-NOTIFIED_MAX);
  writeObject(path.join(home, NOTIFIED), Object.fromEntries(kept));
}

const hash = (text) => [...String(text ?? "")].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261).toString(36);

// One stop of one pane: a later stop of the same pane is a new key even when both are ⏸.
export function stopKey(x) {
  const since = x.since ?? x.agent?.stateStartedAt ?? null;
  return `${x.paneKey}@${since ?? `t:${hash(x.status?.text)}`}`;
}

// A finalised interview hands off or asks whether to start.
export const finalized = (status) => /^\s*定稿完成(（動工）)?[：:]/m.test(status?.text ?? "");

// The stop's last line says 「已完成」 in so many words.
export const saidDone = (status) => ["waiting", "done"].includes(status?.kind) && endingOf(status.text)?.wait === false;

function fetchQuietly(dir) {
  spawnSync("git", ["-C", dir, "fetch", "--quiet"], {
    stdio: "ignore",
    timeout: Number(process.env.WATCH_FETCH_TIMEOUT_MS || FETCH_MS),
    killSignal: "SIGKILL",
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

// Whether the worktree may close now that `x` said 已完成: { ok } or { ok: false, why }.
export function closeVerdict(row, x, keepalive = {}) {
  fetchQuietly(row.path);
  if (git(row.path, ["status", "--porcelain"]).out) return { ok: false, why: "有未 commit 的改動" };
  const others = row.sessions.filter((s) => s !== x && s.agent && !s.archived);
  if (others.some((s) => s.status?.kind === "busy")) return { ok: false, why: "同 worktree 還有 session 在跑" };
  if (others.some((s) => awaitsUser(judgedStatus(s, keepalive)))) return { ok: false, why: "同 worktree 還有 session 在等你" };
  if (gitScene(row.path, row.baseRef) !== "C") return { ok: false, why: "還沒合併" };
  return { ok: true };
}

export const closeLine = (tag, verdict) => (verdict.ok ? `[${tag}] 已完成且已合併：照你說的關閉` : `[${tag}] 已完成但${verdict.why}：先不關`);
export const startLine = (tag) => `[${tag}] 你說過開工：直接交棒`;

function clipColumns(text, max) {
  if (displayWidth(text) <= max) return text;
  let out = "";
  for (const ch of text) {
    if (displayWidth(out + ch) > max - 1) break;
    out += ch;
  }
  return `${out}…`;
}

// The first line of the reply's last paragraph, without markdown marks.
export function doneSentence(text) {
  const paras = [];
  let cur = [];
  for (const l of proseLines(withoutEnding(text))) {
    if (l.trim() && !/^\s*\|.*\|\s*$/.test(l)) cur.push(l);
    else if (cur.length) (paras.push(cur), (cur = []));
  }
  if (cur.length) paras.push(cur);
  const first = (paras.at(-1)?.[0] ?? "").replace(/^\s*(?:#+|[-*+]|\d+[.)])\s+/, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
  return first ? clipColumns(first, SENTENCE_MAX) : "";
}

export function doneLine(tag, text) {
  const said = doneSentence(text);
  return said ? `✅ \`${tag}\` 已完成：${said}` : `✅ \`${tag}\` 已完成`;
}

// A question that went into the band's queue behind another session's: the band's own question line, clipped.
export function queuedLine(tag, kind, question) {
  const icon = (LABELS[kind] ?? LABELS.waiting).split(" ")[0];
  const said = String(question ?? "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
  return `${icon} \`${tag}\` 等你回應${said ? `：${clipColumns(said, SENTENCE_MAX)}` : ""}`;
}

const bandQuestion = (item) => (item.entries.length > 1 ? item.entries.map((x) => x.question).join(" / ") : item.entries[0]?.question);

// Queued stops that wait on the user while another session's question holds the band; `band` is focus.mjs bandView.
function queuedNotes(band, seen, keepalive) {
  const current = band?.current;
  if (!current) return [];
  const skip = new Set([...(band.state.reported ?? []), ...Object.keys(band.state.bumped ?? {})]);
  return band.queue.flatMap((e) => {
    const x = e.item.session;
    const key = `${e.key}#queued`;
    const status = judgedStatus(x, keepalive);
    if (e.paneKey === current.paneKey || skip.has(e.key) || seen[key] || !awaitsUser(status) || finalized(status)) return [];
    return [{ x, key, queued: true, line: queuedLine(e.tag, status.kind, bandQuestion(e.item)) }];
  });
}

// The line `intent` prints when the stop the intent is about already happened, with the notice key it stands for.
export function intentNow(row, kind, keepalive = {}) {
  for (const x of row.sessions) {
    if (!x.agent || x.archived) continue;
    const status = judgedStatus(x, keepalive);
    if (kind === "close" && saidDone(status)) {
      const verdict = closeVerdict(row, x, keepalive);
      return { line: closeLine(sessionTag(row, x), verdict), shown: `${stopKey(x)}#${verdict.ok ? "close" : "hold"}` };
    }
    if (kind === "start" && finalized(status)) return { line: startLine(sessionTag(row, x)), shown: `${stopKey(x)}#start` };
  }
  return null;
}

// The watcher's one-line notices this round, each with the key that marks it printed:
// close (merged, closes now) or hold (not yet; checked again every 5 minutes), start under a finalised report,
// and in focus mode done for a ⏸ stop that does not wait on the user, and queued for one that does but went behind another question.
export function notices(rows, { focused, band = null, keepalive = {}, now = Date.now(), seen = readNotified(), intents = readIntents() } = {}) {
  const recheck = Number(process.env.WATCH_RECHECK_MS || RECHECK_MS);
  const out = [];
  const touched = {};
  for (const row of rows) {
    for (const x of row.sessions) {
      if (!x.agent || x.archived) continue;
      const status = judgedStatus(x, keepalive);
      const key = stopKey(x);
      const tag = sessionTag(row, x);
      const close = intentOf(intents, row, "close");
      if (close && saidDone(status)) {
        if (seen[`${key}#close`] || close.shown === `${key}#close`) continue;
        const hold = seen[`${key}#hold`] ?? (close.shown === `${key}#hold` ? { at: close.at } : null);
        if (hold && now - (hold.checkedAt ?? hold.at ?? 0) < recheck) continue;
        const verdict = closeVerdict(row, x, keepalive);
        if (verdict.ok) out.push({ x, key: `${key}#close`, line: closeLine(tag, verdict) });
        else if (!hold) out.push({ x, key: `${key}#hold`, line: closeLine(tag, verdict) });
        else touched[`${key}#hold`] = { at: hold.at ?? now, checkedAt: now };
        continue;
      }
      const start = intentOf(intents, row, "start");
      if (start && finalized(status)) {
        if (!seen[`${key}#start`] && start.shown !== `${key}#start`) out.push({ x, key: `${key}#start`, line: startLine(tag), under: true });
        continue;
      }
      if (focused && status.kind === "done" && !finalized(status) && !awaitsUser(status) && !seen[`${key}#done`]) out.push({ x, key: `${key}#done`, line: doneLine(tag, status.text) });
    }
  }
  if (focused) out.push(...queuedNotes(band, seen, keepalive));
  return { notes: out, touched };
}

export function markNotified(notes, touched = {}, now = Date.now()) {
  if (notes.length === 0 && Object.keys(touched).length === 0) return;
  const seen = { ...readNotified(), ...touched };
  for (const n of notes) seen[n.key] = { at: now, checkedAt: now };
  writeNotified(seen);
}
