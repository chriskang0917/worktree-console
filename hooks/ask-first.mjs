import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { bringsOne, consoleHome, isConsole, resultText, terminalHandle, textOf } from "./layout-check.mjs";

const STATE = "ask-first.json";
const KEEP = 20;
const LOOKUP = /console\.mjs["']?\s+asked-before\s+\S/;
const LAYOUT = /console\.mjs["']?\s+layout\b/;
const CONSOLE = fileURLToPath(new URL("../skills/worktree-console/scripts/console.mjs", import.meta.url));

export const isNotice = (text) => text.startsWith("<task-notification");
// Read prefixes every line with its number.
export const linesOf = (text) => text.split(/\r?\n/).map((l) => l.replace(/^\s*\d+[\t→]/, "").trim()).filter(Boolean);

// A turn starts at the user's message or at a background notice that woke the console; tool results, hook feedback and command output do not start one.
export function turnStart(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== "user" || e.isSidechain || e.isMeta || e.isCompactSummary) continue;
    const text = textOf(e.message?.content).trim();
    if (text && (!text.startsWith("<") || isNotice(text) || text.startsWith("<pasted_content"))) return i;
  }
  return -1;
}

// Whether the console itself asks something: quotes, code and lines pasted as they came from a tool or a notice do not count.
export function asksUser(text, pasted = new Set()) {
  if (bringsOne(text)) return true;
  let fenced = false;
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && !/^\s*>/.test(line) && !pasted.has(line.trim())) {
      const own = line.replace(/`[^`]*`|「[^「」]*」|『[^『』]*』|“[^“”]*”|https?:\/\/[!-~]+/g, "");
      if (/[?？]/.test(own)) return true;
    }
  }
  return false;
}

export function askFirstReason() {
  return [
    "（中控台檢查，不是使用者的新指令）這則要問使用者，但這一輪還沒查過這題以前有沒有問過。",
    `先跑 \`node "${CONSOLE}" asked-before <關鍵字>…\`（代號、功能名、題目裡的詞），再重新回覆：`,
    "- 問過：先查證現在的狀況，再帶著使用者當時的原話和查到的現況問。",
    "- 沒問過：照原本的問法問。",
    "不能因為查到舊回答，就不問直接做。",
  ].join("\n");
}

// The Stop hook's reason to send the console back once a turn when it asks without having looked the question up; null lets it stop.
export function askFirstCheck(input, { entries, home = consoleHome(), handle = terminalHandle() } = {}) {
  try {
    if (!input?.session_id || !isConsole(handle, home)) return null;
    const all = entries();
    const start = turnStart(all);
    const texts = [];
    const pasted = new Set();
    const layoutIds = new Set();
    for (const e of all.slice(Math.max(start, 0))) {
      if (e.isSidechain) continue;
      if (e.attachment?.type === "queued_command") linesOf(textOf(e.attachment.prompt)).forEach((l) => pasted.add(l));
      const content = e.message?.content;
      if (e.type === "user" && isNotice(textOf(content).trim())) linesOf(textOf(content)).forEach((l) => pasted.add(l));
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (e.type === "assistant" && part.type === "text") texts.push(part.text ?? "");
        if (part.type === "tool_use") {
          const command = String(part.input?.command ?? "");
          if (LOOKUP.test(command)) return null;
          if (LAYOUT.test(command)) layoutIds.add(part.id);
        }
        if (part.type === "tool_result" && !layoutIds.has(part.tool_use_id)) linesOf(resultText(part.content)).forEach((l) => pasted.add(l));
      }
    }
    if (![...texts, input.last_assistant_message].some((t) => asksUser(t, pasted))) return null;
    const file = path.join(home, STATE);
    let state = {};
    try {
      state = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (error) {
      if (error?.code !== "ENOENT") return null;
    }
    const turn = all[start]?.uuid ?? `line-${start}`;
    if (state[input.session_id] === turn) return null;
    delete state[input.session_id];
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries([...Object.entries(state), [input.session_id, turn]].slice(-KEEP))));
    fs.renameSync(tmp, file);
    return askFirstReason();
  } catch {
    return null;
  }
}
