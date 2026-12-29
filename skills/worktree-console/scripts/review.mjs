// Pre-implementation review: what the advisor or a child decided without the user, kept per worktree until the user reviews it in the focus pane.
// Records live in ~/.worktree-console/reviews/<repo>/<branch>/review.jsonl and are only ever appended to; an item is found by worktree path and number,
// so a branch renamed mid-way still lists what was recorded under its old name.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { displayWidth } from "./lib.mjs";
import { asksDefinition, cited, hasConfirmPage, hasWork, planningNow, secretName, stricter, tierOf, TYPES } from "./review-tier.mjs";

export const FIELDS = { question: "題目", plan: "當前方案", basis: "依據", impact: "影響範圍", why: "--why（為什麼要決定）", then: "--then（照做會看到什麼）", else: "--else（不照的話）" };
export const NO_PRECEDENT = "沒有前例";
export const SENTENCE_MAX = 40;
export const WHY_MAX = 120;
export const FILES_QUESTION = "規劃階段改了這些檔";
export const BLOCK_MESSAGE = "先跑 console.mjs review sheet、停下等使用者審核";
export const DONE_TEXT = (passed, edited) => `審核完成：${passed} 件通過、${edited} 件調整，${edited ? "照調整的內容改完再繼續" : "可以繼續"}`;
// The opening tells the advisor's tab-answer hook this is not the user replying.
export const DONE_MESSAGE = (passed, edited) => `（中控台自動訊息，不是使用者的新指令）${DONE_TEXT(passed, edited)}`;
const BY = new Set(["advisor", "child"]);

export const logDir = () => process.env.WORKTREE_CONSOLE_LOG_DIR || path.join(os.homedir(), ".worktree-console");
export const reviewsHome = () => path.join(logDir(), "reviews");

function gitOut(cwd, args) {
  const r = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

export function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// The worktree a path sits in: its top level, its main checkout's folder name (the repo) and its branch; null outside git.
export function worktreeOf(dir) {
  const top = gitOut(dir, ["rev-parse", "--show-toplevel"]);
  if (!top) return null;
  const common = gitOut(dir, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  const main = common ? real(path.dirname(common)) : real(top);
  return { path: real(top), main, repo: path.basename(main), branch: gitOut(dir, ["branch", "--show-current"]) || "HEAD" };
}

const safeBranch = (b) => String(b || "HEAD").split("/").filter((s) => s && s !== "." && s !== "..").join("/") || "HEAD";
export const reviewFile = (repo, branch) => path.join(reviewsHome(), repo, safeBranch(branch), "review.jsonl");

function jsonl(file) {
  // A record file that exists but cannot be read is an error, not "no reviews": the gate must not let anything through on it.
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").flatMap((l, i) => {
    if (!l.trim()) return [];
    try {
      return [JSON.parse(l)];
    } catch {
      throw new Error(`審核紀錄第 ${i + 1} 行讀不懂：${file}`);
    }
  });
}

export function files(dir) {
  let out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return out;
    throw error;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(files(p));
    else if (e.name === "review.jsonl") out.push(p);
  }
  return out;
}

// Every line recorded for a worktree, across all its branch names, in the order written.
export function linesFor(wt) {
  const all = files(path.join(reviewsHome(), wt.repo)).flatMap((f) => jsonl(f).map((l) => ({ ...l, file: f })));
  return inOrder(all.filter((l) => l.path === wt.path));
}

const inOrder = (lines) => lines.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0) || (a.seq ?? 0) - (b.seq ?? 0));

// Every worktree with records, folded; `broken` lists the files that could not be read.
export function everyWorktree() {
  const byPath = new Map();
  const broken = [];
  for (const f of files(reviewsHome())) {
    try {
      for (const l of jsonl(f)) byPath.set(l.path, [...(byPath.get(l.path) ?? []), l]);
    } catch (error) {
      broken.push(error.message);
    }
  }
  const list = [...byPath].map(([p, lines]) => {
    const sorted = inOrder(lines);
    const last = sorted.at(-1);
    return { wt: { path: p, main: p, repo: last.repo, branch: last.branch }, st: fold(sorted) };
  });
  return { list, broken };
}

