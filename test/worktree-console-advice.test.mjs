import "./fixtures/isolate-env.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { focusPayload } from "../skills/worktree-console/scripts/focus.mjs";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "wtc-advice-"));
process.env.WORKTREE_CONSOLE_HOME = home;
const advisor = path.join(home, "advisor");

const NOW = Date.parse("2026-10-19T08:00:00Z");
const iso = (secondsAgo) => new Date(NOW - secondsAgo * 1000).toISOString();

function write(predictions, answers = [], { types = null, config = null } = {}) {
  fs.rmSync(advisor, { recursive: true, force: true });
  fs.mkdirSync(advisor);
  if (types) fs.writeFileSync(path.join(advisor, "state.json"), JSON.stringify({ script: "/x/advisor.mjs", types }));
  if (config) fs.writeFileSync(path.join(advisor, "config.json"), JSON.stringify(config));
  fs.writeFileSync(path.join(advisor, "predictions.jsonl"), predictions.map((l) => JSON.stringify(l)).join("\n") + "\n");
  fs.writeFileSync(path.join(advisor, "answers.jsonl"), answers.map((l) => JSON.stringify(l)).join("\n") + (answers.length ? "\n" : ""));
}

const start = (id, secondsAgo = 5, wt = "/wt/a") => ({ event: "start", id, at: iso(secondsAgo), path: wt, tag: "PROJ-2", kind: "text", question: "**第 2 題：要不要先跑測試？**\n\n- **a.** 先跑測試：比較穩\n- **b.** 直接繼續" });
const done = (ref, extra = {}) => ({ event: "done", ref, at: iso(1), answer: "a", reason: "改動小，先跑最快", type: "流程關卡", principle: null, precedent: "h1", ...extra });

function sessionOf({ kind = "waiting", since = NOW - 4000 } = {}) {
  const row = { path: "/wt/a", repo: "app", label: "PROJ-2", ticket: "PROJ-2", branch: "proj-2", title: "x", stage: "實作中", sessions: [{ n: null, handle: "h", paneKey: "pane-a", since, agent: { state: "done" }, status: { kind, text: "要不要先跑測試？" } }] };
  const prev = process.env.ADVISOR_HOME;
  process.env.ADVISOR_HOME = advisor;
  try {
    const { payload } = focusPayload([row], { current: null, queue: [], wait: null, state: { titles: {} } }, { home, now: NOW });
    return payload.sessions[0];
  } finally {
    process.env.ADVISOR_HOME = prev;
  }
}

test("橫條與卡片不再顯示 advisor 建議：預測還在跑、好了、原則性、交棒重貼，focus 的每張卡都不帶 advice，完整回報也不放建議", () => {
  const cases = [
    [start("p1")],
    [start("p1"), done("p1")],
    [start("p1"), done("p1", { principle: "不可逆" })],
    [start("p1", 3600), done("p1"), { event: "repost", ref: "p1", at: iso(3) }],
  ];
  for (const predictions of cases) {
    write(predictions);
    for (const kind of ["waiting", "permission", "done"]) {
      const card = sessionOf({ kind });
      assert.equal("advice" in card, false, `${kind}: ${JSON.stringify(card)}`);
      assert.doesNotMatch(card.report, /建議：a|建議產生中|原則性/);
    }
  }
});
