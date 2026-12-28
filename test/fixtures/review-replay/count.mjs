// Records the 884 real review items (numbers and classes only) through this checkout's review code and counts how many the user must press.
import "../isolate-env.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const readItems = () => {
  const [head, ...rows] = fs.readFileSync(new URL("./items.tsv", import.meta.url), "utf8").trim().split("\n").map((l) => l.split("\t"));
  return rows.map((r) => Object.fromEntries(head.map((k, i) => [k, r[i]])));
};

const RECENT = ["2026-11-23", "2026-12-27"];
const QUOTE = "這一句是先前定下的決定";

export async function replay(items = readItems()) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "review-replay-")));
  const saved = { log: process.env.WORKTREE_CONSOLE_LOG_DIR, home: process.env.WORKTREE_CONSOLE_HOME };
  process.env.WORKTREE_CONSOLE_LOG_DIR = path.join(tmp, "log");
  process.env.WORKTREE_CONSOLE_HOME = path.join(tmp, "home");
  fs.mkdirSync(process.env.WORKTREE_CONSOLE_HOME);
  fs.writeFileSync(path.join(process.env.WORKTREE_CONSOLE_HOME, "config.json"), JSON.stringify({ confirmPageRepos: items.filter((x) => x.confirm_page === "y").map((x) => `r${x.id}`) }));
  const review = await import("../../../skills/worktree-console/scripts/review.mjs");
  const press = [];
  try {
    for (const x of items) {
      const wt = { path: path.join(tmp, "wt", x.id), main: path.join(tmp, "wt", x.id), repo: `r${x.id}`, branch: "feat/x" };
      fs.mkdirSync(wt.path, { recursive: true });
      fs.writeFileSync(path.join(wt.path, "source.md"), `${QUOTE}\n`);
      if (x.phase === "impl") review.append(wt, { event: "approved", by: "panel" });
      if (x.type === "files") {
        review.addFilesItem(wt, [x.secret === "y" ? ".env.bak" : "app.js"]);
      } else {
        const r = review.addItem(wt, {
          question: "題目？",
          plan: "方案",
          impact: "範圍",
          why: "做到這裡",
          then: "會這樣",
          else: "會那樣",
          by: "child",
          stop: "x",
          type: x.type,
          undo: x.undo,
          stake: x.stake,
          basis: x.cited === "y" ? { kind: "precedent", source: "source.md:1", quote: QUOTE } : { kind: "none", note: "" },
        });
        if (!r.ok) throw new Error(`${x.id}：${JSON.stringify(r.problems)}`);
      }
      if (review.stateOf(wt).open.some((i) => i.status === "pending" && i.tier !== "list")) press.push(x);
    }
  } finally {
    for (const [k, v] of [["WORKTREE_CONSOLE_LOG_DIR", saved.log], ["WORKTREE_CONSOLE_HOME", saved.home]]) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const ids = new Set(press.map((x) => x.id));
  const severe = items.filter((x) => x.undo === "hard" || x.stake === "high").filter((x) => x.type !== "files");
  return {
    total: items.length,
    press: press.length,
    severe: severe.length,
    severeAsked: severe.filter((x) => ids.has(x.id)).length,
    asked: (id) => ids.has(id),
    perWeek: press.filter((x) => x.rebuild === "n" && x.date >= RECENT[0] && x.date <= RECENT[1]).length / 5,
    byWords: items.filter((x) => x.words === "y" && !ids.has(x.id)).length,
  };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname)) {
  const r = await replay();
  console.log(`共 ${r.total} 件，要按 ${r.press} 件`);
  console.log(`退不回來或後果嚴重：${r.severe} 件，仍要按 ${r.severeAsked} 件`);
  console.log(`id 712 要按：${r.asked("712")}；id 432 要按：${r.asked("432")}`);
  console.log(`最近五週（不含重寫中控台）平均每週 ${r.perWeek.toFixed(1)} 件`);
  console.log(`題目含「怎麼算」「定義」這類字、分類欄看不出來而另外會問的：${r.byWords} 件`);
}
