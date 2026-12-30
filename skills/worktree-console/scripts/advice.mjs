// The advisor's records: where they live, how they are locked, written and read. Every other file goes through here.
// The advisor predicts each child question in the background (predictions.jsonl); the band and auto-reply read it.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ANSWERS = "answers.jsonl";
export const HISTORY = "history.jsonl";
export const BACKTEST = "backtest.jsonl";
export const PREDICTIONS = "predictions.jsonl";
// Free-form question predictions live apart: the focus band reads predictions.jsonl and must never show them.
export const FREE_PREDICTIONS = "free-predictions.jsonl";
export const MARKS = "marks.json";
export const STATE = "state.json";
export const RECORD_FILES = [ANSWERS, PREDICTIONS, FREE_PREDICTIONS, HISTORY, BACKTEST];
export const MARKER = "moved.json";
export const SEEN = "legacy-lines.json";
export const SEEN_STAT = "legacy-stat.json";
export const CATCHING_UP = "legacy-pending.json";
export const LOCK = ".lock";

// Only these keep a question from auto-reply; older 範圍與目標／產品行為 labels go through the trial like any other.
export const PRINCIPLE_LABEL = { 不可逆: "不可逆或對外動作", 沒有前例: "沒有前例", 未定題: "dev-flow 未定題，只收你本人回答" };
// A stop and its prediction are written by different processes; the stop time can trail the prediction by this much.
const STOP_SLACK_MS = 120_000;
// Two hooks in one session record the same stop or the same answer within this long of each other.
export const SAME_EVENT_MS = 10_000;
const MARK_TTL_MS = 180_000;
const LOCK_STALE_MS = 5_000;
const CATCH_UP_WAIT_MS = 500;

const ADVISOR = fileURLToPath(new URL("./advisor.mjs", import.meta.url));

export const consoleLogDir = () => process.env.WORKTREE_CONSOLE_LOG_DIR || path.join(os.homedir(), ".worktree-console");
export const legacyHome = () => path.join(os.homedir(), ".advisor");
export const movedHome = () => path.join(consoleLogDir(), "advisor");

// Every copy of agent-skills Claude Code has installed; `readable` is false when its list cannot be parsed.
export function agentSkillsInstalls() {
  if (process.env.AGENT_SKILLS_ROOT) return { readable: true, paths: [process.env.AGENT_SKILLS_ROOT] };
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
  try {
    const all = JSON.parse(fs.readFileSync(path.join(dir, "plugins", "installed_plugins.json"), "utf8")).plugins ?? {};
    const paths = Object.entries(all).filter(([k]) => k.startsWith("agent-skills@")).flatMap(([, v]) => (Array.isArray(v) ? v : [])).map((x) => x?.installPath).filter(Boolean);
    return { readable: true, paths };
  } catch (error) {
    return { readable: error?.code === "ENOENT", paths: [] };
  }
}

// agent-skills versions that still carry the advisor hook; while one is installed, this plugin's own hook stands down.
export const oldHooks = () => agentSkillsInstalls().paths.map((p) => path.join(p, "hooks", "advisor-record.mjs")).filter((p) => fs.existsSync(p));

// The one place that decides where the records are; null when this user never turned the advisor on.
export function advisorHome() {
  if (process.env.ADVISOR_HOME) return process.env.ADVISOR_HOME;
  if (fs.existsSync(path.join(movedHome(), MARKER))) return movedHome();
  if (fs.existsSync(legacyHome()) && agentSkillsInstalls().paths.length) return legacyHome();
  return null;
}

export const advisorReady = (home = advisorHome()) => !!home && fs.existsSync(home);

export function runAdvisor(args, { timeout = 120_000 } = {}) {
  return spawnSync(process.execPath, [ADVISOR, ...args], { encoding: "utf8", env: process.env, timeout, killSignal: "SIGKILL" });
}

