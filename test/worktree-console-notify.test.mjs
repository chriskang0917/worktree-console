import "./fixtures/isolate-env.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claudeProjectDir } from "../skills/worktree-console/scripts/lib.mjs";

// NOTIFY_ROOT runs the same tests against another checkout's scripts, e.g. the code before this change.
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = process.env.NOTIFY_ROOT ? path.resolve(process.env.NOTIFY_ROOT) : repo;
const scripts = path.join(root, "skills", "worktree-console", "scripts");
const fakeHerdr = path.join(repo, "test", "fixtures", "worktree-console", "fake-herdr.mjs");
const replay = path.join(repo, "test", "fixtures", "worktree-console", "notify-audit");
const gitEnv = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ORCA_|HERDR_|AUTO_HANDOFF_|CLAUDE_CODE_SESSION_ID|WATCH_)/.test(k)));

let tmp;
let seq = 300;
const app = () => path.join(tmp, "app");

function sh(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...gitEnv } });
  assert.equal(res.status, 0, `git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout.trim();
}

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-notify-")));
  sh(tmp, "init", "--bare", "-b", "main", "remote.git");
  sh(tmp, "clone", "-q", "remote.git", "app");
  fs.writeFileSync(path.join(app(), "README.md"), "hi\n");
  sh(app(), "add", ".");
  sh(app(), "commit", "-qm", "init");
  sh(app(), "push", "-q", "origin", "main");
  for (const b of ["feat/proj-1-a", "feat/proj-2-b"]) sh(app(), "branch", b);
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// A worktree on feat/proj-<n>-<name>: with a commit of its own, merged into origin/main by another clone, dirty.
function worktree(name, { commit = false, merged = false, dirty = false } = {}) {
  const n = ++seq;
  const dir = path.join(tmp, "wt", `proj-${n}-${name}`);
  const branch = `feat/proj-${n}-${name}`;
  sh(app(), "worktree", "add", "-q", "-b", branch, dir, "main");
  if (commit || merged) {
    fs.writeFileSync(path.join(dir, `${name}.txt`), `${name}\n`);
    sh(dir, "add", ".");
    sh(dir, "commit", "-qm", name);
  }
  if (merged) mergeOnRemote(branch, dir);
  if (dirty) fs.writeFileSync(path.join(dir, "dirty.txt"), "x\n");
  return { dir, branch, tag: `PROJ-${n}` };
}

// Merges the branch on the remote from a clone of its own, so the worktree only sees it after a fetch.
function mergeOnRemote(branch, dir) {
  sh(dir, "push", "-q", "origin", branch);
  const other = fs.mkdtempSync(path.join(tmp, "merge-"));
  sh(other, "clone", "-q", path.join(tmp, "remote.git"), "c");
  const c = path.join(other, "c");
  sh(c, "merge", "-q", "--squash", `origin/${branch}`);
  sh(c, "commit", "-qm", `squash ${branch}`);
  sh(c, "push", "-q", "origin", "main");
}

// Ten minutes ago: well inside the 50 minutes before the watcher keeps a stopped session alive.
const T0 = Math.floor((Date.now() - 10 * 60_000) / 1000) * 1000;
const ts = (n) => new Date(T0 + n * 1000).toISOString();
const user = (text, n = 0) => ({ type: "user", timestamp: ts(n), message: { role: "user", content: text } });
const said = (text, n = 1) => ({ type: "assistant", timestamp: ts(n), message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } });
const call = (id, name, input, n = 1) => ({ type: "assistant", timestamp: ts(n), message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] } });
const MENU = [{ question: "要用哪個色？", header: "顏色", options: [{ label: "紅 (Recommended)", description: "暖" }, { label: "藍", description: "冷" }], multiSelect: false }];
const CHAT = ["⏺ 好的", "", "─".repeat(40), "❯ ", "─".repeat(40), "  ? for shortcuts"];
const PROMPT_SCREEN = ["⏺ Bash(mkdir x)", "────────────────────────────", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel · Tab to amend"];

// A herdr world: the console in w1:p1, then one claude pane per agent ({ cwd, entries, status, screen }).
function world(agents, { mods = false } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, "fake-"));
  const home = path.join(dir, "home");
  const projects = path.join(dir, "projects");
  fs.mkdirSync(home, { recursive: true });
  const panes = [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd: app(), foreground_cwd: app() }];
  const list = [];
  agents.forEach((a, i) => {
    const pane = `w1:p${i + 2}`;
    const session = `s${i}`;
    panes.push({ pane_id: pane, tab_id: `w1:t${i + 2}`, workspace_id: "w1", cwd: a.cwd, foreground_cwd: a.cwd, agent: "claude", agent_status: a.status ?? "done" });
    list.push({ agent: "claude", name: `a${i}`, pane_id: pane, cwd: a.cwd, agent_status: a.status ?? "done", agent_session: { kind: "id", value: session } });
    if (a.entries) writeTranscript(projects, a.cwd, session, a.entries);
    if (a.screen) fs.writeFileSync(path.join(dir, `screen-${pane.replace(/:/g, "_")}.txt`), a.screen.join("\n") + "\n");
  });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ panes, agents: list, workspaces: [{ workspace_id: "w1", label: "app" }] }));
  fs.mkdirSync(path.join(dir, "config", "herdr"), { recursive: true });
  fs.writeFileSync(path.join(dir, "config", "herdr", "config.toml"), `[worktrees]\ndirectory = "${path.join(dir, "worktrees")}"\n`);
  fs.writeFileSync(path.join(home, "consoles.json"), JSON.stringify(["w1:p1"]));
  if (mods) setMods(home, true);
  const base = {
    ...clean(),
    HERDR_ENV: "1",
    HERDR_PANE_ID: "w1:p1",
    HERDR_WORKSPACE_ID: "w1",
    HERDR_BIN: fakeHerdr,
    FAKE_HERDR_DIR: dir,
    CLAUDE_PROJECTS_DIR: projects,
    WORKTREE_CONSOLE_HOME: home,
    WORKTREE_CONSOLE_LOG_DIR: path.join(dir, "log"),
    XDG_CONFIG_HOME: path.join(dir, "config"),
    ANSWER_KEY_DELAY_MS: "0",
    SECURITY_BIN: "/usr/bin/false",
    AWAIT_INTERVAL_MS: "20",
    SEND_CHECK_MS: "0",
    SEND_CHECK_TRIES: "1",
    HERDR_GRACE_MS: "0",
  };
  const run = (args, extra = {}) => {
    const res = spawnSync(process.execPath, [path.join(scripts, "console.mjs"), ...args], { encoding: "utf8", env: { ...base, ...extra } });
    return { code: res.status, out: res.stdout.trim(), err: res.stderr };
  };
  const watch = (args = [], extra = {}) => {
    const res = spawnSync(process.execPath, [path.join(scripts, "watch.mjs"), ...args], {
      encoding: "utf8",
      env: { ...base, WATCH_INTERVAL_MS: "10", WATCH_TIMEOUT_MS: "0", WATCH_PGREP_PATTERN: `no-such-watcher-${process.pid}`, ...extra },
    });
    const lines = res.stdout.trim().split("\n");
    return { code: res.status, out: res.stdout.trim(), err: res.stderr, lines, body: lines.filter((l) => !l.startsWith("baseline:")), baseline: (lines.find((l) => l.startsWith("baseline:")) ?? "").slice(10) };
  };
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
  const setState = (s) => fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(s));
  const transcript = (i, entries) => writeTranscript(projects, agents[i].cwd, `s${i}`, entries);
  const json = (name) => JSON.parse(fs.readFileSync(path.join(home, name), "utf8"));
  return { dir, home, base, run, watch, state, setState, transcript, json };
}

function setMods(home, on) {
  fs.writeFileSync(path.join(home, "focus.json"), JSON.stringify({ modsAt: on ? Date.now() : 0, current: null, reported: [], answered: [], replied: [], back: {}, bumped: {}, seen: {}, titles: {}, firsts: {} }));
}

function writeTranscript(projects, cwd, session, entries) {
  const prev = process.env.CLAUDE_PROJECTS_DIR;
  process.env.CLAUDE_PROJECTS_DIR = projects;
  const file = path.join(claudeProjectDir(cwd), `${session}.jsonl`);
  if (prev === undefined) delete process.env.CLAUDE_PROJECTS_DIR;
  else process.env.CLAUDE_PROJECTS_DIR = prev;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
}

const DONE = (lead, n = 3) => [user("做事", 0), said(`${lead}\n\n已完成`, n)];
const noise = /待回覆|^\| |待取暱稱|^### /m;

test("重現：專注模式下做完的 session 叫醒中控台並印一行，`console.mjs focus` 不再帶 advisor 建議", () => {
  const a = worktree("repro");
  const w = world([{ cwd: a.dir, entries: DONE("登入頁改好了，測試都過。") }], { mods: true });
  const res = w.watch();
  assert.deepEqual(res.body, [`✅ \`${a.tag}\` 已完成：登入頁改好了，測試都過。`], res.out);
  const band = JSON.parse(w.run(["focus"]).out);
  assert.ok(band.sessions.length > 0);
  for (const s of band.sessions) assert.equal("advice" in s, false, `${s.tag} 還帶 advice`);
});

