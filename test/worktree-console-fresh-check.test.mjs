import "./fixtures/isolate-env.mjs";
import test, { after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const { adviceItems, freshCheck, freshMinutes, freshSessionStart, statusClaims } = await import("../hooks/fresh-check.mjs");

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fresh-")));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const T0 = Date.parse("2026-12-30T06:00:00Z");
const at = (min) => new Date(T0 + min * 60_000).toISOString();

function newHome(config = null) {
  const home = fs.mkdtempSync(path.join(tmp, "home-"));
  fs.writeFileSync(path.join(home, "consoles.json"), JSON.stringify(["console-pane"]));
  if (config) fs.writeFileSync(path.join(home, "config.json"), JSON.stringify(config));
  return home;
}

let id = 0;
const user = (min, text, uuid = `u${++id}`) => ({ type: "user", uuid, timestamp: at(min), message: { content: text } });
const says = (min, text) => ({ type: "assistant", timestamp: at(min), message: { content: [{ type: "text", text }] } });
const tool = (min, name, input, output, extra = {}) => {
  const use = `t${++id}`;
  return [
    { type: "assistant", timestamp: at(min), message: { content: [{ type: "tool_use", id: use, name, input }] } },
    { type: "user", timestamp: at(min), message: { content: [{ type: "tool_result", tool_use_id: use, content: output, ...extra }] } },
  ];
};
const bash = (min, command, output, extra) => tool(min, "Bash", { command }, output, extra);
const detail = (min, tag, status) => bash(min, `node "/p/scripts/console.mjs" detail --repo /r ${tag}`, `[${tag}] 詳情\n狀態：${status}`);
const check = (entries, { home = newHome(), handle = "console-pane", now = T0 + 60 * 60_000, ...input } = {}) =>
  freshCheck({ session_id: "s1", ...input }, { entries: () => entries.flat(), home, handle, now });

test("重查：(a) 交棒說明寫還沒合併，新 session 沒查 MR 就照講會被擋；查過 MR 才放行", () => {
  const note = tool(0, "Read", { file_path: "/h/.config/claude-handoff/notes/old.md" }, "1\t8600 的 MR !161 還沒合併");
  const claim = "8600 的 MR !161 還沒合併，等你決定。";
  const reason = check([user(0, "接手交棒"), note, says(1, claim)]);
  assert.match(reason, /這個 session 還沒查過/);
  assert.match(reason, /gh、glab 或 tea/);
  assert.ok(check([user(0, "接手交棒"), note, bash(1, "cat /h/.config/claude-handoff/notes/old.md", "8600 的 MR !161 還沒合併"), says(1, "8600 的 MR !161 還沒合併")]), "用 cat 讀交棒說明再照抄也不算");
  const looked = bash(1, "glab mr view 161 -F json", '{"iid":161,"state":"merged"}');
  assert.equal(check([user(0, "接手交棒"), note, detail(1, "8600", "⏸ 回覆完畢"), looked, says(2, "8600 的 MR !161 已合併。")]), null);
  assert.ok(check([user(0, "接手交棒"), note, detail(1, "8600", "⏸ 回覆完畢"), says(2, "8600 已合併。")]), "只看 session 不算查過 MR");
});

test("重查：(b) 40 分鐘前的 detail 說在等 CI，再講一次要重查；重查後放行", () => {
  const before = [user(0, "8600 詳情"), detail(0, "8600", "🔄 執行中"), says(1, "8600 在等 CI。")];
  assert.equal(check(before), null);
  const later = [...before, user(40, "現在呢")];
  const reason = check([...later, says(41, "8600 還在等 CI。")]);
  assert.match(reason, /上次查證 \d\d:\d\d，來源「node .*已過期/);
  assert.match(reason, /console\.mjs detail/);
  assert.ok(check([...later, bash(41, "gh pr checks 78 # 8600", "pending"), says(41, "8600 還在等 CI。")]), "只查 CI 看不出卡在權限提示");
  assert.equal(check([...later, detail(41, "8600", "🔐 等待授權"), says(41, "8600 卡在權限提示。")]), null);
});

test("重查：(c) 三個沒查過的文案建議會被擋；逐項附讀過的出處或標沒查證才放行", () => {
  const list = (...tails) => ["三個文案建議：", ...["匯入改成上傳", "失敗改成未完成", "拿掉驚嘆號"].map((t, i) => `${i + 1}. ${t}${tails[i] ?? ""}`)].join("\n");
  const read = tool(1, "Read", { file_path: "/r/src/locales/zh.json" }, '"import": "匯入"');
  const reason = check([user(0, "看文案"), says(1, list())]);
  assert.match(reason, /匯入改成上傳[\s\S]*失敗改成未完成[\s\S]*拿掉驚嘆號/);
  const src = "（出處：src/locales/zh.json:1）";
  assert.ok(check([user(0, "看文案"), says(1, list(src, src, src))]), "寫了出處但沒讀過那個檔案");
  assert.match(check([user(0, "看文案"), read, says(2, list(src, src))]), /拿掉驚嘆號/);
  assert.equal(check([user(0, "看文案"), read, says(2, list(src, src, "（沒查證）"))]), null);
});

test("重查：過期時間讀 config.json 的 statusFreshMinutes，沒設或設錯用 10 分鐘", () => {
  for (const [config, minutes] of [[null, 10], [{ statusFreshMinutes: 30 }, 30], [{ statusFreshMinutes: 0 }, 10], [{ statusFreshMinutes: "x" }, 10]]) assert.equal(freshMinutes(newHome(config)), minutes);
  const turns = (gap) => [user(0, "詳情"), detail(0, "8600", "🔄 執行中"), says(0, "看完了"), user(gap, "現在呢"), says(gap, "8600 還在跑。")];
  assert.equal(check(turns(10)), null);
  assert.ok(check(turns(11)));
  assert.equal(check(turns(29), { home: newHome({ statusFreshMinutes: 30 }) }), null);
});

test("重查：接續舊對話後，之前的查證作廢；壓縮不算換 session", () => {
  const entries = [user(0, "詳情"), detail(0, "8600", "🔄 執行中"), says(0, "看完了"), user(3, "現在呢"), says(3, "8600 還在跑。")];
  for (const [source, blocked] of [["resume", true], ["compact", false]]) {
    const home = newHome();
    freshSessionStart({ session_id: "s1", source }, { home, now: T0 + 2 * 60_000 });
    assert.equal(!!check(entries, { home }), blocked, source);
  }
});

test("重查：同一輪只擋一次，下一輪重新算；子 session 不擋", () => {
  const home = newHome();
  const first = [user(0, "狀況", "a"), says(1, "8600 還在跑。")];
  assert.ok(check(first, { home }));
  const again = [...first, { type: "user", isMeta: true, uuid: "m", timestamp: at(1), message: { content: "Stop hook feedback" } }, says(2, "8600 執行中。")];
  assert.equal(check(again, { home, stop_hook_active: true }), null);
  assert.ok(check([...again, user(3, "再看一次", "b"), says(3, "8600 還在跑。")], { home }));
  assert.equal(check(first, { handle: "child-pane" }), null);
});

test("重查：原樣貼的 watcher 回報、引用與子 session 原文不算；layout 的 --ok 建議算", () => {
  const line = "✅ `8600` 已完成：文件寫好了";
  const notice = "<task-notification><output-file>/x/tasks/b1.output</output-file></task-notification>";
  assert.equal(check([user(0, notice), tool(0, "Read", { file_path: "/x/tasks/b1.output" }, `     1\t${line}`), says(1, line)]), null);
  assert.equal(check([user(0, "狀況"), says(1, "> 8600 還在等 CI\n\n它說「8600 已合併」。\n```\n8600 執行中\n```")]), null);
  const layout = (ok) => {
    const out = `### 📌 8600 要你決定\n\n\`照建議就行\`\n\n${ok}\n\n\`[8600]\` 建議：a，比較省\n\n照這樣回嗎？`;
    return [user(0, "狀況"), bash(0, "node /p/console.mjs layout --repo /r 8600", out), says(1, out)];
  };
  assert.match(check(layout("1：選 a，欄位沿用舊名")), /欄位沿用舊名/);
  assert.equal(check(layout("1：選 a，欄位沿用舊名（沒查證）")), null);
});

test("重查：失敗的指令不算查證；一則提到兩張票，兩張都要查過", () => {
  assert.ok(check([user(0, "狀況"), bash(0, "node /p/console.mjs detail 8600", "8600 exit 1", { is_error: true }), says(1, "8600 還在跑。")]));
  const both = "8600 和 SARA-9113 都在等你。";
  assert.ok(check([user(0, "狀況"), detail(0, "8600", "⏸"), says(1, both)]));
  assert.equal(check([user(0, "狀況"), detail(0, "8600", "⏸"), detail(0, "9113", "⏸"), says(1, both)]), null);
});

test("重查：問句、條件句、照建議與單純動作不當成狀態或建議", () => {
  for (const t of ["8600 已合併了嗎？", "8600 合併完成後再關。", "等 8600 的 CI 跑完再合併。", "[8600] 已送出", "8600 的欄位有 3 個。"]) assert.deepEqual(statusClaims(t), [], t);
  assert.deepEqual(statusClaims("修正已完成，!3131 等合併。").map((c) => c.refs), [["!3131"]]);
  for (const t of ["已照建議送出 8600 的回答。", "子 session 建議選 a，因為比較省。", "| 順序 | 事情 | 我的建議 |\n| --- | --- | --- |"]) assert.deepEqual(adviceItems(t), [], t);
  assert.equal(adviceItems("我建議先合併 !7 再處理 !8。\n\n出處：glab mr view 7").length, 1);
});

test("重查：狀態檔壞掉或讀對話出錯時放行", () => {
  const home = newHome();
  fs.writeFileSync(path.join(home, "fresh-check.json"), "{壞掉");
  assert.equal(check([user(0, "狀況"), says(1, "8600 還在跑。")], { home }), null);
  const broken = () => { throw new Error("讀不到"); };
  assert.equal(freshCheck({ session_id: "s1" }, { entries: broken, home: newHome(), handle: "console-pane" }), null);
});

test("重查：接在真正的 SessionStart 與 Stop hook 裡", () => {
  const home = newHome();
  const transcript = path.join(home, "t.jsonl");
  const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();
  const entries = [user(0, "詳情"), detail(0, "8600", "🔄 執行中"), says(0, "8600 還在跑。")].flat().map((e) => ({ ...e, timestamp: ago(2) }));
  fs.writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join("\n"));
  const run = (file, command, input) => {
    const res = spawnSync(process.execPath, [path.join(root, "hooks", file), command], {
      input: JSON.stringify({ session_id: "s1", cwd: tmp, transcript_path: transcript, ...input }),
      encoding: "utf8",
      env: { ...process.env, WORKTREE_CONSOLE_HOME: home, WORKTREE_CONSOLE_LOG_DIR: path.join(home, "log"), AUTO_HANDOFF_HOME: path.join(home, "handoff"), HERDR_ENV: "1", HERDR_PANE_ID: "console-pane" },
    });
    assert.equal(res.status, 0, res.stderr);
    return res.stdout;
  };
  const stop = () => run("auto-handoff.mjs", "stop", { last_assistant_message: "8600 還在跑。" });
  assert.equal(stop(), "", "剛查過");
  run("console-log.mjs", "session-start", { source: "resume" });
  const out = JSON.parse(stop());
  assert.equal(out.decision, "block");
  assert.match(out.reason, /8600 還在跑[\s\S]*還沒查過/);
  assert.equal(stop(), "", "同一輪第二次放行");
});
