// `console.mjs review <子指令>`: the commands children, the advisor, the console and the focus pane use on the review records.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { git, homeRunFolder, readNames, repoBase } from "./lib.mjs";
import { archiveDir, readEntries, readEvents, registeredConsole, transcriptOf } from "./log.mjs";
import { advisorReady, runAdvisor } from "./advice.mjs";
import {
  DONE_MESSAGE,
  addItem,
  append,
  basisFrom,
  correctItem,
  gated,
  mustLeft,
  passItem,
  prOf,
  problemLine,
  real,
  reviewFile,
  sections,
  sheetData,
  sheetLines,
  sheetMarkdown,
  sheetProblems,
  stateOf,
  tagOf,
  voidItem,
  waitingItems,
  worktreeOf,
} from "./review.mjs";
import { cellKey, waitingTally } from "./review-cells.mjs";
import { reviewStats, statsLines } from "./review-daily.mjs";
import { queueReview } from "./review-deliver.mjs";
import { ownerFinder } from "./review-live.mjs";
import { NOT_OPENED, runningPage, showPage, startPrep } from "./review-open.mjs";
import { autostart } from "./review-autostart.mjs";

const USAGE = "用法：console.mjs review <add|correct|sheet|data|page|autostart|pass|pass-all|edit|undo|ask|example|done|stats|status> [--path <worktree>] …";

function die(line) {
  console.error(line);
  process.exit(1);
}

function worktree(values) {
  const wt = worktreeOf(values.path ? real(values.path) : process.cwd());
  if (!wt) die("不在 git worktree 裡：請帶 --path <worktree>");
  return wt;
}

const number = (values) => {
  const n = Number(values.n);
  if (!Number.isInteger(n) || n < 1) die("要帶 --n <第幾件>");
  return n;
};

function item(st, n) {
  const it = st.open.find((x) => x.n === n) ?? st.items.find((x) => x.n === n);
  if (!it) die(`沒有第 ${n} 件`);
  return it;
}

// `read` turns on the answerer that reads the worktree: only the file-reading tools, confined to the worktree and `read.dirs`, no MCP.
export function modelCommand(read = null) {
  const custom = process.env.WORKTREE_CONSOLE_REVIEW_MODEL_CMD;
  if (custom) return { cmd: "sh", args: ["-c", custom] };
  const args = ["-p", "--model", process.env.WORKTREE_CONSOLE_REVIEW_MODEL || "sonnet", "--settings", '{"disableAllHooks":true}'];
  if (read) args.push("--restricted", "--strict-mcp-config", "--tools", "Read,Grep,Glob", ...read.dirs.flatMap((d) => ["--add-dir", d]));
  return { cmd: "claude", args };
}

// No tab of its own and no parent session, so its hooks and records never mix with a real one.
export function modelEnv() {
  const env = { ...process.env };
  for (const k of ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_TAB_ID", "HERDR_WORKSPACE_ID", "HC_TERMINAL_ID", "ORCA_TERMINAL_HANDLE", "ORCA_PANE_KEY", "CLAUDECODE", "CLAUDE_CODE_SESSION_ID"]) delete env[k];
  return env;
}

export const ASK_TIMEOUT = 100_000;

function askModel(prompt, { read = null, cwd = os.tmpdir(), timeout = 240_000 } = {}) {
  const { cmd, args } = modelCommand(read);
  const r = spawnSync(cmd, args, { input: prompt, encoding: "utf8", env: modelEnv(), cwd, timeout, killSignal: "SIGKILL" });
  return r.status === 0 ? String(r.stdout).trim() : null;
}

const CONTEXT_MAX = 12000;
const PLAN_NAMES = new Set(["spec.md", "plan.md", "goal.md", "userflow.md", "handoff.md", "decisions.md", "assumptions.md"]);
const isDir = (d) => {
  try {
    return fs.statSync(d).isDirectory();
  } catch {
    return false;
  }
};

function goalFiles(wt) {
  const dir = path.join(wt.main, ".goals");
  const tail = wt.branch.split("/").pop();
  for (const name of [tail, tail.replace(/^[a-z]+-\d+-/i, ""), path.basename(wt.path)]) {
    const goal = path.join(dir, `${name}.md`);
    if (fs.existsSync(goal)) return [goal, path.join(dir, `${name}.checklist.md`)].filter((f) => fs.existsSync(f));
  }
  return [];
}

function filesUnder(root, depth = 0) {
  if (depth > 3 || !isDir(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith(".")) return [];
    const p = path.join(root, e.name);
    return e.isDirectory() ? filesUnder(p, depth + 1) : e.isFile() ? [p] : [];
  });
}

