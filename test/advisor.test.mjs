import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { frontmatter, missingLines, sectionLines, skillFiles, tableProblems } from "./fixtures/lazy/split-check.mjs";
import { DEFAULT_CONFIG, URGENT, changesAnswer, childSuggestion, decide, isUndecided, loadAnswers, parseAdvice, principleOf, trialReport, typeState, urgentOf } from "../skills/worktree-console/scripts/advisor.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(root, "skills", "worktree-console", "scripts", "advisor.mjs");

function hookCommand(event) {
  const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")).hooks[event];
  const commands = hooks.flatMap((e) => e.hooks ?? []).map((h) => h.command).filter((c) => c.includes("advisor-record.mjs"));
  assert.equal(commands.length, 1, `${event} 底下應該剛好有一支 advisor-record.mjs`);
  return commands[0].replaceAll("${CLAUDE_PLUGIN_ROOT}", root);
}

function baseEnv(home, extra = {}) {
  const env = { ...process.env, ADVISOR_HOME: home, WORKTREE_CONSOLE_HOME: path.join(home, "..", "wc"), WORKTREE_CONSOLE_LOG_DIR: path.join(home, "..", "wclog"), SARA_DEV_FLOW_HOME: path.join(home, "..", "sdf"), CLAUDE_CONFIG_DIR: path.join(home, "..", "claude"), ...extra };
  for (const k of ["HERDR_ENV", "HERDR_PANE_ID", "HERDR_WORKSPACE_ID", "HERDR_TAB_ID"]) {
    if (!(k in extra)) delete env[k];
  }
  return env;
}

function sandbox(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "advisor-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const home = path.join(dir, "advisor");
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(dir, "wc"));
  const work = path.join(dir, "work");
  fs.mkdirSync(work);
  return { dir, home, work };
}

function cli(home, args, input = "", env = {}) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", input, env: baseEnv(home, env) });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

const records = (home) =>
  fs.existsSync(path.join(home, "answers.jsonl"))
    ? fs.readFileSync(path.join(home, "answers.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l))
    : [];

function loadAnswersFrom(home) {
  const prev = process.env.ADVISOR_HOME;
  process.env.ADVISOR_HOME = home;
  try {
    return loadAnswers();
  } finally {
    if (prev === undefined) delete process.env.ADVISOR_HOME;
    else process.env.ADVISOR_HOME = prev;
  }
}

const trialRecord = (type, hit) => ({ event: "answer", source: "console", type, trial: true, hit });

function seedOpen(home, type, n = 8) {
  const lines = Array.from({ length: n }, (_, i) => JSON.stringify({ id: `s${i}`, ts: new Date(i).toISOString(), ...trialRecord(type, true), question: `第 ${i} 題：要不要先跑測試？`, answer: "a" }));
  fs.writeFileSync(path.join(home, "answers.jsonl"), `${lines.join("\n")}\n`);
}

const QUESTION = "**第 3 題：要不要先跑一次單元測試？**\n\n- **a.** 同意：先跑\n- **b.** 不同意：請說要改哪裡\n\n建議：a，改動小跑得快";
const WORK = "/w/6923";

// A stand-in for `claude -p`: logs each prompt, waits `sleep` ms, prints `reply`; precedent "FIRST" becomes the first id the prompt lists.
function fakeAdvice(home, reply, { sleep = 0 } = {}) {
  const dir = path.join(home, "..");
  const log = path.join(dir, "model-calls.log");
  const bin = path.join(dir, "fake-advice.mjs");
  fs.writeFileSync(
    bin,
    `import fs from "node:fs";
const p = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(log)}, p + "\\n=====\\n");
await new Promise((r) => setTimeout(r, ${sleep}));
let reply = ${JSON.stringify(reply)};
if (p.startsWith("判斷預測")) reply = p.includes("實際回答：a，") ? "yes" : "no";
else if (typeof reply === "object") {
  const first = p.match(/^- id ([^（\\s]+)/m)?.[1] ?? null;
  reply = JSON.stringify({ ...reply, precedent: reply.precedent === "FIRST" ? first : reply.precedent });
}
console.log(reply);
`,
  );
  return { ADVISOR_MODEL_CMD: `${JSON.stringify(process.execPath)} ${JSON.stringify(bin)}`, calls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n=====\n").filter((x) => x.trim()) : []) };
}

const predictions = (home) =>
  fs.existsSync(path.join(home, "predictions.jsonl")) ? fs.readFileSync(path.join(home, "predictions.jsonl"), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];

let seq = 0;
// What the Stop hook leaves behind for one question: a start line, then the background worker run here in the foreground.
function predicted(home, advice, { question = QUESTION, kind = "text", work = WORK, tag = "6923", env = {} } = {}) {
  const id = `pt${++seq}`;
  fs.appendFileSync(path.join(home, kind === "free" ? "free-predictions.jsonl" : "predictions.jsonl"), `${JSON.stringify({ event: "start", id, at: new Date(Date.now() - 1000).toISOString(), path: work, tag, kind, question, childSuggestion: childSuggestion(question) })}\n`);
  const model = fakeAdvice(home, advice);
  const r = cli(home, ["predict", "--id", id], "", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD, ...env });
  assert.equal(r.code, 0, r.err);
  return id;
}

function suggest(home, extra, question = QUESTION) {
  const opt = (name) => (extra.includes(name) ? extra[extra.indexOf(name) + 1] : null);
  predicted(home, { answer: "a", reason: "改動小", type: "流程關卡", principle: opt("--principle"), precedent: opt("--precedent") }, { question });
  const r = cli(home, ["suggestion", "--tag", "6923", "--path", WORK]);
  assert.equal(r.code, 0, r.err);
  return JSON.parse(r.out);
}

// --- 判斷規則 ---

test("定稿、補不補、動工、開工但沒有對外動作：不標原則性，算進試用；模型照舊填範圍與目標也一樣", (t) => {
  const { home } = sandbox(t);
  const samples = [
    "**第 1 題：goal 檔這樣可以定稿了嗎？**\n\n- **a.** 定稿\n- **b.** 再改",
    "**第 2 題：這樣對嗎，還要補嗎？**\n\n- **a.** 對，不用補\n- **b.** 要補",
    "**第 3 題：spec 好了，可以動工嗎？**\n\n- **a.** 動工\n- **b.** 先等",
    "**第 4 題：要開工並在本機 commit 嗎？**\n\n- **a.** 開工\n- **b.** 先等",
  ];
  fs.writeFileSync(path.join(home, "history.jsonl"), samples.map((question, i) => `${JSON.stringify({ id: `h${i}`, event: "answer", source: "import", question, answer: "a", type: "流程關卡" })}\n`).join(""));
  for (const question of samples) {
    assert.equal(principleOf({ principle: null, question, precedent: "h1" }), null, question);
    const res = suggest(home, ["--precedent", "FIRST", "--principle", "範圍與目標"], question);
    assert.equal(res.mode, "trial", question);
    assert.doesNotMatch(res.text, /原則性/);
    assert.equal(cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "a"]).code, 0);
    const r = records(home).at(-1);
    assert.equal(r.trial, true, question);
    assert.equal(r.principle, null);
    assert.equal(r.hit, true);
  }
  assert.doesNotMatch(predictions(home).filter((l) => l.event === "done").map((l) => l.principle ?? "").join(""), /範圍與目標|產品行為/, "模型填的範圍與目標不寫進預測");
});

test("push、合併、刪資料或 branch、寫 Linear／Slack／MR：題型已開放、模型沒標也不回 auto", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡", 30);
  predicted(home, { answer: "a", reason: "r", type: "流程關卡", principle: null, precedent: "FIRST" });
  assert.equal(cli(home, ["auto", "--tag", "6923"]).code, 0, "前提：一般題目可以代回");
  cli(home, ["undo", "--tag", "6923"]);
  const samples = [
    "**第 1 題：測試過了，要 push 嗎？**\n\n- **a.** 要\n- **b.** 不要",
    "**第 2 題：要合併進 main 嗎？**\n\n- **a.** 合併\n- **b.** 先不要",
    "**第 3 題：舊資料要刪除嗎？**\n\n- **a.** 刪\n- **b.** 留著",
    "**第 4 題：要把 branch -D 掉嗎？**\n\n- **a.** 要\n- **b.** 不要",
    "**第 5 題：要寫進 Linear 留言嗎？**\n\n- **a.** 要\n- **b.** 不要",
    "**第 6 題：要發到 Slack 通知大家嗎？**\n\n- **a.** 要\n- **b.** 不要",
    "**第 7 題：要更新 MR 說明嗎？**\n\n- **a.** 要\n- **b.** 不要",
  ];
  for (const question of samples) {
    const res = suggest(home, ["--precedent", "FIRST"], question);
    assert.equal(res.mode, "leave", question);
    assert.match(res.text, /原則性（不可逆或對外動作）/);
  }
  assert.equal(suggest(home, ["--precedent", "FIRST", "--principle", "不可逆"]).mode, "leave", "模型自己標不可逆也不代回");
  assert.equal(decide({ kind: "text", principle: "不可逆", state: { mode: "open" } }), "leave");
  predicted(home, { answer: "a", reason: "r", type: "流程關卡", principle: null, precedent: "FIRST" }, { question: samples[0] });
  const refused = cli(home, ["auto", "--tag", "6923"]);
  assert.equal(refused.code, 1, "不可逆的題目走不了代回");
  assert.match(refused.err, /緊急題（不可逆或對外動作）/);
});

test("沒有前例：不代回，回答也不算進試用", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡");
  const res = suggest(home, []);
  assert.equal(res.mode, "leave");
  assert.match(res.text, /沒有前例/);
  assert.equal(cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "a"]).code, 0);
  assert.equal(records(home).at(-1).trial, false);
  assert.equal(principleOf({ principle: "沒有前例", question: QUESTION, precedent: "h1" }), "沒有前例", "舊預測標的沒有前例照樣擋");
});

test("沒給前例就當成沒有前例，即使題型已開放也不代回", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡");
  const res = suggest(home, []);
  assert.equal(res.mode, "leave");
  assert.match(res.text, /前例：沒有/);
  assert.match(res.text, /沒有前例/);
});

test("中控台漏標時，push、合併這類字眼仍判成不可逆", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡");
  const res = suggest(home, ["--precedent", "FIRST"], "**第 5 題：測試過了，要 push 並開 MR 嗎？**\n\n- **a.** 同意\n- **b.** 不同意");
  assert.equal(res.mode, "leave");
  assert.match(res.text, /不可逆或對外動作/);
});

test("模型給的前例 id 不在相似清單裡就丟掉，當成沒有前例", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡");
  const res = suggest(home, ["--precedent", "nope"]);
  assert.equal(res.mode, "leave");
  assert.match(res.text, /前例：沒有/);
  assert.doesNotMatch(res.text, /nope/);
});

test("建議段的前例文字取自紀錄裡那一則", (t) => {
  const { home } = sandbox(t);
  fs.writeFileSync(path.join(home, "history.jsonl"), `${JSON.stringify({ id: "h1", event: "answer", source: "import", question: "**第 2 題：要不要先跑 lint？**", answer: "a，順便跑測試", type: "流程關卡" })}\n`);
  const res = suggest(home, ["--precedent", "h1"]);
  assert.match(res.text, /^\[6923\] 建議：a，改動小（前例：「第 2 題：要不要先跑 lint？」你回「a，順便跑測試」）/);
});

test("回覆完畢（⏸）就算題型已開放也只建議、不代回", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡");
  const r = cli(home, ["suggest", "--tag", "6923", "--kind", "done", "--type", "流程關卡", "--answer", "開 MR", "--reason", "x", "--precedent", "s1", "--path", "/w", "--question", "-"], "全部完成，下一步建議跑測試。");
  assert.equal(JSON.parse(r.out).mode, "leave");
  assert.equal(decide({ kind: "done", principle: null, state: { mode: "open" } }), "leave");
  assert.equal(cli(home, ["auto", "--tag", "6923"]).code, 1, "⏸ 不能走代回");
});

test("等你授權（🔐）不給建議也不記錄", (t) => {
  const { home } = sandbox(t);
  const r = cli(home, ["suggest", "--tag", "6923", "--kind", "auth"]);
  assert.deepEqual(JSON.parse(r.out), { mode: "skip", text: "" });
  assert.equal(fs.existsSync(path.join(home, "pending.json")), false);
});

// --- 試用期 ---

test("試用期：建議段寫「我會代回 X」不送出，回答後多一筆預測、回答、猜中、題型", (t) => {
  const { home } = sandbox(t);
  fs.writeFileSync(path.join(home, "history.jsonl"), `${JSON.stringify({ id: "h1", event: "answer", source: "import", question: "第 1 題：跑測試？", answer: "a", type: "流程關卡" })}\n`);
  const res = suggest(home, ["--precedent", "h1"]);
  assert.equal(res.mode, "trial");
  assert.doesNotMatch(res.text, /我會代回/);
  assert.equal(cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "b，改跑 E2E"]).code, 1, "試用題回答有補充文字又沒帶 --hit 要被拒絕");
  assert.equal(cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "b，改跑 E2E", "--hit", "no"]).code, 0);
  const [r] = records(home);
  assert.equal(r.prediction, "a");
  assert.equal(r.answer, "b，改跑 E2E");
  assert.equal(r.hit, false);
  assert.equal(r.type, "流程關卡");
  assert.equal(r.trial, true);
  assert.equal(r.question.startsWith("**第 3 題"), true);
  assert.equal(r.childSuggestion, "a，改動小跑得快");
});

// --- 門檻 ---

const replay = (hits, config = DEFAULT_CONFIG) => typeState(hits.map((h) => trialRecord("t", h)), "t", config);

