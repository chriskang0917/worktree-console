import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runAll } from "./fixtures/advisor/run-commands.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scripts = path.join(root, "skills", "worktree-console", "scripts");
const script = path.join(scripts, "advisor.mjs");
const hook = path.join(root, "hooks", "advisor-record.mjs");
const adviceUrl = pathToFileURL(path.join(scripts, "advice.mjs")).href;
const moveUrl = pathToFileURL(path.join(scripts, "advisor-move.mjs")).href;

const Q = (n, body = "要不要先跑一次單元測試？") => `**第 ${n} 題：${body}**\n\n- **a.** 同意\n- **b.** 不同意\n\n建議：a，改動小`;
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8") : "");
const rows = (f) => read(f).split("\n").filter(Boolean);
const jsonl = (list) => list.map((l) => `${JSON.stringify(l)}\n`).join("");
const start = (id, at, extra = {}) => ({ event: "start", id, at, path: "/w/x", handle: null, sessionId: "s-1", tag: "X", repo: "r", kind: "text", question: Q(1), childSuggestion: "a", ...extra });
const done = (ref, at, extra = {}) => ({ event: "done", ref, at, answer: "a", reason: "r", type: "流程關卡", principle: null, precedent: null, urgent: null, brief: [{ question: "q？", plan: "p", impact: "i" }], precedentText: null, ...extra });
const answered = (id, ts, extra = {}) => ({ id, ts, event: "answer", source: "tab", sessionId: "s-1", tag: "X", path: "/w/x", kind: "text", question: Q(1), answer: "b", ...extra });

// A whole fake home: ~/.advisor with records, agent-skills installed with or without its old hook, and the console's folders.
function world(t, { legacy = true, oldHook = false, installs = 1 } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "advisor-records-")));
  t.after(() => {
    spawnSync("chmod", ["-R", "u+w", dir]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const old = path.join(dir, ".advisor");
  const moved = path.join(dir, ".worktree-console", "advisor");
  const work = path.join(dir, "work");
  fs.mkdirSync(work);
  fs.mkdirSync(path.join(dir, ".worktree-console", ".state"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".worktree-console", ".state", "managed.json"), JSON.stringify({ consoles: ["w1:p1"], worktrees: [{ path: work, ticket: "T2", repo: "demo" }], handles: {} }));
  fs.mkdirSync(path.join(dir, ".claude", "plugins"), { recursive: true });
  const w = { dir, old, moved, work };
  w.install = (hooks) => {
    const list = hooks.map((has, i) => {
      const p = path.join(dir, "plugins", `agent-skills-${i}`);
      fs.rmSync(p, { recursive: true, force: true });
      fs.mkdirSync(path.join(p, "hooks"), { recursive: true });
      if (has) fs.writeFileSync(path.join(p, "hooks", "advisor-record.mjs"), "");
      return { scope: "user", installPath: p };
    });
    fs.writeFileSync(path.join(dir, ".claude", "plugins", "installed_plugins.json"), JSON.stringify({ plugins: list.length ? { "agent-skills@me": list } : {} }));
  };
  w.install(Array(installs).fill(oldHook));
  if (legacy) {
    fs.mkdirSync(path.join(old, "reports"), { recursive: true });
    fs.writeFileSync(path.join(old, "answers.jsonl"), `${jsonl([answered("a1", "2026-10-01T00:00:00.000Z"), answered("a2", "2026-10-02T00:00:00.000Z")])}{"id":  "a3",   "zz":1,"event":"answer","source":"import","question":"x","answer":"y","新欄":[1, 2]}\n{壞掉的一行\n`);
    fs.writeFileSync(path.join(old, "predictions.jsonl"), jsonl([start("p1", "2026-10-01T00:00:00.000Z"), done("p1", "2026-10-01T00:00:05.000Z")]));
    fs.writeFileSync(path.join(old, "history.jsonl"), jsonl([{ id: "h1", event: "answer", source: "import", question: Q(1), answer: "a", type: "流程關卡" }]));
    fs.writeFileSync(path.join(old, "config.json"), '{\n  "need": 18\n}');
    fs.writeFileSync(path.join(old, "reports", "trial-2026-11-13.md"), "# 報告\n");
    fs.writeFileSync(path.join(old, "answers.jsonl.bak-before"), "x\n");
  }
  w.env = (extra = {}) => {
    const env = { ...process.env, HOME: dir, ...extra };
    for (const k of ["ADVISOR_HOME", "WORKTREE_CONSOLE_LOG_DIR", "WORKTREE_CONSOLE_HOME", "CLAUDE_CONFIG_DIR", "AGENT_SKILLS_ROOT", "HERDR_ENV", "HERDR_PANE_ID", "NODE_OPTIONS"]) if (!(k in extra)) delete env[k];
    return env;
  };
  w.cli = (args, extra = {}, input = "") => {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: "utf8", input, env: w.env(extra), timeout: 30_000 });
    return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
  };
  w.eval = (code, extra = {}) => {
    const r = spawnSync(process.execPath, ["--input-type=module", "-e", `import * as A from ${JSON.stringify(adviceUrl)};\nimport * as M from ${JSON.stringify(moveUrl)};\n${code}`], { encoding: "utf8", env: w.env(extra), timeout: 60_000 });
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout || "null");
  };
  w.home = (extra) => w.eval("console.log(JSON.stringify(A.advisorHome()))", extra);
  w.hook = (event, input, extra = {}) => {
    const began = Date.now();
    const r = spawnSync(process.execPath, [hook, event], { encoding: "utf8", input: typeof input === "string" ? input : JSON.stringify({ session_id: "s-9", cwd: work, ...input }), env: w.env({ ADVISOR_MODEL_CMD: "exit 1", ...extra }), timeout: 30_000 });
    return { code: r.status, out: r.stdout, err: r.stderr, ms: Date.now() - began };
  };
  w.say = (text) => {
    const f = path.join(dir, "t.jsonl");
    fs.writeFileSync(f, jsonl([{ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] } }]));
    return f;
  };
  w.tab = (question, prompt, extra) => w.hook("user-prompt", { prompt, transcript_path: w.say(question) }, extra);
  w.tree = (d) => {
    const walk = (p) => (fs.existsSync(p) ? fs.readdirSync(p, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(p, e.name)) : [path.join(p, e.name)])) : []);
    return Object.fromEntries(walk(d).sort().map((f) => [path.relative(d, f), fs.readFileSync(f, "latin1")]));
  };
  return w;
}

