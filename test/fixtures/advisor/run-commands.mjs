// Runs every advisor subcommand and all four hook events over one seeded records folder, and returns what they printed and wrote with
// ids, times and paths evened out. `old-outputs.json` is this run against agent-skills e1bab4e, before the move:
//   node test/fixtures/advisor/run-commands.mjs <advisor.mjs> <advisor-record.mjs> > test/fixtures/advisor/old-outputs.json
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const Q = (n, body = "要不要先跑一次單元測試？") => `**第 ${n} 題：${body}**\n\n- **a.** 同意：先跑\n- **b.** 不同意：請說要改哪裡\n\n建議：a，改動小跑得快`;
const jsonl = (list) => list.map((l) => `${JSON.stringify(l)}\n`).join("");
const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");

function seed(dir) {
  const home = path.join(dir, "advisor");
  for (const d of ["advisor", "wc", "wclog/.state", "work", "sdf", "claude", "transcripts"]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  const day = (n, h = 10) => new Date(Date.UTC(2026, 9, n, h)).toISOString();
  const trial = Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, ts: day(1 + i), event: "answer", source: "console", tag: "T1", type: "流程關卡", trial: true, hit: i !== 3, question: Q(i), prediction: "a", answer: "a" }));
  const held = { id: "o1", ts: day(9), event: "answer", source: "tab", kind: "text", type: "範圍與目標", predictionStatus: "ready", predictionId: "po1", principle: "範圍與目標", precedent: "h1", trial: false, hit: null, question: Q(2, "這樣可以定稿了嗎？"), prediction: "a", answer: "a" };
  const unjudged = { id: "u1", ts: day(9, 12), event: "answer", source: "tab", type: "技術做法選擇", predictionStatus: "ready", predictionId: "pu1", trial: false, hit: null, question: Q(4), prediction: "a", answer: "b" };
  const auto = { id: "g1", ts: day(10), event: "answer", source: "auto", tag: "T1", path: "/w/t1", sessionId: "s-t1", type: "流程關卡", predictionStatus: "ready", predictionId: "pg1", trial: false, hit: null, question: Q(9, "API 欄位要改名嗎？"), prediction: "a", answer: "a" };
  fs.writeFileSync(path.join(home, "answers.jsonl"), jsonl([...trial, held, unjudged, auto]));
  fs.writeFileSync(path.join(home, "history.jsonl"), jsonl([{ id: "h1", ts: day(1), event: "answer", source: "import", kind: "text", question: Q(1), childSuggestion: "a", answer: "a，順便跑測試", type: "流程關卡" }, { id: "h2", ts: day(2), event: "answer", source: "import", kind: "text", question: Q(2, "欄位名稱用哪個？"), childSuggestion: "b", answer: "b", type: "技術做法選擇" }]));
  const done = { answer: "a", reason: "測過了", type: "流程關卡", principle: null, precedent: "h1", stage: "實作中", format: "訪談題", keywords: ["API"], change: 10, verb: null, tier: null };
  fs.writeFileSync(path.join(home, "predictions.jsonl"), jsonl([{ event: "start", id: "pg1", at: day(10, 9), path: "/w/t1", sessionId: "s-t1", tag: "T1", kind: "text", question: auto.question }, { event: "done", ref: "pg1", at: day(10, 9), ...done }]));
  fs.writeFileSync(path.join(dir, "wclog", "2026-10-10.jsonl"), jsonl([{ ts: day(10), event: "stop", status: "waiting", sessionId: "s-t1", ticket: "T1", handle: "h", question: "x" }, { ts: day(10, 11), event: "answer", answer: "b", sessionId: "s-imp", ticket: "T7", via: "text" }]));
  fs.writeFileSync(path.join(dir, "transcripts", "s-imp.jsonl"), jsonl([{ type: "user", timestamp: day(10, 8), message: { role: "user", content: "開工" } }, { type: "assistant", timestamp: day(10, 9), message: { role: "assistant", content: [{ type: "text", text: Q(5, "用哪種寫法？") }] } }, { type: "user", timestamp: day(10, 11), message: { role: "user", content: "b" } }]));
  const work = path.join(dir, "work");
  fs.writeFileSync(path.join(dir, "wclog", ".state", "managed.json"), JSON.stringify({ script: path.join(dir, "stage.mjs"), consoles: ["w1:p1"], worktrees: [{ path: work, ticket: "T2", repo: "demo" }], handles: {} }));
  fs.writeFileSync(path.join(dir, "stage.mjs"), `console.log(JSON.stringify({ stage: "實作中", source: "dirty" }));\n`);
  fs.writeFileSync(path.join(dir, "wc", "automation.json"), JSON.stringify({ version: 1, trial: { from: "2026-10-01", until: "2026-10-15", predictFree: true }, actions: { auto: ["rebase"], batch: ["merge"], ask: ["production"] } }));
  fs.writeFileSync(
    path.join(dir, "model.mjs"),
    `import fs from "node:fs";
const p = fs.readFileSync(0, "utf8");
if (p.startsWith("判斷預測")) console.log(p.includes("實際回答：a") ? "yes" : "no");
else if (p.includes("prediction")) console.log(JSON.stringify({ prediction: "a" }));
else {
  const id = p.match(/^- id ([^（\\s]+)/m)?.[1] ?? null;
  console.log(JSON.stringify({ answer: "a", reason: "改動小。", type: "流程關卡", principle: null, precedent: id, urgent: null, change: 20, action: "rebase", brief: [{ question: "先跑測試？", plan: "先跑", impact: "測試" }] }));
}
`,
  );
  return { home, work };
}