let seq = 0;
export function append(wt, line) {
  const file = reviewFile(wt.repo, wt.branch);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const full = { at: new Date().toISOString(), seq: Date.now() * 1000 + (seq++ % 1000), path: wt.path, repo: wt.repo, branch: wt.branch, host: os.hostname(), ...line };
  fs.appendFileSync(file, `${JSON.stringify(full)}\n`);
  return full;
}

const strip = (s) => String(s ?? "").replace(/`[^`\n]*`/g, " ");
const CODE = [
  /[A-Za-z_$][\w$]*\([^)]*\)/,
  /=>|[=!]==|&&|\|\||::|->/,
  /[{}<>;]/,
  /^\s*(const|let|var|function|import|export|return|def|class)\s/m,
  /\$[A-Za-z_{]/,
];
const sentencesOf = (s) => String(s ?? "").split(/[。！？!?；;\n]/).map((x) => x.trim()).filter(Boolean);

// Problems with one item's visible fields: missing ones, a sentence over 40 characters, code outside inline code. Empty when it may be shown.
export function itemProblems(item) {
  const out = [];
  const fields = { question: item.question, plan: item.plan, impact: item.impact };
  for (const [k, v] of Object.entries(fields)) if (!String(v ?? "").trim()) out.push({ field: FIELDS[k], reason: "缺欄位" });
  if (!item.basis || (item.basis.kind === "precedent" && !String(item.basis.source ?? "").trim()) || (item.basis.kind !== "precedent" && item.basis.kind !== "none")) out.push({ field: FIELDS.basis, reason: "缺欄位" });
  if (item.tier !== "list" && item.explain) for (const k of ["why", "then", "else"]) if (!String(item[k] ?? "").trim()) out.push({ field: FIELDS[k], reason: "缺欄位" });
  if (Array.from(String(item.why ?? "")).length > WHY_MAX) out.push({ field: FIELDS.why, reason: `超過 ${WHY_MAX} 字` });
  const shown = { ...fields, why: item.why, then: item.then, else: item.else, basis: item.basis?.kind === "precedent" ? item.basis.source : item.basis?.note };
  for (const [k, v] of Object.entries(shown)) {
    const text = String(v ?? "");
    if (!text.trim()) continue;
    if (/```|~~~/.test(text)) out.push({ field: FIELDS[k], reason: "出現程式碼區塊" });
    else if (CODE.some((re) => re.test(strip(text)))) out.push({ field: FIELDS[k], reason: "出現行內程式碼以外的程式碼" });
    if ((item.kind === "files" && k === "impact") || ["why", "then", "else"].includes(k) || (k === "basis" && item.basis?.quote)) continue;
    const long = sentencesOf(strip(text)).find((x) => Array.from(x).length > SENTENCE_MAX);
    if (long) out.push({ field: FIELDS[k], reason: `說明句超過 ${SENTENCE_MAX} 字：「${long}」` });
  }
  return out;
}

export const problemLine = (n, p) => `第 ${n} 件「${p.field}」不合格：${p.reason}`;

// `--basis 沒有前例[；補充]` or `--source <出處>` (has a precedent).
export function basisFrom({ basis, source, quote }) {
  if (String(source ?? "").trim()) return { kind: "precedent", source: String(source).trim(), ...(String(quote ?? "").trim() ? { quote: String(quote).trim() } : {}) };
  const b = String(basis ?? "").trim();
  if (!b) return null;
  if (b.startsWith(NO_PRECEDENT)) return { kind: "none", note: b.slice(NO_PRECEDENT.length).replace(/^[；;，,：:\s]+/, "") };
  return { kind: "precedent", source: b.replace(/^(有前例|前例)[：:\s]*/, "") };
}