test("專注模式：同一輪兩個做完的各一行；不印看板、待回覆、回報全文與待取暱稱；在等你、封存的不印；沒寫結尾行但不在等你的也印", () => {
  const a = worktree("two-a");
  const b = worktree("two-b");
  const c = worktree("two-c");
  const d = worktree("two-d");
  const e = worktree("two-e");
  const w = world(
    [
      { cwd: a.dir, entries: DONE("第一件做完。\n第二行不印") },
      { cwd: b.dir, entries: [user("做事"), said("README 補好了。", 2)] },
      { cwd: c.dir, entries: [user("做事"), said("改好了。\n\n等你：要不要 push", 2)] },
      { cwd: d.dir, entries: DONE("封存的這個") },
      { cwd: e.dir, entries: [user("做事"), said(`${"很長的一句話".repeat(20)}\n\n已完成`, 2)] },
    ],
    { mods: true },
  );
  assert.equal(w.run(["archive", "--repo", app(), d.tag]).code, 0);
  const res = w.watch();
  assert.deepEqual(res.body.slice(0, 2), [`✅ \`${a.tag}\` 已完成：第一件做完。`, `✅ \`${b.tag}\` 已完成：README 補好了。`]);
  assert.equal(res.body.length, 3, res.out);
  assert.match(res.body[2], new RegExp(`^✅ \`${e.tag}\` 已完成：很長的一句話.*…$`));
  assert.ok(Array.from(res.body[2].split("：")[1]).length <= 30, "60 欄內截短");
  assert.doesNotMatch(res.out, noise);
  const band = JSON.parse(w.run(["focus"]).out);
  const queued = [band.current, ...band.queue.map((q) => q.key)].filter(Boolean);
  for (const t of [a, b, c]) assert.ok(queued.some((k) => band.sessions.find((s) => s.key === k)?.tag === t.tag), `${t.tag} 照舊在橫條排隊`);
});

