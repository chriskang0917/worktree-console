// The daily review page's data: one cell per session with something to review, its items, and what the session is doing.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { consoleHome, firstInstruction, homeRunFolder, readNames, readTasks, stripPrompt } from "./lib.mjs";
import { readEvents, readManaged, transcriptOf } from "./log.mjs";
import { goalNames, specFiles } from "./review-tier.mjs";
import { basisText, begun, everyWorktree, gated, tagOf, waitingItems, worktreeOf } from "./review.mjs";
import { followHandoffs } from "./review-deliver.mjs";

const PREP_WAIT_MS = 6 * 60_000;
const GOAL_MAX = 120;

const read = (file) => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};
const clip = (t, max) => (Array.from(t).length > max ? `${Array.from(t).slice(0, max - 1).join("")}…` : t);
const plainText = (t) => String(t ?? "").replace(/\*\*|`/g, "").replace(/^[-*]\s+/, "").replace(/\s+/g, " ").trim();

function goalLine(text) {
  const inline = text.match(/^\s*(?:\*\*)?目標(?:\*\*)?[：:]\s*(?:\*\*)?(.+)$/m)?.[1];
  if (inline) return inline;
  const rows = text.split("\n");
  const at = rows.findIndex((l) => /^#{1,6}\s*(目標|要做什麼|做什麼)\s*$/.test(l));
  return at < 0 ? null : rows.slice(at + 1).find((l) => l.trim() && !/^#/.test(l)) ?? null;
}

// What the session is for, in its goal file's or spec's own words; whole sentences up to the limit.
export function goalSentence(wt) {
  const files = [path.join(homeRunFolder(wt.repo, wt.branch), "goal.md"), ...specFiles(wt), ...goalNames(wt).map((n) => path.join(wt.main, ".goals", `${n}.md`))];
  for (const f of files) {
    const line = plainText(goalLine(read(f) ?? ""));
    if (!line) continue;
    let out = "";
    for (const part of line.split(/(?<=[。；])/)) {
      if (out && Array.from(out + part).length > GOAL_MAX) break;
      out += part;
    }
    return clip(out.replace(/；$/, "。"), GOAL_MAX);
  }
  return null;
}

// The session an item belongs to now, along its handoffs however old.
export const sessionNow = (id, events) => (id ? followHandoffs(id, events, 0) : null);
export const cellKey = (p, session) => crypto.createHash("sha1").update(`${p}|${session ?? ""}`).digest("hex").slice(0, 12);

function headAndRest(text) {
  const t = String(text ?? "").trim();
  const at = t.search(/[。！？!?]/);
  return at < 0 ? [t, ""] : [t.slice(0, at), t.slice(at + 1).trim()];
}

function pictures(x, now) {
  const s = x.screens ?? {};
  const shots = [s.after ? { shot: "after", cap: "改後截圖" } : s.prototype ? { shot: "prototype", cap: "原型截圖" } : null, s.before ? { shot: "before", cap: "改前截圖" } : null];
  const waiting = !x.prep && now - (Date.parse(x.prepAt) || 0) < PREP_WAIT_MS;
  return shots.map((shot, i) => shot ?? (x.prep?.pics?.[i] ? { blocks: x.prep.pics[i].blocks, cap: x.prep.pics[i].caption } : { state: waiting ? "wait" : "none" }));
}

export function itemView(x, now = Date.now()) {
  const old = x.legacy || (x.by === "child" && x.kind !== "files" && !x.why);
  const fromConsole = x.by === "advisor";
  const [altHead, altRest] = headAndRest(x.else ?? x.prep?.else);
  const waiting = !x.prep && !old && now - (Date.parse(x.prepAt) || 0) < PREP_WAIT_MS;
  return {
    id: x.id ?? `${x.path}#${x.n}`,
    n: x.n,
    path: x.path,
    kind: x.kind ?? "decision",
    tier: x.tier,
    tierWhy: x.tierWhy ?? "",
    fromConsole,
    status: x.status,
    edit: x.edit,
    voided: x.voided,
    question: x.question,
    plan: x.plan,
    impact: x.impact,
    basis: basisText(x.basis),
    why: old ? "這件是舊紀錄，沒有說明" : x.kind === "files" ? "規劃階段改到的檔，檔名看起來像秘密檔。內容沒有被讀出來，這裡只列檔名。" : x.why ?? x.prep?.why ?? (fromConsole ? x.raw : "") ?? "",
    then: x.then ?? x.prep?.then ?? "",
    altHead,
    altRest,
    raw: x.raw ?? null,
    old,
    pics: old || x.kind === "files" ? [] : pictures(x, now),
    plain: x.prep?.plain ?? null,
    faq: x.prep?.faq ?? [],
    help: x.prep?.plain ? "ready" : waiting ? "wait" : "none",
    asks: x.asks.filter((a) => a.q && a.q !== "（要範例）").map((a) => answerParts(a)),
  };
}