const settledAs = { passed: true, edited: true, dismissed: true };
const holds = (x) => x.tier === "must" && !x.closed && (x.status === "pending" || x.status === "edited");

// Folds a worktree's lines into its items. An item leaves the open sheet when a `done` names it (an old one without names closes them all),
// when it expires, or when it only goes on the list; `approved` and `started` mark the worktree as past its planning.
export function fold(lines) {
  const items = new Map();
  let round = 0;
  let approved = null;
  let started = null;
  let lock = null;
  const sessions = new Set();
  const blocked = [];
  const hinted = new Set();
  const close = (ns) => {
    for (const x of items.values()) if (x.tier !== "list" || x.status === "edited") if (!ns || ns.includes(x.n)) x.closed = true;
  };
  for (const l of lines) {
    if (l.event === "blocked") blocked.push({ session: l.session ?? null, gate: l.gate ?? null, at: l.at });
    if (l.event === "add") {
      items.set(l.n, {
        ...l,
        round,
        phase: l.begun ?? !!approved ? "implement" : "planning",
        tier: l.tier ?? "daily",
        legacy: !l.tier,
        status: "pending",
        edit: null,
        asks: [],
        unsent: null,
        corrected: false,
        closed: false,
        voided: null,
        prep: null,
        prepAt: l.at,
        reworks: [],
      });
      if (l.session) sessions.add(l.session);
    }
    const it = items.get(l.n);
    if (l.event === "correct" && it) {
      Object.assign(it, l.fields, { corrected: true, tier: stricter(it.tier, l.fields?.tier) });
      if (l.rework) it.reworks.push(l.at);
      if (l.reopen) Object.assign(it, { status: "pending", edit: null, closed: false });
      Object.assign(it, { prep: null, prepAt: l.at });
    }
    if (l.event === "void" && it) Object.assign(it, { voided: l.reason, plan: `作廢：${l.reason}` });
    if (l.event === "pass" && it) Object.assign(it, { status: "passed", edit: null });
    if (l.event === "dismiss" && it) Object.assign(it, { status: "dismissed", edit: null });
    if (l.event === "edit" && it) {
      if (it.closed || (it.tier === "list" && it.status === "pending")) it.reworks.push(l.at);
      Object.assign(it, { status: "edited", edit: l.to, closed: false });
    }
    if (l.event === "undo" && it) Object.assign(it, { status: "pending", edit: null });
    if (l.event === "expired" && it) Object.assign(it, { status: "expired", closed: true });
    if (l.event === "ask" && it) it.asks.push({ q: l.q, a: l.a, example: l.example ?? null, at: l.at });
    if (l.event === "prep" && it) it.prep = l;
    if (l.event === "unsent" && it) it.unsent = l.reason ?? "未送出";
    if (l.event === "hint") for (const f of l.files ?? []) hinted.add(f);
    if (l.event === "started") started = l.via === "gate" ? "gate" : (started ?? "edit");
    if (l.event === "done") {
      round++;
      close(l.ns);
    }
    if (l.event === "approved") approved = l.at;
    if (l.event === "cleared") approved = started = null;
    if (l.event === "lock") lock = { session: l.session, files: l.files ?? [], at: l.at };
    if (l.event === "approved" || l.event === "cleared" || (lock && ["pass", "dismiss", "done", "expired"].includes(l.event) && ![...items.values()].some(holds))) lock = null;
  }
  const list = [...items.values()];
  const open = list.filter((x) => !x.closed && (x.tier !== "list" || x.status === "edited"));
  return { items: list, open, listed: list.filter((x) => x.tier === "list"), round, approved, started, lock, blocked, hinted, sessions: [...sessions], lines };
}

export function stateOf(wt) {
  return fold(linesFor(wt));
}

