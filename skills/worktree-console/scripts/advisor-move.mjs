// Turning the advisor on, moving its records from ~/.advisor to ~/.worktree-console/advisor, and their daily local backup.
// Nothing here runs the move by itself: only `advisor.mjs migrate` does, once the user agreed.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  CATCHING_UP,
  LOCK,
  MARKER,
  MARKS,
  RECORD_FILES,
  SEEN,
  SEEN_STAT,
  STATE,
  advisorHome,
  advisorReady,
  agentSkillsInstalls,
  countLines,
  legacyHome,
  movedHome,
  oldHooks,
  readJsonAt,
  withLock,
  writeWhole,
} from "./advice.mjs";
import { ensureLogRepo } from "./log.mjs";

const MOVING = "moving.json";
const REPORTS = "reports";
const IGNORED = [MARKS, STATE, SEEN_STAT, CATCHING_UP, MOVING, `${LOCK}*`, "*.tmp-*"];

function makeHome(home) {
  ensureLogRepo();
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(home, ".gitignore"), `${IGNORED.join("\n")}\n`);
}

// `advisor.mjs init`: the only command that turns the advisor on where it never ran.
export function initRecords() {
  const home = advisorHome();
  if (advisorReady(home)) return home;
  if (home) {
    fs.mkdirSync(home, { recursive: true });
    return home;
  }
  if (fs.existsSync(legacyHome())) throw new Error(`${legacyHome()} 已經有紀錄：跑 advisor.mjs migrate 搬過來，不另外建立`);
  makeHome(movedHome());
  writeWhole(path.join(movedHome(), MARKER), JSON.stringify({ from: null, at: new Date().toISOString() }));
  return movedHome();
}

const exists = (dir, name) => fs.existsSync(path.join(dir, name));
const lineCount = (raw) => (raw ? raw.split("\n").length - (raw.endsWith("\n") ? 1 : 0) : 0);

function filesUnder(dir, base = "") {
  return fs.readdirSync(path.join(dir, base), { withFileTypes: true }).flatMap((d) => {
    const rel = path.join(base, d.name);
    return d.isDirectory() ? filesUnder(dir, rel) : [rel];
  });
}

function movePlan(from, to) {
  const names = fs.readdirSync(from).filter((n) => n !== ".git").sort();
  const reports = names.includes(REPORTS) ? filesUnder(from, REPORTS).sort() : [];
  const files = [...RECORD_FILES, "config.json"].filter((n) => names.includes(n)).concat(reports);
  const left = names.filter((n) => n !== REPORTS && !files.includes(n));
  const resumed = exists(to, MOVING);
  return { files, left, clash: resumed ? [] : files.filter((n) => exists(to, n)) };
}

function blockedBy() {
  if (process.env.ADVISOR_HOME) return `設了 ADVISOR_HOME（${process.env.ADVISOR_HOME}），紀錄就用那裡，不用搬`;
  if (!fs.existsSync(legacyHome())) return `沒有 ${legacyHome()} 可以搬`;
  if (!agentSkillsInstalls().readable) return "讀不懂 installed_plugins.json，查不出 agent-skills 還有沒有帶舊 hook";
  const old = oldHooks();
  if (old.length) return `安裝中的 agent-skills 還帶著舊 hook，先更新到空殼版再搬：\n${old.map((p) => `- ${p}`).join("\n")}`;
  return null;
}

// Line by line against what the old file holds now: sessions still open may have added lines after the copy, never changed the ones before.
export function compareCopy(oldFile, newFile, raw) {
  const now = fs.readFileSync(oldFile, "latin1").split("\n");
  const copied = fs.readFileSync(newFile, "latin1");
  const want = raw.split("\n");
  const got = copied.split("\n");
  const sameLines = got.length === want.length && got.every((l, i) => l === want[i]);
  const last = want.length - 1;
  const prefix = want.every((l, i) => (i === last ? (now[i] ?? "").startsWith(l) : now[i] === l));
  return { ok: sameLines && prefix, was: lineCount(raw), now: lineCount(copied) };
}

