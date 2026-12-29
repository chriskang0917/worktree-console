import "./fixtures/isolate-env.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { askFirstCheck, asksUser } = await import("../hooks/ask-first.mjs");
const { KEEPALIVE_TEXT } = await import("../hooks/keepalive-text.mjs");
const { TAKEOVER_HEAD } = await import("../hooks/auto-handoff.mjs");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "asked-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function newHome() {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  fs.writeFileSync(path.join(home, "consoles.json"), JSON.stringify(["console-pane"]));
  return home;
}

const user = (text, uuid = "u1") => ({ type: "user", uuid, message: { content: text } });
const says = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const runs = (id, command) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const result = (id, text) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
const feedback = (text) => ({ type: "user", isMeta: true, uuid: "meta", message: { content: text } });
const LOOKUP = 'node "/p/scripts/console.mjs" asked-before 10888 動工';
const ASK = "SARA-10888 要現在動工嗎？";
const check = (entries, { home = newHome(), handle = "console-pane", ...input } = {}) => askFirstCheck({ session_id: "s1", ...input }, { entries: () => entries, home, handle });

test("先查再問：沒查就問擋下；查過再問、沒有問問題、子 session 都放行", () => {
  assert.match(check([user("狀況"), says(ASK)]), /asked-before/);
  assert.equal(check([user("狀況"), runs("t1", LOOKUP), result("t1", "沒有問過"), says(ASK)]), null);
  assert.equal(check([user("狀況"), says("SARA-10888 已送出。")]), null);
  assert.equal(check([user("狀況"), says(ASK)], { handle: "child-pane" }), null);
});

test("先查再問：同一輪只擋一次；下一輪、背景通知叫醒的新一輪都要重新查", () => {
  const home = newHome();
  const first = [user("狀況"), says(ASK)];
  assert.ok(check(first, { home }));
  assert.equal(check([...first, feedback("Stop hook feedback"), says(`${ASK}（改寫）`)], { home, stop_hook_active: true }), null);
  assert.ok(check([user("狀況"), runs("t1", LOOKUP), says(ASK), user("好", "u2"), says("8600 要合併嗎？")]));
  assert.ok(check([user("狀況"), runs("t1", LOOKUP), says(ASK), user("<task-notification>8600 停下</task-notification>", "u2"), says("8600 要合併嗎？")]));
  assert.ok(check([user("狀況"), says(ASK)], { stop_hook_active: true }), "別的 hook 擋過之後，沒查就問照樣擋");
});

test("先查再問：引用、程式碼、照貼的工具輸出不算在問；layout 的輸出算", () => {
  for (const text of ["> 要合併嗎？", "```\n要合併嗎？\n```", "它問「要合併嗎？」，已回覆。", "跑了 `a ? b : c`。", "見 https://a.b/c?d=1 。"]) assert.equal(asksUser(text), false, text);
  assert.equal(asksUser("見 https://a.b/c?d=1，要改嗎？"), true);
  const line = "💬 `import-v3` 等你回應：要更新說明嗎？";
  assert.equal(check([user("<task-notification>x</task-notification>"), runs("t1", "cat out"), result("t1", `${line}\nbaseline: x`), says(line)]), null);
  assert.equal(check([user("<task-notification>x</task-notification>"), runs("t1", "cat out"), result("t1", `     1\t${line}`), says(line)]), null, "Read 的行號不影響比對");
  assert.ok(check([user("狀況"), runs("t1", "node /p/console.mjs layout 8600"), result("t1", "照這樣回嗎？"), says("照這樣回嗎？")]));
});

test("先查再問：狀態檔壞掉或讀對話出錯時放行", () => {
  const home = newHome();
  fs.writeFileSync(path.join(home, "ask-first.json"), "{壞掉");
  assert.equal(check([user("狀況"), says(ASK)], { home }), null);
  const broken = () => { throw new Error("讀不到"); };
  assert.equal(askFirstCheck({ session_id: "s1" }, { entries: broken, home: newHome(), handle: "console-pane" }), null);
});

test("先查再問：接在 Stop hook 裡，和版面檢查同時不合格時一次講完", () => {
  const home = newHome();
  const transcript = path.join(home, "t.jsonl");
  fs.writeFileSync(transcript, [user("狀況"), says("照這樣回嗎？")].map((e) => JSON.stringify(e)).join("\n"));
  const stop = () => spawnSync(process.execPath, [path.join(root, "hooks", "auto-handoff.mjs"), "stop"], {
    input: JSON.stringify({ session_id: "s1", cwd: tmp, transcript_path: transcript, last_assistant_message: "照這樣回嗎？" }),
    encoding: "utf8",
    env: { ...process.env, WORKTREE_CONSOLE_HOME: home, AUTO_HANDOFF_HOME: path.join(home, "handoff"), HERDR_ENV: "1", HERDR_PANE_ID: "console-pane" },
  });
  const out = JSON.parse(stop().stdout);
  assert.equal(out.decision, "block");
  assert.match(out.reason, /asked-before[\s\S]*console\.mjs layout/);
  assert.equal(stop().stdout, "", "同一則第二次放行");
});

