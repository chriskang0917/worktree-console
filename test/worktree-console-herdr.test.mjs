import "./fixtures/isolate-env.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { claudeProjectDir, pendingItems, turnEntry } from "../skills/worktree-console/scripts/lib.mjs";
import { terminalKind } from "../skills/worktree-console/scripts/terminals.mjs";
import { transcriptState } from "../skills/worktree-console/scripts/herdr.mjs";
import { emptyFocus, focusStep } from "../skills/worktree-console/scripts/focus.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scripts = path.join(root, "skills", "worktree-console", "scripts");
const fakeHerdr = path.join(root, "test", "fixtures", "worktree-console", "fake-herdr.mjs");
const fakeOrca = path.join(root, "test", "fixtures", "worktree-console", "fake-orca.mjs");
const consoleLog = path.join(root, "hooks", "console-log.mjs");
const autoHandoff = path.join(root, "hooks", "auto-handoff.mjs");
const gitEnv = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ORCA_|HERDR_|AUTO_HANDOFF_|CLAUDE_CODE_SESSION_ID)/.test(k)));

let tmp;
const app = () => path.join(tmp, "app");
const wt = (name) => path.join(tmp, "wt", name);
const MENU = [{ question: "要用哪個色？", header: "顏色", options: [{ label: "紅 (Recommended)", description: "暖" }, { label: "藍", description: "冷" }], multiSelect: false }];

function sh(cwd, ...args) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...gitEnv } });
  assert.equal(res.status, 0, `git ${args.join(" ")}: ${res.stderr}`);
  return res.stdout.trim();
}

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-herdr-")));
  sh(tmp, "init", "--bare", "-b", "main", "remote.git");
  sh(tmp, "clone", "-q", "remote.git", "app");
  fs.writeFileSync(path.join(app(), "README.md"), "hi\n");
  sh(app(), "add", ".");
  sh(app(), "commit", "-qm", "init");
  sh(app(), "push", "-q", "origin", "main");
  for (const name of ["proj-201-menu", "proj-202-perm", "proj-203-lost", "proj-204-unknown", "proj-205-idle", "nick-task"]) {
    sh(app(), "worktree", "add", "-q", "-b", `feat/${name}`, wt(name), "main");
  }
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ts = (n) => new Date(Date.UTC(2026, 9, 5, 6, 0, n)).toISOString();
const user = (text, n = 0) => ({ type: "user", timestamp: ts(n), message: { role: "user", content: text } });
const said = (text, n = 1, stop = "end_turn") => ({ type: "assistant", timestamp: ts(n), message: { role: "assistant", stop_reason: stop, content: [{ type: "text", text }] } });
const call = (id, name, input, n = 1) => ({ type: "assistant", timestamp: ts(n), message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] } });
const result = (id, n = 2) => ({ type: "user", timestamp: ts(n), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });

