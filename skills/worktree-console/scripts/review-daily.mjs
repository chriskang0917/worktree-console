// The watcher's review chores: remind at the set times, close what a deleted worktree left, and the numbers `review stats` prints.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { consoleHome, readConfig } from "./lib.mjs";
import { append, everyWorktree } from "./review.mjs";
import { waitingTally } from "./review-cells.mjs";
import { showPage } from "./review-open.mjs";

export const REVIEW_TIMES = ["11:30", "17:30"];
const DAY_MS = 86400_000;
const QUICK_MS = 3000;

export function reviewTimes() {
  const list = readConfig()?.reviewTimes;
  const ok = Array.isArray(list) ? list.filter((t) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(t)) : [];
  return (ok.length ? ok : REVIEW_TIMES).map((t) => t.padStart(5, "0")).sort();
}

const at = (now, days, time) => {
  const d = new Date(now);
  const [h, m] = time.split(":").map(Number);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, m).getTime();
};
export const lastSlot = (now, times = reviewTimes()) => [-1, 0].flatMap((d) => times.map((t) => at(now, d, t))).filter((t) => t <= now).at(-1);
export const nextSlot = (now, times = reviewTimes()) => times.find((t) => at(now, 0, t) > now) ?? times[0];

const slotFile = () => path.join(consoleHome(), "review-daily.json");

// The line to wake the console with once per time slot, or null; a slot missed while no watcher ran is made up by the next one.
export function dailyStep(now = Date.now(), { show = showPage } = {}) {
  const slot = lastSlot(now);
  let done = 0;
  try {
    done = JSON.parse(fs.readFileSync(slotFile(), "utf8")).slot ?? 0;
  } catch {}
  if (done >= slot) return null;
  fs.mkdirSync(consoleHome(), { recursive: true });
  fs.writeFileSync(slotFile(), JSON.stringify({ slot }));
  const { count, sessions } = waitingTally();
  if (!count) return null;
  const url = show({ wait: true });
  return { line: `今天要審 ${count} 件（${sessions} 個 session）：${url ?? "審核頁打不開，說「開審核頁」再試一次"}`, count, sessions };
}

// Items still unreviewed when their worktree is gone are closed as expired, never as passed. Another Mac's worktrees are left alone.
export function sweepExpired({ every = everyWorktree(), host = os.hostname() } = {}) {
  let n = 0;
  for (const { wt, st } of every.list) {
    if (fs.existsSync(wt.path)) continue;
    for (const x of st.open.filter((x) => x.status === "pending" && (x.host ?? host) === host)) {
      append(wt, { event: "expired", n: x.n });
      n++;
    }
  }
  return n;
}

export function reviewStats({ days = 14, now = Date.now(), every = everyWorktree() } = {}) {
  const since = now - days * DAY_MS;
  const inside = (t) => Date.parse(t) >= since && Date.parse(t) <= now;
  let press = 0;
  let passed = 0;
  let edited = 0;
  let reworked = 0;
  const acts = [];
  for (const { st } of every.list) {
    press += st.items.filter((x) => (x.tier !== "list" || x.status === "edited") && inside(x.at)).length;
    reworked += st.items.flatMap((x) => x.reworks).filter(inside).length;
    const last = new Map();
    for (const l of st.lines) {
      if (!["pass", "edit", "undo", "dismiss"].includes(l.event)) continue;
      if (l.by !== "reply") acts.push({ t: Date.parse(l.at), pass: l.event === "pass" });
      if (inside(l.at)) last.set(l.n, l.event);
    }
    passed += [...last.values()].filter((e) => e === "pass").length;
    edited += [...last.values()].filter((e) => e === "edit").length;
  }
  acts.sort((a, b) => a.t - b.t);
  const timed = acts.flatMap((a, i) => (a.pass && a.t >= since && a.t <= now && i > 0 ? [a.t - acts[i - 1].t] : []));
  return { days, press, perWeek: press / (days / 7), passed, edited, reworked, timed: timed.length, quick: timed.filter((ms) => ms < QUICK_MS).length };
}

export function statsLines(s) {
  const share = (a, b) => (b ? `${Math.round((a / b) * 100)}%（${a}／${b}）` : "沒有資料");
  return [
    `最近 ${s.days} 天的審核`,
    `每週要按：${s.perWeek.toFixed(1)} 件（共 ${s.press} 件）`,
    `按的裡面改了：${share(s.edited, s.passed + s.edited)}`,
    `事後返工：${s.reworked} 次`,
    `3 秒內連按通過：${share(s.quick, s.timed)}`,
  ];
}