function submit(home, prompt, { pane = "console-pane", transcript = null } = {}) {
  const res = spawnSync(process.execPath, [path.join(root, "hooks", "console-log.mjs"), "user-prompt"], {
    input: JSON.stringify({ session_id: "s1", cwd: tmp, prompt, transcript_path: transcript }),
    encoding: "utf8",
    env: { ...process.env, WORKTREE_CONSOLE_HOME: home, WORKTREE_CONSOLE_LOG_DIR: path.join(home, "log"), AUTO_HANDOFF_HOME: path.join(home, "handoff"), HERDR_ENV: "1", HERDR_PANE_ID: pane },
  });
  assert.equal(res.status, 0, res.stderr);
}
const saved = (home) => {
  const file = path.join(home, "console-answers.jsonl");
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
};

test("存原話：存下原話、時間與中控台前一則回覆，續命的「收到」不算前一則", () => {
  const home = newHome();
  const transcript = path.join(home, "t.jsonl");
  fs.writeFileSync(transcript, [user("狀況"), says(ASK), user(KEEPALIVE_TEXT, "u2"), says("收到")].map((e) => JSON.stringify(e)).join("\n"));
  submit(home, "可以，先做\n第二行", { transcript });
  const [r] = saved(home);
  assert.equal(r.answer, "可以，先做\n第二行");
  assert.equal(r.question, ASK);
  assert.ok(Date.parse(r.ts));
});

test("存原話：系統通知、斜線指令、續命、交棒接手指令與子 session 收到的話都不存；貼上的長文與路徑開頭的話要存", () => {
  const home = newHome();
  for (const p of ["<task-notification>x</task-notification>", "/remote-control", "/worktree-console:handoff now", KEEPALIVE_TEXT, `${TAKEOVER_HEAD}先完整讀 /a.md`, `<pasted_content id="a">\n${TAKEOVER_HEAD}先完整讀 /a.md\n</pasted_content>`, "  "]) submit(home, p);
  submit(home, "做這張票", { pane: "child-pane" });
  assert.deepEqual(saved(home), []);
  submit(home, '<pasted_content id="b">\nAngus 說可以\n</pasted_content>');
  submit(home, "/Users/me/a.md 這份可以");
  assert.equal(saved(home).length, 2);
});

test("asked-before：用關鍵字查中控台與子 session 的問答，符合越多、越新的排越前，不列代回；查不到說沒有問過；沒給關鍵字 exit 1", () => {
  const home = newHome();
  const advisor = fs.mkdtempSync(path.join(tmp, "advisor-"));
  const at = (d) => new Date(2026, 11, d, 9).toISOString();
  fs.writeFileSync(path.join(home, "console-answers.jsonl"), [
    { ts: at(1), question: "前言\n標準要從 5 分鐘放寬到 6 分鐘嗎？", answer: "兩個都可以" },
    { ts: at(3), question: "敍豐要移到第二關嗎？", answer: "好" },
    { ts: at(2), question: "敍豐的標準要放寬嗎？", answer: "先不要" },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n{壞掉\n");
  fs.writeFileSync(path.join(advisor, "answers.jsonl"), [
    { event: "answer", ts: at(4), tag: "8600", source: "console", question: "放寬上限？", answer: "a" },
    { event: "answer", ts: at(5), tag: "8600", source: "auto", question: "放寬下限？", answer: "代回的" },
  ].map((r) => JSON.stringify(r)).join("\n"));
  const run = (...args) => spawnSync(process.execPath, [path.join(root, "skills", "worktree-console", "scripts", "console.mjs"), "asked-before", ...args], { encoding: "utf8", env: { ...process.env, WORKTREE_CONSOLE_HOME: home, ADVISOR_HOME: advisor } });
  const out = run("敍豐", "放寬").stdout;
  assert.deepEqual([...out.matchAll(/^答：(.*)$/gm)].map((m) => m[1]), ["先不要", "a", "好", "兩個都可以"]);
  assert.match(out, /【2026-12-02 09:00｜中控台｜使用者原話】/);
  assert.match(out, /【2026-12-04 09:00｜8600｜回給子 session 的話】/);
  assert.match(out, /^問：標準要從 5 分鐘/m);
  assert.match(run("沒這個詞").stdout, /^沒有問過/);
  assert.equal(run().status, 1);
});
