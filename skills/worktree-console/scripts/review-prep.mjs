#!/usr/bin/env node
// Background: makes what the page shows beside one item (two sketches, the item in plain words, two follow-ups) and appends it as a `prep` line.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { append, basisText, stateOf, worktreeOf } from "./review.mjs";
import { contextOf } from "./review-context.mjs";
import { modelEnv } from "./review-cli.mjs";

const TIMEOUT_MS = 180_000;
const TRIES = 2;
const MARKS = new Set(["good", "bad"]);

const text = (v, max) => {
  const t = typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
  return Array.from(t).slice(0, max).join("");
};
const mark = (v) => (MARKS.has(v) ? v : null);
const listOf = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);

// Only these shapes reach the page, as plain text: never HTML, never an address.
function block(b) {
  if (b?.type === "flow") {
    const steps = listOf(b.steps, 6).map((s) => ({ text: text(s?.text ?? s, 24), mark: mark(s?.mark) })).filter((s) => s.text);
    return steps.length > 1 ? { type: "flow", steps } : null;
  }
  if (b?.type === "window") {
    const rows = listOf(b.rows, 5).map((r) => ({ left: text(r?.left, 28), right: text(r?.right, 28), mark: mark(r?.mark) })).filter((r) => r.left || r.right);
    const buttons = listOf(b.buttons, 3).map((x) => ({ text: text(x?.text ?? x, 12), mark: mark(x?.mark) })).filter((x) => x.text);
    return rows.length || buttons.length ? { type: "window", title: text(b.title, 28), rows, buttons } : null;
  }
  return null;
}

function picture(p) {
  const blocks = listOf(p?.blocks, 2).map(block).filter(Boolean);
  return blocks.length ? { caption: text(p.caption, 40), blocks } : null;
}

export function cleanPrep(raw) {
  let v;
  try {
    v = JSON.parse(String(raw ?? "").match(/\{[\s\S]*\}/)?.[0] ?? "null");
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const faq = listOf(v.faq, 2).map((f) => ({ q: text(f?.q, 60), a: text(f?.a, 160) })).filter((f) => f.q && f.a);
  const plain = text(v.plain, 260);
  if (!plain || faq.length < 2) return null;
  return { plain, faq, pics: [picture(v.pics?.[0]), picture(v.pics?.[1])], why: text(v.why, 120) || null, then: text(v.then, 120) || null, else: text(v.else, 160) || null };
}

export function prepPrompt(wt, x) {
  const context = contextOf(wt, x, { files: 14_000, talk: 8000 });
  return [
    "使用者每天花幾分鐘審 coding agent 替他做的決定。他沒看過這段對話，也不看程式碼。替下面這一件準備畫面要用的內容，讓他一眼看懂在問什麼、兩種做法差在哪。",
    "只輸出一個 JSON 物件，不要其他字。全部用繁體中文白話，不放程式碼、檔名、函式名，不自創名詞。只寫下面資料裡有根據的事，不知道就不要寫。",
    "",
    "{",
    ' "plain": "換個說法：用一個日常生活的具體例子解釋這題在問什麼、打算怎麼做。120 字內",',
    ' "faq": [{"q": "看不懂的人最可能追問的一句", "a": "兩句內的回答"}, {"q": "…", "a": "…"}],',
    ' "pics": [{"caption": "照目前打算做，畫面變怎樣。一句話、20 字內、不用冒號", "blocks": [ … ]}, {"caption": "不這樣做會怎樣。一句話、20 字內、不用冒號", "blocks": [ … ]}],',
    ' "why": "做到哪裡、碰到什麼才要決定，120 字內",',
    ' "then": "照目前打算做，使用者會看到什麼。一兩句",',
    ' "else": "不照的話，別的做法是什麼。那樣做的結果是什麼"',
    "}",
    "",
    "faq 剛好兩題。pics 剛好兩張，用同一種畫法畫同一個場景，只有差別的地方不同，讓人對照著看。每張 1～2 個 block，block 只有兩種：",
    ' 畫面：{"type": "window", "title": "畫面名稱", "rows": [{"left": "左邊的字", "right": "右邊的字", "mark": "good 或 bad 或省略"}], "buttons": [{"text": "按鈕字", "mark": "省略"}]}，rows 最多 4 列，用具體的假資料，每格 14 字內',
    ' 流程：{"type": "flow", "steps": [{"text": "一步，10 字內", "mark": "good 或 bad 或省略"}]}，2～5 步',
    "mark 只標在兩張圖不一樣的那一格：good 是目前打算的結果，bad 是另一種做法會出問題的地方。",
    "",
    context,
    "",
    "這一件：",
    `題目：${x.question}`,
    ...(x.why ? [`為什麼要決定：${x.why}`] : []),
    `目前打算：${x.plan}`,
    ...(x.then ? [`照做的結果：${x.then}`] : []),
    ...(x.else ? [`不這樣做的話：${x.else}`] : []),
    `影響範圍：${x.impact}`,
    `依據：${basisText(x.basis)}`,
    ...(x.raw ? ["子 session 當時問的原文：", x.raw] : []),
  ].join("\n");
}

export function prepCommand() {
  const custom = process.env.WORKTREE_CONSOLE_REVIEW_MODEL_CMD;
  if (custom) return { cmd: "sh", args: ["-c", custom] };
  const model = process.env.WORKTREE_CONSOLE_REVIEW_MODEL || "sonnet";
  return { cmd: "claude", args: ["-p", "--model", model, "--effort", "low", "--settings", '{"disableAllHooks":true}', "--strict-mcp-config", "--no-session-persistence", "--tools", ""] };
}

function ask(prompt) {
  return new Promise((resolve) => {
    const { cmd, args } = prepCommand();
    const p = spawn(cmd, args, { cwd: os.tmpdir(), env: modelEnv(), stdio: ["pipe", "pipe", "ignore"], timeout: TIMEOUT_MS, killSignal: "SIGKILL" });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stdin.on("error", () => {});
    p.on("error", () => resolve(null));
    p.on("close", (code) => resolve(code === 0 ? out : null));
    p.stdin.end(prompt);
  });
}

export async function prepare(wt, n, { model = ask } = {}) {
  const x = stateOf(wt).items.find((i) => i.n === n);
  if (!x || x.kind === "files" || x.tier === "list") return null;
  const prompt = prepPrompt(wt, x);
  let made = null;
  for (let i = 0; i < TRIES && !made; i++) made = cleanPrep(await model(prompt));
  const now = stateOf(wt).items.find((i) => i.n === n);
  // Corrected meanwhile: the correction started its own.
  if (!now || now.prepAt !== x.prepAt) return null;
  return append(wt, { event: "prep", n, ...(made ?? { failed: true }) });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, n] = process.argv.slice(2);
  const wt = fs.existsSync(path.resolve(dir ?? "")) ? worktreeOf(dir) : null;
  if (wt) await prepare(wt, Number(n));
}
