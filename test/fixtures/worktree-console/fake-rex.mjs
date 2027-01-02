#!/usr/bin/env node
// Stand-in for the `rex` CLI: sessions, windows and blocks in $FAKE_REX_DIR/state.json, every call in calls.log,
// every key and text in sends.jsonl together with what the terminal was waiting on.
import fs from "node:fs";
import path from "node:path";

const dir = process.env.FAKE_REX_DIR;
const raw = process.argv.slice(2);
const file = path.join(dir, "state.json");
const mutating = raw.some((a) => ["new", "close", "rename", "send", "send-key"].includes(a));
const lock = path.join(dir, "state.lock");
if (mutating) {
  for (;;) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
  }
  process.on("exit", () => fs.rmdirSync(lock));
}
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const save = () => {
  fs.writeFileSync(`${file}.${process.pid}`, JSON.stringify(state, null, 2));
  fs.renameSync(`${file}.${process.pid}`, file);
};
const log = (name, value) => fs.appendFileSync(path.join(dir, name), `${JSON.stringify(value)}\n`);
log("calls.log", raw);

const out = (value) => {
  process.stdout.write(typeof value === "string" ? value : JSON.stringify(value));
  process.exit(0);
};
const error = (message, code) => {
  process.stderr.write(`Error: ${message}\n`);
  process.exit(code);
};
const dashes = raw.indexOf("--");
const argv = dashes < 0 ? [] : raw.slice(dashes + 1);
const own = dashes < 0 ? raw : raw.slice(0, dashes);
const FLAGS = { "-s": 1, "-b": 1, "-c": 1, "--window": 1 };
const opts = {};
const args = [];
for (let i = 0; i < own.length; i++) {
  if (FLAGS[own[i]]) opts[own[i]] = own[++i];
  else if (own[i].startsWith("--")) opts[own[i].split("=")[0]] = own[i].split("=")[1] ?? true;
  else args.push(own[i]);
}
const what = args.slice(0, 2).join(" ");

if (opts["--autostart"] !== "false") error("the console must never start a server", 9);
if (process.env.FAKE_REX_FAIL) error("no Rex server is running at unix:///x, and autostart is disabled", 4);
if (process.env.FAKE_REX_HANG === what || process.env.FAKE_REX_HANG === args[0]) await new Promise((r) => setTimeout(r, 60_000));
if (process.env.FAKE_REX_BAD === what || process.env.FAKE_REX_BAD === args[0]) out('{"sessions":[{"session');

const windows = () => state.sessions.flatMap((s) => s.windows.map((w) => ({ s, w })));
// Without `-s`, only the caller's own session is searched.
const holder = (id) => state.sessions.find((s) => s.windows.some((w) => w.blocks.includes(id)))?.id;
const block = (id) => {
  const scope = opts["-s"] ?? process.env.REX_BLOCK;
  const reached = !scope || !holder(scope) || holder(scope) === holder(id);
  return (reached && state.blocks[id]) || error(`block target "${id}" not found`, 3);
};
const screenFile = (id) => path.join(dir, `screen-${id.slice(-4)}.txt`);
const RULE = "─".repeat(60);
const box = (text = "") => [RULE, `❯ ${text}`.trimEnd(), RULE, "  Opus 5.6  78% left"];
const transcript = (b) => {
  const base = process.env.CLAUDE_PROJECTS_DIR;
  if (!base || !b.session) return null;
  for (const d of fs.existsSync(base) ? fs.readdirSync(base) : []) {
    const f = path.join(base, d, `${b.session}.jsonl`);
    if (fs.existsSync(f)) return f;
  }
  return path.join(base, "fake-project", `${b.session}.jsonl`);
};
const append = (b, entries) => {
  const f = transcript(b);
  if (!f) return;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, entries.map((e) => JSON.stringify({ timestamp: new Date().toISOString(), ...e })).join("\n") + "\n");
};

// What Enter does with the typed text: a prompt becomes a turn and a finished reply; /goal shows Goal set.
function submit(b, id) {
  const text = b.draft ?? "";
  b.draft = "";
  if (!text) return;
  log("sends.jsonl", { via: "send", block: id, text, state: b.state });
  if (text.startsWith("/goal ")) {
    fs.writeFileSync(screenFile(id), (process.env.FAKE_REX_PASTE ? ["❯ [Pasted text #1 +3 lines]", "  paste again to expand"] : ["⎿ Goal set: …", ...box()]).join("\n"));
    b.state = "done";
    return;
  }
  if (/^\/(rename|remote-control)\b/.test(text)) return;
  if (!process.env.FAKE_REX_CONVERSE) return void (b.state = "working");
  if (!process.env.FAKE_REX_DEAF) append(b, [{ type: "user", message: { role: "user", content: text } }, { type: "assistant", message: { role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text: "依交棒說明：好的。" }] } }]);
  b.state = "done";
}

// An answered menu or permission prompt: the transcript gets the result of the call it was waiting on.
function answered(b) {
  const f = transcript(b);
  b.state = "working";
  b.ask = null;
  if (!f || !fs.existsSync(f)) return;
  const entries = fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const call = entries.flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : [])).filter((p) => p.type === "tool_use").at(-1);
  if (call) append(b, [{ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: call.id, content: "ok" }] } }]);
}

