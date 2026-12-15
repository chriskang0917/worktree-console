import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTopics } from "./digest.mjs";

const STATE = "ask-format.json";
const KEEP = 20;
const ASKED = /(?:回答|回覆|答覆)\s*(?:這|以下|下面|上面|上述)?\s*(\d+)\s*(?:個|道)?\s*(?:題|個問題)/;

const consoleHome = () => process.env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console");
const handoffHome = () => process.env.AUTO_HANDOFF_HOME || path.join(os.homedir(), ".config", "claude-handoff");

function terminalHandle(env = process.env) {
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

// How many questions the reply's last paragraph or its 「等你：」 line asks the user to answer; 0 when it asks for no count.
export function askedCount(text) {
  const paras = String(text ?? "").replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const wait = String(text ?? "").split("\n").filter((l) => /^\s*等你\s*[：:]/.test(l));
  for (const part of [...wait, paras.at(-1) ?? ""]) {
    const m = part.match(ASKED);
    if (m && Number(m[1]) >= 2) return Number(m[1]);
  }
  return 0;
}

export function askFormatReason(n) {
  return [
    `（中控台格式檢查，不是使用者的新指令）你要使用者回答 ${n} 題，但這則讀不出 ${n} 題的題目。`,
    `請在同一則回覆裡把要回答的 ${n} 題完整列出：每題寫成「N. <題目>」編號清單，題目底下的說明照原文，最後一行寫「建議：<你的建議>」。`,
    "有選項的題才在題目下列「a. …」「b. …」，建議寫成「建議：a，<理由>」；沒有選項的題不用列選項。",
    "不要改成「**第 N 題：**」標題。列完照原本的結尾收尾。",
  ].join("\n");
}

function consoleTakeover(handle) {
  const dir = path.join(handoffHome(), "events");
  try {
    return fs.readdirSync(dir).some((f) => {
      const ev = readJson(path.join(dir, f), {});
      return ev?.isConsole === true && ev.newHandle === handle && ev.status !== "failed";
    });
  } catch {
    return false;
  }
}

async function managedChild(cwd, handle, home) {
  if (!handle || !cwd) return false;
  const consoles = readJson(path.join(home, "consoles.json"), []);
  if ((Array.isArray(consoles) && consoles.includes(handle)) || consoleTakeover(handle)) return false;
  let real = cwd;
  try {
    real = fs.realpathSync(cwd);
  } catch {}
  const { managedTarget } = await import("../skills/worktree-console/scripts/log.mjs");
  return !!managedTarget(real, handle);
}

// The Stop hook's reason to send a managed child back once, when it asks for N answers but the reply does not list N questions; null lets it stop.
export async function askFormatCheck(input, { home = consoleHome(), handle = terminalHandle(), managed = managedChild } = {}) {
  try {
    const text = input?.last_assistant_message;
    if (typeof text !== "string" || !input.session_id) return null;
    const n = askedCount(text);
    if (n < 2 || parseTopics(text).topics?.length === n) return null;
    if (!(await managed(input.cwd, handle, home))) return null;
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
    return askFormatReason(n);
  } catch {
    return null;
  }
}