// A fresh herdr world: a console pane in w1 plus one claude pane per entry of `agents`.
function world(agents, { transcripts = {}, screens = {}, extraPanes = [], workspaces = [{ workspace_id: "w1", label: "app" }] } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, "fake-"));
  const home = path.join(dir, "home");
  const projects = path.join(dir, "projects");
  const panes = [{ pane_id: "w1:p1", tab_id: "w1:t1", workspace_id: "w1", cwd: app(), foreground_cwd: app() }, ...extraPanes];
  const list = [];
  agents.forEach((a, i) => {
    const pane = a.pane ?? `w1:p${i + 2}`;
    const ws = pane.split(":")[0];
    panes.push({ pane_id: pane, tab_id: `${ws}:t${i + 2}`, workspace_id: ws, cwd: a.cwd, foreground_cwd: a.cwd, agent: "claude", agent_status: a.status });
    list.push({ agent: "claude", name: `a${i}`, pane_id: pane, cwd: a.cwd, agent_status: a.status, ...(a.session ? { agent_session: { kind: "id", value: a.session } } : {}) });
  });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ panes, agents: list, workspaces }));
  const env = { CLAUDE_PROJECTS_DIR: projects };
  for (const [session, { cwd, entries, raw }] of Object.entries(transcripts)) {
    const prev = process.env.CLAUDE_PROJECTS_DIR;
    process.env.CLAUDE_PROJECTS_DIR = projects;
    const file = path.join(claudeProjectDir(cwd), `${session}.jsonl`);
    process.env.CLAUDE_PROJECTS_DIR = prev;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, raw ?? entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  }
  for (const [pane, lines] of Object.entries(screens)) fs.writeFileSync(path.join(dir, `screen-${pane.replace(/:/g, "_")}.txt`), lines.join("\n") + "\n");
  const orcaDir = path.join(dir, "orca");
  fs.mkdirSync(orcaDir);
  fs.mkdirSync(path.join(dir, "config", "herdr"), { recursive: true });
  fs.writeFileSync(path.join(dir, "config", "herdr", "config.toml"), `[worktrees]\ndirectory = "${path.join(dir, "worktrees")}"\n`);
  const base = {
    ...clean(),
    HERDR_ENV: "1",
    HERDR_PANE_ID: "w1:p1",
    HERDR_WORKSPACE_ID: "w1",
    HERDR_BIN: fakeHerdr,
    FAKE_HERDR_DIR: dir,
    ORCA_BIN: fakeOrca,
    FAKE_ORCA_DIR: orcaDir,
    WORKTREE_CONSOLE_HOME: home,
    WORKTREE_CONSOLE_LOG_DIR: path.join(dir, "log"),
    XDG_CONFIG_HOME: path.join(dir, "config"),
    ANSWER_KEY_DELAY_MS: "0",
    SECURITY_BIN: "/usr/bin/false",
    AWAIT_INTERVAL_MS: "20",
    SEND_CHECK_MS: "0",
    SEND_CHECK_TRIES: "1",
    HERDR_GRACE_MS: "0",
    ...env,
  };
  const run = (args, extra = {}) => {
    const res = spawnSync(process.execPath, [path.join(scripts, "console.mjs"), ...args], { encoding: "utf8", env: { ...base, ...extra } });
    return { code: res.status, out: res.stdout.trim(), err: res.stderr };
  };
  const read = (name) => (fs.existsSync(path.join(dir, name)) ? fs.readFileSync(path.join(dir, name), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8"));
  const audit = () => (fs.existsSync(path.join(home, "herdr-audit.jsonl")) ? fs.readFileSync(path.join(home, "herdr-audit.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { dir, home, base, run, calls: () => read("calls.log"), sends: () => read("sends.jsonl"), state, audit, orcaCalls: () => fs.existsSync(path.join(orcaDir, "calls.log")) };
}

const PROMPT_SCREEN = ["⏺ Bash(mkdir x)", "────────────────────────────", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " Esc to cancel · Tab to amend"];

// One session in each state herdr can report, each with what its transcript says.
function standard() {
  return world(
    [
      { cwd: wt("proj-201-menu"), status: "blocked", session: "s-menu" },
      { cwd: wt("proj-202-perm"), status: "blocked", session: "s-perm" },
      { cwd: wt("proj-203-lost"), status: "blocked" },
      { cwd: wt("proj-204-unknown"), status: "unknown", session: "s-unknown" },
      { cwd: wt("proj-205-idle"), status: "idle", session: "s-idle" },
    ],
    {
      transcripts: {
        "s-menu": { cwd: wt("proj-201-menu"), entries: [user("挑顏色"), call("t1", "AskUserQuestion", { questions: MENU })] },
        "s-perm": { cwd: wt("proj-202-perm"), entries: [user("建資料夾"), call("t2", "Bash", { command: "mkdir -p /tmp/x", description: "建資料夾" })] },
        "s-unknown": { cwd: wt("proj-204-unknown"), entries: [user("說明一下"), said("做好了，接下來要我 push 嗎？")] },
        "s-idle": { cwd: wt("proj-205-idle"), entries: [user("跑測試"), call("t3", "Bash", { command: "npm test" }), result("t3"), said("測試全過。", 3)] },
      },
      screens: { "w1:p4": ["✻ Thinking…", "some output", "❯"] },
    },
  );
}

test("環境決定終端管理工具：HERDR_ENV=1 先於 ORCA_TERMINAL_HANDLE，兩者皆無是 null", () => {
  assert.equal(terminalKind({ HERDR_ENV: "1", ORCA_TERMINAL_HANDLE: "term_x" }), "herdr");
  assert.equal(terminalKind({ ORCA_TERMINAL_HANDLE: "term_x" }), "orca");
  assert.equal(terminalKind({ HERDR_ENV: "0" }), null);
  assert.equal(terminalKind({}), null);
});

test("Orca、herdr、Herdr app 皆無：console、watch 直接報錯說只支援 Orca、herdr 與 Herdr app", () => {
  const w = world([]);
  const env = { HERDR_ENV: "", HERDR_PANE_ID: "", ORCA_TERMINAL_HANDLE: "" };
  const board = w.run(["board", "--repo", app()], env);
  assert.equal(board.code, 1);
  assert.match(board.out, /只支援 Orca、herdr 與 Herdr app/);
  const watch = spawnSync(process.execPath, [path.join(scripts, "watch.mjs")], { encoding: "utf8", env: { ...w.base, ...env, WATCH_PGREP_PATTERN: "no-such-watcher-xyz" } });
  assert.equal(watch.status, 1);
  assert.match(watch.stdout, /只支援 Orca、herdr 與 Herdr app/);
  assert.equal(w.orcaCalls(), false);
});

test("在 herdr 裡但 herdr 連不上：報 herdr-unreachable，不退回 Orca", () => {
  const w = world([]);
  const res = w.run(["board", "--repo", app()], { FAKE_HERDR_FAIL: "1", ORCA_TERMINAL_HANDLE: "term_self" });
  assert.equal(res.code, 1);
  assert.equal(res.out, "[console] herdr-unreachable");
  assert.equal(w.orcaCalls(), false, "不能呼叫 orca");
  const watch = spawnSync(process.execPath, [path.join(scripts, "watch.mjs")], { encoding: "utf8", env: { ...w.base, FAKE_HERDR_FAIL: "1", WATCH_PGREP_PATTERN: "no-such-watcher-xyz" } });
  assert.match(watch.stdout, /\[watch\] herdr-unreachable/);
});

test("blocked 依對話紀錄分類：選單→💬（選項讀自紀錄）、其他工具→🔐（工具與內容）、讀不到→⚠️ 排最前", () => {
  const w = standard();
  const res = w.run(["board", "--repo", app()]);
  assert.equal(res.code, 0, res.out + res.err);
  const row = (tag) => res.out.split("\n").find((l) => l.includes(`| ${tag} |`));
  assert.match(row("PROJ-201"), /💬 等待回應.*要用哪個色？/);
  assert.match(row("PROJ-202"), /🔐 等待授權.*Bash mkdir -p \/tmp\/x/);
  assert.match(row("PROJ-203"), /⚠️ session 異常，需手動排程/);
  const pending = res.out.split("### 📋 待回覆")[1].split("\n").filter((l) => /^\| (?!狀態|---)/.test(l));
  assert.match(pending[0], /PROJ-203/, "異常排在待回覆最前面");
  assert.ok(pending.some((l) => /PROJ-201.*a 紅／b 藍／其他.*a 紅/.test(l)), pending.join("\n"));
  assert.equal(w.orcaCalls(), false, "herdr 模式不碰 orca");
});

test("unknown 先讀對話紀錄補判斷：回完話→⏸／💬；工具在跑→🔄、畫面有授權框→🔐；讀不到→⚠️", () => {
  const replied = standard().run(["board", "--repo", app()]);
  assert.match(replied.out.split("\n").find((l) => l.includes("| PROJ-204 |")), /💬 等待回應.*要我 push 嗎？/);
  const tool = (screen) =>
    world([{ cwd: wt("proj-204-unknown"), status: "unknown", session: "s" }], {
      transcripts: { s: { cwd: wt("proj-204-unknown"), entries: [user("建"), call("t9", "Bash", { command: "rm -rf build" })] } },
      screens: { "w1:p2": screen },
    }).run(["board", "--repo", app()]).out;
  assert.match(tool(["✻ Running…", "❯"]), /🔄 執行中/);
  assert.match(tool(PROMPT_SCREEN), /🔐 等待授權.*Bash rm -rf build/);
  const lost = world([{ cwd: wt("proj-204-unknown"), status: "unknown" }]).run(["board", "--repo", app()]).out;
  assert.match(lost, /⚠️ session 異常，需手動排程/);
});

test("herdr idle 但對話紀錄已回完話＝⏸ 回覆完畢；沒下過指令才是 💤 閒置", () => {
  const out = standard().run(["board", "--repo", app()]).out;
  assert.match(out.split("\n").find((l) => l.includes("| PROJ-205 |")), /⏸ 回覆完畢.*測試全過。/);
  const fresh = world([{ cwd: wt("proj-205-idle"), status: "idle", session: "f" }], {
    transcripts: { f: { cwd: wt("proj-205-idle"), entries: [{ type: "attachment", timestamp: ts(0), attachment: { type: "x" } }] } },
  }).run(["board", "--repo", app()]).out;
  assert.match(fresh, /閒置 1 個/);
});

test("對話紀錄損毀（一行都解析不了）時 blocked 照樣標 ⚠️", () => {
  const w = world([{ cwd: wt("proj-201-menu"), status: "blocked", session: "bad" }], { transcripts: { bad: { cwd: wt("proj-201-menu"), raw: "{not json\n<<<garbage\n" } } });
  assert.match(w.run(["board", "--repo", app()]).out, /⚠️ session 異常，需手動排程/);
});

test("⚠️ 的詳情附子 session 畫面；回覆原文照送，不轉成 a、b、c", () => {
  const w = world([{ cwd: wt("proj-203-lost"), status: "blocked" }], { screens: { "w1:p2": ["奇怪的畫面第一行", "Trust this folder?", "❯ 1. Yes"] } });
  const detail = w.run(["detail", "--repo", app(), "PROJ-203"]);
  assert.match(detail.out, /### ⚠️ PROJ-203 session 異常，需手動排程/);
  assert.match(detail.out, /子 session 畫面：\n```\n奇怪的畫面第一行\nTrust this folder\?\n❯ 1\. Yes\n```/);
  assert.equal(w.run(["reply", "--repo", app(), "--", "PROJ-203 b"]).out, "[PROJ-203] 已原文送出（session 異常，請到分頁確認）");
  assert.deepEqual(w.sends().filter((s) => s.pane === "w1:p2").map((s) => s.text ?? s.keys.join(" ")), ["b", "enter"]);
});

test("狀態有變才寫一筆對照紀錄：herdr 原始、中控台顯示、紀錄與畫面推出、有沒有列入等待，不一致標出", () => {
  const w = standard();
  w.run(["board", "--repo", app()]);
  const rows = Object.fromEntries(w.audit().filter((e) => e.event === "read").map((e) => [e.ticket, e]));
  assert.deepEqual(Object.keys(rows).sort(), ["PROJ-201", "PROJ-202", "PROJ-203", "PROJ-204", "PROJ-205"]);
  assert.deepEqual([rows["PROJ-202"].herdr, rows["PROJ-202"].shown, rows["PROJ-202"].inferred, rows["PROJ-202"].mismatch], ["blocked", "permission", "busy", true], "畫面沒有授權框：推論說還在跑，標不一致");
  assert.deepEqual([rows["PROJ-203"].shown, rows["PROJ-203"].inferred, rows["PROJ-203"].transcript, rows["PROJ-203"].mismatch], ["anomaly", "unknown", false, true]);
  assert.deepEqual([rows["PROJ-205"].herdr, rows["PROJ-205"].shown, rows["PROJ-205"].inferred, rows["PROJ-205"].mismatch], ["idle", "done", "done", false]);
  assert.equal(rows["PROJ-204"].herdr, "unknown");
  assert.deepEqual(Object.fromEntries(Object.values(rows).map((e) => [e.ticket, e.waiting])), { "PROJ-201": true, "PROJ-202": true, "PROJ-203": true, "PROJ-204": true, "PROJ-205": false }, "有沒有列入等待");
  assert.ok(Object.values(rows).every((e) => e.ending === null), "沒寫結尾行");
  w.run(["board", "--repo", app()]);
  assert.equal(w.audit().filter((e) => e.event === "read").length, 5, "第二次讀狀態都沒變，不再寫");
});

test("對照紀錄的上次狀態檔讀不到時在 stderr 照實報錯、這次不寫，不當成第一次", () => {
  const w = standard();
  fs.mkdirSync(w.home, { recursive: true });
  fs.writeFileSync(path.join(w.home, "herdr-audit-last.json"), "{broken");
  const res = w.run(["board", "--repo", app()]);
  assert.equal(res.code, 0, res.out);
  assert.match(res.err ?? "", /試跑紀錄沒寫：讀不到 .*herdr-audit-last\.json/);
  assert.deepEqual(w.audit(), []);
});

test("「<票號> 狀態錯了，其實是 X」記成人工誤判", () => {
  const w = standard();
  const res = w.run(["misjudge", "--repo", app(), "PROJ-205", "其實在等我授權"]);
  assert.equal(res.code, 0, res.out);
  assert.equal(res.out, "[PROJ-205] 已記下誤判：看板顯示 ⏸ 回覆完畢，實際是「其實在等我授權」");
  const m = w.audit().find((e) => e.event === "misjudge");
  assert.deepEqual([m.ticket, m.shown, m.herdr, m.actualKind], ["PROJ-205", "done", "idle", "permission"]);
});

test("repo 名單＝herdr 開著的工作區＋中控台記住的；工作區關掉後票仍在，之後可用名稱指定", () => {
  const w = world([{ cwd: wt("proj-201-menu"), status: "blocked", session: "s-menu", pane: "w7:p2" }], {
    transcripts: { "s-menu": { cwd: wt("proj-201-menu"), entries: [user("挑"), call("t1", "AskUserQuestion", { questions: MENU })] } },
    extraPanes: [{ pane_id: "w7:p1", tab_id: "w7:t1", workspace_id: "w7", cwd: wt("proj-201-menu"), foreground_cwd: wt("proj-201-menu") }],
  });
  assert.match(w.run(["board", "--repo", app()]).out, /\*\*app\*\*[\s\S]*PROJ-201/);
  const s = w.state();
  s.panes = s.panes.filter((p) => p.pane_id !== "w1:p1");
  fs.writeFileSync(path.join(w.dir, "state.json"), JSON.stringify(s));
  const byName = w.run(["board", "--repo", "app"], { HERDR_PANE_ID: "w9:p9" });
  assert.equal(byName.code, 0, byName.out);
  assert.match(byName.out, /PROJ-201/, "主 checkout 的工作區關了，票照樣在");
  assert.equal(JSON.parse(w.run(["resolve", "--repo", "app", "PROJ-205"]).out).match, "one", "沒有 session 的 worktree 也查得到");
  assert.match(w.run(["board", "--repo", "nope"]).out, /找不到 repo「nope」/);
});

test("開工：建 worktree、自記票號與需求訪談標記、開分頁啟動 claude 並送首則指令；看板據此顯示", () => {
  const w = world([]);
  const target = path.join(tmp, "herdr-wt", "app", "proj-301");
  const res = w.run(["start", "--repo", app(), "--branch", "feat/odd-name", "--dir", "proj-301", "--ticket", "proj-301", "--interview", "--path", target, "--", "PROJ-301：試；slug 用 proj-301"]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.match(res.out, new RegExp(`worktree: ${target}\\nterminal: w1:p\\d+`));
  assert.equal(sh(target, "branch", "--show-current"), "feat/odd-name");
  const calls = w.calls().map((c) => c.slice(0, 2).join(" "));
  assert.deepEqual(calls.filter((c) => c !== "api snapshot"), ["tab create", "agent start", "agent prompt"]);
  assert.equal(w.sends().at(-1).text, "PROJ-301：試；slug 用 proj-301");
  const record = JSON.parse(fs.readFileSync(path.join(w.home, "herdr-worktrees.json"), "utf8"))[fs.realpathSync(target)];
  assert.deepEqual([record.ticket, record.interview], ["PROJ-301", true]);
  const board = w.run(["board", "--repo", app()]).out;
  assert.match(board, /\| PROJ-301 \| feat\/odd-name \| 規劃中 \|/, "branch 名稱推不出票號，靠自記的對應顯示");
  const nick = w.run(["start", "--repo", "app", "--branch", "feat/nick-task", "--dir", "x", "--name", "login", "--", "login 做登入"]);
  assert.equal(nick.code, 0, nick.out);
  assert.equal(w.calls().filter((c) => c[0] === "tab" && c[1] === "create").length, 2, "既有 worktree 不再建，只開分頁");
});

test("開工與暫存 session：新 branch 從遠端最新的預設分支開，不受主資料夾停在哪影響；既有 branch 不動；抓不到遠端就不開工", () => {
  const w = world([]);
  const remote = path.join(w.dir, "remote.git");
  const repo = path.join(w.dir, "repo");
  const other = path.join(w.dir, "other");
  sh(w.dir, "init", "-q", "--bare", "-b", "main", remote);
  sh(w.dir, "clone", "-q", remote, repo);
  sh(repo, "commit", "-q", "--allow-empty", "-m", "init");
  sh(repo, "push", "-q", "origin", "main");
  sh(w.dir, "clone", "-q", remote, other);
  sh(other, "commit", "-q", "--allow-empty", "-m", "newer");
  sh(other, "push", "-q", "origin", "main");
  sh(repo, "branch", "feat/kept");
  sh(repo, "switch", "-q", "-c", "feat/elsewhere");
  sh(repo, "commit", "-q", "--allow-empty", "-m", "elsewhere");
  const begin = (branch, dir) => w.run(["start", "--repo", repo, "--branch", branch, "--dir", dir, "--path", path.join(w.dir, dir), "--", "做"]);

  const fresh = begin("fix/fresh", "fresh");
  assert.equal(fresh.code, 0, fresh.out + fresh.err);
  assert.equal(sh(path.join(w.dir, "fresh"), "rev-parse", "HEAD"), sh(other, "rev-parse", "main"));
  assert.equal(sh(repo, "for-each-ref", "--format=%(upstream)", "refs/heads/fix/fresh"), "", "不追蹤 origin/main，免得 push 推到主分支");

  const ask = (nick) => w.run(["ask", "--repo", repo, "--nickname", nick, "--title", "查", "--", "在講什麼？"], { FAKE_HERDR_TRANSCRIPTS: path.join(w.dir, "projects") });
  const asked = ask("docs");
  assert.equal(asked.code, 0, asked.out + asked.err);
  assert.equal(sh(repo, "rev-parse", "ask-docs"), sh(other, "rev-parse", "main"));
  assert.equal(sh(repo, "for-each-ref", "--format=%(upstream)", "refs/heads/ask-docs"), "");

  const kept = sh(repo, "rev-parse", "feat/kept");
  fs.renameSync(remote, `${remote}.gone`);
  assert.equal(begin("feat/kept", "kept").code, 0, "既有 branch 不用抓遠端");
  assert.equal(sh(path.join(w.dir, "kept"), "rev-parse", "HEAD"), kept);

  const tabs = w.calls().length;
  const offline = begin("fix/offline", "offline");
  assert.equal(offline.code, 1);
  assert.match(offline.out + offline.err, /\[fix\/offline\] 未開工：抓不到遠端最新的預設分支：/);
  assert.equal(fs.existsSync(path.join(w.dir, "offline")), false);
  assert.equal(sh(repo, "branch", "--list", "fix/offline"), "");
  const askOffline = ask("lost");
  assert.match(askOffline.out + askOffline.err, /\[lost\] 未開工：抓不到遠端最新的預設分支：/);
  assert.equal(sh(repo, "branch", "--list", "ask-lost"), "");
  assert.equal(w.calls().slice(tabs).some((c) => c[0] === "tab"), false);

  sh(repo, "remote", "remove", "origin");
  assert.equal(begin("fix/local", "local").code, 0);
  assert.equal(sh(path.join(w.dir, "local"), "rev-parse", "HEAD"), sh(repo, "rev-parse", "main"), "沒有 origin 就從本機的預設分支開");
});

test("指揮：選單代按送數字鍵、授權允許送 1 拒絕送 Esc、文字走 agent prompt；blocked 時文字被擋就回未送達", () => {
  const w = standard();
  assert.equal(w.run(["answer", "--repo", app(), "PROJ-201", "b"], { FAKE_HERDR_UNBLOCK: "1", AWAIT_INTERVAL_MS: "10" }).out, "[PROJ-201] 已選擇：顏色→藍");
  assert.equal(w.run(["answer", "--repo", app(), "PROJ-202", "允許"], { FAKE_HERDR_UNBLOCK: "1" }).out, "[PROJ-202] 已允許");
  const keys = w.sends().filter((s) => s.via === "send-keys").map((s) => [s.pane, s.keys.join(" ")]);
  assert.deepEqual(keys, [["w1:p2", "2"], ["w1:p3", "1"]]);
  const w2 = standard();
  w2.run(["answer", "--repo", app(), "PROJ-202", "拒絕"], { FAKE_HERDR_UNBLOCK: "1" });
  assert.deepEqual(w2.sends().at(-1).keys, ["esc"]);
  const sent = w2.run(["send", "--terminal", "w1:p6", "--tag", "PROJ-205", "--", "繼續"], { SEND_CHECK_TRIES: "1" });
  assert.equal(w2.sends().at(-1).via, "prompt");
  assert.equal(w2.sends().at(-1).text, "繼續");
  assert.match(sent.out, /^\[PROJ-205\] /);
  const blocked = w2.run(["send", "--terminal", "w1:p4", "--tag", "PROJ-203", "--", "hi"]);
  assert.equal(blocked.code, 1);
  assert.match(blocked.out, /\[PROJ-203\] 未送達：送出失敗：agent_blocked/);
});

test("指揮：多行文字畫面上沒看到，但對話紀錄最後一則指令就是這段 → 已送出；對話紀錄也沒有 → 未送達", () => {
  const text = "第一行\n\n第二行：多行回覆被收成貼上區塊";
  const chat = ["⏺ 好的", "", "─".repeat(40), "❯ ", "─".repeat(40), "  ? for shortcuts"];
  const w = world(
    [
      { cwd: wt("proj-206-multi"), status: "idle", session: "s-multi" },
      { cwd: wt("proj-207-other"), status: "idle", session: "s-other" },
    ],
    {
      transcripts: {
        "s-multi": { cwd: wt("proj-206-multi"), entries: [user(`<pasted_content>\n${text}\n</pasted_content>`), said("收到")] },
        "s-other": { cwd: wt("proj-207-other"), entries: [user("上一則別的指令"), said("好")] },
      },
      screens: { "w1:p2": chat, "w1:p3": chat },
    },
  );
  const ok = w.run(["send", "--terminal", "w1:p2", "--tag", "PROJ-206", "--", text]);
  assert.deepEqual([ok.code, ok.out], [0, "[PROJ-206] 已送出"]);
  const missing = w.run(["send", "--terminal", "w1:p3", "--tag", "PROJ-207", "--", text], { FAKE_HERDR_TRANSCRIPTS: path.join(w.dir, "elsewhere") });
  assert.equal(missing.code, 1);
  assert.match(missing.out, /^\[PROJ-207\] 未送達：畫面上沒看到這句話/);
  assert.equal(w.sends().filter((x) => x.via === "prompt").length, 2, "各只送一次");
});

test("關閉：關掉 worktree 內的 herdr 分頁、git worktree remove、清掉自記紀錄，branch 保留", () => {
  const w = world([]);
  const target = path.join(tmp, "herdr-wt", "app", "close-me");
  w.run(["start", "--repo", app(), "--branch", "feat/close-me", "--dir", "close-me", "--ticket", "PROJ-401", "--path", target, "--", "PROJ-401 做"]);
  const s = w.state();
  s.agents.forEach((a) => (a.agent_status = "done"));
  fs.writeFileSync(path.join(w.dir, "state.json"), JSON.stringify(s));
  const res = w.run(["close", "--path", target]);
  assert.equal(res.code, 0, res.out);
  assert.equal(res.out, "[PROJ-401] 已關閉：worktree 已移除，branch feat/close-me 保留");
  assert.equal(fs.existsSync(target), false);
  assert.ok(w.calls().some((c) => c[0] === "pane" && c[1] === "close"));
  assert.equal(w.state().panes.some((p) => p.cwd === fs.realpathSync(path.dirname(target)) + "/close-me"), false);
  assert.equal(fs.realpathSync(path.dirname(target)) + "/close-me" in JSON.parse(fs.readFileSync(path.join(w.home, "herdr-worktrees.json"), "utf8")), false);
  assert.equal(sh(app(), "branch", "--list", "feat/close-me"), "feat/close-me");
});

test("交棒（define-goal 定稿後）：新分頁、送 /goal、看到 Goal set 才關訪談分頁；被收成貼上內容時保留", () => {
  const w = world([{ cwd: wt("proj-201-menu"), status: "done", session: "s" }], { transcripts: { s: { cwd: wt("proj-201-menu"), entries: [user("訪談"), said("定稿完成")] } } });
  const file = path.join(w.dir, "goal.txt");
  fs.writeFileSync(file, "/goal 做完 PROJ-201");
  const res = w.run(["handoff", "--path", wt("proj-201-menu"), "--from", "w1:p2", "--file", file], { SEND_CHECK_MS: "0" });
  assert.equal(res.code, 0, res.out);
  assert.equal(res.out, "[PROJ-201] 已交棒執行");
  assert.equal(w.state().panes.some((p) => p.pane_id === "w1:p2"), false, "訪談分頁已關");
  const goal = w.sends().find((s) => s.text?.startsWith("/goal"));
  assert.equal(goal.via, "prompt");
  const event = fs.readFileSync(path.join(w.dir, "log", fs.readdirSync(path.join(w.dir, "log")).find((f) => f.endsWith(".jsonl"))), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)).find((e) => e.event === "handoff");
  assert.deepEqual([event.terminal, event.goalLength, event.ok], ["herdr", 17, true]);

  const p = world([{ cwd: wt("proj-201-menu"), status: "done", session: "s" }], { transcripts: { s: { cwd: wt("proj-201-menu"), entries: [user("訪談"), said("定稿完成")] } } });
  const pasted = p.run(["handoff", "--path", wt("proj-201-menu"), "--from", "w1:p2", "--file", file], { FAKE_HERDR_PASTE: "1", SEND_CHECK_TRIES: "1" });
  assert.equal(pasted.code, 1);
  assert.match(pasted.out, /交棒失敗：被當成貼上內容收起/);
  assert.ok(p.state().panes.some((x) => x.pane_id === "w1:p2"), "訪談分頁保留");
});

test("open --continue 在沒有分頁的 worktree 開 claude 並帶參數", () => {
  const w = world([]);
  const res = w.run(["open", "--path", wt("proj-205-idle"), "--continue"]);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /^terminal: w1:p\d+$/);
  assert.deepEqual(w.state().agents.at(-1).argv, ["--name", "PROJ-205", "--continue"]);
});

const opens = (w) => w.calls().filter((c) => (c[0] === "tab" || c[0] === "workspace") && c[1] === "create");
const closes = (w) => w.calls().filter((c) => c[0] === "pane" && c[1] === "close").map((c) => c[2]);

test("工作區選擇：只看名稱等於 repo 資料夾名的工作區，pane cd 到該 repo 不影響；沒有同名工作區就新開一個", () => {
  const strayPane = [{ pane_id: "w1:p8", tab_id: "w1:t8", workspace_id: "w1", cwd: app(), foreground_cwd: wt("proj-201-menu") }];
  const named = world([], { extraPanes: strayPane, workspaces: [{ workspace_id: "w1", label: "worktree-console" }, { workspace_id: "w9", label: "app" }] });
  const res = named.run(["open", "--path", wt("proj-205-idle")], { HERDR_WORKSPACE_ID: "w1" });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /^terminal: w9:p\d+$/);
  assert.deepEqual(opens(named).map((c) => c.slice(0, 4)), [["tab", "create", "--workspace", "w9"]]);

  const none = world([], { extraPanes: strayPane, workspaces: [{ workspace_id: "w1", label: "worktree-console" }] });
  const fresh = none.run(["open", "--path", wt("proj-205-idle")]);
  assert.equal(fresh.code, 0, fresh.out);
  const [made] = opens(none);
  assert.deepEqual([made[0], made[1], made[made.indexOf("--label") + 1]], ["workspace", "create", "app"]);
  const ws = none.state().workspaces.find((x) => x.label === "app").workspace_id;
  assert.equal(none.state().panes.find((p) => p.pane_id === fresh.out.replace("terminal: ", "")).workspace_id, ws);
});

test("工作區選擇：同名工作區有多個時選編號最小的", () => {
  const w = world([], { workspaces: [{ workspace_id: "wB", label: "app" }, { workspace_id: "w10", label: "app" }, { workspace_id: "w9", label: "app" }, { workspace_id: "w2", label: "apps" }] });
  assert.equal(w.run(["open", "--path", wt("proj-205-idle")]).code, 0);
  assert.deepEqual(opens(w).map((c) => c.slice(0, 4)), [["tab", "create", "--workspace", "w9"]]);
});

const DONE = { cwd: wt("proj-205-idle"), entries: [user("跑測試"), said("測試全過，搬家前最後一則。", 3)] };
const stray = (status = "done", pane = "w1:p2", workspaces = [{ workspace_id: "w1", label: "worktree-console" }, { workspace_id: "w9", label: "app" }]) =>
  world([{ cwd: wt("proj-205-idle"), status, session: "s-done", pane }], { transcripts: { "s-done": DONE }, workspaces });

test("搬 session：目標工作區開新分頁 --resume 原對話、登記到原對話檔與票號、接上後關舊分頁，看板同一張卡讀得到最後回覆", () => {
  const w = stray();
  w.run(["title", "--terminal", "w1:p2", "--", "跑測試任務"]);
  const res = w.run(["move", "--repo", app(), "PROJ-205"], { MOVE_CHECK_MS: "0" });
  assert.equal(res.code, 0, res.out + res.err);
  const fresh = w.state().agents.find((a) => a.pane_id !== "w1:p2" && a.cwd === wt("proj-205-idle"));
  assert.equal(res.out, `[PROJ-205] 已搬到工作區「app」：新分頁 ${fresh.pane_id}，舊分頁 w1:p2 已關`);
  assert.equal(fresh.pane_id.split(":")[0], "w9");
  assert.deepEqual(fresh.argv, ["--name", "PROJ-205", "--resume", "s-done"]);
  assert.equal(w.state().panes.some((p) => p.pane_id === "w1:p2"), false, "舊分頁已關");
  const log = path.join(w.dir, "log");
  const events = fs.readdirSync(log).filter((f) => f.endsWith(".jsonl")).flatMap((f) => fs.readFileSync(path.join(log, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  const reg = events.find((e) => e.event === "session" && e.handle === fresh.pane_id);
  assert.deepEqual([reg.sessionId, reg.ticket, reg.source, path.basename(reg.transcript)], ["s-done", "PROJ-205", "move", "s-done.jsonl"]);
  const tasks = JSON.parse(fs.readFileSync(path.join(w.home, fs.readdirSync(w.home).find((f) => /task/.test(f))), "utf8"));
  assert.equal(tasks[fresh.pane_id]?.title, "跑測試任務", "專注卡的任務標題跟著新分頁");
  const board = w.run(["board", "--repo", app()]).out;
  assert.match(board, /\| ⏸ 回覆完畢 \| PROJ-205 \|[^\n]*測試全過/);
  assert.doesNotMatch(board, /session 異常/);

  const home = stray("done", "w1:p2", [{ workspace_id: "w1", label: "worktree-console" }]);
  const opened = home.run(["move", "--repo", app(), "PROJ-205"], { MOVE_CHECK_MS: "0" });
  assert.equal(opened.code, 0, opened.out);
  assert.deepEqual(opens(home).map((c) => [c[0], c[c.indexOf("--label") + 1]]), [["workspace", "app"]], "沒有 repo 名的工作區就新開一個");
});

test("搬 session：--to 指定已存在的工作區；名稱不存在就拒絕不新開；已在目的地就不動任何分頁", () => {
  const to = stray("done", "w9:p2");
  const res = to.run(["move", "--repo", app(), "PROJ-205", "--to", "worktree-console"], { MOVE_CHECK_MS: "0" });
  assert.equal(res.code, 0, res.out);
  assert.deepEqual(opens(to).map((c) => c.slice(0, 4)), [["tab", "create", "--workspace", "w1"]]);

  const typo = stray();
  const bad = typo.run(["move", "--repo", app(), "PROJ-205", "--to", "ap"]);
  assert.equal(bad.code, 1);
  assert.equal(bad.out, "[PROJ-205] 未搬：沒有叫「ap」的工作區");
  assert.deepEqual([opens(typo), closes(typo)], [[], []]);

  const there = stray("done", "w9:p2");
  const same = there.run(["move", "--repo", app(), "PROJ-205"]);
  assert.equal(same.code, 0);
  assert.equal(same.out, "[PROJ-205] 已在工作區「app」，不用搬");
  assert.deepEqual([opens(there), closes(there)], [[], []]);
});

test("搬 session：新分頁沒開起來或沒接上原對話就不關舊分頁並回報原因", () => {
  const lost = stray();
  const res = lost.run(["move", "--repo", app(), "PROJ-205"], { FAKE_HERDR_RESUME_LOST: "1", MOVE_CHECK_TRIES: "2", MOVE_CHECK_MS: "0" });
  assert.equal(res.code, 1);
  assert.equal(res.out, "[PROJ-205] 未搬：新分頁沒接上原對話，舊分頁保留");
  assert.ok(lost.state().panes.some((p) => p.pane_id === "w1:p2"), "舊分頁保留");
  assert.deepEqual(closes(lost).includes("w1:p2"), false);

  const dead = stray();
  const failed = dead.run(["move", "--repo", app(), "PROJ-205"], { FAKE_HERDR_START_FAIL: "1" });
  assert.equal(failed.code, 1);
  assert.match(failed.out, /^\[PROJ-205\] 未搬：新分頁沒就緒（agent_not_ready），舊分頁保留$/);
  assert.ok(dead.state().panes.some((p) => p.pane_id === "w1:p2"));
});

test("搬 session：working、blocked、異常一律拒絕並說原因，不開也不關任何分頁", () => {
  for (const [status, why] of [["working", "正在執行"], ["blocked", "session 異常"], ["unknown", "session 異常"]]) {
    const w = world([{ cwd: wt("proj-205-idle"), status, pane: "w1:p2" }], { workspaces: [{ workspace_id: "w1", label: "worktree-console" }, { workspace_id: "w9", label: "app" }] });
    const res = w.run(["move", "--repo", app(), "PROJ-205"]);
    assert.equal(res.code, 1, status);
    assert.equal(res.out, `[PROJ-205] 未搬：${why}，等它停下來再搬`);
    assert.deepEqual([opens(w), closes(w)], [[], []], status);
  }
  const asking = world([{ cwd: wt("proj-201-menu"), status: "blocked", session: "s-menu", pane: "w1:p2" }], {
    transcripts: { "s-menu": { cwd: wt("proj-201-menu"), entries: [user("挑顏色"), call("t1", "AskUserQuestion", { questions: MENU })] } },
    workspaces: [{ workspace_id: "w1", label: "worktree-console" }, { workspace_id: "w9", label: "app" }],
  });
  const res = asking.run(["move", "--repo", app(), "PROJ-201"]);
  assert.equal(res.out, "[PROJ-201] 未搬：在等你回應或授權，等它停下來再搬");
  assert.deepEqual([opens(asking), closes(asking)], [[], []]);
});

test("console-log hook 在 herdr 用 HERDR_PANE_ID 登記分頁與 session", () => {
  const w = standard();
  w.run(["board", "--repo", app()]);
  const run = (command, input) =>
    spawnSync(process.execPath, [consoleLog, command], { input: JSON.stringify(input), encoding: "utf8", env: { ...w.base, HERDR_PANE_ID: "w1:p2" } });
  run("session-start", { session_id: "sid-1", transcript_path: "/x/sid-1.jsonl", cwd: wt("proj-201-menu"), source: "startup" });
  run("user-prompt", { session_id: "sid-1", cwd: wt("proj-201-menu"), prompt: "繼續" });
  const log = path.join(w.dir, "log");
  const events = fs.readdirSync(log).filter((f) => f.endsWith(".jsonl")).flatMap((f) => fs.readFileSync(path.join(log, f), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)));
  const session = events.find((e) => e.event === "session");
  assert.deepEqual([session.handle, session.paneKey, session.ticket, session.transcript], ["w1:p2", "w1:p2", "PROJ-201", "/x/sid-1.jsonl"]);
  assert.equal(events.find((e) => e.event === "prompt").text, "繼續");
  const none = spawnSync(process.execPath, [consoleLog, "user-prompt"], { input: JSON.stringify({ cwd: wt("proj-201-menu"), prompt: "x" }), encoding: "utf8", env: { ...w.base, HERDR_ENV: "", ORCA_TERMINAL_HANDLE: "" } });
  assert.equal(none.stdout, "");
});

test("auto-handoff hook 在 herdr：同工作區開新分頁接手、送 /goal、確認 Goal set 後關舊分頁", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "ah-"));
  const projects = path.join(dir, "projects");
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ panes: [{ pane_id: "w3:p1", tab_id: "w3:t1", workspace_id: "w3", cwd: app() }], agents: [] }));
  const home = path.join(dir, "handoff");
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ enabled: true, ratio: 0.4 }));
  const transcript = path.join(dir, "t.jsonl");
  const GOAL = "完成 X";
  const entries = [
    { type: "user", message: { role: "user", content: "做事" } },
    { type: "attachment", attachment: { type: "goal_status", met: false, sentinel: true, condition: GOAL } },
    { type: "assistant", message: { role: "assistant", model: "claude-haiku-4-5", stop_reason: "end_turn", usage: { input_tokens: 90000 }, content: [{ type: "text", text: "進行中" }] } },
  ];
  fs.writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const env = { ...clean(), HERDR_ENV: "1", HERDR_PANE_ID: "w3:p1", HERDR_WORKSPACE_ID: "w3", HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: dir, FAKE_HERDR_TRANSCRIPTS: projects, CLAUDE_PROJECTS_DIR: projects, AUTO_HANDOFF_HOME: home, CLAUDE_CONFIG_DIR: path.join(dir, "claude"), WORKTREE_CONSOLE_HOME: path.join(dir, "console"), AUTO_HANDOFF_POLL_MS: "10", AUTO_HANDOFF_DELIVER_MS: "500", AUTO_HANDOFF_FIRST_TURN_MS: "500", AUTO_HANDOFF_GOAL_MS: "500" };
  const stop = () => spawnSync(process.execPath, [autoHandoff, "stop"], { input: JSON.stringify({ session_id: "sess-h", transcript_path: transcript, cwd: app(), permission_mode: "acceptEdits" }), encoding: "utf8", env });
  assert.match(JSON.parse(stop().stdout).decision, /block/);
  fs.mkdirSync(path.join(home, "notes"), { recursive: true });
  fs.writeFileSync(path.join(home, "notes", "sess-h.md"), "# 交棒說明\n");
  const res = stop();
  assert.equal(res.stdout, "", res.stdout + res.stderr);
  const event = JSON.parse(fs.readFileSync(path.join(home, "events", "sess-h.json"), "utf8"));
  assert.deepEqual([event.status, event.oldHandle, event.oldPaneKey], ["done", "w3:p1", "w3:p1"]);
  const sends = fs.readFileSync(path.join(dir, "sends.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  assert.match(sends[0].text, /接手交棒/);
  assert.equal(sends[1].text, `/goal ${GOAL}`);
  const calls = fs.readFileSync(path.join(dir, "calls.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const start = calls.find((c) => c[0] === "agent" && c[1] === "start");
  assert.deepEqual(start.slice(-3), ["--", "--permission-mode", "acceptEdits"]);
  assert.equal(calls.find((c) => c[0] === "tab")[3], "w3");
  for (let i = 0; i < 100 && JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")).panes.some((p) => p.pane_id === "w3:p1"); i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")).panes.some((p) => p.pane_id === "w3:p1"), false, "舊分頁關掉");
});