test("已通知紀錄：同一次停下只印一次（帶 baseline、不帶 baseline、--takeover 重掛都不重印）；停下時間不同就是新停下", () => {
  const a = worktree("once");
  const w = world([{ cwd: a.dir, entries: DONE("做完一次。", 3) }], { mods: true });
  const first = w.watch();
  assert.deepEqual(first.body, [`✅ \`${a.tag}\` 已完成：做完一次。`]);
  for (const args of [["--baseline", first.baseline], [], ["--takeover"], ["--baseline", first.baseline]]) {
    const again = w.watch(args);
    assert.deepEqual(again.body, ["[watch] timeout"], `${args.join(" ")}: ${again.out}`);
  }
  assert.ok(fs.existsSync(path.join(w.home, "notified.json")));
  assert.equal(fs.existsSync(path.join(w.home, "intents.json")), false, "已通知紀錄不和意圖同檔");
  w.transcript(0, [...DONE("做完一次。", 3), user("再做", 4), said("第二次也做完。\n\n已完成", 5)]);
  assert.deepEqual(w.watch(["--baseline", first.baseline]).body, [`✅ \`${a.tag}\` 已完成：第二次也做完。`]);
});

test("專注模式：在等你的停下（💬、選單、🔐、⏸ 等你：）照舊不叫醒、照舊進橫條排隊；定稿完成照舊叫醒並印回報", () => {
  const [q, m, p, x] = ["ask", "menu", "perm", "wait"].map((n) => worktree(n));
  const w = world(
    [
      { cwd: q.dir, entries: [user("做事"), said("改好了，要 push 嗎？", 2)] },
      { cwd: m.dir, status: "blocked", entries: [user("挑色"), call("t1", "AskUserQuestion", { questions: MENU })] },
      { cwd: p.dir, status: "blocked", entries: [user("建資料夾"), call("t2", "Bash", { command: "mkdir -p /tmp/x" })], screen: PROMPT_SCREEN },
      { cwd: x.dir, entries: [user("做事"), said("改好了。\n\n等你：要不要 push", 2)] },
    ],
    { mods: true },
  );
  const res = w.watch();
  assert.deepEqual(res.body, ["[watch] timeout"], res.out);
  const band = JSON.parse(w.run(["focus"]).out);
  const queued = [band.current, ...band.queue.map((k) => k.key)].map((k) => band.sessions.find((s) => s.key === k)?.tag);
  for (const t of [q, m, p, x]) assert.ok(queued.includes(t.tag), `${t.tag} 在排隊：${queued}`);

  const f = worktree("final");
  const fw = world([{ cwd: f.dir, entries: [user("訪談"), said("定稿完成：目標檔寫好了。\n\n要動工嗎？", 2)] }], { mods: true });
  const fin = fw.watch();
  assert.match(fin.out, new RegExp(`${f.tag}[\\s\\S]*定稿完成：目標檔寫好了`));
  assert.doesNotMatch(fin.out, /你說過開工/);
});

test("沒有 mods 時：做完的 session 照舊印完整回報，沒有新的一行", () => {
  const a = worktree("nomods");
  const w = world([{ cwd: a.dir, status: "working", entries: [user("做事")] }]);
  const first = w.watch();
  const s = w.state();
  s.agents[0].agent_status = "done";
  s.panes[1].agent_status = "done";
  w.setState(s);
  w.transcript(0, DONE("登入頁改好了。"));
  const res = w.watch(["--baseline", first.baseline]);
  assert.deepEqual(res.body, [
    `### ⏸ ${a.tag} 回覆完畢`,
    "",
    "> 登入頁改好了。",
    ">",
    "> 已完成",
    "",
    "---",
    "",
    "**app**",
    "",
    "| 狀態 | 票號 | 摘要 | 階段 | 最後動態 |",
    "| --- | --- | --- | --- | --- |",
    `| ⏸ 回覆完畢 | ${a.tag} | nomods | 未開工 | 已完成 |`,
    "",
    "### 📋 待回覆",
    "",
    "| 狀態 | 代號 | 問題 | 選項 | 建議 |",
    "| --- | --- | --- | --- | --- |",
    `| ⏸ 回覆完畢 | ${a.tag} | 已完成 | — | — |`,
  ], res.out);
  assert.doesNotMatch(res.out, /已完成：|照你說的|先不關/);
});