// Only an unreviewed 必問 item holds back edits and the gates; one changed by the user holds until the change is sent to the child.
export const mustLeft = (st) => st.open.filter(holds);
export const gated = (st) => mustLeft(st).length > 0;
// What must be settled and sent before anything merges.
export const unreviewed = (st) => st.open.filter((x) => x.status === "pending" || x.status === "edited");
export const waitingItems = (st) => st.open.filter((x) => x.status === "pending");

// Past planning: a gate let it through, or work was seen while no plan is still open.
export const begun = (wt, st) => st.started === "gate" || ((!!st.approved || !!st.started || hasWork(wt, isPlanningArtifact)) && !planningNow(wt));

export function nextNumber(st) {
  return st.items.reduce((m, x) => Math.max(m, x.n), 0) + 1;
}

const FACTS = { type: Object.keys(TYPES), undo: ["easy", "hard"], stake: ["low", "high"] };
function factProblems(fields) {
  return Object.entries(FACTS).flatMap(([k, allowed]) => {
    if (!String(fields[k] ?? "").trim()) return [{ field: `--${k}`, reason: `缺欄位（${allowed.join("、")}）` }];
    return allowed.includes(fields[k]) ? [] : [{ field: `--${k}`, reason: `只收 ${allowed.join("、")}` }];
  });
}

// A precedent a child names counts only when its quote is found; otherwise the item goes on as having none and says so.
function checkedBasis(wt, basis, session) {
  if (basis?.kind !== "precedent") return basis;
  if (cited(wt, { source: basis.source, quote: basis.quote, session })) return basis;
  return { kind: "none", note: "", missing: basis.source };
}

function rank(wt, st, x) {
  return tierOf({
    type: x.type,
    undo: x.undo,
    stake: x.stake,
    definition: asksDefinition(x.question, x.plan),
    cited: x.basis?.kind === "precedent",
    begun: x.begun,
    confirmPage: hasConfirmPage(wt.repo),
  });
}

export function addItem(wt, fields) {
  const st = stateOf(wt);
  const item = {
    kind: fields.kind ?? "decision",
    question: String(fields.question ?? "").trim(),
    plan: String(fields.plan ?? "").trim(),
    basis: fields.basis ?? null,
    impact: String(fields.impact ?? "").trim(),
  };
  for (const k of ["why", "then", "else"]) if (String(fields[k] ?? "").trim()) item[k] = String(fields[k]).trim();
  const child = fields.by === "child" && item.kind === "decision";
  const n = nextNumber(st);
  const facts = child ? factProblems(fields) : [];
  if (child) Object.assign(item, { type: fields.type, undo: fields.undo, stake: fields.stake, begun: begun(wt, st), basis: checkedBasis(wt, item.basis, fields.session) });
  const { tier, why } = fields.tier ? { tier: fields.tier, why: fields.tierWhy } : child && !facts.length ? rank(wt, st, item) : { tier: "daily", why: "中控台代你回的" };
  const problems = [...facts, ...itemProblems({ ...item, tier, explain: child && !facts.length })];
  if (!BY.has(fields.by)) problems.push({ field: "誰代回", reason: "只收 advisor 或 child" });
  if (!String(fields.stop ?? "").trim()) problems.push({ field: "對應停點", reason: "缺欄位" });
  if (problems.length) return { ok: false, n, problems };
  const line = append(wt, {
    event: "add",
    id: `rv${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`,
    n,
    ticket: fields.ticket ?? null,
    session: fields.session ?? null,
    by: fields.by,
    stop: String(fields.stop).trim(),
    predictionId: fields.predictionId ?? null,
    ...(fields.files ? { files: fields.files } : {}),
    ...(fields.screens ? { screens: fields.screens } : {}),
    ...(fields.raw ? { raw: fields.raw } : {}),
    ...item,
    tier,
    tierWhy: why,
  });
  return { ok: true, n, line };
}

