import "./fixtures/isolate-env.mjs";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scripts = path.join(root, "skills", "worktree-console", "scripts");
const CONSOLE = path.join(scripts, "console.mjs");
const review = await import("../skills/worktree-console/scripts/review.mjs");
const open = await import("../skills/worktree-console/scripts/review-open.mjs");
const { reviewCells, waitingTally } = await import("../skills/worktree-console/scripts/review-cells.mjs");
const { finishRound } = await import("../skills/worktree-console/scripts/review-cli.mjs");
const { sweepExpired } = await import("../skills/worktree-console/scripts/review-daily.mjs");
const { LABEL, autostart, launcher } = await import("../skills/worktree-console/scripts/review-autostart.mjs");
const { logEvent, writeManaged } = await import("../skills/worktree-console/scripts/log.mjs");

let tmp;
let n = 0;
let port;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) {
    const v = await f();
    if (v) return v;
  }
  assert.fail(`等不到：${f}`);
};
const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

before(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "review-fixed-")));
  port = await freePort();
  Object.assign(process.env, {
    WORKTREE_CONSOLE_LOG_DIR: path.join(tmp, "log"),
    WORKTREE_CONSOLE_HOME: path.join(tmp, "home"),
    CLAUDE_PROJECTS_DIR: path.join(tmp, "projects"),
    CLAUDE_SESSIONS_DIR: path.join(tmp, "sessions"),
    WORKTREE_CONSOLE_PR: "",
    WORKTREE_CONSOLE_REVIEW_PORT: String(port),
    WORKTREE_CONSOLE_REVIEW_OPEN: `cat >> "${path.join(tmp, "opened")}"`,
  });
  for (const d of ["home", "sessions"]) fs.mkdirSync(path.join(tmp, d), { recursive: true });
});
after(async () => {
  await stopPage();
  for (const p of sleepers.values()) p.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function stopPage() {
  const live = open.runningPage();
  if (!live) return;
  process.kill(live.pid, "SIGTERM");
  await until(() => !open.runningPage());
}

function repo(branch) {
  const dir = path.join(tmp, `repo${++n}`);
  fs.mkdirSync(dir);
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", branch);
  git("commit", "-q", "--allow-empty", "-m", "init");
  const link = (name) => {
    const to = path.join(tmp, `${path.basename(dir)}-${name}`);
    git("worktree", "add", "-q", "-b", `feat/${name}`, to);
    return review.worktreeOf(to);
  };
  return { dir, wt: review.worktreeOf(dir), link };
}
const item = (wt, session, over = {}) => {
  const r = review.addItem(wt, { question: "檔名要帶日期嗎？", plan: "帶日期", basis: { kind: "none", note: "" }, impact: "匯出", type: "text", undo: "easy", stake: "low", why: "同名的檔會蓋掉。", then: "有兩個檔。", else: "加流水號。看不出時間。", by: "child", stop: "x", session, ...over });
  assert.ok(r.ok, JSON.stringify(r.problems));
};
const clear = () => fs.rmSync(path.join(tmp, "log", "reviews"), { recursive: true, force: true });
const opened = () => (fs.existsSync(path.join(tmp, "opened")) ? fs.readFileSync(path.join(tmp, "opened"), "utf8").trim().split("\n").filter(Boolean) : []);
const shown = () => reviewCells().cells.flatMap((c) => c.items.map((x) => x.question)).sort();

// A session is open while a process of its own runs; the registry has the shape Claude Code writes.
const sleepers = new Map();
async function start(id, cwd, over = {}) {
  const p = spawn("sleep", ["600"], { stdio: "ignore" });
  sleepers.set(id, p);
  const began = spawnSync("ps", ["-o", "lstart=", "-p", String(p.pid)], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } }).stdout.trim();
  fs.writeFileSync(path.join(tmp, "sessions", `${p.pid}.json`), JSON.stringify({ pid: p.pid, sessionId: id, cwd, startedAt: Date.now(), procStart: began, kind: "interactive", ...over }));
  return p.pid;
}
async function end(id) {
  const p = sleepers.get(id);
  const gone = new Promise((r) => p.once("exit", r));
  p.kill();
  await gone;
  sleepers.delete(id);
}
const endAll = async () => {
  for (const id of [...sleepers.keys()]) await end(id);
  fs.rmSync(path.join(tmp, "sessions"), { recursive: true, force: true });
  fs.mkdirSync(path.join(tmp, "sessions"));
};