test("intent：close、start 分開記（時間與 branch），clear 兩種都清、clear close／clear start 只清一種；找不到或對到多個 worktree 時 exit 1 不寫", () => {
  const a = worktree("intent");
  const w = world([{ cwd: a.dir, status: "working", entries: [user("做事")] }]);
  assert.deepEqual([w.run(["intent", a.tag, "close"]).out], [`[${a.tag}] 記下：做完並合併後關閉`]);
  assert.equal(w.run(["intent", a.tag, "start"]).code, 0);
  let rec = w.json("intents.json")[a.dir];
  assert.deepEqual([rec.close.branch, rec.start.branch, typeof rec.close.at, typeof rec.start.at], [a.branch, a.branch, "number", "number"]);
  assert.equal(w.run(["intent", a.tag, "clear", "close"]).out, `[${a.tag}] 已取消：做完並合併後關閉`);
  rec = w.json("intents.json")[a.dir];
  assert.deepEqual(Object.keys(rec), ["start"]);
  w.run(["intent", a.tag, "close"]);
  w.run(["intent", a.tag, "clear", "start"]);
  assert.deepEqual(Object.keys(w.json("intents.json")[a.dir]), ["close"]);
  w.run(["intent", a.tag, "start"]);
  w.run(["intent", a.tag, "clear"]);
  assert.equal(a.dir in w.json("intents.json"), false);
  const before = fs.readFileSync(path.join(w.home, "intents.json"), "utf8");
  const none = w.run(["intent", "PROJ-999", "close"]);
  assert.deepEqual([none.code, none.out], [1, "[PROJ-999] 找不到對應的 worktree"]);
  assert.equal(w.run(["intent", a.tag, "bogus"]).code, 1);
  assert.equal(fs.readFileSync(path.join(w.home, "intents.json"), "utf8"), before);
});

test("intent：兩個 session 同一個 worktree 時代號對到多個但 path 相同，當成唯一；不同 worktree 的多個 exit 1", () => {
  const a = worktree("pair");
  const w = world([
    { cwd: a.dir, status: "working", entries: [user("一")] },
    { cwd: a.dir, status: "working", entries: [user("二")] },
  ]);
  assert.equal(w.run(["intent", a.tag, "close"]).code, 0);
  assert.ok(w.json("intents.json")[a.dir].close);
  const b = worktree("x1");
  const c = worktree("x2");
  const many = world([
    { cwd: b.dir, status: "working", entries: [user("一")] },
    { cwd: c.dir, status: "working", entries: [user("二")] },
  ]);
  const res = many.run(["intent", "proj", "close"]);
  assert.equal(res.code, 1, res.out);
  assert.equal(fs.existsSync(path.join(many.home, "intents.json")), false);
});

test("intent 記下時 session 已停在「已完成」且已合併：當場印「照你說的關閉」，watcher 不再重印", () => {
  const a = worktree("now", { merged: true });
  const w = world([{ cwd: a.dir, entries: DONE("合併好了。") }]);
  const res = w.run(["intent", a.tag, "close"]);
  assert.deepEqual(res.out.split("\n"), [`[${a.tag}] 記下：做完並合併後關閉`, `[${a.tag}] 已完成且已合併：照你說的關閉`]);
  assert.deepEqual(w.watch().body.filter((l) => /照你說的|先不關/.test(l)), []);
  const f = worktree("now-final");
  const fw = world([{ cwd: f.dir, entries: [user("訪談"), said("定稿完成：好了。\n\n要動工嗎？", 2)] }]);
  assert.deepEqual(fw.run(["intent", f.tag, "start"]).out.split("\n"), [`[${f.tag}] 記下：定稿後直接交棒`, `[${f.tag}] 你說過開工：直接交棒`]);
});

// Records the intent while the session still works, then lets it stop with `entries`.
function intendThenStop(w, tag, kind, i, entries) {
  assert.equal(w.run(["intent", tag, kind]).code, 0);
  const s = w.state();
  s.agents[i].agent_status = "done";
  s.panes[i + 1].agent_status = "done";
  w.setState(s);
  w.transcript(i, entries);
}

const closeLines = (res) => res.body.filter((l) => /照你說的關閉|先不關/.test(l));

test("合併並關閉：已合併（要先 fetch 才看得到）、乾淨、同 worktree 沒有別的 session 在跑或在等你，watcher 有沒有 mods 都印「照你說的關閉」", () => {
  for (const mods of [false, true]) {
    const a = worktree(`merged-${mods}`, { merged: true });
    assert.doesNotMatch(sh(a.dir, "log", "--format=%s", "origin/main"), new RegExp(`squash ${a.branch}`), "fetch 之前本機的 origin/main 還沒有這次合併");
    const w = world([{ cwd: a.dir, status: "working", entries: [user("做事")] }], { mods });
    intendThenStop(w, a.tag, "close", 0, DONE("合併好了。"));
    const res = w.watch();
    assert.deepEqual(closeLines(res), [`[${a.tag}] 已完成且已合併：照你說的關閉`], res.out);
    assert.ok(!res.body.some((l) => l.startsWith(`✅ \`${a.tag}\` 已完成：`)), "改印這一行、不另印已完成");
    assert.deepEqual(closeLines(w.watch(["--baseline", res.baseline])), [], "只印一次");
  }
});

