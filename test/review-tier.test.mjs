import "./fixtures/isolate-env.mjs";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CONSOLE = path.join(root, "skills", "worktree-console", "scripts", "console.mjs");
const HOOK = path.join(root, "hooks", "review-gate.mjs");
const review = await import("../skills/worktree-console/scripts/review.mjs");
const { tierOf, cited, secretName, typedByUser } = await import("../skills/worktree-console/scripts/review-tier.mjs");
const { classifyCommand, mcpMerge } = await import("../skills/worktree-console/scripts/review-command.mjs");
const gate = await import("../hooks/review-gate.mjs");
const { finishRound } = await import("../skills/worktree-console/scripts/review-cli.mjs");
const { reviewStats, sweepExpired, statsLines } = await import("../skills/worktree-console/scripts/review-daily.mjs");
const { replay } = await import("./fixtures/review-replay/count.mjs");

let tmp;
let n = 0;
before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "review-tier-")));
  process.env.WORKTREE_CONSOLE_LOG_DIR = path.join(tmp, "log");
  process.env.WORKTREE_CONSOLE_HOME = path.join(tmp, "home");
  process.env.CLAUDE_PROJECTS_DIR = path.join(tmp, "projects");
  process.env.WORKTREE_CONSOLE_PR = "";
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function repo(name = `repo${++n}`, branch = "feat/demo") {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", branch);
  fs.writeFileSync(path.join(dir, "app.js"), "a\n");
  git("add", ".");
  git("commit", "-qm", "init");
  return { dir, git, wt: review.worktreeOf(dir) };
}
const cli = (cwd, args, env = {}) => spawnSync(process.execPath, [CONSOLE, "review", ...args], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
const flags = (o) => Object.entries(o).flatMap(([k, v]) => (v === null ? [] : [`--${k}`, v]));
const DAILY = { question: "檔名要帶日期嗎？", plan: "帶日期", basis: "沒有前例", impact: "匯出", type: "text", undo: "easy", stake: "low", why: "同名的檔會蓋掉。", then: "有兩個檔。", else: "加流水號。看不出時間。", stop: "x" };
const add = (dir, over = {}, env) => cli(dir, ["add", ...flags({ ...DAILY, ...over })], env);
const MUST = { undo: "hard" };
const LIST = { type: "test" };
const pre = (dir, tool, tool_input, extra = {}) => gate.preToolUse({ tool_name: tool, tool_input, cwd: dir, session_id: "child-1", tool_use_id: `t${++n}`, ...extra }, { consoleCheck: () => false });
const bash = (dir, command) => pre(dir, "Bash", { command });
const edit = (dir) => pre(dir, "Edit", { file_path: path.join(dir, "app.js") });
const why = (out) => out?.hookSpecificOutput?.permissionDecisionReason ?? null;
const lines = (wt) => fs.readFileSync(review.reviewFile(wt.repo, wt.branch), "utf8").trim().split("\n").map((l) => JSON.parse(l));

test("884 件固定測試資料：要按的不超過 210 件，退不回來或後果嚴重的 66 件、id 712、id 432 都仍要按，最近五週平均每週不超過 15 件", async () => {
  const r = await replay();
  assert.equal(r.total, 884);
  assert.ok(r.press <= 210, `要按 ${r.press} 件`);
  assert.deepEqual([r.severe, r.severeAsked], [66, 66]);
  assert.ok(r.asked("712") && r.asked("432"));
  assert.ok(r.perWeek <= 15, `每週 ${r.perWeek}`);
  const head = fs.readFileSync(path.join(root, "test/fixtures/review-replay/items.tsv"), "utf8");
  assert.doesNotMatch(head, /[\u4e00-\u9fff]/, "測試資料沒有題目文字");
});

test("review add 缺 --type、--undo、--stake 或 --why、--then、--else 任一個就不寫入並印出缺哪個；只列清單的件也一樣", () => {
  const { dir, wt } = repo();
  for (const k of ["type", "undo", "stake", "why", "then", "else"]) {
    const r = add(dir, { [k]: null });
    assert.equal(r.status, 1, k);
    assert.match(r.stderr, new RegExp(`沒有寫入[\\s\\S]*--${k}`), k);
  }
  for (const k of ["why", "then", "else"]) assert.match(add(dir, { ...LIST, [k]: null }).stderr, new RegExp(`沒有寫入[\\s\\S]*--${k}`), `只列清單：${k}`);
  assert.match(add(dir, { type: "other" }).stderr, /--type.*只收 internal、test、git、docs、rule、definition、visual、text、data、scope/);
  assert.match(add(dir, { why: "字".repeat(121) }).stderr, /--why.*超過 120 字/);
  assert.equal(review.stateOf(wt).items.length, 0);
  const r = add(dir, LIST);
  assert.equal(r.stdout, "[demo] 已記下第 1 件：只列清單\n");
  assert.equal(add(dir).stdout, "[demo] 已記下第 2 件：每天審核\n");
  assert.equal(add(dir, MUST).stdout, "[demo] 已記下第 3 件：要先審才能動工\n");
  assert.deepEqual(lines(wt).map((l) => [l.event, l.tier, l.tierWhy]), [["add", "list", "測試"], ["add", "daily", "文字"], ["add", "must", "做了退不回來"]]);
});

test("分級照固定順序判", () => {
  const t = (o) => tierOf({ type: "scope", undo: "easy", stake: "low", ...o }).tier;
  assert.equal(t({ undo: "hard", type: "test", cited: true, begun: true }), "must");
  assert.equal(t({ stake: "high", type: "docs", cited: true }), "must");
  assert.equal(t({ type: "definition", cited: true, begun: true }), "daily", "算法的題有出處、動工後也不會只列清單");
  assert.equal(t({ type: "test", definition: true }), "daily");
  assert.equal(t({ cited: true }), "list");
  for (const type of ["internal", "test", "git", "docs"]) assert.equal(t({ type }), "list", type);
  for (const type of ["visual", "text"]) {
    assert.equal(t({ type, begun: true, confirmPage: true }), "list");
    assert.equal(t({ type, begun: true }), "daily");
    assert.equal(t({ type }), "daily");
  }
  for (const type of ["rule", "data", "scope"]) {
    assert.equal(t({ type, begun: true }), "list");
    assert.equal(t({ type }), "daily");
  }
});

test("子 session 不能指定級別：--tier list 不採用；連續通過 20 件同類後再記一件，級別不變", () => {
  const { dir, wt } = repo();
  const r = add(dir, { ...MUST, tier: "list" });
  assert.match(r.stdout, /要先審才能動工\n--tier 不採用/);
  for (let i = 0; i < 20; i++) {
    const x = review.addItem(wt, { ...DAILY, basis: { kind: "none", note: "" }, by: "child" });
    review.append(wt, { event: "pass", n: x.n, by: "page" });
  }
  assert.match(add(dir).stdout, /每天審核/);
});

test("題目或方案提到怎麼算、定義、算幾筆時，不論填什麼種類至少是每天看", () => {
  const { dir } = repo();
  for (const [k, v] of [["question", "成功率怎麼算？"], ["question", "「完成」的定義是什麼？"], ["plan", "同一張單拆兩次算幾筆照舊"]]) {
    assert.match(add(dir, { [k]: v, type: "internal" }).stdout, /每天審核/, v);
  }
});

test("出處要附 8 個字以上、在那幾行附近找得到的引文，或使用者在這個 session 親手打的原話；工具輸出、貼上的、別處的都不算", () => {
  const { dir, wt } = repo();
  fs.writeFileSync(path.join(dir, "spec.md"), [...Array(20).fill("空行"), "匯出的檔名一律帶上日期", ...Array(20).fill("空行")].join("\n"));
  const quote = "匯出的檔名一律帶上日期";
  assert.ok(cited(wt, { source: "spec.md:21", quote }));
  assert.ok(cited(wt, { source: "spec.md:26", quote }), "前後 5 行內");
  assert.ok(!cited(wt, { source: "spec.md:27", quote }), "第 6 行就不算");
  assert.ok(!cited(wt, { source: "spec.md:21", quote: "帶上日期" }), "少於 8 個字");
  assert.ok(!cited(wt, { source: "spec.md", quote }));
  fs.mkdirSync(path.join(tmp, "projects", "-p"), { recursive: true });
  const human = { origin: { kind: "human" } };
  fs.writeFileSync(
    path.join(tmp, "projects", "-p", "s-quote.jsonl"),
    [
      { type: "user", ...human, message: { content: "檔名就照客戶名稱排在最前面" } },
      { type: "user", message: { content: [{ type: "tool_result", content: "工具印出來的一段很長的文字" }] } },
      { type: "user", ...human, message: { content: '看這個 <pasted_content id="1">別人寫的一段很長的文字</pasted_content>' } },
      { type: "user", ...human, message: { content: "（中控台代回，待實作前審核）全照建議的這一句話" } },
      { type: "assistant", message: { content: [{ type: "text", text: "我自己說過的一段很長的話" }] } },
    ].map((l) => JSON.stringify(l)).join("\n"),
  );
  const said = (quote) => cited(wt, { source: "使用者說的", quote, session: "s-quote" });
  assert.ok(said("照客戶名稱排在最前面"));
  for (const q of ["工具印出來的一段很長的文字", "別人寫的一段很長的文字", "全照建議的這一句話", "我自己說過的一段很長的話"]) assert.ok(!said(q), q);
  assert.equal(typedByUser([{ type: "user", isSidechain: true, ...human, message: { content: "子代理的對話" } }]).length, 0);

  assert.match(add(dir, { basis: null, source: "spec.md:21", quote }).stdout, /只列清單/);
  const miss = add(dir, { basis: null, source: "spec.md:2", quote });
  assert.match(miss.stdout, /每天審核\n出處查不到：spec\.md:2/);
  assert.match(cli(dir, ["sheet"]).stdout, /依據　　　出處查不到：它寫了 spec\.md:2/);
  assert.match(add(dir, { basis: null, source: "spec.md:21" }).stdout, /出處查不到/, "沒附引文");
});

test("只有每天看或只列清單的件時，改檔與四個攔截點都放行；必問沒審就擋，連動工後才記的也擋，訊息寫代號、件數與題目", () => {
  const { dir, wt } = repo();
  add(dir);
  add(dir, LIST);
  const gates = ['node "$FLOW" approve --auto', 'python3 "$FLOW" confirm-spec', "node handoff-files.mjs"];
  fs.writeFileSync(path.join(dir, "app.js"), "規劃階段就改了\n");
  assert.equal(edit(dir), null);
  for (const c of gates) assert.equal(bash(dir, c), null, c);
  add(dir, { ...MUST, question: "舊紀錄要刪掉嗎？" });
  assert.match(why(edit(dir)), /^\[demo\] 還有 1 件必問沒審，先不能改檔：舊紀錄要刪掉嗎？/);
  for (const c of gates) assert.match(why(bash(dir, c)), /還有 1 件必問沒審/, c);
  assert.equal(lines(wt).at(-1).event, "blocked");
  review.append(wt, { event: "edit", n: 3, to: "先不刪", by: "page" });
  assert.ok(why(edit(dir)), "調整過、還沒送出的也擋");
  assert.equal(finishRound(wt).ok, false, "每天看的還沒審");
  review.append(wt, { event: "pass", n: 1, by: "page" });
  assert.equal(finishRound(wt).ok, true);
  assert.equal(edit(dir), null);
});

test("Bash 改檔：必問沒審時照樣鎖住，只有每天看時不鎖", () => {
  const { dir } = repo();
  const run = (command) => {
    const input = { tool_name: "Bash", tool_input: { command }, cwd: dir, session_id: "child-1", tool_use_id: `b${++n}` };
    gate.preToolUse(input, { consoleCheck: () => false });
    spawnSync("sh", ["-c", command], { cwd: dir });
    return gate.postToolUse(input);
  };
  add(dir);
  assert.equal(run("echo b > app.js"), null);
  add(dir, MUST);
  assert.match(run("echo c > app.js").reason, /已鎖住/);
});

test("還有件沒審時擋下合併類的動作並印還有幾件，審完同一個動作放行；開 draft 不擋", () => {
  const { dir, wt } = repo();
  add(dir);
  add(dir);
  add(dir, LIST);
  const merges = ["gh pr merge 5 --squash", "gh pr merge --auto", "gh pr ready", "glab mr merge 3", "glab mr update 3 --ready", "tea pr merge 3", "gh api -X PUT repos/a/b/pulls/3/merge", "glab api --method PUT projects/1/merge_requests/3/merge", "gh pr create --title x --body y", "cd /tmp && HTTPS_PROXY=x tea pr merge 3", "sh -c 'gh pr merge 5'"];
  for (const c of merges) assert.match(why(bash(dir, c)) ?? "", /^\[demo\] 還有 2 件沒審，先不能合併/, c);
  assert.equal(lines(wt).at(-1).gate, "merge");
  for (const t of ["mcp__github__merge_pull_request", "mcp__gitlab__accept_merge_request"]) assert.match(why(pre(dir, t, {})), /還有 2 件沒審/);
  assert.ok(why(pre(dir, "mcp__github__update_pull_request", { draft: false })));
  for (const c of ["gh pr create --draft --title x", "gh pr view 5", "gh pr list", 'git commit -m "gh pr merge"']) assert.equal(bash(dir, c), null, c);
  assert.equal(pre(dir, "mcp__github__create_pull_request", { draft: true }), null);
  for (const i of [1, 2]) review.append(wt, { event: "pass", n: i, by: "page" });
  for (const c of merges) assert.equal(bash(dir, c), null, c);
  const hooks = JSON.parse(fs.readFileSync(path.join(root, "hooks", "hooks.json"), "utf8")).hooks.PreToolUse;
  const mcp = hooks.find((g) => g.matcher.startsWith("mcp__"));
  for (const t of ["mcp__github__merge_pull_request", "mcp__gitlab__accept_merge_request", "mcp__x__update_pull_request"]) assert.match(t, new RegExp(`^(${mcp.matcher})$`));
  assert.equal(mcpMerge("mcp__github__list_pull_requests"), null);
});

test("從別的資料夾合併：指令切過去的 worktree 還有件沒審也擋", () => {
  const a = repo();
  const b = repo();
  add(b.dir);
  assert.match(why(bash(a.dir, `cd ${b.dir} && gh pr merge`)), /還有 1 件沒審/);
});

test("規劃階段改檔只印一行提示、不進審核單，同一個檔不重複提示；檔名像秘密檔時記成必問，只有檔名、內容不外流", () => {
  const { dir, wt } = repo();
  fs.mkdirSync(path.join(dir, ".goals"));
  fs.writeFileSync(path.join(dir, ".goals", "demo.md"), "**目標**：把檔名帶上日期。\n");
  const post = (file) => gate.postToolUse({ tool_name: "Write", tool_input: { file_path: path.join(dir, file) }, cwd: dir, session_id: "child-1" });
  assert.deepEqual(post("app.js"), { systemMessage: "[demo] 規劃階段改了這些檔：app.js" });
  assert.equal(post("app.js"), null);
  assert.equal(review.stateOf(wt).items.length, 0);
  assert.equal(post(".env.example")?.decision, undefined, "範本不算");
  const input = { tool_name: "Bash", tool_input: { command: "cp x .env.bak" }, cwd: dir, session_id: "child-1", tool_use_id: "sec" };
  gate.preToolUse(input, { consoleCheck: () => false });
  fs.writeFileSync(path.join(dir, ".env.bak"), "TOKEN=do-not-show\n");
  const out = gate.postToolUse(input);
  assert.match(out.reason, /要先審才能動工.*\.env\.bak/);
  const [it] = review.stateOf(wt).open;
  assert.deepEqual([it.tier, it.files], ["must", [".env.bak"]]);
  assert.ok(why(edit(dir)));
  assert.doesNotMatch(JSON.stringify(lines(wt)), /do-not-show/);
  for (const f of [".env", ".env.local", "a.pem", "b.key", "id_rsa", "id_rsa.bak", "x/.netrc"]) assert.ok(secretName(f), f);
  for (const f of ["env.js", ".env.example", "id_rsa.pub", "keyboard.js", "monkey.md"]) assert.ok(!secretName(f), f);
});

test("子 session 改不了審核狀態：; 和 && 串接、cd 或環境變數前綴、變數、sh -c、直接載入模組都擋；自己載入 worktree-console skill 也不算中控台", () => {
  const { dir } = repo();
  add(dir);
  const C = `node ${CONSOLE} review`;
  for (const sub of ["pass --n 1", "done", "page"]) {
    for (const c of [`${C} ${sub}`, `true; ${C} ${sub}`, `true && ${C} ${sub}`, `cd /tmp && ${C} ${sub}`, `A=1 ${C} ${sub}`, `sh -c "${C} ${sub}"`, `C=${CONSOLE}; node $C review ${sub}`, `S="${sub}"; ${C} $S`]) assert.ok(why(bash(dir, c)), c);
  }
  assert.ok(why(bash(dir, `node -e 'import("/x/scripts/review.mjs")'`)));
  assert.ok(why(bash(dir, `WORKTREE_CONSOLE_REVIEW_OPEN=cat ${C} add --question x`)), "不能換掉開網頁的方式");
  for (const sub of ["add --question 'a; b'", "sheet --all", "correct --n 1 --void x", "stats"]) assert.ok(!classifyCommand(`${C} ${sub}`).forbidden, sub);
  fs.mkdirSync(path.join(tmp, "projects", "-c"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "projects", "-c", "s-fake.jsonl"), `${JSON.stringify({ type: "user", cwd: dir, message: { content: "<command-name>/worktree-console:worktree-console</command-name>" } })}\n`);
  const r = cli(dir, ["pass", "--n", "1"], { CLAUDE_CODE_SESSION_ID: "s-fake" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /只能由中控台、焦點面板與審核頁改/);
  assert.ok(why(gate.preToolUse({ tool_name: "Bash", tool_input: { command: `${C} pass --n 1` }, cwd: dir, session_id: "s-fake" })));
});

test("登記過的中控台可以改審核狀態；從 worktree 裡開的 session 就算被登記也不行", () => {
  const { dir, git } = repo();
  add(dir);
  const linked = path.join(tmp, "linked");
  git("worktree", "add", "-q", "-b", "feat/linked", linked);
  fs.mkdirSync(path.join(tmp, "projects", "-d"), { recursive: true });
  for (const [id, cwd] of [["s-main", dir], ["s-linked", linked]]) {
    fs.writeFileSync(path.join(tmp, "projects", "-d", `${id}.jsonl`), `${JSON.stringify({ type: "user", cwd, message: { content: "x" } })}\n`);
    const r = spawnSync(process.execPath, ["-e", `import(${JSON.stringify(path.join(root, "skills/worktree-console/scripts/log.mjs"))}).then((m) => m.logEvent("session", { role: "console", sessionId: "${id}" }))`], { env: process.env, encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
  }
  assert.equal(cli(dir, ["pass", "--n", "1"], { CLAUDE_CODE_SESSION_ID: "s-linked" }).status, 1);
  assert.equal(cli(dir, ["pass", "--n", "1"], { CLAUDE_CODE_SESSION_ID: "s-main" }).status, 0);
});

test("更正與作廢都不能把必問變成不用問；作廢的件仍算沒審，使用者收掉才結案，也不算通過", () => {
  const { dir, wt } = repo();
  add(dir, MUST);
  assert.match(cli(dir, ["correct", "--n", "1", "--undo", "easy", "--stake", "low", "--type", "test"]).stdout, /要先審才能動工/);
  assert.ok(why(edit(dir)));
  assert.equal(cli(dir, ["correct", "--n", "1", "--void", ""]).status, 1, "要寫原因");
  assert.equal(cli(dir, ["correct", "--n", "1", "--void", "和上一題重複"]).status, 0);
  const [it] = review.stateOf(wt).open;
  assert.deepEqual([it.plan, it.status, it.tier], ["作廢：和上一題重複", "pending", "must"]);
  assert.ok(why(edit(dir)), "作廢了還是擋");
  assert.equal(cli(dir, ["pass", "--n", "1"]).stdout.trim(), "第 1 件已收掉");
  assert.equal(finishRound(wt).passed, 0);
  assert.equal(lines(wt).filter((l) => l.event === "pass").length, 0);
  add(dir);
  assert.match(cli(dir, ["correct", "--n", "2", "--stake", "high"]).stdout, /要先審才能動工/, "只會往更嚴的方向改");
});

test("紀錄裡就算有一行更正把級別寫鬆，讀出來還是原本的級別", () => {
  const { dir, wt } = repo();
  add(dir, MUST);
  review.append(wt, { event: "correct", n: 1, fields: { tier: "list" } });
  assert.equal(review.stateOf(wt).open[0].tier, "must");
});

test("審核紀錄的資料夾讀不到時不放行", { skip: process.getuid?.() === 0 }, () => {
  const { dir, wt } = repo();
  add(dir, MUST);
  const folder = path.dirname(review.reviewFile(wt.repo, wt.branch));
  fs.chmodSync(folder, 0);
  try {
    assert.match(why(edit(dir)), /讀不到審核紀錄或檢查出錯，先不放行/);
  } finally {
    fs.chmodSync(folder, 0o755);
  }
});

test("已經審過的件被子 session 改了做法就退回待審", () => {
  const { dir, wt } = repo();
  add(dir);
  review.append(wt, { event: "pass", n: 1, by: "page" });
  finishRound(wt);
  cli(dir, ["correct", "--n", "1", "--plan", "改成不帶日期"]);
  assert.deepEqual(review.stateOf(wt).open.map((x) => [x.n, x.status]), [[1, "pending"]]);
});

test("工作資料夾不在了，未審的件記成 expired、不算通過、不回報 advisor；別台 Mac 記的不動", () => {
  const { dir, wt } = repo();
  add(dir);
  add(dir, MUST);
  add(dir, LIST);
  review.append(wt, { event: "add", n: 4, tier: "daily", question: "別台記的？", plan: "x", basis: { kind: "none" }, impact: "x", by: "child", stop: "x", host: "another-mac" });
  assert.equal(sweepExpired(), 0, "資料夾還在就不動");
  const file = review.reviewFile(wt.repo, wt.branch);
  const home = path.join(tmp, `advisor-${n}`);
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, "advisor.mjs"), `import fs from "node:fs"; fs.appendFileSync(${JSON.stringify(path.join(home, "calls"))}, "x");`);
  fs.writeFileSync(path.join(home, "state.json"), JSON.stringify({ script: path.join(home, "advisor.mjs"), types: {} }));
  const saved = process.env.ADVISOR_HOME;
  process.env.ADVISOR_HOME = home;
  fs.rmSync(dir, { recursive: true });
  try {
    assert.equal(sweepExpired(), 2);
    assert.equal(sweepExpired(), 0, "只記一次");
  } finally {
    process.env.ADVISOR_HOME = saved;
  }
  const all = fs.readFileSync(file, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(all.filter((l) => l.event === "expired").map((l) => l.n), [1, 2]);
  assert.equal(all.filter((l) => l.event === "pass").length, 0);
  assert.ok(!fs.existsSync(path.join(home, "calls")));
});

test("舊紀錄沒有級別：讀得出來、當成每天看、不擋動工，檔案一行都不改", () => {
  const { dir, wt } = repo();
  const file = review.reviewFile(wt.repo, wt.branch);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const old = `${JSON.stringify({ at: "2026-11-01T00:00:00.000Z", event: "add", n: 1, path: wt.path, repo: wt.repo, branch: wt.branch, question: "舊題目？", plan: "照舊", basis: { kind: "none", note: "" }, impact: "x", by: "child", stop: "x" })}\n`;
  fs.writeFileSync(file, old);
  assert.equal(review.stateOf(wt).open[0].tier, "daily");
  assert.equal(edit(dir), null);
  assert.match(cli(dir, ["sheet"]).stdout, /1\. 舊題目？/);
  add(dir);
  assert.ok(fs.readFileSync(file, "utf8").startsWith(old));
});

test("只列清單的件沒有 PR 時在 review sheet --all 找得到", () => {
  const { dir } = repo();
  add(dir, LIST);
  assert.match(cli(dir, ["sheet"]).stdout, /沒有待審的決定；另有 1 件只列清單，加 --all 看/);
  assert.match(cli(dir, ["sheet", "--all"]).stdout, /- 檔名要帶日期嗎？：帶日期（沒問的原因：測試）/);
});

test("review stats 印出每週要按幾件、按的裡面改了幾成、事後返工幾次與 3 秒內連按通過的比例", () => {
  const { wt } = repo();
  const now = Date.parse("2026-12-28T12:00:00Z");
  const at = (s) => new Date(now - 3600_000 + s * 1000).toISOString();
  const item = (i, tier) => ({ event: "add", n: i, tier, question: "q", plan: "p", basis: { kind: "none" }, impact: "i", by: "child", stop: "x", at: at(0) });
  for (const [i, t] of [[1, "daily"], [2, "daily"], [3, "must"], [4, "list"]]) review.append(wt, item(i, t));
  review.append(wt, { event: "pass", n: 1, by: "page", at: at(100) });
  review.append(wt, { event: "pass", n: 2, by: "page", at: at(102) });
  review.append(wt, { event: "edit", n: 3, to: "改", by: "page", at: at(200) });
  review.append(wt, { event: "done", ns: [1, 2, 3], at: at(210) });
  review.append(wt, { event: "correct", n: 4, fields: { plan: "p2" }, rework: true, at: at(300) });
  review.append(wt, { event: "correct", n: 1, fields: { plan: "p3" }, rework: true, reopen: true, at: at(400) });
  const every = { list: review.everyWorktree().list.filter((x) => x.wt.path === wt.path) };
  const s = reviewStats({ days: 14, now, every });
  assert.deepEqual([s.press, s.passed, s.edited, s.reworked], [3, 2, 1, 2]);
  assert.equal(s.quick, 1);
  assert.deepEqual(statsLines(s), ["最近 14 天的審核", "每週要按：1.5 件（共 3 件）", "按的裡面改了：33%（1／3）", "事後返工：2 次", `3 秒內連按通過：${Math.round(100 / s.timed)}%（1／${s.timed}）`]);
  const { dir } = repo();
  assert.match(cli(dir, ["stats", "--days", "14"]).stdout, /最近 14 天的審核\n每週要按：/);
});

test("開場規則的 review add 範例照著填就寫得進去", () => {
  const { dir } = repo();
  const r = spawnSync(process.execPath, [HOOK, "session-start"], { input: JSON.stringify({ cwd: dir, session_id: "s" }), encoding: "utf8", env: process.env });
  const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
  const fill = { "<題目>": "檔名要帶日期嗎？", "<當前方案>": "帶日期", "<影響範圍>": "匯出", "<種類>": "text", "easy|hard": "easy", "low|high": "low" };
  let cmd = ctx.match(/node "[^"]+" review add --question .*?--stop "<對應停點>"/)[0].replace(/ 或 --source "[^"]*" --quote "[^"]*"/, "");
  for (const [k, v] of Object.entries(fill)) cmd = cmd.replace(k, v);
  cmd = cmd.replace(/<[^>]+>/g, "做到這裡");
  const out = spawnSync("sh", ["-c", cmd], { cwd: dir, encoding: "utf8", env: process.env });
  assert.equal(out.stdout, "[demo] 已記下第 1 件：每天審核\n", out.stderr);
});

test("分級說明：三級判法、原則性問題的兩條定義、提問 11 類各自的去向與比例、現有三種代回的去向", () => {
  const doc = fs.readFileSync(path.join(root, "skills/worktree-console/references/review-tiers.md"), "utf8");
  for (const k of ["必問", "每天看", "只列清單", "原則性問題", "判不緊急的題", "全照建議", "送審"]) assert.ok(doc.includes(k), k);
  const kinds = ["範圍與方向", "產品規則", "連遠端機器", "畫面", "寫 Linear、PR", "要你動手或回報", "退不回來的動作", "內部做法", "放行下一步", "文字", "要用秘密值"];
  for (const k of kinds) {
    const row = doc.split("\n").find((l) => l.startsWith(`| ${k} |`));
    assert.ok(row, k);
    assert.match(row, /\| \d+ \| \d+% \| \d+% \| \d+% \|/, k);
    assert.match(row, /當下問|先做後每天看|先做後只列清單/, k);
  }
});
