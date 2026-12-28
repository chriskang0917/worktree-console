// Answers a question typed on the review page, streamed: first from the spec and conversation given with it, then, only when they hold no answer, by reading the code.
import { spawn } from "node:child_process";
import os from "node:os";
import { basisText } from "./review.mjs";
import { contextOf } from "./review-context.mjs";
import { modelEnv, ticketPlans } from "./review-cli.mjs";

export const FROM_CODE = "【翻程式碼】";
const SPEC_MS = 60_000;
const CODE_MS = 240_000;

const RULES = [
  "三句內白話回答，第一句就是答案，不寫程式碼、不用 Markdown、不自創名詞。",
  "最後另起一行寫『出處：<檔名或「對話」與段落或行號>』，最多三個，用「、」隔開。",
];

function itemPart(x, q) {
  return [
    "這一件：",
    `題目：${x.question}`,
    ...(x.why ? [`為什麼要決定：${x.why}`] : []),
    `目前打算：${x.plan}`,
    ...(x.then ? [`照做的結果：${x.then}`] : []),
    ...(x.else ? [`不這樣做的話：${x.else}`] : []),
    `影響範圍：${x.impact}`,
    ...(x.undo ? [`做了改得回來嗎：${x.undo === "hard" ? "退不回來" : "改得回來"}`, `做錯了的後果：${x.stake === "high" ? "嚴重" : "不嚴重"}`] : []),
    `依據：${basisText(x.basis)}`,
    ...(x.raw ? ["子 session 當時問的原文：", x.raw] : []),
    ...x.asks.filter((a) => a.q !== "（要範例）").flatMap((a) => [`先前問：${a.q}`, `先前答：${a.a}`]),
    "",
    `使用者的問題：${q}`,
  ];
}

export const specPrompt = (wt, x, q) =>
  [
    "使用者在審核一件 coding agent 替他做的決定，看不懂，問了一個問題。只根據下面的資料回答。",
    ...RULES,
    "照資料裡的規則直接推得出來的也算有答案，例如照命名規則舉一個實際的例子。",
    `資料裡找不到、也推不出來時，只輸出「${FROM_CODE}」這幾個字，不要推測、不要解釋。`,
    "",
    contextOf(wt, x),
    "",
    ...itemPart(x, q),
  ].join("\n");

export const codePrompt = (wt, x, q) =>
  [
    "使用者在審核一件 coding agent 替他做的決定，問了一個規格裡沒寫的問題。讀這個 worktree 的程式碼回答。",
    `worktree：${wt.path}`,
    "不要開檔名像秘密檔的檔（例如 .env、.pem、.key）。",
    ...RULES,
    "讀完仍查不到就回『查不到：<缺什麼>』，不推測。",
    "",
    ...itemPart(x, q),
  ].join("\n");

export function streamCommand(read = null) {
  const custom = process.env.WORKTREE_CONSOLE_REVIEW_STREAM_CMD;
  if (custom) return { cmd: "sh", args: ["-c", custom] };
  const model = process.env.WORKTREE_CONSOLE_REVIEW_MODEL || "sonnet";
  const args = ["-p", "--model", model, "--effort", "low", "--settings", '{"disableAllHooks":true}', "--strict-mcp-config", "--no-session-persistence", "--output-format", "stream-json", "--include-partial-messages", "--verbose"];
  if (read) args.push("--restricted", "--tools", "Read,Grep,Glob", ...read.dirs.flatMap((d) => ["--add-dir", d]));
  else args.push("--tools", "");
  return { cmd: "claude", args };
}

// One model run; `onText` gets the whole answer so far each time it grows.
function run(prompt, { read = null, cwd, timeout, onText }) {
  return new Promise((resolve) => {
    const { cmd, args } = streamCommand(read);
    const p = spawn(cmd, args, { cwd, env: modelEnv(), stdio: ["pipe", "pipe", "ignore"], timeout, killSignal: "SIGKILL" });
    let rest = "";
    let text = "";
    let final = null;
    const line = (l) => {
      let e;
      try {
        e = JSON.parse(l);
      } catch {
        return;
      }
      const ev = e.type === "stream_event" ? e.event : null;
      // Words written before a tool call are not the answer.
      if (ev?.type === "message_start") text = "";
      if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta") onText((text += ev.delta.text));
      if (e.type === "result") final = e.is_error ? null : String(e.result ?? text);
    };
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", (d) => {
      const parts = (rest + d).split("\n");
      rest = parts.pop();
      parts.forEach(line);
    });
    p.stdin.on("error", () => {});
    p.on("error", () => resolve(null));
    p.on("close", () => {
      if (rest) line(rest);
      resolve(final?.trim() || null);
    });
    p.stdin.end(prompt);
  });
}

// `onState(state, text)`: `spec` while the given material is read, `code` once the code is, with the answer so far.
export async function streamAnswer(wt, x, q, onState) {
  onState("spec", "");
  const spec = await run(specPrompt(wt, x, q), {
    cwd: os.tmpdir(),
    timeout: SPEC_MS,
    onText: (t) => {
      const s = t.trimStart();
      if (s && !FROM_CODE.startsWith(s.slice(0, FROM_CODE.length))) onState("spec", s);
    },
  });
  if (spec && !spec.includes(FROM_CODE)) return spec;
  onState("code", "");
  return run(codePrompt(wt, x, q), { cwd: wt.path, read: { dirs: ticketPlans(wt).dirs }, timeout: CODE_MS, onText: (t) => onState("code", t.trimStart()) });
}