test("合併並關閉：還沒合併、有未 commit 改動、同 worktree 還有 session 在跑或在等你，印「先不關」與原因；沒明寫已完成的停下不印", () => {
  const cases = [
    ["unmerged", { commit: true }, [], "還沒合併"],
    ["dirty", { merged: true, dirty: true }, [], "有未 commit 的改動"],
    ["busy", { merged: true }, [{ status: "working", entries: [user("另一件")] }], "同 worktree 還有 session 在跑"],
    ["asks", { merged: true }, [{ entries: [user("另一件"), said("要 push 嗎？", 2)] }], "同 worktree 還有 session 在等你"],
  ];
  for (const [name, opts, others, why] of cases) {
    const a = worktree(name, opts);
    const w = world([{ cwd: a.dir, status: "working", entries: [user("做事")] }, ...others.map((o) => ({ cwd: a.dir, ...o }))]);
    intendThenStop(w, a.tag, "close", 0, DONE("做好了。"));
    const res = w.watch();
    assert.ok(closeLines(res).some((l) => l.endsWith(`已完成但${why}：先不關`)), `${name}: ${res.out}`);
    assert.doesNotMatch(res.out, /照你說的關閉/);
  }
  for (const [name, agent] of [
    ["no-ending", { entries: [user("做事"), said("做好了。", 2)] }],
    ["menu", { status: "blocked", entries: [user("挑色"), call("t1", "AskUserQuestion", { questions: MENU })] }],
    ["wait", { entries: [user("做事"), said("好了。\n\n等你：要不要 push", 2)] }],
  ]) {
    const a = worktree(name, { merged: true });
    const w = world([{ cwd: a.dir, status: "working", entries: [user("做事")] }]);
    w.run(["intent", a.tag, "close"]);
    const s = w.state();
    s.agents[0].agent_status = agent.status ?? "done";
    s.panes[1].agent_status = agent.status ?? "done";
    w.setState(s);
    w.transcript(0, agent.entries);
    assert.deepEqual(closeLines(w.watch()), [], name);
  }
});

test("沒說合併並關閉、或已取消的 session，已合併也不印「照你說的關閉」", () => {
  const a = worktree("no-intent", { merged: true });
  const w = world([{ cwd: a.dir, entries: DONE("合併好了。") }]);
  assert.deepEqual(closeLines(w.watch()), []);
  const b = worktree("cleared", { merged: true });
  const v = world([{ cwd: b.dir, status: "working", entries: [user("做事")] }]);
  v.run(["intent", b.tag, "close"]);
  v.run(["intent", b.tag, "clear", "close"]);
  const s = v.state();
  s.agents[0].agent_status = "done";
  s.panes[1].agent_status = "done";
  v.setState(s);
  v.transcript(0, DONE("合併好了。"));
  assert.deepEqual(closeLines(v.watch()), []);
});

test("先不關之後合併了：同一次停下、意圖還在時，到了重查時間再判一次，變成可關時補印「照你說的關閉」一次", () => {
  const a = worktree("later", { commit: true });
  const w = world([{ cwd: a.dir, status: "working", entries: [user("做事")] }]);
  intendThenStop(w, a.tag, "close", 0, DONE("PR 開好了，設了自動合併。"));
  const first = w.watch([], { WATCH_RECHECK_MS: "600000" });
  assert.deepEqual(closeLines(first), [`[${a.tag}] 已完成但還沒合併：先不關`]);
  mergeOnRemote(a.branch, a.dir);
  assert.deepEqual(closeLines(w.watch(["--baseline", first.baseline], { WATCH_RECHECK_MS: "600000" })), [], "還沒到重查時間");
  const due = w.watch(["--baseline", first.baseline], { WATCH_RECHECK_MS: "0" });
  assert.deepEqual(closeLines(due), [`[${a.tag}] 已完成且已合併：照你說的關閉`]);
  assert.deepEqual(closeLines(w.watch(["--baseline", due.baseline], { WATCH_RECHECK_MS: "0" })), []);
});

test("說過開工：定稿完成的回報下多一行「你說過開工：直接交棒」；沒說過、已取消、回過「先不動工」的不印", () => {
  const FINAL = [user("訪談"), said("定稿完成：目標檔寫好了。\n\n要動工嗎？\n\n- **a.** 全照建議並動工：照單定稿\n- **b.** 全照建議先不動工：同 a\n\n建議：a", 2)];
  for (const mods of [false, true]) {
    const a = worktree(`start-${mods}`);
    const w = world([{ cwd: a.dir, status: "working", entries: [user("訪談")] }], { mods });
    intendThenStop(w, a.tag, "start", 0, FINAL);
    const res = w.watch();
    const at = res.body.indexOf(`[${a.tag}] 你說過開工：直接交棒`);
    assert.ok(at > 0, res.out);
    assert.match(res.body.slice(0, at).join("\n"), /定稿完成：目標檔寫好了/, "在回報下面");
    assert.equal(res.body.filter((l) => l.includes("你說過開工")).length, 1);
  }
  const none = worktree("start-none");
  const n = world([{ cwd: none.dir, entries: FINAL }]);
  assert.doesNotMatch(n.watch().out, /你說過開工/);
  const no = worktree("start-no");
  const w = world([{ cwd: no.dir, status: "working", entries: [user("訪談")] }]);
  intendThenStop(w, no.tag, "start", 0, FINAL);
  w.run(["intent", no.tag, "clear", "start"]);
  assert.doesNotMatch(w.watch().out, /你說過開工/);
});