function open(session, label) {
  const n = ++state.seq;
  const id = `block:01a2d000-0000-7000-8000-${String(n).padStart(12, "0")}`;
  const sid = argv.indexOf("--session-id") >= 0 ? argv[argv.indexOf("--session-id") + 1] : argv.indexOf("--resume") >= 0 ? argv[argv.indexOf("--resume") + 1] : null;
  const exited = !!process.env.FAKE_REX_EXITS;
  state.blocks[id] = { cwd: fs.realpathSync(opts["-c"]), agent: exited ? null : path.basename(argv[0]), argv, session: sid, state: "idle", exited };
  if (process.env.FAKE_REX_NOT_READY) fs.writeFileSync(screenFile(id), [" Do you trust the files in this folder?", " ❯ 1. Yes, I trust this folder", "   2. No, exit", " Enter to confirm · Esc to cancel"].join("\n"));
  const w = { id: `window:${n}`, label: label ?? `Window ${String(n).padStart(8, "0")}`, blocks: [id] };
  session.windows.push(w);
  if (!session.active || opts["--focus"] !== "false") session.active = w.id;
  save();
  if (process.env.FAKE_REX_LOSE_REPLY) error("timed out waiting for the server", 5);
  return { w, id };
}

if (args[0] === "ls") out({ sessions: state.sessions.map((s) => ({ session_id: s.id, label: s.label })) });
if (what === "session inspect") {
  const s = state.sessions.find((x) => x.id === args[2]) ?? error("session not found", 3);
  const blocks = (w) => w.blocks.map((b) => ({ block_id: b, creator_name: state.blocks[b].kind ?? "com.superlogical.terminal" }));
  const list = process.env.FAKE_REX_HALF ? s.windows.slice(0, -1) : s.windows;
  if (s.windows.length === 0) out({ session_id: s.id, label: s.label, clients: [] });
  out({ session_id: s.id, label: s.label, active_window_id: s.active, windows: list.map((w) => ({ window_id: w.id, label: w.label, layers: [{ blocks: blocks(w) }] })) });
}
if (what === "block call") {
  const b = block(opts["-b"]);
  const proc = { pid: 1000 + state.sessions.length, name: b.agent ?? "zsh", argv0: b.agent ?? "/bin/zsh", cwd: b.cwd };
  if (args[2] === "size") out({ columns: 120, rows: b.rows ?? 38 });
  if (args[2] === "process") out(b.exited ? { last_exit: { exit_code: 1 } } : { last_exit: null, child: proc, foreground: proc });
  if (args[2] === "program_status") {
    const app = { app: "claude-code", effective_app: "claude-code", owner: { pid: proc.pid, name: "claude" } };
    out({ records: b.agent === "claude" && b.state && !b.exited ? [{ state: b.state, ...(b.ask ?? {}), ...app }, ...(b.children ?? []).map((c) => ({ ...app, ...c }))] : [] });
  }
}
if (args[0] === "capture") {
  const b = block(opts["-b"]);
  out(`${fs.existsSync(screenFile(opts["-b"])) ? fs.readFileSync(screenFile(opts["-b"]), "utf8") : b.agent ? box(b.draft).join("\n") : "$"}\n`);
}
if (args[0] === "send") {
  const b = block(opts["-b"]);
  if (process.env.FAKE_REX_SEND_FAIL) error("gone", 1);
  const text = args[1] ?? fs.readFileSync(0, "utf8");
  log("typed.jsonl", { block: opts["-b"], text, state: b.state });
  if (b.state === "blocked" && b.ask?.kind === "permission" && /^1/.test(text)) b.approved = true;
  b.draft = (b.draft ?? "") + text;
  if (process.env.FAKE_REX_ASKS_MEANWHILE) Object.assign(b, { state: "blocked", ask: { kind: "permission", msg: "approve Bash: x" } });
  save();
  out("");
}
if (args[0] === "send-key") {
  const b = block(opts["-b"]);
  const key = args[1];
  if (b.state === "blocked") {
    log("sends.jsonl", { via: "key", block: opts["-b"], key, state: "blocked", draft: b.draft ?? "" });
    if (b.ask?.kind === "permission" && /^(1|enter)$/.test(key)) b.approved = true;
    if (["1", key].includes(process.env.FAKE_REX_UNBLOCK)) answered(b);
    b.draft = "";
  } else if (key === "enter") submit(b, opts["-b"]);
  else log("sends.jsonl", { via: "key", block: opts["-b"], key, state: b.state });
  save();
  out("");
}
if (args[0] === "new") {
  const s = { id: `session:n${state.seq + 1}`, label: args[1], active: null, windows: [] };
  state.sessions.push(s);
  const { w, id } = open(s, opts["--window"]);
  out({ session_id: s.id, initial_windows: [{ window_id: w.id, block_ids: [id] }] });
}
if (what === "window new") {
  const s = state.sessions.find((x) => x.id === opts["-s"]) ?? error("session not found", 3);
  const { w, id } = open(s, args[2]);
  out({ window_id: w.id, block_ids: [id] });
}
if (what === "window rename") {
  const at = windows().find((x) => x.w.id === args[2] && x.s.id === opts["-s"]) ?? error("window not found", 3);
  at.w.label = args[3];
  save();
  out("");
}
if (what === "block close") {
  const id = args[2];
  block(id);
  if (process.env.FAKE_REX_CLOSE_FAIL) error("busy", 1);
  delete state.blocks[id];
  for (const s of state.sessions) {
    for (const w of s.windows) w.blocks = w.blocks.filter((b) => b !== id);
    s.windows = s.windows.filter((w) => w.blocks.length > 0);
  }
  save();
  out("");
}
error(`unsupported: ${raw.join(" ")}`, 2);