test("只顯示仍打開的 session：關掉就不列、不算待審，紀錄一行都不改、合併照擋；重新打開又出現", async () => {
  clear();
  await endAll();
  const a = repo("main").link("a");
  const b = repo("main").link("b");
  item(a, "s-a", { question: "開著的？" });
  item(b, "s-b", { question: "關掉的？" });
  await start("s-a", a.path);
  await start("s-b", b.path);
  assert.deepEqual(shown(), ["開著的？", "關掉的？"].sort());
  const file = review.reviewFile(b.repo, b.branch);
  const was = fs.readFileSync(file, "utf8");
  await end("s-b");
  assert.deepEqual(shown(), ["開著的？"]);
  assert.deepEqual(waitingTally(), { count: 1, sessions: 1 });
  assert.equal(sweepExpired(), 0, "資料夾還在就不結案");
  assert.equal(fs.readFileSync(file, "utf8"), was, "隱藏不寫紀錄");
  assert.deepEqual(review.unreviewed(review.stateOf(b)).map((x) => x.status), ["pending"], "合併前的檢查還認它");
  assert.equal(finishRound(b).ok, false, "不能當成審完");
  await start("s-b", b.path);
  assert.equal(shown().length, 2);
});

test("留在硬碟上的登記不算開著：行程不在了，或編號已經是別的程式", async () => {
  clear();
  await endAll();
  const { wt } = repo("feat/stale");
  item(wt, "s-x");
  const pid = await start("s-x", wt.path, { procStart: "Wed Jan  1 00:00:00 2020" });
  assert.deepEqual(shown(), []);
  fs.rmSync(path.join(tmp, "sessions", `${pid}.json`));
  assert.deepEqual(shown(), []);
  const saved = process.env.CLAUDE_SESSIONS_DIR;
  process.env.CLAUDE_SESSIONS_DIR = path.join(tmp, "none");
  assert.equal(shown().length, 1, "判斷不出來時全部照列");
  process.env.CLAUDE_SESSIONS_DIR = saved;
});

test("換人接手的件跟著走：同一個分頁 /clear、自動交棒、同一個 worktree 開的新分頁；主資料夾裡不相干的 session 不接", async () => {
  clear();
  await endAll();
  const main = repo("main");
  const linked = main.link("take");
  const ev = (over) => logEvent("session", { role: "child", handle: "h1", path: main.wt.path, ...over });
  item(linked, "s-plan", { question: "換分頁的？" });
  await start("s-build", linked.path);
  item(main.wt, "s-old", { question: "主資料夾關掉的？" });
  await start("s-other", main.dir);
  assert.deepEqual(shown(), ["換分頁的？"]);
  const [c] = reviewCells().cells;
  assert.equal(c.session, "s-build");
  review.append(linked, { event: "pass", n: 1, by: "page" });
  assert.equal(finishRound(linked, { cell: c.key }).passed, 1, "頁面上那一格送得出去");
  ev({ sessionId: "s-old" });
  ev({ sessionId: "s-cleared" });
  await start("s-cleared", main.dir);
  assert.deepEqual(shown(), ["主資料夾關掉的？"], "同一個分頁 /clear 之後還是它");
  item(main.wt, "s-1", { question: "交棒的？" });
  logEvent("handoff", { ok: true, oldSessionId: "s-1", newSessionId: "s-2" });
  await start("s-2", main.dir);
  assert.ok(shown().includes("交棒的？"));
});