test("auto-handoff hook 在 Orca、herdr、Herdr app 以外：說明只支援這三種，並附交棒說明路徑", () => {
  const dir = fs.mkdtempSync(path.join(tmp, "ah-none-"));
  const home = path.join(dir, "handoff");
  fs.mkdirSync(path.join(home, "notes"), { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ enabled: true }));
  const transcript = path.join(dir, "t.jsonl");
  fs.writeFileSync(transcript, JSON.stringify({ type: "assistant", message: { role: "assistant", model: "claude-haiku-4-5", usage: { input_tokens: 150000 }, content: [{ type: "text", text: "x" }] } }) + "\n");
  const env = { ...clean(), AUTO_HANDOFF_HOME: home, CLAUDE_CONFIG_DIR: path.join(dir, "claude"), WORKTREE_CONSOLE_HOME: path.join(dir, "console") };
  const stop = () => spawnSync(process.execPath, [autoHandoff, "stop"], { input: JSON.stringify({ session_id: "sess-n", transcript_path: transcript, cwd: dir }), encoding: "utf8", env });
  stop();
  fs.writeFileSync(path.join(home, "notes", "sess-n.md"), "# 說明\n");
  const msg = JSON.parse(stop().stdout).systemMessage;
  assert.match(msg, /只支援 Orca、herdr 與 Herdr app/);
  assert.ok(msg.includes(path.join(home, "notes", "sess-n.md")));
});