export function readJsonAt(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function linesAt(file) {
  try {
    return fs.readFileSync(file, "utf8").split("\n").flatMap((l) => {
      try {
        const v = l.trim() ? JSON.parse(l) : null;
        return v && typeof v === "object" ? [v] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

export function writeWhole(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

// --- lock ---

const sleepMs = (n) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, n);
const held = new Map();
let lockDeadline = null;

// The hook gives all its writes together this long, then gives up without recording.
export const limitLockWait = (n) => (lockDeadline = Date.now() + n);

// ~/.advisor gets no new kind of file, so its lock lives in the console's own state folder.
function lockFile(home) {
  if (path.resolve(home) !== path.resolve(legacyHome())) return path.join(home, LOCK);
  const dir = path.join(consoleLogDir(), ".state");
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, "advisor.lock");
}

function take(file, token) {
  try {
    fs.writeFileSync(file, token, { flag: "wx" });
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
}

function readLock(file) {
  try {
    return { token: fs.readFileSync(file, "utf8"), age: Date.now() - fs.statSync(file).mtimeMs };
  } catch {
    return null;
  }
}

function gone(token) {
  const pid = Number(token.split(" ")[0]);
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error?.code === "ESRCH";
  }
}

// A lock whose process died, or that nobody released for seconds, is taken away; one process at a time does it.
function breakStale(file) {
  const stale = (l) => l && (gone(l.token) || l.age > LOCK_STALE_MS);
  const seen = readLock(file);
  if (!stale(seen)) return;
  const guard = `${file}.steal`;
  if (!take(guard, String(process.pid))) {
    if (stale(readLock(guard))) fs.rmSync(guard, { force: true });
    return;
  }
  try {
    if (readLock(file)?.token === seen.token) fs.rmSync(file, { force: true });
  } finally {
    fs.rmSync(guard, { force: true });
  }
}

function release(file) {
  const token = held.get(file);
  held.delete(file);
  try {
    if (fs.readFileSync(file, "utf8") === token) fs.rmSync(file, { force: true });
  } catch {}
}

process.on("exit", () => {
  for (const file of [...held.keys()]) release(file);
});

export function withLock(home, fn, { wait = 10_000 } = {}) {
  const file = lockFile(home);
  if (held.has(file)) return fn();
  const token = `${process.pid} ${crypto.randomUUID()}`;
  const deadline = lockDeadline === null ? Date.now() + wait : Math.min(lockDeadline, Date.now() + wait);
  while (!take(file, token)) {
    breakStale(file);
    if (Date.now() >= deadline) throw new Error("紀錄正被別的程序寫入，等不到檔案鎖");
    sleepMs(10 + Math.floor(Math.random() * 20));
  }
  held.set(file, token);
  try {
    settle(home);
    return fn();
  } finally {
    release(file);
  }
}

// --- writing: bytes are handled as latin1 so every existing line stays exactly as it was ---

const bytesAt = (file) => {
  try {
    return fs.readFileSync(file, "latin1");
  } catch (error) {
    if (error?.code === "ENOENT") return "";
    throw error;
  }
};
const utf8 = (raw) => Buffer.from(raw, "latin1").toString("utf8");

// Whole lines or nothing: a line cut short by a full disk is taken back, and a file left without its last newline gets one first.
function appendRaw(file, raw) {
  const fd = fs.openSync(file, "a+");
  try {
    const { size } = fs.fstatSync(fd);
    const last = Buffer.alloc(1);
    if (size > 0) fs.readSync(fd, last, 0, 1, size - 1);
    const buf = Buffer.from(size > 0 && last[0] !== 10 ? `\n${raw}` : raw, "latin1");
    let written = 0;
    try {
      written = fs.writeSync(fd, buf);
      if (written < buf.length) throw new Error(`只寫進 ${written}／${buf.length} bytes`);
    } catch (error) {
      if (written && fs.fstatSync(fd).size === size + written) fs.ftruncateSync(fd, size);
      throw error;
    }
  } finally {
    fs.closeSync(fd);
  }
}

export function appendRecord(home, name, value) {
  if (!fs.existsSync(home)) throw new Error(`沒有紀錄資料夾：${home}`);
  withLock(home, () => appendRaw(path.join(home, name), Buffer.from(`${JSON.stringify(value)}\n`, "utf8").toString("latin1")));
}

// Takes out the last line `pick` accepts and returns its record. agent-skills' old hook appends without the lock,
// so what it added to the replaced file while this ran is carried over.
export function removeRecord(home, name, pick) {
  return withLock(home, () => {
    const file = path.join(home, name);
    const fd = fs.openSync(file, "r");
    try {
      const raw = fs.readFileSync(fd, "latin1");
      const lines = raw.split("\n");
      let found = null;
      let at = lines.length - 1;
      for (; at >= 0 && !found; at--) {
        try {
          const v = JSON.parse(utf8(lines[at]));
          if (pick(v)) found = v;
        } catch {}
      }
      if (!found) return null;
      lines.splice(at + 1, 1);
      const tmp = `${lockFile(home)}.${name}`;
      fs.writeFileSync(tmp, lines.join("\n"), "latin1");
      fs.chmodSync(tmp, fs.fstatSync(fd).mode & 0o777);
      try {
        fs.renameSync(tmp, file);
      } catch (error) {
        if (error?.code !== "EXDEV") throw error;
        fs.copyFileSync(tmp, file);
        fs.rmSync(tmp, { force: true });
        return found;
      }
      let copied = raw.length;
      for (let i = 0; i < 2; i++) {
        const extra = fs.fstatSync(fd).size - copied;
        if (extra > 0) {
          const buf = Buffer.alloc(extra);
          fs.readSync(fd, buf, 0, extra, copied);
          appendRaw(file, buf.toString("latin1"));
          copied += extra;
        }
        if (i === 0) sleepMs(5);
      }
      return found;
    } finally {
      fs.closeSync(fd);
    }
  });
}

// --- catching up: sessions opened before the move, and other Macs, still add lines to ~/.advisor ---

export const hashLine = (raw) => crypto.createHash("sha1").update(raw, "latin1").digest("hex").slice(0, 16);

export function countLines(raws) {
  const counts = {};
  for (const l of raws) {
    if (!l.trim()) continue;
    const h = hashLine(l);
    counts[h] = (counts[h] ?? 0) + 1;
  }
  return counts;
}

const statKey = (file) => {
  try {
    const s = fs.statSync(file);
    return `${s.size}:${s.mtimeMs}:${s.ino}`;
  } catch {
    return null;
  }
};

const parses = (raw) => {
  try {
    JSON.parse(utf8(raw));
    return true;
  } catch {
    return false;
  }
};

// Finishes a catch-up that was killed halfway: the lines are either all in, or taken back to be added again.
function settle(home) {
  const file = path.join(home, CATCHING_UP);
  if (!fs.existsSync(file)) return;
  const p = readJsonAt(file);
  if (p?.name) {
    const target = path.join(home, p.name);
    const raw = bytesAt(target);
    if (raw.length >= p.offset + p.length && hashLine(raw.slice(p.offset, p.offset + p.length)) === p.hash) countSeen(home, p);
    else if (raw.length > p.offset) fs.truncateSync(target, p.offset);
  }
  fs.rmSync(file, { force: true });
}

function countSeen(home, { name, counts }) {
  const seen = readJsonAt(path.join(home, SEEN)) ?? {};
  writeWhole(path.join(home, SEEN), JSON.stringify({ ...seen, [name]: { ...seen[name], ...counts } }));
}

export function catchUp(home) {
  const from = readJsonAt(path.join(home, MARKER))?.from;
  if (!from) return;
  const stats = Object.fromEntries(RECORD_FILES.map((n) => [n, statKey(path.join(from, n))]));
  const known = readJsonAt(path.join(home, SEEN_STAT)) ?? {};
  const changed = (n) => stats[n] && stats[n] !== known[n];
  if (!RECORD_FILES.some(changed)) return;
  withLock(
    home,
    () => {
      const seen = readJsonAt(path.join(home, SEEN));
      if (!seen) throw new Error(`讀不到 ${SEEN}，先不補行`);
      const done = { ...(readJsonAt(path.join(home, SEEN_STAT)) ?? {}) };
      for (const name of RECORD_FILES.filter(changed)) {
        const stat = statKey(path.join(from, name));
        const lines = bytesAt(path.join(from, name)).split("\n");
        const tail = lines.pop();
        const whole = !tail.trim() || parses(tail);
        if (tail.trim() && whole) lines.push(tail);
        const have = seen[name] ?? {};
        const met = {};
        const fresh = lines.filter((l) => {
          if (!l.trim()) return false;
          const h = hashLine(l);
          met[h] = (met[h] ?? 0) + 1;
          return met[h] > (have[h] ?? 0);
        });
        if (fresh.length) {
          const target = path.join(home, name);
          const before = bytesAt(target);
          const raw = `${before && !before.endsWith("\n") ? "\n" : ""}${fresh.join("\n")}\n`;
          const counts = Object.fromEntries(fresh.map(hashLine).map((h) => [h, met[h]]));
          const step = { name, offset: before.length, length: raw.length, hash: hashLine(raw), counts };
          writeWhole(path.join(home, CATCHING_UP), JSON.stringify(step));
          appendRaw(target, raw.startsWith("\n") ? raw.slice(1) : raw);
          countSeen(home, step);
          fs.rmSync(path.join(home, CATCHING_UP), { force: true });
        }
        if (whole) done[name] = stat;
      }
      writeWhole(path.join(home, SEEN_STAT), JSON.stringify(done));
    },
    { wait: CATCH_UP_WAIT_MS },
  );
}

// --- reading ---

export function readRecords(name, home = advisorHome()) {
  if (!home) return [];
  try {
    catchUp(home);
  } catch {}
  return linesAt(path.join(home, name));
}

const flat = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
export const sameText = (a, b) => flat(a) === flat(b);
const ms = (t) => (typeof t === "number" ? t : Date.parse(t ?? "")) || 0;
const GIVEN = ["console", "tab", "auto"];

// The answer already recorded for the same question of the same session moments ago, whoever wrote it.
export function justAnswered(answers, { sessionId, question, ts }) {
  if (!sessionId) return null;
  return answers.findLast((r) => r.event === "answer" && GIVEN.includes(r.source) && r.sessionId === sessionId && sameText(r.question, question) && Math.abs(ms(ts) - ms(r.ts)) <= SAME_EVENT_MS) ?? null;
}

// The lines of answers.jsonl with one answer counted once: two hooks of one session both record it, and after the move an old
// session's hook cannot see that the console already did. A judgement of the dropped copy moves to the kept one.
export function answerLines(home = advisorHome()) {
  const lines = readRecords(ANSWERS, home);
  const movedAt = home ? ms(readJsonAt(path.join(home, MARKER))?.at) : 0;
  const kept = new Map();
  const alias = new Map();
  const out = [];
  for (const l of lines) {
    if (l.event !== "answer" || !l.sessionId || !GIVEN.includes(l.source)) {
      out.push(l);
      continue;
    }
    const key = `${l.sessionId}\n${flat(l.question)}`;
    const same = kept.get(key) ?? [];
    const twin = l.source === "tab" ? same.find((k) => copyOf(k, l, movedAt)) : null;
    if (twin) {
      alias.set(l.id, twin.source === "tab" ? twin.id : null);
      continue;
    }
    kept.set(key, [...same, l]);
    out.push(l);
  }
  if (!alias.size) return out;
  return out.flatMap((l) => (l.event === "judge" && alias.has(l.ref) ? (alias.get(l.ref) ? [{ ...l, ref: alias.get(l.ref) }] : []) : [l]));
}

function copyOf(kept, tab, movedAt) {
  const gap = ms(tab.ts) - ms(kept.ts);
  if (kept.source === "tab") return Math.abs(gap) <= SAME_EVENT_MS;
  if (!movedAt || ms(tab.ts) < movedAt || gap < 0) return false;
  return gap <= SAME_EVENT_MS || (gap <= MARK_TTL_MS && sameText(kept.answer, tab.answer));
}

export const predictTimeoutMs = () => Number(process.env.ADVISOR_PREDICT_TIMEOUT_MS) || 180_000;
const DONE_FIELDS = ["stage", "stageSource", "format", "keywords", "change", "verb", "tier", "flowDir", "urgent", "brief", "precedentText"];

// Folds start / repost / done / fail lines into one prediction each; a start whose worker never reported back counts as failed.
// Two starts of one stop (two hooks in one session) are one prediction: the first keeps its id, `ids` lists both.
export function loadPredictions(now = Date.now(), { home = advisorHome(), files = [PREDICTIONS, FREE_PREDICTIONS] } = {}) {
  const byId = new Map();
  const newest = new Map();
  const read = files.map((f) => readRecords(f, home));
  for (const l of read.flat()) {
    if (l.event === "start") {
      const key = l.sessionId ? `${l.sessionId}\n${l.path}\n${flat(l.question)}` : null;
      const twin = key ? newest.get(key) : null;
      if (twin && Math.abs(ms(l.at) - ms(twin.at)) <= SAME_EVENT_MS) {
        twin.ids.push(l.id);
        if (twin.status === "failed") twin.status = "pending";
        if (l.undecided) twin.undecided = true;
        byId.set(l.id, twin);
        continue;
      }
      const p = { ...l, status: "pending", seenAt: l.at, ids: [l.id], failed: new Set() };
      byId.set(l.id, p);
      if (key) newest.set(key, p);
      continue;
    }
    const p = byId.get(l.ref);
    if (!p) continue;
    if (l.event === "repost") Object.assign(p, { seenAt: l.at, sessionId: l.sessionId ?? p.sessionId, handle: l.handle ?? p.handle });
    if (l.event === "done" && !(p.status === "ready" && p.doneBy !== l.ref)) {
      Object.assign(p, { status: "ready", doneBy: l.ref, readyAt: l.at, answer: l.answer, reason: l.reason, type: l.type, principle: l.principle ?? null, precedent: l.precedent ?? null });
      for (const k of DONE_FIELDS) if (k in l) p[k] = l[k];
    }
    if (l.event === "fail") {
      p.failed.add(l.ref);
      if (p.failed.size === p.ids.length) Object.assign(p, { status: "failed", failedAt: l.at, error: l.error ?? null });
    }
  }
  const list = [...new Set(byId.values())];
  if (read.length > 1 && read[1].length) list.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  for (const p of list) if (p.status === "pending" && now - Date.parse(p.at) > predictTimeoutMs() + 60_000) Object.assign(p, { status: "failed", error: "stale" });
  return list;
}

export const usedPredictions = (answers) => new Set(answers.map((a) => a.predictionId).filter(Boolean));
export const isUsed = (p, used) => p.ids.some((id) => used.has(id));

// Open predictions by worktree path, newest last; one an answer already used is gone, one whose worker never reported is failed.
export function loadAdvice(home = advisorHome(), now = Date.now(), file = PREDICTIONS) {
  if (!advisorReady(home)) return null;
  const used = usedPredictions(answerLines(home));
  const byPath = new Map();
  for (const p of loadPredictions(now, { home, files: [file] })) {
    if (isUsed(p, used)) continue;
    const row = { id: p.id, path: p.path, kind: p.kind ?? null, question: p.question ?? "", at: ms(p.at), seenAt: ms(p.seenAt), status: p.status };
    if (p.status === "ready") Object.assign(row, { answer: p.answer, reason: p.reason, type: p.type ?? null, principle: p.principle, precedent: p.precedent, tier: p.tier ?? null, verb: p.verb ?? null, ...("urgent" in p ? { urgent: p.urgent } : {}), brief: p.brief ?? null, precedentText: p.precedentText ?? null });
    byPath.set(p.path, [...(byPath.get(p.path) ?? []), row]);
  }
  return byPath;
}

// The newest prediction of a worktree made for this stop, not an older one.
export function latestFor(byPath, target, since) {
  const stop = ms(since);
  return (byPath?.get(target) ?? []).filter((x) => !stop || x.seenAt >= stop - STOP_SLACK_MS).at(-1) ?? null;
}