test("關掉的 session 留下的件擋到開著的 session 時會再出現，不會擋著卻看不到", async () => {
  clear();
  await endAll();
  const { wt, dir } = repo("feat/blocked");
  item(wt, "s-gone");
  await start("s-now", dir);
  assert.deepEqual(shown(), []);
  await wait(5);
  review.append(wt, { event: "blocked", session: "s-now", gate: "merge" });
  assert.equal(shown().length, 1);
  await end("s-now");
  assert.deepEqual(shown(), []);
});

test("omp 的 session 沒有登記檔：中控台還看得到它的分頁就算開著", async () => {
  clear();
  await endAll();
  const { wt } = repo("feat/omp");
  const transcript = path.join(tmp, "omp.jsonl");
  fs.writeFileSync(transcript, `${JSON.stringify({ type: "session", version: 3, id: "s-omp", timestamp: new Date().toISOString(), cwd: wt.path })}\n`);
  item(wt, "s-omp");
  logEvent("session", { role: "child", handle: "h-omp", sessionId: "s-omp", path: wt.path, transcript });
  writeManaged({ handles: { "h-omp": { path: wt.path } } });
  assert.equal(shown().length, 1);
  writeManaged({ handles: {} });
  assert.deepEqual(shown(), []);
});

const pair = (key, token) => fetch(`http://127.0.0.1:${port}/pair`, { method: "POST", headers: { origin: `http://127.0.0.1:${port}`, "content-type": "application/json", ...(token ? { "x-review-token": token } : {}) }, body: JSON.stringify({ key }) });
const events = (token, signal) => fetch(`http://127.0.0.1:${port}/events`, { headers: { "x-review-token": token }, signal });
const ask = () => {
  process.env.WORKTREE_CONSOLE_REVIEW_PAGE = "on";
  open.showPage();
  process.env.WORKTREE_CONSOLE_REVIEW_PAGE = "off";
};
const keyOf = (url) => new URLSearchParams(new URL(url).hash.slice(1)).get("key");

test("網址固定；伺服器重開後同一個瀏覽器不用再認證，開著的頁面接回來、不多開分頁；檔案裡只有指紋", async () => {
  clear();
  ask();
  const [url] = await until(() => opened().length && opened());
  assert.equal(new URL(url).origin, `http://127.0.0.1:${port}`);
  const { token } = await (await pair(keyOf(url))).json();
  const first = open.runningPage();
  const stored = path.join(tmp, "log", "reviews", "page-browsers.json");
  assert.ok(!fs.readFileSync(stored, "utf8").includes(token));
  assert.equal(fs.statSync(stored).mode & 0o077, 0);
  assert.equal((await events(JSON.parse(fs.readFileSync(stored, "utf8"))[0].hash)).status, 403, "拿檔案裡的指紋進不去");
  const { preToolUse } = await import("../hooks/review-gate.mjs");
  const write = preToolUse({ tool_name: "Write", tool_input: { file_path: stored }, cwd: tmp, session_id: "s-child" }, { consoleCheck: () => false });
  assert.equal(write.hookSpecificOutput.permissionDecision, "deny", "子 session 不能自己加一個瀏覽器");

  const stop = new AbortController();
  assert.equal((await events(token, stop.signal)).status, 200);
  await until(() => open.runningPage().open);
  await stopPage();
  ask();
  await until(() => open.runningPage() && open.runningPage().pid !== first.pid);
  assert.equal(open.runningPage().port, port, "重開還是同一個網址");
  await wait(1000);
  const again = new AbortController();
  assert.equal((await events(token, again.signal)).status, 200, "不用再認證");
  await wait(3500);
  assert.equal(opened().length, 1, "頁面自己接回來，沒有多開分頁");
  again.abort();
  await until(() => !open.runningPage().open);
  ask();
  await until(() => opened().length === 2);
  assert.deepEqual(await (await pair(keyOf(opened()[1]), token)).json(), {}, "認證過的瀏覽器不再多發一個");
  stop.abort();
});