const quiet = (r, note) => assert.deepEqual([r.code, r.out, r.err], [0, "", ""], note);

// --- 行為對照 ---

test("行為對照：每個子指令與四個 hook 事件的輸出、寫進紀錄的內容都和搬家前的 agent-skills 相同（只差兩句說明字）", () => {
  const old = fs.readFileSync(path.join(root, "test", "fixtures", "advisor", "old-outputs.json"), "utf8");
  const now = JSON.stringify(runAll({ script, hook }), null, 1);
  const words = (s) => JSON.parse(s.replaceAll("agent-skills plugin 已更新到", "worktree-console 已更新到").replaceAll("|import|init>", "|import|init|migrate>"));
  assert.deepEqual(JSON.parse(now), words(old));
});

// --- 紀錄放哪裡 ---

test("紀錄資料夾：ADVISOR_HOME 最先；有搬家完成標記用新資料夾；沒搬、有 ~/.advisor 且裝著 agent-skills 用舊的；都不符合就沒有", (t) => {
  const w = world(t);
  assert.equal(w.home({ ADVISOR_HOME: "/x/y" }), "/x/y");
  assert.equal(w.home(), w.old);
  fs.mkdirSync(w.moved);
  assert.equal(w.home(), w.old, "有資料夾、沒有標記不算搬過");
  fs.writeFileSync(path.join(w.moved, "moved.json"), "{}");
  assert.equal(w.home(), w.moved);
  fs.rmSync(w.moved, { recursive: true });
  w.install([]);
  assert.equal(w.home(), null, "移除 agent-skills 的人升級後不會自動恢復");
  const broken = world(t);
  fs.writeFileSync(path.join(broken.dir, ".claude", "plugins", "installed_plugins.json"), "{壞掉");
  assert.equal(broken.home(), null);
  quiet(broken.hook("stop", { last_assistant_message: Q(1) }), "installed_plugins.json 壞掉");
});

test("沒開過 advisor 的人裝了新版：四個 hook 都不動、不建資料夾；其他子指令印原因後失敗；只有 init 建得出來", (t) => {
  const w = world(t, { legacy: false });
  const before = w.tree(w.dir);
  quiet(w.hook("stop", { last_assistant_message: Q(1) }));
  quiet(w.hook("pre-tool-use", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "q", options: [] }] } }));
  quiet(w.hook("post-tool-use", { tool_name: "AskUserQuestion", tool_input: { questions: [] }, tool_response: { answers: { q: "a" } } }));
  for (const args of [["state"], ["context", "--tag", "x"], ["answer", "--tag", "x", "--answer", "a"], ["auto", "--tag", "x"], ["undo", "--tag", "x"], ["import"], ["trial-report", "--until", "2026-10-15"], ["predict", "--id", "p"], ["verdict", "--prediction", "p", "--hit", "yes"]]) {
    const r = w.cli(args);
    assert.equal(r.code, 1, args[0]);
    assert.match(r.err, /沒有紀錄資料夾/, args[0]);
  }
  assert.equal(w.cli(["migrate"]).code, 1, "沒有舊紀錄可以搬");
  assert.deepEqual(w.tree(w.dir), before, "什麼都沒寫");
  assert.equal(w.cli(["init"]).out, w.moved);
  assert.equal(w.home(), w.moved);
  assert.match(read(path.join(w.dir, ".worktree-console", ".gitignore")), /^advisor\/$/m);
  w.hook("stop", { last_assistant_message: Q(1) });
  assert.equal(rows(path.join(w.moved, "predictions.jsonl")).filter((l) => l.includes('"start"')).length, 1);
  const named = world(t, { legacy: false });
  const missing = path.join(named.dir, "nope");
  assert.equal(named.cli(["answer", "--tag", "x", "--answer", "a"], { ADVISOR_HOME: missing }).code, 1);
  assert.equal(fs.existsSync(missing), false);
  assert.equal(named.cli(["init"], { ADVISOR_HOME: missing }).out, missing);
});

test("移除 agent-skills、留著 ~/.advisor 的人跑 init：不另外建立，請他用 migrate", (t) => {
  const w = world(t);
  w.install([]);
  const r = w.cli(["init"]);
  assert.equal(r.code, 1);
  assert.match(r.err, /migrate/);
  assert.equal(fs.existsSync(w.moved), false);
});

