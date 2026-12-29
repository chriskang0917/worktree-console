import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const STATE = "layout-check.json";
const KEEP = 20;
const HEAD = /^### 📌 /;
const GROUP = /^`(?:照建議就行|要你本人回)`$/;
const CONFIRM = /^照這樣回嗎？$/;
const LAYOUT = /console\.mjs["']?\s+layout\b/;
const DETAIL = /console\.mjs["']?\s+detail\b/;

export const consoleHome = () => process.env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console");

export function terminalHandle(env = process.env) {
  if (env.HERDR_ENV === "1") return env.HERDR_PANE_ID || null;
  if (env.HC_TERMINAL_ID) return env.HC_TERMINAL_ID;
  return env.ORCA_TERMINAL_HANDLE || null;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function isConsole(handle, home) {
  const list = readJson(path.join(home, "consoles.json"), []);
  return !!handle && Array.isArray(list) && list.includes(handle);
}

export function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n");
}

export function resultText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((p) => (p.type === "text" ? p.text ?? "" : "")).join("\n");
}

// Hook feedback is a meta entry, tool results carry no text part, and notices start with a tag: none of them is the user.
function lastPromptAt(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== "user" || e.isSidechain || e.isMeta || e.isCompactSummary) continue;
    const text = textOf(e.message?.content).trim();
    if (!text || text.startsWith("<")) continue;
    return i;
  }
  return -1;
}

// What the console said this turn and what its `console.mjs layout` runs printed.
export function turnOf(entries) {
  const turn = entries.slice(lastPromptAt(entries) + 1).filter((e) => !e.isSidechain);
  const texts = [];
  const layoutIds = new Set();
  let detail = false;
  for (const e of turn) {
    if (e.type !== "assistant" || !Array.isArray(e.message?.content)) continue;
    for (const part of e.message.content) {
      if (part.type === "text" && part.text?.trim()) texts.push(part.text);
      if (part.type !== "tool_use") continue;
      const command = String(part.input?.command ?? "");
      if (LAYOUT.test(command)) layoutIds.add(part.id);
      if (DETAIL.test(command)) detail = true;
    }
  }
  const layouts = [];
  for (const e of turn) {
    if (e.type !== "user" || !Array.isArray(e.message?.content)) continue;
    for (const part of e.message.content) if (part.type === "tool_result" && layoutIds.has(part.tool_use_id)) layouts.push(resultText(part.content));
  }
  return { text: texts.join("\n"), layouts, detail };
}

const clean = (lines) => lines.map((l) => l.trimEnd()).join("\n").trim();

// From the 📌 heading (or the first group title) to the end; null when there is neither.
export function layoutPart(text) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").split("\n");
  let at = lines.findIndex((l) => HEAD.test(l.trim()));
  if (at < 0) at = lines.findIndex((l) => GROUP.test(l.trim()));
  return at < 0 ? null : clean(lines.slice(at));
}

export const bringsOne = (text) => String(text ?? "").split("\n").some((l) => HEAD.test(l.trim()) || GROUP.test(l.trim()) || CONFIRM.test(l.trim()));

export function layoutReason() {
  return [
    "（中控台格式檢查，不是使用者的新指令）這則帶一件事給使用者，但引用框以下那段不是這一輪 `console.mjs layout` 的原樣輸出。",
    "請跑 `node <base>/scripts/console.mjs layout --repo \"$REPO\" <代號> --ok \"<題號>：<具體建議>\"… --self \"<題號>：<在問什麼>\"…`，把輸出一字不改貼在回覆最後，之後不再呼叫工具，也不在後面加字。",
  ].join("\n");
}

// The Stop hook's reason to send the console back once when it hand-writes the one-item layout; null lets it stop.
export function layoutCheck(input, { entries, home = consoleHome(), handle = terminalHandle(), consoleSession = isConsole } = {}) {
  try {
    if (!input?.session_id || input.stop_hook_active === true) return null;
    if (!consoleSession(handle, home)) return null;
    const { text, layouts, detail } = turnOf(typeof entries === "function" ? entries() : entries ?? []);
    if (detail || !bringsOne(text)) return null;
    const said = layoutPart(text);
    if (said !== null && layouts.some((out) => layoutPart(out) === said)) return null;
    const file = path.join(home, STATE);
    let state = {};
    try {
      state = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") return null;
    }
    if (!state || typeof state !== "object" || Array.isArray(state)) return null;
    const hash = crypto.createHash("sha1").update(text).digest("hex");
    const seen = Array.isArray(state[input.session_id]) ? state[input.session_id] : [];
    if (seen.includes(hash)) return null;
    fs.mkdirSync(home, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...state, [input.session_id]: [...seen, hash].slice(-KEEP) }));
    fs.renameSync(tmp, file);
    return layoutReason();
  } catch {
    return null;
  }
}