// A child's correction may only make an item stricter; one the user already saw goes back to be seen again.
export function correctItem(wt, n, fields) {
  const st = stateOf(wt);
  const it = st.items.find((x) => x.n === n);
  if (!it) return { ok: false, problems: [{ field: "編號", reason: `沒有第 ${n} 件` }] };
  if (it.status === "expired" || it.voided) return { ok: false, problems: [{ field: "編號", reason: `第 ${n} 件已經${it.voided ? "作廢" : "結案"}，不能更正` }] };
  const next = { ...fields };
  if (next.basis) next.basis = checkedBasis(wt, next.basis, it.session);
  const merged = { ...it, ...next };
  const classed = !it.legacy && it.by === "child" && it.kind === "decision";
  const facts = Object.keys(FACTS).some((k) => k in next) ? factProblems(merged) : [];
  const ranked = classed && !facts.length ? rank(wt, st, merged) : null;
  if (ranked && stricter(it.tier, ranked.tier) !== it.tier) Object.assign(next, { tier: ranked.tier, tierWhy: ranked.why });
  const problems = [...facts, ...itemProblems({ ...merged, tier: next.tier ?? it.tier, explain: classed })];
  if (problems.length) return { ok: false, problems };
  const seen = !!settledAs[it.status];
  const decided = "plan" in next && next.plan !== it.plan;
  append(wt, { event: "correct", n, fields: next, ...(decided && ((seen && it.closed) || it.tier === "list") ? { rework: true } : {}), ...(seen ? { reopen: true } : {}) });
  return { ok: true, tier: next.tier ?? it.tier, was: it.tier };
}

export function voidItem(wt, n, reason) {
  const it = stateOf(wt).items.find((x) => x.n === n);
  const why = String(reason ?? "").trim();
  if (!it) return { ok: false, problems: [{ field: "編號", reason: `沒有第 ${n} 件` }] };
  if (!why) return { ok: false, problems: [{ field: "--void", reason: "要寫原因" }] };
  if (it.status !== "pending" || it.closed) return { ok: false, problems: [{ field: "編號", reason: `第 ${n} 件已經審過，不能作廢` }] };
  append(wt, { event: "void", n, reason: why });
  return { ok: true };
}

// Passing a voided item only puts it away: it never counts as the user agreeing to the plan.
export function passItem(wt, x, by) {
  append(wt, { event: x.voided ? "dismiss" : "pass", n: x.n, by });
}

// Files that look secret and changed while planning go on the sheet as 必問, by name only.
export function addFilesItem(wt, changed, { session = null, stop = "規劃階段改檔" } = {}) {
  const st = stateOf(wt);
  const have = new Set(st.items.filter((x) => x.kind === "files").flatMap((x) => x.files ?? []));
  const want = [...new Set(changed)].filter((f) => secretName(f) && !have.has(f)).sort();
  if (!want.length) return null;
  return addItem(wt, {
    kind: "files",
    question: FILES_QUESTION,
    plan: "先留著，由你決定留著或還原",
    basis: { kind: "none", note: "" },
    impact: want.join("、"),
    files: want,
    by: "child",
    tier: "must",
    tierWhy: "檔名像秘密檔",
    stop,
    session,
  }).line;
}

const pad = (left, right, width) => {
  const room = width - displayWidth(right) - 2;
  let l = left;
  if (displayWidth(l) > room) {
    const chars = Array.from(l);
    while (chars.length && displayWidth(chars.join("")) > room - 1) chars.pop();
    l = `${chars.join("")}…`;
  }
  return `${l}${" ".repeat(Math.max(2, width - displayWidth(l) - displayWidth(right)))}${right}`;
};

// The order the sheet shows: 先看：沒有前例 (the files item among them), then 照你過去的回答; each section by number,
// so the numbers read top to bottom match the ones `review edit --n` takes.
export function sections(open) {
  const byN = [...open].sort((a, b) => a.n - b.n);
  const old = (x) => x.kind !== "files" && x.tier !== "must" && x.basis?.kind === "precedent";
  const fresh = byN.filter((x) => !old(x));
  const past = byN.filter(old);
  return { fresh, past };
}

