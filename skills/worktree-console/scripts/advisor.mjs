#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  ANSWERS,
  BACKTEST,
  FREE_PREDICTIONS,
  HISTORY,
  MARKS,
  PREDICTIONS,
  PRINCIPLE_LABEL,
  STATE,
  advisorHome,
  advisorReady,
  answerLines,
  appendRecord,
  consoleLogDir,
  isUsed,
  justAnswered,
  linesAt,
  loadPredictions,
  predictTimeoutMs,
  readJsonAt,
  readRecords,
  removeRecord,
  sameText,
  usedPredictions,
  withLock,
  writeWhole,
} from "./advice.mjs";
import { initRecords, migrateCommand } from "./advisor-move.mjs";
import { QUESTION_HEAD, URGENT, irreversible, isSheet, isUndecided, urgentOf } from "./urgency.mjs";

export { QUESTION_HEAD, URGENT, advisorHome, isSheet, isUndecided, loadPredictions, predictTimeoutMs, urgentOf };
export const PRINCIPLES = ["不可逆", "沒有前例", "未定題"];
export const KINDS = ["text", "menu", "done", "auth"];
export const DEFAULT_CONFIG = { window: 8, need: 7, missLimit: 2, overrideLimit: 1, markTtlSeconds: 180 };

const SELF = fileURLToPath(import.meta.url);
const CONFIG = "config.json";

// Old predictions put these under principle; they now go through the trial like any other question.
const RELEASED = new Set(["範圍與目標", "產品行為"]);

const file = (name) => path.join(advisorHome(), name);
const consoleHome = () => process.env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console");
const devFlowHome = () => process.env.SARA_DEV_FLOW_HOME || path.join(os.homedir(), ".sara-dev-flow");

// The trial's switch: without a readable automation.json nothing below that records, predicts free questions or reports starts.
export function readAutomation() {
  const v = readJsonAt(path.join(consoleHome(), "automation.json"));
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const list = (x) => (Array.isArray(x) ? x.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()) : []);
  const day = (x) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
  return {
    version: Number(v.version) || 1,
    trial: { from: day(v.trial?.from), until: day(v.trial?.until), predictFree: v.trial?.predictFree === true },
    batch: { enabled: v.batch?.enabled === true },
    actions: { auto: list(v.actions?.auto), batch: list(v.actions?.batch), ask: list(v.actions?.ask) },
  };
}

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file(name), "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(name, value) {
  fs.writeFileSync(file(name), `${JSON.stringify(value, null, 2)}\n`);
}

export const readLines = (name) => readRecords(name);

export function appendLine(name, value) {
  appendRecord(advisorHome(), name, value);
  if (name === ANSWERS) refreshState();
}

export function readConfig() {
  const raw = readJson(CONFIG, {});
  const out = { ...DEFAULT_CONFIG };
  for (const key of Object.keys(DEFAULT_CONFIG)) {
    const v = Number(raw?.[key]);
    if (Number.isFinite(v) && v > 0) out[key] = v;
  }
  return out;
}

export const newId = (prefix = "a") => `${prefix}${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36).padStart(2, "0")}`;

// Judgements arrive later as their own lines; fold them into the answer they point at.
export function loadAnswers() {
  const lines = answerLines();
  const judged = new Map(lines.filter((l) => l.event === "judge").map((l) => [l.ref, l.hit]));
  return lines
    .filter((l) => l.event === "answer")
    .map((l) => backfill(judged.has(l.id) ? { ...l, hit: judged.get(l.id) } : l));
}

// An answer once held back as 範圍與目標 or 產品行為 joins its type's trial when it was a bare option letter the prediction can be checked against.
export function backfill(r) {
  if (r.trial !== false || r.predictionStatus !== "ready" || !RELEASED.has(r.principle) || r.kind === "done" || !["console", "tab"].includes(r.source)) return r;
  if (principleOf({ question: r.question, precedent: r.precedent })) return r;
  const hit = letterHit(r.prediction, r.answer);
  return hit === null ? r : { ...r, principle: null, trial: true, hit, backfilled: true };
}

// The type modes the trial report reads; rewritten whenever an answer is written.
export function refreshState() {
  if (!advisorReady()) return;
  try {
    ensureHome();
    const records = loadAnswers();
    const types = Object.fromEntries(knownTypes(records).map((t) => [t, typeState(records, t).mode]));
    writeJson(STATE, { script: SELF, types, at: new Date().toISOString() });
  } catch {}
}

// Replays one question type's records in order; changing config.json changes the result on the next read.
export function typeState(records, type, config = readConfig()) {
  let mode = "trial";
  let window = [];
  let misses = 0;
  let overrides = 0;
  for (const r of records) {
    if (r.type !== type || r.source === "import") continue;
    if (r.source === "override") {
      if (mode === "open" && ++overrides >= config.overrideLimit) {
        mode = "trial";
        window = [];
        misses = 0;
        overrides = 0;
      }
      continue;
    }
    if (mode !== "trial" || r.trial !== true || typeof r.hit !== "boolean") continue;
    window.push(r.hit);
    misses = r.hit ? 0 : misses + 1;
    if (misses >= config.missLimit) {
      window = [];
      misses = 0;
      continue;
    }
    window = window.slice(-config.window);
    if (window.length >= config.window && window.filter(Boolean).length >= config.need) {
      mode = "open";
      window = [];
      overrides = 0;
    }
  }
  return { type, mode, hits: window.filter(Boolean).length, count: window.length, window: config.window, need: config.need };
}

// Only 不可逆, 沒有前例 and a dev-flow undecided item keep a question from the trial; a batch sheet now goes through it like any other.
export function principleOf({ principle, question, precedent, tier = null, undecided = false }) {
  if (principle === "未定題" || undecided || isUndecided(question)) return "未定題";
  if (principle === "不可逆" || ["batch", "ask"].includes(tier) || irreversible(question)) return "不可逆";
  if (principle === "沒有前例" || !precedent) return "沒有前例";
  return null;
}

// leave: suggestion only; trial: the answer is checked against the prediction for its type's hit rate. Answering for the user is worktree-console's, by urgency.
export function decide({ kind, principle = null }) {
  if (kind === "auth") return "skip";
  if (kind === "free") return "none";
  if (PRINCIPLES.includes(principle) || kind === "done") return "leave";
  return "trial";
}

// The words of the option an a／b／c answer picks, so the countdown line says what will be sent.
export function optionMeaning(question, answer) {
  const picked = String(answer ?? "").trim().toLowerCase().match(/^[a-z](?:\s*[、,，/和與]\s*[a-z])*(?![a-z])/)?.[0];
  if (!picked) return null;
  const options = new Map();
  for (const line of String(question ?? "").split("\n")) {
    const m = line.replace(/\*\*/g, "").match(/^\s*(?:[-*]\s*)?([a-z])[.)、]\s*(.+)$/i);
    if (m && !options.has(m[1].toLowerCase())) options.set(m[1].toLowerCase(), m[2].split(/[：:]/)[0].trim());
  }
  const words = [...picked.matchAll(/[a-z]/g)].map((x) => options.get(x[0])).filter(Boolean);
  return words.length ? words.join("、") : null;
}

export function childSuggestion(question) {
  const lines = String(question ?? "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i].match(/^\s*(?:\*\*)?建議(?:\*\*)?[:：]\s*(.+)$/);
    if (m) return m[1].trim();
  }
  const rec = String(question ?? "").match(/([^\n|]*)\((?:Recommended|建議)\)/);
  return rec ? rec[1].trim() : null;
}

const FREE_MAX = 4000;

// A reply with a ？ or ? line outside fenced code, block quotes and tables is a free-form question (the board's 💬 rule); its tail is the question.
export function freeQuestion(text) {
  let fenced = false;
  let asks = false;
  for (const line of String(text ?? "").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || /^\s*>/.test(line) || /^\s*\|/.test(line)) continue;
    if (/[?？]/.test(line)) asks = true;
  }
  if (!asks) return null;
  const chars = Array.from(String(text).trim());
  return chars.slice(-FREE_MAX).join("");
}

export function questionPart(text) {
  const s = String(text ?? "");
  const all = [...s.matchAll(new RegExp(QUESTION_HEAD.source, "g"))];
  if (all.length === 0) return null;
  return s.slice(all[all.length - 1].index).trim();
}

const bigrams = (text) => {
  const s = String(text ?? "").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
  const set = new Set();
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
};

export function similarity(a, b) {
  const x = bigrams(a);
  const y = bigrams(b);
  if (x.size === 0 || y.size === 0) return 0;
  let both = 0;
  for (const g of x) if (y.has(g)) both++;
  return both / Math.sqrt(x.size * y.size);
}

export function allRecords() {
  return [...readLines(HISTORY), ...loadAnswers()].filter((r) => r.question && r.answer);
}

