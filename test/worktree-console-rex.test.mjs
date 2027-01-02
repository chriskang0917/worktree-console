import "./fixtures/isolate-env.mjs";
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { claudeProjectDir } from "../skills/worktree-console/scripts/lib.mjs";
import { UNSUPPORTED, terminalKind, terminals } from "../skills/worktree-console/scripts/terminals.mjs";
import { terminalOf } from "../hooks/auto-handoff.mjs";
import { terminalHandle as layoutHandle } from "../hooks/layout-check.mjs";
import { terminalTab, withoutTerminal } from "../hooks/terminal-env.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scripts = path.join(root, "skills", "worktree-console", "scripts");
const fakeRex = path.join(root, "test", "fixtures", "worktree-console", "fake-rex.mjs");
const consoleLog = path.join(root, "hooks", "console-log.mjs");
const autoHandoff = path.join(root, "hooks", "auto-handoff.mjs");
const gitEnv = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const clean = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ORCA_|HERDR_|HC_|REX_|TERM_PROGRAM|AUTO_HANDOFF_|CLAUDE_CODE_SESSION_ID)/.test(k)));
const id = (n) => `block:01a2d000-0000-7000-8000-${String(n).padStart(12, "0")}`;
const SELF = id(1);
const REX = { TERM_PROGRAM: "rex", REX_BLOCK: SELF };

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
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wtc-rex-")));
  sh(tmp, "init", "--bare", "-b", "main", "remote.git");
  sh(tmp, "clone", "-q", "remote.git", "app");
  fs.writeFileSync(path.join(app(), "README.md"), "hi\n");
  sh(app(), "add", ".");
  sh(app(), "commit", "-qm", "init");
  sh(app(), "push", "-q", "origin", "main");
  for (const name of ["proj-201-menu", "proj-202-perm", "proj-203-busy", "proj-204-done", "proj-205-idle", "proj-205-idle-two"]) sh(app(), "worktree", "add", "-q", "-b", `feat/${name}`, wt(name), "main");
});

after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const ts = (n) => new Date(Date.UTC(2026, 9, 31, 6, 0, n)).toISOString();
const user = (text, n = 0) => ({ type: "user", timestamp: ts(n), message: { role: "user", content: text } });
const said = (text, n = 1, stop = "end_turn") => ({ type: "assistant", timestamp: ts(n), message: { role: "assistant", stop_reason: stop, content: [{ type: "text", text }] } });
const call = (id, name, input, n = 1) => ({ type: "assistant", timestamp: ts(n), message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "tool_use", id, name, input }] } });
const result = (id, n = 2) => ({ type: "user", timestamp: ts(n), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });

// Rex with the console as block 1 in the session `console` and one claude tab per agent in the session `app`, as blocks 2, 3, ….
function world(agents, { transcripts = {}, screens = {}, sessions = null } = {}) {
  const dir = fs.mkdtempSync(path.join(tmp, "fake-"));
  const home = path.join(dir, "home");
  const projects = path.join(dir, "projects");
  const state = {
    seq: 100,
    sessions: sessions ?? [
      { id: "session:0", label: "console", active: "window:1", windows: [{ id: "window:1", label: "console", blocks: [SELF] }] },
      { id: "session:1", label: "app", active: "window:u", windows: [{ id: "window:u", label: "mine", blocks: [id(90)] }] },
    ],
    blocks: { [SELF]: { cwd: app(), agent: "claude", state: "working" }, [id(90)]: { cwd: app(), agent: null } },
  };
  const known = {};
  agents.forEach((a, i) => {
    const block = id(a.n ?? i + 2);
    const { cwd, state: st, session = null, ask = null, children = [] } = a;
    state.blocks[block] = { cwd, agent: "claude", state: st, session, ask, children };
    const s = state.sessions.find((x) => x.id === (a.in ?? "session:1"));
    s.windows.push({ id: `window:${a.n ?? i + 2}`, label: a.name ?? path.basename(cwd), blocks: [block] });
    if (session) known[block] = { sessionId: session, cwd };
  });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(state));
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, "rex-sessions.json"), JSON.stringify(known));
  for (const [session, { cwd, entries }] of Object.entries(transcripts)) {
    const prev = process.env.CLAUDE_PROJECTS_DIR;
    process.env.CLAUDE_PROJECTS_DIR = projects;
    const file = path.join(claudeProjectDir(cwd), `${session}.jsonl`);
    if (prev === undefined) delete process.env.CLAUDE_PROJECTS_DIR;
    else process.env.CLAUDE_PROJECTS_DIR = prev;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  }
  for (const [n, lines] of Object.entries(screens)) fs.writeFileSync(path.join(dir, `screen-${id(n).slice(-4)}.txt`), lines.join("\n") + "\n");
  const base = {
    ...clean(),
    ...REX,
    REX_BIN: fakeRex,
    FAKE_REX_DIR: dir,
    REX_POLL_MS: "5",
    REX_ENTER_MS: "0",
    REX_SETTLE_MS: "300",
    HERDR_BIN: "/usr/bin/false",
    XDG_CONFIG_HOME: path.join(dir, "config"),
    WORKTREE_CONSOLE_HOME: home,
    WORKTREE_CONSOLE_LOG_DIR: path.join(dir, "log"),
    CLAUDE_PROJECTS_DIR: projects,
    ANSWER_KEY_DELAY_MS: "0",
    SECURITY_BIN: "/usr/bin/false",
    AWAIT_INTERVAL_MS: "10",
    SEND_CHECK_MS: "0",
    SEND_CHECK_TRIES: "1",
    HERDR_GRACE_MS: "60000",
  };
  fs.mkdirSync(path.join(dir, "config", "herdr"), { recursive: true });
  fs.writeFileSync(path.join(dir, "config", "herdr", "config.toml"), `[worktrees]\ndirectory = "${path.join(dir, "worktrees")}"\n`);
  const run = (args, extra = {}) => {
    const res = spawnSync(process.execPath, [path.join(scripts, "console.mjs"), ...args], { encoding: "utf8", env: { ...base, ...extra } });
    return { code: res.status, out: res.stdout.trim(), err: res.stderr };
  };
  // One method of the Rex backend, called in its own process.
  const call = (method, args, extra = {}) => {
    const code = `import(${JSON.stringify(pathToFileURL(path.join(scripts, "terminals.mjs")).href)}).then((m) => console.log(JSON.stringify(m.terminals()[${JSON.stringify(method)}](...${JSON.stringify(args)}) ?? null)))`;
    const res = spawnSync(process.execPath, ["-e", code], { encoding: "utf8", env: { ...base, ...extra } });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout);
  };
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  return {
    dir,
    home,
    base,
    run,
    call,
    state: () => JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")),
    save: (s) => fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(s)),
    events: () => (fs.existsSync(path.join(dir, "log")) ? fs.readdirSync(path.join(dir, "log")).filter((f) => f.endsWith(".jsonl")).flatMap((f) => lines(path.join(dir, "log", f))) : []),
    calls: () => lines(path.join(dir, "calls.log")).map((c) => c.slice(1)),
    sends: () => lines(path.join(dir, "sends.jsonl")),
    typed: () => lines(path.join(dir, "typed.jsonl")),
    audit: () => lines(path.join(home, "herdr-audit.jsonl")),
  };
}

