#!/usr/bin/env node
// advisor: when a console child stops on a question, start its prediction in the background; when the user answers it in the
// child's own tab, record the question, the prediction and the answer. Writes nothing to the screen.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  QUESTION_HEAD,
  answerRecord,
  childSuggestion,
  freeQuestion,
  judgeTab,
  lastAssistantTurn,
  menuText,
  openFree,
  openPrediction,
  questionPart,
  readAutomation,
  recordTab,
  startPrediction,
  systemText,
  takeMark,
  transcriptEntries,
  watcherText,
} from "../skills/worktree-console/scripts/advisor.mjs";
import { advisorReady, limitLockWait, oldHooks } from "../skills/worktree-console/scripts/advice.mjs";
import { terminalTab } from "./terminal-env.mjs";

const TAIL_BYTES = 4 * 1024 * 1024;
const LOCK_WAIT_MS = 2000;

function readStdin() {
  try {
    return JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  } catch {
    return {};
  }
}

// Orca and Herdr app tabs are never named here: their sessions are matched by folder.
function terminalHandle() {
  const tab = terminalTab();
  return ["rex", "herdr"].includes(tab?.kind) ? tab.handle : null;
}

function consoleHandles() {
  try {
    const file = path.join(process.env.WORKTREE_CONSOLE_HOME || path.join(os.homedir(), ".config", "worktree-console"), "consoles.json");
    const value = JSON.parse(fs.readFileSync(file, "utf8"));
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

const inside = (p, root) => p === root || p.startsWith(`${root}${path.sep}`);

// The worktree-console's list of what it manages (written on every board refresh); only its child sessions get predictions.
function managedChild(target, handle) {
  const dir = process.env.WORKTREE_CONSOLE_LOG_DIR || path.join(os.homedir(), ".worktree-console");
  const m = readJsonFile(path.join(dir, ".state", "managed.json"));
  if (!m || (handle && (m.consoles ?? []).includes(handle))) return null;
  const byHandle = handle ? m.handles?.[handle] : null;
  if (byHandle?.path) return { tag: byHandle.ticket ?? null, repo: byHandle.repo ?? null, path: realpath(byHandle.path) };
  const hit = (m.worktrees ?? []).filter((w) => w.path && inside(target, realpath(w.path))).sort((a, b) => b.path.length - a.path.length)[0];
  return hit ? { tag: hit.ticket ?? null, repo: hit.repo ?? null, path: realpath(hit.path) } : null;
}

function realpath(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

function readTail(file) {
  const fd = fs.openSync(file, "r");
  try {
    const size = fs.fstatSync(fd).size;
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    fs.readSync(fd, buf, 0, buf.length, start);
    const text = buf.toString("utf8");
    return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } finally {
    fs.closeSync(fd);
  }
}

function answerText(response) {
  const answers = response?.answers ?? response?.result?.answers;
  if (answers && typeof answers === "object") return Object.values(answers).map(String).join("；");
  return typeof response === "string" ? response : null;
}

function record({ input, kind, question, answer, target, handle }) {
  const p = openPrediction({ path: managedChild(target, handle)?.path ?? target, question, kind });
  const rec = answerRecord(p, { source: "tab", answer, path: target, sessionId: input.session_id ?? null });
  if (recordTab({ ...rec, kind, question: rec.question ?? question, childSuggestion: rec.childSuggestion ?? childSuggestion(question) })) judgeTab(rec);
}

// An answer typed in the child's tab to a free-form question the Stop hook predicted; recorded and judged in the background like any other.
function recordFree({ input, text, target, handle }) {
  const child = managedChild(target, handle);
  const p = child ? openFree({ path: child.path, text }) : null;
  if (!p) return;
  const rec = answerRecord(p, { source: "tab", answer: input.prompt, path: target, sessionId: input.session_id ?? null });
  if (recordTab(rec)) judgeTab(rec);
}

function predict({ input, kind, question, target, handle, turn = null }) {
  const child = managedChild(target, handle);
  if (!child || !question) return;
  startPrediction({ path: child.path, handle, sessionId: input.session_id ?? null, tag: child.tag, repo: child.repo, kind, question, turn });
}

try {
  const command = process.argv[2];
  const input = readStdin();
  const handle = terminalHandle();
  limitLockWait(LOCK_WAIT_MS);
  const ready = advisorReady() && oldHooks().length === 0 && input.cwd && !(handle && consoleHandles().includes(handle));
  if (ready) {
    const target = realpath(input.cwd);
    if (command === "user-prompt" && input.prompt && !watcherText(input.prompt) && !systemText(input.prompt) && !takeMark({ path: target, handle }) && input.transcript_path) {
      const { text } = lastAssistantTurn(transcriptEntries(readTail(input.transcript_path)), { skipPrompt: input.prompt });
      if (QUESTION_HEAD.test(text)) {
        record({ input, kind: "text", question: questionPart(text), answer: input.prompt, target, handle });
      } else if (readAutomation()) {
        recordFree({ input, text, target, handle });
      }
    }
    if (command === "post-tool-use" && input.tool_name === "AskUserQuestion" && !takeMark({ path: target, handle })) {
      const answer = answerText(input.tool_response);
      if (answer) {
        record({ input, kind: "menu", question: menuText(input.tool_input), answer, target, handle });
      }
    }
    if (command === "stop") {
      const text = input.last_assistant_message ?? (input.transcript_path ? lastAssistantTurn(transcriptEntries(readTail(input.transcript_path))).text : "");
      if (QUESTION_HEAD.test(text ?? "")) predict({ input, kind: "text", question: questionPart(text), target, handle, turn: text });
      else if (readAutomation()?.trial.predictFree && freeQuestion(text) && !(input.transcript_path && lastAssistantTurn(transcriptEntries(readTail(input.transcript_path))).menu)) {
        predict({ input, kind: "free", question: freeQuestion(text), target, handle, turn: text });
      }
    }
    if (command === "pre-tool-use" && input.tool_name === "AskUserQuestion") {
      predict({ input, kind: "menu", question: menuText(input.tool_input), target, handle });
    }
  }
} catch {}
process.exit(0);