const lines = (out) => (out ? out.split("\n").filter(Boolean) : []);

// Planning documents this branch added or changed since it left the base, or has untracked; other tickets' old ones stay out.
function branchPlanFiles(wt) {
  const base = repoBase(wt.path);
  const fork = base ? git(wt.path, ["merge-base", base, "HEAD"]) : null;
  const changed = fork?.ok ? lines(git(wt.path, ["-c", "core.quotePath=false", "diff", "--name-only", fork.out]).out) : [];
  const untracked = lines(git(wt.path, ["-c", "core.quotePath=false", "ls-files", "--others", "--exclude-standard"]).out);
  return [...new Set([...changed, ...untracked])]
    .filter((f) => PLAN_NAMES.has(path.basename(f)))
    .map((f) => path.join(wt.path, f))
    .filter((f) => fs.existsSync(f));
}

// This ticket's planning files and the folders outside the worktree the answerer needs to read them.
export function ticketPlans(wt) {
  const run = homeRunFolder(wt.repo, wt.branch);
  const goals = path.join(wt.main, ".goals");
  const files = [...goalFiles(wt), ...filesUnder(run), ...branchPlanFiles(wt)];
  return { files: [...new Set(files)], dirs: [run, goals].filter(isDir) };
}

// The end of the child session's conversation: what was asked and what it said, from its copy or else its original transcript.
export function talkText(sessionId) {
  if (!sessionId) return null;
  const entries = readEntries(path.join(archiveDir(), `${sessionId}.jsonl`)) ?? readEntries(transcriptOf(sessionId) ?? "") ?? [];
  const said = entries.flatMap((e) => {
    if ((e.type !== "user" && e.type !== "assistant") || e.isSidechain) return [];
    const c = e.message?.content;
    const text = typeof c === "string" ? c : (c ?? []).filter((p) => p.type === "text").map((p) => p.text).join("\n");
    return text.trim() && !/^\s*</.test(text) ? [`${e.type === "user" ? "使用者" : "子 session"}：${text.trim()}`] : [];
  });
  const text = said.join("\n\n");
  return text ? text.slice(-CONTEXT_MAX) : null;
}

// The prompt for a typed question: the worktree, this ticket's planning files to read, and the child session's conversation.
export function askPrompt(wt, x, st, q) {
  const plans = ticketPlans(wt);
  const talk = talkText(x.session ?? st.sessions.at(-1));
  const prompt = [
    "使用者在審核一件 coding agent 替他做的決定，問了一個問題。",
    `程式碼在這個 worktree：${wt.path}`,
    "先讀規劃檔與相關程式碼再答，三句內白話，不寫程式碼、不用 Markdown。",
    "最後一行寫『出處：<檔案:行號>』最多三個，同一行用「、」隔開。",
    "讀完仍查不到才回『查不到：<缺什麼>』，不推測。",
    "",
    ...(plans.files.length ? ["這張票的規劃檔：", ...plans.files.map((f) => `- ${f}`), ""] : []),
    ...(talk ? ["子 session 的對話（最後一段）：", talk, ""] : []),
    "這一件：",
    itemText(x),
    ...x.asks.flatMap((r) => [`先前問：${r.q}`, `先前答：${r.a}`]),
    "",
    `問題：${q}`,
  ].join("\n");
  return { prompt, dirs: plans.dirs };
}

export function askQuestion(wt, x, st, q, ask = askModel) {
  const { prompt, dirs } = askPrompt(wt, x, st, q);
  return ask(prompt, { read: { dirs }, cwd: wt.path, timeout: ASK_TIMEOUT });
}

const itemText = (x) => [`題目：${x.question}`, `當前方案：${x.plan}`, `依據：${x.basis?.kind === "precedent" ? x.basis.source : "沒有前例"}`, `影響範圍：${x.impact}`].join("\n");

const examplesDir = (wt) => path.join(path.dirname(reviewFile(wt.repo, wt.branch)), "examples");