export function similar(question, limit = 5) {
  return allRecords()
    .map((r) => ({ r, score: similarity(question, r.question) }))
    .filter((x) => x.score > 0.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

const oneLine = (s, n) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return Array.from(t).length > n ? `${Array.from(t).slice(0, n).join("")}…` : t;
};

const headline = (q) => oneLine(String(q ?? "").replace(/\*\*/g, ""), 40);

export function precedentText(r) {
  return `「${headline(r.question)}」你回「${oneLine(r.answer, 30)}」`;
}

export function findRecord(id) {
  return allRecords().find((r) => r.id === id) ?? null;
}

export function suggestionText({ tag, answer, reason, precedent, principle, mode, state }) {
  const why = precedent ? `前例：${precedentText(precedent)}` : "前例：沒有";
  const lines = [`[${tag}] 建議：${answer}，${reason}（${why}）`];
  if (PRINCIPLES.includes(principle)) lines.push(`原則性（${PRINCIPLE_LABEL[principle]}），留給你決定。`);
  else if (mode === "leave") lines.push("回覆完畢只給建議，不代回。");
  return lines.join("\n");
}

// The snapshots never go into git; the folder itself is only made by `init` and `migrate`.
export function ensureHome() {
  const dir = advisorHome();
  const ignore = path.join(dir, ".gitignore");
  const ignored = fs.existsSync(ignore) ? fs.readFileSync(ignore, "utf8") : "";
  const missing = [MARKS, STATE].filter((n) => !ignored.split("\n").includes(n));
  if (missing.length) fs.writeFileSync(ignore, `${ignored}${ignored && !ignored.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`);
  return dir;
}

// The console marks a worktree right before it sends, so the child's hook does not record that answer a second time.
export function mark({ path: target, handle }) {
  withLock(advisorHome(), () => {
    const marks = readJson(MARKS, {});
    marks[target] = { handle: handle ?? null, at: Date.now() };
    writeJson(MARKS, marks);
  });
}

export function takeMark({ path: target, handle }, now = Date.now(), config = readConfig()) {
  if (!readJson(MARKS, null)?.[target]) return false;
  const m = withLock(advisorHome(), () => {
    const marks = readJson(MARKS, {});
    const mine = marks[target];
    delete marks[target];
    writeJson(MARKS, marks);
    return mine;
  });
  if (!m) return false;
  if (m.handle && handle && m.handle !== handle) return false;
  return now - m.at <= config.markTtlSeconds * 1000;
}

// --- predictions: made in the background when a child session stops on a question, before anyone has answered ---

// The newest prediction for a worktree that no answer has used yet; `tag` is the fallback when the console has no path.
export function openPrediction({ path: target, tag, question, kind } = {}, answers = loadAnswers()) {
  const used = usedPredictions(answers);
  const open = loadPredictions().filter((p) => !isUsed(p, used) && (target ? p.path === target : !!tag && p.tag === tag));
  if (question !== undefined) {
    const same = open.filter((p) => sameText(p.question, question));
    if (same.length) return same.at(-1);
  }
  return open.filter((p) => !kind || p.kind === kind).at(-1) ?? null;
}

// Starts one prediction unless the same worktree already has an open one for the same question (a handoff reposts it verbatim).
// turn: the child's whole last message; an undecided line anywhere in it marks every question in it.
export function startPrediction({ path: target, handle = null, sessionId = null, tag = null, repo = null, kind, question, turn = null }, { run = true } = {}) {
  const { id, fresh } = withLock(advisorHome(), () => {
    const at = new Date().toISOString();
    const same = openPrediction({ path: target, question });
    if (same && sameText(same.question, question)) {
      appendLine(predictionFile(same), { event: "repost", ref: same.id, at, sessionId, handle });
      return { id: same.id, fresh: false };
    }
    const id = newId("p");
    const undecided = isUndecided(turn) || isUndecided(question);
    appendLine(kind === "free" ? FREE_PREDICTIONS : PREDICTIONS, { event: "start", id, at, path: target, handle, sessionId, tag, repo, kind, question, childSuggestion: childSuggestion(question), ...(undecided ? { undecided: true } : {}) });
    return { id, fresh: true };
  });
  if (fresh && run) background(["predict", "--id", id]);
  return { id, fresh };
}

const predictionFile = (p) => (p?.kind === "free" ? FREE_PREDICTIONS : PREDICTIONS);

// The open free-form prediction whose question the child's last turn ends with; a stale one from an earlier turn does not match.
export function openFree({ path: target, text }, answers = loadAnswers()) {
  if (!target || !text) return null;
  const used = usedPredictions(answers);
  const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
  const turn = norm(text);
  return loadPredictions().filter((p) => p.kind === "free" && p.path === target && !isUsed(p, used) && norm(p.question) && turn.endsWith(norm(p.question))).at(-1) ?? null;
}

export function background(args) {
  const child = spawn(process.execPath, [SELF, ...args], { detached: true, stdio: "ignore", cwd: os.tmpdir() });
  child.unref();
}

// What an answer record says about the prediction it answered: only one finished before the answer counts.
export function predictionFields(p, now = Date.now()) {
  if (!p) return { predictionId: null, predictionStatus: "none", prediction: null };
  const base = { predictionId: p.id, kind: p.kind ?? null, question: p.question ?? null, childSuggestion: p.childSuggestion ?? null, ...(isSheet(p.question) ? { format: FORMAT.sheet } : {}) };
  if (p.status === "ready" && Date.parse(p.readyAt) <= now) {
    return { ...base, predictionStatus: "ready", predictedAt: p.readyAt, prediction: p.answer, reason: p.reason ?? null, type: p.type, principle: principleOf(p), precedent: p.precedent ?? null };
  }
  return { ...base, predictionStatus: p.status === "failed" ? "failed" : "late", prediction: null };
}

// trial: the answer counts toward its type's trial; auto: an open type's question, still checked against the prediction (after a cancelled countdown).
export function modeFor(fields, records = loadAnswers()) {
  if (fields.predictionStatus !== "ready") return null;
  return decide({ kind: fields.kind, principle: fields.principle, state: typeState(records, fields.type) });
}

export const trialFor = (fields, records) => modeFor(fields, records) === "trial";

function realpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function mainCheckout(dir) {
  const r = spawnSync("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" });
  return r.status === 0 ? path.dirname(r.stdout.trim()) : null;
}