export const basisText = (b) => (b?.kind === "precedent" ? b.source : b?.missing ? `出處查不到：它寫了 ${b.missing}` : [NO_PRECEDENT, b?.note].filter(Boolean).join("；"));
const LABEL_W = 10;
const label = (name) => `${name}${"　".repeat(Math.max(0, (LABEL_W - displayWidth(name)) / 2))}`;

// The sheet as text: `審核單：<代號>`, branch (and PR) on the left with the repo on the right, then the two sections; nothing else.
export function sheetLines({ tag, wt, pr = null, open, width = 70 }) {
  const { fresh, past } = sections(open);
  const out = [`審核單：${tag}`, pad(`${wt.branch}${pr ? ` · ${pr}` : ""}`, wt.repo, width)];
  if (fresh.length) {
    out.push("", "先看：沒有前例");
    for (const x of fresh) {
      out.push("", `${x.n}. ${x.question}`, `   ${label(FIELDS.plan)}${x.plan}`, `   ${label(FIELDS.basis)}${basisText(x.basis)}`, `   ${label(FIELDS.impact)}${x.impact}`);
      if (x.tier === "must") out.push(`   ${label("必問")}${x.tierWhy}`);
    }
  }
  if (past.length) {
    out.push("", "照你過去的回答", "");
    for (const x of past) out.push(`${x.n}. ${x.question}`, `   ${label(FIELDS.plan)}${x.plan}（出處：${x.basis.source}）`);
  }
  return out;
}

export function sheetProblems(open) {
  return open.flatMap((x) => itemProblems(x).map((p) => problemLine(x.n, p)));
}

// Each decision for a draft PR／MR's 請先看: what was chosen and why it was not asked, or that it was already reviewed.
export function sheetMarkdown(items) {
  const flat = (t) => String(t ?? "").replace(/\s+/g, " ").trim().replace(/[。.]$/, "");
  const state = (x) => {
    if (x.status === "edited") return "（已審，照你的調整）";
    if (x.status === "passed") return "（已審）";
    if (x.tier === "list") return `（沒問的原因：${x.tierWhy}）`;
    return x.status === "expired" ? "（沒審就結案）" : "（待審）";
  };
  return items.filter((x) => !x.voided).map((x) => `- ${flat(x.question)}：${flat(x.edit ?? x.plan)}${state(x)}`);
}

// What the panel draws: the open round's items in sheet order with their state, and the two sections apart.
export function sheetData({ tag, wt, pr = null, st }) {
  const { fresh, past } = sections(st.open);
  const view = (x) => ({
    n: x.n,
    kind: x.kind,
    question: x.question,
    plan: x.plan,
    basis: basisText(x.basis),
    precedent: x.basis?.kind === "precedent",
    impact: x.impact,
    status: x.status === "dismissed" ? "passed" : x.status,
    tier: x.tier,
    edit: x.edit,
    asks: x.asks,
    example: x.asks.findLast((a) => a.example)?.example ?? null,
    by: x.by,
  });
  return { tag, path: wt.path, repo: wt.repo, branch: wt.branch, pr, fresh: fresh.map(view), past: past.map(view) };
}

// The 代號 a sheet is titled with: the name or nickname the console gave the worktree, else its ticket, else the branch's last part.
export function tagOf(wt, names = {}) {
  const n = names[wt.path];
  if (n?.name) return n.name;
  if (n?.nickname) return n.nickname;
  const t = String(wt.branch).match(/([A-Za-z]+)-(\d+)/);
  return t ? `${t[1].toUpperCase()}-${t[2]}` : String(wt.branch).split("/").pop();
}