test("reply／answer 送出的字（字母轉換後）含「先不動工」時清掉該 worktree 的開工意圖，關閉意圖不動", () => {
  const a = worktree("hold-start");
  const FINAL = [user("訪談"), said("定稿完成：目標檔寫好了。\n\n要動工嗎？\n\n- **a.** 全照建議並動工：照單定稿\n- **b.** 全照建議先不動工：同 a\n\n建議：a", 2)];
  const w = world([{ cwd: a.dir, entries: FINAL, screen: CHAT }]);
  w.run(["intent", a.tag, "start"]);
  w.run(["intent", a.tag, "close"]);
  const res = w.run(["reply", "--only", a.tag, "--", "b"]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.deepEqual(Object.keys(w.json("intents.json")[a.dir] ?? {}), ["close"]);
  const b = worktree("hold-text");
  const v = world([{ cwd: b.dir, entries: FINAL, screen: CHAT }]);
  v.run(["intent", b.tag, "start"]);
  assert.equal(v.run(["reply", "--only", b.tag, "--", "先不動工，等我看完"]).code, 0);
  assert.equal(b.dir in v.json("intents.json"), false);
  const m = worktree("hold-menu");
  const u = world([{ cwd: m.dir, status: "blocked", entries: [user("挑"), call("t1", "AskUserQuestion", { questions: [{ question: "動工嗎？", header: "動工", options: [{ label: "全照建議並動工" }, { label: "全照建議先不動工" }], multiSelect: false }] })] }]);
  u.run(["intent", m.tag, "start"]);
  const answered = u.run(["answer", m.tag, "2"], { FAKE_HERDR_UNBLOCK: "1" });
  assert.equal(answered.code, 0, answered.out);
  const kept = u.json("intents.json")[m.dir];
  assert.ok(!kept?.start, "選單選到先不動工也清掉");
});

test("close --intent：沒有意圖、還沒合併或有未 commit 改動時印「未關閉：原因」exit 1 且意圖保留；成立時關閉並清掉兩種意圖", () => {
  const n = worktree("ci-none", { merged: true });
  const nw = world([{ cwd: n.dir, entries: DONE("好了。") }]);
  const none = nw.run(["close", "--path", n.dir, "--intent"]);
  assert.deepEqual([none.code, none.out], [1, `[${n.tag}] 未關閉：沒有記下「合併並關閉」`]);
  assert.ok(fs.existsSync(n.dir));
  for (const [name, opts, why] of [["ci-unmerged", { commit: true }, "還沒合併"], ["ci-dirty", { merged: true, dirty: true }, "有未 commit 的改動"]]) {
    const a = worktree(name, opts);
    const w = world([{ cwd: a.dir, entries: DONE("好了。") }]);
    w.run(["intent", a.tag, "close"]);
    w.run(["intent", a.tag, "start"]);
    const res = w.run(["close", "--path", a.dir, "--intent"]);
    assert.deepEqual([res.code, res.out], [1, `[${a.tag}] 未關閉：${why}`]);
    assert.deepEqual(Object.keys(w.json("intents.json")[a.dir]).sort(), ["close", "start"]);
    assert.ok(fs.existsSync(a.dir));
  }
  const ok = worktree("ci-ok", { merged: true });
  const w = world([{ cwd: ok.dir, entries: DONE("好了。") }]);
  w.run(["intent", ok.tag, "close"]);
  w.run(["intent", ok.tag, "start"]);
  const res = w.run(["close", "--path", ok.dir, "--intent"]);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, new RegExp(`^\\[${ok.tag}\\] 已關閉：worktree 已移除，branch ${ok.branch} 保留`));
  assert.equal(fs.existsSync(ok.dir), false);
  assert.equal(ok.dir in w.json("intents.json"), false);
  assert.equal(sh(app(), "branch", "--list", ok.branch), ok.branch, "branch 不刪");
});

test("交棒成功只清開工意圖、關閉意圖保留；交棒失敗兩種都保留", () => {
  const a = worktree("handoff");
  const FINAL = [user("訪談"), said("定稿完成：好了。\n\n要動工嗎？", 2)];
  const w = world([{ cwd: a.dir, entries: FINAL }]);
  w.run(["intent", a.tag, "start"]);
  w.run(["intent", a.tag, "close"]);
  const file = path.join(w.dir, "goal.txt");
  fs.writeFileSync(file, `/goal 做完 ${a.tag}`);
  const failed = w.run(["handoff", "--path", a.dir, "--from", "w1:p2", "--file", file], { FAKE_HERDR_PASTE: "1" });
  assert.equal(failed.code, 1, failed.out);
  assert.deepEqual(Object.keys(w.json("intents.json")[a.dir]).sort(), ["close", "start"]);
  const res = w.run(["handoff", "--path", a.dir, "--from", "w1:p2", "--file", file]);
  assert.equal(res.code, 0, res.out);
  assert.deepEqual(Object.keys(w.json("intents.json")[a.dir]), ["close"]);
});

test("watcher 每輪清掉 worktree 已不在或換了 branch 的意圖；意圖只套在記下它的 worktree", () => {
  const a = worktree("gone");
  const b = worktree("switch");
  const c = worktree("other", { merged: true });
  const w = world([
    { cwd: a.dir, status: "working", entries: [user("一")] },
    { cwd: b.dir, status: "working", entries: [user("二")] },
    { cwd: c.dir, entries: DONE("合併好了。") },
  ]);
  w.run(["intent", a.tag, "close"]);
  w.run(["intent", b.tag, "close"]);
  sh(app(), "worktree", "remove", "--force", a.dir);
  sh(b.dir, "switch", "-q", "-c", "feat/elsewhere");
  w.watch();
  assert.deepEqual(w.json("intents.json"), {});
  assert.deepEqual(closeLines(w.watch()), [], `${c.tag} 沒有意圖`);
});

