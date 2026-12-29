#!/usr/bin/env node
// The review gate. PreToolUse holds back dev-flow's approve, the backend's confirm-spec, define-goal's handoff-files.mjs and edits inside
// the worktree while a 必問 item is unreviewed, and merging while anything is; PostToolUse locks a session whose Bash changed the worktree meanwhile.
// When it cannot read the records it denies and says why rather than letting the call through.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BLOCK_MESSAGE,
  GATE_LABEL,
  addFilesItem,
  append,
  begun,
  changedSince,
  editAllowed,
  gated,
  isPlanningArtifact,
  mustLeft,
  real,
  reviewsHome,
  snapshot,
  stateOf,
  tagOf,
  touchesReviews,
  unreviewed,
  worktreeOf,
} from "../skills/worktree-console/scripts/review.mjs";
import { classifyCommand, mcpMerge } from "../skills/worktree-console/scripts/review-command.mjs";
import { TYPES, planningNow } from "../skills/worktree-console/scripts/review-tier.mjs";
import { showPage } from "../skills/worktree-console/scripts/review-open.mjs";
import { readNames } from "../skills/worktree-console/scripts/lib.mjs";
import { registeredConsole } from "../skills/worktree-console/scripts/log.mjs";
import { URGENT } from "../skills/worktree-console/scripts/urgency.mjs";

const EDITS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const CONSOLE = fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url));

function readInput() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

const deny = (reason) => ({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } });
const fileOf = (input) => input.tool_input?.file_path ?? input.tool_input?.notebook_path ?? null;
const snapFile = (session, id) => path.join(reviewsHome(), ".snap", `${session ?? "x"}-${id ?? "last"}.json`);
const tag = (wt) => tagOf(wt, readNames());
const inWorktree = (wt, file) => {
  const rel = path.relative(wt.path, real(path.isAbsolute(file) ? file : path.join(wt.path, file)));
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : null;
};

function mustText(wt, st, gate) {
  const left = mustLeft(st);
  const what = gate === "edit" ? "先不能改檔" : `先不能跑${GATE_LABEL[gate]}`;
  return [`[${tag(wt)}] 還有 ${left.length} 件必問沒審，${what}：${left.map((x) => x.question).join("、")}`, `${BLOCK_MESSAGE}。`, `審核單：node "${CONSOLE}" review sheet`].join("\n");
}

// The worktree the call runs in, then the ones its command moves to.
function worktreesOf(input, dirs = []) {
  const cwd = input.cwd ?? process.cwd();
  const seen = new Map();
  for (const d of [cwd, ...dirs.map((x) => path.resolve(cwd, x))]) {
    const wt = fs.existsSync(d) ? worktreeOf(d) : null;
    if (wt && !seen.has(wt.path)) seen.set(wt.path, wt);
  }
  return [...seen.values()];
}

// Exported for tests: the decision for one PreToolUse call, or null to let it through.
export function preToolUse(input, { consoleCheck = registeredConsole } = {}) {
  const tool = input.tool_name;
  const cmd = tool === "Bash" ? String(input.tool_input?.command ?? "") : null;
  const file = EDITS.has(tool) ? fileOf(input) : null;
  const cls = cmd !== null ? classifyCommand(cmd) : null;
  const merge = cls?.merge ?? mcpMerge(tool, input.tool_input);
  if (cmd === null && !file && !merge) return null;
  const intoReviews = file && !path.relative(real(reviewsHome()), real(path.resolve(input.cwd ?? ".", file))).startsWith("..");
  if (cls?.forbidden || (cls && cls.review === null && touchesReviews(cmd)) || intoReviews) {
    if (!consoleCheck(input.session_id)) return deny("審核狀態只能由中控台、焦點面板與審核頁寫；子 session 只能用 console.mjs review add／correct 記下決定。");
  }
  if (cls?.review) return null;
  try {
    const session = input.session_id ?? null;
    const [here, ...others] = worktreesOf(input, merge ? cls?.dirs : []);
    if (merge) {
      for (const wt of [here, ...others].filter(Boolean)) {
        const left = unreviewed(stateOf(wt));
        if (!left.length) continue;
        append(wt, { event: "blocked", session, gate: "merge" });
        return deny([`[${tag(wt)}] 還有 ${left.length} 件沒審，先不能合併`, ...(merge === "open" ? ["可以先開 draft。"] : []), "停下等使用者在審核頁審完。"].join("\n"));
      }
    }
    if (!here || (cmd === null && !file)) return null;
    const wt = here;
    const st = stateOf(wt);
    if (!gated(st)) {
      if (cls?.gate && st.started !== "gate") append(wt, { event: "started", via: "gate", gate: cls.gate, session });
      if (cmd !== null && watching(wt, st)) keepSnapshot(input, wt);
      return null;
    }
    if (st.lock && st.lock.session === input.session_id) {
      return deny(`這個 session 已鎖住：必問還沒審就用 Bash 改了 ${st.lock.files.join("、")}。只能跑 console.mjs review 開頭的指令。${BLOCK_MESSAGE}。`);
    }
    if (cls?.gate || (file && !editAllowed(wt, file))) {
      const gate = cls?.gate ?? "edit";
      append(wt, { event: "blocked", session, gate });
      return deny(mustText(wt, st, gate));
    }
    if (cmd !== null) keepSnapshot(input, wt);
    return null;
  } catch (error) {
    return deny(`讀不到審核紀錄或檢查出錯，先不放行：${error?.message ?? error}`);
  }
}

