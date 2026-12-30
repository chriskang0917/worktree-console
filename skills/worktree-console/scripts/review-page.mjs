#!/usr/bin/env node
// The daily review page's server: 127.0.0.1 only, one fixed address, its own process so it outlives the watcher. A one-time key goes to the
// browser it opens, which trades it for a token of its own; neither is printed, logged or written to a file, only the token's hash is kept.
import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { append, files, logDir, passItem, reviewsHome, stateOf, worktreeOf } from "./review.mjs";
import { reviewCells } from "./review-cells.mjs";
import { nextSlot } from "./review-daily.mjs";
import { liveSignature, openSessions, ownerFinder } from "./review-live.mjs";
import { ownVersion, pageFile, requestFile, runningPage } from "./review-open.mjs";
import { streamAnswer } from "./review-ask.mjs";
import { secretName } from "./review-tier.mjs";
import { readEvents, scrub } from "./log.mjs";

const PORT = Number(process.env.WORKTREE_CONSOLE_REVIEW_PORT ?? 4517);
const POLL_MS = 700;
const REBUILD_MS = 30_000;
// A page left open comes back within a second or two of a restart; no second tab is opened before that.
const BACK_MS = 3000;
const RETRY_MS = 500;
const RETRIES = 20;
const KEY_MS = 60_000;
const ASKING_MAX = 4;
const SHOT_MAX = 20 * 1024 * 1024;
const CONSOLE = fileURLToPath(new URL("./console.mjs", import.meta.url));
const asset = (name) => fs.readFileSync(new URL(`../review-page/${name}`, import.meta.url));

const secret = () => crypto.randomBytes(32).toString("base64url");
const same = (a, b) => typeof a === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const hash = (t) => crypto.createHash("sha256").update(t).digest("hex");
// Beside the records, so the hook that keeps child sessions from writing those covers this file too.
const browsersFile = () => path.join(reviewsHome(), "page-browsers.json");