test("transcriptState：選單、工具結果、回完話、被中斷、還沒下指令", () => {
  assert.equal(transcriptState([user("a"), call("t", "AskUserQuestion", { questions: MENU })]).pending.name, "AskUserQuestion");
  assert.equal(transcriptState([user("a"), call("t", "Bash", {}), result("t")]).phase, "running");
  assert.equal(transcriptState([user("a"), said("好")]).phase, "replied");
  assert.equal(transcriptState([user("a"), said("想一下", 1, null)]).phase, "running");
  assert.equal(transcriptState([user("a"), call("t", "Bash", {}), result("t"), user("[Request interrupted by user]", 3)]).phase, "replied");
  assert.equal(transcriptState([{ type: "attachment" }]).phase, "fresh");
  assert.equal(transcriptState([said("x")], { truncated: true }).phase, "replied");
});

test("待回覆與專注排隊：⚠️ 排在 🔐 前面", () => {
  const entries = [
    { key: "a", paneKey: "a", kind: "permission", since: 1, item: {} },
    { key: "b", paneKey: "b", kind: "anomaly", since: 5, item: {} },
    { key: "c", paneKey: "c", kind: "waiting", since: 0, item: {} },
  ];
  const view = focusStep(emptyFocus(), entries, 10);
  assert.deepEqual([view.current.key, ...view.queue.map((e) => e.key)], ["b", "a", "c"]);
  const row = (tag, kind) => ({ label: tag, repo: "r", stage: "實作中", sessions: [{ n: null, paneKey: tag, status: { kind, text: "", tool: "Bash", input: "x" }, agent: { state: kind === "anomaly" ? "anomaly" : "blocked" } }] });
  assert.deepEqual(pendingItems([row("P", "permission"), row("A", "anomaly")]).map((x) => x.tag), ["A", "P"]);
});

