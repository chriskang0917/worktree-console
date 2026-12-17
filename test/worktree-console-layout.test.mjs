import "./fixtures/isolate-env.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { adviceLine, itemProblem, layoutFor, layoutLines, othersWaiting } = await import("../skills/worktree-console/scripts/layout.mjs");
const { loadAdvice } = await import("../skills/worktree-console/scripts/advice.mjs");
const { waitingLine } = await import("../skills/worktree-console/scripts/waiting-line.mjs");
const { layoutCheck, layoutPart } = await import("../hooks/layout-check.mjs");

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "hooks", "auto-handoff.mjs");

let tmp;
before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "layout-")));
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { sessionTag: tagOf } = await import("../skills/worktree-console/scripts/lib.mjs");
const session = (paneKey, kind, extra = {}) => ({ paneKey, status: { kind, text: kind === "waiting" ? "要用哪個名稱？\n\n等你：回答這題" : "" }, ...extra });
const row = (label, s, p = `/wt/${label}`) => ({ label, path: p, sessions: [s] });
const hitsOf = (rows, label) => rows.filter((r) => r.label === label).flatMap((r) => r.sessions.map((s) => ({ row: r, session: s })));
const NO_STATE = { delegated: {}, bumped: {}, keepalive: {} };
const lineOf = (rows) => waitingLine(rows, NO_STATE.delegated, NO_STATE.bumped, Date.now(), NO_STATE.keepalive);

function advisor(name, events) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "predictions.jsonl"), events.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n");
  return dir;
}

test("layout：版面依序是小標題、兩組、建議行、照這樣回嗎？、其他還在等、下一步，每行之間空一行；沒有分隔線", () => {
  const lines = layoutLines({ tag: "6923", ok: ["1：用 `fetchOrders`"], self: ["2：要不要合併"], advice: "`[6923]` 建議：a，理由（前例：11/10 你回「a」）", others: ["7001", "ask-x"] });
  assert.deepEqual(lines, [
    "### 📌 6923 要你決定",
    "",
    "`照建議就行`",
    "",
    "1：用 `fetchOrders`",
    "",
    "`要你本人回`",
    "",
    "2：要不要合併",
    "",
    "`[6923]` 建議：a，理由（前例：11/10 你回「a」）",
    "",
    "照這樣回嗎？",
    "",
    "`其他還在等`：7001、ask-x",
    "",
    "`下一步`：回 6923 這件",
  ]);
  assert.ok(!lines.some((l) => /---|───/.test(l)));
});

test("layout：不論帶幾題、有沒有建議行，相鄰兩行不會都有字，markdown 不會把它們併成一段", () => {
  for (const [ok, self, advice] of [[["1：a", "2：b", "3：c"], [], null], [[], ["1：a", "2：b"], "`[t]` 這題沒有建議"], [["1：a"], ["2：b", "3：c"], "`[t]` 建議：a"]]) {
    const lines = layoutLines({ tag: "t", ok, self, advice });
    assert.ok(lines.every((l, i) => i === 0 || !(l && lines[i - 1])), lines.join("\n"));
    assert.ok(lines.every((l, i) => l || (lines[i - 1] && lines[i + 1])), "不會連續空兩行，頭尾也不空");
  }
});

test("layout：沒帶的組整組不印，最後一行永遠是「`下一步`：」開頭", () => {
  for (const [ok, self] of [[["1：a"], []], [[], ["1：b"]], [["1：a"], ["2：b"]]]) {
    const lines = layoutLines({ tag: "t", ok, self, advice: null });
    assert.equal(lines.includes("`照建議就行`"), ok.length > 0);
    assert.equal(lines.includes("`要你本人回`"), self.length > 0);
    assert.match(lines.at(-1), /^`下一步`：/);
  }
});

test("layout：值要是「<數字>：」開頭的一行，不以 #、>、|、` 開頭", () => {
  assert.equal(itemProblem("1：用 `fetchOrders`"), null);
  assert.equal(itemProblem("12：照建議"), null);
  for (const bad of ["沒有題號", "1:半形冒號", "1：", "1：兩行\n第二行", "# 1：標題", "> 1：引用", "| 1：表格", "`1`：程式碼", " #1：前面有空白"]) assert.ok(itemProblem(bad), bad);
});

