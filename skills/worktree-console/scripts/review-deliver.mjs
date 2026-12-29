// Sends a finished review back to the session that waits for it: along its handoffs to the session now running, queued while it works.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { needsYou, sessionTag } from "./lib.mjs";
import { readEvents, sessionFor } from "./log.mjs";
import { reviewsHome } from "./review.mjs";

const OUTBOX = () => path.join(reviewsHome(), "outbox.json");
export const CHAIN_MS = 24 * 3600_000;
const CONSOLE = fileURLToPath(new URL("./console.mjs", import.meta.url));

export function readOutbox() {
  let text;
  try {
    text = fs.readFileSync(OUTBOX(), "utf8");
  } catch {
    return [];
  }
  try {
    const v = JSON.parse(text);
    if (Array.isArray(v)) return v;
  } catch {}
  fs.renameSync(OUTBOX(), `${OUTBOX()}.broken-${Date.now()}`);
  return [];
}

const LOCK_STALE_MS = 10_000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// The watcher, the panel and the page all write the outbox: one at a time, each from what the last one left.
function changeOutbox(change) {
  const lock = `${OUTBOX()}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  for (let i = 0; ; i++) {
    try {
      fs.mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST" || i > 400) throw error;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_STALE_MS) fs.rmdirSync(lock);
      } catch {}
      sleep(50);
    }
  }
  try {
    const list = readOutbox();
    const next = change(list) ?? list;
    const tmp = `${OUTBOX()}.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    fs.renameSync(tmp, OUTBOX());
    return next;
  } finally {
    fs.rmdirSync(lock);
  }
}

// Every finished review goes in here first and leaves only once it was sent, so a second one never replaces the first.
export function queueReview(wtPath, message, sessions) {
  const id = `ob${Date.now().toString(36)}${crypto.randomBytes(3).toString("hex")}`;
  changeOutbox((list) => [...list, { id, path: wtPath, message, sessions, at: new Date().toISOString() }]);
  return id;
}

// The session a handoff chain leads to from `start`; null when a link is older than a day.
export function followHandoffs(start, events = readEvents(), now = Date.now()) {
  let cur = start;
  for (let i = 0; i < 20 && cur; i++) {
    const next = events.filter((e) => e.event === "handoff" && e.ok !== false && e.oldSessionId === cur && e.newSessionId).at(-1);
    if (!next) return cur;
    if (now - (Date.parse(next.ts) || 0) > CHAIN_MS) return null;
    cur = next.newSessionId;
  }
  return cur;
}

// Where a review goes: the session the chain ends at; without a chain (too old, or dev-flow opened its own tab) the worktree's live session.
export function targetSession(rows, wtPath, sessions, { events = readEvents(), now = Date.now(), idOf = (s) => (s.handle ? sessionFor(s.handle, events) : null) } = {}) {
  const here = rows.filter((r) => r.path === wtPath).flatMap((row) => row.sessions.filter((s) => !s.archived && s.handle).map((s) => ({ row, s })));
  for (const start of [...sessions].reverse()) {
    const end = followHandoffs(start, events, now);
    const hit = end ? here.find(({ s }) => idOf(s) === end) : null;
    if (hit) return hit;
  }
  return here.find(({ s }) => needsYou(s.status.kind)) ?? here[0] ?? null;
}

const sendOnly = (tag, text) => {
  const r = spawnSync(process.execPath, [CONSOLE, "reply", "--only", tag, "--", text], { encoding: "utf8", env: process.env, timeout: 120_000 });
  return { ok: r.status === 0, out: `${r.stdout ?? ""}${r.stderr ?? ""}`.trim() };
};

const CLAIM_MS = 3 * 60_000;
const PREFIX = /^（中控台自動訊息，不是使用者的新指令）/;
const joined = (list) => list.map((x, i) => (i ? x.message.replace(PREFIX, "") : x.message)).join("\n\n");

// Sends every queued review whose session has stopped, those for one session as one message; `lines` for the log, `why` for what stays queued.
function deliverQueued(rows, { send = sendOnly, only = null, ...opts } = {}) {
  const lines = [];
  const why = [];
  const groups = new Map();
  for (const x of readOutbox()) {
    if ((only && x.path !== only) || Date.now() - (x.claimed ?? 0) < CLAIM_MS) continue;
    const hit = targetSession(rows, x.path, x.sessions ?? [], opts);
    if (!hit) why.push("找不到這個 worktree 的 session，審核結果排隊，它出現再送");
    else if (!needsYou(hit.s.status.kind)) why.push(`[${sessionTag(hit.row, hit.s)}] 正在工作，審核結果排隊，停下再送`);
    else groups.set(hit.s, { hit, ids: [...(groups.get(hit.s)?.ids ?? []), x.id ?? x.at] });
  }
  const named = (x, ids) => ids.includes(x.id ?? x.at);
  for (const { hit, ids } of groups.values()) {
    let mine = [];
    changeOutbox((list) => {
      mine = list.filter((x) => named(x, ids) && Date.now() - (x.claimed ?? 0) >= CLAIM_MS);
      return list.map((x) => (mine.includes(x) ? { ...x, claimed: Date.now() } : x));
    });
    if (!mine.length) continue;
    const tag = sessionTag(hit.row, hit.s);
    const r = send(tag, joined(mine));
    const took = mine.map((x) => x.id ?? x.at);
    changeOutbox((list) => (r.ok ? list.filter((x) => !named(x, took)) : list.map((x) => (named(x, took) ? { ...x, claimed: 0 } : x))));
    if (r.ok) lines.push(r.out || `[${tag}] 已送出`);
    else why.push(`[${tag}] 審核結果沒送出，排隊等下一輪再送：${r.out}`);
  }
  return { lines, why };
}

// Sends now when the session has stopped, else leaves it queued for the watcher; returns the line to print.
export function deliverReview(rows, wtPath, message, sessions, opts = {}) {
  queueReview(wtPath, message, sessions);
  return deliverNow(rows, wtPath, opts);
}

export function deliverNow(rows, wtPath, opts = {}) {
  const { lines, why } = deliverQueued(rows, { ...opts, only: wtPath });
  return [...lines, ...new Set(why)].join("\n") || "審核結果已送出";
}

// The watcher's poll: each queued review whose session has now stopped is sent.
export function flushOutbox(rows, opts = {}) {
  return readOutbox().length ? deliverQueued(rows, opts).lines : [];
}