const opened = (w) => w.calls().filter((c) => c[0] === "new" || (c[0] === "window" && c[1] === "new"));
const windowsIn = (w, label) => w.state().sessions.filter((s) => s.label === label).flatMap((s) => s.windows);
const PERMISSION = { kind: "permission", msg: "approve Bash: mkdir -p /tmp/x" };
const QUESTION = { kind: "question", msg: "answer: 要用哪個色？" };
const PROMPT_SCREEN = ["⏺ Bash(mkdir -p /tmp/x)", "─".repeat(40), " Do you want to proceed?", " ❯ 1. Yes", "   2. No", " esc to cancel · tab to amend"];

// One session in each of the five states, as Rex reports them and their transcripts tell.
function five() {
  return world(
    [
      { cwd: wt("proj-201-menu"), state: "blocked", ask: QUESTION, session: "s-menu", name: "PROJ-201" },
      { cwd: wt("proj-202-perm"), state: "blocked", ask: PERMISSION, session: "s-perm", name: "PROJ-202" },
      { cwd: wt("proj-203-busy"), state: "working", session: "s-busy", name: "PROJ-203" },
      { cwd: wt("proj-204-done"), state: "done", session: "s-done", name: "PROJ-204" },
      { cwd: wt("proj-205-idle"), state: "idle", session: "s-idle", name: "PROJ-205" },
    ],
    {
      transcripts: {
        "s-menu": { cwd: wt("proj-201-menu"), entries: [user("挑顏色"), call("t1", "AskUserQuestion", { questions: MENU })] },
        "s-perm": { cwd: wt("proj-202-perm"), entries: [user("建資料夾"), call("t2", "Bash", { command: "mkdir -p /tmp/x", description: "建資料夾" })] },
        "s-busy": { cwd: wt("proj-203-busy"), entries: [user("跑測試"), call("t3", "Bash", { command: "npm test" })] },
        "s-done": { cwd: wt("proj-204-done"), entries: [user("改登入頁"), said("登入頁改好了。", 1), call("t4", "Bash", { command: "npm test" }, 2), result("t4", 3), said("測試也全過。", 4)] },
      },
      screens: { 2: PROMPT_SCREEN, 3: PROMPT_SCREEN },
    },
  );
}