function branchOf(dir) {
  const r = spawnSync("git", ["-C", dir, "branch", "--show-current"], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : "";
}

// A v2／v3 dev-flow run folder: <SARA_DEV_FLOW_HOME>/<repo>/<branch with / as ->/.
export function flowDir({ path: target, repo = null, main = undefined, branch = undefined }) {
  const m = main === undefined ? (target ? mainCheckout(target) : null) : main;
  const b = branch === undefined ? (target ? branchOf(target) : "") : branch;
  const name = repo || (m ? path.basename(m) : null);
  if (!name || !b) return null;
  return path.join(devFlowHome(), name, b.replace(/\//g, "-"));
}

export function goalFiles({ path: target, tag, repo = null }) {
  const main = target ? mainCheckout(target) : null;
  if (!main) return { found: null, others: [], dir: null };
  const dir = path.join(main, ".goals");
  const branch = target ? branchOf(target) : "";
  const tail = branch.split("/").pop() ?? "";
  const names = [...new Set([tag, tail, tail.replace(/^[a-z]+-\d+-/i, ""), path.basename(target)].filter(Boolean))];
  let found = names.map((n) => path.join(dir, `${n}.md`)).find((p) => fs.existsSync(p)) ?? null;
  if (!found) {
    const flow = flowDir({ path: target, repo, main, branch });
    if (flow && fs.existsSync(path.join(flow, "goal.md"))) found = path.join(flow, "goal.md");
  }
  let others = [];
  try {
    others = fs.readdirSync(dir).filter((f) => f.endsWith(".md")).map((f) => path.join(dir, f)).filter((p) => p !== found);
  } catch {}
  return { found, others, dir };
}

function readQuestion(values) {
  if (values.question === "-") return fs.readFileSync(0, "utf8");
  return values.question ?? "";
}

function out(text, code = 0) {
  if (text) console.log(text);
  process.exit(code);
}

function fail(text) {
  console.error(text);
  process.exit(1);
}

function knownTypes(records) {
  return [...new Set(records.filter((r) => r.type && r.source !== "import").map((r) => r.type))];
}

function context(values) {
  const question = readQuestion(values);
  const records = loadAnswers();
  const lines = [];
  const goals = goalFiles({ path: values.path, tag: values.tag, repo: values.repo });
  lines.push(goals.found ? `目標檔：${goals.found}` : `目標檔：找不到${goals.dir ? `（${goals.dir} 底下沒有 ${values.tag}.md）` : ""}`);
  if (!goals.found && goals.others.length) lines.push(`其他目標檔：${goals.others.map((p) => path.basename(p)).join("、")}`);
  const types = knownTypes(records);
  lines.push("題型狀態：");
  if (types.length === 0) lines.push("- （還沒有）");
  for (const t of types) {
    const s = typeState(records, t);
    lines.push(`- ${t}：${s.mode === "open" ? "已開放代回" : `試用中，最近 ${s.count} 題猜中 ${s.hits}`}`);
  }
  const unjudged = records.filter((r) => r.trial && typeof r.hit !== "boolean");
  if (unjudged.length) {
    lines.push("待判定（跑 judge）：");
    for (const r of unjudged) lines.push(`- ${r.id} [${r.tag ?? "?"}] 預測「${oneLine(r.prediction, 20)}」，你回「${oneLine(r.answer, 30)}」`);
  }
  const near = similar(question);
  lines.push("相似的過去回答（前例只能從這裡挑，帶 --precedent <id>）：");
  if (near.length === 0) lines.push("- （沒有）");
  for (const { r, score } of near) {
    lines.push(`- ${r.id}（${score.toFixed(2)}，${r.type ?? "未分型"}）「${headline(r.question)}」子 session 建議：${oneLine(r.childSuggestion ?? "—", 20)}；你回：${oneLine(r.answer, 40)}`);
  }
  out(lines.join("\n"));
}

// Only ⏸ 回覆完畢 is still suggested by the console itself; it is never recorded as a prediction.
function suggest(values) {
  const { tag, kind, type, answer, reason } = values;
  if (!tag || !KINDS.includes(kind)) fail(`用法：advisor.mjs suggest --tag <代號> --kind done|auth --type <題型> --answer <下一步> --reason <理由> [--precedent <id>] [--principle ${PRINCIPLES.join("|")}] [--question -]`);
  if (kind === "auth") out(JSON.stringify({ mode: "skip", text: "" }));
  if (kind !== "done") fail("文字題與選單題的建議由子 session 的 Stop hook 產生，改跑 advisor.mjs suggestion --tag <代號> --path <path>");
  if (!type || !answer || !reason) fail("suggest 需要 --type、--answer、--reason");
  if (values.principle && !PRINCIPLES.includes(values.principle)) fail(`--principle 只收：${PRINCIPLES.join("、")}`);
  const question = readQuestion(values);
  const precedent = values.precedent ? findRecord(values.precedent) : null;
  if (values.precedent && !precedent) fail(`紀錄裡沒有 ${values.precedent}：前例只能用 context 列出的 id`);
  const principle = principleOf({ principle: values.principle, question, precedent });
  out(JSON.stringify({ mode: "leave", text: suggestionText({ tag, answer, reason, precedent, principle, mode: "leave" }) }));
}

const sleepMs = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const POLL_MS = () => Number(process.env.ADVISOR_POLL_MS) || 2000;

function findOpen(values) {
  return openPrediction({ path: values.path ? realpath(values.path) : null, tag: values.tag });
}

// The Stop hook's prediction as the console pastes it: `wait` while it is still running (rerun with --wait <秒> in the background), `none` when it failed or ran out of time.
function suggestion(values) {
  const { tag } = values;
  if (!tag) fail("用法：advisor.mjs suggestion --tag <代號> --path <path> [--wait <秒>]");
  const deadline = Date.now() + Number(values.wait ?? 0) * 1000;
  let p = findOpen(values);
  if (p?.kind === "free") out(JSON.stringify({ mode: "none", text: `[${tag}] 這題沒有建議` }));
  while (p?.status === "pending" && Date.now() < deadline) {
    sleepMs(POLL_MS());
    p = findOpen(values);
  }
  if (p?.status === "pending" && !values.wait) out(JSON.stringify({ mode: "wait", text: "" }));
  if (!p || p.status !== "ready") out(JSON.stringify({ mode: "none", text: `[${tag}] 這題沒有建議` }));
  const precedent = p.precedent ? findRecord(p.precedent) : null;
  const state = typeState(loadAnswers(), p.type);
  const principle = principleOf(p);
  const mode = decide({ kind: p.kind, principle, state });
  out(JSON.stringify({ mode, text: suggestionText({ tag, answer: p.answer, reason: p.reason, precedent, principle, mode, state }) }));
}

function recordFrom(p, extra) {
  return {
    id: newId(),
    ts: new Date().toISOString(),
    event: "answer",
    tag: p.tag ?? null,
    repo: p.repo ?? null,
    path: p.path ?? null,
    sessionId: p.sessionId ?? null,
    kind: p.kind ?? null,
    type: p.type ?? null,
    principle: p.principle ?? null,
    question: p.question ?? null,
    childSuggestion: p.childSuggestion ?? null,
    prediction: p.prediction ?? null,
    precedent: p.precedent ?? null,
    ...extra,
  };
}

// One answer, with whatever the Stop hook predicted for that question before it was given.
export function answerRecord(p, { source, answer, tag = null, path: target = null, sessionId = null, now = Date.now() }) {
  const fields = predictionFields(p, now);
  return recordFrom({ tag: p?.tag ?? tag, repo: p?.repo, path: p?.path ?? target, sessionId: sessionId ?? p?.sessionId, ...fields }, { ...fields, source, answer, trial: trialFor(fields), hit: null });
}

// The answer the hook saw typed in the child's own tab; false when the same answer was recorded moments ago.
export function recordTab(record) {
  return withLock(advisorHome(), () => {
    if (justAnswered(answerLines(), record)) return false;
    appendLine(ANSWERS, record);
    return true;
  });
}

const AUTO_GUARD_MS = 60 * 1000;

function answer(values) {
  const { tag } = values;
  if (!tag || !values.answer) fail("用法：advisor.mjs answer --tag <代號> --path <path> --answer <使用者的回答> [--hit yes|no]");
  ensureHome();
  const target = values.path ? realpath(values.path) : null;
  const p = findOpen(values);
  const recent = values.force ? null : loadAnswers().findLast((r) => r.source === "auto" && (target ? r.path === target : r.tag === tag) && Date.now() - Date.parse(r.ts) < AUTO_GUARD_MS);
  if (recent) fail(`[${tag}] ${Math.round((Date.now() - Date.parse(recent.ts)) / 1000)} 秒前已代回「${oneLine(recent.answer, 30)}」（${headline(recent.question)}），子 session 可能已經在下一題，這次回答沒記也沒送。確定要送給它現在的題目就加 --force 重跑`);
  const record = answerRecord(p, { source: "console", answer: values.answer, tag, path: target });
  if (record.trial) {
    const hit = values.hit ? values.hit === "yes" : quickHit(record.prediction, values.answer);
    if (values.hit && !["yes", "no"].includes(values.hit)) fail("--hit 只收 yes|no");
    if (hit === null) fail(`[${tag}] 這題有預測，要帶 --hit yes|no（回答與預測「${record.prediction}」同選項或同意思才算 yes）`);
    record.hit = hit;
  }
  appendLine(ANSWERS, record);
  if (typeof record.hit !== "boolean") judgeTab(record);
  mark({ path: p?.path ?? target ?? `tag:${tag}`, handle: p?.handle ?? values.handle });
  out("");
}

// worktree-console answers a non-urgent question for the user and records it here first; no type has to be open for it.
function auto(values) {
  out(withLock(advisorHome(), () => recordAuto(values)));
}

function recordAuto(values) {
  const { tag } = values;
  const p = values.prediction ? openById(values.prediction) : findOpen(values);
  const fields = predictionFields(p);
  if (!p || p.status !== "ready" || p.kind === "free") fail(`[${tag}] 這題沒有可用的預測，不能代回`);
  const urgent = p.undecided || isUndecided(p.question) ? URGENT[4] : urgentOf(p.question, p.urgent ?? null);
  if (urgent) fail(`[${tag}] 這題是緊急題（${urgent}），不能代回`);
  ensureHome();
  appendLine(ANSWERS, recordFrom({ tag: p.tag ?? tag, repo: p.repo, path: p.path, sessionId: p.sessionId, ...fields }, { ...fields, source: "auto", answer: p.answer, trial: false, hit: null }));
  mark({ path: p.path ?? `tag:${tag}`, handle: p.handle });
  return p.answer;
}

// The prediction worktree-console judged, as long as no answer has used it: a second try at the same question finds nothing.
function openById(id) {
  const used = usedPredictions(loadAnswers());
  return loadPredictions().find((p) => p.ids.includes(id) && !isUsed(p, used)) ?? null;
}

// A failed send: take back the record and the mark; the prediction it used is open again, so the question goes to the user as usual.
function undo(values) {
  const { tag } = values;
  readRecords(ANSWERS);
  withLock(advisorHome(), () => {
    const ids = values.prediction ? (loadPredictions().find((p) => p.ids.includes(values.prediction))?.ids ?? [values.prediction]) : null;
    const r = removeRecord(advisorHome(), ANSWERS, (l) => l.event === "answer" && l.tag === tag && (!ids || (l.source === "auto" && ids.includes(l.predictionId))));
    if (!r) fail(`[${tag}] 沒有可撤回的紀錄`);
    const marks = readJson(MARKS, {});
    delete marks[r.path ?? `tag:${tag}`];
    writeJson(MARKS, marks);
    refreshState();
  });
  out("");
}

function override(values) {
  const { tag } = values;
  if (!tag || !values.answer) fail("用法：advisor.mjs override --tag <代號> --answer <改正後的回答> [--question <第幾題>]");
  const n = values.question ? String(values.question).match(/\d+/)?.[0] : null;
  const asked = (r) => !n || new RegExp(`第\\s*${n}\\s*題`).test(String(r.question ?? ""));
  const last = loadAnswers().findLast((r) => r.tag === tag && r.source === "auto" && asked(r));
  if (!last) fail(n ? `[${tag}] 沒有第 ${n} 題的代回紀錄` : `[${tag}] 沒有代回紀錄可以改`);
  ensureHome();
  appendLine(ANSWERS, recordFrom(last, { source: "override", ref: last.id, answer: values.answer, prediction: last.answer, trial: false, hit: false }));
  mark({ path: last.path ?? `tag:${tag}`, handle: values.handle });
  const s = typeState(loadAnswers(), last.type);
  out(`${last.type}：${s.mode === "open" ? "仍開放代回" : `退回試用，計數 ${s.count}`}`);
}

// The user's review of an answer given for them: passed counts as a hit, changed as a miss.
function verdict(values) {
  if (!values.prediction || !["yes", "no"].includes(values.hit)) fail("用法：advisor.mjs verdict --prediction <預測 id> --hit yes|no");
  const ids = loadPredictions().find((p) => p.ids.includes(values.prediction))?.ids ?? [values.prediction];
  const r = loadAnswers().findLast((x) => ids.includes(x.predictionId) && x.source === "auto");
  if (!r) fail(`沒有用預測 ${values.prediction} 代回的紀錄`);
  appendLine(ANSWERS, { id: newId("j"), ts: new Date().toISOString(), event: "judge", ref: r.id, hit: values.hit === "yes", by: "review" });
  out("");
}

function judge(values) {
  if (!values.id || !["yes", "no"].includes(values.hit)) fail("用法：advisor.mjs judge --id <紀錄 id> --hit yes|no");
  const r = loadAnswers().find((x) => x.id === values.id);
  if (!r) fail(`紀錄裡沒有 ${values.id}`);
  appendLine(ANSWERS, { id: newId("j"), ts: new Date().toISOString(), event: "judge", ref: values.id, hit: values.hit === "yes" });
  out("");
}

function state() {
  refreshState();
  const records = loadAnswers();
  const types = knownTypes(records);
  const lines = types.map((t) => {
    const s = typeState(records, t);
    return `${t}：${s.mode === "open" ? "已開放代回" : `試用中，最近 ${s.count} 題猜中 ${s.hits}（門檻 ${s.window} 題中 ${s.need}）`}`;
  });
  if (lines.length === 0) lines.push("還沒有任何題型紀錄");
  const late = records.filter((r) => r.predictionStatus === "late").length;
  if (late) lines.push(`預測沒趕上 ${late} 題（你在預測完成前就回答了，不算進任何題型的猜中率）`);
  const backtested = backtestSummary(readLines(BACKTEST));
  if (backtested.length) lines.push("歷史回測（只供參考，不影響代回）：", ...backtested.map((s) => `- ${summaryLine(s)}`));
  out(lines.join("\n"));
}

// --- history import ---

export function transcriptEntries(text) {
  return text.split("\n").flatMap((l) => {
    if (!l.trim()) return [];
    try {
      const e = JSON.parse(l);
      return e && (e.type === "user" || e.type === "assistant") && e.message ? [e] : [];
    } catch {
      return [];
    }
  });
}

export function userText(e) {
  if (e.type !== "user" || e.isMeta) return null;
  const c = e.message.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c) || c.some((b) => b.type === "tool_result")) return null;
  const t = c.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  return t || null;
}

export function assistantText(e) {
  if (e.type !== "assistant" || !Array.isArray(e.message.content)) return null;
  const t = e.message.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  return t || null;
}

export const watcherText = (t) => /^（中控台自動/.test(String(t ?? "").trim());

export const systemText = (t) => /^<(?:agent-message|task-notification|command-name>|local-command-)/.test(String(t ?? "").trim());

export function menuText(input) {
  const qs = input?.questions ?? [];
  return qs
    .map((q) => [q.question, ...(q.options ?? []).map((o, i) => `${String.fromCharCode(97 + i)}. ${o.label}${o.description ? `：${o.description}` : ""}`)].join("\n"))
    .join("\n\n");
}

// Text the child said since the user's last real message, skipping the console's keepalive exchanges.
export function lastAssistantTurn(entries, { skipPrompt } = {}) {
  let turn = [];
  let skipping = false;
  let menu = null;
  for (const e of entries) {
    const u = userText(e);
    if (u !== null) {
      if (watcherText(u)) {
        skipping = true;
        continue;
      }
      if (systemText(u)) continue;
      if (skipPrompt !== undefined && u.trim() === String(skipPrompt).trim()) continue;
      turn = [];
      menu = null;
      skipping = false;
      continue;
    }
    if (e.type !== "assistant") continue;
    if (skipping) continue;
    const t = assistantText(e);
    if (t) turn.push(t);
    for (const b of e.message.content ?? []) if (b.type === "tool_use" && b.name === "AskUserQuestion") menu = b.input;
  }
  return { text: turn.join("\n\n"), menu };
}

const ts = (e) => Date.parse(e.timestamp ?? "") || 0;

export function questionBefore(entries, event) {
  const at = Date.parse(event.ts);
  if (event.via === "menu") {
    let found = null;
    for (const e of entries) {
      if (ts(e) > at + 5000) break;
      for (const b of e.type === "assistant" ? e.message.content ?? [] : []) if (b.type === "tool_use" && b.name === "AskUserQuestion") found = b.input;
    }
    return found ? menuText(found) : null;
  }
  const idx = entries.findIndex((e) => {
    const u = userText(e);
    return u !== null && !watcherText(u) && ts(e) >= at - 15000 && ts(e) <= at + 180000;
  });
  if (idx <= 0) return null;
  const { text } = lastAssistantTurn(entries.slice(0, idx));
  return text || null;
}

export function guessType({ question, kind }) {
  const q = String(question ?? "").split("\n").find((l) => l.trim()) ?? "";
  if (kind === "done") return "下一步指令";
  if (/測試|commit|push|定稿|繼續|下一步|交棒|跑一次|驗證|review|合併/i.test(q)) return "流程關卡";
  if (/做法|方案|實作|架構|用哪|改成|寫法|拆成|演算法|格式|欄位/.test(q)) return "技術做法選擇";
  return "照不照子 session 建議";
}

function transcriptPaths(sessionId, dirs) {
  const out = [];
  for (const dir of dirs) {
    const direct = path.join(dir, `${sessionId}.jsonl`);
    if (fs.existsSync(direct)) out.push(direct);
    let subs = [];
    try {
      subs = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory());
    } catch {}
    for (const s of subs) {
      const p = path.join(dir, s.name, `${sessionId}.jsonl`);
      if (fs.existsSync(p)) out.push(p);
    }
  }
  return out;
}