test("layout：建議行讀這次停下的 advisor 預測，只有開頭代號是行內程式碼；沒好、失敗、沒有資料夾印沒有建議；🔐 不印", () => {
  const now = Date.now();
  const at = new Date(now - 5_000).toISOString();
  const home = advisor("ready", [
    { event: "start", id: "p1", path: "/wt/a", question: "Q", at },
    { event: "done", ref: "p1", at, answer: "a", reason: "他常照建議", precedentText: "12/12 你回「a」" },
    { event: "start", id: "p2", path: "/wt/b", question: "Q", at },
    { event: "start", id: "p3", path: "/wt/c", question: "Q", at },
    { event: "fail", ref: "p3", at },
    "{broken json",
  ]);
  const byPath = loadAdvice(home, now);
  const waiting = { kind: "waiting" };
  assert.equal(adviceLine("a", { byPath, target: "/wt/a", status: waiting, since: now - 10_000 }), "`[a]` 建議：a，他常照建議（前例：12/12 你回「a」）");
  assert.equal(adviceLine("b", { byPath, target: "/wt/b", status: waiting, since: now - 10_000 }), "`[b]` 這題沒有建議");
  assert.equal(adviceLine("c", { byPath, target: "/wt/c", status: waiting, since: now - 10_000 }), "`[c]` 這題沒有建議");
  assert.equal(adviceLine("a", { byPath: loadAdvice(path.join(tmp, "missing"), now), target: "/wt/a", status: waiting, since: now }), "`[a]` 這題沒有建議");
  assert.equal(adviceLine("a", { byPath, target: "/wt/a", status: { kind: "permission" }, since: now - 10_000 }), null);
  const rows = [row("a", session("k-a", "permission"), "/wt/a")];
  const lines = layoutFor(rows, "a", { ok: ["1：允許"], self: [], hits: hitsOf(rows, "a"), tagOf, home, line: lineOf(rows) });
  assert.ok(!lines.some((l) => l.includes("建議：") || l.includes("沒有建議")), lines.join("\n"));
  assert.ok(lines.includes("照這樣回嗎？"));
});

test("layout：建議行讀 ADVISOR_HOME 指的資料夾", () => {
  const home = advisor("env", [
    { event: "start", id: "e1", path: "/wt/env", question: "Q", at: new Date().toISOString() },
    { event: "done", ref: "e1", at: new Date().toISOString(), answer: "b", reason: "只改文字", precedentText: "11/10 你回「b」" },
  ]);
  const prev = process.env.ADVISOR_HOME;
  process.env.ADVISOR_HOME = home;
  try {
    const rows = [row("env", session("k-env", "waiting"), "/wt/env")];
    const lines = layoutFor(rows, "env", { ok: ["1：照建議"], self: [], hits: hitsOf(rows, "env"), tagOf, line: lineOf(rows) });
    assert.ok(lines.includes("`[env]` 建議：b，只改文字（前例：11/10 你回「b」）"), lines.join("\n"));
  } finally {
    if (prev === undefined) delete process.env.ADVISOR_HOME;
    else process.env.ADVISOR_HOME = prev;
  }
});

test("layout：其他還在等是 waiting-line 等待欄扣掉這個代號，同一份 rows 結果一致，再多也只佔一行；沒有就寫無", () => {
  const rows = Array.from({ length: 9 }, (_, i) => row(`t${i}`, session(`k${i}`, i === 8 ? "busy" : "waiting")));
  const line = lineOf(rows);
  const waiting = /^等待：([^｜]*)/.exec(line)[1].split("、");
  const lines = layoutFor(rows, "t0", { ok: ["1：a"], self: [], hits: hitsOf(rows, "t0"), tagOf, home: path.join(tmp, "missing"), line });
  const others = lines.filter((l) => l.startsWith("`其他還在等`"));
  assert.equal(others.length, 1);
  assert.equal(others[0], `\`其他還在等\`：${waiting.filter((t) => t !== "t0").join("、")}`);
  assert.equal(others[0].split("、").length, 7);
  const alone = [row("solo", session("ks", "waiting"))];
  const solo = layoutFor(alone, "solo", { ok: ["1：a"], self: [], hits: hitsOf(alone, "solo"), tagOf, home: path.join(tmp, "missing"), line: lineOf(alone) });
  assert.ok(solo.includes("`其他還在等`：無"));
  assert.deepEqual(othersWaiting("等待：無｜自動處理中：無｜在跑：無｜已跳過：無", new Set()), []);
});

// --- Stop hook ---

const LAYOUT = layoutLines({ tag: "6923", ok: ["1：用 `fetchOrders`"], advice: "`[6923]` 這題沒有建議" }).join("\n");
const user = (text) => ({ type: "user", message: { role: "user", content: text } });
const says = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const runs = (id, command) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] } });
const result = (id, text) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, content: text }] } });
const feedback = (text) => ({ type: "user", isMeta: true, message: { content: text } });
const LAYOUT_CMD = 'node /p/scripts/console.mjs layout --repo "/r" 6923 --ok "1：用 `fetchOrders`"';
const consoleOnly = (h) => h === "console-pane";

function check(entries, extra = {}, home = fs.mkdtempSync(path.join(tmp, "home-"))) {
  return layoutCheck({ session_id: "s1", ...extra }, { entries, home, handle: "console-pane", consoleSession: consoleOnly });
}

test("layout hook：照貼這一輪 layout 的輸出就放行", () => {
  const entries = [user("6923 怎樣"), runs("t1", LAYOUT_CMD), result("t1", LAYOUT), says(`### 💬 6923 等你回應\n\n> 原文\n\n${LAYOUT}`)];
  assert.equal(check(entries), null);
});