// linear.mjs: the key comes from a fake `security`, the API is a local server; nothing may print the key.
const SECRET = "lin_api_TOPSECRET_123";

function linearEnv(dir, { key = true } = {}) {
  const security = path.join(dir, "security");
  fs.writeFileSync(security, key ? `#!/bin/sh\necho "$@" >> "${dir}/security-args"\necho ${SECRET}\n` : "#!/bin/sh\nexit 44\n");
  const pbcopy = path.join(dir, "pbcopy");
  fs.writeFileSync(pbcopy, `#!/bin/sh\ncat > "${dir}/clipboard"\n`);
  fs.chmodSync(security, 0o755);
  fs.chmodSync(pbcopy, 0o755);
  return { ...clean(), SECURITY_BIN: security, PBCOPY_BIN: pbcopy };
}

function runLinear(args, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(scripts, "linear.mjs"), ...args], { env });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("close", (code) => resolve({ code, out: out.trim(), err }));
  });
}

test("linear.mjs：鑰匙圈沒有 key 時報錯、用 pbcopy 複製設定指令，輸出不含 key", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "lin-"));
  const res = await runLinear(["issue", "PROJ-1"], linearEnv(dir, { key: false }));
  assert.equal(res.code, 1);
  assert.match(res.out, /鑰匙圈裡沒有 Linear API key/);
  assert.match(res.out, /設定指令已用 pbcopy 複製到剪貼簿/);
  assert.equal(fs.readFileSync(path.join(dir, "clipboard"), "utf8"), 'security add-generic-password -U -s worktree-console-linear -a "$USER" -w');
  const json = await runLinear(["todo", "--json"], linearEnv(dir, { key: false }));
  assert.deepEqual(JSON.parse(json.out).error.code, "linear_key_missing");
});

test("linear.mjs：key 只放在 API 請求的標頭，issue 帶母票與子票、todo 只留排進 cycle 的", async () => {
  const dir = fs.mkdtempSync(path.join(tmp, "lin-"));
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      seen.push({ auth: req.headers.authorization, body: JSON.parse(body) });
      const q = JSON.parse(body).query;
      const data = q.includes("viewer")
        ? { viewer: { assignedIssues: { nodes: [{ identifier: "PROJ-9", title: "[FE] a", cycle: { number: 3 }, labels: { nodes: [{ name: "x" }] }, state: { name: "Todo" } }, { identifier: "PROJ-8", title: "b", cycle: null, labels: { nodes: [] }, state: { name: "Todo" } }] } } }
        : { issue: { identifier: "PROJ-7", title: "子票", branchName: "chris/proj-7-x", state: { name: "Todo" }, parent: { identifier: "PROJ-6", title: "母票", branchName: "chris/proj-6-y" }, children: { nodes: [] }, labels: { nodes: [] }, description: "內容" } };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ data }));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const env = { ...linearEnv(dir), LINEAR_API_URL: `http://127.0.0.1:${server.address().port}/graphql` };
  try {
    const issue = await runLinear(["issue", "proj-7"], env);
    assert.equal(issue.code, 0, issue.out + issue.err);
    assert.match(issue.out, /^PROJ-7 子票/);
    assert.match(issue.out, /母票：PROJ-6 母票（branch chris\/proj-6-y）/);
    const todo = JSON.parse((await runLinear(["todo", "--json"], env)).out);
    assert.deepEqual(todo.issues.map((i) => i.identifier), ["PROJ-9"]);
    assert.deepEqual(todo.issues[0].labels, [{ name: "x" }]);
    assert.ok(seen.every((s) => s.auth === SECRET));
    assert.equal(seen[0].body.variables.id, "PROJ-7");
    assert.ok(![issue.out, issue.err].some((t) => t.includes(SECRET)));
    assert.ok(!fs.readFileSync(path.join(dir, "security-args"), "utf8").includes(SECRET), "key 不在指令參數裡");
  } finally {
    server.close();
  }
});

const tabsOf = (w) => [...new Map(w.state().panes.map((p) => [p.tab_id, w.state().tabLabels?.[p.tab_id] ?? p.label ?? "1"])).entries()];
const startArgs = (w) => w.calls().filter((c) => c[0] === "agent" && c[1] === "start").map((c) => (c.includes("--") ? c.slice(c.indexOf("--") + 1) : []));
const nameIn = (argv) => (argv.includes("--name") ? argv[argv.indexOf("--name") + 1] : null);

function watchOnce(w, extra = {}) {
  const res = spawnSync(process.execPath, [path.join(scripts, "watch.mjs")], {
    encoding: "utf8",
    env: { ...w.base, WATCH_INTERVAL_MS: "10", WATCH_TIMEOUT_MS: "0", WATCH_PGREP_PATTERN: `no-such-watcher-${process.pid}`, ...extra },
  });
  return { code: res.status, out: res.stdout.trim(), err: res.stderr };
}

function asConsole(w, status = "done") {
  const s = w.state();
  s.agents.push({ agent: "claude", name: "console", pane_id: "w1:p1", cwd: app(), agent_status: status });
  fs.writeFileSync(path.join(w.dir, "state.json"), JSON.stringify(s));
  fs.mkdirSync(w.home, { recursive: true });
  fs.writeFileSync(path.join(w.home, "consoles.json"), JSON.stringify(["w1:p1"]));
}

test("session 名稱：開工、open、move、需求訪談交棒、臨時分頁開的 claude 都帶 --name，分頁也都有名稱，新工作區的第一個分頁不留數字", () => {
  const w = world([{ cwd: wt("proj-201-menu"), status: "done", session: "s" }], { transcripts: { s: { cwd: wt("proj-201-menu"), entries: [user("訪談"), said("定稿完成")] } }, workspaces: [{ workspace_id: "w1", label: "worktree-console" }] });
  const target = path.join(tmp, "herdr-wt", "app", "proj-310");
  const ok = (args) => {
    const res = w.run(args);
    assert.equal(res.code, 0, `${args[0]}: ${res.out}${res.err}`);
  };
  ok(["start", "--repo", app(), "--branch", "feat/proj-310", "--dir", "proj-310", "--ticket", "PROJ-310", "--path", target, "--", "PROJ-310 做"]);
  ok(["open", "--path", wt("proj-205-idle")]);
  const file = path.join(w.dir, "goal.txt");
  fs.writeFileSync(file, "/goal 做完 PROJ-201");
  ok(["handoff", "--path", wt("proj-201-menu"), "--from", "w1:p2", "--file", file]);
  // The fake screen has no input box, so delivery fails; the tab is already open by then.
  w.run(["ask-tab", "--repo", app(), "--title", "問一下", "PROJ-310", "--", "這是什麼？"]);
  assert.deepEqual(startArgs(w).map(nameIn), ["PROJ-310", "PROJ-205", "PROJ-201", "PROJ-310-ask"]);
  const opened = w.state().panes.filter((p) => p.pane_id !== "w1:p1" && p.pane_id !== "w1:p2").map((p) => p.tab_id);
  const labels = new Map(tabsOf(w));
  assert.ok(opened.length >= 4);
  for (const tab of opened) assert.doesNotMatch(labels.get(tab), /^\d+$/, `分頁 ${tab} 名稱是 ${labels.get(tab)}`);
  assert.ok(w.calls().some((c) => c[0] === "workspace" && c[1] === "create"), "第一次開在 app 的工作區");
  assert.ok(w.calls().some((c) => c[0] === "tab" && c[1] === "rename"), "新工作區的第一個分頁改名");

  const moved = stray();
  assert.equal(moved.run(["move", "--repo", app(), "PROJ-205"], { MOVE_CHECK_MS: "0" }).code, 0);
  assert.equal(nameIn(startArgs(moved)[0]), "PROJ-205");
});

