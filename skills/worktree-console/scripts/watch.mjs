#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  collect,
  consoleHome,
  decorate,
  flushRenames,
  formatBaseline,
  handoffEvents,
  handoffLines,
  isConsole,
  mainCheckout,
  markHandoffReported,
  nameLines,
  needsYou,
  parseBaseline,
  readKeepalive,
  reportBlock,
  snapshot,
  stopFields,
  writeKeepalive,
} from "./lib.mjs";
import { terminals } from "./terminals.mjs";
import { handedOver, keepaliveStep, keepaliveUsage, sessionEntries } from "./keepalive.mjs";
import { sweepDisposable } from "./disposable.mjs";
import { DIGEST_WAIT_MS, bandView, loadFocus, modsActive, reportWithDigest, stopDigestLines } from "./focus.mjs";
import { answeredStops, commitLog, logEvent, registerConsole, sessionFor, stopLogged } from "./log.mjs";
import { gitScene } from "./git-scene.mjs";
import { trialStep } from "./automation.mjs";
import { backupRecords } from "./advisor-move.mjs";
import { delegateStep, verdicts } from "./delegate.mjs";
import { flushOutbox } from "./review-deliver.mjs";
import { prNoteStep } from "./pr-note.mjs";
import { dailyStep, sweepExpired } from "./review-daily.mjs";
import { awaitsUser, judgedStatus } from "./waiting-line.mjs";
import { finalized as finalStop, markNotified, notices, pruneIntents } from "./intents.mjs";

const stopSince = (x) => x.since ?? x.agent?.stateStartedAt ?? null;

// The git scene goes with each stop.
const stopEvent = (row, x) => ({ ...stopFields(row, x), since: stopSince(x), scene: gitScene(row.path, row.baseRef), waiting: awaitsUser(judgedStatus(x, readKeepalive())) });

// A finalised interview hands off or asks whether to start, so in focus mode its stop still wakes the console instead of waiting on the band.
const finalized = (x) => finalStop(x.status);

// Started without a baseline: finalised stops the log has not seen were missed while no watcher ran, so they count as changed.
function unreported(rows, current) {
  const snap = new Map(current);
  for (const row of rows) {
    for (const x of row.sessions) {
      if (x.agent && !x.archived && needsYou(x.status.kind) && finalized(x) && !stopLogged({ ...stopFields(row, x), since: stopSince(x) })) snap.delete(x.paneKey);
    }
  }
  return snap;
}

const { values } = parseArgs({
  options: { baseline: { type: "string" }, takeover: { type: "boolean", default: false } },
});

const INTERVAL = Number(process.env.WATCH_INTERVAL_MS || 10_000);
const TIMEOUT = Number(process.env.WATCH_TIMEOUT_MS || 110 * 60_000);
const SWEEP_EVERY_MS = 10 * 60_000;
const DIGEST_POLL_MS = 500;

function ancestors() {
  const pids = new Set([String(process.pid)]);
  let pid = String(process.ppid);
  for (let i = 0; i < 20 && pid && pid !== "0" && pid !== "1"; i++) {
    pids.add(pid);
    pid = spawnSync("ps", ["-o", "ppid=", "-p", pid], { encoding: "utf8" }).stdout.trim();
  }
  return pids;
}

// One watcher per machine, old `--repo` ones included; `--takeover` stops the others first.
const PATTERN = process.env.WATCH_PGREP_PATTERN || "worktree-console/scripts/watch\\.mjs";
const mine = ancestors();
const others = spawnSync("pgrep", ["-f", PATTERN], { encoding: "utf8" })
  .stdout.split("\n")
  .map((s) => s.trim())
  .filter((pid) => pid && !mine.has(pid));
if (others.length > 0 && !values.takeover) {
  console.log("[watch] already-running");
  process.exit(0);
}
for (const pid of others) {
  try {
    process.kill(Number(pid), "SIGTERM");
  } catch {}
}

let unreachable = null;

function poll() {
  try {
    return collect(null, { withStage: false, register: true });
  } catch (error) {
    if (error.unsupported) {
      console.log(`[watch] ${error.message}`);
      process.exit(1);
    }
    if (!error.terminal) throw error;
    unreachable = error.terminal;
    return null;
  }
}

const REMOTE = "remote-control.json";
const REMOTE_KEEP = 50;