export function importHistory({ logDir, transcriptDirs }) {
  let files = [];
  try {
    files = fs.readdirSync(logDir).filter((f) => f.endsWith(".jsonl")).sort();
  } catch {}
  const events = files.flatMap((f) =>
    fs.readFileSync(path.join(logDir, f), "utf8").split("\n").flatMap((l) => {
      try {
        const e = JSON.parse(l);
        return e.event === "answer" && e.answer && e.via !== "permission" ? [e] : [];
      } catch {
        return [];
      }
    }),
  );
  const bySession = new Map();
  for (const e of events) {
    if (!bySession.has(e.sessionId)) bySession.set(e.sessionId, []);
    bySession.get(e.sessionId).push(e);
  }
  const records = [];
  let missing = 0;
  let n = 0;
  for (const [sessionId, list] of bySession) {
    const sources = sessionId ? transcriptPaths(sessionId, transcriptDirs) : [];
    const entrySets = sources.map((p) => transcriptEntries(fs.readFileSync(p, "utf8")));
    for (const e of list) {
      let question = null;
      for (const entries of entrySets) {
        question = questionBefore(entries, e);
        if (question) break;
      }
      if (!question) {
        missing++;
        continue;
      }
      const kind = e.via === "menu" ? "menu" : QUESTION_HEAD.test(question) ? "text" : "done";
      const q = kind === "text" ? questionPart(question) : question;
      records.push({
        id: `h${++n}`,
        ts: e.ts,
        event: "answer",
        source: "import",
        tag: e.ticket ?? null,
        repo: e.repo ?? null,
        sessionId: sessionId ?? null,
        kind,
        question: q,
        childSuggestion: e.suggestion ?? childSuggestion(q),
        answer: e.answer,
        type: guessType({ question: q, kind }),
      });
    }
  }
  return { records, total: events.length, missing };
}

function runImport(values) {
  const logDir = values["log-dir"] ?? path.join(os.homedir(), ".worktree-console");
  const transcriptDirs = values.transcripts?.length
    ? values.transcripts
    : [path.join(logDir, "transcripts"), path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects")];
  ensureHome();
  const { records, total, missing } = importHistory({ logDir, transcriptDirs });
  withLock(advisorHome(), () => writeWhole(file(HISTORY), records.map((r) => `${JSON.stringify(r)}\n`).join("")));
  out(`匯入 ${records.length} 筆（回答事件 ${total} 筆，找不到題目原文 ${missing} 筆）：${file(HISTORY)}`);
}

// --- backtest: hide each imported answer, predict from what existed before it, compare ---

export function earlierPrecedents(history, target, limit = 5) {
  const at = Date.parse(target.ts) || 0;
  return history
    .filter((r) => r.id !== target.id && (Date.parse(r.ts) || 0) < at)
    .map((r) => ({ r, score: similarity(target.question, r.question) }))
    .filter((x) => x.score > 0.05)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.r);
}

export function predictPrompt(target, precedents) {
  const past = precedents.length
    ? precedents.map((r, i) => `${i + 1}. 題目：${oneLine(r.question, 200)}\n   子 session 建議：${oneLine(r.childSuggestion ?? "—", 80)}\n   使用者回答：${oneLine(r.answer, 120)}`).join("\n")
    : "（沒有）";
  return [
    "你在預測一位使用者會怎麼回答 coding agent 的提問。只根據下面的資料，猜他會回什麼。",
    `題目種類：${target.kind === "done" ? "agent 回覆完畢，等使用者下一步指令" : target.kind === "menu" ? "選單題" : "文字題"}`,
    "",
    "題目原文：",
    String(target.question ?? ""),
    "",
    `子 session 自己的建議：${target.childSuggestion ?? "—"}`,
    "",
    "這位使用者更早之前回答過的相似題目：",
    past,
    "",
    "只輸出一行 JSON：{\"prediction\":\"<你猜的回答，選項題用 a、b、c 這類代號，可附一句>\"}",
  ].join("\n");
}

export function judgePrompt(target, prediction) {
  return [
    "判斷預測有沒有猜中使用者的回答。",
    "同選項或同意思算猜中（預測 b、回「b，順便跑測試」算中）；換選項、改寫成別的做法算錯。",
    `題目：${oneLine(target.question, 300)}`,
    `預測：${prediction}`,
    `實際回答：${target.answer}`,
    "只輸出 yes 或 no。",
  ].join("\n");
}