test("暫存 session（herdr）：「問：」沒指定 repo 開在中控台的 repo，「問 <repo>：」開在指定 repo；可以給名稱，claude 與分頁都帶名稱", () => {
  const api = path.join(tmp, "api");
  if (!fs.existsSync(api)) {
    sh(tmp, "clone", "-q", "remote.git", "api");
  }
  const w = world([], { workspaces: [{ workspace_id: "w1", label: "app" }] });
  const env = { FAKE_HERDR_TRANSCRIPTS: path.join(w.dir, "projects") };
  const res = w.run(["ask", "--repo", app(), "--nickname", "docs", "--title", "查文件", "--", "README 在講什麼？"], env);
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(res.out, "[docs] 已開暫存 worktree（app），問題已送出");
  assert.doesNotMatch(res.out, /目前只支援 Orca/);
  const rec = JSON.parse(fs.readFileSync(path.join(w.home, "disposable.json"), "utf8"));
  assert.deepEqual([rec[0].repo, rec[0].branch, rec[0].source, rec[0].kind], ["app", "ask-docs", "herdr", "worktree"]);
  assert.equal(nameIn(startArgs(w)[0]), "docs");
  assert.equal(w.sends().at(-1).text, "README 在講什麼？");

  w.run(["board", "--repo", api]);
  const named = w.run(["ask", "--repo", app(), "--target", "api", "--name", "api-q1", "--title", "查 api", "--", "api 怎麼啟動？"], env);
  assert.equal(named.code, 0, named.out + named.err);
  assert.equal(named.out, "[api-q1] 已開暫存 worktree（api），問題已送出");
  assert.equal(nameIn(startArgs(w)[1]), "api-q1");
  assert.match(w.run(["board", "--repo", app()]).out, /\| api-q1 \|/);
  const bad = w.run(["ask", "--repo", app(), "--name", "Bad Name", "--title", "x", "--", "x？"], env);
  assert.deepEqual([bad.code, bad.out], [1, "[Bad Name] 不能用：名稱只收英文小寫、數字、-，2～20 字元"]);
});

test("命名：開工時給名稱，看板、待回覆、專注卡片顯示名稱，詳情仍看得到票號；用名稱或票號都指揮得到", () => {
  const w = world([]);
  const target = path.join(tmp, "herdr-wt", "app", "proj-320");
  const res = w.run(["start", "--repo", app(), "--branch", "feat/proj-320", "--dir", "proj-320", "--ticket", "PROJ-320", "--name", "login-fix", "--path", target, "--", "PROJ-320 修登入"], { FAKE_HERDR_TRANSCRIPTS: path.join(w.dir, "projects") });
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(nameIn(startArgs(w)[0]), "login-fix");
  const board = w.run(["board", "--repo", app()]).out;
  assert.match(board, /\| ⏸ 回覆完畢 \| login-fix \|/);
  assert.doesNotMatch(board, /\| PROJ-320 \|/);
  assert.match(board, /📋 待回覆[\s\S]*\| login-fix \|/);
  const detail = w.run(["detail", "--repo", app(), "login-fix"]).out;
  assert.match(detail, /^\[login-fix\] 詳情/);
  assert.match(detail, /票號：PROJ-320/);
  assert.equal(JSON.parse(w.run(["resolve", "--repo", app(), "login-fix"]).out).rows[0].tag, "login-fix");
  assert.equal(JSON.parse(w.run(["resolve", "--repo", app(), "PROJ-320"]).out).rows[0].tag, "login-fix");
  asConsole(w);
  const focus = w.run(["focus"]).out;
  assert.match(focus, /"tag":"login-fix"/, "專注橫條與卡片用名稱");
  assert.doesNotMatch(focus, /"tag":"PROJ-320"/);
});

test("改名：格式不對或撞名就拒絕並說原因；成功後看板、herdr 分頁換新名稱，停著的 session 立刻送 /rename，執行中的等它停下由 watcher 送", () => {
  const w = world([
    { cwd: wt("proj-205-idle"), status: "done", session: "s-done" },
    { cwd: wt("proj-204-unknown"), status: "working", session: "s-busy" },
  ], { transcripts: { "s-done": DONE, "s-busy": { cwd: wt("proj-204-unknown"), entries: [user("做事")] } } });
  const bad = (name, why) => {
    const res = w.run(["rename", "--repo", app(), "PROJ-205", name]);
    assert.deepEqual([res.code, res.out], [1, `[${name}] 不能用：${why}`], name);
  };
  const FORMAT = "名稱只收英文小寫、數字、-，2～20 字元";
  for (const name of ["Login", "登入", "two words", "a".repeat(21), "x"]) bad(name, FORMAT);
  bad("app", "和 repo「app」同名");
  bad("proj-204", "和既有的名稱或代號「PROJ-204」重複");
  assert.equal(w.run(["rename", "--repo", app(), "PROJ-205", "a".repeat(20)]).code, 0, "20 字元可以");

  const ok = w.run(["rename", "--repo", app(), "PROJ-205", "idle-run"]);
  assert.equal(ok.code, 0, ok.out + ok.err);
  assert.equal(ok.out, `[idle-run] 已改名：${"a".repeat(20)} → idle-run`, "停著的 session 不必等");
  assert.match(w.run(["board", "--repo", app()]).out, /\| idle-run \|/);
  assert.deepEqual(w.sends().filter((s) => s.text?.startsWith("/rename")).map((s) => [s.pane, s.text]), [["w1:p2", `/rename ${"a".repeat(20)}`], ["w1:p2", "/rename idle-run"]]);
  assert.equal(new Map(tabsOf(w)).get("w1:t2"), "idle-run");
  assert.equal(JSON.parse(w.run(["resolve", "--repo", app(), "idle-run"]).out).rows[0].handle, "w1:p2", "用新名稱指揮得到");

  const busy = w.run(["rename", "--repo", app(), "PROJ-204", "busy-one"]);
  assert.equal(busy.code, 0, busy.out);
  assert.match(busy.out, /busy-one 還沒停下，Claude Code session 名稱等它停下再改/);
  assert.equal(new Map(tabsOf(w)).get("w1:t3"), "busy-one", "分頁名稱立刻換");
  assert.equal(w.sends().filter((s) => s.text === "/rename busy-one").length, 0, "執行中不送");
  watchOnce(w);
  assert.equal(w.sends().filter((s) => s.text === "/rename busy-one").length, 0, "還在跑，watcher 也不送");
  const s = w.state();
  s.agents.find((a) => a.pane_id === "w1:p3").agent_status = "done";
  fs.writeFileSync(path.join(w.dir, "state.json"), JSON.stringify(s));
  fs.appendFileSync(path.join(claudeProjectDirIn(w, wt("proj-204-unknown")), "s-busy.jsonl"), `${JSON.stringify(said("做完了。"))}\n`);
  watchOnce(w);
  watchOnce(w);
  assert.deepEqual(w.sends().filter((x) => x.text === "/rename busy-one").map((x) => x.pane), ["w1:p3"], "停下後只送一次");
});

test("watcher：純數字的分頁補上名稱（使用者名稱、票號、branch），已有名稱的不改，中控台自己的分頁叫 console", () => {
  const w = world([
    { cwd: wt("proj-201-menu"), status: "done", session: "a" },
    { cwd: wt("nick-task"), status: "done", session: "b" },
    { cwd: wt("proj-205-idle"), status: "done", session: "c" },
    { cwd: wt("proj-204-unknown"), status: "done", session: "d" },
  ]);
  asConsole(w);
  const s = w.state();
  s.tabLabels = { "w1:t5": "keep-me" };
  fs.writeFileSync(path.join(w.dir, "state.json"), JSON.stringify(s));
  fs.writeFileSync(path.join(w.home, "nicknames.json"), JSON.stringify({ [wt("proj-205-idle")]: { name: "my-name", branch: "feat/proj-205-idle", repo: "app" } }));
  watchOnce(w);
  const labels = new Map(tabsOf(w));
  assert.deepEqual(
    ["w1:t1", "w1:t2", "w1:t3", "w1:t4", "w1:t5"].map((t) => labels.get(t)),
    ["console", "PROJ-201", "feat/nick-task", "my-name", "keep-me"],
  );
});

test("remote control：中控台停下後 watcher 只對中控台自己送一次 /remote-control，子 session 不送；換成新的中控台 session 再送一次", () => {
  const w = world([{ cwd: wt("proj-205-idle"), status: "done", session: "c" }]);
  asConsole(w, "working");
  watchOnce(w, { CLAUDE_CODE_SESSION_ID: "console-1" });
  assert.equal(w.sends().filter((x) => x.text === "/remote-control").length, 0, "中控台還在跑就不送");
  const s = w.state();
  s.agents.find((a) => a.pane_id === "w1:p1").agent_status = "done";
  fs.writeFileSync(path.join(w.dir, "state.json"), JSON.stringify(s));
  watchOnce(w, { CLAUDE_CODE_SESSION_ID: "console-1" });
  watchOnce(w, { CLAUDE_CODE_SESSION_ID: "console-1" });
  assert.deepEqual(w.sends().filter((x) => x.text === "/remote-control").map((x) => [x.pane, x.via]), [["w1:p1", "prompt"]]);
  watchOnce(w, { CLAUDE_CODE_SESSION_ID: "console-2" });
  assert.deepEqual(w.sends().filter((x) => x.text === "/remote-control").map((x) => x.pane), ["w1:p1", "w1:p1"], "自動交棒換手後的新中控台也開");

  const child = world([{ cwd: wt("proj-205-idle"), status: "done", session: "c" }]);
  watchOnce(child, { CLAUDE_CODE_SESSION_ID: "not-console" });
  assert.equal(child.sends().filter((x) => x.text === "/remote-control").length, 0, "不是中控台的 watcher 不送");
});