test("門檻：沒有 config.json 時最近 8 題猜中 7 題就開放，6 題不開放", (t) => {
  assert.equal(DEFAULT_CONFIG.window, 8);
  assert.equal(DEFAULT_CONFIG.need, 7);
  assert.equal(replay([true, true, true, false, true, true, true, true]).mode, "open");
  assert.equal(replay([true, false, true, true, false, true, true, true]).mode, "trial");
  assert.equal(replay(Array(7).fill(true)).mode, "trial", "不滿 8 題不開放");
  const { home } = sandbox(t);
  const lines = [true, true, true, false, true, true, true, true].map((hit, i) => JSON.stringify({ id: `s${i}`, ...trialRecord("流程關卡", hit), question: "第 1 題：要不要先跑一次單元測試？", answer: "a" }));
  fs.writeFileSync(path.join(home, "answers.jsonl"), `${lines.join("\n")}\n`);
  assert.match(cli(home, ["state"]).out, /流程關卡：已開放代回/);
});

test("門檻：config.json 寫 10／9 時照 10／9 判斷", () => {
  const config = { ...DEFAULT_CONFIG, window: 10, need: 9 };
  assert.equal(replay([true, true, true, true, false, true, true, true], config).mode, "trial", "8 題中 7 在 10／9 下不開放");
  assert.equal(replay([true, true, true, true, false, true, true, true, true, true], config).mode, "open");
  assert.equal(replay([true, true, false, true, true, false, true, true, true, true], config).mode, "trial");
});

test("門檻：試用中連續猜錯 2 題就重新累積", () => {
  const s = replay([...Array(6).fill(true), false, false]);
  assert.equal(s.mode, "trial");
  assert.equal(s.count, 0);
  assert.equal(replay([...Array(6).fill(true), false, false, ...Array(7).fill(true)]).mode, "trial");
  assert.equal(replay([...Array(6).fill(true), false, false, ...Array(8).fill(true)]).mode, "open");
});

test("門檻：開放後被推翻 1 次就退回試用、計數歸零", () => {
  const recs = [...Array(8).fill(true).map((h) => trialRecord("t", h)), { event: "answer", source: "auto", type: "t" }, { event: "answer", source: "override", type: "t" }];
  const s = typeState(recs, "t", DEFAULT_CONFIG);
  assert.equal(s.mode, "trial");
  assert.equal(s.count, 0);
});

test("門檻數字讀設定檔，改了下一次判斷就生效", (t) => {
  const { home } = sandbox(t);
  const lines = Array.from({ length: 3 }, (_, i) => JSON.stringify({ id: `s${i}`, ...trialRecord("流程關卡", true), question: "第 1 題：要不要先跑一次單元測試？", answer: "a" }));
  fs.writeFileSync(path.join(home, "answers.jsonl"), `${lines.join("\n")}\n`);
  assert.match(cli(home, ["state"]).out, /流程關卡：試用中/);
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ window: 3, need: 3 }));
  assert.match(cli(home, ["state"]).out, /流程關卡：已開放代回/);
  assert.equal(suggest(home, ["--precedent", "FIRST"]).mode, "trial", "開放與否不再決定代回");
});

test("匯入的歷史不算進試用猜中率", (t) => {
  const { home } = sandbox(t);
  const hist = Array.from({ length: 10 }, (_, i) => JSON.stringify({ id: `h${i}`, event: "answer", source: "import", type: "流程關卡", trial: true, hit: true, question: "第 1 題：要不要先跑一次單元測試？", answer: "a" }));
  fs.writeFileSync(path.join(home, "history.jsonl"), `${hist.join("\n")}\n`);
  assert.equal(suggest(home, ["--precedent", "h1"]).mode, "trial");
});

// --- 代回與代錯了 ---

test("代錯了：改正後該題型退回試用、計數歸零，改正的回答記成一筆", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡");
  predicted(home, { answer: "a", reason: "r", type: "流程關卡", principle: null, precedent: "FIRST" });
  const sent = cli(home, ["auto", "--tag", "6923"]);
  assert.equal(sent.out, "a");
  const over = cli(home, ["override", "--tag", "6923", "--answer", "b"]);
  assert.equal(over.code, 0, over.err);
  assert.match(over.out, /退回試用，計數 0/);
  const last = records(home).at(-1);
  assert.equal(last.source, "override");
  assert.equal(last.answer, "b");
  assert.equal(suggest(home, ["--precedent", "FIRST"]).mode, "trial");
});

test("代回送出失敗時 undo 撤回紀錄，題目回到使用者手上", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡");
  suggest(home, ["--precedent", "FIRST"]);
  cli(home, ["auto", "--tag", "6923"]);
  assert.equal(cli(home, ["undo", "--tag", "6923"]).code, 0);
  assert.equal(records(home).filter((r) => r.source === "auto").length, 0);
  assert.equal(cli(home, ["answer", "--tag", "6923", "--answer", "b"]).code, 0);
  assert.equal(records(home).at(-1).source, "console");
});

// --- 補算：舊規則標成範圍與目標、產品行為而沒進試用的回答 ---

const held = (i, principle, prediction, answer, extra = {}) => ({ id: `o${i}`, ts: new Date(i).toISOString(), event: "answer", source: i % 2 ? "tab" : "console", kind: "text", type: "範圍與目標", predictionStatus: "ready", predictionId: `po${i}`, principle, precedent: "h1", trial: false, hit: null, question: `**第 ${i} 題：這樣可以定稿了嗎？**`, prediction, answer, ...extra });

test("補算：過去標成範圍與目標或產品行為、只回選項字母的回答用程式比對補上猜中；帶補充文字的不補算", (t) => {
  const { home } = sandbox(t);
  const lines = [
    ...Array.from({ length: 6 }, (_, i) => held(i, i % 2 ? "產品行為" : "範圍與目標", "a", "a")),
    held(6, "範圍與目標", "b，比較穩", "b"),
    held(7, "範圍與目標", "a", "a，順便補測試"),
    held(8, "不可逆", "a", "a"),
    held(9, "沒有前例", "a", "a"),
    held(10, "範圍與目標", "a", "a", { question: "**第 10 題：要 push 嗎？**" }),
    held(11, "範圍與目標", "a", "b"),
  ];
  fs.writeFileSync(path.join(home, "answers.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const counted = loadAnswersFrom(home).filter((r) => r.trial).map((r) => [r.id, r.hit]);
  assert.deepEqual(counted, [...Array.from({ length: 7 }, (_, i) => [`o${i}`, true]), ["o11", false]], "補充文字、不可逆、沒有前例、題目要 push 的都不算");
  assert.equal(typeState(loadAnswersFrom(home), "範圍與目標", DEFAULT_CONFIG).mode, "open");
  assert.match(cli(home, ["state"]).out, /範圍與目標：已開放代回/);
});

// --- 一般模式的代回倒數 ---

const ASK = "**第 3 題：要先跑單元測試再繼續嗎？**\n\n- **a.** 先跑測試\n- **b.** 直接繼續\n\n建議：b";

function cliAsync(home, args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [script, ...args], { env: baseEnv(home, env) });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.on("close", (code) => resolve({ code, out: out.trim() }));
  });
}

function openWithQuestion(home) {
  seedOpen(home, "流程關卡");
  predicted(home, { answer: "b", reason: "改動小", type: "流程關卡", principle: null, precedent: "FIRST" }, { question: ASK });
}

test("狀態快照：每寫一筆回答就更新 state.json 的題型開放狀態、倒數秒數與 script 路徑，專注橫條讀這份", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡", 7);
  cli(home, ["answer", "--tag", "x", "--answer", "a"]);
  let snap = JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8"));
  assert.equal(snap.types["流程關卡"], "trial");
  assert.equal("countdownSeconds" in snap, false, "倒數已拿掉");
  assert.equal(snap.script, script);
  fs.appendFileSync(path.join(home, "answers.jsonl"), `${JSON.stringify({ id: "s7", ...trialRecord("流程關卡", true), question: "q", answer: "a" })}\n`);
  cli(home, ["state"]);
  snap = JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8"));
  assert.equal(snap.types["流程關卡"], "open");
  assert.deepEqual(fs.readFileSync(path.join(home, ".gitignore"), "utf8").trim().split("\n").sort(), ["marks.json", "state.json"], "快照不進 records-sync");
});

// --- hook ---