test("intents.json、notified.json 壞掉時不當成有意圖、watcher 不崩；fetch 卡住不讓 watcher 停擺", () => {
  const a = worktree("broken", { merged: true });
  const w = world([{ cwd: a.dir, entries: DONE("合併好了。") }], { mods: true });
  fs.writeFileSync(path.join(w.home, "intents.json"), "{not json");
  fs.writeFileSync(path.join(w.home, "notified.json"), "[1,2");
  const res = w.watch();
  assert.equal(res.code, 0, res.err);
  assert.deepEqual(res.body, [`✅ \`${a.tag}\` 已完成：合併好了。`]);
  assert.deepEqual(closeLines(res), []);

  const h = worktree("hang", { merged: true });
  sh(h.dir, "remote", "set-url", "origin", "ssh://example.invalid/never.git");
  const v = world([{ cwd: h.dir, status: "working", entries: [user("做事")] }]);
  intendThenStop(v, h.tag, "close", 0, DONE("合併好了。"));
  const started = Date.now();
  const slow = v.watch([], { GIT_SSH_COMMAND: "sleep 30", WATCH_FETCH_TIMEOUT_MS: "1000" });
  assert.ok(Date.now() - started < 15_000, `花了 ${Date.now() - started}ms`);
  assert.deepEqual(closeLines(slow), [`[${h.tag}] 已完成但還沒合併：先不關`], "fetch 失敗時照本機的 ref 判");
});