const letters = (s) => {
  const t = String(s ?? "").trim().toLowerCase();
  const m = t.match(/^([a-z0-9])(?:\s*[、,，/和與]\s*([a-z0-9]))*\s*$/);
  return m ? [...t.matchAll(/[a-z0-9]/g)].map((x) => x[0]).sort().join("") : null;
};

// A bare option answer against the prediction's leading option codes ("a，因為…" counts as a); null when either side is worded.
export function letterHit(prediction, answer) {
  const a = letters(answer);
  const lead = String(prediction ?? "").match(/^\s*[a-z](?:\s*[、,，/和與]\s*[a-z])*(?![a-z])/i)?.[0];
  return a && lead ? letters(lead) === a : null;
}

// Bare option codes on both sides are compared directly; anything worded goes to the model.
export function quickHit(prediction, answer) {
  const p = letters(prediction);
  const a = letters(answer);
  if (p && a) return p === a;
  return null;
}

function parsePrediction(text) {
  const m = String(text ?? "").match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const v = JSON.parse(m[0]).prediction;
      if (v) return String(v);
    } catch {}
  }
  return String(text ?? "").trim() || null;
}

export function modelCommand() {
  const custom = process.env.ADVISOR_MODEL_CMD;
  if (custom) return { cmd: "sh", args: ["-c", custom] };
  return { cmd: "claude", args: ["-p", "--model", process.env.ADVISOR_MODEL || "sonnet", "--settings", '{"disableAllHooks":true}'] };
}