test("auto-handoff hook 在 herdr：子 session 的新分頁沿用舊分頁名稱與 --name，中控台的新分頁叫 console", () => {
  for (const [isConsole, label, want] of [[false, "PROJ-9", "PROJ-9"], [true, "1", "console"]]) {
    const dir = fs.mkdtempSync(path.join(tmp, "ah-name-"));
    const projects = path.join(dir, "projects");
    fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ panes: [{ pane_id: "w3:p1", tab_id: "w3:t1", workspace_id: "w3", cwd: app(), label }], agents: [] }));
    const home = path.join(dir, "handoff");
    fs.mkdirSync(path.join(home, "notes"), { recursive: true });
    fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ enabled: true, ratio: 0.4 }));
    const consoleHome = path.join(dir, "console");
    fs.mkdirSync(consoleHome, { recursive: true });
    if (isConsole) fs.writeFileSync(path.join(consoleHome, "consoles.json"), JSON.stringify(["w3:p1"]));
    const transcript = path.join(dir, "t.jsonl");
    fs.writeFileSync(transcript, JSON.stringify({ type: "assistant", message: { role: "assistant", model: "claude-haiku-4-5", stop_reason: "end_turn", usage: { input_tokens: 90000 }, content: [{ type: "text", text: "進行中" }] } }) + "\n");
    const env = { ...clean(), HERDR_ENV: "1", HERDR_PANE_ID: "w3:p1", HERDR_WORKSPACE_ID: "w3", HERDR_BIN: fakeHerdr, FAKE_HERDR_DIR: dir, FAKE_HERDR_TRANSCRIPTS: projects, CLAUDE_PROJECTS_DIR: projects, AUTO_HANDOFF_HOME: home, CLAUDE_CONFIG_DIR: path.join(dir, "claude"), WORKTREE_CONSOLE_HOME: consoleHome, WORKTREE_CONSOLE_LOG_DIR: path.join(dir, "log"), AUTO_HANDOFF_POLL_MS: "10", AUTO_HANDOFF_DELIVER_MS: "500" };
    const stop = () => spawnSync(process.execPath, [autoHandoff, "stop"], { input: JSON.stringify({ session_id: "sess-n", transcript_path: transcript, cwd: app() }), encoding: "utf8", env });
    stop();
    fs.writeFileSync(path.join(home, "notes", "sess-n.md"), "# 交棒說明\n");
    stop();
    const calls = fs.readFileSync(path.join(dir, "calls.log"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const tab = calls.find((c) => c[0] === "tab" && c[1] === "create");
    const start = calls.find((c) => c[0] === "agent" && c[1] === "start");
    assert.equal(tab[tab.indexOf("--label") + 1], want);
    assert.equal(nameIn(start.slice(start.indexOf("--") + 1)), want);
  }
});
// The Stop hook's record of a session's last turn end, at second `n` of the transcript clock.
const endTurn = (w, session, n) => {
  fs.mkdirSync(path.join(w.home, "turn-ends"), { recursive: true });
  fs.writeFileSync(path.join(w.home, "turn-ends", `${session}.json`), JSON.stringify({ at: Date.parse(ts(n)) }));
};
function claudeProjectDirIn(w, cwd) {
  const prev = process.env.CLAUDE_PROJECTS_DIR;
  process.env.CLAUDE_PROJECTS_DIR = w.base.CLAUDE_PROJECTS_DIR;
  try {
    return claudeProjectDir(cwd);
  } finally {
    if (prev === undefined) delete process.env.CLAUDE_PROJECTS_DIR;
    else process.env.CLAUDE_PROJECTS_DIR = prev;
  }
}
const boardRow = (out, tag) => out.split("\n").find((l) => l.includes(`| ${tag} |`)) ?? "";
const pendingOf = (out) => (out.split("### 📋 待回覆")[1] ?? "").split("\n").filter((l) => /^\| (?!狀態|---)/.test(l));
// What the focus band gets from `console.mjs focus`: the console's own pane is registered first.
function bandOf(w, extra = {}) {
  fs.mkdirSync(w.home, { recursive: true });
  fs.writeFileSync(path.join(w.home, "consoles.json"), JSON.stringify(["w1:p1"]));
  return JSON.parse(w.run(["focus"], extra).out);
}
const asked = (stop = "end_turn") => [user("改登入頁", 0), said("改好了，要 push 嗎？", 3, stop)];

test("Stop hook 還沒記下這一輪結束時，herdr 說 done／idle 也算執行中：看板、待回覆、橫條都不出題；記下後才出題", () => {
  for (const status of ["done", "idle"]) {
    const w = world([{ cwd: wt("proj-201-menu"), status, session: "s1" }], { transcripts: { s1: { cwd: wt("proj-201-menu"), entries: asked() } } });
    endTurn(w, "s1", 1);
    const out = w.run(["board", "--repo", app()]).out;
    assert.match(boardRow(out, "PROJ-201"), /🔄 執行中/, `${status}: ${out}`);
    assert.deepEqual(pendingOf(out), []);
    const band = bandOf(w);
    assert.equal(band.current, null, "橫條上沒有題目");
    assert.deepEqual(band.queue, [], "也不進排隊");
    assert.equal(band.sessions[0].status, "執行中");
    endTurn(w, "s1", 4);
    const after = w.run(["board", "--repo", app()]).out;
    assert.match(boardRow(after, "PROJ-201"), /💬 等待回應.*要 push 嗎？/, after);
    assert.match(bandOf(w).current ?? "", /^w1:p2@/, "這一輪結束後才出題");
  }
});

test("讀不到 Stop hook 紀錄時：herdr 說停了而且對話紀錄最後一筆結束這一輪才算停下，紀錄還在跑就是執行中", () => {
  const run = (entries, status = "done") =>
    world([{ cwd: wt("proj-205-idle"), status, session: "s" }], { transcripts: { s: { cwd: wt("proj-205-idle"), entries } } }).run(["board", "--repo", app()]).out;
  assert.match(boardRow(run([user("跑測試"), said("測試全過。", 3)]), "PROJ-205"), /⏸ 回覆完畢.*測試全過/);
  assert.match(boardRow(run([user("跑測試"), said("先看一下", 1, null)]), "PROJ-205"), /🔄 執行中/, "最後一則還沒結束");
  assert.match(boardRow(run([user("跑測試"), call("t1", "Bash", { command: "npm test" }), result("t1")], "idle"), "PROJ-205"), /🔄 執行中/, "工具結果之後模型還沒回");
  assert.match(boardRow(run([user("跑測試"), said("先看一下", 1, null), user("[Request interrupted by user]", 2)]), "PROJ-205"), /⏸ 回覆完畢/, "被中斷就算停了");
});

test("被中斷的一輪沒有 Stop hook 紀錄，舊紀錄不會讓它一直顯示執行中", () => {
  const w = world([{ cwd: wt("proj-205-idle"), status: "idle", session: "s" }], {
    transcripts: { s: { cwd: wt("proj-205-idle"), entries: [user("a", 0), said("好了。", 1), user("再改", 2), said("改到一半", 3, null), user("[Request interrupted by user]", 4)] } },
  });
  endTurn(w, "s", 1);
  assert.match(boardRow(w.run(["board", "--repo", app()]).out, "PROJ-205"), /⏸ 回覆完畢/);
});

// SARA-6299's notification: written 13ms after the Stop hook's end, sent to the transcript only, no new turn.
const NOTICE =
  '<task-notification>\n<task-id>a82e1658015008935</task-id>\n<tool-use-id>toolu_01827brcW71qnwvoBfjsJtaP</tool-use-id>\n<status>completed</status>\n<summary>Agent "Scout feedback for import wizard" finished</summary>\n</task-notification>';
const noticeOnly = (at) => ({
  type: "user",
  isSidechain: false,
  timestamp: new Date(at).toISOString(),
  message: { role: "user", content: NOTICE },
  permissionMode: "auto",
  origin: { kind: "task-notification", producer: "session-task", runId: "0mveo9r0w-7b8a2fed" },
  promptSource: "system",
  queueSkipAttachments: true,
  queueTranscriptOnly: true,
  version: "2.1.303",
});
const noticeTurn = (at) => ({ ...noticeOnly(at), queueTranscriptOnly: undefined, origin: { kind: "task-notification", producer: "session-task" }, turnOrigin: "task_notification" });
const compactSummary = (at) => ({ type: "user", isSidechain: false, timestamp: new Date(at).toISOString(), message: { role: "user", content: "This session is being continued from a previous conversation that ran out of context." }, isVisibleInTranscriptOnly: true, isCompactSummary: true });

test("queueTranscriptOnly：只寫紀錄的通知不算這一輪的最後一筆，phase 與 at 照舊", () => {
  const late = Date.parse(ts(3)) + 13;
  assert.equal(turnEntry(noticeOnly(late)), null);
  assert.deepEqual(turnEntry(noticeTurn(late)), { at: late, stopped: false });
  const plain = transcriptState(asked());
  const t = transcriptState([...asked(), noticeOnly(late)]);
  assert.deepEqual(t.turn, { at: Date.parse(ts(3)), stopped: false });
  assert.equal(t.at, late);
  assert.equal(t.phase, transcriptState([...asked(), noticeTurn(late)]).phase);
  assert.equal(plain.phase, "replied");
});

test("isCompactSummary：壓縮摘要不算這一輪的最後一筆", () => {
  const late = Date.parse(ts(3)) + 55 * 60_000;
  assert.equal(turnEntry(compactSummary(late)), null);
  assert.deepEqual(transcriptState([...asked(), compactSummary(late)]).turn, { at: Date.parse(ts(3)), stopped: false });
});

test("Stop hook 結束後 13ms 才寫進只寫紀錄的通知：herdr 說停了，看板不是執行中；會開新一輪的通知照舊是執行中", () => {
  const late = Date.parse(ts(3)) + 13;
  for (const [entry, busy] of [[noticeOnly(late), false], [noticeTurn(late), true]]) {
    const w = world([{ cwd: wt("proj-201-menu"), status: "done", session: "s1" }], { transcripts: { s1: { cwd: wt("proj-201-menu"), entries: [...asked(), entry] } } });
    endTurn(w, "s1", 3);
    const row = boardRow(w.run(["board", "--repo", app()]).out, "PROJ-201");
    if (busy) assert.match(row, /🔄 執行中/, row);
    else assert.doesNotMatch(row, /🔄 執行中/, row);
  }
});

test("閒置時自動壓縮：Stop hook 結束 55 分鐘後才寫進的壓縮摘要不讓看板顯示執行中；一輪中途壓縮、還沒新回覆時照舊是執行中", () => {
  const idle = world([{ cwd: wt("proj-201-menu"), status: "idle", session: "s1" }], {
    transcripts: { s1: { cwd: wt("proj-201-menu"), entries: [...asked(), compactSummary(Date.parse(ts(3)) + 55 * 60_000)] } },
  });
  endTurn(idle, "s1", 3);
  assert.doesNotMatch(boardRow(idle.run(["board", "--repo", app()]).out, "PROJ-201"), /🔄 執行中/);
  const mid = world([{ cwd: wt("proj-201-menu"), status: "done", session: "s1" }], {
    transcripts: { s1: { cwd: wt("proj-201-menu"), entries: [user("a", 0), said("好了。", 1), user("再改", 2), call("t1", "Bash", { command: "npm test" }, 3), result("t1", 4), compactSummary(Date.parse(ts(5)))] } },
  });
  endTurn(mid, "s1", 1);
  assert.match(boardRow(mid.run(["board", "--repo", app()]).out, "PROJ-201"), /🔄 執行中/);
});

test("選單與授權框不等 Stop hook：Stop hook 紀錄還是上一輪的，跳出來就立刻顯示 💬／🔐", () => {
  const w = world(
    [
      { cwd: wt("proj-201-menu"), status: "blocked", session: "m" },
      { cwd: wt("proj-202-perm"), status: "blocked", session: "p" },
    ],
    {
      transcripts: {
        m: { cwd: wt("proj-201-menu"), entries: [user("挑顏色", 0), said("先想想", 1, "tool_use"), call("t1", "AskUserQuestion", { questions: MENU }, 2)] },
        p: { cwd: wt("proj-202-perm"), entries: [user("建資料夾", 0), call("t2", "Bash", { command: "mkdir -p /tmp/x" }, 2)] },
      },
    },
  );
  endTurn(w, "m", 0);
  endTurn(w, "p", 0);
  const out = w.run(["board", "--repo", app()]).out;
  assert.match(boardRow(out, "PROJ-201"), /💬 等待回應.*要用哪個色？/);
  assert.match(boardRow(out, "PROJ-202"), /🔐 等待授權.*mkdir -p \/tmp\/x/);
});

