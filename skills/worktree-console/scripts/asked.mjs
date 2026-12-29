import fs from "node:fs";
import path from "node:path";
import { readEntries } from "../../../hooks/auto-handoff.mjs";
import { KEEPALIVE_REPLY } from "../../../hooks/keepalive-text.mjs";
import { consoleHome, textOf } from "../../../hooks/layout-check.mjs";
import { advisorHome } from "./advice.mjs";
import { takeoverPrompt, watcherPrompt } from "./lib.mjs";
import { readAnswers } from "./qa.mjs";

const SHOWN = 10;
const QUESTION_CHARS = 400;
const ANSWER_CHARS = 1000;
const recordFile = () => path.join(consoleHome(), "console-answers.jsonl");

// Notices start with a tag, but so does a long paste, which is the user's; `/Users/…` is a path, not a command.
export function userWords(prompt) {
  const text = String(prompt ?? "").trim();
  const bare = text.replace(/<\/?pasted_content\b[^>]*>/g, "").trim();
  if (!bare || bare.startsWith("<") || /^\/[\w:-]+(\s|$)/.test(bare) || watcherPrompt(bare) || takeoverPrompt(bare)) return null;
  return text;
}

// The console's reply the user is answering; the 「收到」 a keepalive got is not it.
function lastReply(entries) {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type !== "assistant" || e.isSidechain) continue;
    const text = textOf(e.message?.content).trim();
    if (text && text !== KEEPALIVE_REPLY) return text;
  }
  return null;
}

export function recordWords(input) {
  const answer = userWords(input.prompt);
  if (!answer) return;
  const question = input.transcript_path ? lastReply(readEntries(input.transcript_path, true)) : null;
  fs.appendFileSync(recordFile(), `${JSON.stringify({ ts: new Date().toISOString(), sessionId: input.session_id ?? null, question, answer })}\n`, { mode: 0o600 });
}

function readRecords() {
  let text;
  try {
    text = fs.readFileSync(recordFile(), "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  return text.split("\n").flatMap((l) => {
    try {
      return l.trim() ? [{ ...JSON.parse(l), tag: "中控台", who: "使用者原話" }] : [];
    } catch {
      return [];
    }
  });
}

const clip = (text, max) => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join("")}…（截斷）` : text;
};

const stamp = (ts) => {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};

// Past questions and answers holding any keyword, those holding the most first, then the newest. Answers the advisor gave are not the user's.
export function askedLines(words, { home = advisorHome() } = {}) {
  const needles = words.flatMap((w) => w.toLowerCase().split(/\s+/)).filter(Boolean);
  if (!needles.length) throw new Error("用法：console.mjs asked-before <關鍵字>…");
  const children = readAnswers(home).filter((r) => r.event === "answer" && r.source !== "auto").map((r) => ({ ...r, tag: r.tag ?? "—", who: "回給子 session 的話" }));
  const hits = [...readRecords(), ...children]
    .map((r) => {
      const all = [r.tag, r.question, r.answer].join("\n").toLowerCase();
      return { ...r, score: needles.filter((n) => all.includes(n)).length };
    })
    .filter((r) => r.score)
    .sort((a, b) => b.score - a.score || Date.parse(b.ts) - Date.parse(a.ts));
  if (!hits.length) return [`沒有問過：查不到「${needles.join("、")}」`];
  const lines = hits.slice(0, SHOWN).flatMap((r) => {
    const asked = String(r.question ?? "").split("\n").filter((l) => /[?？]/.test(l) || needles.some((n) => l.toLowerCase().includes(n)));
    return [`【${stamp(r.ts)}｜${r.tag}｜${r.who}】`, `問：${clip(asked.join("\n") || r.question || "（沒記到題目）", QUESTION_CHARS)}`, `答：${clip(String(r.answer ?? ""), ANSWER_CHARS)}`, ""];
  });
  return [...lines, `共 ${hits.length} 筆${hits.length > SHOWN ? `，只列最相關的 ${SHOWN} 筆；要縮小範圍就多給幾個關鍵字` : ""}`];
}