// The console's own session gets /remote-control once, when it first stops; sending it again would open a dialog.
function remoteControl(self, manager) {
  const key = process.env.CLAUDE_CODE_SESSION_ID || self.handle;
  if (!self.handle || !key) return;
  const file = path.join(consoleHome(), REMOTE);
  let done = [];
  try {
    done = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  if (!Array.isArray(done)) done = [];
  if (done.includes(key) || !["done", "idle"].includes(manager.agentOf(self.handle)?.state)) return;
  const sent = manager.send(self.handle, "/remote-control", { enter: true });
  logEvent("remote-control", { handle: self.handle, ok: sent.ok, reason: sent.ok ? null : sent.code ?? "unknown" });
  if (!sent.ok) return;
  try {
    fs.mkdirSync(consoleHome(), { recursive: true });
    fs.writeFileSync(file, JSON.stringify([...done, key].slice(-REMOTE_KEEP)));
  } catch {}
}

let baseline = values.baseline !== undefined ? parseBaseline(values.baseline) : null;
const started = Date.now();
const trialTried = new Set();
let sweptAt = 0;
let first = true;

for (;;) {
  const data = poll();
  if (!data) {
    console.log(`[watch] ${unreachable}-unreachable`);
    process.exit(0);
  }
  if (first) registerConsole({ handle: data.self.handle, paneKey: data.self.paneKey, repo: path.basename(mainCheckout(process.cwd())) });
  const manager = terminals();
  const own = isConsole(data.self.handle) ? data.self : null;
  if (own) remoteControl(own, manager);
  manager.nameTabs(data.rows, data.terminals, own?.handle ?? null);
  flushRenames(data.rows, data.terminals, manager);
  const start = first && values.baseline === undefined;
  commitLog(start ? { force: true, reason: "中控台啟動" } : {});
  backupRecords();
  first = false;
  const current = snapshot(data.rows);
  if (start) baseline = unreported(data.rows, current);
  const next = formatBaseline(start ? baseline : current);
  const trial = trialStep(Date.now(), trialTried);
  if (trial) {
    console.log(trial);
    console.log(`baseline: ${next}`);
    process.exit(0);
  }
  const handoffs = handoffLines(data.rows, handoffEvents());
  if (handoffs.length > 0) {
    let kept = readKeepalive();
    for (const { ev, line, row } of handoffs) {
      console.log(line);
      markHandoffReported(ev);
      if (ev.cache) kept = handedOver(kept, ev);
      const ok = ev.status !== "failed";
      logEvent("handoff", {
        repo: row?.repo ?? null,
        ticket: row?.label ?? null,
        kind: ev.cache ? "cache" : ev.percent == null ? "manual" : "auto",
        ok,
        reason: ok ? null : ev.step ?? "未知步驟",
        oldHandle: ev.oldHandle ?? null,
        newHandle: ev.newHandle ?? null,
        oldSessionId: path.basename(ev.file ?? "", ".json") || sessionFor(ev.oldHandle),
        newSessionId: sessionFor(ev.newHandle),
      });
    }
    writeKeepalive(kept);
    console.log(`baseline: ${next}`);
    process.exit(0);
  }
  const unremoved = sweepDisposable(data.terminals);
  if (unremoved.length > 0) {
    for (const line of unremoved) console.log(line);
    console.log(`baseline: ${next}`);
    process.exit(0);
  }
  const kept = keepaliveStep(data.rows, readKeepalive());
  for (const { type, row, session, tag, text, tokens } of kept.actions) {
    const fields = { repo: row.repo, ticket: tag, handle: session.handle, paneKey: session.paneKey };
    if (type === "kept") {
      logEvent("keepalive", { ...fields, step: "kept", usage: keepaliveUsage(sessionEntries(row, session)) });
      continue;
    }
    const sent = session.handle ? terminals().send(session.handle, text, { enter: true }) : { ok: false, code: "no-handle" };
    logEvent("keepalive", { ...fields, step: type === "handoff" ? "handoff" : "sent", tokens: tokens ?? null, ok: sent.ok, reason: sent.ok ? null : sent.code ?? "unknown" });
  }
  writeKeepalive(kept.state);
  if (kept.lines.length > 0) {
    for (const line of kept.lines) console.log(line);
    console.log(`baseline: ${next}`);
    process.exit(0);
  }
  // Non-urgent questions are answered for the user, and a review whose session has stopped since is sent back; neither wakes the console.
  try {
    if (Date.now() - sweptAt >= SWEEP_EVERY_MS) {
      sweptAt = Date.now();
      const expired = sweepExpired();
      if (expired) logEvent("review-expired", { count: expired });
    }
    const daily = dailyStep();
    if (daily) {
      logEvent("review-daily", { count: daily.count, sessions: daily.sessions });
      console.log(daily.line);
      console.log(`baseline: ${formatBaseline(baseline ?? current)}`);
      process.exit(0);
    }
  } catch {}
  let offBand = new Set();
  try {
    for (const line of delegateStep(data.rows)) logEvent("delegate", { line });
    for (const line of flushOutbox(data.rows)) logEvent("review-returned", { line });
    for (const line of prNoteStep(data.rows)) logEvent("review-pr-note", { line });
    offBand = new Set(verdicts(data.rows).filter((v) => !v.verdict.band).map((v) => v.item.session.paneKey));
  } catch {}
  for (const key of offBand) {
    if (baseline?.has(key)) current.set(key, baseline.get(key));
    else current.delete(key);
  }
  const answered = answeredStops();
  for (const row of data.rows) {
    for (const x of row.sessions) {
      const prev = x.handle ? answered.get(x.handle) : null;
      if (!prev || !x.agent || !needsYou(x.status.kind) || (baseline && baseline.get(x.paneKey) !== x.status.kind)) continue;
      const fields = stopFields(row, x);
      if (fields.status !== prev.status || fields.question !== prev.question) logEvent("stop", stopEvent(row, x));
    }
  }
  const focused = modsActive(loadFocus());
  let notes = [];
  let touched = {};
  try {
    pruneIntents();
    ({ notes, touched } = notices(data.rows, { focused, band: focused ? bandView(data.rows) : null, keepalive: readKeepalive() }));
  } catch {}
  // Started without a baseline: the queue as it stands was there before this watcher, so it is marked, not printed.
  if (start) {
    for (const n of notes.filter((n) => n.queued)) touched[n.key] = { at: Date.now(), checkedAt: Date.now() };
    notes = notes.filter((n) => !n.queued);
  }
  const under = new Map(notes.filter((n) => n.under).map((n) => [n.x, n.line]));
  if (baseline) {
    const changed = [];
    for (const row of data.rows) {
      for (const x of row.sessions) {
        if (x.agent && !x.archived && needsYou(x.status.kind) && !offBand.has(x.paneKey) && baseline.get(x.paneKey) !== x.status.kind) changed.push({ row, x });
      }
    }
    for (const { row, x } of changed) logEvent("stop", stopEvent(row, x));
    const wake = focused ? changed.filter(({ x }) => finalized(x)) : changed;
    if (wake.length > 0) {
      decorate(data, { withStage: true, withTitles: true });
      const fresh = new Set(wake.map(({ x }) => x));
      const unanswered = focused || start
        ? []
        : data.rows.flatMap((row) =>
            row.sessions.filter((x) => x.agent && !x.archived && !fresh.has(x) && ["waiting", "permission"].includes(x.status.kind)).map((x) => ({ row, x })),
          );
      // Without the band the watcher prints the report itself, so it waits for the recaps being written, like the band does.
      const until = Date.now() + DIGEST_WAIT_MS;
      while (!focused && Date.now() < until && wake.some(({ x }) => stopDigestLines(x).pending)) await new Promise((r) => setTimeout(r, DIGEST_POLL_MS));
      const reports = [
        ...wake.map(({ row, x }) => [...reportWithDigest(row, x.status, x), ...(under.has(x) ? ["", under.get(x)] : [])]),
        ...unanswered.map(({ row, x }) => reportWithDigest(row, x.status, x, { again: true })),
      ];
      if (focused) console.log(reports.map((r) => r.join("\n")).join("\n\n---\n\n"));
      else {
        const names = nameLines(data.rows);
        console.log([...reportBlock(reports, data.rows), ...(names.length > 0 ? ["", ...names] : [])].join("\n"));
      }
      const rest = notes.filter((n) => !(n.under && fresh.has(n.x)));
      if (rest.length > 0) console.log(["", ...rest.map((n) => n.line)].join("\n"));
      markNotified(notes, touched);
      console.log(`baseline: ${formatBaseline(current)}`);
      process.exit(0);
    }
  }
  if (notes.length > 0) {
    console.log(notes.map((n) => n.line).join("\n"));
    markNotified(notes, touched);
    console.log(`baseline: ${formatBaseline(current)}`);
    process.exit(0);
  }
  markNotified([], touched);
  baseline = current;
  if (Date.now() - started >= TIMEOUT) {
    console.log("[watch] timeout");
    console.log(`baseline: ${formatBaseline(current)}`);
    process.exit(0);
  }
  await new Promise((r) => setTimeout(r, INTERVAL));
}