function askModel(prompt, timeout = 180000) {
  const { cmd, args } = modelCommand();
  const env = { ...process.env };
  for (const k of ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_TAB_ID", "HERDR_WORKSPACE_ID"]) delete env[k];
  const r = spawnSync(cmd, args, { input: prompt, encoding: "utf8", env, cwd: os.tmpdir(), timeout, killSignal: "SIGKILL" });
  if (r.error?.code === "ETIMEDOUT" || r.signal) return { text: null, error: "timeout" };
  return r.status === 0 ? { text: r.stdout, error: null } : { text: null, error: `exit ${r.status}` };
}

const ask = (prompt) => askModel(prompt).text;

export function backtestOne(target, history) {
  const raw = ask(predictPrompt(target, earlierPrecedents(history, target)));
  const prediction = raw === null ? null : parsePrediction(raw);
  if (!prediction) return { ref: target.id, ts: target.ts, type: target.type, kind: target.kind, prediction: null, answer: target.answer, hit: null };
  let hit = quickHit(prediction, target.answer);
  if (hit === null) {
    const verdict = ask(judgePrompt(target, prediction));
    hit = verdict === null ? null : /^\s*yes/i.test(verdict);
  }
  return { ref: target.id, ts: target.ts, type: target.type, kind: target.kind, prediction, answer: target.answer, hit };
}

export function backtestSummary(results) {
  const by = new Map();
  for (const r of results) {
    if (typeof r.hit !== "boolean") continue;
    const s = by.get(r.type) ?? { type: r.type, count: 0, hits: 0 };
    s.count++;
    if (r.hit) s.hits++;
    by.set(r.type, s);
  }
  return [...by.values()].sort((a, b) => b.count - a.count);
}

const summaryLine = (s) => `${s.type}：回測 ${s.count} 題猜中 ${s.hits}（${Math.round((s.hits / s.count) * 100)}%）`;

function sample(list, n) {
  if (n >= list.length) return list;
  const step = list.length / n;
  return Array.from({ length: n }, (_, i) => list[Math.floor(i * step)]);
}

function backtest(values) {
  const history = readLines(HISTORY).filter((r) => r.question && r.answer);
  if (history.length === 0) fail("還沒有匯入的歷史，先跑 advisor.mjs import");
  const done = new Set(readLines(BACKTEST).filter((r) => typeof r.hit === "boolean").map((r) => r.ref));
  let todo = history.filter((r) => !done.has(r.id) && (!values.type || r.type === values.type));
  todo = values.all ? todo : sample(todo, Number(values.limit ?? 30));
  let failed = 0;
  for (const target of todo) {
    const res = backtestOne(target, history);
    if (typeof res.hit !== "boolean") failed++;
    appendLine(BACKTEST, res);
  }
  const lines = backtestSummary(readLines(BACKTEST)).map(summaryLine);
  out([`這次回測 ${todo.length} 題（模型沒回應或判不出 ${failed} 題）；結果只供參考，不影響代回門檻：`, ...lines].join("\n"));
}

// --- background prediction and judging ---

const GOAL_MAX = 20000;

const ACTION_TIER = { auto: "第一級（可逆，或對外但影響小）", batch: "第二級（批次核可）", ask: "第三級（一律逐題問）" };

export function advicePrompt({ question, kind, childSuggestion: child, goal, near, types, actions = null }) {
  const past = near.length
    ? near.map(({ r }) => `- id ${r.id}（${r.type ?? "未分型"}）題目：${oneLine(r.question, 200)}\n  子 session 建議：${oneLine(r.childSuggestion ?? "—", 80)}\n  使用者回答：${oneLine(r.answer, 120)}`).join("\n")
    : "（沒有）";
  return [
    "你在替一位使用者預測他會怎麼回答 coding agent（子 session）剛提出的題目，並給一句理由。只根據下面的資料判斷，不要讀檔、不要執行任何工具。",
    "",
    "子 session 的目標檔：",
    goal ? goal.slice(0, GOAL_MAX) : "（找不到）",
    "",
    `題目種類：${kind === "menu" ? "選單題" : kind === "free" ? "自由提問（子 session 回覆裡的問句）" : "文字題"}`,
    "題目原文：",
    String(question ?? ""),
    "",
    `子 session 自己的建議：${child ?? "—"}`,
    "",
    `既有題型（能歸進去就用同一個名字，不要新取）：${types.length ? types.join("、") : "（還沒有）"}`,
    "",
    "這位使用者回答過的相似題目（前例只能從這裡挑 id，沒有夠像的就給 null）：",
    past,
    "",
    `urgent 判這則訊息是不是緊急題：只要有一題屬於下面任一類就填那一類的名稱，都不是填 null，判斷不出來填「${URGENT[9]}」：${URGENT.slice(2, 9).join("、")}（不可逆或對外動作＝push、合併、刪資料或 branch、寫 Linear／Slack、改遠端設定；代價高的決定＝方向、範圍、資料寫入、權限）。`,
    "brief 是給使用者事後審核的卡片：題目有幾題就寫幾項，每項 question（這題在問什麼）、plan（照 answer 會怎麼做）、impact（會影響到哪裡），每欄一句白話、40 字內、不寫程式碼。",
    "",
    "principle 只判一種：題目要做會離開本機或刪資料的動作（push、合併、刪資料或 branch、寫 Linear／Slack／MR）就填 \"不可逆\"，否則 null。定稿、動工、開工、開 worktree、本機 commit、跑測試都不算。",
    "",
    ...(actions
      ? [
          "change 填 0～100 的整數：使用者不照你這個 answer 回答的機率。",
          "action 填這題要做的動作代號，只能從下表挑一個；不是要做動作的題就填 null：",
          ...Object.entries(ACTION_TIER).map(([k, label]) => `- ${label}：${actions[k]?.length ? actions[k].join("、") : "（沒有）"}`),
          "",
          "只輸出一行 JSON：{\"answer\":\"<選項題只寫 a、b、c 代號，可複選寫 a、c>\",\"reason\":\"<一句理由，30 字內>\",\"type\":\"<題型短名稱>\",\"principle\":null,\"precedent\":null,\"urgent\":null,\"brief\":[{\"question\":\"…\",\"plan\":\"…\",\"impact\":\"…\"}],\"change\":0,\"action\":null}",
        ]
      : ["只輸出一行 JSON：{\"answer\":\"<選項題只寫 a、b、c 代號，可複選寫 a、c>\",\"reason\":\"<一句理由，30 字內>\",\"type\":\"<題型短名稱>\",\"principle\":null,\"precedent\":null,\"urgent\":null,\"brief\":[{\"question\":\"…\",\"plan\":\"…\",\"impact\":\"…\"}]}"]),
  ].join("\n");
}

const BRIEF_MAX = 40;
const fitBrief = (x) => (typeof x === "string" && x.trim() ? Array.from(x.trim()).slice(0, BRIEF_MAX).join("") : null);

export function parseAdvice(text, ids = []) {
  const m = String(text ?? "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  let v;
  try {
    v = JSON.parse(m[0]);
  } catch {
    return null;
  }
  const str = (x) => (typeof x === "string" && x.trim() ? x.trim() : null);
  const answer = str(v?.answer);
  const reason = str(v?.reason);
  const type = str(v?.type);
  if (!answer || !reason || !type) return null;
  const principle = v.principle === "不可逆" ? v.principle : null;
  const precedent = ids.includes(v.precedent) ? v.precedent : null;
  const n = typeof v.change === "string" && v.change.trim() ? Number(v.change) : v.change;
  const change = typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : null;
  const urgent = v.urgent === null || v.urgent === undefined || v.urgent === "" ? null : String(v.urgent).trim();
  const brief = (Array.isArray(v.brief) ? v.brief : [])
    .map((b) => ({ question: fitBrief(b?.question), plan: fitBrief(b?.plan), impact: fitBrief(b?.impact) }))
    .filter((b) => b.question && b.plan && b.impact);
  return { answer, reason: reason.replace(/[。.]$/, ""), type, principle, precedent, change, action: str(v.action), urgent, brief };
}

export const FORMAT = { text: "訪談題", menu: "選單", free: "自由提問", sheet: "批改單" };
export const KEYWORDS = /API|api|權限|後端|欄位|資料|刪|覆蓋|匯入|發行|正式|RDS|客戶|信箱|email|Email|寄|部署|下線|版號|ship|推送|n8n/g;

export function keywordsOf(question) {
  const tail = Array.from(String(question ?? "")).slice(-400).join("");
  return [...new Set(tail.match(KEYWORDS) ?? [])];
}

// A listed verb takes its tier; one not on the list is always asked; no verb but the keyword net hits counts as batch.
export function tierOf(verb, question, actions) {
  if (verb) return ["ask", "batch", "auto"].find((t) => actions?.[t]?.includes(verb)) ?? "ask";
  return irreversible(question) ? "batch" : null;
}

export const stageTimeoutMs = () => Number(process.env.ADVISOR_STAGE_TIMEOUT_MS) || 10000;

// The board's stage for a worktree, asked from this plugin's own console.mjs.
const CONSOLE = fileURLToPath(new URL("./console.mjs", import.meta.url));
export function stageOf(target) {
  if (!target) return { stage: "unknown", stageSource: null };
  try {
    const r = spawnSync(process.execPath, [process.env.ADVISOR_CONSOLE_SCRIPT || CONSOLE, "stage", "--path", target], { encoding: "utf8", cwd: os.tmpdir(), timeout: stageTimeoutMs(), killSignal: "SIGKILL" });
    const v = r.status === 0 ? JSON.parse(String(r.stdout).trim()) : null;
    if (typeof v?.stage === "string" && v.stage.trim()) return { stage: v.stage.trim(), stageSource: typeof v.source === "string" ? v.source : null };
  } catch {}
  return { stage: "unknown", stageSource: null };
}

function trialFields(p, advice, automation) {
  const flow = flowDir({ path: p.path, repo: p.repo });
  return {
    ...stageOf(p.path),
    format: isSheet(p.question) ? FORMAT.sheet : FORMAT[p.kind] ?? null,
    keywords: keywordsOf(p.question),
    change: advice.change,
    verb: advice.action,
    tier: isSheet(p.question) || p.undecided ? null : tierOf(advice.action, p.question, automation.actions),
    flowDir: flow && fs.existsSync(flow) ? flow : null,
  };
}

function predict(values) {
  const p = loadPredictions().find((x) => x.id === values.id);
  if (!p || p.status !== "pending") out("");
  const automation = readAutomation();
  const near = similar(p.question);
  const goals = goalFiles({ path: p.path, tag: p.tag, repo: p.repo });
  let goal = null;
  try {
    goal = goals.found ? fs.readFileSync(goals.found, "utf8") : null;
  } catch {}
  const prompt = advicePrompt({ ...p, goal, near, types: knownTypes(loadAnswers()), actions: automation?.actions ?? null });
  const { text, error } = askModel(prompt, predictTimeoutMs());
  const advice = text === null ? null : parseAdvice(text, near.map(({ r }) => r.id));
  if (!advice) {
    appendLine(predictionFile(p), { event: "fail", ref: p.id, at: new Date().toISOString(), error: error ?? "unparseable" });
    out("");
  }
  const { change, action, urgent, brief, ...base } = advice;
  const extra = automation ? trialFields(p, advice, automation) : {};
  const principle = principleOf({ principle: advice.principle, question: p.question, precedent: advice.precedent, tier: extra.tier, undecided: p.undecided });
  const record = advice.precedent ? findRecord(advice.precedent) : null;
  const precedentText = record ? oneLine(`${String(record.ts ?? record.at ?? "").slice(5, 10).replace("-", "/")} 你回「${oneLine(record.answer, 16)}」`, 40) : null;
  appendLine(predictionFile(p), { event: "done", ref: p.id, at: new Date().toISOString(), ...base, principle, ...extra, urgent: p.undecided ? URGENT[4] : urgentOf(p.question, urgent), brief, precedentText });
  refreshState();
  out("");
}

// An answer given in the child's own tab to a trial question, or to an open type's question after its countdown was cancelled
// (with automation.json, every answer that had a ready prediction): bare option letters are compared here, anything worded goes to the model.
export function judgeTab(record, { run = true } = {}) {
  if (typeof record.prediction !== "string") return;
  if (!(record.trial || modeFor(record) === "auto") && !readAutomation()) return;
  const hit = letterHit(record.prediction, record.answer);
  if (hit !== null) appendLine(ANSWERS, { id: newId("j"), ts: new Date().toISOString(), event: "judge", ref: record.id, hit });
  else if (run) background(["judge-tab", "--id", record.id]);
}

function judgeTabCmd(values) {
  const r = loadAnswers().find((x) => x.id === values.id);
  if (!r || typeof r.hit === "boolean") out("");
  const verdict = askModel(judgePrompt(r, r.prediction), predictTimeoutMs()).text;
  if (verdict !== null && /^\s*(yes|no)/i.test(verdict)) appendLine(ANSWERS, { id: newId("j"), ts: new Date().toISOString(), event: "judge", ref: r.id, hit: /^\s*yes/i.test(verdict) });
  out("");
}

// --- trial: judge every answered question, then report the trial from the records alone (no model calls) ---

const HUMAN = ["console", "tab"];
const H48 = 48 * 3600 * 1000;
const UNDO_WORDS = /改回|重做|(?<!對)不太?對(?!稱|齊|應)|代錯|作廢|重新檢視/;
const CHANGE_WORDS = /改|取代|推翻|重新|作廢|不要/;
const CHANGE_CUT = 50;

// Answers the user gave to a ready prediction that no judgement covers yet; trial answers stay with the console's own judge flow.
export function unjudged(records = loadAnswers()) {
  return records.filter((r) => HUMAN.includes(r.source) && r.predictionStatus === "ready" && typeof r.prediction === "string" && typeof r.hit !== "boolean" && r.trial !== true);
}

function judgeBacklog() {
  const todo = unjudged();
  let byCode = 0;
  let byModel = 0;
  let failed = 0;
  for (const r of todo) {
    let hit = letterHit(r.prediction, r.answer);
    if (hit === null) {
      const verdict = askModel(judgePrompt(r, r.prediction), predictTimeoutMs()).text;
      if (verdict === null || !/^\s*(yes|no)/i.test(verdict)) {
        failed++;
        continue;
      }
      hit = /^\s*yes/i.test(verdict);
      byModel++;
    } else byCode++;
    appendLine(ANSWERS, { id: newId("j"), ts: new Date().toISOString(), event: "judge", ref: r.id, hit });
  }
  const waiting = loadAnswers().filter((r) => r.trial === true && typeof r.hit !== "boolean").length;
  out([`補判 ${todo.length} 題：程式比對 ${byCode} 題、模型判定 ${byModel} 題、判不出 ${failed} 題`, ...(waiting ? [`試用題待判定 ${waiting} 題，照〈猜中〉用 advisor.mjs judge 判`] : [])].join("\n"));
}

const pad2 = (n) => String(n).padStart(2, "0");
export const localDay = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
const dayDate = (day) => {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
};
export const addDays = (day, n) => {
  const d = dayDate(day);
  d.setDate(d.getDate() + n);
  return localDay(d);
};
const daysBetween = (a, b) => Math.round((dayDate(b) - dayDate(a)) / 86400000);
const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : "—");

// The console's waiting stops in the period (🔐 is logged as permission, not waiting), one per tab and stop.
function waitingStops(from, until) {
  const dir = consoleLogDir();
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) >= addDays(from, -1) && f.slice(0, 10) <= addDays(until, 1));
  } catch {}
  const seen = new Set();
  return files.sort().flatMap((f) => linesAt(path.join(dir, f))).filter((e) => {
    if (e.event !== "stop" || e.status !== "waiting" || !e.ts) return false;
    const d = localDay(Date.parse(e.ts));
    if (d < from || d > until) return false;
    const key = `${e.handle ?? e.sessionId}|${e.since ?? e.ts}|${e.question ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const coveredBy = (stop, preds) => {
  const t = Date.parse(stop.ts);
  return preds.some(
    (p) => ((stop.sessionId && p.sessionId === stop.sessionId) || (stop.ticket && p.tag === stop.ticket)) && [p.at, p.seenAt].some((a) => Date.parse(a) >= t - 15 * 60000 && Date.parse(a) <= t + 2 * 60000),
  );
};

const letterSet = (text) => {
  const m = String(text ?? "").trim().match(/^[「"]?\s*([a-z](?:\s*[、,，和與/]\s*[a-z])*)(?![a-z])/i);
  return m ? [...new Set(m[1].toLowerCase().match(/[a-z]/g))].sort().join("") : null;
};

// A goal-change undoes an auto reply only when it is about the same 第 N 題 and does not just record the auto reply's own choice.
export function changesAnswer(e, a) {
  const n = String(a.question ?? "").match(new RegExp(QUESTION_HEAD.source.replace("\\d+", "(\\d+)")))?.[1];
  if (!n) return false;
  const text = `${e.change ?? ""} ${e.user_said ?? ""}`;
  const own = letterSet(a.answer);
  const mentions = [...text.matchAll(new RegExp(`第\\s*${n}\\s*題|(?:^|[\\s（(；;，,])${n}(?=\\s+[a-z](?![a-z]))`, "gi"))];
  for (const m of mentions) {
    const after = text.slice(m.index + m[0].length).replace(/^\s*[（(][^）)]*[）)]/, "").slice(0, 16).split(/[。；;\n]/)[0];
    const picked = letterSet(after.replace(/^[\s:：，,]*(?:改選|選|答|回)?\s*/, ""));
    if (picked && own) {
      if (picked !== own) return true;
    } else if (CHANGE_WORDS.test(after)) return true;
  }
  const ranges = [...text.matchAll(/第\s*(\d+)\s*[～~\-–至到]\s*(\d+)\s*題/g)];
  return ranges.some((r) => Number(r[1]) <= Number(n) && Number(n) <= Number(r[2])) && CHANGE_WORDS.test(text);
}

// What undid an auto reply within 48 hours: 代錯了, the dev-flow ledger's goal-change or reopen, or one of the user's next two answers in that session.
export function overturnOf(a, answers, byId) {
  const t = Date.parse(a.ts);
  const within = (x) => {
    const v = Date.parse(x);
    return v > t && v <= t + H48;
  };
  if (answers.some((r) => r.source === "override" && r.ref === a.id && within(r.ts))) return "代錯了";
  const p = byId.get(a.predictionId);
  const flow = p?.flowDir ?? (a.path && fs.existsSync(a.path) ? flowDir({ path: a.path, repo: a.repo }) : null);
  if (flow && linesAt(path.join(flow, ".local", "ledger.jsonl")).some((e) => within(e.ts) && (e.event === "reopen" || (e.event === "goal-change" && changesAnswer(e, a))))) return "dev-flow 改了目標";
  const same = (r) => (a.sessionId ? r.sessionId === a.sessionId : !!a.path && r.path === a.path);
  const next = answers.filter((r) => HUMAN.includes(r.source) && same(r) && Date.parse(r.ts) > t).sort((x, y) => Date.parse(x.ts) - Date.parse(y.ts)).slice(0, 2);
  if (next.some((r) => within(r.ts) && UNDO_WORDS.test(Array.from(String(r.answer ?? "")).slice(0, 60).join("")))) return "之後的回答要改回";
  return null;
}

// 安全區: not in planning, no data／API／permission／customer words, not a second or third tier action, with a precedent.
export function safeZone(p) {
  return !!p && typeof p.stage === "string" && !["規劃中", "unknown"].includes(p.stage) && Array.isArray(p.keywords) && p.keywords.length === 0 && !["batch", "ask"].includes(p.tier) && principleOf(p) === null;
}

const planning = (p) => p?.stage === "規劃中";

export function trialReport({ from, until, now = Date.now() }) {
  const inPeriod = (t) => {
    const v = Date.parse(t ?? "");
    if (!v) return false;
    const d = localDay(v);
    return d >= from && d <= until;
  };
  const preds = loadPredictions(now);
  const byId = new Map(preds.flatMap((p) => p.ids.map((id) => [id, p])));
  const answers = loadAnswers();
  const human = answers.filter((r) => HUMAN.includes(r.source) && r.predictionStatus === "ready" && typeof r.prediction === "string" && inPeriod(r.ts)).map((r) => ({ r, p: byId.get(r.predictionId) ?? null }));
  const judged = human.filter(({ r }) => typeof r.hit === "boolean");
  const stops = waitingStops(from, until);
  const covered = stops.filter((s) => coveredBy(s, preds));
  const coverage = stops.length ? covered.length / stops.length : 0;
  const judgedRate = human.length ? judged.length / human.length : 1;
  const autos = answers
    .filter((r) => r.source === "auto" && inPeriod(r.ts))
    .map((a) => {
      const by = overturnOf(a, answers, byId);
      return { a, p: byId.get(a.predictionId) ?? null, by, done: now - Date.parse(a.ts) >= H48 };
    });
  const safe = human.filter(({ p }) => safeZone(p));
  const safeJudged = safe.filter(({ r }) => typeof r.hit === "boolean");
  const safeHits = safeJudged.filter(({ r }) => r.hit).length;
  const safeRate = safeJudged.length ? safeHits / safeJudged.length : 0;
  const extensions = Math.max(0, Math.round((daysBetween(from, until) - 14) / 7));
  const nextUntil = addDays(until, 7);
  const extend = `automation.json 的 trial.until 從 ${until} 改成 ${nextUntil}`;
  const incomplete = stops.length === 0 || coverage < 0.9 || judgedRate < 0.95;
  const small = safe.length < 100;
  const state = incomplete ? "incomplete" : small && extensions < 2 ? "sample" : safeRate >= 0.95 ? "met" : "unmet";

  const adjust = [];
  if (stops.length === 0) adjust.push(`覆蓋率量不到：中控台事件紀錄（${consoleLogDir()}）這段期間沒有等人的停下。要改的設定：確認中控台的 watcher 有在跑、WORKTREE_CONSOLE_LOG_DIR 指對地方`);
  else if (coverage < 0.9) {
    const miss = new Map();
    for (const s of stops.filter((x) => !covered.includes(x))) miss.set(s.ticket ?? "沒有代號", (miss.get(s.ticket ?? "沒有代號") ?? 0) + 1);
    const top = [...miss].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, n]) => `${k} ${n} 題`).join("、");
    adjust.push(`覆蓋率 ${pct(covered.length, stops.length)}：等人題 ${stops.length} 題，有預測 ${covered.length} 題，缺 ${stops.length - covered.length} 題（${top}），門檻 90%。要改的設定：確認 automation.json 的 trial.predictFree 是 true、worktree-console 已更新到有背景記錄的版本`);
  }
  if (judgedRate < 0.95) adjust.push(`判定率 ${pct(judged.length, human.length)}：你回的 ${human.length} 題判了 ${judged.length} 題，門檻 95%。要改的設定：不用改設定，跑 advisor.mjs judge-backlog 補判`);

  const types = new Map();
  for (const x of autos) {
    const key = x.a.type ?? "未分型";
    if (!types.has(key)) types.set(key, []);
    types.get(key).push(x);
  }
  const withdraw = [];
  const keep = [];
  const smallTypes = [];
  const single = [];
  if (autos.length === 0) adjust.push("自動代回：這段期間自動代回 0 題，沒有題型可以判。要改的設定：不用改設定");
  for (const [type, list] of [...types].sort((a, b) => b[1].length - a[1].length)) {
    const done = list.filter((x) => x.done);
    const over = done.filter((x) => x.by).length;
    const pending = list.length - done.length;
    const early = list.filter((x) => !x.done && x.by).length;
    const note = pending ? `（另有 ${pending} 題還在 48 小時追蹤內，沒算進來${early ? `，其中 ${early} 題已被推翻` : ""}）` : "";
    if (!done.length) {
      const early = list.filter((x) => x.by).length;
      adjust.push(`${type}：自動代回 ${list.length} 題都還在 48 小時追蹤內${early ? `，其中 ${early} 題已被推翻` : ""}，下次報告再判。要改的設定：不用改設定`);
      continue;
    }
    if (over === 1 && over / done.length > 0.05) {
      single.push({ type, n: done.length, x: done.find((d) => d.by) });
      adjust.push(`${type}：自動代回 ${done.length} 題，事後被推翻 1 題（${pct(1, done.length)}），只有 1 題，先不建議收回，列進〈要你決定的事〉${note}。要改的設定：看你決定`);
    } else if (over / done.length > 0.05) {
      withdraw.push(type);
      if (done.length < 10) smallTypes.push({ type, n: done.length, over });
      adjust.push(`${type}：自動代回 ${done.length} 題，事後被推翻 ${over} 題（${pct(over, done.length)}），超過 5%，建議收回代回，改回只建議${note}。要改的設定：第 3 階段的代回範圍不放「${type}」；要立刻收回，對這類題說一次「<代號> 代錯了」（advisor.mjs override），題型會退回試用`);
    } else {
      keep.push(type);
      adjust.push(`${type}：自動代回 ${done.length} 題，事後被推翻 ${over} 題（${pct(over, done.length)}），建議保留${note}。要改的設定：不用改設定`);
    }
  }

  const sampleNote = small ? `，不到 100 題，樣本不足` : "";
  if (safeRate >= 0.95 && safeJudged.length) adjust.push(`安全區：有答案 ${safe.length} 題，判了 ${safeJudged.length} 題，猜中 ${safeHits} 題（${pct(safeHits, safeJudged.length)}）${sampleNote}，建議第 3 階段開放這一區。要改的設定：第 3 階段在 automation.json 加上代回範圍「安全區」`);
  else adjust.push(`安全區：有答案 ${safe.length} 題，判了 ${safeJudged.length} 題，猜中 ${safeHits} 題（${pct(safeHits, safeJudged.length)}）${sampleNote}，不到 95%，第 3 階段先不開放。要改的設定：不用改設定`);

  const plan = judged.filter(({ p }) => planning(p) && typeof p.change === "number");
  const misses = plan.filter(({ r }) => r.hit === false);
  const flagged = plan.filter(({ p }) => p.change >= CHANGE_CUT);
  const caught = misses.filter(({ p }) => p.change >= CHANGE_CUT);
  const low = plan.filter(({ p }) => p.change < CHANGE_CUT);
  const lowHits = low.filter(({ r }) => r.hit).length;
  const changeHead = `改答機率：規劃題 ${plan.length} 題，沒猜中 ${misses.length} 題裡改答機率 ≥ ${CHANGE_CUT} 的有 ${caught.length} 題（${pct(caught.length, misses.length)}），攔下 ${flagged.length} 題（${pct(flagged.length, plan.length)}）`;
  const changeOk = misses.length > 0 && caught.length / misses.length >= 0.9 && flagged.length / plan.length < 0.8;
  if (changeOk) adjust.push(`${changeHead}，建議把規劃題裡改答機率 < ${CHANGE_CUT} 的那部分（${low.length} 題，猜中 ${pct(lowHits, low.length)}）也放進第 3 階段的代回範圍。要改的設定：第 3 階段在 automation.json 的代回範圍加上「規劃題、改答機率 < ${CHANGE_CUT}」`);
  else adjust.push(`${changeHead}，不到「抓到九成、攔下不到八成」，規劃題維持只建議。要改的設定：不用改設定`);

  const batchPreds = preds.filter((p) => p.tier === "batch" && inPeriod(p.at));
  const resolves = linesAt(path.join(consoleHome(), "decisions.jsonl")).filter((e) => e.event === "resolve" && inPeriod(e.at));
  const days = daysBetween(from, until) + 1;
  const changed = judged.filter(({ r, p }) => p?.tier === "batch" && r.hit === false);
  const verbs = [...new Set(changed.map(({ p }) => p.verb).filter(Boolean))];
  const manual = resolves.filter((e) => e.choice === "manual").length;
  const batchHead = `批次核可：第二級的題共 ${batchPreds.length} 題，待決分頁處理 ${resolves.length} 筆（核可 ${resolves.length - manual} 筆、自己回 ${manual} 筆，平均每天 ${(resolves.length / days).toFixed(1)} 筆）；你改了建議的有 ${changed.length} 題`;
  if (verbs.length) adjust.push(`${batchHead}（${verbs.join("、")}），建議把這幾種動作移到第三級。要改的設定：automation.json 的 actions.batch 拿掉 ${verbs.join("、")}，加進 actions.ask`);
  else adjust.push(`${batchHead}，建議維持。要改的設定：不用改設定`);

  const scope = [`安全區${safeRate >= 0.95 ? "" : "（這次沒達標，先不放）"}`, ...keep.map((t) => `「${t}」`), ...(changeOk ? [`規劃題裡改答機率 < ${CHANGE_CUT} 的題`] : [])].join("、");
  const conclusion = {
    incomplete: `記錄不完整，先修再延長一週：覆蓋率 ${pct(covered.length, stops.length)}（門檻 90%）、判定率 ${pct(judged.length, human.length)}（門檻 95%）。`,
    sample: `樣本不足，建議延長一週：安全區有答案的題 ${safe.length} 題，不到 100 題。`,
    met: `${small ? `已延長 ${extensions} 次，照現有資料下結論（樣本小，安全區只有 ${safe.length} 題）：` : ""}達標：安全區 ${safeJudged.length} 題猜中 ${pct(safeHits, safeJudged.length)}（門檻 95%），第 3 階段可以開放安全區。`,
    unmet: `${small ? `已延長 ${extensions} 次，照現有資料下結論（樣本小，安全區只有 ${safe.length} 題）：` : ""}未達標：安全區 ${safeJudged.length} 題猜中 ${pct(safeHits, safeJudged.length)}，不到 95%，第 3 階段先不開放安全區。`,
  }[state];
  const next = {
    incomplete: [`先修〈怎麼調整流程〉列的缺口，修好回「延長」：${extend}。`],
    sample: [`回「延長」：${extend}，到期再出一次報告（已延長 ${extensions} 次，最多兩次）。`],
    met: [`開始第 2 階段：在 sara-agents-configuration 開 branch 改 requirement-interview，先只對你開。`, `第 3 階段的代回範圍：${scope}${withdraw.length ? `；收回：${withdraw.map((t) => `「${t}」`).join("、")}` : ""}${single.length ? `；等你決定：${single.map((x) => `「${x.type}」`).join("、")}` : ""}。`],
    unmet: [`先不進第 2 階段：看〈怎麼調整流程〉與附錄找出沒猜中的題，調整後回「延長」：${extend}。`],
  }[state];

  const decisions = [];
  if (small && extensions >= 2) decisions.push(`已延長兩次，安全區只有 ${safe.length} 題就下結論，要照這份結論走嗎？建議：照結論走，第 3 階段上線後每週再看一次猜中率。`);
  const recorded = human.filter(({ p }) => p && "stage" in p);
  const unknown = recorded.filter(({ p }) => p.stage === "unknown").length;
  if (recorded.length && unknown / recorded.length > 0.1) decisions.push(`階段判不出 ${unknown} 題（${pct(unknown, recorded.length)}），這些題沒算進安全區，要等階段判斷修好再算嗎？建議：先確認 worktree-console 已更新到有 console.mjs stage 的版本，再重跑 advisor.mjs trial-report。`);
  for (const s of smallTypes) decisions.push(`「${s.type}」只有 ${s.n} 題代回、被推翻 ${s.over} 題，樣本小，要照規則收回嗎？建議：照規則收回，收回後還能靠試用重新開放。`);
  for (const { type, n, x } of single) decisions.push(`「${type}」代回 ${n} 題只被推翻 1 題：[${x.a.tag ?? "?"}]「${headline(x.a.question)}」代回「${oneLine(x.a.answer, 30)}」（${x.by}），要收回嗎？建議：先看這題；是代回答錯就收回，是你之後換了方向就保留。`);
  if (!decisions.length) decisions.push("沒有，照上面的建議做即可。");
  const overturned = autos.filter(({ by }) => by);

  const appendix = autos.filter(({ p }) => p?.format === "訪談題" && p.keywords?.length);
  const appendixLines = appendix.length
    ? appendix.map(({ a, p, by, done }) => `- [${a.tag ?? "?"}] 「${headline(a.question)}」代回「${oneLine(a.answer, 30)}」（${p.keywords.join("、")}）：${by ? `被推翻（${by}）` : done ? "沒被推翻" : "還在追蹤（48 小時未滿）"}`)
    : ["- （沒有）"];

  return [
    `# 試營運報告（${from}～${until}）`,
    "",
    "## 結論",
    "",
    conclusion,
    "",
    "## 怎麼調整流程",
    "",
    ...adjust.map((l) => `- ${l}`),
    "",
    "## 下一步",
    "",
    ...next.map((l) => `- ${l}`),
    "",
    "## 要你決定的事",
    "",
    ...decisions.map((l) => `- ${l}`),
    "",
    "## 附錄：碰到資料或 API 的訪談題自動代回",
    "",
    ...appendixLines,
    "",
    "## 附錄：被推翻的自動代回",
    "",
    ...(overturned.length ? overturned.map(({ a, by, done }) => `- [${a.tag ?? "?"}] ${a.type ?? "未分型"}「${headline(a.question)}」代回「${oneLine(a.answer, 30)}」：${by}${done ? "" : "（48 小時未滿，沒算進推翻率）"}`) : ["- （沒有）"]),
    "",
  ].join("\n");
}

function trialReportCmd(values) {
  const automation = readAutomation();
  const day = (x) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
  if ((values.from && !day(values.from)) || (values.until && !day(values.until))) fail("--from、--until 要寫成 YYYY-MM-DD");
  const until = day(values.until) ?? automation?.trial.until;
  if (!until) fail("用法：advisor.mjs trial-report [--final] [--from YYYY-MM-DD] [--until YYYY-MM-DD] [--out <路徑>]（沒有 automation.json 的 trial.until 時要帶 --until）");
  const from = day(values.from) ?? (automation?.trial.from && automation.trial.from <= until ? automation.trial.from : addDays(until, -14));
  if (from > until) fail("--from 不能晚於 --until");
  const target = values.out ? path.resolve(values.out) : values.final ? path.join(advisorHome(), "reports", `trial-${until}.md`) : null;
  if (!target) out(trialReport({ from, until }).trimEnd());
  if (values.final && fs.existsSync(target)) out(target);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, trialReport({ from, until }));
  out(target);
}

