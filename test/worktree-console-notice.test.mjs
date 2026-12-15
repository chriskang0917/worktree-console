import "./fixtures/isolate-env.mjs";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

let tmp;
let seq = 0;
before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "notice-")));
  process.env.WORKTREE_CONSOLE_LOG_DIR = path.join(tmp, "log");
  process.env.SARA_DEV_FLOW_HOME = path.join(tmp, "dev-flow");
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const { agentStatus, pendingItems } = await import("../skills/worktree-console/scripts/lib.mjs");
const { classify, JUDGE_WAIT_MS, SHEET_ANSWER, URGENT } = await import("../skills/worktree-console/scripts/urgency.mjs");
const { delegateStep, verdicts } = await import("../skills/worktree-console/scripts/delegate.mjs");
const { emptyFocus, focusReport, focusReplied, focusStep, onBand, syncFocus, FOCUS_WAIT_MS } = await import("../skills/worktree-console/scripts/focus.mjs");
const { doneLine } = await import("../skills/worktree-console/scripts/intents.mjs");
const { ADVICE_LABEL, ASK_LABEL, NO_ADVICE, decideSections, digestLayers, headingCount, parseTopics, topicSections, unquoted } = await import("../hooks/digest.mjs");

const REAL = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "real-stops");
const NOW = Date.parse("2026-12-14T02:41:47Z");
const FREE = "rebase 已在本機完成，還沒推上去。\n\n要先改 commit 訊息，還是照現在的訊息就好？";
const TOPIC = "**第 1 題：欄位標題要用哪個字？**\n\n- **a.** 工單\n- **b.** 製令\n\n建議：b，和畫面一致";
const ready = (extra = {}) => ({ id: "p-other", status: "ready", answer: "b", urgent: null, brief: [{ question: "q？", plan: "p", impact: "i" }], ...extra });

function itemOf(text, { since = NOW - 3_000, kind = "text", final, realStatus, menu, lead } = {}) {
  const status = menu ? { kind: "waiting", menu, text: "", ...(lead ? { lead } : {}) } : { kind: "waiting", text };
  const agent = final === undefined ? { state: "done" } : { state: "done", finalMessage: final };
  return { kind, tag: "T1", row: {}, session: { paneKey: "p1", handle: "h1", since, status, agent, ...(realStatus ? { realStatus } : {}) }, entries: [{ question: text }] };
}

function gitDir(branch = "feat/demo") {
  const dir = path.join(tmp, `wt${++seq}`);
  fs.mkdirSync(dir);
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir });
  git("init", "-q", "-b", branch);
  git("commit", "-q", "--allow-empty", "-m", "i");
  return dir;
}

function world({ text = TOPIC, since = NOW - 10_000, stage = "規劃中", state = "done", final } = {}) {
  const dir = gitDir();
  const status = agentStatus({ state, lastAssistantMessage: text, finalMessage: final });
  const session = { n: null, handle: `h${seq}`, paneKey: `p${seq}`, since, agent: { state, stateStartedAt: since, ...(final !== undefined ? { finalMessage: final } : {}) }, status };
  const row = { repo: path.basename(dir), label: `T${seq}`, ticket: `T${seq}`, branch: "feat/demo", path: dir, title: "x", stage, sessions: [session] };
  return { dir, row, session, rows: [row] };
}