// The open PR or MR of a branch, `PR #N`／`MR !N`; null when there is none or the CLI cannot tell. `WORKTREE_CONSOLE_PR` overrides it (tests).
export function prOf(wt) {
  if (process.env.WORKTREE_CONSOLE_PR !== undefined) return process.env.WORKTREE_CONSOLE_PR || null;
  const remote = gitOut(wt.path, ["remote", "get-url", "origin"]) ?? "";
  const run = (cmd, args) => spawnSync(cmd, args, { cwd: wt.path, encoding: "utf8", timeout: 8000 });
  try {
    if (/github\.com/.test(remote)) {
      const r = run("gh", ["pr", "list", "--head", wt.branch, "--state", "open", "--json", "number,body"]);
      const n = r.status === 0 ? JSON.parse(r.stdout || "[]")[0]?.number : null;
      return n ? `PR #${n}` : null;
    }
    if (/gitlab/.test(remote)) {
      const r = run("glab", ["mr", "list", "--source-branch", wt.branch, "--output", "json"]);
      const n = r.status === 0 ? JSON.parse(r.stdout || "[]")[0]?.iid : null;
      return n ? `MR !${n}` : null;
    }
  } catch {}
  return null;
}

// --- planning artifacts and the worktree's own changes ---

const devFlowHome = () => process.env.SARA_DEV_FLOW_HOME || path.join(os.homedir(), ".sara-dev-flow");
const handoffHome = () => process.env.AUTO_HANDOFF_HOME || path.join(os.homedir(), ".config", "claude-handoff");

// What planning may write before the review: .goals/, a dev-flow run folder, the backend's spec.md and plan.md, the auto-handoff note.
export function isPlanningArtifact(rel) {
  const p = rel.split(path.sep).join("/");
  return /^\.goals\//.test(p) || /(^|\/)docs\/dev-flow\//.test(p) || /(^|\/)(spec|plan)\.md$/.test(p) || /(^|\/)\.handoff[^/]*\.md$/.test(p);
}

// Whether an edit tool may write `file` before the review: outside the worktree, or a planning artifact inside it.
export function editAllowed(wt, file) {
  const abs = real(path.isAbsolute(file) ? file : path.join(wt.path, file));
  const rel = path.relative(wt.path, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel)) return true;
  for (const home of [devFlowHome(), handoffHome(), reviewsHome()]) {
    const r = path.relative(real(home), abs);
    if (!r.startsWith("..") && !path.isAbsolute(r)) return true;
  }
  return isPlanningArtifact(rel);
}

// Each changed file of the worktree (tracked or not) with its size and mtime, so a later look tells what a command changed.
export function snapshot(wtPath) {
  const r = spawnSync("git", ["-C", wtPath, "status", "--porcelain=v1", "-z", "--untracked-files=all"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git status 失敗：${(r.stderr || "").trim()}`);
  const out = {};
  const parts = r.stdout.split("\0");
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (!e) continue;
    const code = e.slice(0, 2);
    const file = e.slice(3);
    if (code[0] === "R" || code[0] === "C") i++;
    let sig = code;
    try {
      const s = fs.statSync(path.join(wtPath, file));
      sig = `${code}:${s.size}:${s.mtimeMs}`;
    } catch {}
    out[file] = sig;
  }
  return out;
}

export function changedSince(before, after) {
  return Object.keys(after).filter((f) => before[f] !== after[f] && !isPlanningArtifact(f));
}

// --- the gate's view of a Bash command ---

// Whether a command writes into the reviews folder by hand (any way but console.mjs).
export function touchesReviews(cmd) {
  return /\.worktree-console\/reviews|\$\{?WORKTREE_CONSOLE_LOG_DIR\}?\/reviews/.test(String(cmd)) || String(cmd).includes(reviewsHome());
}

export const GATE_LABEL = { approve: "前端 dev-flow 的 approve", "confirm-spec": "後端的 confirm-spec", "handoff-files": "define-goal 的 handoff-files.mjs", edit: "第一次改檔" };