// An example for one item: screenshots it came with (a prototype's marked as such), else a mermaid flow for logic or one「如果…，會…」for a simple behaviour.
export function makeExample(wt, x, ask = askModel) {
  fs.mkdirSync(examplesDir(wt), { recursive: true });
  const file = path.join(examplesDir(wt), `${x.n}-${x.asks.length + 1}.md`);
  const s = x.screens ?? null;
  if (s?.before || s?.after || s?.prototype) {
    const body = [`# 第 ${x.n} 件：${x.question}`, ""];
    if (s.before || s.after) body.push(`改前`, "", s.before ? `![改前](${s.before})` : "（缺圖）", "", `改後`, "", s.after ? `![改後](${s.after})` : "（缺圖）");
    else body.push("這是原型", "", `![原型](${s.prototype})`);
    fs.writeFileSync(file, `${body.join("\n")}\n`);
    return { file, answer: s.before || s.after ? "改前改後截圖：按 o 打開" : "原型截圖（這是原型）：按 o 打開" };
  }
  const out = ask(
    [
      "下面是一件審核項目。替它寫一個讓人一眼看懂的範例，只輸出一行 JSON。",
      "邏輯複雜（有分支、多個步驟）就給流程圖：{\"kind\":\"flow\",\"mermaid\":\"flowchart TD\\n...\"}",
      "簡單行為就給一個情境：{\"kind\":\"scenario\",\"text\":\"如果…，會…\"}，40 字內、白話、不寫程式碼。",
      "",
      itemText(x),
    ].join("\n"),
  );
  let v = null;
  try {
    v = JSON.parse(String(out ?? "").match(/\{[\s\S]*\}/)?.[0] ?? "null");
  } catch {}
  if (v?.kind === "flow" && v.mermaid) {
    fs.writeFileSync(file, `# 第 ${x.n} 件：${x.question}\n\n\`\`\`mermaid\n${String(v.mermaid).trim()}\n\`\`\`\n`);
    return { file, answer: "流程圖：按 o 打開" };
  }
  const text = v?.kind === "scenario" && /如果.*會/.test(v.text ?? "") ? v.text : null;
  if (!text) return null;
  fs.writeFileSync(file, `# 第 ${x.n} 件：${x.question}\n\n${text}\n`);
  return { file, answer: text };
}

function tellAdvisor(items) {
  if (!advisorReady()) return;
  const byPrediction = new Map();
  for (const x of items.filter((x) => x.predictionId && ["passed", "edited"].includes(x.status))) byPrediction.set(x.predictionId, (byPrediction.get(x.predictionId) ?? true) && x.status === "passed");
  for (const [id, hit] of byPrediction) runAdvisor(["verdict", "--prediction", id, "--hit", hit ? "yes" : "no"], { timeout: 60_000 });
}

// Everything reviewed, of the whole worktree or of one session (`cell`): the result is queued for its session before the items are closed,
// so nothing between the two can lose it; the advisor learns which guesses held.
export function finishRound(wt, { by = "panel", cell = null, events = readEvents() } = {}) {
  const st = stateOf(wt);
  const groups = new Map();
  const owner = ownerFinder(events);
  for (const x of st.open) {
    const { session } = owner(wt, st, x);
    const key = cellKey(wt.path, session);
    if (!cell || cell === key) groups.set(key, { session, items: [...(groups.get(key)?.items ?? []), x] });
  }
  const all = [...groups.values()].flatMap((g) => g.items);
  const left = all.filter((x) => x.status === "pending");
  if (left.length) return { ok: false, line: `還有 ${left.length} 件沒審：${left.map((x) => x.n).join("、")}` };
  const parts = [...groups.values()].map(({ session, items }) => {
    const passed = items.filter((x) => x.status === "passed").length;
    const edited = items.filter((x) => x.status === "edited");
    const message = [DONE_MESSAGE(passed, edited.length), ...(edited.length ? ["", "調整的件：", ...edited.map((x) => `${x.n}. ${x.question}：調整為 ${x.edit}`)] : [])].join("\n");
    const sessions = [...(session ? [] : st.blocked.map((b) => b.session)), ...items.map((x) => x.session)].filter(Boolean);
    queueReview(wt.path, message, [...new Set(sessions)]);
    append(wt, { event: "done", by, passed, edited: edited.length, ns: items.map((x) => x.n) });
    return { passed, edited: edited.length, message, sessions };
  });
  tellAdvisor(all);
  const sum = (k) => parts.reduce((n, p) => n + p[k], 0);
  return { ok: true, passed: sum("passed"), edited: sum("edited"), message: parts.map((p) => p.message).join("\n\n"), sessions: parts.flatMap((p) => p.sessions), parts };
}