// --- hook ---

test("四個 hook 事件都登記在本外掛，指到同一支 advisor-record.mjs、5 秒逾時", () => {
  const { hooks } = JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8"));
  const found = Object.entries(hooks).flatMap(([event, list]) => list.flatMap((e) => e.hooks.filter((h) => h.command.includes("advisor-record.mjs")).map((h) => [event, e.matcher ?? null, h.command.split(" ").at(-1), h.timeout])));
  assert.deepEqual(found.sort(), [["PostToolUse", "AskUserQuestion", "post-tool-use", 5], ["PreToolUse", "AskUserQuestion", "pre-tool-use", 5], ["Stop", null, "stop", 5], ["UserPromptSubmit", null, "user-prompt", 5]]);
});

test("hook 出錯不擋子 session：紀錄壞掉、資料夾唯讀、檔案鎖沒放，都 exit 0、不輸出、5 秒內結束", (t) => {
  const w = world(t);
  fs.appendFileSync(path.join(w.old, "answers.jsonl"), "\u0000{{{\n[1,2\n");
  fs.appendFileSync(path.join(w.old, "predictions.jsonl"), "null\n3\n");
  const all = (note) => {
    for (const r of [w.hook("stop", { last_assistant_message: Q(5) }), w.tab(Q(6), "a"), w.hook("pre-tool-use", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: note, options: [] }] } }), w.hook("post-tool-use", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: note, options: [] }] }, tool_response: { answers: { q: "a" } } }), w.hook("stop", "{不是 JSON")]) {
      quiet(r, note);
      assert.ok(r.ms < 5000, `${note}：${r.ms} ms`);
    }
  };
  all("紀錄壞掉");
  const lock = path.join(w.dir, ".worktree-console", ".state", "advisor.lock");
  const before = rows(path.join(w.old, "answers.jsonl")).length;
  fs.writeFileSync(lock, `${process.pid} live`);
  const held = w.tab(Q(7), "a");
  quiet(held, "鎖沒放");
  assert.ok(held.ms >= 1800 && held.ms < 4000, `等到 2 秒就放棄：${held.ms} ms`);
  assert.equal(rows(path.join(w.old, "answers.jsonl")).length, before);
  fs.rmSync(lock);
  spawnSync("chmod", ["-R", "a-w", w.old]);
  all("資料夾唯讀");
});

