import "./fixtures/isolate-env.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { ADVICE_LABEL, ASK_LABEL, NO_ADVICE, parseTopics, topicSections, unquoted } = await import("../hooks/digest.mjs");
const { askFormatCheck, askedCount } = await import("../hooks/ask-format.mjs");

// Real replies hold client work, so they stay out of the repo: FOCUS_REAL_STOPS names a folder with them.
const REAL = process.env.FOCUS_REAL_STOPS ?? "";
const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hooks", "auto-handoff.mjs");

let tmp;
before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "ask-format-")));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const QUESTIONS = Array.from({ length: 22 }, (_, i) => i + 1).map((n) => [
  `${n}. I${n + 20}（第 4 類 原型看不到的規則）：第 ${n} 題的題目，退回前要查誰改過`,
  `   不處理會壞什麼：第 ${n} 題沒處理時，生管會多退一步。`,
  `   建議：第 ${n} 題照原型現況，另在 plan 補一句`,
]);
const PREAMBLE = [
  "審過一輪，整理成一張單：22 題。",
  "",
  "**先說六件事：**",
  "1. **第 9–13 題已經修好。** 複查都過了。",
  "2. **第 18、22 題前提有誤。** 鎖定以製程為單位。",
  "   - 建議的答法：照製程鎖。",
  "3. 第 14 題沒有單一選項。",
  "4. 第 5 題會影響其他頁。",
  "5. 第 6 題也改到共用文字。",
  "6. 單上「25 條準則沒判」要處理。",
  "",
  "---",
  "",
];
const TAIL = ["", "可回「全照建議」，或逐題回「<編號>：<你的答案>」。", "", "下一步", "- 全照建議 → 回「全照建議」", "", "等你：回答這 22 題（或回「全照建議」）"];
const sheet = (questions = QUESTIONS) => [...PREAMBLE, ...questions.flat(), ...TAIL].join("\n");
const SHORT = "整理好了，題目在上一則。\n\n等你：回答這 22 題（或回「全照建議＋補充建議」）";

test("編號清單每題有自己的「建議：」：拆成 22 題，`問題` 逐題列「N. 題目」與說明，`建議` 逐題列「N：建議」，每行都在原文", () => {
  const text = sheet();
  const p = parseTopics(text);
  assert.equal(p.why, null);
  assert.equal(p.topics.length, 22);
  const lines = topicSections(p).map((l) => l.replace(/ {2}$/, ""));
  assert.equal(lines[0], ASK_LABEL);
  assert.equal(lines[1], "1. I21（第 4 類 原型看不到的規則）：第 1 題的題目，退回前要查誰改過");
  assert.equal(lines[2], "   不處理會壞什麼：第 1 題沒處理時，生管會多退一步。");
  assert.ok(lines.includes("22. I42（第 4 類 原型看不到的規則）：第 22 題的題目，退回前要查誰改過"));
  const advice = lines.slice(lines.indexOf(ADVICE_LABEL) + 1);
  assert.equal(advice.length, 22);
  assert.equal(advice[15], "16：第 16 題照原型現況，另在 plan 補一句");
  assert.ok(!lines.includes(NO_ADVICE));
  assert.ok(!lines.some((l) => /先說六件事|25 條準則|全照建議/.test(l)), "前言與結尾的清單不算題目");
  assert.deepEqual(unquoted(lines, text), []);
});

test("編號寫成 1)、1、、**1.**、### 1. 也逐題印出", () => {
  const forms = [(n, q) => `${n}) ${q}`, (n, q) => `${n}、${q}`, (n, q) => `**${n}.** ${q}`, (n, q) => `### ${n}. ${q}`];
  for (const form of forms) {
    const qs = QUESTIONS.map(([head, ...rest]) => {
      const [, n, q] = head.match(/^(\d+)\. (.*)$/);
      return [form(n, q), ...rest];
    });
    const text = sheet(qs);
    const p = parseTopics(text);
    assert.equal(p.topics?.length, 22, `${form(1, "x")}：${p.why}`);
    assert.deepEqual(unquoted(topicSections(p), text), [], form(1, "x"));
  }
});

test("沒有任何「建議：」的編號清單不算題目；只有一項有建議也不算", () => {
  assert.equal(parseTopics(PREAMBLE.join("\n")).topics, null);
  assert.equal(parseTopics(PREAMBLE.join("\n")).count, 0);
  const one = ["1. 先改畫面", "   建議：照做", "2. 再改文件", "3. 最後推上去"].join("\n");
  assert.equal(parseTopics(one).count, 0);
});