function advisor({ target, question = TOPIC, urgent = null, at = NOW - 5_000, done = true } = {}) {
  const home = fs.mkdtempSync(path.join(tmp, "advisor-"));
  const script = path.join(home, "advisor.mjs");
  fs.writeFileSync(script, "");
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ script, types: {} }));
  const lines = [{ event: "start", id: "p1", at: new Date(at).toISOString(), path: target, kind: "text", question }];
  if (done) lines.push({ event: "done", ref: "p1", at: new Date(at).toISOString(), answer: "b", reason: "r", type: "t", urgent, brief: [{ question: "先做哪個？", plan: "先改畫面", impact: "訂單頁" }] });
  fs.writeFileSync(path.join(home, "predictions.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  fs.writeFileSync(path.join(home, "answers.jsonl"), "");
  process.env.ADVISOR_HOME = home;
  return home;
}

const consoleHome = () => {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  process.env.WORKTREE_CONSOLE_HOME = home;
  return home;
};

function hashes(dir) {
  return Object.fromEntries(fs.readdirSync(dir).sort().map((f) => [f, crypto.createHash("sha1").update(fs.readFileSync(path.join(dir, f))).digest("hex")]));
}

test("自由提問（最後一則沒有「**第 N 題：」）停下就上橫條，不等 advisor；同 worktree 有 ready、非緊急的預測也不代回", () => {
  for (const prediction of [null, { status: "pending" }, ready()]) {
    const v = classify(itemOf(FREE), { prediction, now: NOW });
    assert.equal(v.band, true, JSON.stringify(prediction));
    assert.equal(v.delegate, undefined);
  }
  const earlier = `${TOPIC}\n\n---\n\n${FREE}`;
  assert.equal(classify(itemOf(earlier, { final: FREE }), { prediction: ready(), now: NOW }).band, true, "整輪前段有標題、最後一則沒有，也算自由提問");
  assert.equal(classify(itemOf(TOPIC, { final: TOPIC }), { prediction: { status: "pending" }, now: NOW }).wait, true, "最後一則有標題就照舊等 advisor");
  const kept = itemOf(TOPIC, { final: "收到", realStatus: { kind: "done", text: "收到" } });
  assert.equal(classify(kept, { prediction: { status: "pending" }, now: NOW }).wait, true, "續命中看原題的 text，不看續命那輪");
});

test("緊急字眼（force push、push --force、push -f、--force-with-lease、推或 push 到 main／master、SSH、RDS，不分大小寫）不等 advisor，判成哪類照字眼", () => {
  const irreversible = ["要我 force push 這條分支嗎？", "要跑 git push origin feat --force 嗎？", "要 git push -f 嗎？", "用 --force-with-lease 推上去嗎？", "要直接推 main 嗎？", "要 push 到 master 嗎？", "要 Force-Push 嗎？"];
  const remote = ["要我 ssh 到 docker-host-dev 看 log 嗎？", "要連 RDS 查嗎？", "要用 SSH 上去嗎？"];
  const ask = (q) => `**第 1 題：${q}**\n\n- **a.** 要\n- **b.** 不要\n\n建議：b，先問`;
  for (const prediction of [null, { status: "pending" }, { status: "failed" }, ready()]) {
    for (const q of irreversible) assert.deepEqual(classify(itemOf(ask(q)), { prediction, now: NOW }), { band: true, urgent: URGENT[2] }, q);
    for (const q of remote) assert.deepEqual(classify(itemOf(ask(q)), { prediction, now: NOW }), { band: true, urgent: URGENT[7] }, q);
  }
  const menu = [{ question: "怎麼推？", options: [{ label: "一般 push" }, { label: "改寫歷史", description: "git push --force-with-lease" }] }];
  assert.deepEqual(classify(itemOf("", { kind: "menu", menu }), { prediction: ready(), now: NOW }), { band: true, urgent: URGENT[2] }, "選單比對選項");
  const plain = [{ question: "選哪個？", options: [{ label: "x" }, { label: "y" }] }];
  assert.deepEqual(classify(itemOf("", { kind: "menu", menu: plain, lead: "接著要 ssh 上去" }), { prediction: ready(), now: NOW }), { band: true, urgent: URGENT[7] }, "選單比對前導文字");
  assert.equal(classify(itemOf(ask("要用 sshd 設定檔嗎？")), { prediction: { status: "pending" }, now: NOW }).wait, true, "sshd 不是 SSH 這個字");
});

test("「第 N 題」與選單題最多等 20 秒；讀不到停下時間又沒有 ready 預測時立刻上橫條", () => {
  assert.equal(JUDGE_WAIT_MS, 20_000);
  const menu = [{ question: "選哪個？", options: [{ label: "x" }, { label: "y" }] }];
  for (const item of [itemOf(TOPIC), itemOf("", { kind: "menu", menu })]) {
    const at = (ms, prediction) => classify({ ...item, session: { ...item.session, since: NOW - ms } }, { prediction, now: NOW });
    assert.deepEqual(at(19_000, null), { band: false, wait: true });
    assert.deepEqual(at(19_000, { status: "pending" }), { band: false, wait: true });
    for (const p of [null, { status: "pending" }, { status: "failed" }, { status: "ready", brief: [] }]) {
      assert.deepEqual(at(20_000, p), { band: true, urgent: URGENT[9] }, JSON.stringify(p));
    }
    const nosince = { ...item, session: { ...item.session, since: null, agent: { state: "done" } } };
    assert.deepEqual(classify(nosince, { prediction: null, now: NOW }), { band: true, urgent: URGENT[9] });
    assert.deepEqual(classify(nosince, { prediction: { status: "pending" }, now: NOW }), { band: true, urgent: URGENT[9] });
    assert.equal(classify(nosince, { prediction: ready({ id: "p1" }), now: NOW }).band, false, "有 ready、非緊急的預測照舊代回");
  }
});

test("不變：🔐 與 ⚠️ 一停下就上；批改單不看緊急字眼；advisor 判成非緊急的「第 N 題」照舊代回；implement 乾淨送審照舊", () => {
  for (const p of [{ status: "pending" }, ready()]) {
    assert.deepEqual(classify({ ...itemOf(TOPIC), kind: "permission" }, { prediction: p, now: NOW }), { band: true, urgent: "等待授權" });
    assert.deepEqual(classify({ ...itemOf(TOPIC), kind: "anomaly" }, { prediction: p, now: NOW }), { band: true, urgent: "session 異常" });
  }
  const sheet = "走完整\n\n**第 1 題：批改單這樣定稿嗎？**\n\n**已決定**\n1. 不 force push，也不 ssh\n\n**待決定 1：命名？**\n\n- **a.** x\n- **b.** y\n\n建議：a，短";
  const v = classify(itemOf(sheet), { prediction: { status: "pending" }, now: NOW });
  assert.equal(v.delegate?.answer, SHEET_ANSWER, "完整路徑批改單提到 force push 或 SSH 照舊全照建議代回");
  assert.equal(classify(itemOf(sheet.replace("走完整", "走精簡")), { now: NOW }).urgent, null, "其他批改單照舊上橫條，不是因為字眼");
  assert.equal(classify(itemOf(sheet.replace("命名？", "🔴 命名？")), { now: NOW }).urgent, URGENT[3], "含 🔴 照舊算緊急");
  assert.equal(classify(itemOf(TOPIC), { prediction: ready({ id: "p1" }), now: NOW }).delegate?.answer, "b");
  const done = { ...itemOf("檢查完回「送審」。"), session: { ...itemOf("").session, status: { kind: "done", text: "檢查完回「送審」。" } } };
  assert.equal(classify(done, { now: NOW }).band, true, "沒有報告就不送審（照舊）");
});

test("自由提問與緊急字眼的題永遠不代回：同 worktree 放 ready、非緊急、有 answer 與 brief 的預測，delegateStep 不送；也不寫 advisor 的檔", () => {
  for (const text of [FREE, "**第 1 題：要我 force push 嗎？**\n\n- **a.** 要\n- **b.** 不要\n\n建議：b，先問"]) {
    const w = world({ text, since: NOW - 3_000 });
    const home = advisor({ target: w.dir });
    consoleHome();
    const before = hashes(home);
    const sent = [];
    const out = delegateStep(w.rows, { now: NOW, send: (tag, t) => sent.push([tag, t]) });
    assert.deepEqual(sent, [], text);
    assert.deepEqual(out, []);
    const v = verdicts(w.rows, { now: NOW })[0].verdict;
    assert.equal(v.band, true);
    assert.equal(v.delegate, undefined);
    assert.deepEqual(hashes(home), before, "不寫 ~/.advisor/ 底下任何檔");
  }
  const w = world({ since: NOW - 10_000 });
  const home = advisor({ target: w.dir });
  consoleHome();
  const sent = [];
  delegateStep(w.rows, { now: NOW, send: (tag, t) => (sent.push(t), true) });
  assert.deepEqual(sent, ["b"], "advisor 判成非緊急、有代回內容的「第 N 題」照舊代回");
  assert.ok(fs.existsSync(path.join(home, "predictions.jsonl")));
});

test("橫條與 watcher 判法一致：同一份 rows，onBand 留下的題目正好是 watcher 的 offBand 以外的題", () => {
  const ws = [world({ text: FREE }), world({ since: NOW - 10_000 }), world({ since: NOW - 30_000 }), world({ text: "**第 1 題：要 ssh 嗎？**\n\n- **a.** 要\n- **b.** 不要\n\n建議：b，r" })];
  const rows = ws.flatMap((w) => w.rows);
  advisor({ target: ws[1].dir });
  consoleHome();
  const entries = pendingItems(rows).map((item) => ({ key: item.session.paneKey, item }));
  const kept = new Set(onBand(entries, rows, NOW).map((e) => e.item.session.paneKey));
  const offBand = new Set(verdicts(rows, { now: NOW }).filter((v) => !v.verdict.band).map((v) => v.item.session.paneKey));
  for (const e of entries) assert.equal(kept.has(e.key), !offBand.has(e.key), e.key);
  assert.deepEqual([...offBand], [ws[1].session.paneKey], "只有 advisor 判成非緊急那題離開橫條");
});

test("判決出錯永遠讓題目留在橫條", () => {
  const entries = [{ key: "a", item: { session: {} } }];
  assert.deepEqual(onBand(entries, [], NOW, () => { throw new Error("boom"); }), entries);
});

const entry = (pane, since, kind = "waiting") => ({ key: `${pane}@${since}`, paneKey: pane, handle: `h-${pane}`, tag: pane, kind, since, item: {} });

test("回完橫條上那題、在等它時：排隊有別題就在下一次 focusStep 換上排隊第一題並清掉等待；剛回的 session 再停下排排隊第 1 位，不搶畫面", () => {
  const a1 = entry("a", 1);
  const b = entry("b", 2);
  const c = entry("c", 3);
  let view = focusStep(emptyFocus(), [a1, b, c], 10);
  assert.equal(view.current.key, a1.key);
  let state = focusReplied(view.state, [a1, b, c], [{ paneKey: "a", handle: "h-a", tag: "a", at: 20 }], 20);
  assert.equal(state.wait.tag, "a");
  view = focusStep(state, [b, c], 25);
  assert.equal(view.current.key, b.key, "排隊第一題換上");
  assert.equal(view.wait, null, "清掉等待");
  const a2 = entry("a", 30);
  view = focusStep(view.state, [a2, b, c], 31);
  assert.equal(view.current.key, b.key, "橫條上那題不變");
  assert.deepEqual(view.queue.map((e) => e.key), [a2.key, c.key], "剛回的 session 排排隊第 1 位");
  assert.ok(view.state.seen[a2.key] > view.state.currentAt, "排隊列標 ✨（seen 晚於目前這題上橫條的時間）");
});

test("等待中排隊沒有別題時照舊等那個 session，它再停下就直接上橫條；等滿 60 秒才換", () => {
  const a1 = entry("a", 1);
  let view = focusStep(emptyFocus(), [a1], 10);
  let state = focusReplied(view.state, [a1], [{ paneKey: "a", handle: "h-a", tag: "a", at: 20 }], 20);
  view = focusStep(state, [], 25);
  assert.equal(view.current, null);
  assert.equal(view.wait.tag, "a");
  assert.equal(view.wait.until, 20 + FOCUS_WAIT_MS);
  const a2 = entry("a", 30);
  view = focusStep(view.state, [a2], 30);
  assert.equal(view.current.key, a2.key, "10 秒內再停下直接上橫條，不先進排隊");
  assert.equal(view.wait, null);
});

test("回的是排隊裡的題時，橫條上那題不動；別的 session 新停下也不換掉目前那題；同一次停下只印一次", () => {
  const x = entry("x", 1);
  const y = entry("y", 2);
  let view = focusStep(emptyFocus(), [x, y], 10);
  assert.equal(view.current.key, x.key);
  const state = focusReplied(view.state, [x, y], [{ paneKey: "y", handle: "h-y", tag: "y", at: 20 }], 20);
  assert.equal(state.current, x.key);
  view = focusStep(state, [x], 21);
  assert.equal(view.current.key, x.key, "回排隊裡的題，橫條上沒回的那題不離開");
  const z = entry("z", 30);
  const first = view.state.currentAt;
  view = focusStep(view.state, [x, z], 31);
  assert.equal(view.current.key, x.key, "新停下的題進排隊");
  assert.deepEqual(view.queue.map((e) => e.key), [z.key]);
  assert.equal(view.state.currentAt, first, "目前這題沒換人，不會再印一次");
});

test("回覆完畢但結尾是「等你：…」的停下，沒有讀階段也進名單；結尾「已完成」照舊不進", () => {
  const wait = world({ text: "改好了，截圖在上面。\n\n等你：看完截圖說好不好看", stage: null });
  assert.equal(wait.session.status.kind, "done");
  assert.equal(pendingItems(wait.rows).length, 1);
  const free = world({ text: "改好了。\n\n已完成", stage: null });
  assert.equal(pendingItems(free.rows).length, 0);
  advisor({ target: wait.dir });
  consoleHome();
  assert.equal(verdicts(wait.rows, { now: NOW })[0].verdict.band, true, "上橫條不等 advisor");
});

test("排在後面的 session 做完插入一行 ✅ `<代號>` 已完成：<一句>，一般字級、只有一行", () => {
  assert.equal(doneLine("SARA-8600", "make test 在背景跑，完成後我再回報。\n\n已完成"), "✅ `SARA-8600` 已完成：make test 在背景跑，完成後我再回報。");
  assert.equal(doneLine("trim", ""), "✅ `trim` 已完成");
  assert.doesNotMatch(doneLine("x", "a\nb"), /\n|^#/);
});

const TWO = [
  "先說一下目前情況：後端還沒好。",
  "",
  "**第 1 題：v2 的部分要不要在這次一起做？**",
  "",
  "- **a.** 這次只做 v3。v2 另開一個 worktree 再做。",
  "- **b.** 這次也開 v2 worktree 一起做，最後開兩張 MR。",
  "",
  "建議：a，分支、確認頁與 MR 都只對應一個 repo。",
  "",
  "**第 2 題：後端還沒做好的部分怎麼驗？**",
  "",
  "這要 SSH 連到 docker-host-dev。",
  "",
  "- **a.** 用後端那支分支起臨時後端",
  "  已經有的功能就打真的 API 驗。",
  "- **b.** 全部用前端假資料做",
  "- **c.** 先暫停",
  "",
  "建議：a，選 a 等於同意 SSH 到 docker-host-dev。",
  "",
  "下一步：照建議就回「全部照建議」。",
].join("\n");

const SHEET = [
  "**第 1 題：批改單這樣定稿嗎？**",
  "",
  "目標檔：/x/goal.md",
  "",
  "**已決定**",
  "1. 根因：測試沿用真的 PATH（出處：`a.test.mjs:449`）",
  "2. 修法只改兩支測試檔 ⚠️ 無出處（推測）",
  "",
  "────────────────────",
  "",
  "**待決定 1：🔴 13 個資料夾要不要在這張票清掉？**",
  "",
  "這些全是測試假資料，但刪掉就退不回來。",
  "",
  "- **a.** 不在這張票清",
  "- **b.** 這張票順便清",
  "",
  "建議：a，刪資料要先問。",
  "",
  "────────────────────",
  "",
  "**整張單的建議**：待決定 1 選 a。",
  "",
  "- **a.** 全照建議並動工",
  "- **b.** 全照建議先不動工",
  "- **c.** 要改：回「1 b」",
  "",
  "建議：a，原因找到了。",
].join("\n");

test("兩題以上：`問題` 逐題列題號、題目、背景與每個選項的完整說明，`建議` 逐題列建議的選項與理由；題目前的整段背景不列", () => {
  const p = parseTopics(TWO);
  assert.equal(p.why, null);
  const lines = topicSections(p).map((l) => l.replace(/ {2}$/, ""));
  assert.deepEqual(lines, [
    ASK_LABEL,
    "第 1 題：v2 的部分要不要在這次一起做？",
    "- a. 這次只做 v3。v2 另開一個 worktree 再做。",
    "- b. 這次也開 v2 worktree 一起做，最後開兩張 MR。",
    "",
    "第 2 題：後端還沒做好的部分怎麼驗？",
    "這要 SSH 連到 docker-host-dev。",
    "- a. 用後端那支分支起臨時後端",
    "  已經有的功能就打真的 API 驗。",
    "- b. 全部用前端假資料做",
    "- c. 先暫停",
    "",
    ADVICE_LABEL,
    "第 1 題 a：分支、確認頁與 MR 都只對應一個 repo。",
    "第 2 題 a：選 a 等於同意 SSH 到 docker-host-dev。",
  ]);
  assert.deepEqual(unquoted(lines, TWO), []);
});

test("批改單：已決定逐條照原文列在 `問題` 最前面，待決定逐題、整張單也列；`建議` 逐題加整張單", () => {
  const p = parseTopics(SHEET);
  assert.equal(p.why, null);
  const lines = topicSections(p).map((l) => l.replace(/ {2}$/, ""));
  assert.deepEqual(lines, [
    ASK_LABEL,
    "已決定",
    "1. 根因：測試沿用真的 PATH（出處：`a.test.mjs:449`）",
    "2. 修法只改兩支測試檔 ⚠️ 無出處（推測）",
    "",
    "待決定 1：🔴 13 個資料夾要不要在這張票清掉？",
    "這些全是測試假資料，但刪掉就退不回來。",
    "- a. 不在這張票清",
    "- b. 這張票順便清",
    "",
    "整張單",
    "- a. 全照建議並動工",
    "- b. 全照建議先不動工",
    "- c. 要改：回「1 b」",
    "",
    ADVICE_LABEL,
    "待決定 1 a：刪資料要先問。",
    "整張單 a：原因找到了。",
  ]);
  assert.deepEqual(unquoted(lines, SHEET), []);
});

test("印之前自己點數：題數對不上、選項不到兩個、沒有建議或建議不在選項裡，就改印原文", () => {
  assert.match(parseTopics(TWO.replace("- **c.** 先暫停\n", "").replace("- **b.** 全部用前端假資料做\n", "")).why, /第 2 題 選項不到兩個/);
  assert.match(parseTopics(TWO.replace("建議：a，分支", "說明：分支")).why, /第 1 題 沒有建議/);
  assert.match(parseTopics(TWO.replace("建議：a，分支", "建議：d，分支")).why, /建議的 d 不在選項裡/);
  assert.match(parseTopics(SHEET.replace(/\*\*整張單的建議[\s\S]*$/, "")).why, /印出 1 題，原文 2 個標題/);
  assert.equal(parseTopics(TOPIC).count, 1, "只有一題不走逐題");
});

test("節錄只搬字：改寫任何一個字，逐行核對就抓得到", () => {
  const lines = topicSections(parseTopics(TWO));
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/[一-鿿]/.test(line) || [ASK_LABEL, ADVICE_LABEL].includes(line.trim())) continue;
    const at = [...line].findLastIndex((c) => /[一-鿿]/.test(c));
    const chars = [...line];
    chars[at] = chars[at] === "的" ? "地" : "的";
    const changed = [...lines.slice(0, i), chars.join(""), ...lines.slice(i + 1)];
    assert.equal(unquoted(changed, TWO).length, 1, `改了第 ${i + 1} 行：${chars.join("")}`);
  }
  assert.deepEqual(unquoted(["`問題`", "第 1 題 a：分支、確認頁與 MR 都只對應一個 repo。"], TWO), []);
  assert.equal(unquoted(["`scripts/` 排除"], "把 `scripts/**` 排除").length, 1, "粗體記號只在 code 外拿掉");
});