export function answerParts({ q, a }) {
  const m = String(a ?? "").match(/\n?\s*出處[：:]\s*(.+?)\s*$/);
  return { q, a: m ? a.slice(0, m.index).trim() : String(a ?? ""), src: m?.[1] ?? null };
}

const meta = new Map();
const META_MS = 30_000;

function cellMeta(wt, st, session, events, now) {
  const key = cellKey(wt.path, session);
  const hit = meta.get(key);
  if (hit && now - hit.at < META_MS) return hit.v;
  const handle = events.filter((e) => e.event === "session" && e.sessionId === session).at(-1)?.handle ?? null;
  const pane = handle ? readManaged()?.handles?.[handle] : null;
  const first = plainText(stripPrompt(firstInstruction(transcriptOf(session)) ?? ""));
  const ticket = st.items.find((x) => x.ticket)?.ticket ?? String(wt.branch).match(/(?:^|[/_-])([A-Za-z]{2,10}-\d{2,})(?![\w.]*\d-\d)/)?.[1]?.toUpperCase() ?? null;
  let titles = {};
  try {
    titles = JSON.parse(read(path.join(consoleHome(), "focus.json")) ?? "{}").titles ?? {};
  } catch {}
  const title = titles[wt.path] && titles[wt.path] !== "—" ? titles[wt.path] : null;
  const v = {
    tag: pane?.path === wt.path ? pane.ticket : null,
    title: title ?? readTasks()[pane?.paneKey]?.title ?? String(wt.branch).split("/").pop(),
    goal: goalSentence(wt) ?? clip(first, GOAL_MAX),
    step: begun(wt, st) ? "實作中" : "規劃中",
    none: !ticket,
  };
  meta.set(key, { at: now, v });
  return v;
}

const seen = new Map();
function liveWorktree(p) {
  if (!fs.existsSync(p)) return null;
  const hit = seen.get(p);
  if (hit && Date.now() - hit.at < META_MS) return hit.wt;
  const wt = worktreeOf(p);
  seen.set(p, { at: Date.now(), wt });
  return wt;
}

// What only goes on the list, one the user changed among them until it is sent.
const onList = (st) => st.items.filter((x) => x.tier === "list" && !x.closed && !x.voided);

// Every session with items: 必問 first, then the rest to review, then those with a list only. `items` wait for the user, `listed` never do;
// `due` says there is something to review or to send. Two sessions in one worktree are two cells.
export function reviewCells({ now = Date.now(), events = readEvents(now - 60 * 86400_000), every = everyWorktree() } = {}) {
  const names = readNames();
  const cells = [];
  for (const { wt: recorded, st } of every.list) {
    const list = onList(st);
    if (!st.open.length && !list.length) continue;
    const wt = liveWorktree(recorded.path);
    if (!wt || wt.path !== recorded.path) continue;
    const groups = new Map();
    for (const x of [...st.open.filter((x) => x.tier !== "list"), ...list]) {
      const s = sessionNow(x.session, events);
      groups.set(s, [...(groups.get(s) ?? []), x]);
    }
    let i = 0;
    for (const [session, all] of groups) {
      const open = all.filter((x) => x.tier !== "list");
      const listed = all.filter((x) => x.tier === "list").sort((a, b) => a.n - b.n);
      i++;
      const m = cellMeta(wt, st, session, events, now);
      const items = [...open].sort((a, b) => (b.tier === "must") - (a.tier === "must") || a.n - b.n);
      cells.push({
        key: cellKey(wt.path, session),
        path: wt.path,
        session,
        sessions: [...new Set(all.map((x) => x.session))],
        id: m.tag ?? `${tagOf(wt, names)}${groups.size > 1 ? `#${i}` : ""}`,
        title: m.title,
        goal: m.goal,
        repo: wt.repo,
        name: `${path.basename(wt.path)}${groups.size > 1 ? `#${i}` : ""}`,
        step: m.step,
        none: m.none,
        stopped: gated({ open }),
        due: open.length > 0 || listed.some((x) => x.status === "edited"),
        items: items.map((x) => itemView(x, now)),
        listed: listed.map((x) => itemView(x, now)),
      });
    }
  }
  const must = (c) => c.items.some((x) => x.tier === "must");
  return { cells: cells.sort((a, b) => must(b) - must(a) || b.due - a.due), broken: every.broken };
}

// How many items wait and in how many sessions, for the reminder line; no page data is built.
export function waitingTally({ events = readEvents(Date.now() - 60 * 86400_000), every = everyWorktree() } = {}) {
  let count = 0;
  const sessions = new Set();
  for (const { wt, st } of every.list) {
    if (!fs.existsSync(wt.path)) continue;
    for (const x of waitingItems(st)) {
      count++;
      sessions.add(cellKey(wt.path, sessionNow(x.session, events)));
    }
  }
  return { count, sessions: sessions.size };
}