function keepSnapshot(input, wt) {
  const file = snapFile(input.session_id, input.tool_use_id);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(snapshot(wt.path)));
}

// Changes are looked at until the worktree is known to be past planning.
const watching = (wt, st) => st.started !== "gate" && (!(st.started || st.approved) || planningNow(wt));

// Files changed with nothing 必問 waiting: secret-looking ones go on the sheet, the rest is one line while a plan is open and the start of the work otherwise.
function noteChange(wt, st, changed, session) {
  if (!changed.length || !watching(wt, st)) return null;
  const secret = addFilesItem(wt, changed, { session });
  if (secret) showPage({ focus: wt.path });
  const rest = changed.filter((f) => !(secret?.files ?? []).includes(f));
  let hint = null;
  if (planningNow(wt)) {
    const fresh = rest.filter((f) => !st.hinted.has(f));
    if (fresh.length) {
      append(wt, { event: "hint", files: fresh, session });
      hint = `[${tag(wt)}] 規劃階段改了這些檔：${fresh.join("、")}`;
    }
  } else if (rest.length && !st.started) append(wt, { event: "started", via: "edit", session });
  if (secret) return { decision: "block", reason: `[${tag(wt)}] 已記下第 ${secret.n} 件：要先審才能動工（規劃階段改了 ${secret.files.join("、")}）。${BLOCK_MESSAGE}。`, ...(hint ? { systemMessage: hint } : {}) };
  return hint ? { systemMessage: hint } : null;
}

// Exported for tests: what PostToolUse says after a call, or null.
export function postToolUse(input) {
  const tool = input.tool_name;
  try {
    const wt = worktreeOf(input.cwd ?? process.cwd());
    if (!wt) return null;
    const cls = tool === "Bash" ? classifyCommand(String(input.tool_input?.command ?? "")) : null;
    let st = stateOf(wt);
    const session = input.session_id ?? null;
    if ((st.approved || st.started) && cls?.reopen) {
      append(wt, { event: "cleared", reason: "dev-flow reopen", session });
      return null;
    }
    if ((st.approved || st.started) && specBackToDraft(wt, input)) {
      append(wt, { event: "cleared", reason: "spec 改回 draft", session });
      return null;
    }
    const edited = EDITS.has(tool) ? fileOf(input) : null;
    if (edited) {
      const rel = inWorktree(wt, edited);
      return rel && !isPlanningArtifact(rel) && !gated(st) ? noteChange(wt, st, [rel], session) : null;
    }
    if (tool !== "Bash" || cls.review !== null) return null;
    const file = snapFile(input.session_id, input.tool_use_id);
    if (!fs.existsSync(file)) return null;
    const before = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.rmSync(file, { force: true });
    st = stateOf(wt);
    const changed = changedSince(before, snapshot(wt.path));
    if (changed.length === 0) return null;
    if (!gated(st)) return noteChange(wt, st, changed, session);
    addFilesItem(wt, changed, { session, stop: "必問沒審完就用 Bash 改檔" });
    append(wt, { event: "lock", session, files: changed });
    append(wt, { event: "blocked", session, gate: "edit" });
    return { decision: "block", reason: `這個 session 已鎖住：必問還沒審就用 Bash 改了 ${changed.join("、")}（檔案沒有還原）。之後改檔與 Bash 都會被擋，只放行 console.mjs review 開頭的指令。${BLOCK_MESSAGE}。` };
  } catch (error) {
    return { decision: "block", reason: `讀不到審核紀錄或檢查出錯：${error?.message ?? error}` };
  }
}