test("真實紀錄回放：12-13 audit 04:42 回「已完成」的那次停下，專注模式下判出一行", () => {
  const stop = fs.readFileSync(path.join(replay, "2026-12-13.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.event === "stop" && e.ticket === "audit" && e.question === "已完成");
  const entries = fs.readFileSync(path.join(replay, "audit-session.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(Date.parse(entries.at(-1).timestamp), stop.since, "回放的是 log 記下的那次停下");
  const a = worktree("audit");
  const w = world([{ cwd: a.dir, entries }], { mods: true });
  const res = w.watch();
  assert.equal(res.body.length, 1, res.out);
  assert.match(res.body[0], /^✅ `[^`]+` 已完成：.+/);
  assert.doesNotMatch(res.body[0], /已完成：已完成/);
});

const ASK = (q, n = 3) => [user("做事", 0), said(q, n)];
const focusOf = (w) => JSON.parse(fs.readFileSync(path.join(w.home, "focus.json"), "utf8"));
const stopAgain = (w, i, entries) => {
  const s = w.state();
  s.agents[i].agent_status = "done";
  s.panes[i + 1].agent_status = "done";
  w.setState(s);
  w.transcript(i, entries);
};

// A holds the band; B was working and then stops with a question that only joins the queue.
function queuedWorld(name) {
  const a = worktree(`${name}-a`);
  const b = worktree(`${name}-b`);
  const w = world(
    [
      { cwd: a.dir, entries: [user("做事"), said("確認頁開好了。\n\n等你：在確認頁決定完按「複製並通知 agent」", 2)] },
      { cwd: b.dir, status: "working", entries: [user("查一下誰可以按 production 的按鈕")] },
    ],
    { mods: true },
  );
  const first = w.watch();
  w.run(["focus"]);
  return { a, b, w, first };
}

test("專注模式：排在後面、在等你的題插一行 💬 `<代號>` 等你回應：<一句>，不印看板與回報；橫條上那題不變（focus.json 的 current 不動）", () => {
  const { a, b, w, first } = queuedWorld("queued");
  assert.deepEqual(first.body, ["[watch] timeout"], first.out);
  const before = focusOf(w).current;
  assert.match(before, /^w1:p2@/);
  stopAgain(w, 1, ASK("來源查到了：只有 main 的 Maintainer 能按。\n\n要不要補一個 commit 把限制寫進文件？", 3));
  const res = w.watch(["--baseline", first.baseline]);
  assert.deepEqual(res.body, [`💬 \`${b.tag}\` 等你回應：要不要補一個 commit 把限制寫進文件？`], res.out);
  assert.doesNotMatch(res.out, noise);
  assert.equal(focusOf(w).current, before, "watcher 不改 focus.json");
  const band = JSON.parse(w.run(["focus"]).out);
  assert.equal(band.sessions.find((s) => s.key === band.current)?.tag, a.tag, "橫條上那題不變");
});

test("同一次停下的通知行只印一次：帶 baseline、不帶、--takeover、再帶 baseline 都不重印；同一 session 下一次停下是新的一行", () => {
  const { b, w, first } = queuedWorld("queued-once");
  stopAgain(w, 1, ASK("要 push 嗎？", 3));
  const res = w.watch(["--baseline", first.baseline]);
  assert.deepEqual(res.body, [`💬 \`${b.tag}\` 等你回應：要 push 嗎？`], res.out);
  for (const args of [["--baseline", res.baseline], [], ["--takeover"], ["--baseline", res.baseline]]) {
    assert.deepEqual(w.watch(args).body, ["[watch] timeout"], args.join(" "));
  }
  stopAgain(w, 1, [...ASK("要 push 嗎？", 3), user("先不要", 4), said("好。那要先開 draft PR 嗎？", 5)]);
  assert.deepEqual(w.watch(["--baseline", res.baseline]).body, [`💬 \`${b.tag}\` 等你回應：好。那要先開 draft PR 嗎？`]);
});

test("不印通知行：題目直接上橫條、被延後過或已印過的停下、不帶 baseline 啟動時已在排隊的題（記成已通知）", () => {
  const solo = worktree("queued-solo");
  const s = world([{ cwd: solo.dir, status: "working", entries: [user("做事")] }], { mods: true });
  const sFirst = s.watch();
  stopAgain(s, 0, ASK("要 push 嗎？", 3));
  assert.deepEqual(s.watch(["--baseline", sFirst.baseline]).body, ["[watch] timeout"], "只有一題時直接上橫條，由 /focus-show 印");

  const { w, first } = queuedWorld("queued-skip");
  stopAgain(w, 1, ASK("要 push 嗎？", 3));
  const band = JSON.parse(w.run(["focus"]).out);
  const key = band.queue[0].key;
  for (const field of ["reported", "bumped"]) {
    const f = focusOf(w);
    fs.writeFileSync(path.join(w.home, "focus.json"), JSON.stringify({ ...f, reported: field === "reported" ? [key] : [], bumped: field === "bumped" ? { [key]: Date.now() } : {} }));
    assert.deepEqual(w.watch(["--baseline", first.baseline]).body, ["[watch] timeout"], field);
  }
  const f = focusOf(w);
  fs.writeFileSync(path.join(w.home, "focus.json"), JSON.stringify({ ...f, reported: [], bumped: {} }));
  assert.deepEqual(w.watch().body, ["[watch] timeout"], "不帶 baseline 啟動不補印");
  assert.deepEqual(w.watch(["--baseline", first.baseline]).body, ["[watch] timeout"], "啟動那輪已記成已通知");
});

test("沒有 mods 時排在後面的題照舊印完整回報，沒有新的一行", () => {
  const { b, w, first } = queuedWorld("queued-nomods");
  const f = focusOf(w);
  fs.writeFileSync(path.join(w.home, "focus.json"), JSON.stringify({ ...f, modsAt: 0 }));
  stopAgain(w, 1, ASK("要 push 嗎？", 3));
  const res = w.watch(["--baseline", first.baseline]);
  assert.ok(!res.body.some((l) => l.includes("等你回應：")), res.out);
  assert.ok(res.out.includes(b.tag) && res.out.includes("要 push 嗎？"), res.out);
});

function advisorFor(w, b, topic) {
  const now = new Date().toISOString();
  stopAgain(w, 1, [{ ...user("做事"), timestamp: now }, { ...said(topic), timestamp: now }]);
  const advisor = path.join(w.dir, "advisor");
  fs.mkdirSync(advisor, { recursive: true });
  fs.writeFileSync(path.join(advisor, "advisor.mjs"), "");
  fs.writeFileSync(path.join(advisor, "state.json"), JSON.stringify({ script: path.join(advisor, "advisor.mjs"), types: {} }));
  fs.writeFileSync(path.join(advisor, "answers.jsonl"), "");
  const start = { event: "start", id: "p1", at: now, path: b.dir, kind: "text", question: topic };
  const done = (urgent) => ({ event: "done", ref: "p1", at: now, answer: "b", reason: "r", type: "t", urgent, brief: [{ question: "q？", plan: "p", impact: "i" }] });
  const predict = (...lines) => fs.writeFileSync(path.join(advisor, "predictions.jsonl"), lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  return { env: { ADVISOR_HOME: advisor }, start, done, predict };
}

const TOPIC1 = "**第 1 題：欄位標題要用哪個字？**\n\n- **a.** 工單\n- **b.** 製令\n\n建議：b，和畫面一致";
const queuedNotified = (w) => fs.existsSync(path.join(w.home, "notified.json")) && fs.readFileSync(path.join(w.home, "notified.json"), "utf8").includes("#queued");

test("不在名單上的題不印通知行：advisor 還在判時不印也不記，判完要你看就在下一輪印", () => {
  const { b, w, first } = queuedWorld("queued-judging");
  const a = advisorFor(w, b, TOPIC1);
  a.predict(a.start);
  assert.deepEqual(w.watch(["--baseline", first.baseline], a.env).body, ["[watch] timeout"], "advisor 還在判");
  assert.equal(queuedNotified(w), false, "沒印就不記成已通知");
  a.predict(a.start, a.done("不可逆或對外動作"));
  assert.deepEqual(w.watch(["--baseline", first.baseline], a.env).body, [`💬 \`${b.tag}\` 等你回應：第 1 題：欄位標題要用哪個字？`]);
});

test("advisor 判成非緊急、有答案的題被代回，不上名單也不印通知行", () => {
  const { b, w, first } = queuedWorld("queued-delegated");
  const a = advisorFor(w, b, TOPIC1);
  a.predict(a.start, a.done(null));
  const res = w.watch(["--baseline", first.baseline], a.env);
  assert.ok(!res.body.some((l) => l.includes("等你回應：")), res.out);
  assert.equal(queuedNotified(w), false);
});