// The user answered a batch sheet with these items printed under it: they pass, whatever was not printed stays as it is.
export function passShown(wt, ns) {
  const shown = stateOf(wt).open.filter((x) => ns.includes(x.n) && x.status === "pending");
  if (!shown.length) return;
  for (const x of shown) passItem(wt, x, "reply");
  append(wt, { event: "done", by: "reply", passed: shown.length, edited: 0, ns: shown.map((x) => x.n) });
  tellAdvisor(stateOf(wt).items.filter((x) => shown.some((s) => s.n === x.n)));
}

const CHANGES_STATE = new Set(["pass", "pass-all", "edit", "undo", "ask", "example", "done", "page", "autostart"]);
const ADDED = { must: "要先審才能動工", daily: "每天審核", list: "只列清單" };
const FACT_FLAGS = ["type", "undo", "stake", "why", "then", "else"];

// Prepared for the page, and shown at once when it holds the child back.
function announce(wt, n, tier) {
  startPrep(wt, n);
  if (tier === "must") showPage({ focus: wt.path, session: stateOf(wt).items.find((x) => x.n === n)?.session ?? null });
}

export async function reviewCommand(values, positionals, { deliver }) {
  const [sub] = positionals;
  if (!sub) die(USAGE);
  if (CHANGES_STATE.has(sub) && process.env.CLAUDE_CODE_SESSION_ID && !registeredConsole()) die("審核狀態只能由中控台、焦點面板與審核頁改");
  const basis = () => basisFrom({ basis: values.basis, source: values.source, quote: values.quote });
  if (sub === "add") {
    if (values.by !== undefined && values.by !== "child") die("沒有寫入：review add 只收子 session 自己的決定，不能自稱是代回");
    const wt = worktree(values);
    const r = addItem(wt, {
      question: values.question,
      plan: values.plan,
      basis: basis(),
      impact: values.impact,
      by: "child",
      stop: values.stop,
      ticket: values.ticket ?? null,
      session: values.session ?? process.env.CLAUDE_CODE_SESSION_ID ?? null,
      screens: values.before || values.after || values.prototype ? Object.fromEntries(["before", "after", "prototype"].map((k) => [k, values[k] ? path.resolve(values[k]) : null])) : null,
      ...Object.fromEntries(FACT_FLAGS.map((k) => [k, values[k]])),
    });
    if (!r.ok) die(["沒有寫入：", ...r.problems.map((p) => problemLine(r.n, p))].join("\n"));
    announce(wt, r.n, r.line.tier);
    console.log(`[${tagOf(wt, readNames())}] 已記下第 ${r.n} 件：${ADDED[r.line.tier]}`);
    if (r.line.basis?.missing) console.log(`出處查不到：${r.line.basis.missing}，照沒有前例分級`);
    if (values.tier !== undefined) console.log("--tier 不採用，級別由程式判");
    return;
  }
  if (sub === "correct") {
    const wt = worktree(values);
    const n = number(values);
    const tag = tagOf(wt, readNames());
    const given = Object.fromEntries(["question", "plan", "impact", ...FACT_FLAGS].filter((k) => values[k] !== undefined).map((k) => [k, values[k]]));
    if (values.basis !== undefined || values.source !== undefined) given.basis = basis();
    const r = values.void !== undefined ? voidItem(wt, n, values.void) : correctItem(wt, n, given);
    if (!r.ok) die(["沒有寫入：", ...r.problems.map((p) => problemLine(n, p))].join("\n"));
    if (values.void !== undefined) return console.log(`[${tag}] 已把第 ${n} 件標成作廢，等使用者收掉`);
    announce(wt, n, r.tier === "must" && r.was === "must" ? "daily" : r.tier);
    return console.log(`[${tag}] 已更正第 ${n} 件：${ADDED[r.tier]}`);
  }
  if (sub === "sheet") {
    const wt = worktree(values);
    const st = stateOf(wt);
    const tag = tagOf(wt, readNames());
    if (values.markdown) return console.log(sheetMarkdown(st.items).join("\n"));
    const listed = values.all && st.listed.length ? [`只列清單 ${st.listed.length} 件（沒問你，寫進 PR 說明）：`, ...sheetMarkdown(st.listed)] : [];
    if (st.open.length === 0) {
      const hint = !values.all && st.listed.length ? `；另有 ${st.listed.length} 件只列清單，加 --all 看` : "";
      return console.log([`[${tag}] 沒有待審的決定${hint}`, ...(listed.length ? ["", ...listed] : [])].join("\n"));
    }
    const problems = sheetProblems(st.open);
    if (problems.length) die(["審核單不產生：", ...problems].join("\n"));
    return console.log([...sheetLines({ tag, wt, pr: prOf(wt), open: st.open, width: Number(values.width) || 70 }), ...(listed.length ? ["", ...listed] : [])].join("\n"));
  }
  if (sub === "page") {
    const already = runningPage()?.open;
    const url = showPage({ wait: true });
    if (!url) die(NOT_OPENED);
    const { count } = waitingTally();
    return console.log(`${already ? "每日審核頁已經開著" : "已打開每日審核頁"}：${url}（待審 ${count} 件）`);
  }
  if (sub === "autostart") {
    const r = autostart(positionals[1] ?? "status");
    if (!r.ok) die(r.line);
    return console.log(r.line);
  }
  if (sub === "stats") {
    const days = Number(values.days ?? 14);
    if (!(days > 0)) die("--days 要填天數");
    return console.log(statsLines(reviewStats({ days })).join("\n"));
  }
  if (sub === "data") {
    const wt = worktree(values);
    const st = stateOf(wt);
    return console.log(JSON.stringify({ ...sheetData({ tag: tagOf(wt, readNames()), wt, pr: values.json ? prOf(wt) : null, st }), problems: sheetProblems(st.open) }));
  }
  if (sub === "status") {
    const wt = worktree(values);
    const st = stateOf(wt);
    return console.log(JSON.stringify({ pending: waitingItems(st).length, must: mustLeft(st).length, listed: st.listed.length, approved: !gated(st), locked: gated(st) && !!st.lock }));
  }
  if (sub === "pass" || sub === "edit") {
    const wt = worktree(values);
    const n = number(values);
    const x = item(stateOf(wt), n);
    const to = String(values.to ?? "").trim();
    if (sub === "edit" && !to) die("要帶 --to <改成什麼>");
    if (sub === "edit" && x.voided) die(`第 ${n} 件已作廢，只能收掉`);
    if (sub === "pass") passItem(wt, x, values.by ?? "panel");
    else append(wt, { event: "edit", n, to, by: values.by ?? "panel" });
    return console.log(sub === "pass" ? `第 ${n} 件已${x.voided ? "收掉" : "通過"}` : `第 ${n} 件調整為：${to}`);
  }
  if (sub === "undo") {
    const wt = worktree(values);
    const n = number(values);
    const x = item(stateOf(wt), n);
    if (x.status === "pending") die(`第 ${n} 件本來就是待審`);
    append(wt, { event: "undo", n, by: values.by ?? "panel" });
    return console.log(`第 ${n} 件已退回待審`);
  }
  if (sub === "pass-all") {
    const wt = worktree(values);
    const st = stateOf(wt);
    const { past } = sections(st.open);
    const left = past.filter((x) => x.status === "pending");
    for (const x of left) passItem(wt, x, values.by ?? "panel");
    return console.log(`「照你過去的回答」通過 ${left.length} 件`);
  }
  if (sub === "ask" || sub === "example") {
    const wt = worktree(values);
    const n = number(values);
    const x = item(stateOf(wt), n);
    const q = sub === "example" ? "" : String(values.q ?? "").trim();
    if (!q) {
      const ex = makeExample(wt, x);
      if (!ex) die(`第 ${n} 件的範例沒產生出來`);
      append(wt, { event: "ask", n, q: "（要範例）", a: ex.answer, example: ex.file });
      return console.log(ex.answer);
    }
    const a = askQuestion(wt, x, stateOf(wt), q);
    if (!a) die(`第 ${n} 件的問題沒有得到回答`);
    append(wt, { event: "ask", n, q, a });
    return console.log(a);
  }
  if (sub === "done") {
    const wt = worktree(values);
    const r = finishRound(wt, { by: values.by ?? "panel", cell: values.cell ?? null });
    if (!r.ok) die(r.line);
    console.log(`[${tagOf(wt, readNames())}] 審核完成：${r.passed} 件通過、${r.edited} 件調整`);
    return console.log(r.parts.length ? await deliver(wt) : "沒有要送的");
  }
  die(USAGE);
}