function transcript(dir, entries) {
  const p = path.join(dir, "t.jsonl");
  fs.writeFileSync(p, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  return p;
}

const user = (text, ts = "2026-10-19T00:00:00Z") => ({ type: "user", timestamp: ts, message: { role: "user", content: text } });
const said = (text, ts = "2026-10-19T00:00:01Z") => ({ type: "assistant", timestamp: ts, message: { role: "assistant", content: [{ type: "text", text }] } });

function runHook(home, event, arg, payload, extraEnv = {}) {
  const r = spawnSync("sh", ["-c", hookCommand(event).replace(/ (user-prompt|post-tool-use|pre-tool-use|stop)$/, ` ${arg}`)], {
    encoding: "utf8",
    input: JSON.stringify(payload),
    env: baseEnv(home, extraEnv),
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

const prompt = (home, work, entries, text, env) =>
  runHook(home, "UserPromptSubmit", "user-prompt", { session_id: "s-1", cwd: work, prompt: text, transcript_path: transcript(work, entries) }, env);

test("hook：使用者在分頁回答照出題格式的題目，寫入上一則題目＋回答", (t) => {
  const { home, work } = sandbox(t);
  const r = prompt(home, work, [user("開工"), said(`先說明背景。\n\n${QUESTION}`), user("b")], "b");
  assert.equal(r.code, 0);
  assert.equal(r.out, "");
  const [rec] = records(home);
  assert.equal(rec.source, "tab");
  assert.equal(rec.answer, "b");
  assert.ok(rec.question.startsWith("**第 3 題"));
  assert.equal(rec.childSuggestion, "a，改動小跑得快");
});

test("hook：續命的「收到」不會蓋掉原題", (t) => {
  const { home, work } = sandbox(t);
  prompt(home, work, [said(QUESTION), user("（中控台自動訊息，不是使用者的新指令）只回「收到」兩個字"), said("收到")], "a");
  assert.equal(records(home).length, 1);
});

test("hook：上一則不是照出題格式出的題就不寫", (t) => {
  const { home, work } = sandbox(t);
  prompt(home, work, [user("跑測試"), said("測試都過了，共 12 個。")], "好，commit");
  assert.equal(records(home).length, 0);
});

const SYSTEM_PROMPTS = [
  '<agent-message from="worker">子代理做完了</agent-message>',
  "<task-notification>\n<task-id>abc</task-id>\n</task-notification>",
  "<command-name>/goal</command-name>",
  "  <local-command-stdout>Goal set</local-command-stdout>",
];

test("hook：系統自動塞進來的標籤訊息不當成回答", (t) => {
  const { home, work } = sandbox(t);
  for (const text of SYSTEM_PROMPTS) prompt(home, work, [said(QUESTION), user(text)], text);
  assert.equal(records(home).length, 0);
});

test("hook：出題後插進系統訊息，使用者再回答時記的是原題與使用者的回答", (t) => {
  for (const text of SYSTEM_PROMPTS) {
    const { home, work } = sandbox(t);
    prompt(home, work, [user("開工"), said(QUESTION), user(text), said("子代理回報收到，題目還在等你。"), user("b")], "b");
    const [rec] = records(home);
    assert.equal(rec.source, "tab");
    assert.equal(rec.answer, "b");
    assert.ok(rec.question.startsWith("**第 3 題"));
  }
});

test("hook：系統訊息之後子 session 重新出題，記的是最後那道題", (t) => {
  const { home, work } = sandbox(t);
  const next = "**第 4 題：要不要順便更新文件？**\n\n- **a.** 要\n- **b.** 不要\n\n建議：b";
  prompt(home, work, [said(QUESTION), user(SYSTEM_PROMPTS[0]), said(next), user("a")], "a");
  const [rec] = records(home);
  assert.equal(rec.answer, "a");
  assert.ok(rec.question.startsWith("**第 4 題"));
});

test("hook：使用者貼的 HTML 照樣當成回答記下", (t) => {
  const { home, work } = sandbox(t);
  prompt(home, work, [said(QUESTION), user("<div>b</div>")], "<div>b</div>");
  assert.equal(records(home)[0].answer, "<div>b</div>");
});

test("hook：選單題在分頁回答時寫入題目與選項", (t) => {
  const { home, work } = sandbox(t);
  const r = runHook(home, "PostToolUse", "post-tool-use", {
    session_id: "s-1",
    cwd: work,
    tool_name: "AskUserQuestion",
    tool_input: { questions: [{ question: "要用哪個方案？", options: [{ label: "A", description: "快" }, { label: "B" }] }] },
    tool_response: { answers: { "要用哪個方案？": "B" } },
  });
  assert.equal(r.out, "");
  const [rec] = records(home);
  assert.equal(rec.kind, "menu");
  assert.equal(rec.answer, "B");
  assert.match(rec.question, /要用哪個方案？\na\. A：快\nb\. B/);
});

test("hook：中控台已記過、剛送出的回答不重複寫", (t) => {
  const { home, work } = sandbox(t);
  predicted(home, { answer: "a", reason: "x", type: "流程關卡" }, { work });
  assert.equal(cli(home, ["answer", "--tag", "6923", "--path", work, "--answer", "a"]).code, 0);
  prompt(home, work, [said(QUESTION)], "A");
  const recs = records(home);
  assert.equal(recs.length, 1);
  assert.equal(recs[0].source, "console");
  prompt(home, work, [said(QUESTION)], "b");
  assert.equal(records(home).length, 2, "記號只用一次");
});

const judged = (home) => {
  const lines = fs.readFileSync(path.join(home, "answers.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  return new Map(lines.filter((l) => l.event === "judge").map((l) => [l.ref, l.hit]));
};

async function until(check, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = check();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 100));
  }
  return check();
}

test("hook：分頁回答只有選項字母時帶上預測、用程式判定，不呼叫模型", (t) => {
  const { home, work } = sandbox(t);
  fs.writeFileSync(path.join(home, "history.jsonl"), `${JSON.stringify({ id: "h1", event: "answer", source: "import", question: "第 1 題：要不要先跑一次單元測試？", answer: "a", type: "流程關卡" })}\n`);
  predicted(home, { answer: "a", reason: "x", type: "流程關卡", precedent: "FIRST" }, { work });
  const model = fakeAdvice(home, "yes");
  const before = model.calls().length;
  prompt(home, work, [said(QUESTION)], "a", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  const [rec] = records(home);
  assert.equal(rec.prediction, "a");
  assert.equal(rec.type, "流程關卡");
  assert.equal(rec.trial, true);
  assert.equal(judged(home).get(rec.id), true);
  prompt(home, work, [said(QUESTION.replace("第 3 題", "第 4 題"))], "b、c", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.equal(model.calls().length, before, "字母回答不呼叫模型");
  assert.match(cli(home, ["state"]).out, /最近 1 題猜中 1/);
});

test("hook：分頁回答帶補充文字時在背景用模型判定猜中並寫回", async (t) => {
  const { home, work } = sandbox(t);
  fs.writeFileSync(path.join(home, "history.jsonl"), `${JSON.stringify({ id: "h1", event: "answer", source: "import", question: "第 1 題：要不要先跑一次單元測試？", answer: "a", type: "流程關卡" })}\n`);
  predicted(home, { answer: "a", reason: "x", type: "流程關卡", precedent: "FIRST" }, { work });
  const model = fakeAdvice(home, "yes");
  const before = model.calls().length;
  const started = Date.now();
  const r = prompt(home, work, [said(QUESTION)], "a，順便跑 lint", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.ok(Date.now() - started < 1000, "hook 不等判定");
  assert.equal(r.out, "");
  const [rec] = records(home);
  assert.equal(await until(() => judged(home).get(rec.id)), true);
  assert.equal(model.calls().length, before + 1);
  assert.match(model.calls().at(-1), /^判斷預測/);
});

// --- Stop hook：背景預測 ---

function manage(dir, work, { handle = null, consoles = [] } = {}) {
  fs.mkdirSync(path.join(dir, "wclog", ".state"), { recursive: true });
  fs.writeFileSync(path.join(dir, "wclog", ".state", "managed.json"), JSON.stringify({ consoles, repos: [], worktrees: [{ path: work, repo: "repo", ticket: "6923" }], handles: handle ? { [handle]: { repo: "repo", ticket: "6923", path: work } } : {} }));
}

const stopHook = (home, work, message, env = {}, session = "s-1") => {
  const started = Date.now();
  const r = runHook(home, "Stop", "stop", { session_id: session, cwd: work, last_assistant_message: message, transcript_path: transcript(work, [said(message)]) }, env);
  return { ...r, ms: Date.now() - started };
};

const ADVICE = { answer: "a", reason: "改動小，先跑最快", type: "流程關卡", principle: null, precedent: "FIRST" };

test("Stop hook：子 session 停在出題格式時 1 秒內結束、不輸出，背景用模型寫出預測", async (t) => {
  const { dir, home, work } = sandbox(t);
  manage(dir, work);
  fs.writeFileSync(path.join(home, "history.jsonl"), `${JSON.stringify({ id: "h1", event: "answer", source: "import", question: "第 1 題：要不要先跑一次單元測試？", answer: "a", type: "流程關卡" })}\n`);
  const model = fakeAdvice(home, ADVICE, { sleep: 1500 });
  const r = stopHook(home, work, `先說明背景。\n\n${QUESTION}`, { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.equal(r.code, 0);
  assert.equal(r.out, "");
  assert.equal(r.err, "");
  assert.ok(r.ms < 1000, `hook 花了 ${r.ms}ms`);
  const [start] = predictions(home);
  assert.equal(start.event, "start");
  assert.ok(start.question.startsWith("**第 3 題"));
  assert.equal(start.tag, "6923");
  const done = await until(() => predictions(home).find((l) => l.event === "done"));
  assert.ok(done, "背景預測要寫回");
  assert.equal(done.ref, start.id);
  assert.deepEqual([done.answer, done.reason, done.type, done.principle, done.precedent], ["a", "改動小，先跑最快", "流程關卡", null, "h1"]);
  assert.match(model.calls()[0], /要不要先跑一次單元測試/);
  assert.match(model.calls()[0], /id h1/);
});

test("Stop hook：選單出現時（PreToolUse AskUserQuestion）也在背景預測", async (t) => {
  const { dir, home, work } = sandbox(t);
  manage(dir, work);
  const model = fakeAdvice(home, { ...ADVICE, precedent: null });
  const r = runHook(home, "PreToolUse", "pre-tool-use", { session_id: "s-1", cwd: work, tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "要用哪個？", options: [{ label: "A" }, { label: "B" }] }] } }, { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.equal(r.out, "");
  const done = await until(() => predictions(home).find((l) => l.event === "done"));
  assert.equal(done.principle, "沒有前例");
  assert.equal(predictions(home)[0].kind, "menu");
});

test("Stop hook：不是出題的停下、🔐、中控台、不在管理名單、紀錄目錄不存在都不呼叫模型", async (t) => {
  const { dir, home, work } = sandbox(t);
  const other = path.join(dir, "other");
  fs.mkdirSync(other);
  manage(dir, work, { consoles: ["w1:p1"] });
  const model = fakeAdvice(home, ADVICE);
  const env = { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD };
  const quiet = (r) => {
    assert.equal(r.code, 0);
    assert.equal(r.out, "");
    assert.equal(r.err, "");
  };
  quiet(stopHook(home, work, "收到", env));
  quiet(stopHook(home, work, "全部完成，測試都過了。下一步要開 MR 嗎？", env));
  quiet(runHook(home, "PreToolUse", "pre-tool-use", { session_id: "s-1", cwd: work, tool_name: "Bash", tool_input: { command: "rm -rf build" } }, env));
  quiet(stopHook(home, work, QUESTION, { ...env, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" }));
  quiet(stopHook(home, other, QUESTION, env));
  const missing = path.join(dir, "nope");
  quiet(stopHook(missing, work, QUESTION, env));
  assert.equal(fs.existsSync(missing), false);
  fs.rmSync(path.join(dir, "wclog"), { recursive: true });
  quiet(stopHook(home, work, QUESTION, env));
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(model.calls().length, 0);
  assert.deepEqual(predictions(home), []);
  const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")).hooks;
  for (const event of ["Notification", "PermissionRequest"]) assert.equal(JSON.stringify(hooks[event] ?? []).includes("advisor-record"), false, `${event} 不掛 advisor`);
});

test("Stop hook：交棒後新 session 原樣重貼同一題，不再預測一次、沿用原本那份", async (t) => {
  const { dir, home, work } = sandbox(t);
  manage(dir, work);
  const model = fakeAdvice(home, ADVICE);
  const env = { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD };
  stopHook(home, work, QUESTION, env, "old-session");
  await until(() => predictions(home).find((l) => l.event === "done"));
  stopHook(home, work, `接手交棒，原題照貼：\n\n${QUESTION}`, env, "new-session");
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(model.calls().length, 1);
  assert.equal(predictions(home).filter((l) => l.event === "start").length, 1);
  assert.equal(predictions(home).at(-1).event, "repost");
  const s = JSON.parse(cli(home, ["suggestion", "--tag", "6923", "--path", work]).out);
  assert.match(s.text, /^\[6923\] 建議：a，改動小，先跑最快/);
  stopHook(home, work, QUESTION.replace("第 3 題", "第 4 題"), env, "new-session");
  await until(() => model.calls().length === 2);
  assert.equal(model.calls().length, 2, "不同題目照樣預測");
});

test("預測失敗：逾時或回傳無法解析時記一筆失敗、不重試，中控台補「這題沒有建議」", async (t) => {
  const { dir, home, work } = sandbox(t);
  manage(dir, work);
  const slow = fakeAdvice(home, ADVICE, { sleep: 3000 });
  stopHook(home, work, QUESTION, { ADVISOR_MODEL_CMD: slow.ADVISOR_MODEL_CMD, ADVISOR_PREDICT_TIMEOUT_MS: "500" });
  const fail = await until(() => predictions(home).find((l) => l.event === "fail"));
  assert.equal(fail.error, "timeout");
  assert.deepEqual(JSON.parse(cli(home, ["suggestion", "--tag", "6923", "--path", work]).out), { mode: "none", text: "[6923] 這題沒有建議" });
  fs.rmSync(path.join(home, "predictions.jsonl"));
  const junk = fakeAdvice(home, "我覺得選 a");
  stopHook(home, work, QUESTION, { ADVISOR_MODEL_CMD: junk.ADVISOR_MODEL_CMD });
  const bad = await until(() => predictions(home).find((l) => l.event === "fail"));
  assert.equal(bad.error, "unparseable");
  await new Promise((r) => setTimeout(r, 800));
  assert.equal(junk.calls().length, 2, "逾時一次、無法解析一次，都不重試");
  assert.equal(predictions(home).filter((l) => l.event === "start").length, 1);
});

test("建議還沒好：suggestion 回 wait；帶 --wait 等到好了就回建議，等不到回「這題沒有建議」", async (t) => {
  const { dir, home, work } = sandbox(t);
  manage(dir, work);
  fs.writeFileSync(path.join(home, "history.jsonl"), `${JSON.stringify({ id: "h1", event: "answer", source: "import", question: "第 1 題：要不要先跑一次單元測試？", answer: "a", type: "流程關卡" })}\n`);
  const model = fakeAdvice(home, ADVICE, { sleep: 1500 });
  stopHook(home, work, QUESTION, { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.deepEqual(JSON.parse(cli(home, ["suggestion", "--tag", "6923", "--path", work]).out), { mode: "wait", text: "" });
  const waited = JSON.parse(cli(home, ["suggestion", "--tag", "6923", "--path", work, "--wait", "10"], "", { ADVISOR_POLL_MS: "100" }).out);
  assert.equal(waited.mode, "trial");
  assert.match(waited.text, /^\[6923\] 建議：a/);
  fs.appendFileSync(path.join(home, "predictions.jsonl"), `${JSON.stringify({ event: "start", id: "p-never", at: new Date().toISOString(), path: work, tag: "6923", kind: "text", question: "**第 9 題：還沒好？**" })}\n`);
  const started = Date.now();
  assert.deepEqual(JSON.parse(cli(home, ["suggestion", "--tag", "6923", "--path", work, "--wait", "1"], "", { ADVISOR_POLL_MS: "100" }).out), { mode: "none", text: "[6923] 這題沒有建議" });
  assert.ok(Date.now() - started >= 1000);
});

test("預測完成前就回答：記成預測沒趕上，不算進任何題型的猜中率", (t) => {
  const { home, work } = sandbox(t);
  fs.writeFileSync(path.join(home, "predictions.jsonl"), `${JSON.stringify({ event: "start", id: "p-slow", at: new Date().toISOString(), path: work, tag: "6923", kind: "text", question: QUESTION })}\n`);
  assert.equal(cli(home, ["answer", "--tag", "6923", "--path", work, "--answer", "b"]).code, 0);
  const [rec] = records(home);
  assert.equal(rec.predictionStatus, "late");
  assert.equal(rec.prediction, null);
  assert.equal(rec.trial, false);
  assert.equal(rec.question, QUESTION);
  fs.appendFileSync(path.join(home, "predictions.jsonl"), `${JSON.stringify({ event: "done", ref: "p-slow", at: new Date().toISOString(), answer: "b", reason: "x", type: "流程關卡", principle: null, precedent: "h1" })}\n`);
  assert.match(cli(home, ["state"]).out, /預測沒趕上 1 題/);
  assert.equal(typeState(records(home), "流程關卡").count, 0);
});

test("門檻只用 Stop hook 的預測：沒有預測的回答、⏸ 回覆完畢的建議都不算進試用", (t) => {
  const { home, work } = sandbox(t);
  assert.equal(cli(home, ["answer", "--tag", "6923", "--path", work, "--answer", "a"]).code, 0);
  const done = cli(home, ["suggest", "--tag", "6923", "--kind", "done", "--type", "下一步指令", "--answer", "開 MR", "--reason", "x", "--question", "-"], "全部完成。");
  assert.equal(JSON.parse(done.out).mode, "leave");
  assert.equal(cli(home, ["answer", "--tag", "6923", "--path", work, "--answer", "開 MR"]).code, 0);
  assert.ok(records(home).every((r) => r.trial === false && r.predictionStatus === "none"));
  assert.deepEqual(predictions(home), []);
  const text = cli(home, ["suggest", "--tag", "6923", "--kind", "text", "--type", "流程關卡", "--answer", "a", "--reason", "x", "--question", "-"], QUESTION);
  assert.equal(text.code, 1, "文字題不再由中控台自己預測");
});

test("hook：在中控台自己的 session 安靜結束、不寫", (t) => {
  const { dir, home, work } = sandbox(t);
  fs.writeFileSync(path.join(dir, "wc", "consoles.json"), JSON.stringify(["w1:p1"]));
  const r = prompt(home, work, [said(QUESTION)], "b", { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" });
  assert.equal(r.code, 0);
  assert.equal(r.out, "");
  assert.equal(r.err, "");
  assert.equal(records(home).length, 0);
});

test("hook：不在 herdr 時別的分頁變數不算分頁代號，不被當成中控台", (t) => {
  const { dir, home, work } = sandbox(t);
  fs.writeFileSync(path.join(dir, "wc", "consoles.json"), JSON.stringify(["w1:p1"]));
  const r = prompt(home, work, [said(QUESTION)], "b", { HERDR_PANE_ID: "w1:p1", OTHER_TERMINAL_PANE: "w1:p1" });
  assert.equal(r.code, 0);
  assert.equal(r.err, "");
  assert.equal(records(home).length, 1);
});

test("hook 取分頁代號只讀 herdr 的環境變數", () => {
  const src = fs.readFileSync(path.join(root, "hooks", "advisor-record.mjs"), "utf8");
  const body = src.match(/function terminalHandle\(\) \{([\s\S]*?)\n\}/)[1];
  assert.deepEqual([...body.matchAll(/process\.env\.(\w+)/g)].map((m) => m[1]).filter((name) => !name.startsWith("HERDR_")), []);
});

test("背景叫模型前清掉 herdr 分頁變數，模型程序不會被當成 herdr 分頁", async (t) => {
  const { dir, home, work } = sandbox(t);
  manage(dir, work, { consoles: ["w1:p1"] });
  const model = fakeAdvice(home, ADVICE);
  const dump = path.join(dir, "model-env.txt");
  const env = { ADVISOR_MODEL_CMD: `env > ${JSON.stringify(`${dump}.tmp`)} && mv ${JSON.stringify(`${dump}.tmp`)} ${JSON.stringify(dump)}; ${model.ADVISOR_MODEL_CMD}`, HERDR_ENV: "1", HERDR_PANE_ID: "w2:p5", HERDR_TAB_ID: "t5", HERDR_WORKSPACE_ID: "w2" };
  stopHook(home, work, QUESTION, env);
  const seen = await until(() => fs.existsSync(dump) && fs.readFileSync(dump, "utf8"));
  assert.deepEqual(seen.split("\n").filter((line) => /^HERDR_(ENV|PANE_ID|TAB_ID|WORKSPACE_ID)=/.test(line)), []);
});

test("hook：紀錄目錄不存在時安靜結束、不建立目錄", (t) => {
  const { dir, work } = sandbox(t);
  const missing = path.join(dir, "nope");
  const r = prompt(missing, work, [said(QUESTION)], "b");
  assert.equal(r.code, 0);
  assert.equal(r.out, "");
  assert.equal(r.err, "");
  assert.equal(fs.existsSync(missing), false);
});

test("hook：輸入壞掉也安靜結束", (t) => {
  const { home } = sandbox(t);
  const r = spawnSync("sh", ["-c", hookCommand("UserPromptSubmit")], { encoding: "utf8", input: "{not json", env: baseEnv(home) });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
});

// --- 匯入 ---

test("匯入：用 sessionId 對回對話紀錄找題目原文，印出筆數與找不到的筆數", (t) => {
  const { dir, home } = sandbox(t);
  const log = path.join(dir, "wclog");
  const tr = path.join(log, "transcripts");
  fs.mkdirSync(tr, { recursive: true });
  fs.writeFileSync(
    path.join(tr, "s-1.jsonl"),
    [
      user("開工", "2026-10-02T00:00:00Z"),
      said(`背景\n\n${QUESTION}`, "2026-10-02T00:00:05Z"),
      user("a", "2026-10-02T00:01:00Z"),
      { type: "assistant", timestamp: "2026-10-02T00:02:00Z", message: { role: "assistant", content: [{ type: "tool_use", name: "AskUserQuestion", input: { questions: [{ question: "選哪個？", options: [{ label: "甲" }, { label: "乙" }] }] } }] } },
    ].map((e) => JSON.stringify(e)).join("\n") + "\n",
  );
  const ev = (o) => JSON.stringify({ event: "answer", ...o });
  fs.writeFileSync(
    path.join(log, "2026-10-02.jsonl"),
    [
      ev({ ts: "2026-10-02T00:01:00Z", sessionId: "s-1", via: "text", ticket: "6923", suggestion: "a", answer: "a" }),
      ev({ ts: "2026-10-02T00:02:10Z", sessionId: "s-1", via: "menu", ticket: "6923", suggestion: null, answer: "2" }),
      ev({ ts: "2026-10-02T00:03:00Z", sessionId: "s-gone", via: "text", ticket: "7000", suggestion: null, answer: "b" }),
      JSON.stringify({ event: "stop", ts: "2026-10-02T00:00:06Z" }),
    ].join("\n") + "\n",
  );
  const r = cli(home, ["import", "--log-dir", log, "--transcripts", tr]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /匯入 2 筆（回答事件 3 筆，找不到題目原文 1 筆）/);
  const hist = fs.readFileSync(path.join(home, "history.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(hist[0].question.startsWith("**第 3 題"), true);
  assert.equal(hist[0].childSuggestion, "a");
  assert.equal(hist[0].answer, "a");
  assert.ok(hist[0].type);
  assert.equal(hist[1].kind, "menu");
  assert.match(hist[1].question, /選哪個？\na\. 甲\nb\. 乙/);
  assert.equal(cli(home, ["import", "--log-dir", log, "--transcripts", tr]).out.includes("匯入 2 筆"), true, "重跑不重複累加");
  assert.match(cli(home, ["context", "--tag", "6923", "--question", "-"], QUESTION).out, /h1（/);
});

// --- 送字方式 ---

// The four advisor-*.md references laid out as the skill they were, so the split checks still read them.
function advisorDocs(t) {
  const refs = path.join(root, "skills", "worktree-console", "references");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "advisor-docs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, "references"));
  for (const f of fs.readdirSync(refs).filter((f) => /^advisor(-.*)?\.md$/.test(f))) {
    fs.writeFileSync(f === "advisor.md" ? path.join(dir, "SKILL.md") : path.join(dir, "references", f), fs.readFileSync(path.join(refs, f)));
  }
  return dir;
}

test("advisor 的說明只用 console.mjs reply 代回，沒有其他送字方式", (t) => {
  const { main, refs } = skillFiles(advisorDocs(t));
  for (const text of [main, ...Object.values(refs)]) assert.doesNotMatch(text, /terminal send|herdr/i);
  assert.ok(main.includes("代回只能用 worktree-console 的 `console.mjs reply` 送出；不用任何其他方式把字送進子 session。"));
});

// --- 說明拆成四份 references ---

const advisorBefore = fs.readFileSync(path.join(root, "test", "fixtures", "lazy", "advisor.SKILL.md"), "utf8").replaceAll("<dir>/scripts/", "<base>/scripts/");
// Lines that name the old folder, the old skill or the old auto／undo flags; each was rewritten for the new place.
const REWRITTEN = /worktree-console 讀 `script`|~\/\.advisor|<dir>|本 skill|auto --tag <代號> --path|undo --tag <代號>` 撤回這筆，/;

test("advisor 的說明搬家後原本每一行都還在，段內順序不變；改寫的只有路徑、紀錄資料夾與代回指令那幾行", (t) => {
  const rewritable = advisorBefore.split("\n").filter((l) => REWRITTEN.test(l));
  assert.ok(rewritable.length <= 13, `${rewritable.length} 行改寫`);
  assert.deepEqual(missingLines(advisorBefore, advisorDocs(t), { rewritable }), []);
});

test("advisor 用到才讀表指向存在的檔與段，段名都找得到", (t) => {
  const required = ["給建議", "代回", "使用者在中控台回答", "代錯了", "匯入過去回答", "看題型猜中率"];
  assert.deepEqual(tableProblems(advisorBefore, advisorDocs(t), required), []);
});

test("advisor 主檔留開場與三條界線，其餘界線在建議與代回那份", (t) => {
  const { main, refs } = skillFiles(advisorDocs(t));
  assert.equal(frontmatter(main), "", "說明不是獨立的 skill");
  const opening = sectionLines(main, "中控台開啟時").join("\n");
  assert.match(opening, /不跑任何 `advisor\.mjs` 指令/);
  assert.match(opening, /base directory/);
  const before = sectionLines(advisorBefore, "界線");
  assert.deepEqual(sectionLines(main, "界線"), before.slice(0, 3).map((l) => l.replace("本 skill 的任何指令", " `advisor.mjs` 的任何指令")));
  assert.match(before[1], /^- 🔐 等你授權：不建議、不代回/);
  assert.equal(before[2], "- ⏸ 回覆完畢：只建議，從不代回。");
  assert.deepEqual(sectionLines(refs["advisor-suggest-and-auto-reply.md"], "界線（其餘）"), before.slice(3));
  assert.ok(Buffer.byteLength(main) <= 4000, `${Buffer.byteLength(main)} bytes`);
});

test("advisor 的說明裡每個 script 指令都指到中控台自己的檔，個人 prompt 引用的段落都在", () => {
  const refs = path.join(root, "skills", "worktree-console", "references");
  const docs = fs.readdirSync(refs).filter((f) => /^advisor/.test(f)).map((f) => fs.readFileSync(path.join(refs, f), "utf8"));
  assert.equal(docs.length, 4);
  const paths = docs.flatMap((d) => [...d.matchAll(/<(\w+)>\/scripts\/([\w-]+\.mjs)/g)]);
  assert.ok(paths.length > 5);
  for (const [, base, file] of paths) {
    assert.equal(base, "base");
    assert.ok(fs.existsSync(path.join(root, "skills", "worktree-console", "scripts", file)), file);
  }
  for (const d of docs) assert.doesNotMatch(d, /<dir>|agent-skills:advisor|skills\/advisor/);
  const headings = docs.join("\n").split("\n").filter((l) => l.startsWith("## "));
  for (const name of ["中控台開啟時", "使用者在中控台回答", "代錯了", "用到才讀"]) assert.ok(headings.includes(`## ${name}`), name);
});

// --- 歷史回測 ---

function fakeModel(dir) {
  const log = path.join(dir, "prompts.log");
  const bin = path.join(dir, "fake-model.mjs");
  fs.writeFileSync(
    bin,
    `import fs from "node:fs";
const p = fs.readFileSync(0, "utf8");
fs.appendFileSync(${JSON.stringify(log)}, p + "\\n=====\\n");
if (p.startsWith("判斷預測")) console.log(p.includes("實際回答：a，順便") ? "yes" : "no");
else console.log(JSON.stringify({ prediction: "a" }));
`,
  );
  return { cmd: `${JSON.stringify(process.execPath)} ${JSON.stringify(bin)}`, log };
}

function backtestCli(home, model, args) {
  const r = spawnSync(process.execPath, [script, "backtest", ...args], { encoding: "utf8", env: baseEnv(home, { ADVISOR_MODEL_CMD: model.cmd }) });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

const hist = (id, ts, answer, type = "流程關卡") => ({ id, ts, event: "answer", source: "import", kind: "text", type, question: "**第 1 題：要不要先跑單元測試再繼續？**", childSuggestion: "a", answer });

test("回測：遮住答案預測，背景只有更早的回答，不含該題本身與之後的回答", (t) => {
  const { dir, home } = sandbox(t);
  const model = fakeModel(dir);
  const rows = [hist("h1", "2026-10-01T00:00:00Z", "早一題的回答EARLY"), hist("h2", "2026-10-02T00:00:00Z", "本題回答SELF"), hist("h3", "2026-10-03T00:00:00Z", "晚一題的回答LATE")];
  fs.writeFileSync(path.join(home, "history.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const r = backtestCli(home, model, ["--all"]);
  assert.equal(r.code, 0, r.err);
  const prompts = fs.readFileSync(model.log, "utf8").split("\n=====\n").filter((p) => p.startsWith("你在預測"));
  assert.equal(prompts.length, 3);
  const second = prompts.find((p) => !p.includes("（沒有）") && p.includes("EARLY") && !p.includes("SELF"));
  assert.ok(second, "第二題的背景要有更早那題");
  for (const p of prompts) {
    assert.doesNotMatch(p, /LATE[\s\S]*LATE/, "不會出現兩次");
  }
  assert.doesNotMatch(prompts[0], /EARLY|SELF|LATE/, "第一題沒有更早的資料");
  assert.doesNotMatch(prompts[1], /SELF|LATE/);
  assert.doesNotMatch(prompts[2], /LATE/, "答案本身不會出現在背景");
});

test("回測：按題型印出題數、猜中數與猜中率，結果另存，重跑不重複", (t) => {
  const { dir, home } = sandbox(t);
  const model = fakeModel(dir);
  const rows = [hist("h1", "2026-10-01T00:00:00Z", "a"), hist("h2", "2026-10-02T00:00:00Z", "b"), hist("h3", "2026-10-03T00:00:00Z", "a，順便跑 lint"), hist("h4", "2026-10-04T00:00:00Z", "a", "技術做法選擇")];
  fs.writeFileSync(path.join(home, "history.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const r = backtestCli(home, model, ["--all"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /流程關卡：回測 3 題猜中 2（67%）/);
  assert.match(r.out, /技術做法選擇：回測 1 題猜中 1（100%）/);
  const saved = fs.readFileSync(path.join(home, "backtest.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(saved.map((s) => [s.ref, s.prediction, s.hit]), [["h1", "a", true], ["h2", "a", false], ["h3", "a", true], ["h4", "a", true]]);
  assert.match(backtestCli(home, model, ["--all"]).out, /這次回測 0 題/);
  assert.match(cli(home, ["state"]).out, /歷史回測（只供參考，不影響代回）：\n- 流程關卡：回測 3 題猜中 2/);
});

test("回測猜中率再高也不改變試用狀態與開放門檻", (t) => {
  const { dir, home } = sandbox(t);
  const model = fakeModel(dir);
  const rows = Array.from({ length: 12 }, (_, i) => hist(`h${i}`, new Date(Date.UTC(2026, 9, 1, i)).toISOString(), "a"));
  fs.writeFileSync(path.join(home, "history.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.match(backtestCli(home, model, ["--all"]).out, /流程關卡：回測 12 題猜中 12（100%）/);
  assert.equal(suggest(home, ["--precedent", "h1"]).mode, "trial");
});

// --- 試營運：automation.json ---

const ACTIONS = {
  auto: ["push-feature-branch", "draft-mr", "update-mr-description", "linear-status", "linear-progress-comment", "local-commit", "remove-own-worktree", "rebase"],
  batch: ["delete-remote-branch", "linear-mention", "weekly-assign-write", "close-old-mr", "merge"],
  ask: ["production", "rds-write", "credentials", "customer-notice", "force-push-shared"],
};

function automate(dir, { predictFree = true, from = "2026-10-30", until = "2026-11-13" } = {}) {
  fs.writeFileSync(path.join(dir, "wc", "automation.json"), JSON.stringify({ version: 1, trial: { from, until, predictFree }, batch: { enabled: true }, actions: ACTIONS }));
}

const doneLines = (home, name = "predictions.jsonl") =>
  fs.existsSync(path.join(home, name)) ? fs.readFileSync(path.join(home, name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((l) => l.event === "done") : [];

const readLines = (home, name) => (fs.existsSync(path.join(home, name)) ? fs.readFileSync(path.join(home, name), "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

const MENU_Q = "要用哪個方案？\na. 甲：快\nb. 乙：穩";
const PUSH_Q = "**第 5 題：測試過了，要 push 嗎？**\n\n- **a.** 要\n- **b.** 不要";

// Every output the console or the band acts on, for one fixed run of text and menu questions.
async function behaviour(t, withAutomation) {
  const { dir, home, work } = sandbox(t);
  if (withAutomation) automate(dir);
  manage(dir, work);
  const outs = [];
  const take = (r) => outs.push([r.code, r.out]);
  seedOpen(home, "流程關卡");
  predicted(home, { answer: "b", reason: "改動小", type: "流程關卡", principle: null, precedent: "FIRST" }, { question: ASK });
  take(cli(home, ["suggestion", "--tag", "6923", "--path", WORK]));
  take(cli(home, ["auto", "--tag", "6923", "--path", WORK]));
  predicted(home, { answer: "a", reason: "比較穩", type: "技術做法選擇", principle: null, precedent: "FIRST" });
  take(cli(home, ["suggestion", "--tag", "6923", "--path", WORK]));
  take(cli(home, ["auto", "--tag", "6923", "--path", WORK]));
  take(cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "a，順便補測試"]));
  take(cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "a，順便補測試", "--hit", "yes"]));
  predicted(home, { answer: "a", reason: "測過了", type: "流程關卡", principle: null, precedent: "FIRST" }, { question: PUSH_Q });
  take(cli(home, ["suggestion", "--tag", "6923", "--path", WORK]));
  take(cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "b"]));
  predicted(home, { answer: "b", reason: "穩", type: "流程關卡", principle: null, precedent: "FIRST" }, { question: MENU_Q, kind: "menu" });
  take(cli(home, ["suggestion", "--tag", "6923", "--path", WORK]));
  take(cli(home, ["state"]));
  const model = fakeAdvice(home, ADVICE);
  const stop = stopHook(home, work, QUESTION.replace("第 3 題", "第 7 題"), { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  outs.push([stop.code, stop.out, stop.err]);
  await until(() => doneLines(home).length === 5);
  // A non-trial answer's hit is the trial's new judgement; it feeds no decision, so it is left out here.
  const pick = (r) => [r.source, r.kind, r.type, r.trial, r.trial ? r.hit : "-", r.prediction, r.answer, r.predictionStatus, r.principle];
  const byId = new Map([...readLines(home, "history.jsonl"), ...records(home)].map((r) => [r.id, r]));
  const snap = JSON.parse(fs.readFileSync(path.join(home, "state.json"), "utf8"));
  return {
    outs,
    answers: loadAnswersFrom(home).map(pick),
    done: doneLines(home).map((l) => [l.answer, l.reason, l.type, l.principle, l.precedent && (byId.get(l.precedent)?.question ?? l.precedent)]),
    types: Object.fromEntries(["流程關卡", "技術做法選擇"].map((ty) => [ty, typeState(loadAnswersFrom(home), ty)])),
    state: [snap.types, snap.countdownSeconds],
    decide: ["text", "menu", "done", "auth"].flatMap((kind) => [null, "不可逆", "沒有前例"].flatMap((principle) => ["trial", "open"].map((mode) => decide({ kind, principle, state: { mode } })))),
  };
}

test("試營運：沒有 automation.json 時 done 行、模型提示、Stop hook 輸出都和以前一樣，不多記任何欄位", async (t) => {
  const { dir, home, work } = sandbox(t);
  manage(dir, work);
  const model = fakeAdvice(home, { ...ADVICE, change: 30, action: "rebase" });
  const r = stopHook(home, work, QUESTION, { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.deepEqual([r.code, r.out, r.err], [0, "", ""]);
  const done = await until(() => doneLines(home)[0]);
  assert.deepEqual(Object.keys(done).sort(), ["answer", "at", "brief", "event", "precedent", "precedentText", "principle", "reason", "ref", "type", "urgent"]);
  assert.doesNotMatch(model.calls()[0], /"change"|"action"/);
  assert.match(model.calls()[0], /"principle":null,"precedent":null,"urgent":null,"brief":\[.*\]\}$/m);
  stopHook(home, work, "做完了，要不要順便更新 README？", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  prompt(home, work, [said("做完了，要不要順便更新 README？")], "好");
  await new Promise((res) => setTimeout(res, 500));
  assert.equal(fs.existsSync(path.join(home, "free-predictions.jsonl")), false, "沒有設定檔就不預測自由提問");
  assert.equal(records(home).length, 0);
  assert.equal(model.calls().length, 1);
});

test("試營運：有 automation.json 時訪談題與選單的 suggestion、decide、倒數、代回、題型狀態都和沒有時一模一樣", async (t) => {
  const without = await behaviour(t, false);
  const withIt = await behaviour(t, true);
  assert.deepEqual(withIt, without);
  assert.equal(without.outs[1][0], 0, "前提：這組流程真的跑到代回");
});

test("試營運：Stop hook 把自由提問記成 free（另存一份，不進橫條讀的 predictions.jsonl）；程式碼區塊、表格、引用框裡的問號、🔐、中控台自己的 session、predictFree 關掉都不記", async (t) => {
  const { dir, home, work } = sandbox(t);
  automate(dir);
  manage(dir, work, { consoles: ["w1:p1"] });
  const model = fakeAdvice(home, { ...ADVICE, precedent: null });
  const env = { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD };
  const starts = () => (fs.existsSync(path.join(home, "free-predictions.jsonl")) ? fs.readFileSync(path.join(home, "free-predictions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((l) => l.event === "start") : []);
  stopHook(home, work, "```js\nconst a = ok ? 1 : 2; // 對嗎？\n```\n改好了。", env);
  stopHook(home, work, "| 欄位 | 要不要? |\n| --- | --- |\n| a | 要 |\n\n改好了。", env);
  stopHook(home, work, "> 你說：這樣可以嗎？\n\n照做了。", env);
  stopHook(home, work, "我改好了，要不要順便更新 README？", { ...env, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" });
  runHook(home, "PreToolUse", "pre-tool-use", { session_id: "s-1", cwd: work, tool_name: "Bash", tool_input: { command: "rm -rf build？" } }, env);
  assert.deepEqual(starts(), []);
  const r = stopHook(home, work, "我改好了。\n\n要不要順便更新 README？", env);
  assert.deepEqual([r.code, r.out, r.err], [0, "", ""]);
  const [start] = starts();
  assert.equal(start.kind, "free");
  assert.equal(start.question, "我改好了。\n\n要不要順便更新 README？");
  assert.equal(start.tag, "6923");
  assert.deepEqual(predictions(home), [], "橫條讀的檔裡沒有自由提問");
  const done = await until(() => doneLines(home, "free-predictions.jsonl")[0]);
  assert.equal(done.format, "自由提問");
  automate(dir, { predictFree: false });
  stopHook(home, work, "還要不要改標題？", env);
  await new Promise((res) => setTimeout(res, 300));
  assert.equal(starts().length, 1, "predictFree 關掉不記");
  automate(dir);
  stopHook(home, work, "**第 2 題：要不要改標題？**\n\n- **a.** 要", env);
  assert.equal(starts().length, 1, "出題格式照舊走訪談題");
  assert.equal(predictions(home).filter((l) => l.event === "start")[0].kind, "text");
});

test("試營運：free 預測的 suggestion 回 none、decide 回 none，題型已開放也不能 auto", (t) => {
  const { dir, home } = sandbox(t);
  automate(dir);
  seedOpen(home, "流程關卡");
  predicted(home, { ...ADVICE }, { question: "要不要順便更新 README？", kind: "free" });
  assert.deepEqual(JSON.parse(cli(home, ["suggestion", "--tag", "6923", "--path", WORK]).out), { mode: "none", text: "[6923] 這題沒有建議" });
  assert.equal(cli(home, ["auto", "--tag", "6923", "--path", WORK]).code, 1);
  assert.equal(decide({ kind: "free", principle: null, state: { mode: "open" } }), "none");
  assert.equal(records(home).filter((r) => r.source === "auto").length, 0);
});

const FREE_TEXT = "README 我也看了一下。\n\n要不要順便更新 README？";

test("試營運：在子 session 分頁回答自由提問，寫進 answers.jsonl 並在背景判定；字母回答程式比", async (t) => {
  const { dir, home, work } = sandbox(t);
  automate(dir);
  manage(dir, work);
  predicted(home, { answer: "a，要更新", reason: "順手", type: "照不照子 session 建議", precedent: null }, { question: FREE_TEXT, kind: "free", work });
  const model = fakeAdvice(home, "yes");
  const r = prompt(home, work, [user("開工"), said("先看 README。"), said(FREE_TEXT)], "a，順便改 CHANGELOG", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.deepEqual([r.code, r.out], [0, ""]);
  const [rec] = records(home);
  assert.equal(rec.source, "tab");
  assert.equal(rec.kind, "free");
  assert.equal(rec.prediction, "a，要更新");
  assert.equal(rec.trial, false);
  assert.equal(await until(() => judged(home).get(rec.id)), true, "背景用模型判");
  assert.match(model.calls().at(-1), /^判斷預測/);
  predicted(home, { answer: "b", reason: "x", type: "照不照子 session 建議", precedent: null }, { question: "要用哪一版？", kind: "free", work });
  const before = model.calls().length;
  prompt(home, work, [said("要用哪一版？")], "b", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  const second = records(home).filter((x) => x.event === "answer").at(-1);
  assert.equal(judged(home).get(second.id), true);
  assert.equal(model.calls().length, before, "字母回答不叫模型");
  prompt(home, work, [said("另一個問題？")], "隨便", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.equal(records(home).filter((x) => x.event === "answer").length, 2, "沒有對應的 free 預測就不記");
});

test("試營運：中控台 answer 也接上 free 預測，不要求 --hit，改排背景判定", async (t) => {
  const { dir, home, work } = sandbox(t);
  automate(dir);
  const id = predicted(home, { answer: "a，要更新", reason: "順手", type: "照不照子 session 建議", precedent: null }, { question: FREE_TEXT, kind: "free", work });
  const model = fakeAdvice(home, "yes");
  const r = cli(home, ["answer", "--tag", "6923", "--path", work, "--answer", "不用，先送審"], "", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.equal(r.code, 0, r.err);
  const rec = records(home).find((x) => x.event === "answer");
  assert.equal(rec.predictionId, id);
  assert.equal(rec.kind, "free");
  assert.equal(await until(() => judged(home).has(rec.id) && judged(home).get(rec.id) === false), true);
});

test("試營運：中控台回答非試用題（不可逆）時，有設定檔才排背景判定，沒有就照舊不判", (t) => {
  const { dir, home } = sandbox(t);
  seedOpen(home, "流程關卡");
  predicted(home, { answer: "a", reason: "x", type: "流程關卡", precedent: "FIRST" }, { question: PUSH_Q });
  cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "a"]);
  assert.equal(judged(home).size, 0);
  automate(path.join(home, ".."));
  predicted(home, { answer: "a", reason: "x", type: "流程關卡", precedent: "FIRST" }, { question: PUSH_Q.replace("第 5 題", "第 6 題") });
  cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "a"]);
  const rec = records(home).filter((x) => x.event === "answer").at(-1);
  assert.equal(rec.trial, false);
  assert.equal(judged(home).get(rec.id), true);
  assert.equal(typeState(loadAnswersFrom(home), "流程關卡", DEFAULT_CONFIG).mode, "open", "判定不影響題型狀態");
});

const SHEET = [
  "**第 7 題：批改單這樣定稿嗎？**",
  "",
  "1. 🔴 舊資料要不要搬：自答要搬，跑 migration 補 status 欄位（出處：src/db/schema.ts:42）",
  "2. 🔴 ⚠️ 無出處（推測） 要不要請後端加 API：自答要，做完 push 後合併（推測）",
  "3. 空狀態文案：自答沿用「目前沒有資料」（出處：src/locales/zh-TW.json:118）",
  "",
  "- **a.** 全照建議並動工：照單上自答定稿，中控台直接交棒開始實作",
  "- **b.** 全照建議先不動工：照單上自答定稿，之後再決定要不要動工",
  "- **c.** 要改：回「c 3 改成…；5 改成…」，寫要改的題號與改法",
  "",
  "建議：a，三題都有自答",
].join("\n");

test("批改單：不再是原則性題目，照一般題給建議、記下預測與回答，format 標批改單；不可逆關鍵字照舊判成緊急", (t) => {
  const { dir, home } = sandbox(t);
  automate(dir);
  seedOpen(home, "範圍與目標");
  predicted(home, { ...ADVICE, type: "範圍與目標", precedent: "FIRST", change: 20, action: "merge" }, { question: SHEET });
  const [done] = doneLines(home);
  assert.deepEqual([done.answer, done.format, done.tier], ["a", "批改單", null]);
  assert.notEqual(done.principle, "批改單");
  const res = JSON.parse(cli(home, ["suggestion", "--tag", "6923", "--path", WORK]).out);
  assert.match(res.text, /^\[6923\] 建議：a，改動小，先跑最快/);
  assert.doesNotMatch(res.text, /批改單，你看過再回|秒後代回|我會代回/);
  assert.equal(principleOf({ principle: null, question: SHEET.replace("批改單這樣定稿嗎", "目標檔這樣定稿嗎"), precedent: "h1" }), "不可逆", "標題沒寫批改單就照舊判");
  const said = "c 3 改成照名稱排序";
  const r = cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", said, "--hit", "no"]);
  assert.equal(r.code, 0, r.err);
  const rec = records(home).filter((x) => x.event === "answer").at(-1);
  assert.deepEqual([rec.source, rec.answer, rec.format], ["console", said, "批改單"]);
});

const UNDECIDED_TURN = [
  "第一版原型開好了：http://127.0.0.1:5173/prototype.html?copy-marks=off",
  "",
  "未定 1 題（需本人回答）",
  "第 1 題（gate#016a044c-1）：重置為自動要不要進草稿；暫定：照 plan.md 改原型",
  "",
  QUESTION,
].join("\n");

test("未定題：整則訊息有一行「第 N 題（gate#…）：」，題型已開放代回也不倒數、不代回、不進待決，同一則的其他題也一樣；拿掉這行同一則照原規則代回", async (t) => {
  const { dir, home, work } = sandbox(t);
  manage(dir, work);
  automate(dir);
  seedOpen(home, "流程關卡");
  fs.writeFileSync(path.join(home, "history.jsonl"), `${JSON.stringify({ id: "h1", event: "answer", source: "import", question: "第 1 題：要不要先跑一次單元測試？", answer: "a", type: "流程關卡" })}\n`);
  const model = fakeAdvice(home, { ...ADVICE, action: "merge", change: 20 });
  const env = { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD };
  assert.equal(stopHook(home, work, UNDECIDED_TURN, env).code, 0);
  const start = predictions(home).find((l) => l.event === "start");
  assert.equal(start.undecided, true, "Stop hook 看整則訊息，未定行不在題目段也要標");
  assert.ok(!start.question.includes("gate#"), "題目段只有最後一題");
  const done = await until(() => predictions(home).find((l) => l.event === "done" && l.ref === start.id));
  assert.deepEqual([done.principle, done.tier], ["未定題", null], "合併這類動作也不進待決分頁");
  const res = JSON.parse(cli(home, ["suggestion", "--tag", "6923", "--path", work]).out);
  assert.equal(res.mode, "leave");
  assert.match(res.text, /原則性（dev-flow 未定題，只收你本人回答），留給你決定。/);
  assert.doesNotMatch(res.text, /秒後代回|我會代回/);
  const auto = cli(home, ["auto", "--tag", "6923", "--path", work]);
  assert.equal(auto.code, 1);
  assert.match(auto.out + auto.err, /緊急題/);
  const r = cli(home, ["answer", "--tag", "6923", "--path", work, "--answer", "a"], "", env);
  assert.equal(r.code, 0, r.err);
  const rec = records(home).filter((x) => x.event === "answer").at(-1);
  assert.deepEqual([rec.principle, rec.trial], ["未定題", false], "照常記下回答，不算進試用");
  assert.equal(records(home).filter((x) => x.source === "auto").length, 0);

  const plain = sandbox(t);
  manage(plain.dir, plain.work);
  seedOpen(plain.home, "流程關卡");
  fs.writeFileSync(path.join(plain.home, "history.jsonl"), fs.readFileSync(path.join(home, "history.jsonl")));
  const model2 = fakeAdvice(plain.home, ADVICE);
  const control = UNDECIDED_TURN.split("\n").filter((l) => !l.includes("gate#")).join("\n");
  assert.equal(stopHook(plain.home, plain.work, control, { ADVISOR_MODEL_CMD: model2.ADVISOR_MODEL_CMD }).code, 0);
  const start2 = predictions(plain.home).find((l) => l.event === "start");
  assert.equal(start2.undecided, undefined);
  await until(() => predictions(plain.home).find((l) => l.event === "done" && l.ref === start2.id));
  assert.equal(cli(plain.home, ["auto", "--tag", "6923", "--path", plain.work]).code, 0, "沒有未定行就照原規則可以代回");
});

test("未定題比對：只認「第 N 題（gate#<8 碼>-<序號>）：」這個格式", () => {
  assert.equal(isUndecided("第 1 題（gate#016a044c-1）：重置要不要進草稿"), true);
  assert.equal(isUndecided("前面\n第 12 題（gate#abcdef12-3）：x"), true);
  assert.equal(isUndecided("第 1 題：重置要不要進草稿"), false);
  assert.equal(isUndecided("第 1 題（gate#016a044c）：缺序號"), false);
  assert.equal(isUndecided("第 1 題（spec-check#016a044c-S1）：別的來源"), false);
  assert.equal(principleOf({ principle: null, question: QUESTION, precedent: "h1", undecided: true }), "未定題");
  assert.equal(principleOf({ principle: null, question: QUESTION, precedent: "h1" }), null);
  assert.equal(decide({ kind: "text", principle: "未定題", state: { mode: "open" } }), "leave");
});

test("試營運：predict 的 done 行帶 stage、format、keywords、change、tier、verb；表上沒有的動作是 ask，沒有動作但命中關鍵字網是 batch", (t) => {
  const { dir, home } = sandbox(t);
  automate(dir);
  const api = "**第 3 題：API 回傳的欄位要不要改名？**\n\n- **a.** 改\n- **b.** 不改";
  predicted(home, { ...ADVICE, change: 30, action: "rebase" }, { question: api });
  predicted(home, { ...ADVICE, change: "85", action: "launch-rocket" }, { question: MENU_Q, kind: "menu" });
  predicted(home, { ...ADVICE, change: 200, action: null }, { question: PUSH_Q });
  predicted(home, { ...ADVICE, action: "linear-mention" }, { question: QUESTION });
  predicted(home, { ...ADVICE }, { question: QUESTION.replace("第 3 題", "第 4 題") });
  const lines = doneLines(home);
  assert.deepEqual(
    lines.map((l) => [l.stage, l.format, l.keywords, l.change, l.verb, l.tier]),
    [
      ["unknown", "訪談題", ["API", "欄位"], 30, "rebase", "auto"],
      ["unknown", "選單", [], 85, "launch-rocket", "ask"],
      ["unknown", "訪談題", [], null, null, "batch"],
      ["unknown", "訪談題", [], null, "linear-mention", "batch"],
      ["unknown", "訪談題", [], null, null, null],
    ],
  );
  assert.deepEqual(lines.map((l) => l.principle), ["沒有前例", "不可逆", "不可逆", "不可逆", "沒有前例"], "第二、三級的題寫成不可逆，蓋過沒有前例，橫條自己判代回時也看得到");
  const calls = fakeAdvice(home, {}).calls();
  assert.match(calls[0], /change 填 0～100/);
  assert.match(calls[0], /第二級（批次核可）：delete-remote-branch、linear-mention/);
  assert.match(calls[0], /"change":0,"action":null\}$/m);
});

test("試營運：console.mjs stage 叫得到就記它的結果；叫不到、失敗、逾時都記 unknown，預測照常完成", (t) => {
  const { dir, home } = sandbox(t);
  automate(dir);
  const fake = (body) => {
    const p = path.join(dir, `console-${++seq}.mjs`);
    fs.writeFileSync(p, body);
    return p;
  };
  let consoleScript;
  const setScript = (script) => (consoleScript = script);
  setScript(fake(`const [cmd, flag, p] = process.argv.slice(2);\nif (cmd === "stage" && flag === "--path" && p === ${JSON.stringify(WORK)}) console.log(JSON.stringify({ stage: "實作中", source: "git-dirty" }));\nelse process.exit(2);\n`));
  predicted(home, ADVICE, { env: { ADVISOR_CONSOLE_SCRIPT: consoleScript } });
  setScript(fake("process.exit(1);\n"));
  predicted(home, ADVICE, { question: QUESTION.replace("第 3 題", "第 4 題"), env: { ADVISOR_CONSOLE_SCRIPT: consoleScript } });
  setScript(fake("setTimeout(() => console.log('{\"stage\":\"實作中\"}'), 3000);\n"));
  const started = Date.now();
  predicted(home, ADVICE, { question: QUESTION.replace("第 3 題", "第 5 題"), env: { ADVISOR_CONSOLE_SCRIPT: consoleScript, ADVISOR_STAGE_TIMEOUT_MS: "300" } });
  assert.ok(Date.now() - started < 2500, "逾時就不等");
  setScript(path.join(dir, "nope.mjs"));
  predicted(home, ADVICE, { question: QUESTION.replace("第 3 題", "第 6 題"), env: { ADVISOR_CONSOLE_SCRIPT: consoleScript } });
  assert.deepEqual(doneLines(home).map((l) => [l.stage, l.stageSource, l.answer]), [["實作中", "git-dirty", "a"], ["unknown", null, "a"], ["unknown", null, "a"], ["unknown", null, "a"]]);
});

function gitRepo(dir, name, branch) {
  const main = path.join(dir, name);
  fs.mkdirSync(main);
  const git = (...args) => assert.equal(spawnSync("git", args, { cwd: main, encoding: "utf8" }).status, 0, args.join(" "));
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  const wt = path.join(dir, `${name}-wt`);
  git("worktree", "add", "-q", wt, "-b", branch);
  return { main, wt };
}

test("goalFiles：.goals 有檔照舊用它；沒有時找 SARA_DEV_FLOW_HOME 底下對應 branch 的 goal.md（不靠 automation.json）；兩處都沒有就是找不到", (t) => {
  const { dir, home } = sandbox(t);
  const { main, wt } = gitRepo(dir, "frontend", "feature/sara-1-login");
  const ctx = (extra = []) => cli(home, ["context", "--tag", "SARA-1", "--path", wt, ...extra, "--question", "-"], QUESTION).out.split("\n")[0];
  assert.equal(ctx(), `目標檔：找不到（${path.join(main, ".goals")} 底下沒有 SARA-1.md）`);
  const flow = path.join(dir, "sdf", "frontend", "feature-sara-1-login");
  fs.mkdirSync(flow, { recursive: true });
  fs.writeFileSync(path.join(flow, "goal.md"), "# SARA-1 登入頁\n\nRUN-FOLDER-GOAL");
  assert.equal(ctx(), `目標檔：${path.join(flow, "goal.md")}`);
  const other = path.join(dir, "sdf", "sara-v2-frontend", "feature-sara-1-login");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, "goal.md"), "x");
  assert.equal(ctx(["--repo", "sara-v2-frontend"]), `目標檔：${path.join(other, "goal.md")}`, "有 repo 名就用它");
  predicted(home, ADVICE, { work: wt, tag: "SARA-1" });
  assert.match(fakeAdvice(home, {}).calls().at(-1), /RUN-FOLDER-GOAL/, "背景預測讀得到 run folder 的目標檔");
  fs.mkdirSync(path.join(main, ".goals"));
  fs.writeFileSync(path.join(main, ".goals", "SARA-1.md"), "x");
  assert.equal(ctx(), `目標檔：${path.join(main, ".goals", "SARA-1.md")}`);
});

test("judge-backlog：字母題程式比、文字題用假模型判，已判過、試用題、預測沒趕上的不碰；重跑不重判", (t) => {
  const { home } = sandbox(t);
  const rec = (id, extra) => ({ id, ts: "2026-10-31T00:00:00Z", event: "answer", source: "console", kind: "text", type: "流程關卡", predictionStatus: "ready", predictionId: `p-${id}`, question: QUESTION, prediction: "a", answer: "a", trial: false, hit: null, ...extra });
  const lines = [
    rec("r1", {}),
    rec("r2", { answer: "a，順便補測試", source: "tab" }),
    rec("r3", { answer: "b，改跑 E2E" }),
    rec("r4", { hit: true }),
    rec("r5", { trial: true }),
    rec("r6", { predictionStatus: "late", prediction: null }),
    rec("r7", { source: "auto" }),
  ];
  fs.writeFileSync(path.join(home, "answers.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  const model = fakeAdvice(home, "yes");
  const r = cli(home, ["judge-backlog"], "", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD });
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out, "補判 3 題：程式比對 1 題、模型判定 2 題、判不出 0 題\n試用題待判定 1 題，照〈猜中〉用 advisor.mjs judge 判");
  assert.deepEqual([...judged(home)], [["r1", true], ["r2", true], ["r3", false]]);
  assert.equal(model.calls().length, 2);
  assert.match(cli(home, ["judge-backlog"], "", { ADVISOR_MODEL_CMD: model.ADVISOR_MODEL_CMD }).out, /^補判 0 題/);
  assert.equal(model.calls().length, 2, "不重判");
});

// --- 試營運：到期報告 ---

const at = (day, hour = 12) => new Date(2026, 0, day, hour).toISOString();
const dayOf = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// Fixed records for one period (2026-01-05～01-19 unless `until` says otherwise): `safe` answered safe-zone questions, `misses` of them wrong,
// `stops` waiting stops of which the first `safe` have a prediction, and auto replies per type with how many were overturned by 代錯了.
function trialFixture(dir, home, { safe = 100, misses = 4, stops = safe, unjudged = 0, autos = [], extraAnswers = [], extraPredictions = [] } = {}) {
  const preds = [...extraPredictions];
  const answers = [];
  const log = new Map();
  const logStop = (e) => log.set(dayOf(e.ts), [...(log.get(dayOf(e.ts)) ?? []), e]);
  for (let i = 0; i < safe; i++) {
    const ts = at(6 + (i % 12));
    const id = `ps${i}`;
    preds.push({ event: "start", id, at: ts, path: `/w/${i}`, sessionId: `s${i}`, tag: "T1", kind: "text", question: QUESTION });
    preds.push({ event: "done", ref: id, at: ts, answer: "a", reason: "x", type: "流程關卡", principle: null, precedent: "h1", stage: "實作中", format: "訪談題", keywords: [], change: 10, verb: null, tier: null });
    const hit = i < unjudged ? null : i >= misses + unjudged;
    answers.push({ id: `rs${i}`, ts: new Date(Date.parse(ts) + 60000).toISOString(), event: "answer", source: "console", sessionId: `s${i}`, path: `/w/${i}`, kind: "text", type: "流程關卡", predictionStatus: "ready", predictionId: id, question: QUESTION, prediction: "a", answer: hit === false ? "b" : "a", trial: false, hit });
    logStop({ ts: new Date(Date.parse(ts) + 5000).toISOString(), event: "stop", status: "waiting", handle: `h${i}`, sessionId: `s${i}`, ticket: "T1", question: "第 3 題" });
  }
  for (let i = safe; i < stops; i++) logStop({ ts: at(7, 9), event: "stop", status: "waiting", handle: `hx${i}`, sessionId: `sx${i}`, ticket: "T9", question: `q${i}` });
  logStop({ ts: at(7, 10), event: "stop", status: "permission", handle: "hp", sessionId: "sp", ticket: "T9", question: "🔐" });
  for (const { type, n, over = 0, format = "選單", keywords = [] } of autos) {
    for (let k = 0; k < n; k++) {
      const id = `pa-${type}-${k}`;
      const ts = at(8 + (k % 8));
      preds.push({ event: "start", id, at: ts, path: `/w/a${k}`, sessionId: `sa-${type}-${k}`, tag: "T2", kind: "text", question: `**第 ${k} 題：${type} 的 API 要不要改？**` });
      preds.push({ event: "done", ref: id, at: ts, answer: "a", reason: "x", type, principle: null, precedent: "h1", stage: "實作中", format, keywords, change: 10, verb: null, tier: null });
      answers.push({ id: `ra-${type}-${k}`, ts, event: "answer", source: "auto", tag: "T2", sessionId: `sa-${type}-${k}`, path: `/w/a${k}`, type, predictionStatus: "ready", predictionId: id, question: `**第 ${k} 題：${type} 的 API 要不要改？**`, prediction: "a", answer: "a", trial: false, hit: null });
      if (k < over) answers.push({ id: `ro-${type}-${k}`, ts: new Date(Date.parse(ts) + 3600000).toISOString(), event: "answer", source: "override", ref: `ra-${type}-${k}`, type, answer: "b", trial: false, hit: false });
    }
  }
  answers.push(...extraAnswers);
  fs.writeFileSync(path.join(home, "predictions.jsonl"), preds.map((l) => `${JSON.stringify(l)}\n`).join(""));
  fs.writeFileSync(path.join(home, "answers.jsonl"), answers.map((l) => `${JSON.stringify(l)}\n`).join(""));
  fs.mkdirSync(path.join(dir, "wclog"), { recursive: true });
  for (const [d, list] of log) fs.writeFileSync(path.join(dir, "wclog", `${d}.jsonl`), list.map((l) => `${JSON.stringify(l)}\n`).join(""));
}

const report = (home, extra = []) => {
  const r = cli(home, ["trial-report", "--from", "2026-01-05", "--until", "2026-01-19", ...extra]);
  assert.equal(r.code, 0, r.err);
  return r.out;
};

const section = (text, name) => text.split(`## ${name}\n\n`)[1].split("\n\n")[0].split("\n");

function assertShape(text) {
  for (const name of ["結論", "怎麼調整流程", "下一步", "要你決定的事"]) assert.ok(text.includes(`## ${name}\n`), name);
  assert.ok(text.includes("## 附錄：碰到資料或 API 的訪談題自動代回"));
  for (const line of section(text, "怎麼調整流程")) {
    assert.match(line, /\d/, `每條建議都附數字：${line}`);
    assert.match(line, /要改的設定：/, `每條建議都寫要改的設定：${line}`);
  }
}

test("到期報告：達標時結論寫達標、安全區建議開放、推翻 0 的題型建議保留，附錄列出碰到 API 的訪談題代回", (t) => {
  const { dir, home } = sandbox(t);
  trialFixture(dir, home, { autos: [{ type: "流程關卡", n: 40 }, { type: "範圍與目標", n: 2, format: "訪談題", keywords: ["API"] }] });
  const text = report(home);
  assertShape(text);
  assert.equal(section(text, "結論")[0], "達標：安全區 100 題猜中 96%（門檻 95%），第 3 階段可以開放安全區。");
  const adjust = section(text, "怎麼調整流程").join("\n");
  assert.match(adjust, /流程關卡：自動代回 40 題，事後被推翻 0 題（0%），建議保留/);
  assert.match(adjust, /安全區：有答案 100 題，判了 100 題，猜中 96 題（96%），建議第 3 階段開放這一區。要改的設定：第 3 階段在 automation\.json 加上代回範圍「安全區」/);
  assert.match(section(text, "下一步").join("\n"), /開始第 2 階段/);
  assert.match(section(text, "下一步").join("\n"), /第 3 階段的代回範圍：安全區、「流程關卡」、「範圍與目標」/);
  assert.deepEqual(section(text, "要你決定的事"), ["- 沒有，照上面的建議做即可。"]);
  const appendix = text.split("## 附錄：碰到資料或 API 的訪談題自動代回\n\n")[1].split("\n\n## ")[0].trim().split("\n");
  assert.match(text, /## 附錄：被推翻的自動代回\n\n- （沒有）/);
  assert.equal(appendix.length, 2);
  assert.match(appendix[0], /^- \[T2\] 「第 0 題：範圍與目標 的 API 要不要改？」代回「a」（API）：沒被推翻$/);
});

test("到期報告：安全區有答案的題不到 100 題時寫樣本不足、建議延長一週；已延長兩次就照現有資料下結論", (t) => {
  const { dir, home } = sandbox(t);
  trialFixture(dir, home, { safe: 50, misses: 0 });
  const text = report(home);
  assertShape(text);
  assert.equal(section(text, "結論")[0], "樣本不足，建議延長一週：安全區有答案的題 50 題，不到 100 題。");
  assert.match(section(text, "下一步")[0], /回「延長」：automation\.json 的 trial\.until 從 2026-01-19 改成 2026-01-26/);
  const late = cli(home, ["trial-report", "--from", "2026-01-05", "--until", "2026-02-02"]).out;
  assert.match(section(late, "結論")[0], /^已延長 2 次，照現有資料下結論（樣本小，安全區只有 50 題）：達標/);
  assert.match(section(late, "要你決定的事")[0], /已延長兩次，安全區只有 50 題就下結論/);
});

test("到期報告：覆蓋率不到 90% 或判定率不到 95% 時寫記錄不完整、列出缺在哪", (t) => {
  const { dir, home } = sandbox(t);
  trialFixture(dir, home, { stops: 125 });
  let text = report(home);
  assertShape(text);
  assert.equal(section(text, "結論")[0], "記錄不完整，先修再延長一週：覆蓋率 80%（門檻 90%）、判定率 100%（門檻 95%）。");
  assert.match(section(text, "怎麼調整流程")[0], /^- 覆蓋率 80%：等人題 125 題，有預測 100 題，缺 25 題（T9 25 題），門檻 90%/);
  const second = sandbox(t);
  trialFixture(second.dir, second.home, { unjudged: 6 });
  text = report(second.home);
  assert.match(section(text, "結論")[0], /^記錄不完整.*判定率 94%/);
  assert.match(text, /判定率 94%：你回的 100 題判了 94 題，門檻 95%。要改的設定：不用改設定，跑 advisor\.mjs judge-backlog 補判/);
});

test("到期報告：某題型的自動代回推翻率超過 5% 就建議收回，5% 以下保留", (t) => {
  const { dir, home } = sandbox(t);
  trialFixture(dir, home, { autos: [{ type: "流程關卡", n: 40, over: 2 }, { type: "範圍與目標", n: 20, over: 2 }] });
  const text = report(home);
  assertShape(text);
  const adjust = section(text, "怎麼調整流程").join("\n");
  assert.match(adjust, /流程關卡：自動代回 40 題，事後被推翻 2 題（5%），建議保留/);
  assert.match(adjust, /範圍與目標：自動代回 20 題，事後被推翻 2 題（10%），超過 5%，建議收回代回，改回只建議。要改的設定：第 3 階段的代回範圍不放「範圍與目標」/);
  assert.match(section(text, "下一步").join("\n"), /收回：「範圍與目標」/);
});

test("到期報告：待決分頁的核可與自己回分開算", (t) => {
  const { dir, home } = sandbox(t);
  trialFixture(dir, home);
  const resolve = (choice, sent) => ({ event: "resolve", at: at(8), predictionId: `p-${choice}`, tag: "T1", verb: "merge", choice, by: "panel", sent });
  const lines = [resolve("approve", true), resolve("approve", true), resolve("manual", null)];
  fs.mkdirSync(path.join(dir, "wc"), { recursive: true });
  fs.writeFileSync(path.join(dir, "wc", "decisions.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  assert.match(section(report(home), "怎麼調整流程").join("\n"), /待決分頁處理 3 筆（核可 2 筆、自己回 1 筆，平均每天 0\.2 筆）/);
});

test("到期報告：--final 寫進 reports/trial-<until>.md 並印路徑；檔已存在就只印路徑、不重寫", (t) => {
  const { dir, home } = sandbox(t);
  automate(dir, { from: "2026-01-05", until: "2026-01-19" });
  trialFixture(dir, home, { safe: 50, misses: 0 });
  const r = cli(home, ["trial-report", "--final"]);
  const target = path.join(home, "reports", "trial-2026-01-19.md");
  assert.equal(r.out, target);
  const first = fs.readFileSync(target, "utf8");
  assert.match(first, /^# 試營運報告（2026-01-05～2026-01-19）/);
  trialFixture(dir, home, { safe: 100 });
  assert.equal(cli(home, ["trial-report", "--final"]).out, target);
  assert.equal(fs.readFileSync(target, "utf8"), first);
  const mid = path.join(dir, "mid.md");
  assert.equal(cli(home, ["trial-report", "--until", "2026-01-12", "--out", mid]).out, mid);
  assert.match(fs.readFileSync(mid, "utf8"), /^# 試營運報告（2026-01-05～2026-01-12）/);
  assert.equal(cli(home, ["trial-report"], "", { WORKTREE_CONSOLE_HOME: path.join(dir, "none") }).code, 1, "沒有設定檔又沒帶 --until 就拒絕");
});

test("推翻訊號：48 小時內的代錯了、dev-flow ledger 改了同一題的 goal-change／reopen、接下來兩則回答含改回或作廢各算一次；超過 48 小時、第三則才出現、或 goal-change 只記下代回自己的答案的不算", (t) => {
  const { dir, home } = sandbox(t);
  const flow = path.join(dir, "sdf", "frontend", "feature-sara-2");
  fs.mkdirSync(path.join(flow, ".local"), { recursive: true });
  const base = Date.parse(at(8));
  const iso = (h) => new Date(base + h * 3600000).toISOString();
  fs.writeFileSync(path.join(flow, ".local", "ledger.jsonl"), [{ ts: iso(1), event: "goal-change", change: "第 3 題選 a：照代回寫進 AC" }, { ts: iso(2), event: "goal-change", change: "第 3 題改選 b", user_said: "還是 b" }, { ts: iso(50), event: "reopen" }, { ts: iso(1), event: "answer" }].map((l) => `${JSON.stringify(l)}\n`).join(""));
  const preds = [];
  const answers = [];
  const own = path.join(dir, "sdf", "frontend", "feature-sara-3");
  fs.mkdirSync(path.join(own, ".local"), { recursive: true });
  fs.writeFileSync(path.join(own, ".local", "ledger.jsonl"), [{ ts: iso(1), event: "goal-change", change: "第 3 題選 a：照代回寫進 AC", user_said: "a" }, { ts: iso(2), event: "goal-change", change: "第 4 題選 b" }].map((l) => `${JSON.stringify(l)}\n`).join(""));
  const auto = (k, { flowDir = null, question = "要哪個？" } = {}) => {
    preds.push({ event: "start", id: `pk${k}`, at: iso(0), path: `/w/k${k}`, sessionId: `sk${k}`, tag: "T3", kind: "menu", question });
    preds.push({ event: "done", ref: `pk${k}`, at: iso(0), answer: "a", reason: "x", type: "技術做法選擇", principle: null, precedent: "h1", stage: "實作中", format: "選單", keywords: [], change: 10, verb: null, tier: null, flowDir });
    answers.push({ id: `rk${k}`, ts: iso(0), event: "answer", source: "auto", tag: "T3", sessionId: `sk${k}`, path: `/w/k${k}`, type: "技術做法選擇", predictionStatus: "ready", predictionId: `pk${k}`, question, prediction: "a", answer: "a", trial: false, hit: null });
  };
  const said2 = (k, h, text) => answers.push({ id: `rn${k}-${h}`, ts: iso(h), event: "answer", source: "tab", sessionId: `sk${k}`, path: `/w/k${k}`, predictionStatus: "none", prediction: null, answer: text, trial: false, hit: null });
  auto(1);
  answers.push({ id: "ro1", ts: iso(1), event: "answer", source: "override", ref: "rk1", type: "技術做法選擇", answer: "b", trial: false, hit: false });
  auto(2, { flowDir: flow, question: "**第 3 題：要哪個？**" });
  auto(3);
  said2(3, 1, "好");
  said2(3, 3, "改回 a 吧");
  auto(4);
  answers.push({ id: "ro4", ts: iso(72), event: "answer", source: "override", ref: "rk4", type: "技術做法選擇", answer: "b", trial: false, hit: false });
  auto(5, { flowDir: path.join(dir, "sdf", "frontend", "no-such-run") });
  auto(6);
  said2(6, 1, "好");
  said2(6, 2, "繼續");
  said2(6, 3, "改回 a");
  auto(7);
  said2(7, 49, "不對，重做");
  auto(8, { flowDir: own, question: "**第 3 題：要哪個？**" });
  auto(9);
  said2(9, 1, "剛剛那題作廢，重新問");
  trialFixture(dir, home, { safe: 0, extraAnswers: answers, extraPredictions: preds });
  const text = report(home);
  assert.match(text, /技術做法選擇：自動代回 9 題，事後被推翻 4 題（44%），超過 5%/);
  const fx = path.join(dir, "flow-only");
  fs.mkdirSync(fx);
  fs.renameSync(path.join(flow, ".local"), path.join(fx, ".local"));
  assert.match(report(home), /技術做法選擇：自動代回 9 題，事後被推翻 3 題（33%）/, "沒有 ledger 檔就不算、不報錯");
});

test("到期報告：改答機率在規劃題上抓到九成以上沒猜中的題、攔下不到八成時，建議把改答機率低的規劃題放進代回範圍", (t) => {
  const { dir, home } = sandbox(t);
  const preds = [];
  const answers = [];
  for (let i = 0; i < 20; i++) {
    const miss = i < 10;
    preds.push({ event: "start", id: `pp${i}`, at: at(9), path: `/w/p${i}`, sessionId: `sp${i}`, tag: "T4", kind: "text", question: QUESTION });
    preds.push({ event: "done", ref: `pp${i}`, at: at(9), answer: "a", reason: "x", type: "範圍與目標", principle: null, precedent: "h1", stage: "規劃中", format: "訪談題", keywords: [], change: miss ? 80 : 10, verb: null, tier: null });
    answers.push({ id: `rp${i}`, ts: at(9, 13), event: "answer", source: "tab", sessionId: `sp${i}`, type: "範圍與目標", predictionStatus: "ready", predictionId: `pp${i}`, question: QUESTION, prediction: "a", answer: miss ? "b" : "a", trial: false, hit: !miss });
  }
  trialFixture(dir, home, { extraPredictions: preds, extraAnswers: answers });
  const text = report(home);
  assertShape(text);
  assert.match(text, /改答機率：規劃題 20 題，沒猜中 10 題裡改答機率 ≥ 50 的有 10 題（100%），攔下 10 題（50%），建議把規劃題裡改答機率 < 50 的那部分（10 題，猜中 100%）也放進第 3 階段的代回範圍/);
  assert.match(section(text, "下一步").join("\n"), /規劃題裡改答機率 < 50 的題/);
});

test("推翻訊號：dev-flow 的 goal-change 要改到同一題、答案和代回不同才算", () => {
  const a = { question: "**第 3 題：要哪個？**", answer: "a" };
  const changes = (change, user_said = "") => changesAnswer({ change, user_said }, a);
  for (const own of ["第 3 題選 a：照代回寫進 AC", "第 3 題，選 a", "第 3 題答 a", "第 3 題（要哪個）選 a", "第 3 題：「a」", "（第 3 題：「a」）", "3 a"]) assert.equal(changes(own), false, own);
  for (const other of ["第 3 題改選 b", "第 3 題選 a、c", "第 3 題改掉，重新問"]) assert.equal(changes(other), true, other);
  assert.equal(changes("第 33 題選 b"), false, "第 33 題不是第 3 題");
  assert.equal(changes("第 4 題選 b，取代第 2 題的寫法"), false, "別題的修改不算");
  assert.equal(changes("請重新檢視第 1～5 題"), true, "範圍包含這題又要改才算");
  assert.equal(changes("第 1～5 題的摘要"), false);
  assert.equal(changesAnswer({ change: "第 3 題選 b" }, { question: "**第 3 題：要哪個？**", answer: "a、b" }), true, "多選拿掉一項也算");
  assert.equal(changesAnswer({ change: "第 3 題選 b" }, { question: "延續第 2 題，要哪個？", answer: "a" }), false, "題號只從題目開頭的「**第 N 題：」取");
});

test("不可逆：第二級、第三級的動作與對外、刪除、上線類的題目一律留給使用者", () => {
  for (const q of ["要 delete 遠端 branch 嗎？", "關掉舊的 MR？", "在 Linear 上 @Alex 嗎？", "寄信給客戶？", "發佈到 production？", "送出 MR？", "寫入 RDS 正式資料庫？"]) assert.equal(principleOf({ question: q, precedent: "h1" }), "不可逆", q);
  for (const q of ["要先跑單元測試嗎？", "production-demo 的流程這樣可以嗎？"]) assert.equal(principleOf({ question: q, precedent: "h1" }), null, q);
  assert.equal(principleOf({ question: "要哪個？", precedent: "h1", tier: "batch" }), "不可逆");
  assert.equal(principleOf({ question: "要哪個？", precedent: "h1", tier: "ask" }), "不可逆");
  assert.equal(principleOf({ question: "要哪個？", precedent: "h1", tier: "auto" }), null);
});

test("剛代回過的子 session，使用者在中控台的回答先擋下，加 --force 才記", (t) => {
  const { home } = sandbox(t);
  seedOpen(home, "流程關卡");
  suggest(home, ["--precedent", "FIRST"]);
  assert.equal(cli(home, ["auto", "--tag", "6923"]).code, 0);
  const n = records(home).length;
  const held = cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "b"]);
  assert.equal(held.code, 1);
  assert.match(held.err + held.out, /\[6923\] \d+ 秒前已代回「a」.*這次回答沒記也沒送/);
  assert.equal(records(home).length, n, "擋下時不記");
  assert.equal(cli(home, ["answer", "--tag", "6923", "--path", WORK, "--answer", "b", "--force"]).code, 0);
  assert.equal(records(home).length, n + 1);
});

test("代錯了帶 --question 時改那一題的代回，不是最後一題", (t) => {
  const { home } = sandbox(t);
  const autoAt = (id, q) => ({ id, ts: new Date().toISOString(), event: "answer", source: "auto", tag: "T5", type: "產品行為", question: `**第 ${q} 題：要哪個？**`, answer: "a", trial: false, hit: null });
  fs.writeFileSync(path.join(home, "answers.jsonl"), [autoAt("r33", 33), autoAt("r35", 35)].map((l) => `${JSON.stringify(l)}\n`).join(""));
  assert.equal(cli(home, ["override", "--tag", "T5", "--question", "33", "--answer", "c"]).code, 0);
  assert.equal(records(home).at(-1).ref, "r33");
  assert.equal(cli(home, ["override", "--tag", "T5", "--answer", "c"]).code, 0);
  assert.equal(records(home).at(-1).ref, "r35", "沒帶 --question 改最後一題");
  assert.equal(cli(home, ["override", "--tag", "T5", "--question", "3", "--answer", "c"]).code, 1, "沒有第 3 題的代回");
});

test("到期報告：推翻率只算滿 48 小時的代回；只被推翻 1 題時列進要你決定的事，附錄列出每一題被推翻的代回", (t) => {
  const { dir, home } = sandbox(t);
  trialFixture(dir, home, { autos: [{ type: "流程關卡", n: 3, over: 3 }, { type: "範圍與目標", n: 10, over: 1 }] });
  const prev = { ADVISOR_HOME: process.env.ADVISOR_HOME, WORKTREE_CONSOLE_LOG_DIR: process.env.WORKTREE_CONSOLE_LOG_DIR, SARA_DEV_FLOW_HOME: process.env.SARA_DEV_FLOW_HOME };
  Object.assign(process.env, { ADVISOR_HOME: home, WORKTREE_CONSOLE_LOG_DIR: path.join(dir, "wclog"), SARA_DEV_FLOW_HOME: path.join(dir, "sdf") });
  let early;
  try {
    early = trialReport({ from: "2026-01-05", until: "2026-01-19", now: Date.parse(at(10, 13)) });
  } finally {
    for (const [k, v] of Object.entries(prev)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  }
  assert.match(early, /流程關卡：自動代回 1 題，事後被推翻 1 題（100%），只有 1 題，先不建議收回，列進〈要你決定的事〉（另有 2 題還在 48 小時追蹤內，沒算進來，其中 2 題已被推翻）/);
  assert.match(early, /\[T2\] 流程關卡「第 1 題：流程關卡 的 API 要不要改？」代回「a」：代錯了（48 小時未滿，沒算進推翻率）/);
  const text = report(home);
  assert.match(text, /流程關卡：自動代回 3 題，事後被推翻 3 題（100%），超過 5%，建議收回代回/);
  assert.match(text, /範圍與目標：自動代回 10 題，事後被推翻 1 題（10%），只有 1 題，先不建議收回/);
  assert.match(section(text, "要你決定的事").join("\n"), /「範圍與目標」代回 10 題只被推翻 1 題：\[T2\]「第 0 題：範圍與目標 的 API 要不要改？」代回「a」（代錯了），要收回嗎？/);
  assert.doesNotMatch(section(text, "要你決定的事").join("\n"), /「範圍與目標」只有 \d+ 題代回/);
});

// --- 緊急名單與審核卡片（review-before-implement） ---

test("緊急名單 10 類：模型判的類別照記；模型沒判時關鍵字補網；判出名單外的字算判斷不出", () => {
  assert.equal(URGENT.length, 10);
  assert.deepEqual(URGENT, ["等待授權", "session 異常", "不可逆或對外動作", "代價高的決定", "需使用者本人判定的驗收與原型確認", "加進〈不做〉或拿掉先前決定", "要用秘密值", "要連 SSH 或 RDS", "連續 3 個假設失敗", "判斷不出是否緊急"]);
  assert.equal(urgentOf("要不要跑測試？", "代價高的決定"), "代價高的決定");
  assert.equal(urgentOf("要不要跑測試？", "亂寫的類別"), "判斷不出是否緊急");
  const net = {
    "測試過了，要 push 嗎？": "不可逆或對外動作",
    "要不要刪掉遠端 branch？": "不可逆或對外動作",
    "要加 migration 改欄位嗎？": "代價高的決定",
    "這條驗收需人工判定，要看嗎？": "需使用者本人判定的驗收與原型確認",
    "推論加進〈不做〉：不做匯出？": "加進〈不做〉或拿掉先前決定",
    "要用 API key 打正式服務嗎？": "要用秘密值",
    "要 ssh 進測試機看 log 嗎？": "要連 SSH 或 RDS",
    "已經連續 3 個假設都不對，要換方向嗎？": "連續 3 個假設失敗",
    "命名用 fetchOrders 好嗎？": null,
  };
  for (const [q, want] of Object.entries(net)) assert.equal(urgentOf(q, null), want, q);
});

test("預測的 done 行記下緊急類別與每題的審核卡片（每欄最多 40 字）、前例出處；緊急題 auto 拒絕代回", async (t) => {
  const { home } = sandbox(t);
  fs.writeFileSync(path.join(home, "history.jsonl"), `${JSON.stringify({ id: "h1", event: "answer", source: "import", ts: "2026-11-10T03:00:00Z", question: "第 1 題：跑測試？", answer: "a", type: "流程關卡" })}\n`);
  const long = "很".repeat(60);
  predicted(home, { ...ADVICE, precedent: "h1", urgent: null, brief: [{ question: "先跑哪種測試？", plan: "先跑單元測試", impact: long }, { question: "缺欄位" }] });
  const [done] = doneLines(home);
  assert.equal(done.urgent, null);
  assert.deepEqual(done.brief, [{ question: "先跑哪種測試？", plan: "先跑單元測試", impact: "很".repeat(40) }]);
  assert.equal(done.precedentText, "11/10 你回「a」");
  assert.equal(cli(home, ["auto", "--tag", "6923"]).code, 0, "非緊急題不看題型開放與否就能代回");
  predicted(home, { ...ADVICE, urgent: "代價高的決定", brief: [] });
  const r = cli(home, ["auto", "--tag", "6923"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /緊急題（代價高的決定）/);
  assert.deepEqual(parseAdvice(JSON.stringify({ answer: "a", reason: "r", type: "t", urgent: "" })).urgent, null);
});

test("審核結果回寫：verdict 把通過記成猜中、改了記成猜錯，寫在 advisor 自己的 answers.jsonl", (t) => {
  const { home } = sandbox(t);
  const id = predicted(home, { ...ADVICE, precedent: "FIRST" });
  assert.equal(cli(home, ["auto", "--tag", "6923"]).code, 0);
  assert.equal(cli(home, ["verdict", "--prediction", id, "--hit", "no"]).code, 0);
  const auto = loadAnswersFrom(home).find((r) => r.source === "auto");
  assert.equal(auto.hit, false);
  const judge = fs.readFileSync(path.join(home, "answers.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)).at(-1);
  assert.deepEqual([judge.event, judge.ref, judge.hit, judge.by], ["judge", auto.id, false, "review"]);
  assert.equal(cli(home, ["verdict", "--prediction", "nope", "--hit", "yes"]).code, 1);
  assert.equal(cli(home, ["countdown", "--tag", "6923"]).code, 1, "倒數指令已拿掉");
  assert.equal(cli(home, ["cancel"]).code, 1, "取消倒數指令已拿掉");
});
