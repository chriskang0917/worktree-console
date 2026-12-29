// What one shell command (or MCP call) would do to a review: run a gate, change the review's state, or merge.
import path from "node:path";

const OPERATORS = ";|&()`\n";

// Bodies of heredocs that do not feed a shell are text, not commands.
function dropHeredocs(cmd) {
  const out = [];
  const lines = String(cmd).split("\n");
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = lines[i].match(/<<-?\s*(["']?)([A-Za-z_]\w*)\1/);
    if (!m || /\b(ba|z|da)?sh\b[^|;&]*<<|\|\s*(ba|z|da)?sh\b/.test(lines[i])) continue;
    while (i + 1 < lines.length && lines[i + 1].trim() !== m[2]) i++;
    i++;
  }
  return out.join("\n");
}

// The words of each simple command, quotes and backslashes resolved; a `sh -c` or `eval` string is read as commands of its own.
export function segments(cmd, depth = 0) {
  const list = [];
  let words = [];
  let cur = "";
  let has = false;
  let quote = null;
  const word = () => {
    if (cur || has) words.push(cur);
    cur = "";
    has = false;
  };
  const end = () => {
    word();
    if (words.length) list.push(words);
    words = [];
  };
  const s = depth ? String(cmd) : dropHeredocs(cmd);
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "\\" && i + 1 < s.length && (!quote || /["\\$`\n]/.test(s[i + 1]))) {
      i++;
      if (s[i] !== "\n") cur += s[i];
      else if (!quote) word();
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      has = true;
      continue;
    }
    if (ch === "&" && (s[i - 1] === ">" || s[i + 1] === ">")) {
      cur += ch;
      continue;
    }
    if (OPERATORS.includes(ch)) {
      end();
      continue;
    }
    if (/\s/.test(ch)) {
      word();
      continue;
    }
    cur += ch;
  }
  end();
  if (depth >= 3) return list;
  return list.flatMap((w) => {
    const nested = [];
    for (let i = 0; i < w.length; i++) {
      if (/(^|\/)(ba|z|da)?sh$/.test(w[i])) {
        const c = w.findIndex((x, k) => k > i && /^-[a-z]*c$/.test(x));
        if (c > 0 && w[c + 1]) nested.push(w[c + 1]);
      }
      if (w[i] === "eval") nested.push(w.slice(i + 1).join(" "));
      for (const m of w[i].matchAll(/\$\(([^()]*)\)|`([^`]*)`/g)) nested.push(m[1] ?? m[2]);
    }
    return [w, ...nested.flatMap((n) => segments(n, depth + 1))];
  });
}

const isFlow = (w) => /(^|\/)flow\.(mjs|py)$/.test(w) || /^\$\{?FLOW\}?$/.test(w);
const isConsoleScript = (w) => /(^|\/)console\.mjs$/.test(w);
const isRedirect = (w) => /^\d*[<>]/.test(w);

// The only `console.mjs review` calls a child may make; whatever else, or a word the shell fills in later, is the console's.
export const CHILD_SUBCOMMANDS = new Set(["add", "correct", "sheet", "data", "status", "stats"]);
const REVIEW_MODULE = /review(-[a-z]+)?\.mjs/;
const INLINE = /^(-e|-p|-pe|--eval|--print|--input-type(=.*)?)$/;
const OPENER = /\bWORKTREE_CONSOLE_REVIEW_OPEN=|\bNODE_OPTIONS=/;

function reviewCall(w, vars) {
  const at = w.findIndex((x) => isConsoleScript(x) || (/^\$\{?\w+\}?$/.test(x) && vars.has(x.replace(/[${}]/g, ""))));
  if (at < 0) return null;
  const rest = w.slice(at + 1).filter((x) => !isRedirect(x));
  if (rest[0] !== "review" && !/[$`]/.test(rest[0] ?? "")) return null;
  const sub = rest[1] ?? "";
  if (rest[0] === "review" && CHILD_SUBCOMMANDS.has(sub) && !w.some((x) => OPENER.test(x))) return { sub, ok: true };
  if (rest[0] === "review" && !sub && !w.includes("xargs")) return { sub, ok: true };
  return { sub, ok: false };
}

// Which gate a command hits: `approve` / `confirm-spec` as the word after a flow script, `handoff-files.mjs` anywhere; `reopen` is noted for the marker.
// `review`: the subcommand when the whole command is one `node console.mjs review …`; `forbidden`: it would change the review's state, however it is written.
export function classifyCommand(cmd) {
  const list = segments(cmd);
  const vars = new Set(list.flat().flatMap((w) => (/^[A-Za-z_]\w*=.*console\.mjs$/.test(w) ? [w.split("=")[0]] : [])));
  const exported = list.some((w) => w.some((x) => OPENER.test(x)));
  let gate = null;
  let reopen = false;
  let forbidden = false;
  const calls = [];
  for (const w of list) {
    const call = reviewCall(w, vars);
    if (call) calls.push(call);
    if (call && (!call.ok || exported)) forbidden = true;
    if (w.some((x) => INLINE.test(x)) && w.some((x) => /(^|\/)node$/.test(x)) && w.some((x) => REVIEW_MODULE.test(x))) forbidden = true;
    for (let i = 0; i < w.length; i++) {
      if (isFlow(w[i])) {
        if (w[i + 1] === "approve") gate = gate ?? "approve";
        if (w[i + 1] === "confirm-spec") gate = gate ?? "confirm-spec";
        if (w[i + 1] === "reopen") reopen = true;
      }
      if (/(^|\/)handoff-files\.mjs$/.test(w[i])) gate = gate ?? "handoff-files";
    }
  }
  const alone = list.length === 1 && calls.length === 1 && /^(\S*\/)?node$/.test(list[0][0]) && isConsoleScript(list[0][1] ?? "");
  return { gate, review: alone ? calls[0].sub : null, reopen, forbidden, merge: mergeOf(list, String(cmd)), dirs: movedTo(list) };
}

// Folders the command moves to before it acts.
const movedTo = (list) => list.flatMap((w) => (w[0] === "cd" && w[1] ? [w[1]] : []).concat(w.flatMap((x, i) => (x === "-C" && w[i + 1] ? [w[i + 1]] : []))));

const DRAFT_TITLE = /^\s*\[?(draft|wip)\b/i;
const GRAPHQL = /mergePullRequest|enablePullRequestAutoMerge|enqueuePullRequest|markPullRequestReadyForReview|mergeRequestAccept|mergeRequestSetDraft/;
const MERGE_PATH = /\/(pulls|merge_requests)\/[^/\s]+\/(merge|auto-merge)\b|\/merges\b/;
const OPEN_PATH = /\/(pulls|merge_requests)\/?(\?.*)?$/;

function flagOf(args, ...names) {
  for (let i = 0; i < args.length; i++) {
    for (const n of names) {
      if (args[i] === n) return args[i + 1] ?? "";
      if (args[i].startsWith(`${n}=`)) return args[i].slice(n.length + 1);
    }
  }
  return null;
}

function apiMerge(args) {
  const method = (flagOf(args, "-X", "--method", "--request") ?? args.find((x) => /^-X[A-Z]+$/.test(x))?.slice(2) ?? "").toUpperCase();
  const fields = args.some((x) => /^(-f|-F|--field|--raw-field|--form|--input|-d|--data(-\w+)?|--json)(=|$)/.test(x));
  const writes = method ? method !== "GET" : fields;
  if (args.some((x) => GRAPHQL.test(x))) return "merge";
  if (!writes) return null;
  if (args.some((x) => MERGE_PATH.test(x))) return "merge";
  const opens = method === "POST" || !method;
  const draft = args.some((x) => /draft["']?\s*[=:]\s*true/i.test(x) || /^title=\s*\[?(draft|wip)\b/i.test(x));
  if (opens && args.some((x) => OPEN_PATH.test(x)) && !draft) return "open";
  return null;
}

const cliMerge = {
  gh(sub, verb, args) {
    if (sub !== "pr") return null;
    if (verb === "merge") return "merge";
    if (verb === "ready") return args.includes("--undo") ? null : "merge";
    if (verb === "create" || verb === "new") return args.some((x) => x === "--draft" || x === "--draft=true" || /^-[a-zA-Z]*d[a-zA-Z]*$/.test(x)) || args.includes("--dry-run") ? null : "open";
    return null;
  },
  glab(sub, verb, args) {
    if (sub !== "mr") return null;
    if (verb === "merge" || verb === "accept") return "merge";
    if (verb === "update") return args.some((x) => x === "--ready" || x === "--ready=true" || x === "-r") ? "merge" : null;
    if (verb === "create" || verb === "new") return args.some((x) => /^--(draft|wip)(=true)?$/.test(x)) || DRAFT_TITLE.test(flagOf(args, "--title", "-t") ?? "") ? null : "open";
    return null;
  },
  tea(sub, verb, args) {
    if (!["pr", "pull", "pulls"].includes(sub)) return null;
    if (verb === "merge" || verb === "m") return "merge";
    if (verb === "create" || verb === "c") return DRAFT_TITLE.test(flagOf(args, "--title", "-t") ?? "") ? null : "open";
    return null;
  },
};
const TAKES_VALUE = new Set(["-R", "--repo", "--login", "-l", "--remote", "--hostname", "-r"]);

// `merge` for merging, turning a draft ready or auto-merge; `open` for opening one that is not a draft.
function mergeOf(list) {
  for (const w of list) {
    if (w.some((x) => /(^|\/)curl$/.test(x)) && w.some((x) => MERGE_PATH.test(x)) && w.some((x) => /^-?X?(PUT|POST)$/.test(x) || /^(-d|--data)/.test(x))) return "merge";
    for (let i = 0; i < w.length; i++) {
      const tool = path.basename(w[i]);
      if (!cliMerge[tool]) continue;
      const args = w.slice(i + 1);
      const words = [];
      for (let k = 0; k < args.length && words.length < 2; k++) {
        if (TAKES_VALUE.has(args[k])) k++;
        else if (!args[k].startsWith("-")) words.push(args[k]);
      }
      const hit = words[0] === "api" ? apiMerge(args) : cliMerge[tool](words[0], words[1], args);
      if (hit) return hit;
    }
  }
  return null;
}

// The same for an MCP tool, by its name and what it is given.
export function mcpMerge(tool, input = {}) {
  const name = String(tool ?? "").match(/^mcp__.+__(.+)$/)?.[1]?.toLowerCase();
  if (!name) return null;
  if (/^(merge|accept|automerge|auto_merge|enable_auto_?merge|enqueue)(_|$)/.test(name) && /pull|merge_request|_pr\b|_mr\b|branch|auto|queue/.test(name)) return "merge";
  if (/ready_for_review|mark_.*ready/.test(name)) return "merge";
  if (/(pull_request|merge_request|_pr|_mr)$/.test(name)) {
    if (/^(update|edit)/.test(name) && (input.draft === false || input.auto_merge === true || /^merge/.test(String(input.state_event ?? "")))) return "merge";
    if (/^(create|open|new)/.test(name) && input.draft !== true && !DRAFT_TITLE.test(input.title ?? "")) return "open";
  }
  return null;
}