test("固定的位置被別的程式占用時不換網址；空出來就接上", async () => {
  await stopPage();
  const taken = net.createServer();
  await new Promise((r) => taken.listen(port, "127.0.0.1", r));
  ask();
  await wait(1500);
  assert.equal(open.runningPage(), null);
  await new Promise((r) => taken.close(r));
  assert.equal((await until(() => open.runningPage())).port, port);
  assert.doesNotMatch(fs.readFileSync(path.join(scripts, "review-page.mjs"), "utf8"), /IDLE|listen\(0\)/, "不會因為沒人看就自己關");
});

test("開機自動啟動：只寫一個設定檔並交給系統，關掉就刪乾淨；系統不收時不留檔；子 session 不能開", () => {
  const agents = path.join(tmp, "agents");
  const home = path.join(tmp, "auto home&");
  const calls = [];
  const opts = { platform: "darwin", agents, home, launchctl: (a) => (calls.push(a), { status: 0 }) };
  const file = path.join(agents, `${LABEL}.plist`);
  assert.match(autostart("status", opts).line, /沒有開啟/);
  assert.ok(autostart("on", opts).ok);
  assert.deepEqual(calls.map((a) => a[0]), ["bootout", "bootstrap"]);
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(text, /<key>SuccessfulExit<\/key>\s*<false\/>/);
  assert.match(text, /auto home&amp;/);
  assert.doesNotMatch(text, /fnm_multishells/);
  if (process.platform === "darwin") assert.equal(spawnSync("plutil", ["-lint", file]).status, 0);
  assert.match(autostart("status", opts).line, /已開啟/);
  assert.ok(autostart("off", opts).ok);
  assert.deepEqual([fs.readdirSync(agents), fs.readdirSync(home)], [[], []]);
  const bad = autostart("on", { ...opts, launchctl: () => ({ status: 5, stderr: "Input/output error" }) });
  assert.match(bad.line, /沒有開啟.*Input\/output error/);
  assert.deepEqual(fs.readdirSync(agents), []);
  assert.equal(autostart("on", { ...opts, platform: "linux" }).ok, false);
  const child = spawnSync(process.execPath, [CONSOLE, "review", "autostart", "on"], { cwd: root, encoding: "utf8", env: { ...process.env, HOME: tmp, CLAUDE_CODE_SESSION_ID: "s-child" } });
  assert.equal(child.status, 1);
  assert.match(child.stderr, /只能由中控台/);
});

test("開機時啟動的是最新安裝的版本，沒有終端機的環境也起得來", async () => {
  await stopPage();
  const cache = path.join(tmp, "cache");
  const server = (v) => path.join(cache, v, "skills", "worktree-console", "scripts", "review-page.mjs");
  for (const v of ["1.9.0", "1.10.0"]) {
    fs.mkdirSync(path.dirname(server(v)), { recursive: true });
    fs.writeFileSync(server(v), `console.log(${JSON.stringify(v)})`);
  }
  const file = path.join(tmp, "start-review-page.mjs");
  const run = () => spawnSync(process.execPath, [file], { encoding: "utf8", env: { PATH: "/usr/bin:/bin" } });
  fs.writeFileSync(file, launcher(server("1.9.0")));
  assert.equal(run().stdout.trim(), "1.10.0");
  fs.rmSync(cache, { recursive: true });
  assert.equal(run().status, 0, "移除外掛後安靜結束，不會一直重試");

  fs.writeFileSync(file, launcher(path.join(scripts, "review-page.mjs")));
  const keep = Object.fromEntries(["HOME", "WORKTREE_CONSOLE_LOG_DIR", "WORKTREE_CONSOLE_HOME", "WORKTREE_CONSOLE_REVIEW_PORT", "CLAUDE_SESSIONS_DIR"].map((k) => [k, process.env[k]]));
  const p = spawn(process.execPath, [file], { stdio: "ignore", env: { PATH: "/usr/bin:/bin", ...keep } });
  assert.equal((await until(() => open.runningPage())).pid, p.pid, "認得出是審核頁");
  assert.equal((await fetch(`http://127.0.0.1:${port}/`)).status, 200);
});