test("題數對不上就改印原文：少一題的「建議：」、文中「這 N 題」和清單項數不同", () => {
  const missing = QUESTIONS.map((q, i) => (i === 6 ? q.slice(0, 2) : q));
  const p = parseTopics(sheet(missing));
  assert.equal(p.topics, null);
  assert.equal(p.count, 22);
  assert.match(p.why, /22 項，只有 21 項有建議/);
  const said = parseTopics(sheet().replace("回答這 22 題", "回答這 23 題"));
  assert.equal(said.topics, null);
  assert.match(said.why, /這 23 題/);
});

test("有 a、b 選項的題照舊列選項，建議要指到選項；沒有選項的題不要求選項", () => {
  const text = [
    "1. 欄位標題要用哪個字？",
    "   - a. 工單",
    "   - b. 製令",
    "     和畫面一致",
    "   建議：b，和畫面一致",
    "2. 文件要不要一起改？",
    "   建議：一起改，免得兩邊不同",
  ].join("\n");
  const p = parseTopics(text);
  assert.equal(p.why, null);
  const lines = topicSections(p).map((l) => l.replace(/ {2}$/, ""));
  assert.deepEqual(lines, [ASK_LABEL, "1. 欄位標題要用哪個字？", "   - a. 工單", "   - b. 製令", "     和畫面一致", "", "2. 文件要不要一起改？", "", ADVICE_LABEL, "1：b，和畫面一致", "2：一起改，免得兩邊不同"]);
  assert.deepEqual(unquoted(lines, text), []);
  assert.ok(!lines.includes(NO_ADVICE), "兩題都有建議時不寫沒給建議");
  assert.match(parseTopics(text.replace("建議：b，", "建議：d，")).why, /建議的 d 不在選項裡/);
  assert.match(parseTopics(text.replace("建議：b，和畫面一致", "建議：照畫面")).why, /建議沒指到選項/);
});

test("節錄只搬字：題目、說明或建議改一個字，逐行核對就抓得到", () => {
  const text = sheet();
  const lines = topicSections(parseTopics(text));
  for (const i of [1, 2, lines.length - 1]) {
    const chars = [...lines[i]];
    const at = chars.findLastIndex((c) => /[一-鿿]/.test(c));
    chars[at] = chars[at] === "的" ? "地" : "的";
    assert.equal(unquoted([...lines.slice(0, i), chars.join(""), ...lines.slice(i + 1)], text).length, 1, chars.join(""));
  }
});

test("要回答的題數讀自最後一段或「等你：」那行；一題或沒寫題數是 0", () => {
  assert.equal(askedCount(SHORT), 22);
  assert.equal(askedCount("先說一下。\n\n請回答以下 3 個問題"), 3);
  assert.equal(askedCount("改好了，要 push 嗎？"), 0);
  assert.equal(askedCount("等你：回答這 1 題"), 0);
});

const managed = async () => true;
const input = (text, extra = {}) => ({ session_id: "s1", cwd: tmp, last_assistant_message: text, ...extra });

test("Stop hook：要回答 22 題卻沒列題目時擋一次，理由要求「N. 題目」編號清單加「建議：」；列了 22 題就放行", async () => {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  const reason = await askFormatCheck(input(SHORT), { home, handle: "w1:p2", managed });
  assert.match(reason, /22 題/);
  assert.match(reason, /「N\. <題目>」編號清單/);
  assert.match(reason, /建議：/);
  assert.match(reason, /不要改成「\*\*第 N 題：\*\*」/);
  assert.equal(await askFormatCheck(input(sheet()), { home, handle: "w1:p2", managed }), null);
});

test("Stop hook：同一 session 同一則只擋一次，stop_hook_active 為真但沒記過照常檢查；狀態檔讀不了就放行", async () => {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  assert.ok(await askFormatCheck(input(SHORT, { stop_hook_active: true }), { home, handle: "w1:p2", managed }));
  assert.equal(await askFormatCheck(input(SHORT, { stop_hook_active: true }), { home, handle: "w1:p2", managed }), null);
  assert.ok(await askFormatCheck(input(SHORT, { session_id: "s2" }), { home, handle: "w1:p2", managed }), "別的 session 照常檢查");
  const broken = fs.mkdtempSync(path.join(tmp, "home-"));
  fs.writeFileSync(path.join(broken, "ask-format.json"), "{壞掉");
  assert.equal(await askFormatCheck(input(SHORT), { home: broken, handle: "w1:p2", managed }), null);
});