test("等授權、中控台自己的 session、不在管理名單的 session、管理名單壞掉：不預測、不記回答", (t) => {
  const w = world(t);
  const before = w.tree(w.old);
  const ask = { last_assistant_message: Q(5) };
  quiet(w.hook("stop", ask, { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" }));
  fs.mkdirSync(path.join(w.dir, ".config", "worktree-console"), { recursive: true });
  fs.writeFileSync(path.join(w.dir, ".config", "worktree-console", "consoles.json"), '["w1:p1"]');
  quiet(w.tab(Q(5), "a", { HERDR_ENV: "1", HERDR_PANE_ID: "w1:p1" }));
  quiet(w.hook("stop", { ...ask, cwd: w.dir }));
  quiet(w.hook("pre-tool-use", { tool_name: "Bash", tool_input: { command: "ls" } }));
  fs.writeFileSync(path.join(w.dir, ".worktree-console", ".state", "managed.json"), "{壞");
  quiet(w.hook("stop", ask));
  assert.deepEqual(w.tree(w.old), before);
});

// --- 新舊兩支 hook ---

test("安裝中的 agent-skills 還帶舊 hook 時新 hook 不動；裝了好幾份時任何一份還帶著都算；中控台照樣讀得到舊 hook 寫的預測、代回照常", (t) => {
  const w = world(t, { installs: 2 });
  w.install([false, true]);
  const before = w.tree(w.old);
  quiet(w.hook("stop", { last_assistant_message: Q(5) }));
  quiet(w.tab(Q(5), "a"));
  assert.deepEqual(w.tree(w.old), before);
  fs.appendFileSync(path.join(w.old, "predictions.jsonl"), jsonl([start("pold", new Date().toISOString(), { path: w.work, tag: "T2" }), done("pold", new Date().toISOString())]));
  assert.equal(w.eval(`console.log(JSON.stringify(A.loadAdvice().get(${JSON.stringify(w.work)}).at(-1).id))`), "pold");
  assert.equal(w.cli(["auto", "--tag", "T2", "--path", w.work, "--prediction", "pold"]).out, "a");
  w.install([false, false]);
  quiet(w.hook("stop", { last_assistant_message: Q(5) }));
  assert.equal(rows(path.join(w.old, "predictions.jsonl")).filter((l) => JSON.parse(l).event === "start").length, 3, "舊 hook 拿掉後新 hook 接手");
});

test("同一次停下被兩支 hook 各記一筆：不論誰先寫，讀出來只有一筆預測，用哪個編號代回、審核都對得上，代回過就不再代回", (t) => {
  for (const order of [["pa", "pb"], ["pb", "pa"]]) {
    const w = world(t);
    const at = (s) => new Date(Date.now() - 60_000 + s * 1000).toISOString();
    fs.writeFileSync(path.join(w.old, "predictions.jsonl"), jsonl([start(order[0], at(0), { path: w.work, tag: "T2" }), start(order[1], at(1), { path: w.work, tag: "T2" }), { event: "fail", ref: order[1], at: at(2), error: "timeout" }, done(order[0], at(5)), done(order[1], at(6), { answer: "b" })]));
    const list = () => w.eval(`console.log(JSON.stringify(A.loadAdvice().get(${JSON.stringify(w.work)}) ?? []))`);
    assert.deepEqual(list().map((p) => [p.id, p.status, p.answer]), [[order[0], "ready", "a"]]);
    assert.equal(w.cli(["auto", "--tag", "T2", "--path", w.work, "--prediction", order[1]]).code, 0);
    assert.deepEqual(list(), []);
    for (const id of order) assert.equal(w.cli(["auto", "--tag", "T2", "--path", w.work, "--prediction", id]).code, 1, "同一題不代回第二次");
    assert.equal(w.cli(["verdict", "--prediction", order[1], "--hit", "yes"]).code, 0);
    assert.deepEqual(rows(path.join(w.old, "answers.jsonl")).slice(-2).map((l) => JSON.parse(l)).map((l) => [l.event, l.source ?? l.hit]), [["answer", "auto"], ["judge", true]]);
  }
});

test("同一個回答被兩支 hook 各記一筆：讀出來只算一筆，判定跟著留下的那筆；代回沒審過不會變成猜中；超過 10 秒的不併", (t) => {
  const w = world(t);
  const now = Date.now() - 600_000;
  const at = (s) => new Date(now + s * 1000).toISOString();
  fs.writeFileSync(path.join(w.old, "answers.jsonl"), jsonl([answered("a1", at(0)), answered("a2", at(1)), { event: "judge", ref: "a2", hit: true }, answered("a9", at(30))]));
  const got = () => w.eval("console.log(JSON.stringify(A.answerLines().map((l) => [l.event, l.id ?? l.ref, l.hit ?? null])))");
  assert.deepEqual(got(), [["answer", "a1", null], ["judge", "a1", true], ["answer", "a9", null]]);
  assert.equal(w.cli(["migrate"]).code, 0);
  const later = (s) => new Date(Date.now() + 1000 + s * 1000).toISOString();
  fs.appendFileSync(path.join(w.moved, "answers.jsonl"), jsonl([answered("g1", later(0), { source: "auto", question: Q(8), answer: "b", trial: false })]));
  fs.appendFileSync(path.join(w.old, "answers.jsonl"), jsonl([answered("t1", later(60), { question: Q(8), answer: "b" }), { event: "judge", ref: "t1", hit: true }]));
  assert.deepEqual(got().slice(3), [["answer", "g1", null]], "搬家後舊 hook 看不到中控台的記號，同一句不再算一次，也不替代回打分數");
});

test("兩支 hook 同時寫（新的有鎖、舊的沒鎖）：讀出來仍是一筆", async (t) => {
  const w = world(t);
  const tpath = w.say(Q(5));
  const oldLine = () => fs.appendFileSync(path.join(w.old, "answers.jsonl"), jsonl([answered("aold", new Date().toISOString(), { sessionId: "s-9", question: Q(5), answer: "b" })]));
  const child = spawn(process.execPath, [hook, "user-prompt"], { env: w.env({ ADVISOR_MODEL_CMD: "exit 1" }) });
  const closed = new Promise((r) => child.on("close", r));
  child.stdin.end(JSON.stringify({ session_id: "s-9", cwd: w.work, prompt: "b", transcript_path: tpath }));
  await new Promise((r) => setTimeout(r, 60));
  oldLine();
  await closed;
  assert.equal(w.eval("console.log(JSON.stringify(A.answerLines().filter((l) => l.sessionId === 's-9').length))"), 1);
});

test("寫入時去重：同 session、同題 10 秒內已有一筆回答，hook 就不再寫；別題、別的 session、代錯改正與判定照寫", (t) => {
  const w = world(t);
  const file = path.join(w.old, "answers.jsonl");
  const add = (id, extra) => fs.appendFileSync(file, jsonl([answered(id, new Date().toISOString(), { sessionId: "s-9", ...extra })]));
  const n = () => rows(file).length;
  add("c1", { source: "console", question: Q(5), answer: "a，順便" });
  let before = n();
  quiet(w.tab(Q(5), "a，順便補測試"));
  assert.equal(n(), before, "回答的字不同也不重寫");
  quiet(w.tab(Q(6), "a"));
  assert.equal(n(), before + 1, "別題照寫");
  quiet(w.hook("user-prompt", { session_id: "s-8", prompt: "a", transcript_path: w.say(Q(5)) }));
  assert.equal(n(), before + 2, "別的 session 照寫");
  add("g5", { source: "auto", question: Q(7), tag: "T5", predictionId: "p5" });
  before = n();
  assert.equal(w.cli(["override", "--tag", "T5", "--answer", "c"]).code, 0);
  assert.equal(w.cli(["verdict", "--prediction", "p5", "--hit", "no"]).code, 0);
  assert.equal(n(), before + 2);
});

// --- 檔案鎖 ---

test("20 個程序同時寫、穿插 undo 整檔重寫、同時有沒帶鎖的舊 hook 在寫：行數正確、沒有半行，其他行原文不動", async (t) => {
  const w = world(t);
  const file = path.join(w.old, "answers.jsonl");
  const original = rows(file);
  const run = (code) => new Promise((resolve) => spawn(process.execPath, ["--input-type=module", "-e", `import * as A from ${JSON.stringify(adviceUrl)};\nimport fs from "node:fs";\n${code}`], { env: w.env(), stdio: "inherit" }).on("close", resolve));
  const writers = Array.from({ length: 20 }, (_, i) =>
    run(`for (let k = 0; k < 10; k++) A.appendRecord(A.advisorHome(), "answers.jsonl", { event: "answer", id: "w${i}-" + k, tag: "W", pad: "字".repeat(400) });`),
  );
  const undos = Array.from({ length: 4 }, () => run(`let n = 0; while (n < 5) { if (A.removeRecord(A.advisorHome(), "answers.jsonl", (l) => l.tag === "W")) n++; }`));
  const old = run(`for (let k = 0; k < 200; k++) { fs.appendFileSync(${JSON.stringify(file)}, JSON.stringify({ event: "answer", id: "old" + k, tag: "O" }) + "\\n"); await new Promise((r) => setTimeout(r, 2)); }`);
  assert.deepEqual(await Promise.all([...writers, ...undos, old]), Array(25).fill(0));
  const text = read(file);
  assert.ok(text.endsWith("\n"));
  const lines = rows(file);
  assert.deepEqual(lines.slice(0, original.length), original);
  const added = lines.slice(original.length).map((l) => JSON.parse(l));
  assert.equal(added.filter((l) => l.tag === "W").length, 200 - 20);
  assert.equal(added.filter((l) => l.tag === "O").length, 200, "舊 hook 寫的一行都沒掉");
  assert.equal(new Set(added.map((l) => l.id)).size, added.length);
});

test("拿著鎖的程序被砍：hook、auto、verdict、讀取都接得下去；鎖留著沒放、程序還在時，hook 2 秒放棄、auto 與 verdict 幾秒後接手", (t) => {
  const w = world(t);
  const lock = path.join(w.dir, ".worktree-console", ".state", "advisor.lock");
  const killed = spawnSync(process.execPath, ["--input-type=module", "-e", `import * as A from ${JSON.stringify(adviceUrl)};\nA.withLock(A.advisorHome(), () => process.kill(process.pid, "SIGKILL"));`], { env: w.env() });
  assert.equal(killed.signal, "SIGKILL");
  assert.ok(fs.existsSync(lock));
  const before = rows(path.join(w.old, "answers.jsonl")).length;
  quiet(w.tab(Q(5), "a"));
  assert.equal(rows(path.join(w.old, "answers.jsonl")).length, before + 1, "死掉的程序留下的鎖馬上接手");
  fs.appendFileSync(path.join(w.old, "predictions.jsonl"), jsonl([start("px", new Date().toISOString(), { path: w.work, tag: "T2", question: Q(8) }), done("px", new Date().toISOString())]));
  const hold = () => fs.writeFileSync(lock, `${process.pid} live`);
  hold();
  const began = Date.now();
  assert.equal(w.cli(["auto", "--tag", "T2", "--path", w.work]).code, 0);
  assert.ok(Date.now() - began < 10_000);
  hold();
  assert.equal(w.cli(["verdict", "--prediction", "px", "--hit", "yes"]).code, 0);
  hold();
  assert.ok(Array.isArray(w.eval("console.log(JSON.stringify(A.answerLines()))")), "watcher 讀紀錄不用等鎖");
});

test("檔尾停在寫到一半的地方：下一筆另起一行，半行留著、不黏在一起", (t) => {
  const w = world(t);
  const file = path.join(w.old, "answers.jsonl");
  fs.appendFileSync(file, '{"event":"answer","id":"half');
  assert.equal(w.cli(["answer", "--tag", "Z", "--answer", "a"]).code, 0);
  const lines = read(file).split("\n");
  assert.equal(lines.at(-3), '{"event":"answer","id":"half');
  assert.equal(JSON.parse(lines.at(-2)).tag, "Z");
});

test("undo 只拿掉那一行，其他行（多空白、不認得的欄位、壞行）原文不動；使用者晚寫進來的回答不會被當成代回撤掉", (t) => {
  const w = world(t);
  const file = path.join(w.old, "answers.jsonl");
  const before = read(file);
  fs.appendFileSync(file, jsonl([answered("g1", new Date().toISOString(), { source: "auto", tag: "T9", predictionId: "p9" })]));
  const late = jsonl([answered("t1", new Date().toISOString(), { tag: "T9", question: Q(9) })]);
  fs.appendFileSync(file, late);
  assert.equal(w.cli(["undo", "--tag", "T9", "--prediction", "p9"]).code, 0);
  assert.equal(read(file), before + late);
  assert.equal(w.cli(["undo", "--tag", "T9", "--prediction", "p9"]).code, 1);
});

// --- 搬家 ---

test("migrate --dry-run 只列檔名、行數、撞名，不寫任何東西；還帶舊 hook 時 migrate 拒絕並列出是哪幾份；設了 ADVISOR_HOME 也不搬", (t) => {
  const w = world(t, { installs: 2 });
  const before = w.tree(w.dir);
  const dry = w.cli(["migrate", "--dry-run"]);
  assert.equal(dry.code, 0);
  assert.match(dry.out, /answers\.jsonl：4 行/);
  assert.match(dry.out, /reports\/trial-2026-11-13\.md：1 行/);
  assert.match(dry.out, /撞名：沒有/);
  assert.match(dry.out, /不搬：answers\.jsonl\.bak-before/);
  assert.deepEqual(w.tree(w.dir), before);
  w.install([true, true]);
  const refused = w.cli(["migrate"]);
  assert.equal(refused.code, 1);
  assert.equal(refused.err.match(/advisor-record\.mjs/g).length, 2, "每一份都列");
  w.install([false, true]);
  assert.equal(w.cli(["migrate"]).code, 1, "任何一份還帶著都拒絕");
  assert.match(w.cli(["migrate", "--dry-run"]).out, /現在還不能搬/);
  fs.writeFileSync(path.join(w.dir, ".claude", "plugins", "installed_plugins.json"), "{壞");
  assert.match(w.cli(["migrate"]).err, /讀不懂 installed_plugins\.json/);
  w.install([false]);
  assert.equal(w.cli(["migrate"], { ADVISOR_HOME: w.old }).code, 1);
  assert.equal(fs.existsSync(w.moved), false);
  fs.mkdirSync(w.moved);
  fs.writeFileSync(path.join(w.moved, "answers.jsonl"), "別人的\n");
  assert.match(w.cli(["migrate", "--dry-run"]).out, /撞名 1 個檔/);
  assert.equal(w.cli(["migrate"]).code, 1);
  assert.equal(read(path.join(w.moved, "answers.jsonl")), "別人的\n");
});

test("migrate 是複製：舊資料夾一個位元組都不變、逐檔印行數、壞行也原文搬；設定與報告一起搬；再跑一次只說已經搬過", (t) => {
  const w = world(t);
  const before = w.tree(w.old);
  const r = w.cli(["migrate"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /answers\.jsonl：舊 4 行、新 4 行，逐行相同/);
  assert.deepEqual(w.tree(w.old), before);
  const after = w.tree(w.moved);
  for (const n of ["answers.jsonl", "predictions.jsonl", "history.jsonl", "config.json", "reports/trial-2026-11-13.md"]) assert.equal(after[n], before[n], n);
  assert.equal("answers.jsonl.bak-before" in after, false);
  assert.equal(w.home(), w.moved);
  assert.match(w.cli(["migrate"]).out, /已經搬過了/);
  assert.deepEqual(w.tree(w.old), before);
  const automation = { version: 1, trial: { from: "2026-10-30", until: "2026-11-13" } };
  fs.mkdirSync(path.join(w.dir, ".config", "worktree-console"), { recursive: true });
  fs.writeFileSync(path.join(w.dir, ".config", "worktree-console", "automation.json"), JSON.stringify(automation));
  assert.equal(w.eval(`const { trialStep } = await import(${JSON.stringify(pathToFileURL(path.join(scripts, "automation.mjs")).href)}); console.log(JSON.stringify(trialStep()))`), null, "出過的到期報告不再跳一次");
});

test("migrate 對不上就 exit 1、不切換；中途被砍掉再跑一次結果相同；複製後才多出來的行不算對不上", (t) => {
  const w = world(t);
  const before = w.tree(w.old);
  const bad = w.eval(`import fs from "node:fs"; console.log(JSON.stringify(M.migrate({ copy: (f, raw) => fs.writeFileSync(f, raw.split("\\n").slice(1).join("\\n"), "latin1") })))`);
  assert.equal(bad.ok, false);
  assert.match(bad.lines.join("\n"), /內容對不上[\s\S]*沒有切換/);
  assert.equal(w.home(), w.old);
  const killed = spawnSync(process.execPath, ["--input-type=module", "-e", `import * as M from ${JSON.stringify(moveUrl)};\nimport fs from "node:fs";\nlet n = 0;\nM.migrate({ copy: (f, raw) => { fs.writeFileSync(f, raw.slice(0, 50), "latin1"); if (++n === 2) process.kill(process.pid, "SIGKILL"); } });`], { env: w.env() });
  assert.equal(killed.signal, "SIGKILL");
  assert.equal(w.home(), w.old, "砍掉時還沒切換");
  const line = jsonl([answered("late", "2026-10-03T00:00:00.000Z")]);
  const r = w.eval(`import fs from "node:fs"; console.log(JSON.stringify(M.migrate({ copy: (f, raw) => { fs.writeFileSync(f, raw, "latin1"); if (f.endsWith("answers.jsonl")) fs.appendFileSync(${JSON.stringify(path.join(w.old, "answers.jsonl"))}, ${JSON.stringify(line)}); } })))`);
  assert.equal(r.ok, true, r.lines.join("\n"));
  assert.match(r.lines.join("\n"), /answers\.jsonl：舊 4 行、新 4 行/);
  assert.equal(read(path.join(w.moved, "answers.jsonl")), Buffer.from(before["answers.jsonl"], "latin1").toString("utf8"));
  assert.equal(w.eval("console.log(JSON.stringify(A.answerLines().some((l) => l.id === 'late')))"), true, "之後多的行由補行帶進來");
});

test("補行：舊 session 之後寫的行每行只補一次、逐字相同；兩行一模一樣、別台插在中間的也對；undo 撤回的不會回來；寫到一半的等寫完再補", (t) => {
  const w = world(t);
  assert.equal(w.cli(["migrate"]).code, 0);
  const oldFile = path.join(w.old, "answers.jsonl");
  const newFile = path.join(w.moved, "answers.jsonl");
  const n0 = rows(newFile).length;
  const readOnce = () => w.eval("console.log(JSON.stringify(A.readRecords('answers.jsonl').length))");
  const odd = '{"zz":1,   "event":"answer","id":"o1","source":"import"}\n';
  fs.appendFileSync(oldFile, odd + odd);
  readOnce();
  readOnce();
  assert.deepEqual(rows(newFile).slice(n0), [odd.trim(), odd.trim()]);
  fs.appendFileSync(oldFile, odd);
  readOnce();
  assert.equal(rows(newFile).length, n0 + 3, "第三行一模一樣的也只多一行");
  const lines = rows(oldFile);
  const other = jsonl([answered("mac2", "2026-10-01T12:00:00.000Z", { tag: "M" })]).trim();
  fs.writeFileSync(oldFile, `${[lines[0], other, ...lines.slice(1)].join("\n")}\n`);
  readOnce();
  readOnce();
  assert.deepEqual(rows(newFile).slice(n0 + 3), [other], "插在中間的只補那一行");
  assert.equal(w.cli(["undo", "--tag", "M"]).code, 0);
  fs.appendFileSync(oldFile, '{"event":"answer","id":"ha');
  readOnce();
  assert.equal(rows(newFile).length, n0 + 3, "撤回的不補回來，半行先不補");
  fs.appendFileSync(oldFile, 'lf","source":"import"}\n');
  readOnce();
  assert.equal(rows(newFile).at(-1), '{"event":"answer","id":"half","source":"import"}');
  assert.equal(rows(newFile).length, n0 + 4);
});

test("補行補到一半被砍：不論停在寫入前、寫一半、寫完還沒記，下次都剛好各補一次", (t) => {
  for (const stage of ["before", "partial", "after"]) {
    const w = world(t);
    assert.equal(w.cli(["migrate"]).code, 0);
    const newFile = path.join(w.moved, "answers.jsonl");
    const base = read(newFile);
    const fresh = [answered("n1", "2026-10-04T00:00:00.000Z"), answered("n2", "2026-10-05T00:00:00.000Z")].map((l) => JSON.stringify(l));
    fs.appendFileSync(path.join(w.old, "answers.jsonl"), `${fresh.join("\n")}\n`);
    const raw = Buffer.from(`${fresh.join("\n")}\n`).toString("latin1");
    const step = w.eval(`const raw = ${JSON.stringify(raw)}; console.log(JSON.stringify({ name: "answers.jsonl", offset: ${Buffer.byteLength(base)}, length: raw.length, hash: A.hashLine(raw), counts: A.countLines(raw.split("\\n")) }))`);
    fs.writeFileSync(path.join(w.moved, "legacy-pending.json"), JSON.stringify(step));
    if (stage === "partial") fs.appendFileSync(newFile, fresh[0].slice(0, 30));
    if (stage === "after") fs.appendFileSync(newFile, `${fresh.join("\n")}\n`);
    w.eval("A.readRecords('answers.jsonl'); console.log('1')");
    assert.equal(read(newFile), `${base}${fresh.join("\n")}\n`, stage);
    assert.equal(fs.existsSync(path.join(w.moved, "legacy-pending.json")), false);
  }
});

test("好幾個程序同時讀，一樣只補一次", async (t) => {
  const w = world(t);
  assert.equal(w.cli(["migrate"]).code, 0);
  const n = rows(path.join(w.moved, "answers.jsonl")).length;
  fs.appendFileSync(path.join(w.old, "answers.jsonl"), jsonl(Array.from({ length: 50 }, (_, i) => answered(`m${i}`, "2026-10-06T00:00:00.000Z", { sessionId: `m${i}` }))));
  await Promise.all(Array.from({ length: 8 }, () => new Promise((r) => spawn(process.execPath, [script, "state"], { env: w.env() }).on("close", r))));
  assert.equal(rows(path.join(w.moved, "answers.jsonl")).length, n + 50);
});

test("升級後還沒搬：出題、回答、代回、撤回都做過，~/.advisor 既有的行原文不動，也不多出新種類的檔", (t) => {
  const w = world(t);
  const lines = Object.fromEntries(Object.entries(w.tree(w.old)).filter(([n]) => n.endsWith(".jsonl")));
  w.hook("stop", { last_assistant_message: Q(5) });
  quiet(w.tab(Q(6), "a"));
  fs.appendFileSync(path.join(w.old, "predictions.jsonl"), jsonl([start("px", new Date().toISOString(), { path: w.work, tag: "T2", question: Q(8) }), done("px", new Date().toISOString())]));
  assert.equal(w.cli(["auto", "--tag", "T2", "--path", w.work, "--prediction", "px"]).code, 0);
  assert.equal(w.cli(["undo", "--tag", "T2", "--prediction", "px"]).code, 0);
  const after = w.tree(w.old);
  for (const [n, text] of Object.entries(lines)) assert.ok(after[n].startsWith(text), n);
  const extra = Object.keys(after).filter((n) => !(n in lines) && !["config.json", "reports/trial-2026-11-13.md", "answers.jsonl.bak-before"].includes(n));
  assert.deepEqual(extra.sort(), [".gitignore", "marks.json", "state.json"], "都是舊版本來就會寫的檔");
  assert.equal(fs.existsSync(w.moved), false, "沒有程式會自動搬");
});

test("備份：搬家後的紀錄用自己的本機 git 庫、一天最多一次；外層事件紀錄之後再 commit 也沒有 advisor 的檔", (t) => {
  const w = world(t);
  const logUrl = pathToFileURL(path.join(scripts, "log.mjs")).href;
  const git = (dir, ...args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" }).stdout.trim();
  const outer = path.join(w.dir, ".worktree-console");
  const commit = (at) => w.eval(`const L = await import(${JSON.stringify(logUrl)}); console.log(JSON.stringify([L.commitLog({ force: true, now: ${at} }), M.backupRecords({ now: ${at} })]))`);
  const now = Date.now();
  assert.equal(commit(now)[1], false, "還沒搬就不備份 ~/.advisor");
  assert.equal(fs.existsSync(path.join(w.old, ".git")), false);
  assert.equal(w.cli(["migrate"]).code, 0);
  assert.equal(commit(now)[1], true);
  fs.appendFileSync(path.join(w.moved, "answers.jsonl"), "{}\n");
  assert.equal(commit(now)[1], false, "同一天不再備份");
  assert.equal(commit(now + 86400_000)[1], true, "隔天再備份");
  fs.writeFileSync(path.join(outer, "2026-10-10.jsonl"), "{}\n");
  assert.equal(commit(now + 1800_000)[0], true);
  assert.equal(git(outer, "ls-files").split("\n").filter((f) => f.startsWith("advisor")).length, 0);
  assert.equal(git(outer, "status", "--porcelain"), "");
  assert.equal(git(w.moved, "remote"), "");
  const kept = git(w.moved, "ls-files").split("\n");
  assert.ok(kept.includes("answers.jsonl"));
  assert.equal(kept.some((f) => /marks|state\.json|lock/.test(f)), false);
});

test("搬家前後 asks、qa、asked-before、layout、involvement 的輸出相同", (t) => {
  const w = world(t);
  const day = new Date(Date.now() - 3600_000).toISOString();
  fs.appendFileSync(path.join(w.old, "answers.jsonl"), jsonl([answered("n1", day, { predictionId: "p1" }), answered("n2", day, { source: "auto", question: Q(3), answer: "a" })]));
  const all = () =>
    [["console.mjs", "asks"], ["console.mjs", "qa", "--days", "2"], ["console.mjs", "asked-before", "單元測試"], ["involvement.mjs"]].map(([f, ...args]) => {
      const r = spawnSync(process.execPath, [path.join(scripts, f), ...args], { encoding: "utf8", env: w.env() });
      return [r.status, r.stdout, r.stderr];
    });
  const now = Date.now();
  fs.appendFileSync(path.join(w.old, "predictions.jsonl"), jsonl([start("pl", new Date(now - 5000).toISOString(), { path: w.work, tag: "T2", question: Q(8) }), done("pl", new Date(now - 4000).toISOString())]));
  const layout = () =>
    w.eval(`const { layoutFor } = await import(${JSON.stringify(pathToFileURL(path.join(scripts, "layout.mjs")).href)});
const session = { paneKey: "p", since: ${now - 6000}, status: { kind: "waiting", text: ${JSON.stringify(Q(8))} } };
const row = { label: "T2", path: ${JSON.stringify(w.work)}, sessions: [session] };
console.log(JSON.stringify(layoutFor([row], "T2", { ok: ["1：a"], self: [], hits: [{ row, session }], tagOf: () => "T2", line: null })));`);
  const before = [all(), layout()];
  assert.match(before[0][0][1], /本期 1 次/);
  assert.ok(before[1].some((l) => l.includes("`[T2]` 建議：a")), before[1].join("\n"));
  assert.equal(w.cli(["migrate"]).code, 0);
  assert.deepEqual([all(), layout()], before);
});

test("使用者回答後才完成的預測不算進猜中率；自由提問的預測不代回", (t) => {
  const w = world(t);
  const at = new Date().toISOString();
  fs.appendFileSync(path.join(w.old, "predictions.jsonl"), jsonl([start("late", at, { path: w.work, tag: "T2", question: Q(8) })]));
  assert.equal(w.cli(["answer", "--tag", "T2", "--path", w.work, "--answer", "a"]).code, 0);
  fs.appendFileSync(path.join(w.old, "predictions.jsonl"), jsonl([done("late", new Date().toISOString())]));
  const rec = JSON.parse(rows(path.join(w.old, "answers.jsonl")).at(-1));
  assert.deepEqual([rec.predictionStatus, rec.prediction, rec.trial], ["late", null, false]);
  fs.writeFileSync(path.join(w.old, "free-predictions.jsonl"), jsonl([start("f1", at, { path: w.work, tag: "T2", kind: "free", question: "要不要更新？" }), done("f1", at)]));
  assert.equal(w.cli(["auto", "--tag", "T2", "--path", w.work, "--prediction", "f1"]).code, 1);
  assert.equal(w.eval(`console.log(JSON.stringify(A.loadAdvice().get(${JSON.stringify(w.work)}) ?? []))`).length, 0, "橫條與代回讀不到");
});