const copyRaw = (file, raw) => {
  const fd = fs.openSync(file, "w", 0o600);
  try {
    const buf = Buffer.from(raw, "latin1");
    for (let at = 0; at < buf.length; ) at += fs.writeSync(fd, buf, at);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
};

// Copies, compares and only then switches: the marker written last is what makes every reader use the new folder.
export function migrate({ dryRun = false, copy = copyRaw, now = Date.now() } = {}) {
  const from = legacyHome();
  const to = movedHome();
  const done = readJsonAt(path.join(to, MARKER));
  if (!process.env.ADVISOR_HOME && done) return { ok: true, lines: [`已經搬過了（${done.at}）：${to}`] };
  const blocked = blockedBy();
  if (dryRun) {
    if (!fs.existsSync(from) || process.env.ADVISOR_HOME) return { ok: false, lines: [blocked] };
    const { files, left, clash } = movePlan(from, to);
    return {
      ok: true,
      lines: [
        `從 ${from} 複製到 ${to}（只列出，沒有寫任何東西）：`,
        ...files.map((n) => `- ${n}：${lineCount(fs.readFileSync(path.join(from, n), "latin1"))} 行${clash.includes(n) ? "，新資料夾已經有同名的檔" : ""}`),
        clash.length ? `撞名 ${clash.length} 個檔，現在不能搬` : "撞名：沒有",
        `不搬：${left.length ? left.join("、") : "沒有"}`,
        ...(blocked ? [`現在還不能搬：${blocked}`] : []),
      ],
    };
  }
  if (blocked) return { ok: false, lines: [`沒有搬：${blocked}`] };
  const lines = [];
  return withLock(from, () => {
    const { files, left, clash } = movePlan(from, to);
    if (clash.length) return { ok: false, lines: [`沒有搬：${to} 已經有同名的檔：${clash.join("、")}`] };
    makeHome(to);
    writeWhole(path.join(to, MOVING), JSON.stringify({ from, at: new Date(now).toISOString() }));
    const seen = {};
    let bad = 0;
    for (const name of files) {
      const raw = fs.readFileSync(path.join(from, name), "latin1");
      const target = path.join(to, name);
      fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
      copy(target, raw);
      const r = compareCopy(path.join(from, name), target, raw);
      if (!r.ok) bad++;
      lines.push(`${name}：舊 ${r.was} 行、新 ${r.now} 行${r.ok ? "，逐行相同" : "，內容對不上"}`);
      if (RECORD_FILES.includes(name)) seen[name] = countLines(raw.split("\n"));
    }
    if (bad) return { ok: false, lines: [...lines, `${bad} 個檔對不上，沒有切換，照舊用 ${from}`] };
    writeWhole(path.join(to, SEEN), JSON.stringify(seen));
    writeWhole(path.join(to, MARKER), JSON.stringify({ from, at: new Date(now).toISOString() }));
    fs.rmSync(path.join(to, MOVING), { force: true });
    return { ok: true, lines: [...lines, `不搬：${left.length ? left.join("、") : "沒有"}`, `搬好了，之後用 ${to}；${from} 原封不動`] };
  });
}

export function migrateCommand(values) {
  const r = migrate({ dryRun: values["dry-run"] === true });
  (r.ok ? console.log : console.error)(r.lines.join("\n"));
  process.exit(r.ok ? 0 : 1);
}

const day = (t) => new Date(t).toDateString();
const gitIn = (dir, args) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });

// The moved records' own local repository, committed at most once a day; the event log's repository ignores this folder.
export function backupRecords({ now = Date.now() } = {}) {
  try {
    const home = movedHome();
    if (advisorHome() !== home) return false;
    if (!exists(home, ".git") && gitIn(home, ["init", "-q"]).status !== 0) return false;
    const last = Number(gitIn(home, ["log", "-1", "--format=%ct"]).stdout || 0) * 1000;
    if (last && day(last) === day(now)) return false;
    gitIn(home, ["add", "-A"]);
    const at = new Date(now).toISOString();
    return gitIn(home, ["-c", "user.name=worktree-console", "-c", "user.email=worktree-console@localhost", "commit", "-q", "-m", `records: ${at}`]).status === 0;
  } catch {
    return false;
  }
}
