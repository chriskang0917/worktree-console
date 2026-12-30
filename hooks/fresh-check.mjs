import fs from "node:fs";
import path from "node:path";
import { linesOf, isNotice, turnStart } from "./ask-first.mjs";
import { consoleHome, isConsole, resultText, terminalHandle, textOf } from "./layout-check.mjs";

const STATE = "fresh-check.json";
const KEEP = 50;
const DEFAULT_MINUTES = 10;
const LISTED = 6;

const SUBCOMMAND = (names) => new RegExp(`console\\.mjs\\b[\\s\\S]*?\\s(?:${names})(?=\\s|$)`);
const LAYOUT = SUBCOMMAND("layout");
const CONSOLE_CALL = /console\.mjs\b/;
const SESSION_CHECK = SUBCOMMAND("board|detail|resolve|after-send|waiting-line|send|answer|close-check|close|await-start|start|open|reply");
const WATCH_CALL = /watch\.mjs\b/;
const WATCH_OUTPUT = /\/tasks\/[\w-]+\.output\b/;
const REMOTE_CHECK = /(?:^|[\s;&|(])(?:gh|glab|tea|curl|ssh|aws|kubectl|docker)\s|git\s(?:-C\s+\S+\s+)?(?:fetch|pull|ls-remote)\b/;
const REMOTE_TOOL = /pull_?request|merge_?request|_[pm]r\b|deploy/i;
const HANDOFF_NOTE = /claude-handoff\/notes\//;

const REMOTE_CLAIM = new RegExp(
  [
    "(?:已|已經|還沒|還沒有|尚未|沒有|未)(?:被|自動|正式)?\\s*(?:合併|併入|merge|部署|上線)",
    "(?:合併|併入|部署|上線)(?:了|完成|成功|失敗)",
    "CI\\s*(?:已經|已|都|全部|全|也|還)?\\s*(?:過|通過|綠|紅|失敗|掛|沒過|在跑|跑完|還沒)",
    "\\b(?:merged|deployed)\\b",
  ].join("|"),
  "i",
);
const SESSION_CLAIM = new RegExp(
  [
    "(?:正在|還在|都在|仍在|在)(?:等|跑|執行|處理|實作|做|卡)",
    "等(?:待|著)?\\s*(?:你|授權|回應|回覆|CI|合併|審核)",
    "卡(?:在|住)|執行中|工作中|閒置|停在|停著",
    "(?:已|已經|都)(?:完成|做完|停下|結束|定稿|推送)",
    "(?:還沒|尚未)(?:完成|做完|停下|開始|動工|推送)",
    "(?:做|跑)完了|完成了",
  ].join("|"),
  "i",
);
// 「合併完成後再關」 states a condition, not a status.
const CONDITION = /^[^，。；]{0,6}(?:後|完|再|才|就|時)|^的話/;
const PENDING = /(?:等|若|如果|要是|有沒有|是否|是不是)[^，。；]{0,6}$/;

const TICKET = /(?<![\w-])(?!(?:API|AC|UTF|SHA|ISO|RFC|CVE|HTTP)-)[A-Z][A-Z0-9]*-\d+(?:#\d+)?(?![\w])/g;
const PULL = /(?<![\w/])[#!]\d{1,5}\b/g;
const NAMED_PULL = /\b(?:MR|PR)\s*(\d{1,5})\b/g;
const BARE_TICKET = /(?<![\w.:/#!-])\d{4,5}(?:#\d+)?(?![\w.:/-]|\s*(?:年|月|分|秒|個|筆|元|次|行|件|字|版|tokens?))/g;

const ADVICE = /(?<!照|依|按|參考|修改|處|(?<!我)的)(?:建議|推薦)(?!書|單|就行|的那|欄|字|順序|值|接下來)|我會選/;
// 「三個文案建議：」 heads a list whose items are the advice; 「建議改成：」 is one piece of advice.
const ADVICE_HEAD = /(?:建議|推薦)(?:如下|做法|有[一二三四五六七八九十兩\d]+[個點項處])?[*\s]*[：:][*\s]*$/;
const RELAYED = /(?:子 session|advisor|對方|agent|他們?|它|審查者?)\s*(?:自己)?(?:的|也|都)?\s*(?:建議|推薦)/i;
const SOURCED = /出處[：:]\s*\S|來源[：:]\s*\S|前例[：:]\s*\S/;
const UNCHECKED = /沒查證|未查證|沒有查證/;
const ITEM = /^\s*(?:[-*+]|\d+[.、)：:]|[a-z][.、)])\s*\S/i;
const SOURCE_LINE = /^\s*(?:[-*+]\s*)?[（(]?(?:出處|來源|沒查證)/;
const FILE = /[\w@~/.-]*\w\.(?:mjs|cjs|jsx?|tsx?|json|jsonl|md|py|ya?ml|html|css|sql|sh|toml|txt)\b/g;
const USER_WORDS = /使用者|你(?:的|說|剛|之前)|原話/;

function readState(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("bad state");
    return { since: value.since ?? {}, turns: value.turns ?? {} };
  } catch (error) {
    if (error?.code === "ENOENT") return { since: {}, turns: {} };
    throw error;
  }
}

function writeState(file, state) {
  const keep = (o) => Object.fromEntries(Object.entries(o).slice(-KEEP));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ since: keep(state.since), turns: keep(state.turns) }));
  fs.renameSync(tmp, file);
}