test("Stop hook 不擋：中控台自己、中控台沒管理的 session、單題確認、沒有 last_assistant_message", async () => {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  fs.writeFileSync(path.join(home, "consoles.json"), JSON.stringify(["w1:p1"]));
  const log = fs.mkdtempSync(path.join(tmp, "log-"));
  fs.mkdirSync(path.join(log, ".state"));
  fs.writeFileSync(path.join(log, ".state", "managed.json"), JSON.stringify({ consoles: ["w1:p1"], worktrees: [{ repo: "app", ticket: "T1", path: tmp }], repos: [] }));
  process.env.WORKTREE_CONSOLE_LOG_DIR = log;
  assert.equal(await askFormatCheck(input(SHORT), { home, handle: "w1:p1" }), null, "中控台分頁");
  assert.equal(await askFormatCheck(input(SHORT, { cwd: os.tmpdir() }), { home, handle: "w1:p9" }), null, "沒管理的分頁");
  assert.ok(await askFormatCheck(input(SHORT), { home, handle: "w1:p9" }), "管理中的 worktree 照常檢查");
  assert.equal(await askFormatCheck(input("改好了，要 push 嗎？"), { home, handle: "w1:p2", managed }), null);
  assert.equal(await askFormatCheck({ session_id: "s1", cwd: tmp }, { home, handle: "w1:p2", managed }), null);
});

test("Stop hook 經 auto-handoff：擋下時輸出 block 且不寫這一輪的結束紀錄；壞掉的對話紀錄路徑照常結束", () => {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  const wt = fs.mkdtempSync(path.join(tmp, "wt-"));
  fs.writeFileSync(path.join(home, "consoles.json"), JSON.stringify(["w1:p1"]));
  const log = fs.mkdtempSync(path.join(tmp, "log-"));
  fs.mkdirSync(path.join(log, ".state"));
  fs.writeFileSync(path.join(log, ".state", "managed.json"), JSON.stringify({ consoles: ["w1:p1"], worktrees: [{ repo: "app", ticket: "T1", path: wt }], repos: [] }));
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ORCA_|HERDR_|HC_)/.test(k))),
    HERDR_ENV: "1",
    HERDR_PANE_ID: "w1:p2",
    WORKTREE_CONSOLE_HOME: home,
    WORKTREE_CONSOLE_LOG_DIR: log,
    AUTO_HANDOFF_HOME: path.join(home, "handoff"),
  };
  const run = (payload) => spawnSync(process.execPath, [HOOK, "stop"], { input: JSON.stringify(payload), encoding: "utf8", env });
  const payload = { session_id: "s9", cwd: wt, transcript_path: path.join(tmp, "no-such.jsonl"), last_assistant_message: SHORT };
  const blocked = run(payload);
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout).decision, "block");
  assert.equal(fs.existsSync(path.join(home, "turn-ends", "s9.json")), false, "被擋的那則不寫結束紀錄");
  const again = run(payload);
  assert.equal(again.status, 0);
  assert.equal(again.stdout, "", "同一則第二次放行");
  assert.ok(fs.existsSync(path.join(home, "turn-ends", "s9.json")));
});

const real = (name) => path.join(REAL, name);
test(
  "真實紀錄回放（SARA-8907）：22 題原文逐題印出且每行在原文；17:20 只寫「回答這 22 題」被擋、16:30 那則放行",
  { skip: !(REAL && fs.existsSync(real("sara-8907-22.md"))) && "沒有設 FOCUS_REAL_STOPS（真實紀錄不進版控）" },
  async () => {
    const full = fs.readFileSync(real("sara-8907-22.md"), "utf8");
    const short = fs.readFileSync(real("sara-8907-short.md"), "utf8");
    const p = parseTopics(full);
    assert.equal(p.topics?.length, 22, p.why);
    assert.deepEqual(unquoted(topicSections(p), full), []);
    const home = fs.mkdtempSync(path.join(tmp, "home-"));
    assert.ok(await askFormatCheck(input(short), { home, handle: "w1:p2", managed }));
    assert.equal(await askFormatCheck(input(full), { home, handle: "w1:p2", managed }), null);
  },
);