// The backend spec turned back to draft (status: draft) after it was confirmed: planning starts over, so does the review.
function specBackToDraft(wt, input) {
  const file = fileOf(input);
  if (!file && !/spec\.md|draft/.test(String(input.tool_input?.command ?? ""))) return false;
  const specs = file ? [file].filter((f) => path.basename(f) === "spec.md") : findSpecs(wt.path);
  return specs.some((f) => {
    try {
      return /^status:\s*draft\b/m.test(fs.readFileSync(path.resolve(input.cwd ?? wt.path, f), "utf8"));
    } catch {
      return false;
    }
  });
}

function findSpecs(root, depth = 0) {
  if (depth > 4) return [];
  let out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = path.join(root, e.name);
    if (e.isDirectory()) out = out.concat(findSpecs(p, depth + 1));
    else if (e.name === "spec.md") out.push(p);
  }
  return out;
}

// The rules every child session starts with.
export function openingRules() {
  return [
    "【中控台規則】",
    `1. 緊急名單：碰到下面 10 類一律停下問使用者，不自己決定：${URGENT.map((u, i) => `${i + 1}. ${u === "不可逆或對外動作" ? "不可逆或對外動作（推 main、force push、合併、刪資料或 branch、寫 Linear／Slack、改遠端設定）" : u === "代價高的決定" ? "代價高的決定（方向、範圍、資料寫入、權限）" : u}`).join("；")}。一則訊息只要有一題屬於這 10 類，整則都等使用者回。`,
    `2. 其他自己推測的決定照做，並用這個指令記下來：node "${CONSOLE}" review add --question "<題目>" --plan "<當前方案>" --basis "沒有前例" 或 --source "<檔案:行號，或使用者原話>" --quote "<那裡的原文，至少 8 個字>" --impact "<影響範圍>" --type <種類> --undo easy|hard --stake low|high --why "<做到哪裡、碰到什麼才要決定，120 字內>" --then "<照做的話使用者會看到什麼>" --else "<不照的話有什麼別的做法。結果會怎樣>" --stop "<對應停點>"。題目、方案、影響範圍每句一句白話、40 字內、不放程式碼。`,
    `   種類：${Object.entries(TYPES).map(([k, v]) => `${k}＝${v}`).join("、")}。--undo hard＝做了退不回來；--stake high＝做錯了後果嚴重；拿不準就填重的那個。`,
    `   級別由程式判，不用你填：「必問」要停下等使用者審完才能改檔；「每天看」照做，但合併或把 draft 轉正前要審完；「只列清單」照做，寫進 PR 說明，審核頁也看得到。不管哪一級，--why、--then、--else 都要帶。`,
    `   畫面有變的決定加 --before <改前截圖> --after <改後截圖>（本機 dev server 截的），截不到時加 --prototype <原型截圖>；寫錯了、或之後改了做法，用 review correct --n <第幾件> 更正；不需要了用 review correct --n <第幾件> --void "<原因>"。`,
    `3. CLAUDE.md〈停點〉的五個條件都成立，就直接做，不在結尾停下等「開工」「OK」「繼續」。碰到第 1 條的任一類照舊先停；「送出並合併」一定等使用者本人說。`,
    `4. 每次停下，回覆最後一行固定寫「等你：<要使用者做什麼>」或「已完成」，單獨一行、後面不接別的字；中控台靠這行判斷你在不在等使用者。`,
    `記下「必問」或被攔截點擋下時，跑 review sheet、把審核單原樣貼出，然後停下等使用者審核；審完的結果會自動送回來。`,
  ].join("\n");
}

const main = () => {
  const mode = process.argv[2];
  const input = readInput();
  let out = null;
  if (mode === "pre-tool-use") out = preToolUse(input);
  if (mode === "post-tool-use") out = postToolUse(input);
  if (mode === "session-start" && worktreeOf(input.cwd ?? process.cwd())) out = { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: openingRules() } };
  if (out) process.stdout.write(JSON.stringify(out));
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