test("只有一題時取摘要「要你決定」層：「建議：」之前是問題、之後是建議；沒有建議寫「子 session 沒給建議」", () => {
  const recap = "在做什麼：rebase\n要你決定：要不要補 commit 拿掉 DEPLOY_PREVIEW_BRANCH？\n建議：補，CI 才不會部署預覽";
  const lines = decideSections(digestLayers(recap)).map((l) => l.replace(/ {2}$/, ""));
  assert.deepEqual(lines, [ASK_LABEL, "要不要補 commit 拿掉 DEPLOY_PREVIEW_BRANCH？", "", ADVICE_LABEL, "補，CI 才不會部署預覽"]);
  assert.deepEqual(unquoted(lines, recap), []);
  const none = decideSections(digestLayers("要你決定：要不要補 commit？\n要你決定：要不要改文件？")).map((l) => l.replace(/ {2}$/, ""));
  assert.deepEqual(none, [ASK_LABEL, "要不要補 commit？", "要不要改文件？", "", ADVICE_LABEL, NO_ADVICE]);
  assert.equal(decideSections(digestLayers("在做什麼：x\n下一步：y")), null, "沒有要你決定層就改印原文");
});

function summaryFile(home, handle, text, since) {
  const dir = path.join(home, "summaries");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${encodeURIComponent(handle)}.json`), JSON.stringify({ text, at: since + 1000, replyAt: since }));
}

test("輪到你的題印進對話：標題一般字級、下面只有 `問題` 與 `建議` 兩段，不附原文；解析不出就照舊印原文加摘要", () => {
  consoleHome();
  const w = world({ text: TWO });
  const out = focusReport(w.row, w.session.status, w.session).map((l) => l.replace(/ {2}$/, ""));
  assert.equal(out[0], `💬 ${w.row.label} 等你回應`);
  assert.equal(out[1], "");
  assert.equal(out[2], ASK_LABEL);
  assert.ok(out.includes(ADVICE_LABEL));
  assert.ok(!out.some((l) => l.startsWith(">") || l.includes("先說一下目前情況") || l.includes("下一步")), "不印原文");
  const bad = world({ text: TWO.replace("- **c.** 先暫停\n", "").replace("- **b.** 全部用前端假資料做\n", "") });
  const raw = focusReport(bad.row, bad.session.status, bad.session);
  assert.match(raw[0], /^### 💬 /);
  assert.ok(raw.some((l) => l.startsWith("> ")), "改印原文");
  const home = consoleHome();
  const one = world({ text: TOPIC, since: NOW - 10_000 });
  assert.match(focusReport(one.row, one.session.status, one.session)[0], /^### /, "摘要還沒好就印原文");
  summaryFile(home, one.session.handle, "要你決定：欄位標題要用哪個字？\n建議：b，和畫面一致", NOW - 10_000);
  const single = focusReport(one.row, one.session.status, one.session).map((l) => l.replace(/ {2}$/, ""));
  assert.deepEqual(single, [`💬 ${one.row.label} 等你回應`, "", ASK_LABEL, "欄位標題要用哪個字？", "", ADVICE_LABEL, "b，和畫面一致"]);
});

test("原文有引用框或程式碼區塊時照舊印原文加摘要：題目可能就是在問那段草稿或輸出", () => {
  const home = consoleHome();
  const draft = "第 2 輪的留言還沒回，下面是草稿。\n\n> 確認不是刻意的，已修正（7e32ae72f）。\n\n要我把這段草稿照原文回覆在 Angus 留言底下嗎？";
  const quoted = world({ text: draft, since: NOW - 10_000 });
  summaryFile(home, quoted.session.handle, "要你決定：要不要把草稿照原文回覆在 Angus 留言底下？", NOW - 10_000);
  const out = focusReport(quoted.row, quoted.session.status, quoted.session);
  assert.match(out[0], /^### 💬 /);
  assert.ok(out.some((l) => l.includes("確認不是刻意的，已修正（7e32ae72f）。")), "草稿照印");
  assert.ok(!out.includes(ASK_LABEL), "不印精簡兩段");
  const fenced = world({ text: `修改前：\n\n\`\`\`\nexit=1\n\`\`\`\n\n${TWO}`, since: NOW - 10_000 });
  const two = focusReport(fenced.row, fenced.session.status, fenced.session);
  assert.match(two[0], /^### 💬 /, "兩題以上也一樣");
  assert.ok(two.some((l) => l.includes("exit=1")));
});