const last = (o, key, value) => {
  const { [key]: _, ...rest } = o;
  return { ...rest, [key]: value };
};

export function freshMinutes(home = consoleHome()) {
  try {
    const n = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"))?.statusFreshMinutes;
    return typeof n === "number" && n > 0 && Number.isFinite(n) ? n : DEFAULT_MINUTES;
  } catch {
    return DEFAULT_MINUTES;
  }
}

// A resumed or forked session keeps its old transcript, so what was checked before this moment no longer counts; a new one starts empty.
export function freshSessionStart(input, { home = consoleHome(), now = Date.now() } = {}) {
  try {
    if (!input?.session_id || !["resume", "fork"].includes(input.source)) return;
    const file = path.join(home, STATE);
    const state = readState(file);
    writeState(file, { ...state, since: last(state.since, input.session_id, now) });
  } catch {}
}

const timeOf = (e, fallback) => {
  const at = Date.parse(e.timestamp ?? "");
  return Number.isFinite(at) ? at : fallback;
};

// Every successful lookup since `since`, with when it ran, what ran and what it said.
function lookups(entries, since) {
  const calls = new Map();
  const out = [];
  for (const e of entries) {
    if (e.isSidechain) continue;
    const at = timeOf(e, 0);
    const content = e.message?.content;
    if (!Array.isArray(content) || !["user", "assistant"].includes(e.type)) continue;
    for (const part of content) {
      if (e.type === "assistant" && part.type === "tool_use") calls.set(part.id, part);
      if (e.type !== "user" || part.type !== "tool_result" || part.is_error || at < since) continue;
      const call = calls.get(part.tool_use_id);
      if (!call || call.name === "Skill") continue;
      const input = JSON.stringify(call.input ?? {});
      const command = String(call.input?.command ?? "");
      const file = String(call.input?.file_path ?? "");
      const target = command || file;
      const text = resultText(part.content);
      const layout = LAYOUT.test(command);
      const watched = WATCH_OUTPUT.test(target) && !WATCH_CALL.test(command);
      out.push({
        at,
        text,
        layout,
        said: `${input}\n${text}`,
        source: call.input?.description || command.split("\n")[0] || path.basename(file) || call.name,
        printed: watched || CONSOLE_CALL.test(command),
        copied: watched || (call.name === "Bash" && !HANDOFF_NOTE.test(input)),
        session: watched || SESSION_CHECK.test(command),
        remote: REMOTE_CHECK.test(command) || SUBCOMMAND("close-check").test(command) || REMOTE_TOOL.test(call.name),
        fact: !layout && !HANDOFF_NOTE.test(input),
      });
    }
  }
  return out;
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const mentions = (text, ref) => {
  const bare = ref.replace(/^[#!]/, "").replace(/^[A-Z][A-Z0-9]*-(?=\d)/, "");
  return new RegExp(`(?<![A-Za-z0-9])${escape(bare)}(?![A-Za-z0-9])`, "i").test(text);
};

// Tags the console has seen this session, plus the names saved for its worktrees.
function knownTags(checks, home) {
  const tags = new Set();
  try {
    for (const n of Object.values(JSON.parse(fs.readFileSync(path.join(home, "nicknames.json"), "utf8")))) for (const t of [n?.name, n?.nickname]) if (t) tags.add(t);
  } catch {}
  for (const c of checks) {
    if (!c.printed) continue;
    for (const m of c.text.matchAll(/^\|\s*(?:🔄|💬|🔐|⏸|💤|⚠️|↻)[^|]*\|\s*([\w./#-]+)\s*\|/gmu)) tags.add(m[1]);
    for (const m of c.text.matchAll(/^\[([\w./#-]+)\] /gm)) tags.add(m[1]);
  }
  return [...tags].filter((t) => /^[a-z]/i.test(t) && t !== "issue-tracker");
}

function refsIn(text, tags) {
  const named = [...text.matchAll(NAMED_PULL)].map((m) => `!${m[1]}`);
  const rest = text.replace(NAMED_PULL, "");
  const found = [...named, ...[TICKET, PULL, BARE_TICKET].flatMap((re) => [...rest.matchAll(re)].map((m) => m[0]))];
  for (const t of tags) if (new RegExp(`(?<![\\w./-])${escape(t)}(?![\\w/-])`, "i").test(text)) found.push(t);
  return [...new Set(found)];
}

const claimed = (re, sentence) => {
  const m = re.exec(sentence);
  return !!m && !PENDING.test(sentence.slice(0, m.index)) && !CONDITION.test(sentence.slice(m.index + m[0].length));
};

// The console's own lines: quotes, code and lines copied from the console scripts or a notice do not count.
function ownLines(text, pasted) {
  const out = [];
  let fenced = false;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && !/^\s*>/.test(line) && !pasted.has(line.trim())) {
      out.push(line.replace(/「[^「」]*」|『[^『』]*』|“[^“”]*”|https?:\/\/[!-~]+/g, "").replace(/`([^`]*)`/g, (_, code) => (/\s/.test(code) ? "" : code)));
    }
  }
  return out;
}

export function statusClaims(text, { tags = [], pasted = new Set() } = {}) {
  const out = [];
  for (const line of ownLines(text, pasted)) {
    let refs = [];
    for (const sentence of line.split(/(?<=[。；！？?])/)) {
      const here = refsIn(sentence, tags);
      if (here.length) refs = here;
      if (/[？?]$/.test(sentence) || UNCHECKED.test(sentence)) continue;
      const remote = claimed(REMOTE_CLAIM, sentence);
      const session = claimed(SESSION_CLAIM, sentence);
      if (remote) out.push({ kind: "remote", refs, line: sentence.trim() });
      if (session && refs.length) out.push({ kind: "session", refs, line: sentence.trim() });
    }
  }
  return out;
}

// Each piece of advice with the lines that belong to it, so a source under it counts and a source under another one does not.
export function adviceItems(text, { pasted = new Set() } = {}) {
  const lines = ownLines(text, pasted).filter((l) => l.trim());
  const bare = (l) => l.replace(/[*#|`\s：:-]/g, "");
  const isHead = (l) => ADVICE_HEAD.test(l) && !RELAYED.test(l);
  const headers = new Set(lines.filter((l, i) => /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")));
  const isAdvice = (l) => !headers.has(l) && ADVICE.test(l) && !RELAYED.test(l) && !/[？?]\s*$/.test(l) && bare(l).length > 6;
  const stops = (l) => /^\s*#/.test(l) || isHead(l) || isAdvice(l);
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!isHead(lines[i]) || !ITEM.test(lines[i + 1] ?? "")) {
      if (!isAdvice(lines[i])) continue;
      let j = i + 1;
      while (j < lines.length && !stops(lines[j])) j++;
      out.push({ line: lines[i].trim(), text: lines.slice(i, j).join("\n") });
      continue;
    }
    const items = [];
    let j = i + 1;
    for (; j < lines.length && !/^\s*#/.test(lines[j]); j++) {
      if (/^\S/.test(lines[j]) && ITEM.test(lines[j]) && !SOURCE_LINE.test(lines[j])) items.push(lines[j]);
      else if (/^\s/.test(lines[j]) || SOURCE_LINE.test(lines[j])) items[items.length - 1] += `\n${lines[j]}`;
      else break;
    }
    if (!SOURCED.test(lines[i]) && !UNCHECKED.test(lines[i])) for (const item of items) out.push({ line: item.split("\n")[0].trim(), text: item });
    i = j - 1;
  }
  return out;
}

const okLines = (text) => {
  const lines = text.split(/\r?\n/);
  const from = lines.findIndex((l) => l.trim() === "`照建議就行`");
  if (from < 0) return [];
  const rest = lines.slice(from + 1);
  const to = rest.findIndex((l) => l.trim() && !/^\d+[：:]/.test(l.trim()));
  return (to < 0 ? rest : rest.slice(0, to)).map((l) => l.trim()).filter(Boolean);
};

const sourced = (text, facts) => {
  if (UNCHECKED.test(text)) return true;
  if (!SOURCED.test(text)) return false;
  const source = text.slice(text.search(SOURCED));
  const files = source.match(FILE) ?? [];
  if (files.length) return files.some((f) => facts.some((c) => c.said.includes(path.basename(f))));
  return USER_WORDS.test(source) || facts.length > 0;
};

const clock = (at) => new Date(at).toTimeString().slice(0, 5);
const clip = (text, max = 40) => (Array.from(text).length > max ? `${Array.from(text).slice(0, max).join("")}…` : text);

export function freshReason({ claims, advice, minutes }) {
  const out = ["（中控台檢查，不是使用者的新指令）這則有還沒查證的內容，先查再重新回覆："];
  if (claims.length) {
    out.push(`狀態（查證 ${minutes} 分鐘內有效，換 session 後要重查）：`);
    for (const c of claims.slice(0, LISTED)) out.push(`- 「${clip(c.line)}」：${c.seen ? `上次查證 ${clock(c.seen.at)}，來源「${clip(c.seen.source)}」，已過期` : "這個 session 還沒查過"}。${c.kind === "remote" ? "用 gh、glab 或 tea 查 MR／CI／部署" : "跑 console.mjs detail <代號>"}`);
    out.push("查 MR 的指令或說明裡寫上代號或 MR 編號，才對得起來。");
  }
  if (advice.length) {
    out.push("建議（要附這個 session 查過的出處）：");
    for (const a of advice.slice(0, LISTED)) out.push(`- 「${clip(a.line)}」`);
    out.push("查過的在同一行寫「出處：<檔案:行號、指令或使用者原話>」；沒查的寫「沒查證」。");
  }
  out.push("以查到的現況為準，和原本寫的不同就改掉。");
  return out.join("\n");
}

// What in this turn's reply rests on no valid lookup.
export function staleParts(all, { home = consoleHome(), since = 0, now = Date.now(), minutes = freshMinutes(home), lastMessage = "" } = {}) {
  const start = Math.max(turnStart(all), 0);
  const turn = all.slice(start).filter((e) => !e.isSidechain);
  const checks = lookups(all, since);
  const turnAt = timeOf(all[start] ?? {}, 0);
  const pasted = new Set();
  const authored = new Set();
  for (const c of checks) {
    if (c.at < turnAt || !c.copied) continue;
    for (const l of linesOf(c.text)) pasted.add(l);
    if (c.layout) for (const l of okLines(c.text)) authored.add(l);
  }
  const texts = [];
  for (const e of turn) {
    if (e.attachment?.type === "queued_command") linesOf(textOf(e.attachment.prompt)).forEach((l) => pasted.add(l));
    if (e.type === "user" && isNotice(textOf(e.message?.content).trim())) linesOf(textOf(e.message.content)).forEach((l) => pasted.add(l));
    if (e.type !== "assistant" || !Array.isArray(e.message?.content)) continue;
    for (const p of e.message.content) if (p.type === "text" && p.text?.trim()) texts.push({ text: p.text, at: timeOf(e, now) });
  }
  if (lastMessage?.trim() && !texts.some((t) => t.text.trim() === lastMessage.trim())) texts.push({ text: lastMessage, at: now });

  const tags = knownTags(checks, home);
  // 「page … PR #78」 on one line of a lookup ties the tag to the number, so a check of either covers both.
  const alias = new Map();
  for (const c of checks) {
    for (const l of c.said.split(/\\n|\n/)) {
      if (l.length > 600) continue;
      const pulls = [...new Set((l.match(PULL) ?? []))];
      if (pulls.length !== 1) continue;
      const names = refsIn(l, tags).filter((r) => !/^[#!]/.test(r));
      if (names.length !== 1) continue;
      alias.set(names[0], [...(alias.get(names[0]) ?? []), pulls[0]]);
      alias.set(pulls[0], [...(alias.get(pulls[0]) ?? []), names[0]]);
    }
  }
  const ttl = minutes * 60_000;
  // A bare MR number names no session, so the MR itself answers for it.
  const latest = (kind, ref) => {
    const names = ref ? [ref, ...(alias.get(ref) ?? [])] : [];
    const fits = (c) => c[kind] || (/^[#!]/.test(ref ?? "") && c.remote);
    return checks.filter((c) => fits(c) && (!ref || names.some((n) => mentions(c.said, n)))).at(-1);
  };
  const claims = [];
  const advice = [];
  const facts = checks.filter((c) => c.fact);
  for (const t of texts) {
    for (const claim of statusClaims(t.text, { tags, pasted })) {
      const groups = claim.refs.length ? claim.refs : [null];
      const seen = groups.map((r) => latest(claim.kind, r));
      const valid = (c) => !!c && c.at >= t.at - ttl;
      const either = claim.kind === "remote" && groups.some((r) => r && /^[#!]/.test(r));
      if (either ? seen.some(valid) : seen.every(valid)) continue;
      if (!claims.some((c) => c.line === claim.line)) claims.push({ ...claim, seen: seen.find((c) => !valid(c)) ?? null });
    }
    const own = [...adviceItems(t.text, { pasted }), ...t.text.split(/\r?\n/).map((l) => l.trim()).filter((l) => authored.has(l)).map((l) => ({ line: l, text: l }))];
    for (const a of own) if (!sourced(a.text, facts) && !advice.some((x) => x.line === a.line)) advice.push(a);
  }
  return { claims, advice, minutes };
}

// The Stop hook's reason to send the console back once a turn when a status or advice rests on no valid lookup; null lets it stop.
export function freshCheck(input, { entries, home = consoleHome(), handle = terminalHandle(), now = Date.now() } = {}) {
  try {
    if (!input?.session_id || !isConsole(handle, home)) return null;
    const file = path.join(home, STATE);
    const state = readState(file);
    const all = entries();
    const start = turnStart(all);
    const turn = all[start]?.uuid ?? `line-${start}`;
    if (state.turns[input.session_id] === turn) return null;
    const found = staleParts(all, { home, since: state.since[input.session_id] ?? 0, now, lastMessage: input.last_assistant_message });
    if (!found.claims.length && !found.advice.length) return null;
    writeState(file, { ...state, turns: last(state.turns, input.session_id, turn) });
    return freshReason(found);
  } catch {
    return null;
  }
}