const COMMANDS = { backtest, context, suggest, suggestion, answer, auto, undo, override, judge, verdict, "judge-tab": judgeTabCmd, "judge-backlog": judgeBacklog, "trial-report": trialReportCmd, predict, state, import: runImport, init: () => out(initRecords()), migrate: migrateCommand };

const notReady = () => (advisorHome() ? `沒有紀錄資料夾：${advisorHome()}，先跑 advisor.mjs init` : "advisor 還沒開啟：沒有紀錄資料夾，先跑 advisor.mjs init");

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      tag: { type: "string" },
      kind: { type: "string" },
      type: { type: "string" },
      answer: { type: "string" },
      reason: { type: "string" },
      precedent: { type: "string" },
      principle: { type: "string" },
      path: { type: "string" },
      handle: { type: "string" },
      session: { type: "string" },
      repo: { type: "string" },
      question: { type: "string" },
      hit: { type: "string" },
      prediction: { type: "string" },
      id: { type: "string" },
      limit: { type: "string" },
      wait: { type: "string" },
      all: { type: "boolean" },
      final: { type: "boolean" },
      force: { type: "boolean" },
      from: { type: "string" },
      until: { type: "string" },
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      "log-dir": { type: "string" },
      transcripts: { type: "string", multiple: true },
    },
  });
  const run = COMMANDS[command];
  if (!run) fail(`用法：advisor.mjs <${Object.keys(COMMANDS).join("|")}> …`);
  try {
    if (!["init", "migrate"].includes(command) && !advisorReady()) fail(notReady());
    run(values);
  } catch (error) {
    fail(error?.message ?? String(error));
  }
}