test("摘要把「沒有建議」寫成建議時，建議欄印「子 session 沒給建議」", () => {
  for (const said of ["沒有，回覆未提供建議。", "無（回覆未給建議）。你可回「同意」", "回覆沒有給建議。"]) {
    const lines = decideSections(digestLayers(`要你決定：要不要更新 Linear？建議：${said}`)).map((l) => l.replace(/ {2}$/, ""));
    assert.deepEqual(lines, [ASK_LABEL, "要不要更新 Linear？", "", ADVICE_LABEL, NO_ADVICE], said);
  }
  const real = decideSections(digestLayers("要你決定：要不要合併？建議：先查 CI 有沒有跑完，再決定要不要合併。")).map((l) => l.replace(/ {2}$/, ""));
  assert.equal(real.at(-1), "先查 CI 有沒有跑完，再決定要不要合併。", "提到「沒有」的真建議照印");
});

test("真實紀錄回放（SARA-8600）：自由提問停下後第一次輪詢就上橫條，不等在等 SARA-8907 的那 60 秒", { skip: !fs.existsSync(path.join(REAL, "sara-8600-free-predictions.jsonl")) && "本機沒有真實紀錄（test/fixtures/real-stops 不進版控）" }, () => {
  const records = fs.readFileSync(path.join(REAL, "sara-8600-free-predictions.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const starts = records.filter((r) => r.event === "start");
  assert.deepEqual(starts.map((r) => r.id), ["pmxmo1m2x3q", "pmxmo1srjqe"]);
  for (const start of starts) {
    const since = Date.parse(start.at);
    const w = world({ text: start.question, since });
    assert.equal(w.session.status.kind, "waiting", start.id);
    const home = advisor({ target: w.dir, question: "", done: false });
    fs.writeFileSync(path.join(home, "free-predictions.jsonl"), records.map((r) => JSON.stringify({ ...r, path: w.dir })).join("\n") + "\n");
    const before = hashes(home);
    consoleHome();
    const firstPoll = since + 4_000;
    const waited = { paneKey: "w11:p3M", handle: "w11:p3M", tag: "SARA-8907", until: since + 50_000 };
    fs.writeFileSync(path.join(process.env.WORKTREE_CONSOLE_HOME, "focus.json"), JSON.stringify({ ...emptyFocus(), wait: waited }));
    const view = syncFocus(w.rows, { now: firstPoll });
    assert.equal(view.current?.item.session, w.session, `${start.id} 第一次輪詢就上橫條`);
    assert.equal(view.wait, null);
    assert.deepEqual(hashes(home), before);
  }
});

test("真實紀錄回放（兩題以上的停下）：每份不是通過逐字與點數核對，就是改印原文", { skip: !fs.existsSync(REAL) && "本機沒有真實紀錄（test/fixtures/real-stops 不進版控）" }, (t) => {
  const files = fs.readdirSync(REAL).filter((f) => f.endsWith(".md")).sort();
  assert.ok(files.length >= 100, `只有 ${files.length} 份`);
  const raw = {};
  let printed = 0;
  for (const f of files) {
    const text = fs.readFileSync(path.join(REAL, f), "utf8");
    assert.ok(headingCount(text) >= 2, f);
    const p = parseTopics(text);
    if (!p.topics) {
      assert.ok(p.why, f);
      const kind = p.why.replace(/第 \d+ 題|待決定 \d+/, "某題").replace(/建議的 \S+ 不在/, "建議的代號不在");
      (raw[kind] ??= []).push(f);
      continue;
    }
    const lines = topicSections(p);
    assert.deepEqual(unquoted(lines, text), [], `${f} 有字不在原文`);
    const heads = lines.filter((l) => /^(?:第 \d+ 題：|待決定 \d+：|整張單 {0,2}$)/.test(l)).length;
    assert.equal(heads, headingCount(text), `${f} 題數`);
    for (const topic of p.topics) {
      assert.ok(topic.options.length >= 2, `${f} ${topic.label}`);
      assert.ok(topic.options.some((o) => o.code === topic.pick), `${f} ${topic.label}`);
    }
    printed++;
  }
  const fallback = Object.values(raw).reduce((n, l) => n + l.length, 0);
  assert.equal(printed + fallback, files.length);
  t.diagnostic(`共 ${files.length} 份：印成兩段 ${printed} 份，改印原文 ${fallback} 份`);
  for (const [why, list] of Object.entries(raw)) t.diagnostic(`改印原文 ${list.length} 份：${why}`);
});