test("偵測規則：TERM_PROGRAM=rex 加 REX_BLOCK 是 Rex，殘留 HERDR_ENV=1 也是；herdr 裡的 REX_BLOCK 不算；都沒有報不支援並列出四種工具", () => {
  assert.equal(terminalKind({ TERM_PROGRAM: "rex", REX_BLOCK: SELF }), "rex");
  assert.equal(terminalKind({ TERM_PROGRAM: "rex", REX_BLOCK: SELF, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" }), "rex");
  assert.equal(terminalKind({ TERM_PROGRAM: "herdr", HERDR_ENV: "1", REX_BLOCK: SELF }), "herdr");
  assert.equal(terminalKind({ REX_BLOCK: SELF }), null);
  assert.equal(terminalKind({ TERM_PROGRAM: "rex" }), null);
  assert.equal(terminals(REX).name, "rex");
  assert.throws(() => terminals({ REX_BLOCK: SELF }), (e) => e.unsupported && e.message === UNSUPPORTED);
  for (const tool of ["Orca", "herdr", "Herdr app", "Rex"]) assert.ok(UNSUPPORTED.includes(tool), tool);
});

test("沒有 TERM_PROGRAM=rex 時，判斷結果和加入 Rex 之前的規則逐一相同", () => {
  const before = (env) => (env.HERDR_ENV === "1" ? "herdr" : env.HC_TERMINAL_ID ? "herdr-app" : env.ORCA_TERMINAL_HANDLE ? "orca" : null);
  const values = { TERM_PROGRAM: [undefined, "herdr", "iTerm.app"], REX_BLOCK: [undefined, SELF], HERDR_ENV: [undefined, "0", "1"], HERDR_PANE_ID: [undefined, "w1:p1"], HC_TERMINAL_ID: [undefined, "", "t3"], ORCA_TERMINAL_HANDLE: [undefined, "term_x"] };
  let envs = [{}];
  for (const [key, list] of Object.entries(values)) envs = envs.flatMap((env) => list.map((v) => (v === undefined ? env : { ...env, [key]: v })));
  assert.equal(envs.length, 216);
  for (const env of envs) assert.equal(terminalKind(env), before(env), JSON.stringify(env));
});

test("每個要知道自己在哪個分頁的地方，對同一組環境變數認出同一種工具與同一個分頁", () => {
  const child = { ...REX, REX_BLOCK: id(2) };
  const envs = [child, { ...child, HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" }, { TERM_PROGRAM: "herdr", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", REX_BLOCK: SELF }, { HC_TERMINAL_ID: "t7", REX_BLOCK: SELF }, { ORCA_TERMINAL_HANDLE: "term_x", ORCA_PANE_KEY: "a:b" }, { REX_BLOCK: SELF }];
  const seen = five();
  seen.run(["board", "--repo", app()]);
  const managed = JSON.parse(fs.readFileSync(path.join(seen.dir, "log", ".state", "managed.json"), "utf8"));
  for (const env of envs) {
    const tab = terminalTab(env);
    assert.equal(terminalKind(env), tab?.kind ?? null);
    assert.deepEqual(terminalOf(env), tab);
    assert.equal(layoutHandle(env), tab?.handle ?? null);
    const w = world([]);
    fs.mkdirSync(path.join(w.dir, "log", ".state"), { recursive: true });
    fs.writeFileSync(path.join(w.dir, "log", ".state", "managed.json"), JSON.stringify(managed));
    const res = spawnSync(process.execPath, [consoleLog, "session-start"], { input: JSON.stringify({ session_id: "s9", transcript_path: "/x/s9.jsonl", cwd: wt("proj-201-menu"), source: "startup" }), encoding: "utf8", env: { ...clean(), ...env, WORKTREE_CONSOLE_HOME: w.home, WORKTREE_CONSOLE_LOG_DIR: path.join(w.dir, "log") } });
    assert.equal(res.status, 0, res.stderr);
    const row = w.events().find((e) => e.event === "session");
    assert.deepEqual(row ? [row.handle, row.paneKey] : null, tab ? [tab.handle, tab.paneKey] : null, JSON.stringify(env));
  }
  const readers = ["hooks", "skills/worktree-console/scripts"].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => /\.(mjs|tsx)$/.test(f)).map((f) => path.join(d, f)));
  const own = readers.filter((f) => /env\.(HERDR_ENV|HC_TERMINAL_ID|ORCA_TERMINAL_HANDLE|REX_BLOCK)\b|env\.get\('(HERDR_ENV|HC_TERMINAL_ID|ORCA_TERMINAL_HANDLE|REX_BLOCK)/.test(fs.readFileSync(path.join(root, f), "utf8").replace(/delete env\.\w+/g, "")));
  // auto-handoff.mjs reads Orca's own handle for its temporary tabs; herdr-app.mjs and terminals.mjs are those backends naming their own tab.
  assert.deepEqual(own, ["hooks/auto-handoff.mjs", "hooks/terminal-env.mjs", "hooks/worktree-console-focus.tsx", "skills/worktree-console/scripts/herdr-app.mjs", "skills/worktree-console/scripts/terminals.mjs"], "沒有別的地方自己判斷工具");
});

test("背景叫的 claude 不帶任何分頁變數：REX_ 開頭與 TERM_PROGRAM=rex 都拿掉，其他工具的 TERM_PROGRAM 留著", async () => {
  const w = five();
  w.run(["board", "--repo", app()]);
  const dump = path.join(w.dir, "env.txt");
  const hook = { ...w.base, REX_BLOCK: id(5), REX_SERVER: "unix:///x", AUTO_HANDOFF_HOME: path.join(w.dir, "handoff"), WORKTREE_CONSOLE_SUMMARY_CMD: `env > ${dump}.tmp; mv ${dump}.tmp ${dump}` };
  const res = spawnSync(process.execPath, [path.join(scripts, "summary.mjs"), "stop"], { input: JSON.stringify({ session_id: "s-done", cwd: wt("proj-204-done"), last_assistant_message: "測試也全過。" }), encoding: "utf8", env: hook });
  await settle(() => fs.existsSync(dump));
  const model = fs.readFileSync(dump, "utf8").split("\n");
  assert.ok(model.some((l) => l.startsWith("PATH=")), res.stderr);
  assert.deepEqual(model.filter((l) => /^(REX_|TERM_PROGRAM=)/.test(l)), []);

  const env = withoutTerminal({ ...REX, REX_SERVER: "unix:///x", REX_APP: "1", HERDR_ENV: "1", HERDR_PANE_ID: "p", HC_SCOPE: "s", ORCA_PANE_KEY: "k", PATH: "/bin" });
  assert.deepEqual(env, { PATH: "/bin" });
  assert.deepEqual(withoutTerminal({ TERM_PROGRAM: "iTerm.app" }), { TERM_PROGRAM: "iTerm.app" });
  for (const f of ["summary.mjs", "review-cli.mjs", "advisor.mjs"]) assert.match(fs.readFileSync(path.join(scripts, f), "utf8"), /withoutTerminal\(\)/, f);
});

test("Rex 沒開、叫不到、逾時、回壞 JSON、清單裡沒有中控台自己：都印 rex-unreachable 並停下，不改用別的工具、不叫起伺服器", () => {
  const w = five();
  const cases = { 沒開: { FAKE_REX_FAIL: "1" }, 叫不到: { REX_BIN: "/nonexistent/rex" }, 逾時: { FAKE_REX_HANG: "ls", REX_TIMEOUT_MS: "300" }, "壞 JSON": { FAKE_REX_BAD: "session inspect" }, 清單少了自己: { FAKE_REX_HALF: "1" }, 狀態逾時: { FAKE_REX_HANG: "block call", REX_TIMEOUT_MS: "300" } };
  for (const [name, env] of Object.entries(cases)) {
    for (const command of [["board", "--repo", app()], ["start", "--repo", app(), "--branch", "feat/none", "--dir", "none", "--name", "none", "--", "做"]]) {
      const res = w.run(command, { ...env, ORCA_TERMINAL_HANDLE: "term_self" });
      assert.equal(res.code, 1, name);
      assert.match(res.out, /rex-unreachable|未開工：.*unreachable/, `${name}：${res.out}`);
      assert.equal(opened(w).length, 0, name);
    }
  }
  assert.ok(w.calls().every((c) => c[0] !== "kill" && c[0] !== "server"));
});

test("看板五種狀態：選單 💬、授權 🔐、執行中 🔄、回覆完畢 ⏸、沒下過指令 💤", () => {
  const w = five();
  const board = w.run(["board", "--repo", app()]);
  assert.equal(board.code, 0, board.out + board.err);
  for (const [tag, mark] of [["PROJ-201", "💬"], ["PROJ-202", "🔐"], ["PROJ-203", "🔄"], ["PROJ-204", "⏸"]]) assert.match(board.out, new RegExp(`\\| ${mark}[^|]*\\| ${tag} `), `${tag}\n${board.out}`);
  assert.match(board.out, /閒置 1 個/);
  assert.ok(w.audit().length > 0 && w.audit().every((a) => a.terminal === "rex"), "對照紀錄標明是 Rex");
});

test("分頁命名：自己的叫 console，中控台開的預設名稱補成 session 的，使用者的分頁與已有名稱的不動", () => {
  const w = five();
  const s = w.state();
  s.sessions[0].windows[0].label = "Window 01a2d000";
  s.sessions[1].windows[0].label = "Window 01a2d090";
  s.sessions[1].windows[1].label = "Window 01a2d002";
  w.save(s);
  const code = `const { collect } = await import(${JSON.stringify(pathToFileURL(path.join(scripts, "lib.mjs")).href)}); const { terminals } = await import(${JSON.stringify(pathToFileURL(path.join(scripts, "terminals.mjs")).href)}); const d = collect(${JSON.stringify(app())}, {}); const m = terminals(); m.nameTabs(d.rows, m.snapshot({ agents: false }).terminals, d.self.handle);`;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", env: w.base });
  assert.equal(res.status, 0, res.stderr);
  assert.deepEqual(w.state().sessions.flatMap((x) => x.windows.map((y) => y.label)), ["console", "Window 01a2d090", "PROJ-201", "PROJ-202", "PROJ-203", "PROJ-204", "PROJ-205"]);
  assert.equal(w.call("renameTab", [id(90), "x"]).ok, false);
});

test("子 session 在等使用者時不顯示執行中或回覆完畢：紀錄還沒跟上、Rex 慢一步、子代理在等授權、信任資料夾對話框", () => {
  const kinds = (agent, options) => {
    const w = world([agent], options);
    return { out: w.run(["board", "--repo", app()]).out };
  };
  const cwd = wt("proj-202-perm");
  const pending = { "s-perm": { cwd, entries: [user("建資料夾"), call("t2", "Bash", { command: "mkdir -p /tmp/x" })] } };
  const behind = { "s-perm": { cwd, entries: [user("建資料夾"), said("我來建。", 1, "tool_use")] } };
  const agentCall = { "s-perm": { cwd, entries: [user("派人做"), call("t2", "Task", { description: "建資料夾" })] } };
  const base = { cwd, session: "s-perm", name: "PROJ-202" };
  assert.match(kinds({ ...base, state: "blocked", ask: PERMISSION }, { transcripts: behind }).out, /\| 🔐[^|]*\| PROJ-202 /);
  assert.match(kinds({ ...base, state: "blocked", ask: QUESTION }, { transcripts: behind }).out, /\| 💬[^|]*\| PROJ-202 /);
  assert.match(kinds({ ...base, state: "working" }, { transcripts: pending, screens: { 2: PROMPT_SCREEN } }).out, /\| 🔐[^|]*\| PROJ-202 /);
  assert.match(kinds({ ...base, state: "working", children: [{ id: "a/1", state: "blocked", ...PERMISSION }] }, { transcripts: agentCall }).out, /\| 🔐[^|]*\| PROJ-202 /);
  const trust = [" Do you trust the files in this folder?", " ❯ 1. Yes, I trust this folder", "   2. No, exit", " Enter to confirm · Esc to cancel"];
  assert.match(kinds({ ...base, state: "idle" }, { screens: { 2: trust } }).out, /\| 🔐[^|]*\| PROJ-202 /);
  assert.match(kinds({ ...base, state: "working" }, { transcripts: pending }).out, /\| 🔄[^|]*\| PROJ-202 /);
});

test("開工（暱稱、不帶票）：分頁開在與 repo 同名、編號最小的 Rex session，有名稱、首則指令送達、正在看的分頁不變", () => {
  const w = world([]);
  const s = w.state();
  s.sessions.unshift({ id: "session:2", label: "app", active: "window:v", windows: [{ id: "window:v", label: "other", blocks: [id(91)] }] });
  s.blocks[id(91)] = { cwd: app(), agent: null };
  w.save(s);
  const res = w.run(["start", "--repo", app(), "--branch", "feat/login-page", "--dir", "login-page", "--name", "login", "--", "login：做登入頁\n第二行"]);
  assert.equal(res.code, 0, res.out + res.err);
  const target = fs.realpathSync(res.out.match(/worktree: (.+)/)[1]);
  const block = res.out.match(/terminal: (.+)/)[1];
  assert.ok(target.startsWith(path.join(w.dir, "worktrees")), target);
  assert.equal(sh(target, "branch", "--show-current"), "feat/login-page");
  const [made] = opened(w);
  assert.deepEqual(made.slice(0, 5), ["window", "new", "-s", "session:1", "login"]);
  assert.ok(made.includes("--focus=false") && made.includes("--interactive"));
  assert.deepEqual(w.state().sessions.map((x) => x.active), ["window:v", "window:1", "window:u"], "使用者正在看的分頁不變");
  assert.deepEqual(w.sends().map((x) => [x.via, x.block, x.text]), [["send", block, "login：做登入頁\n第二行"]]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(w.home, "rex-sessions.json"), "utf8"))[block].sessionId, w.state().blocks[block].session);
  assert.match(w.run(["board", "--repo", app()]).out, /\| login /);
});

test("開工：沒有 repo 同名的 session 就新建並命名第一個分頁；兩個同時開工、回應逾時重試都只多一個 session；不開進 console", async () => {
  const only = () => [{ id: "session:0", label: "console", active: "window:1", windows: [{ id: "window:1", label: "console", blocks: [SELF] }] }];
  const w = world([], { sessions: only() });
  const go = (name) =>
    new Promise((resolve) => {
      const p = spawn(process.execPath, [path.join(scripts, "console.mjs"), "start", "--repo", app(), "--branch", `feat/${name}`, "--dir", name, "--name", name, "--", "做"], { env: w.base });
      let out = "";
      p.stdout.on("data", (d) => (out += d));
      p.on("close", (code) => resolve({ code, out }));
    });
  const both = await Promise.all([go("both-a"), go("both-b")]);
  assert.deepEqual(both.map((r) => r.code), [0, 0], JSON.stringify(both));
  assert.deepEqual(w.state().sessions.map((s) => s.label), ["console", "app"]);
  assert.deepEqual(windowsIn(w, "app").map((x) => x.label).sort(), ["both-a", "both-b"]);
  assert.deepEqual(windowsIn(w, "console").map((x) => x.label), ["console"]);

  const slow = world([], { sessions: only() });
  const res = slow.run(["start", "--repo", app(), "--branch", "feat/slow", "--dir", "slow", "--name", "slow", "--", "做"], { FAKE_REX_LOSE_REPLY: "1" });
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(opened(slow).length, 1);
  assert.deepEqual(slow.state().sessions.map((s) => s.label), ["console", "app"]);
  assert.equal(slow.sends().length, 1);
});

test("開工：repo 剛好叫 console 也不開進中控台的 session；標籤以外的同路徑開頭不影響", () => {
  const w = world([]);
  const repo = path.join(w.dir, "console");
  sh(tmp, "clone", "-q", "remote.git", repo);
  assert.equal(w.call("create", [repo, { label: "x" }]).ok, true);
  assert.deepEqual(windowsIn(w, "console").map((x) => x.label), ["console"]);
  assert.deepEqual(windowsIn(w, "console-repo").map((x) => x.label), ["x"]);
});

test("開工：新分頁卡在信任資料夾就回報並附 rex capture 指令、程式一結束立刻回報，都不送首則指令", () => {
  const w = world([]);
  const stuck = w.call("create", [wt("proj-205-idle"), { label: "stuck", timeoutMs: 50 }], { FAKE_REX_NOT_READY: "1" });
  assert.deepEqual([stuck.ok, stuck.ready, stuck.code], [true, false, "timeout"]);
  const began = Date.now();
  const res = w.run(["start", "--repo", app(), "--branch", "feat/gone", "--dir", "gone", "--name", "gone", "--", "做事"], { FAKE_REX_EXITS: "1" });
  assert.equal(res.code, 1);
  assert.match(res.out, /\[gone\] 未開工：新分頁沒就緒（exited），用 `rex capture -s (block:\S+) -b \1 --trim` 看畫面/);
  assert.ok(Date.now() - began < 20_000, "不等到逾時");
  assert.deepEqual(w.typed(), []);
});

test("詳情是上一輪說的全部文字；多行文字一則送達且 \\r 不會提前送出；長 /goal 與 /rename 原樣送出", () => {
  const w = five();
  const detail = w.run(["detail", "--repo", app(), "PROJ-204"]);
  assert.equal(detail.code, 0, detail.out);
  assert.match(detail.out, /登入頁改好了。[\s\S]*測試也全過。/);
  const goal = `/goal ${"長目標".repeat(400)}`;
  for (const [sent, want] of [["第一行\r\n第二行\n第三行\u001b[A", "第一行\n第二行\n第三行[A"], [goal, goal], ["/rename PROJ-205", "/rename PROJ-205"]]) {
    w.run(["send", "--terminal", id(6), "--tag", "PROJ-205", "--", sent]);
    assert.deepEqual([w.sends().at(-1).block, w.sends().at(-1).text], [id(6), want]);
  }
});

test("送出時子 session 在等授權、在選單、狀態不明或讀不到：後端自己拒絕並說原因，文字不進分頁；打完字才跳出授權時不按 Enter", () => {
  const w = five();
  for (const text of ["1", "1\n", "好\n1\n"]) assert.match(w.call("send", [id(3), text, { enter: true }]).code, /^blocked（在等授權）/);
  assert.match(w.call("send", [id(2), "hi", { enter: true }]).code, /^blocked（停在選單）/);
  assert.match(w.call("send", [id(3), "1", { enter: false }]).code, /在等授權/);
  const s = w.state();
  s.blocks[id(6)].state = "error";
  w.save(s);
  assert.equal(w.call("send", [id(6), "hi", { enter: true }]).code, "狀態不明");
  assert.equal(w.call("send", [id(4), "hi", { enter: true }], { FAKE_REX_HANG: "capture", REX_TIMEOUT_MS: "500" }).code, "讀不到畫面");
  const res = w.run(["send", "--terminal", id(3), "--tag", "PROJ-202", "--", "1"]);
  assert.equal(res.code, 1);
  assert.match(res.out, /\[PROJ-202\] 未送達：送出失敗：blocked（在等授權）/);
  assert.deepEqual(w.typed(), []);
  assert.deepEqual(w.sends(), []);
  const late = w.call("send", [id(5), "1", { enter: true }], { FAKE_REX_ASKS_MEANWHILE: "1" });
  assert.match(late.code, /^blocked，字已在輸入框，沒有按 Enter/);
  assert.deepEqual(w.sends(), []);
  assert.ok(Object.values(w.state().blocks).every((b) => !b.approved || b === w.state().blocks[id(5)]));
  assert.equal(w.state().blocks[id(3)].approved, undefined, "授權沒有被按同意");
});

test("中控台不對自己的分頁送字或按鍵，編號尾碼、標籤、空值也不收；只有 /remote-control 例外", () => {
  const w = five();
  for (const target of [SELF, SELF.slice(-12), "console", "", "block:"]) {
    for (const [method, args] of [["send", ["hi", { enter: true }]], ["type", ["hi"]], ["key", ["enter"]]]) assert.equal(w.call(method, [target, ...args]).ok, false, `${method} ${target}`);
    assert.equal(w.run(["send", "--terminal", target, "--tag", "X", "--", "hi"]).code, 1, target);
  }
  assert.deepEqual([w.typed(), w.sends()], [[], []]);
  assert.equal(w.call("send", [SELF, "/remote-control", { enter: true }]).ok, true);
  assert.deepEqual(w.sends().map((s) => [s.block, s.text]), [[SELF, "/remote-control"]]);
  assert.equal(w.call("closeTab", [SELF]).ok, false);
  assert.ok(w.state().blocks[SELF]);
});

test("代答：選單回 b 按 2、其他：<文字> 送進「其他」、授權允許按 1、拒絕按 Esc", () => {
  const w = five();
  assert.equal(w.run(["answer", "--repo", app(), "PROJ-201", "b"], { FAKE_REX_UNBLOCK: "1" }).out, "[PROJ-201] 已選擇：顏色→藍");
  assert.equal(w.run(["answer", "--repo", app(), "PROJ-202", "允許"], { FAKE_REX_UNBLOCK: "1" }).out, "[PROJ-202] 已允許");
  assert.deepEqual(w.sends().map((s) => [s.block, s.key]), [[id(2), "2"], [id(3), "1"]]);
  const other = five();
  other.run(["answer", "--repo", app(), "PROJ-201", "其他：綠色"], { FAKE_REX_UNBLOCK: "enter" });
  assert.deepEqual(other.sends().map((s) => [s.key, s.draft]), [["3", ""], ["enter", "綠色"]]);
  const deny = five();
  deny.run(["answer", "--repo", app(), "PROJ-202", "拒絕"], { FAKE_REX_UNBLOCK: "1" });
  assert.deepEqual(deny.sends().map((s) => s.key), ["esc"]);
});

test("關閉：只關那個 worktree 的分頁；路徑開頭相同的 worktree、同分頁切兩格的另一格、中控台、使用者自己的分頁都留著", () => {
  const w = world([
    { cwd: wt("proj-205-idle"), state: "idle", session: "a", name: "mix" },
    { cwd: wt("proj-205-idle-two"), state: "idle", session: "b", name: "two" },
    { cwd: app(), state: "idle", session: "c", name: "gone" },
  ]);
  const s = w.state();
  s.sessions[1].windows = [s.sessions[1].windows[0], { id: "window:2", label: "mix", blocks: [id(2), id(4)] }, s.sessions[1].windows[2]];
  s.blocks[SELF].cwd = wt("proj-205-idle");
  s.blocks[id(90)].cwd = wt("proj-205-idle");
  w.save(s);
  assert.deepEqual(w.call("closeWorktree", [wt("proj-205-idle")]), { ok: true });
  assert.deepEqual(Object.keys(w.state().blocks).sort(), [SELF, id(3), id(4), id(90)].sort());
  const failing = world([{ cwd: wt("proj-205-idle"), state: "idle", session: "a" }]);
  assert.equal(failing.call("closeWorktree", [wt("proj-205-idle")], { FAKE_REX_CLOSE_FAIL: "1" }).ok, false);
  assert.ok(!w.calls().some((c) => c[0] === "kill"));
});

test("關閉指令：分頁關掉、worktree 與自記紀錄移除、branch 保留", () => {
  const w = world([]);
  const made = w.run(["start", "--repo", app(), "--branch", "feat/close-me", "--dir", "close-me", "--name", "closeme", "--", "做"]);
  const target = fs.realpathSync(made.out.match(/worktree: (.+)/)[1]);
  const s = w.state();
  for (const [k, b] of Object.entries(s.blocks)) if (k !== SELF) b.state = "idle";
  w.save(s);
  const res = w.run(["close", "--path", target]);
  assert.equal(res.out, "[closeme] 已關閉：worktree 已移除，branch feat/close-me 保留", res.err);
  assert.equal(fs.existsSync(target), false);
  assert.deepEqual(w.state().sessions.flatMap((x) => x.windows.map((y) => y.label)), ["console", "mine"]);
  assert.equal(sh(app(), "branch", "--list", "feat/close-me"), "feat/close-me");
  assert.ok(!w.calls().some((c) => c.includes("kill")), "從開工到關閉都不用 rex kill");
});

test("需求訪談交棒：同一個 repo session 開新分頁送 /goal、看到 Goal set 才關訪談分頁；被收成貼上內容就保留", () => {
  const goal = (w) => {
    const file = path.join(w.dir, "goal.txt");
    fs.writeFileSync(file, "/goal 做完 PROJ-204");
    return file;
  };
  const w = five();
  const res = w.run(["handoff", "--path", wt("proj-204-done"), "--from", id(5), "--file", goal(w)]);
  assert.equal(res.out, "[PROJ-204] 已交棒執行", res.err);
  assert.equal(w.state().blocks[id(5)], undefined);
  assert.equal(opened(w)[0][3], "session:1");
  const p = five();
  const pasted = p.run(["handoff", "--path", wt("proj-204-done"), "--from", id(5), "--file", goal(p)], { FAKE_REX_PASTE: "1" });
  assert.match(pasted.out, /交棒失敗：被當成貼上內容收起/);
  assert.ok(p.state().blocks[id(5)], "訪談分頁保留");
});

test("搬 session：到另一個 Rex session 開新分頁 --resume 同一段對話、接上後才關舊分頁；沒就緒就保留；--to 不存在就拒絕", () => {
  const cwd = wt("proj-204-done");
  const make = () => {
    const w = world([{ cwd, state: "done", session: "s-done", name: "PROJ-204" }], { transcripts: { "s-done": { cwd, entries: [user("改"), said("改好了，搬家前最後一則。")] } } });
    const s = w.state();
    s.sessions.push({ id: "session:3", label: "side", active: "window:s", windows: [{ id: "window:s", label: "s", blocks: [id(95)] }] });
    s.blocks[id(95)] = { cwd: app(), agent: null };
    w.save(s);
    return w;
  };
  const w = make();
  const res = w.run(["move", "--repo", app(), "PROJ-204", "--to", "side"], { MOVE_CHECK_MS: "0" });
  assert.equal(res.code, 0, res.out + res.err);
  const fresh = res.out.match(/新分頁 (block:\S+?)，/)[1];
  assert.equal(res.out, `[PROJ-204] 已搬到工作區「side」：新分頁 ${fresh}，舊分頁 ${id(2)} 已關`);
  assert.deepEqual(w.state().blocks[fresh].argv, ["claude", "--name", "PROJ-204", "--resume", "s-done"]);
  assert.equal(w.state().blocks[id(2)], undefined);
  assert.match(w.run(["board", "--repo", app()]).out, /\| ⏸ 回覆完畢 \| PROJ-204 \|[^\n]*搬家前最後一則/);
  const stuck = make();
  assert.match(stuck.run(["move", "--repo", app(), "PROJ-204", "--to", "side"], { FAKE_REX_EXITS: "1" }).out, /未搬：新分頁沒就緒（exited），舊分頁保留/);
  assert.ok(stuck.state().blocks[id(2)]);
  assert.equal(make().run(["move", "--repo", app(), "PROJ-204", "--to", "nope"]).out, "[PROJ-204] 未搬：沒有叫「nope」的工作區");
});

test("分頁全關光的 Rex session 還列在清單裡：看板照常，同名的就開進去，不另開一個", () => {
  const w = five();
  const s = w.state();
  s.sessions.push({ id: "session:5", label: "empty", active: null, windows: [] });
  s.sessions[1].label = "other";
  s.sessions.push({ id: "session:6", label: "app", active: null, windows: [] });
  w.save(s);
  assert.equal(w.run(["board", "--repo", app()]).code, 0);
  assert.equal(w.call("create", [wt("proj-205-idle"), { label: "x" }]).ok, true);
  assert.deepEqual(w.state().sessions.map((x) => x.label), ["console", "other", "empty", "app"]);
});

test("misjudge 記成 Rex 的人工誤判", () => {
  const w = five();
  w.run(["board", "--repo", app()]);
  assert.equal(w.run(["misjudge", "--repo", app(), "PROJ-204", "其實在等我授權"]).out, "[PROJ-204] 已記下誤判：看板顯示 ⏸ 回覆完畢，實際是「其實在等我授權」");
  const m = w.audit().find((e) => e.event === "misjudge");
  assert.deepEqual([m.terminal, m.shown, m.herdr, m.actualKind], ["rex", "done", "done", "permission"]);
});

test("在 Rex 裡不因為環境殘留 HERDR_ENV 去碰 herdr；在 herdr 裡不因為帶著 REX_BLOCK 去碰 Rex", () => {
  const r = five();
  const spy = path.join(r.dir, "herdr-spy.sh");
  fs.writeFileSync(spy, `#!/bin/sh\necho "$@" >> ${r.dir}/herdr-calls.txt\nexit 1\n`, { mode: 0o755 });
  assert.match(r.run(["board", "--repo", app()], { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_BIN: spy }).out, /PROJ-201/);
  r.call("closeWorktree", [wt("proj-205-idle")], { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1", HERDR_BIN: spy });
  assert.equal(fs.existsSync(path.join(r.dir, "herdr-calls.txt")), false);
  const w = five();
  w.run(["board", "--repo", app()], { TERM_PROGRAM: "herdr", HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" });
  assert.deepEqual(w.calls(), []);
});

test("Rex 與 herdr 的中控台共用登記檔，不互相刪掉對方", () => {
  const w = five();
  const file = path.join(w.home, "consoles.json");
  fs.writeFileSync(file, JSON.stringify(["w1:p1", id(77)]));
  w.run(["board", "--repo", app()], { CLAUDECODE: "1" });
  const left = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.ok(left.includes("w1:p1"));
});

// The auto-handoff Stop hook in a Rex tab: the console world's PROJ-204 session hands over to a new tab beside it.
function handoffWorld({ goal = "完成 X", label = "PROJ-9", consoles = [] } = {}) {
  const w = world([{ cwd: app(), state: "working", name: label, n: 5 }]);
  const home = path.join(w.dir, "handoff");
  fs.mkdirSync(path.join(home, "notes"), { recursive: true });
  fs.writeFileSync(path.join(home, "config.json"), JSON.stringify({ enabled: true, ratio: 0.4 }));
  fs.writeFileSync(path.join(w.home, "consoles.json"), JSON.stringify(consoles));
  const transcript = path.join(w.dir, "t.jsonl");
  const entries = [
    { type: "user", message: { role: "user", content: "做事" } },
    ...(goal ? [{ type: "attachment", attachment: { type: "goal_status", met: false, sentinel: true, condition: goal } }] : []),
    { type: "assistant", message: { role: "assistant", model: "claude-haiku-4-5", stop_reason: "end_turn", usage: { input_tokens: 90000 }, content: [{ type: "text", text: "進行中" }] } },
  ];
  fs.writeFileSync(transcript, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const env = { ...w.base, REX_BLOCK: id(5), FAKE_REX_CONVERSE: "1", AUTO_HANDOFF_HOME: home, CLAUDE_CONFIG_DIR: path.join(w.dir, "claude"), AUTO_HANDOFF_POLL_MS: "10", AUTO_HANDOFF_READY_MS: "300", AUTO_HANDOFF_DELIVER_MS: "300", AUTO_HANDOFF_FIRST_TURN_MS: "500", AUTO_HANDOFF_GOAL_MS: "300" };
  const stop = (extra = {}) => spawnSync(process.execPath, [autoHandoff, "stop"], { input: JSON.stringify({ session_id: "sess-h", transcript_path: transcript, cwd: app(), permission_mode: "acceptEdits" }), encoding: "utf8", env: { ...env, ...extra } });
  const run = (extra = {}) => {
    assert.match(JSON.parse(stop().stdout).decision, /block/);
    fs.writeFileSync(path.join(home, "notes", "sess-h.md"), "# 交棒說明\n");
    return stop(extra);
  };
  return { ...w, run, event: () => JSON.parse(fs.readFileSync(path.join(home, "events", "sess-h.json"), "utf8")) };
}

const settle = async (check) => {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
};

test("自動交棒在 Rex：同一個 Rex session 開新分頁、沿用名稱與權限模式、送接手指令與 /goal、看到 Goal set 後才關舊分頁", async () => {
  const h = handoffWorld();
  const res = h.run();
  assert.equal(res.stdout, "", res.stdout + res.stderr);
  const [made] = opened(h);
  assert.deepEqual(made.slice(0, 6), ["window", "new", "-s", "session:1", "PROJ-9", "--focus=false"]);
  const event = h.event();
  const fresh = h.state().blocks[event.newHandle];
  assert.deepEqual([fresh.argv.slice(0, 4), fresh.argv.slice(-2)], [["claude", "--name", "PROJ-9", "--session-id"], ["--permission-mode", "acceptEdits"]]);
  assert.match(h.sends()[0].text, /接手交棒/);
  assert.equal(h.sends()[1].text, "/goal 完成 X");
  assert.deepEqual([event.status, event.oldHandle, event.oldPaneKey, event.newPaneKey], ["done", id(5), `rex:${id(5)}`, `rex:${event.newHandle}`]);
  await settle(() => !h.state().blocks[id(5)]);
  assert.equal(h.state().blocks[id(5)], undefined, "舊分頁關掉");
  assert.equal(h.state().sessions[1].active, "window:u", "正在看的分頁不變");
});

test("自動交棒在 Rex：中控台自己交棒時新分頁叫 console，登記檔換成新分頁", async () => {
  const h = handoffWorld({ goal: null, label: "Window 01a2d000", consoles: [id(5)] });
  const res = h.run();
  assert.equal(res.stdout, "", res.stdout + res.stderr);
  assert.equal(opened(h)[0][4], "console");
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(h.home, "consoles.json"), "utf8")), [h.event().newHandle]);
});

test("自動交棒在 Rex：任一步失敗都停在那一步、保留舊分頁並說卡在哪", async () => {
  const cases = [
    ["開新分頁", { FAKE_REX_BAD: "session inspect" }],
    ["等新分頁就緒", { FAKE_REX_NOT_READY: "1" }],
    ["送出接手指令", { FAKE_REX_SEND_FAIL: "1" }],
    ["確認接手指令送達", { FAKE_REX_DEAF: "1" }],
    ["確認 Goal set", { FAKE_REX_PASTE: "1" }],
  ];
  for (const [step, env] of cases) {
    const h = handoffWorld();
    const res = h.run(env);
    assert.match(JSON.parse(res.stdout).systemMessage, new RegExp(`自動交棒失敗：卡在「${step}」`));
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(h.state().blocks[id(5)], `${step}：舊分頁保留`);
    assert.equal(h.calls().some((c) => c[1] === "close"), false, step);
  }
});
