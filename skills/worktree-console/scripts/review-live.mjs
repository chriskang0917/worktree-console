// Which sessions are still open, and which of them an item belongs to now; read from files alone, so a server started at login knows it too.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readManaged } from "./log.mjs";
import { isOmpFile } from "./omp.mjs";
import { followHandoffs } from "./review-deliver.mjs";
import { real } from "./review.mjs";

// One `<pid>.json` for each running Claude Code; the files beside them are never read.
const registryDir = () => process.env.CLAUDE_SESSIONS_DIR || path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "sessions");

function registryFiles() {
  try {
    return fs.readdirSync(registryDir()).filter((f) => /^\d+\.json$/.test(f)).sort();
  } catch {
    return null;
  }
}

// Changes when a session starts or ends, without looking at what each one is doing.
export const liveSignature = () => registryFiles()?.join(",") ?? "none";

const flat = (t) => String(t ?? "").trim().replace(/\s+/g, " ");

function startTimes() {
  const r = spawnSync("ps", ["-axo", "pid=,lstart="], { encoding: "utf8", env: { ...process.env, TZ: "UTC", LC_ALL: "C" } });
  if (r.status !== 0) return null;
  return new Map(r.stdout.split("\n").flatMap((l) => {
    const m = l.match(/^\s*(\d+)\s+(.+)$/);
    return m ? [[Number(m[1]), flat(m[2])]] : [];
  }));
}

// Every open session as id → { cwd, at, tab }; null when this machine cannot tell, and then nothing is hidden.
export function openSessions(events) {
  const names = registryFiles();
  const running = names && startTimes();
  if (!running) return null;
  const out = new Map();
  for (const f of names) {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(registryDir(), f), "utf8"));
      const started = running.get(v.pid);
      // A file left by a crash may name a pid that is another program by now.
      if (!v.sessionId || !started || (Number.isFinite(Date.parse(v.procStart)) && flat(v.procStart) !== started)) continue;
      out.set(v.sessionId, { cwd: real(v.cwd ?? "/"), at: v.startedAt ?? 0, tab: (v.kind ?? "interactive") === "interactive" });
    } catch {}
  }
  // omp keeps no such file: its session counts while the console last saw its tab.
  for (const handle of Object.keys(readManaged()?.handles ?? {})) {
    const e = events.filter((x) => x.event === "session" && x.handle === handle).at(-1);
    if (e?.sessionId && e.transcript && isOmpFile(e.transcript)) out.set(e.sessionId, { cwd: real(e.path ?? "/"), at: Date.parse(e.ts) || 0, tab: true });
  }
  return out;
}

const inside = (p, root) => p === root || p.startsWith(`${root}${path.sep}`);

function linked(p) {
  try {
    return fs.statSync(path.join(p, ".git")).isFile();
  } catch {
    return false;
  }
}

// The session an item belongs to now, and whether it is shown. A closed session's items go to the open one that took over: along its handoffs,
// in the same tab, or in the same linked worktree (one job each; the main checkout holds unrelated ones).
// What an open session was stopped on since is shown to it, so nothing that holds back a merge is out of reach. Hiding writes nothing.
export function ownerFinder(events, open = openSessions(events)) {
  const chains = new Map();
  const chain = (id) => {
    if (!chains.has(id)) chains.set(id, id ? followHandoffs(id, events, 0) : null);
    return chains.get(id);
  };
  const heirs = new Map();
  const heir = (p, id) => {
    const key = `${p}|${id}`;
    if (!heirs.has(key)) heirs.set(key, findHeir(p, id));
    return heirs.get(key);
  };
  const findHeir = (p, id) => {
    const starts = events.filter((e) => e.event === "session");
    const tab = id ? starts.filter((e) => e.sessionId === id).at(-1)?.handle : null;
    const now = tab ? starts.filter((e) => e.handle === tab).at(-1) : null;
    if (now?.path === p && open.has(now.sessionId)) return now.sessionId;
    if (!linked(p)) return null;
    return [...open].filter(([, s]) => s.tab && inside(s.cwd, p)).sort((a, b) => b[1].at - a[1].at)[0]?.[0] ?? null;
  };
  return (wt, st, x) => {
    const own = chain(x.session);
    if (!open || open.has(own)) return { session: own, shown: true };
    const next = heir(wt.path, own) ?? st.blocked.filter((b) => open.has(b.session) && Date.parse(b.at) > Date.parse(x.at)).at(-1)?.session;
    return { session: next ?? own, shown: !!next };
  };
}
