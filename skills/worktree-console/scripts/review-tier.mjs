// How much of the user's attention one recorded decision takes: the program decides from the facts the child gives, never from a level it names.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { goalPlan, homeRunFolder, readConfig, readNames, repoBase, runFolder } from "./lib.mjs";
import { promptText, readEntries, transcriptOf } from "./log.mjs";

export const TIERS = { must: "必問", daily: "每天看", list: "只列清單" };
const RANK = { list: 0, daily: 1, must: 2 };
export const TYPES = {
  internal: "內部做法",
  test: "測試",
  git: "git 流程",
  docs: "文件",
  rule: "產品規則",
  definition: "名詞或數字怎麼算",
  visual: "畫面",
  text: "文字",
  data: "資料與權限",
  scope: "範圍",
};
const INSIDE = new Set(["internal", "test", "git", "docs"]);
const SEEN_ON_PAGE = new Set(["visual", "text"]);
const DEFINITION = /怎麼(?:計)?算|如何計?算|計算方式|(?<!自)定義|算幾/;
export const QUOTE_MIN = 8;

export const stricter = (a, b) => ((RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a);
export const asksDefinition = (...texts) => texts.some((t) => DEFINITION.test(String(t ?? "")));

// The order is fixed: what cannot be undone or costs much, then definitions, then a checked precedent, then what only the code sees.
export function tierOf({ type, undo, stake, definition = false, cited = false, begun = false, confirmPage = false }) {
  if (undo === "hard" || stake === "high") {
    const why = undo === "hard" && stake === "high" ? "退不回來，做錯了後果也嚴重" : undo === "hard" ? "做了退不回來" : "做錯了後果嚴重";
    return { tier: "must", why };
  }
  if (type === "definition" || definition) return { tier: "daily", why: TYPES.definition };
  if (cited) return { tier: "list", why: "有出處" };
  if (INSIDE.has(type)) return { tier: "list", why: TYPES[type] };
  if (begun && SEEN_ON_PAGE.has(type)) return confirmPage ? { tier: "list", why: "會在確認頁上看到" } : { tier: "daily", why: TYPES[type] };
  if (begun) return { tier: "list", why: "已動工，改得回來" };
  return { tier: "daily", why: TYPES[type] ?? "" };
}

const CONFIRM_PAGE_REPOS = ["sara-v2-frontend", "sara-v3-frontend"];
export function hasConfirmPage(repo) {
  const list = readConfig()?.confirmPageRepos;
  return (Array.isArray(list) ? list : CONFIRM_PAGE_REPOS).includes(repo);
}

const SECRET = [/^\.env(\..*)?$/i, /\.env$/i, /\.(pem|key|p12|pfx|keystore|jks)(\..*)?$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /^\.(netrc|pgpass|npmrc)$/i, /^credentials(\..*)?$/i];
const TEMPLATE = /\.(example|sample|template|dist)$|\.pub$/i;
// By name alone: a file that looks secret is never opened.
export function secretName(file) {
  const base = path.basename(String(file));
  return !TEMPLATE.test(base) && SECRET.some((re) => re.test(base));
}

// --- precedents ---

const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
const FROM_CONSOLE = /^\s*(（中控台|接手交棒：|本次任務依|\[Request interrupted)/;
const PASTED = /<(pasted_content|system-reminder)\b[\s\S]*?<\/\1>/g;

// What the user typed in this session: no tool output, command wrapper, notification, pasted block or line the console wrote.
export function typedByUser(entries) {
  return (entries ?? []).flatMap((e) => {
    if (e.isSidechain) return [];
    const queued = e.type === "attachment" && e.attachment?.type === "queued_command" ? e.attachment : null;
    const kind = (queued ?? e).origin?.kind;
    if ((kind && kind !== "human") || e.promptSource === "sdk") return [];
    const text = queued ? (kind === "human" ? queued.prompt : null) : promptText(e);
    if (typeof text !== "string") return [];
    const own = text.replace(PASTED, " ");
    return own.trim() && !/^\s*</.test(own) && !FROM_CONSOLE.test(own) ? [own] : [];
  });
}

const NEAR = 5;
const MAX_SOURCE = 2 * 1024 * 1024;

function inFile(wt, source, quote) {
  const m = source.match(/^(.+?):(\d+)(?:-\d+)?$/);
  if (!m) return false;
  const name = m[1].replace(/^~(?=\/)/, os.homedir());
  const file = path.isAbsolute(name) ? name : path.join(wt.path, name);
  try {
    if (secretName(file) || secretName(fs.realpathSync(file)) || fs.statSync(file).size > MAX_SOURCE) return false;
    const at = Number(m[2]) - 1;
    const lines = fs.readFileSync(file, "utf8").split("\n");
    return at < lines.length && squash(lines.slice(Math.max(0, at - NEAR), at + NEAR + 1).join("\n")).includes(quote);
  } catch {
    return false;
  }
}

// Whether a child's precedent holds: its quote stands near the line it names, or the user typed it in this session.
export function cited(wt, { source, quote, session }) {
  const want = squash(quote);
  if (Array.from(want.replace(/ /g, "")).length < QUOTE_MIN) return false;
  if (inFile(wt, String(source ?? "").trim(), want)) return true;
  const file = transcriptOf(session);
  return !!file && typedByUser(readEntries(file)).some((t) => squash(t).includes(want));
}

// --- planning or building ---

const git = (dir, args) => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
};
const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

// The names a ticket's goal file may go by: the branch, its last part without the ticket, the ticket, the folder and the console's name for it.
export function goalNames(wt) {
  const tail = String(wt.branch).split("/").pop();
  const named = readNames()[wt.path] ?? {};
  const ticket = String(wt.branch).match(/([A-Za-z]+-\d+)/)?.[1]?.toLowerCase();
  return [...new Set([tail, tail.replace(/^[a-z]+-\d+-/i, ""), path.basename(wt.path), named.name, named.nickname, ticket].filter(Boolean))];
}

export const specFiles = (wt) =>
  [wt.path, path.join(wt.path, "backend")].map((d) => path.join(d, ".claude", "scratch", String(wt.branch).replace(/\//g, "-"), "spec.md")).filter((f) => fs.existsSync(f));

// A plan exists and has not been approved: dev-flow's plan.md, the backend's spec.md, or a goal file nobody handed off.
export function planningNow(wt) {
  const folders = [runFolder(wt.path, wt.branch), homeRunFolder(wt.repo, wt.branch)].filter((d) => fs.existsSync(d));
  if (folders.length) return !folders.some((d) => /^status:\s*["']?approved\b/m.test(read(path.join(d, "plan.md")) ?? ""));
  const specs = specFiles(wt);
  if (specs.length) return specs.some((f) => /^status:\s*draft\b/m.test(read(f) ?? ""));
  const goal = goalNames(wt).map((n) => goalPlan(wt.main, n)).find(Boolean);
  return goal ? !goal.handedOff : false;
}

// Whether the worktree already carries work of its own, for a session whose edits no hook saw.
export function hasWork(wt, isPlan) {
  const names = (out) => (out ?? "").split("\n").filter(Boolean);
  const dirty = names(git(wt.path, ["-c", "core.quotePath=false", "status", "--porcelain", "--untracked-files=all"])).map((l) => l.replace(/^.{1,2}\s/, "").split(" -> ").pop());
  if (dirty.some((f) => !isPlan(f))) return true;
  const base = repoBase(wt.path);
  return !!base && names(git(wt.path, ["-c", "core.quotePath=false", "diff", "--name-only", `${base}...HEAD`])).some((f) => !isPlan(f));
}