test("layout hook：手寫版面、改字或沒跑 layout 就擋，同一則只擋一次", () => {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  const hand = [user("6923 怎樣"), says("[6923] 卡在命名。\n`照建議就行`\n1. 用 fetchOrders\n照這樣回嗎？")];
  assert.match(check(hand, {}, home), /console\.mjs layout/);
  assert.equal(check(hand, {}, home), null, "同一則第二次放行");
  const edited = [user("6923 怎樣"), runs("t1", LAYOUT_CMD), result("t1", LAYOUT), says(LAYOUT.replace("照這樣回嗎？", "照這樣回嗎？\n補一句"))];
  assert.ok(check(edited));
  const more = [user("6923 怎樣"), runs("t1", LAYOUT_CMD), result("t1", LAYOUT), says(LAYOUT), runs("t2", "git status"), result("t2", "clean"), says("順便看了 git")];
  assert.ok(check(more), "貼完又呼叫工具、後面接字也擋");
  const squeezed = [user("6923 怎樣"), runs("t1", LAYOUT_CMD), result("t1", LAYOUT), says(LAYOUT.replace(/\n\n/g, "\n"))];
  assert.ok(check(squeezed), "照貼時拿掉空行也擋");
  const onlyConfirm = [user("6923 怎樣"), says("照建議送出？\n照這樣回嗎？")];
  assert.ok(check(onlyConfirm), "只有「照這樣回嗎？」也算帶一件");
});

test("layout hook：stop_hook_active、跑了 detail、沒帶一件事、子 session 一律放行；狀態檔壞掉也放行", () => {
  const hand = [user("6923 怎樣"), says("`照建議就行`\n1. 用 fetchOrders\n照這樣回嗎？")];
  assert.equal(check(hand, { stop_hook_active: true }), null);
  assert.equal(check([user("6923 詳情"), runs("t1", 'node /p/scripts/console.mjs detail --repo "/r" 6923'), result("t1", "..."), ...hand.slice(1)]), null);
  assert.equal(check([user("現在狀況"), says("| 狀態 | 票號 |\n| --- | --- |")]), null);
  const child = layoutCheck({ session_id: "s1" }, { entries: hand, home: fs.mkdtempSync(path.join(tmp, "home-")), handle: "child-pane", consoleSession: consoleOnly });
  assert.equal(child, null);
  const broken = fs.mkdtempSync(path.join(tmp, "home-"));
  fs.writeFileSync(path.join(broken, "layout-check.json"), "{broken");
  assert.equal(check(hand, {}, broken), null);
});

test("layout hook：這一輪從最後一則真人訊息算起，跳過 hook 回饋與工具結果", () => {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  const entries = [user("6923 怎樣"), runs("t1", LAYOUT_CMD), result("t1", LAYOUT), says("先手寫一版\n照這樣回嗎？"), feedback("Stop hook feedback: 請照貼"), says(LAYOUT)];
  assert.equal(check(entries, {}, home), null, "hook 回饋後照貼了 layout，同一輪的 layout 輸出照樣算");
  const older = [user("上一件"), runs("t1", LAYOUT_CMD), result("t1", LAYOUT), says(LAYOUT), user("下一件"), says(LAYOUT)];
  assert.ok(check(older, {}, home), "上一輪的 layout 不算");
  assert.equal(layoutPart(`前言\n${LAYOUT}`), LAYOUT);
  assert.equal(layoutPart("`照建議就行`\n1：a"), "`照建議就行`\n1：a");
});

test("layout hook：接在 auto-handoff 的 Stop hook 裡，只擋登記過的中控台一次", () => {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  fs.writeFileSync(path.join(home, "consoles.json"), JSON.stringify(["console-pane"]));
  const transcript = path.join(tmp, "console.jsonl");
  fs.writeFileSync(transcript, [user("6923 怎樣"), says("`照建議就行`\n1. 用 fetchOrders\n照這樣回嗎？")].map((e) => JSON.stringify(e)).join("\n") + "\n");
  const base = { ...process.env, WORKTREE_CONSOLE_HOME: home, AUTO_HANDOFF_HOME: path.join(tmp, "handoff"), HERDR_ENV: "1" };
  const run = (env, payload) => spawnSync(process.execPath, [HOOK, "stop"], { input: JSON.stringify(payload), encoding: "utf8", env: { ...base, ...env } });
  const payload = { session_id: "c1", cwd: tmp, transcript_path: transcript, last_assistant_message: "照這樣回嗎？" };
  const blocked = run({ HERDR_PANE_ID: "console-pane" }, payload);
  assert.equal(blocked.status, 0, blocked.stderr);
  assert.equal(JSON.parse(blocked.stdout).decision, "block");
  assert.equal(run({ HERDR_PANE_ID: "console-pane" }, { ...payload, stop_hook_active: true }).stdout, "");
  assert.equal(run({ HERDR_PANE_ID: "console-pane" }, payload).stdout, "", "同一則第二次放行");
  assert.equal(run({ HERDR_PANE_ID: "child-pane" }, { ...payload, session_id: "c2" }).stdout, "", "子 session 不擋");
});