export function runAll({ script, hook }) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "advisor-parity-")));
  try {
    const { home, work } = seed(dir);
    const env = { ...process.env, HOME: dir, ADVISOR_HOME: home, WORKTREE_CONSOLE_HOME: path.join(dir, "wc"), WORKTREE_CONSOLE_LOG_DIR: path.join(dir, "wclog"), SARA_DEV_FLOW_HOME: path.join(dir, "sdf"), CLAUDE_CONFIG_DIR: path.join(dir, "claude"), ADVISOR_CONSOLE_SCRIPT: path.join(dir, "stage.mjs"), ADVISOR_MODEL_CMD: `"${process.execPath}" "${path.join(dir, "model.mjs")}"` };
    for (const k of Object.keys(env)) if (/^(HERDR_|AGENT_SKILLS_ROOT|NODE_OPTIONS)/.test(k)) delete env[k];
    const steps = [];
    const run = (label, argv, input = "") => {
      const r = spawnSync(process.execPath, argv, { encoding: "utf8", input, env, cwd: dir, timeout: 30_000 });
      steps.push({ label, code: r.status, out: r.stdout, err: r.stderr });
      return r;
    };
    const cli = (...args) => run(args.filter((a) => !a.startsWith("p") || a.length < 9).join(" "), [script, ...args]);
    const fire = (event, input) => run(`hook ${event}`, [hook, event], JSON.stringify({ session_id: "s-2", cwd: work, ...input }));
    const lines = (name) => read(path.join(home, name)).split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const settled = (count, name = "predictions.jsonl") => {
      for (let i = 0; i < 200 && lines(name).filter((l) => l.event === "done").length < count; i++) spawnSync("sleep", ["0.05"]);
    };
    const judged = (n) => {
      for (let i = 0; i < 200 && lines("answers.jsonl").filter((l) => l.event === "judge").length < n; i++) spawnSync("sleep", ["0.05"]);
    };
    const transcript = (text) => {
      const file = path.join(dir, "t.jsonl");
      fs.writeFileSync(file, jsonl([{ type: "assistant", timestamp: "2026-10-19T00:00:01Z", message: { role: "assistant", content: [{ type: "text", text }] } }]));
      return file;
    };
    const lastStart = (name = "predictions.jsonl") => lines(name).filter((l) => l.event === "start").at(-1).id;

    cli("init");
    cli("state");
    cli("import", "--log-dir", path.join(dir, "wclog"), "--transcripts", path.join(dir, "transcripts"));
    cli("backtest", "--all");
    run("context", [script, "context", "--tag", "T1", "--path", work, "--question", "-"], Q(1));
    run("suggest done", [script, "suggest", "--tag", "T1", "--kind", "done", "--type", "下一步指令", "--answer", "開 MR", "--reason", "測過了", "--question", "-"], "全部完成。");
    cli("suggest", "--tag", "T1", "--kind", "auth");
    fire("stop", { last_assistant_message: `先說明。\n\n${Q(1)}` });
    settled(2);
    cli("suggestion", "--tag", "T2", "--path", work);
    cli("auto", "--tag", "T2", "--path", work);
    cli("undo", "--tag", "T2");
    cli("auto", "--tag", "T2", "--path", work);
    cli("answer", "--tag", "T2", "--path", work, "--answer", "b");
    run("verdict", [script, "verdict", "--prediction", lastStart(), "--hit", "yes"]);
    cli("override", "--tag", "T2", "--answer", "b");
    fire("stop", { last_assistant_message: Q(2, "要不要順便補一個測試？") });
    settled(3);
    cli("answer", "--tag", "T2", "--path", work, "--answer", "a", "--force");
    fs.rmSync(path.join(home, "marks.json"));
    fire("stop", { last_assistant_message: Q(3, "要不要把說明一起改？") });
    settled(4);
    fire("user-prompt", { prompt: "a", transcript_path: transcript(Q(3, "要不要把說明一起改？")) });
    fire("stop", { last_assistant_message: "第 1 題（gate#016a044c-1）：重置要不要進草稿\n\n" + Q(4, "這樣排版可以嗎？") });
    settled(5);
    cli("auto", "--tag", "T2", "--path", work);
    fire("user-prompt", { prompt: "a，照這樣", transcript_path: transcript(Q(4, "這樣排版可以嗎？")) });
    const menu = { questions: [{ question: "用哪個？", options: [{ label: "甲", description: "快" }, { label: "乙" }] }] };
    fire("pre-tool-use", { tool_name: "AskUserQuestion", tool_input: menu });
    settled(6);
    fire("post-tool-use", { tool_name: "AskUserQuestion", tool_input: menu, tool_response: { answers: { "用哪個？": "甲" } } });
    judged(4);
    fire("stop", { last_assistant_message: "做完了，要不要順便更新 README？" });
    settled(1, "free-predictions.jsonl");
    fire("user-prompt", { prompt: "a", transcript_path: transcript("做完了，要不要順便更新 README？") });
    run("judge", [script, "judge", "--id", "o1", "--hit", "yes"]);
    spawnSync("sleep", ["1"]);
    cli("judge-backlog");
    cli("trial-report", "--from", "2026-10-01", "--until", "2026-10-15");
    cli("trial-report", "--final");
    cli("state");
    cli("nope");

    const files = Object.fromEntries(["answers.jsonl", "predictions.jsonl", "free-predictions.jsonl", "history.jsonl", "backtest.jsonl", "reports/trial-2026-10-15.md", ".gitignore"].map((n) => [n, read(path.join(home, n)).split("\n")]));
    const ids = new Map();
    const even = (v) => {
      if (Array.isArray(v)) return v.map(even);
      if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, even(x)]));
      if (typeof v !== "string") return v;
      return v
        .replaceAll(dir, "<dir>")
        .replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, (m) => (m.startsWith("2026-10-") ? m : "<時間>"))
        .replace(/\b[apj](?=[a-z]*\d)[0-9a-z]{9,11}\b/g, (m) => (ids.has(m) ? ids.get(m) : (ids.set(m, `<id${ids.size + 1}>`), ids.get(m))))
        .replace(/\d+ 秒前/g, "N 秒前")
        .replace(/\d\d\/\d\d 你回/g, (m) => (m.startsWith("10/") ? m : "<日> 你回"));
    };
    return even({ steps, files });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [script, hook] = process.argv.slice(2).map((p) => path.resolve(p));
  console.log(JSON.stringify(runAll({ script, hook }), null, 1));
}