test("選單前緊接的回覆文字（含表格）印在按 9 的回報裡、選項表之前；隔了別的工具呼叫或沒有回覆文字就只有選項表", () => {
  const table = ["| 方案 | 成本 |", "| --- | --- |", "| 紅 | 低 |", "| 藍 | 高 |"];
  const lead = ["兩個方案比較：", "", ...table].join("\n");
  const menu = (entries) => {
    const w = world([{ cwd: wt("proj-201-menu"), status: "blocked", session: "m" }], { transcripts: { m: { cwd: wt("proj-201-menu"), entries } } });
    return w.run(["detail", "--repo", app(), "PROJ-201"]).out.split("\n");
  };
  const lines = menu([user("挑顏色", 0), said("更早的話", 1, "tool_use"), call("t0", "Bash", {}, 1), result("t0", 1), said(lead, 2, "tool_use"), call("t1", "AskUserQuestion", { questions: MENU }, 3)]);
  const at = lines.indexOf(table[0]);
  assert.deepEqual(lines.slice(at, at + table.length), table, lines.join("\n"));
  assert.ok(lines.indexOf("> 兩個方案比較：") < at, lines.join("\n"));
  assert.ok(at < lines.findIndex((l) => l.includes("要用哪個色？")), "回覆文字在選項表之前");
  assert.ok(!lines.some((l) => l.includes("更早的話")), "不往前收更早的訊息");
  for (const entries of [
    [user("挑顏色", 0), call("t1", "AskUserQuestion", { questions: MENU }, 2)],
    [user("挑顏色", 0), said(lead, 1, "tool_use"), call("t0", "Bash", {}, 1), result("t0", 1), call("t1", "AskUserQuestion", { questions: MENU }, 2)],
  ]) {
    const only = menu(entries);
    assert.equal(only.indexOf(table[0]), -1, only.join("\n"));
    const head = only.findIndex((l) => l.startsWith("### "));
    assert.deepEqual(only.slice(head + 2, head + 3), ["> **顏色**　要用哪個色？"], only.join("\n"));
  }
  assert.equal(transcriptState([user("a"), said("看表", 1, "tool_use"), call("t", "AskUserQuestion", { questions: MENU })]).pending.lead, "看表");
});

test("herdr 新開的分頁還沒有對話紀錄、herdr 回 unknown：先顯示執行中，持續 30 秒以上仍讀不到才判 ⚠️", () => {
  const w = world([{ cwd: wt("proj-204-unknown"), status: "unknown", session: "new" }]);
  const slow = { HERDR_GRACE_MS: "30000" };
  const first = w.run(["board", "--repo", app()], slow).out;
  assert.match(boardRow(first, "PROJ-204"), /🔄 執行中/, first);
  assert.doesNotMatch(first, /⚠️/);
  assert.match(boardRow(w.run(["board", "--repo", app()], slow).out, "PROJ-204"), /🔄 執行中/, "30 秒內再讀仍是執行中");
  const grace = path.join(w.home, "herdr-grace.json");
  fs.writeFileSync(grace, JSON.stringify({ "w1:p2": { since: Date.now() - 31_000 } }));
  assert.match(boardRow(w.run(["board", "--repo", app()], slow).out, "PROJ-204"), /⚠️ session 異常/, "超過 30 秒才判異常");
  const file = path.join(w.base.CLAUDE_PROJECTS_DIR, "x", "new.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [user("開工", 0), said("做好了。", 1)].map((e) => JSON.stringify(e)).join("\n") + "\n");
  assert.match(boardRow(w.run(["board", "--repo", app()], slow).out, "PROJ-204"), /⏸ 回覆完畢/, "紀錄出現後照紀錄分類");
  assert.deepEqual(JSON.parse(fs.readFileSync(grace, "utf8")), {}, "等待紀錄清掉");
});

test("對話紀錄停在還沒回覆的選單：herdr 回 working、idle、done、blocked 都判 💬 選單並列出選項，回 b 走選單代答", () => {
  for (const status of ["working", "idle", "done", "blocked"]) {
    const w = world([{ cwd: wt("proj-201-menu"), status, session: "m" }], {
      transcripts: { m: { cwd: wt("proj-201-menu"), entries: [user("挑顏色"), call("t1", "AskUserQuestion", { questions: MENU })] } },
    });
    const out = w.run(["board", "--repo", app()]).out;
    assert.match(boardRow(out, "PROJ-201"), /💬 等待回應.*要用哪個色？/, `${status}: ${out}`);
    assert.ok(pendingOf(out).some((l) => /PROJ-201.*a 紅／b 藍／其他/.test(l)), `${status}: ${pendingOf(out).join("\n")}`);
    const res = w.run(["reply", "--", "PROJ-201 b"], { FAKE_HERDR_UNBLOCK: "1", AWAIT_INTERVAL_MS: "10" });
    assert.equal(res.out, "[PROJ-201] 已選擇：顏色→藍", `${status}: ${res.out}${res.err}`);
    assert.deepEqual(w.sends().filter((s) => s.via === "send-keys").map((s) => s.keys.join(" ")), ["2"], status);
  }
});

test("herdr 回 blocked 但對話紀錄還沒寫進那筆工具呼叫：30 秒內顯示執行中，紀錄跟上就照紀錄分類，超過 30 秒才判 ⚠️", () => {
  const slow = { HERDR_GRACE_MS: "30000" };
  const w = world([{ cwd: wt("proj-201-menu"), status: "blocked", session: "m" }], {
    transcripts: { m: { cwd: wt("proj-201-menu"), entries: [user("挑顏色", 0), said("我問一下", 1, null)] } },
  });
  const first = w.run(["board", "--repo", app()], slow).out;
  assert.match(boardRow(first, "PROJ-201"), /🔄 執行中/, first);
  assert.doesNotMatch(first, /⚠️/);
  const file = path.join(claudeProjectDirIn(w, wt("proj-201-menu")), "m.jsonl");
  fs.appendFileSync(file, `${JSON.stringify(call("t1", "AskUserQuestion", { questions: MENU }, 2))}\n`);
  assert.match(boardRow(w.run(["board", "--repo", app()], slow).out, "PROJ-201"), /💬 等待回應.*要用哪個色？/, "紀錄跟上就是選單");

  const late = world([{ cwd: wt("proj-201-menu"), status: "blocked", session: "m" }], {
    transcripts: { m: { cwd: wt("proj-201-menu"), entries: [user("挑顏色", 0), said("我問一下", 1, null)] } },
  });
  assert.match(boardRow(late.run(["board", "--repo", app()], slow).out, "PROJ-201"), /🔄 執行中/);
  fs.writeFileSync(path.join(late.home, "herdr-grace.json"), JSON.stringify({ "w1:p2": { since: Date.now() - 31_000 } }));
  assert.match(boardRow(late.run(["board", "--repo", app()], slow).out, "PROJ-201"), /⚠️ session 異常/, "超過 30 秒仍沒跟上才判異常");
});

test("同一輪「講一段 → 跑工具 → 再講一段」：回報包含上一則指令之後的所有文字；狀態看最後一段", () => {
  const entries = [
    user("舊指令", 0),
    said("舊回覆不該出現。", 1),
    user("改登入頁", 2),
    { ...said("我先看一下要改哪些檔，要不要也改註冊頁？", 3, "tool_use"), message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "text", text: "我先看一下要改哪些檔，要不要也改註冊頁？" }, { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] } },
    result("t1", 4),
    said("改好了，登入頁換成新版面。", 5),
  ];
  const w = world([{ cwd: wt("proj-205-idle"), status: "done", session: "s" }], { transcripts: { s: { cwd: wt("proj-205-idle"), entries } } });
  endTurn(w, "s", 6);
  const out = w.run(["board", "--repo", app()]).out;
  assert.match(boardRow(out, "PROJ-205"), /⏸ 回覆完畢.*改好了/, "前段的問句不算，最後一段沒有問句");
  const detail = w.run(["detail", "--repo", app(), "PROJ-205"]).out;
  assert.match(detail, /> 我先看一下要改哪些檔，要不要也改註冊頁？/);
  assert.match(detail, /> 改好了，登入頁換成新版面。/);
  assert.doesNotMatch(detail, /舊回覆/);
});

test("await-start：很長的首則指令在對話紀錄裡被包成貼上內容，仍算已開工（含 --interview）", () => {
  const long = `PROJ-201 訪談${"很長的需求說明，".repeat(200)}`;
  const pasted = user(`\n\n<pasted_content id="ab12">\n${long}\n</pasted_content id="ab12">\n`);
  const go = (entries, extra = []) => {
    const w = world([{ cwd: wt("proj-201-menu"), status: "working", session: "s" }], { transcripts: { s: { cwd: wt("proj-201-menu"), entries } } });
    return w.run(["await-start", "--path", wt("proj-201-menu"), "--expect", Array.from(long).slice(0, 40).join(""), "--timeout", "0", ...extra]);
  };
  const plain = go([pasted, call("t1", "Bash", { command: "git status" })]);
  assert.deepEqual([plain.code, plain.out], [0, "[PROJ-201] 已開工"]);
  const interview = go([pasted, call("t1", "Read", { file_path: "/Users/x/.config/worktree-console/prompt.md" })], ["--interview"]);
  assert.deepEqual([interview.code, interview.out], [0, "[PROJ-201] 已開工"]);
});

test("await-start --interview：herdr 讀 transcript 判定讀了 prompt.md、逾時與訪談未啟動", () => {
  const go = (status, entries) => {
    const w = world([{ cwd: wt("proj-201-menu"), status, session: "s" }], { transcripts: { s: { cwd: wt("proj-201-menu"), entries } } });
    return w.run(["await-start", "--path", wt("proj-201-menu"), "--expect", "PROJ-201 訪談", "--interview", "--timeout", "0"]);
  };
  const ask = user("PROJ-201 訪談需求");
  const cat = go("working", [ask, call("t1", "Bash", { command: "cat /Users/x/.config/worktree-console/prompt.md" })]);
  assert.deepEqual([cat.code, cat.out], [0, "[PROJ-201] 已開工"]);
  const read = go("working", [ask, call("t1", "Read", { file_path: "/Users/x/.config/worktree-console/prompt.md" })]);
  assert.deepEqual([read.code, read.out], [0, "[PROJ-201] 已開工"]);
  const late = go("working", [ask, call("t1", "Bash", { command: "git status" })]);
  assert.deepEqual([late.code, late.out], [1, "[PROJ-201] 未開工：逾時"]);
  const quiet = go("done", [ask, said("好了")]);
  assert.deepEqual([quiet.code, quiet.out], [1, "[PROJ-201] 未開工：需求訪談未啟動"]);
});