function browsers() {
  try {
    const v = JSON.parse(fs.readFileSync(browsersFile(), "utf8"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

const known = (token) => typeof token === "string" && token.length > 0 && browsers().some((b) => same(hash(token), b.hash));

function newToken() {
  const token = secret();
  fs.mkdirSync(reviewsHome(), { recursive: true });
  const tmp = `${browsersFile()}.${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify([...browsers(), { hash: hash(token), at: new Date().toISOString() }], null, 2), { mode: 0o600 });
  fs.renameSync(tmp, browsersFile());
  return token;
}

let keys = [];
let port = 0;

const issueKey = () => {
  const k = { key: secret(), at: Date.now() };
  keys = [...keys.filter((x) => Date.now() - x.at < KEY_MS), k];
  return k.key;
};
const useKey = (key) => {
  const hit = keys.find((x) => Date.now() - x.at < KEY_MS && same(key, x.key));
  keys = keys.filter((x) => x !== hit);
  return !!hit;
};

// The address goes in on stdin: a command line can be read by any process.
function openBrowser(focus) {
  // After the #, so the key is never part of a request line.
  const url = `http://127.0.0.1:${port}/#key=${issueKey()}${focus ? `&at=${focus}` : ""}`;
  // Only a records folder of its own may name another way to open the page.
  const custom = process.env.WORKTREE_CONSOLE_LOG_DIR ? process.env.WORKTREE_CONSOLE_REVIEW_OPEN : null;
  const p = custom ? spawn("/bin/sh", ["-c", custom], { stdio: ["pipe", "ignore", "ignore"] }) : spawn("/usr/bin/osascript", ["-"], { stdio: ["pipe", "ignore", "ignore"] });
  p.on("error", () => {});
  p.stdin.on("error", () => {});
  p.stdin.end(custom ? `${url}\n` : `open location "${url}"\n`);
}

// --- what the page shows ---

const live = new Map();
const sent = new Map();
const sending = new Set();
let cells = [];
let broken = [];
let builtAt = 0;
let signature = null;
let lastState = "";

function recordsSignature() {
  const records = files(reviewsHome()).map((f) => {
    const s = fs.statSync(f);
    return `${f}:${s.size}:${s.mtimeMs}`;
  });
  return [liveSignature(), ...records].join("\n");
}

function rebuild(force = false) {
  const sig = recordsSignature();
  if (!force && sig === signature && Date.now() - builtAt < REBUILD_MS) return;
  signature = sig;
  builtAt = Date.now();
  const events = readEvents(Date.now() - 60 * 86400_000);
  const open = openSessions(events);
  ({ cells, broken } = reviewCells({ events, owner: ownerFinder(events, open) }));
  for (const c of cells) if (c.due && !sending.has(c.key)) sent.delete(c.key);
  for (const [key, c] of sent) if (open && !open.has(c.session)) sent.delete(key);
}

const stamp = (x) => crypto.createHash("sha1").update(JSON.stringify([x.question, x.plan, x.tier, x.voided, x.why])).digest("hex").slice(0, 10);

function state() {
  const done = [...sent.values()].filter((c) => !cells.some((x) => x.key === c.key)).map((c) => ({ ...c, session: undefined }));
  const item = (x) => ({ ...x, path: undefined, stamp: stamp(x), asks: [...x.asks.map((a, i) => ({ ...a, id: `l${i}`, done: true })), ...(live.get(x.id) ?? [])] });
  return {
    version: VERSION,
    next: nextSlot(Date.now()),
    broken: broken.length,
    cells: [
      ...cells.map((c) => ({
        ...c,
        session: undefined,
        sessions: undefined,
        path: undefined,
        sending: sending.has(c.key),
        ...(c.due ? {} : { ...sent.get(c.key), session: undefined }),
        items: c.items.map(item),
        listed: c.listed.map(item),
      })),
      ...done,
    ],
  };
}

const clients = new Set();
const say = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
const tell = (event, data) => clients.forEach((res) => say(res, event, data));

function publish() {
  const s = JSON.stringify(state());
  if (s === lastState) return;
  lastState = s;
  tell("state", state());
}

function refresh() {
  rebuild(true);
  publish();
}

// --- what the page does ---

const findItem = (id) => {
  for (const c of cells) for (const x of [...c.items, ...c.listed]) if (x.id === id) return { cell: c, view: x };
  return null;
};

class Refused extends Error {}

// The item as the records hold it now; refused when it is not what the person was looking at.
function current(id, seen) {
  rebuild(true);
  const hit = findItem(id);
  if (!hit) throw new Refused("這件已經不在待審清單裡了");
  if (seen !== undefined && stamp(hit.view) !== seen) throw new Refused("這件剛被改過，請再看一次");
  const wt = worktreeOf(hit.cell.path);
  const x = wt ? stateOf(wt).items.find((i) => i.n === hit.view.n) : null;
  if (!x) throw new Refused("這件已經不在待審清單裡了");
  return { wt, x };
}

const actions = {
  act({ a, id, seen, to }) {
    const { wt, x } = current(id, seen);
    if (sending.has(findItem(id)?.cell.key)) throw new Refused("這個 session 的審核正在送出");
    if (a === "undo") {
      if (x.status !== "pending") append(wt, { event: "undo", n: x.n, by: "page" });
      return;
    }
    if (x.status !== "pending") return;
    if (a === "pass" && !x.voided && x.tier !== "list") passItem(wt, x, "page");
    else if (a === "gone" && x.voided) passItem(wt, x, "page");
    else if (a === "edit" && !x.voided && String(to ?? "").trim()) append(wt, { event: "edit", n: x.n, to: String(to).trim(), by: "page" });
    else throw new Refused("這個動作不能用在這一件");
  },
  send({ key }) {
    rebuild(true);
    const cell = cells.find((c) => c.key === key);
    if (!cell?.due) throw new Refused("這個 session 沒有待送的審核");
    const left = cell.items.filter((x) => x.status === "pending").length;
    if (left) throw new Refused(`還有 ${left} 件沒審`);
    if (sending.has(key)) return;
    sending.add(key);
    const count = (s) => [...cell.items, ...cell.listed].filter((x) => x.status === s).length;
    execFile(process.execPath, [CONSOLE, "review", "done", "--path", cell.path, "--cell", key, "--by", "page"], { cwd: cell.path, timeout: 240_000 }, (error, out) => {
      sending.delete(key);
      const lines = String(out ?? "").trim().split("\n");
      rebuild(true);
      // Queued before anything was sent, so an error after that still reaches the session.
      if (cells.some((c) => c.key === key && c.due)) tell("notice", { text: `[${cell.id}] 沒送出：${scrub(lines.at(-1) || error?.message || "")}` });
      else {
        const { session, id, title, repo, name, none, goal, step } = cell;
        sent.set(key, { key, session, id, title, repo, name, none, goal, step, sent: true, items: [], listed: [], passed: count("passed"), edited: count("edited"), queued: !!error || /排隊/.test(lines.slice(1).join("")) });
      }
      publish();
    });
  },
  ask({ id, q }) {
    const text = String(q ?? "").trim().slice(0, 2000);
    if (!text) throw new Refused("要先打問題");
    if ([...live.values()].flat().filter((a) => !a.done).length >= ASKING_MAX) throw new Refused("前面的問題還在回答，等一個答完再問");
    const { wt, x } = current(id);
    const a = { id: `q${crypto.randomBytes(4).toString("hex")}`, q: text, a: "", state: "spec", src: null, done: false };
    live.set(id, [...(live.get(id) ?? []), a]);
    const finish = (answer) => {
      live.set(id, (live.get(id) ?? []).filter((y) => y !== a));
      if (answer) append(wt, { event: "ask", n: x.n, q: text, a: answer, by: "page" });
      else live.set(id, [...live.get(id), { ...a, state: "failed", a: "", done: true }]);
      refresh();
      tell("answered", { item: id });
    };
    streamAnswer(wt, x, text, (s, t) => {
      Object.assign(a, { state: s, a: t.replace(/\n?\s*出處[：:][\s\S]*$/, "") });
      tell("answer", { item: id, id: a.id, state: a.state, a: a.a });
    }).then((t) => finish(t && scrub(t)), () => finish(null));
  },
};

// --- http ---

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
  "cross-origin-resource-policy": "same-origin",
};
const reply = (res, code, body, type = "text/plain; charset=utf-8", extra = {}) => {
  res.writeHead(code, { ...HEADERS, "content-type": type, ...extra });
  res.end(body);
};
const REFUSED = "這個網址要由中控台打開。請在中控台說「開審核頁」。\n";

const ASSETS = { "": ["index.html", "text/html; charset=utf-8"], "app.js": ["app.js", "text/javascript; charset=utf-8"], "style.css": ["style.css", "text/css; charset=utf-8"] };

function imageType(b) {
  if (b.length > 12 && b.readUInt32BE(0) === 0x89504e47) return "image/png";
  if (b.length > 12 && b[0] === 0xff && b[1] === 0xd8) return "image/jpeg";
  if (b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (b.length > 12 && b.toString("latin1", 0, 4) === "GIF8") return "image/gif";
  return null;
}

// A screenshot a child named: served only when its content is an image and neither its name nor what it links to looks secret.
function shot(res, id, which) {
  const hit = findItem(id);
  const wt = hit ? worktreeOf(hit.cell.path) : null;
  const file = wt ? stateOf(wt).items.find((x) => x.n === hit.view.n)?.screens?.[which] : null;
  try {
    const full = fs.realpathSync(file);
    if (secretName(file) || secretName(full) || !/\.(png|jpe?g|webp|gif)$/i.test(full) || fs.statSync(full).size > SHOT_MAX) return reply(res, 404, "");
    const body = fs.readFileSync(full);
    const type = imageType(body);
    return type ? reply(res, 200, body, type) : reply(res, 404, "");
  } catch {
    return reply(res, 404, "");
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let out = "";
    req.setEncoding("utf8");
    req.on("data", (d) => {
      out += d;
      if (out.length > 64_000) reject(new Refused("內容太長"));
    });
    req.on("end", () => {
      try {
        resolve(JSON.parse(out));
      } catch {
        reject(new Refused("讀不懂這個請求"));
      }
    });
    req.on("error", reject);
  });
}

async function handle(req, res) {
  const origin = `http://127.0.0.1:${port}`;
  if (req.headers.host !== `127.0.0.1:${port}`) return reply(res, 403, REFUSED);
  const url = new URL(req.url, origin);
  const rest = url.pathname.slice(1);
  // The empty page holds nothing to protect; everything it shows needs the token.
  if (req.method === "GET" && Object.hasOwn(ASSETS, rest)) return reply(res, 200, asset(ASSETS[rest][0]), ASSETS[rest][1]);
  const token = req.headers["x-review-token"];
  const fromPage = req.headers.origin === origin && /^application\/json\b/.test(req.headers["content-type"] ?? "");
  if (rest === "pair" && req.method === "POST") {
    if (!fromPage || !useKey((await readBody(req).catch(() => null))?.key)) return reply(res, 403, REFUSED);
    return reply(res, 200, JSON.stringify(known(token) ? {} : { token: newToken() }), "application/json");
  }
  if (!known(token)) return reply(res, 403, REFUSED);
  if (req.method === "GET") {
    if (rest === "events") {
      res.writeHead(200, { ...HEADERS, "content-type": "text/event-stream; charset=utf-8" });
      clients.add(res);
      openingUntil = 0;
      writeRecord();
      req.on("close", () => {
        clients.delete(res);
        if (!clients.size) writeRecord();
      });
      rebuild();
      return say(res, "state", state());
    }
    const m = rest.match(/^shot\/([^/]+)\/(before|after|prototype)$/);
    return m ? shot(res, decodeURIComponent(m[1]), m[2]) : reply(res, 404, "");
  }
  if (req.method !== "POST" || !Object.hasOwn(actions, rest)) return reply(res, 404, "");
  if (!fromPage) return reply(res, 403, REFUSED);
  try {
    actions[rest]((await readBody(req)) ?? {});
    refresh();
    return reply(res, 200, "{}", "application/json");
  } catch (error) {
    refresh();
    return reply(res, error instanceof Refused ? 409 : 500, JSON.stringify({ error: error instanceof Refused ? error.message : "沒有存下來，審核紀錄寫不進去" }), "application/json");
  }
}

// --- life ---

const VERSION = ownVersion();
const started = Date.now();
let openedFor = 0;
let openingUntil = 0;

function answerRequest() {
  let want;
  try {
    want = JSON.parse(fs.readFileSync(requestFile(), "utf8"));
  } catch {
    return;
  }
  if (!(want.at > openedFor) || Date.now() - want.at > KEY_MS || (!clients.size && Date.now() - started < BACK_MS)) return;
  openedFor = want.at;
  refresh();
  // An open page already shows the new count; a tab still loading counts as open.
  if (clients.size || Date.now() < openingUntil) return;
  const here = cells.filter((c) => c.path === want.focus);
  const cell = here.find((c) => c.sessions.includes(want.session)) ?? here[0];
  openingUntil = Date.now() + 8000;
  openBrowser(cell?.key ?? null);
}

const server = http.createServer((req, res) => handle(req, res).catch(() => (res.headersSent ? res.end() : reply(res, 500, ""))));

function leaveToOther() {
  const other = runningPage();
  if (other && other.pid !== process.pid) process.exit(0);
}

function writeRecord() {
  fs.mkdirSync(path.dirname(pageFile()), { recursive: true });
  fs.writeFileSync(pageFile(), JSON.stringify({ pid: process.pid, port, version: VERSION, open: clients.size > 0 }));
}

// Never another port: the address is what the user bookmarked. The one that just stopped may still hold it for a moment.
function listen(tries) {
  server.once("error", (error) => {
    leaveToOther();
    if (error.code !== "EADDRINUSE" || tries <= 0) process.exit(1);
    setTimeout(() => listen(tries - 1), RETRY_MS);
  });
  server.listen(PORT, "127.0.0.1", () => {
    port = server.address().port;
    leaveToOther();
    writeRecord();
    setInterval(() => {
      try {
        const now = runningFile();
        if (now !== null && now !== process.pid) process.exit(0);
        answerRequest();
        rebuild();
        publish();
      } catch {}
    }, POLL_MS);
    setInterval(() => clients.forEach((res) => res.write(": still here\n\n")), 20_000);
  });
}

// Two started at once: the one the record names stays.
function runningFile() {
  try {
    return JSON.parse(fs.readFileSync(pageFile(), "utf8")).pid;
  } catch {
    return null;
  }
}

function stop() {
  if (runningFile() === process.pid) fs.rmSync(pageFile(), { force: true });
  process.exit(0);
}

process.chdir(logDir());
for (const s of ["SIGTERM", "SIGINT"]) process.on(s, stop);
listen(RETRIES);
