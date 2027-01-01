import "./fixtures/isolate-env.mjs";
import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scripts = path.join(root, "skills", "worktree-console", "scripts");
const CONSOLE = path.join(scripts, "console.mjs");
const review = await import("../skills/worktree-console/scripts/review.mjs");
const open = await import("../skills/worktree-console/scripts/review-open.mjs");
const { cleanPrep, prepare, prepPrompt } = await import("../skills/worktree-console/scripts/review-prep.mjs");
const { goalSentence, reviewCells, waitingTally } = await import("../skills/worktree-console/scripts/review-cells.mjs");
const { dailyStep, lastSlot } = await import("../skills/worktree-console/scripts/review-daily.mjs");
const { streamAnswer } = await import("../skills/worktree-console/scripts/review-ask.mjs");
const { deliverReview, flushOutbox, queueReview, readOutbox } = await import("../skills/worktree-console/scripts/review-deliver.mjs");
const { finishRound } = await import("../skills/worktree-console/scripts/review-cli.mjs");

let tmp;
let n = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) {
    const v = await f();
    if (v) return v;
  }
  assert.fail(`等不到：${f}`);
};

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "review-page-")));
  Object.assign(process.env, {
    WORKTREE_CONSOLE_LOG_DIR: path.join(tmp, "log"),
    WORKTREE_CONSOLE_HOME: path.join(tmp, "home"),
    CLAUDE_PROJECTS_DIR: path.join(tmp, "projects"),
    WORKTREE_CONSOLE_PR: "",
    WORKTREE_CONSOLE_REVIEW_PORT: "0",
    WORKTREE_CONSOLE_REVIEW_OPEN: `cat >> "${path.join(tmp, "opened")}"`,
    WORKTREE_CONSOLE_REVIEW_STREAM_CMD: `node "${path.join(tmp, "model.mjs")}"`,
  });
  fs.mkdirSync(path.join(tmp, "home"), { recursive: true });
  const say = 'const say = (t) => console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: t } } }));';
  fs.writeFileSync(
    path.join(tmp, "model.mjs"),
    `import fs from "node:fs"; ${say}
const p = fs.readFileSync(0, "utf8"); fs.appendFileSync(${JSON.stringify(path.join(tmp, "prompts"))}, p + "\\n=====\\n");
const code = p.includes("讀這個 worktree 的程式碼回答");
const parts = p.includes("使用者的問題：規格沒寫的") && !code ? ["【翻", "程式碼】"] : ["會，", "舊的檔還在。", "\\n出處：spec.md 第 3 行"];
for (const t of parts) { say(t); await new Promise((r) => setTimeout(r, 120)); }
console.log(JSON.stringify({ type: "result", result: parts.join("") }));`,
  );
});
after(async () => {
  process.env.WORKTREE_CONSOLE_REVIEW_PAGE = "off";
  const live = open.runningPage();
  if (live) process.kill(live.pid, "SIGTERM");
  await wait(300);
  fs.rmSync(tmp, { recursive: true, force: true });
});

function repo(branch = "feat/demo", name = `repo${++n}`) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  const git = (...a) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8" });
  git("init", "-q", "-b", branch);
  git("commit", "-q", "--allow-empty", "-m", "init");
  return { dir, wt: review.worktreeOf(dir) };
}
const item = (wt, over = {}) => {
  const r = review.addItem(wt, { question: "檔名要帶日期嗎？", plan: "帶日期", basis: { kind: "none", note: "" }, impact: "匯出", type: "text", undo: "easy", stake: "low", why: "同名的檔會蓋掉。", then: "有兩個檔。", else: "加流水號。看不出時間。", by: "child", stop: "x", session: "s1", ...over });
  assert.ok(r.ok, JSON.stringify(r.problems));
  return r.line;
};
const clear = () => fs.rmSync(path.join(tmp, "log", "reviews"), { recursive: true, force: true });
const opened = () => (fs.existsSync(path.join(tmp, "opened")) ? fs.readFileSync(path.join(tmp, "opened"), "utf8").trim().split("\n").filter(Boolean) : []);

const pair = (origin, key, headers = {}) => fetch(`${origin}/pair`, { method: "POST", headers: { origin, "content-type": "application/json", ...headers }, body: JSON.stringify({ key }) });

// A browser of sorts: trades the address's one-time key for its token unless it has one, listens to the events.
async function browse(url, token = null) {
  const { origin, hash } = new URL(url);
  const named = new URLSearchParams(hash.slice(1));
  if (!token) {
    const res = await pair(origin, named.get("key"));
    assert.equal(res.status, 200);
    ({ token } = await res.json());
  }
  const base = `${origin}/`;
  const mine = { "x-review-token": token };
  const b = { token, base, origin, at: named.get("at"), state: null, events: [] };
  b.get = (p, headers = mine) => fetch(base + p, { headers });
  b.post = (p, body, headers = {}) => fetch(base + p, { method: "POST", headers: { ...mine, origin, "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const stop = new AbortController();
  b.close = () => stop.abort();
  const stream = await fetch(`${base}events`, { headers: mine, signal: stop.signal });
  (async () => {
    let rest = "";
    for await (const d of stream.body.pipeThrough(new TextDecoderStream())) {
      const parts = (rest + d).split("\n\n");
      rest = parts.pop();
      for (const p of parts) {
        const m = p.match(/^event: (\w+)\ndata: ([\s\S]*)$/);
        if (!m) continue;
        const data = JSON.parse(m[2]);
        b.events.push([m[1], data]);
        if (m[1] === "state") b.state = data;
      }
    }
  })().catch(() => {});
  await until(() => b.state);
  b.cell = (id) => b.state.cells.find((c) => c.id === id);
  return b;
}

async function openTab(count) {
  await until(() => !open.runningPage()?.open);
  process.env.WORKTREE_CONSOLE_REVIEW_PAGE = "on";
  open.showPage();
  process.env.WORKTREE_CONSOLE_REVIEW_PAGE = "off";
  await until(() => opened().length > count);
}

const cli = (cwd, args) => spawnSync(process.execPath, [CONSOLE, "review", ...args], { cwd, encoding: "utf8", env: { ...process.env, WORKTREE_CONSOLE_REVIEW_PAGE: "on" } });
const addArgs = (over = {}) => ["add", ...Object.entries({ question: "舊紀錄要刪嗎？", plan: "刪掉", basis: "沒有前例", impact: "紀錄", type: "data", undo: "easy", stake: "low", why: "表太大。", then: "變快。", else: "留著。會慢。", stop: "x", session: "s1", ...over }).flatMap(([k, v]) => [`--${k}`, v])];

test("審核頁：必問一記下就開、停在那個 session；已經開著只更新件數；每天看不開；沒有憑證一律拒絕；逐件按、送出、復原", async () => {
  clear();
  const a = repo("feat/alpha");
  const b = repo("feat/beta");
  const daily = cli(a.dir, addArgs());
  assert.equal(daily.status, 0, daily.stderr);
  await wait(800);
  assert.equal(opened().length, 0, "只有每天看的件不打開");
  cli(b.dir, addArgs({ undo: "hard", question: "要刪掉舊資料嗎？" }));
  const [url] = await until(() => opened().length && opened());
  const page = await browse(url);
  assert.equal(page.state.cells[0].id, "beta", "有必問的排前面");
  assert.equal(page.at, page.cell("beta").key, "停在記下必問的那個 session");

  const listen = spawnSync("lsof", ["-nP", "-a", "-p", String(open.runningPage().pid), "-iTCP", "-sTCP:LISTEN"], { encoding: "utf8" }).stdout;
  if (listen) assert.match(listen, /127\.0\.0\.1:\d+ \(LISTEN\)/);
  assert.doesNotMatch(listen, /\*:\d+/);
  const key = new URLSearchParams(new URL(url).hash.slice(1)).get("key");
  assert.equal((await pair(page.origin, key)).status, 403, "網址裡的憑證只能用一次");
  const shell = await fetch(page.base);
  assert.equal(shell.status, 200);
  assert.equal(shell.headers.get("set-cookie"), null, "cookie 會送給本機其他網頁，不能用");
  assert.doesNotMatch(await shell.text(), /alpha|beta/, "沒認證只拿得到空白的頁面");
  assert.equal((await page.get("events", {})).status, 403, "沒帶憑證");
  assert.equal((await fetch(`${page.origin}/r/abc/`)).status, 403);
  const it = page.cell("alpha").items[0];
  const press = { a: "pass", id: it.id, seen: it.stamp };
  assert.equal((await page.post("act", press, { "x-review-token": "" })).status, 403);
  assert.equal((await page.post("act", press, { "x-review-token": "x".repeat(43) })).status, 403);
  assert.equal((await page.post("act", press, { origin: "http://127.0.0.1:5173" })).status, 403, "別的本機網頁不能代送");
  const spoofed = await new Promise((resolve) => http.get(page.base, { headers: { "x-review-token": page.token, host: "evil.example" } }, (r) => resolve(r.statusCode)));
  assert.equal(spoofed, 403);
  const secretValue = page.token;
  const written = spawnSync("grep", ["-rlE", `${secretValue}|${key}`, path.join(tmp, "log"), path.join(tmp, "home")], { encoding: "utf8" }).stdout;
  assert.equal(written, "", "憑證不寫檔");
  assert.doesNotMatch(spawnSync("ps", ["-axo", "command="], { encoding: "utf8" }).stdout, new RegExp(`${secretValue}|${key}`), "也不出現在行程的指令列");

  cli(a.dir, addArgs({ undo: "hard", question: "第二件必問？" }));
  await until(() => page.cell("alpha")?.items.length === 2);
  assert.equal(opened().length, 1, "開著時不再開分頁");
  assert.equal(page.cell("alpha").items[0].tier, "must", "同一個 session 裡必問排前面");

  const [must, day] = page.cell("alpha").items;
  assert.equal((await page.post("send", { key: page.cell("alpha").key })).status, 409, "還有件沒審不能送");
  assert.equal((await page.post("act", { a: "pass", id: day.id, seen: "舊的" })).status, 409, "內容剛被改過要重看");
  assert.equal((await page.post("act", { a: "pass", id: day.id, seen: day.stamp })).status, 200);
  assert.equal((await page.post("act", { a: "edit", id: must.id, seen: must.stamp, to: "先不刪" })).status, 200);
  await until(() => page.cell("alpha").items.every((x) => x.status !== "pending"));
  const panel = JSON.parse(cli(a.dir, ["data"]).stdout);
  assert.deepEqual([...panel.fresh, ...panel.past].map((x) => [x.n, x.status, x.edit]), [[1, "passed", null], [2, "edited", "先不刪"]], "面板看到同一份狀態");
  await page.post("act", { a: "undo", id: day.id, seen: day.stamp });
  await until(() => page.cell("alpha").items.some((x) => x.status === "pending"));
  cli(a.dir, ["pass", "--n", "1"]);
  await until(() => page.cell("alpha").items.every((x) => x.status !== "pending"), 5000);
  const events = fs.readFileSync(review.reviewFile(a.wt.repo, a.wt.branch), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(events.filter((l) => ["pass", "edit"].includes(l.event)).map((l) => l.by), ["page", "page", "panel"]);

  assert.equal((await page.post("send", { key: page.cell("alpha").key })).status, 200);
  await until(() => page.cell("alpha")?.sent, 20_000);
  assert.deepEqual([page.cell("alpha").passed, page.cell("alpha").edited], [1, 1]);
  assert.equal(review.stateOf(a.wt).open.length, 0);
  const [out] = readOutbox().filter((x) => x.path === a.wt.path);
  assert.match(out.message, /審核完成：1 件通過、1 件調整[\s\S]*2\. 第二件必問？：調整為 先不刪/);
  assert.equal(page.state.cells.at(-1).id, "alpha", "送出的排到後面");

  const again = cli(b.dir, ["page"]);
  assert.match(again.stdout, /^每日審核頁已經開著：http:\/\/127\.0\.0\.1:\d+\/（待審 1 件）/);
  assert.doesNotMatch(again.stdout, /key|#/, "印出的網址不帶憑證");
  await wait(1500);
  assert.equal(opened().length, 1, "說「開審核頁」也不再多開分頁");
  page.close();
  await until(() => !open.runningPage().open);
  assert.match(cli(b.dir, ["page"]).stdout, /^已打開每日審核頁：/);
  await until(() => opened().length === 2);
  (await browse(opened()[1], page.token)).close();
});

test("打字問：先看備好的資料、邊寫邊送；查不到才翻程式碼；等回答時可以審別件；答完寫一行 ask", async () => {
  clear();
  const { dir, wt } = repo("feat/asking");
  fs.mkdirSync(path.join(dir, ".goals"));
  fs.writeFileSync(path.join(dir, ".goals", "asking.md"), "**目標**：匯出的檔名帶上日期。\n規則寫在這裡\n");
  fs.mkdirSync(path.join(tmp, "projects", "-a"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "projects", "-a", "s1.jsonl"), `${JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "我查過，舊檔會被蓋掉。" }] } })}\n`);
  item(wt);
  item(wt, { question: "另一件？" });
  const count = opened().length;
  await openTab(count);
  const page = await browse(opened().at(-1));
  const [x, y] = page.cell("asking").items;
  await page.post("ask", { id: x.id, q: "舊的檔會不見嗎？" });
  assert.equal((await page.post("act", { a: "pass", id: y.id, seen: y.stamp })).status, 200, "等回答時審別件");
  const done = await until(() => page.cell("asking")?.items.find((i) => i.id === x.id)?.asks.find((a) => a.done));
  assert.deepEqual([done.q, done.a, done.src], ["舊的檔會不見嗎？", "會，舊的檔還在。", "spec.md 第 3 行"]);
  const parts = page.events.filter(([e]) => e === "answer").map(([, d]) => d.a);
  assert.ok(parts.includes("會，"), "還沒寫完就先顯示");
  const prompt = fs.readFileSync(path.join(tmp, "prompts"), "utf8");
  for (const k of ["規則寫在這裡", "我查過，舊檔會被蓋掉。", "題目：檔名要帶日期嗎？", "舊的檔會不見嗎？"]) assert.ok(prompt.includes(k), k);
  assert.equal(review.stateOf(wt).items[0].asks[0].q, "舊的檔會不見嗎？");

  page.events.length = 0;
  await page.post("ask", { id: x.id, q: "規格沒寫的事？" });
  await until(() => page.cell("asking")?.items.find((i) => i.id === x.id)?.asks.filter((a) => a.done).length === 2);
  const states = page.events.filter(([e]) => e === "answer").map(([, d]) => d);
  assert.ok(states.some((d) => d.state === "code"));
  assert.ok(!states.some((d) => d.a.includes("【")), "內部記號不顯示");
  page.close();
});

test("頁面上的字：每個按鈕與狀態照定稿，沒有「全部通過」；順序是題目、為什麼要決定、目前打算、不這樣做的話", () => {
  const js = fs.readFileSync(path.join(root, "skills/worktree-console/review-page/app.js"), "utf8");
  for (const k of ["看不懂", "調整為", "存下調整", "復原", "收掉", "換個說法", "常見追問", "還是不懂", "送出問題", "正在看規格…", "規格裡沒寫，正在翻程式碼", "說明還在準備", "已送出", "沒有票", "示意圖："]) assert.ok(js.includes(k), k);
  assert.doesNotMatch(js, /全部通過/);
  const order = ["<h3>${E(x.question)}", "為什麼要決定</dt>", '"目前打算"', '"不這樣做的話"'].map((k) => js.indexOf(k));
  assert.ok(order.every((i) => i > 0));
  assert.ok(order[1] < order[2] && order[2] < order[3]);
  assert.match(fs.readFileSync(path.join(scripts, "review-page.mjs"), "utf8"), /default-src 'none'; script-src 'self'; style-src 'self'; img-src blob:; connect-src 'self'/);
});

test("頁面資料：同一個 worktree 兩個 session 分兩格；代回件帶原文；舊紀錄寫明沒有說明；資料夾不在的不列", () => {
  clear();
  const { dir, wt } = repo("feat/SARA-7788-two");
  const gone = repo("feat/gone");
  item(gone.wt);
  fs.rmSync(gone.dir, { recursive: true });
  item(wt);
  item(wt, { session: "s2", question: "第二個 session 的？" });
  review.addItem(wt, { question: "代回的？", plan: "x", basis: { kind: "none", note: "" }, impact: "x", by: "advisor", stop: "x", session: "s2", raw: "當時這樣問的" });
  review.append(wt, { event: "add", n: 9, question: "舊的？", plan: "x", basis: { kind: "none" }, impact: "x", by: "child", stop: "x", session: "s2" });
  item(wt, { type: "test", question: "只列清單的？" });
  const { cells } = reviewCells();
  assert.equal(cells.length, 2);
  assert.equal(new Set(cells.map((c) => c.id)).size, 2);
  const two = cells.find((c) => c.items.length === 3);
  const by = (q) => two.items.find((x) => x.question === q);
  assert.equal(by("代回的？").raw, "當時這樣問的");
  assert.equal(by("舊的？").why, "這件是舊紀錄，沒有說明");
  assert.deepEqual([by("第二個 session 的？").altHead, by("第二個 session 的？").altRest], ["加流水號", "看不出時間。"]);
  assert.ok(!cells.flatMap((c) => c.items).some((x) => x.question === "只列清單的？"), "不在要按的件裡");
  const listed = cells.flatMap((c) => c.listed);
  assert.deepEqual(listed.map((x) => [x.question, x.tierWhy, x.altHead]), [["只列清單的？", "測試", "加流水號"]]);
  assert.equal(cells[0].none, false, "branch 帶票號");
  assert.equal(dir, wt.path);
});

test("最上面那句「在做什麼」取自目標檔或規格的目標句，沒有就用開工時的描述", () => {
  clear();
  const { dir, wt } = repo("feat/goal-line");
  fs.mkdirSync(path.join(tmp, "projects", "-g"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "projects", "-g", "s-first.jsonl"), `${JSON.stringify({ type: "user", origin: { kind: "human" }, message: { content: "把匯出的檔名改清楚" } })}\n`);
  item(wt, { session: "s-first" });
  assert.equal(goalSentence(wt), null);
  const [c] = reviewCells().cells;
  assert.equal(c.goal, "把匯出的檔名改清楚");
  assert.equal(c.none, true);
  const spec = path.join(dir, ".claude", "scratch", "feat-goal-line", "spec.md");
  fs.mkdirSync(path.dirname(spec), { recursive: true });
  fs.writeFileSync(spec, "---\nstatus: draft\n---\n# 規格\n\n## 要做什麼\n\n後端多回四樣資料。\n");
  assert.equal(goalSentence(wt), "後端多回四樣資料。");
  fs.rmSync(spec);
  fs.mkdirSync(path.join(dir, ".goals"));
  fs.writeFileSync(path.join(dir, ".goals", "goal-line.md"), "## 目標：goal-line\n\n**目標**：匯出的檔名帶上日期。\n");
  assert.equal(goalSentence(wt), "匯出的檔名帶上日期。");
});

const PREP = { plain: "像在信封上寫日期。", faq: [{ q: "a？", a: "b" }, { q: "c？", a: "d" }], pics: [{ caption: "有日期", blocks: [{ type: "window", title: "下載", rows: [{ left: "<img src=x onerror=alert(1)>", right: "https://evil.example/x.png", mark: "good" }] }] }, { caption: "沒日期", blocks: [{ type: "flow", steps: [{ text: "匯出" }, { text: "蓋掉", mark: "bad" }] }, { type: "html", html: "<script>" }] }] };

test("背景備好圖與說明：兩張圖、換個說法、兩題追問；圖只收文字與固定形狀；失敗時寫明、文字照樣能審；更正後重備", async () => {
  clear();
  const { wt } = repo("feat/prep");
  item(wt);
  const view = () => reviewCells().cells.find((c) => c.path === wt.path).items[0];
  assert.deepEqual([view().help, view().pics.map((p) => p.state)], ["wait", ["wait", "wait"]]);
  await prepare(wt, 1, { model: async () => `好的：${JSON.stringify(PREP)}` });
  assert.equal(view().help, "ready");
  assert.equal(view().plain, "像在信封上寫日期。");
  assert.equal(view().faq.length, 2);
  assert.deepEqual(view().pics.map((p) => [p.cap, p.blocks.length]), [["有日期", 1], ["沒日期", 1]], "不認得的形狀丟掉");
  review.append(wt, { event: "correct", n: 1, fields: { plan: "不帶日期" } });
  assert.equal(view().help, "wait");
  let calls = 0;
  await prepare(wt, 1, { model: async () => (calls++, null) });
  assert.equal(calls, 2, "失敗再試一次");
  assert.deepEqual([view().help, view().pics.map((p) => p.state)], ["none", ["none", "none"]]);
  assert.equal(cleanPrep("不是 JSON"), null);
  review.addItem(wt, { question: "代回的？", plan: "x", basis: { kind: "none", note: "" }, impact: "x", by: "advisor", stop: "x", raw: "當時的原文" });
  assert.match(prepPrompt(wt, review.stateOf(wt).items[1]), /當時的原文/);
});

test("畫面文字一律跳脫：圖裡的標籤與網址只會是字", async () => {
  const js = fs.readFileSync(path.join(root, "skills/worktree-console/review-page/app.js"), "utf8");
  const pick = js.slice(js.indexOf("const E ="), js.indexOf("const svg")) + js.slice(js.indexOf("const MARK"), js.indexOf("const side"));
  const figure = new Function(`${pick}; return figure;`)();
  const html = figure({ id: "x" }, { cap: "有日期", blocks: cleanPrep(JSON.stringify(PREP)).pics[0].blocks });
  assert.doesNotMatch(html, /<img|<script/);
  assert.match(html, /示意圖：有日期/);
});

test("真的截圖直接用：改前放「不這樣做」、改後放「目前打算」；不是圖片、檔名像秘密檔的不給", async () => {
  clear();
  const { dir, wt } = repo("feat/shots");
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(20)]);
  fs.writeFileSync(path.join(dir, "a.png"), png);
  fs.writeFileSync(path.join(dir, "fake.png"), "TOKEN=do-not-show 這不是圖片");
  fs.writeFileSync(path.join(dir, ".env"), "TOKEN=do-not-show");
  fs.symlinkSync(path.join(dir, ".env"), path.join(dir, "link.png"));
  const x = item(wt, { screens: { after: path.join(dir, "a.png"), before: path.join(dir, "fake.png"), prototype: path.join(dir, "link.png") } });
  const count = opened().length;
  await openTab(count);
  const page = await browse(opened().at(-1));
  await until(() => page.cell("shots"));
  assert.deepEqual(page.cell("shots").items[0].pics.map((p) => p.shot), ["after", "before"]);
  const get = (w) => page.get(`shot/${encodeURIComponent(x.id)}/${w}`);
  assert.equal((await get("after")).headers.get("content-type"), "image/png");
  assert.equal((await get("before")).status, 404);
  assert.equal((await get("prototype")).status, 404);
  assert.equal((await page.get(`shot/${encodeURIComponent(x.id)}/after`, {})).status, 403);
  page.close();
});

test("每天提醒：到設定的時間有待審才印一行並打開頁面，同一時段只一次，錯過的由下次啟動補", () => {
  clear();
  const at = (h, m, d = 28) => new Date(2026, 11, d, h, m).getTime();
  const slot = path.join(tmp, "home", "review-daily.json");
  fs.rmSync(slot, { force: true });
  const show = () => "http://127.0.0.1:4173/";
  assert.equal(lastSlot(at(9, 0)), at(17, 30, 27));
  assert.equal(dailyStep(at(12, 0), { show: () => assert.fail("沒待審不打開") }), null);
  const { wt } = repo("feat/daily");
  item(wt);
  item(wt, { session: "s2" });
  item(wt, { type: "test" });
  assert.equal(dailyStep(at(12, 30), { show }), null, "這個時段已經看過");
  assert.equal(dailyStep(at(17, 31), { show }).line, "今天要審 2 件（2 個 session）：http://127.0.0.1:4173/");
  assert.equal(dailyStep(at(17, 40), { show }), null, "重啟 watcher 不重複");
  assert.ok(dailyStep(at(15, 0, 30), { show }), "沒在跑時錯過的，下次啟動補");
  fs.writeFileSync(path.join(tmp, "home", "config.json"), JSON.stringify({ reviewTimes: ["09:00"] }));
  assert.ok(dailyStep(at(9, 1, 31), { show }), "時間可設定");
  fs.rmSync(path.join(tmp, "home", "config.json"));
  const watch = fs.readFileSync(path.join(scripts, "watch.mjs"), "utf8");
  assert.match(watch, /logEvent\("review-daily"/);
});

test("審完的結果不會遺失：在忙、已交棒、交棒超過一天、session 不存在都留在佇列或送到；一天送兩次兩次都到", () => {
  fs.rmSync(path.join(tmp, "log", "reviews", "outbox.json"), { force: true });
  const p = "/wt/a";
  const session = (kind) => ({ handle: "h1", status: { kind, text: "" }, agent: {} });
  const rows = (kind) => [{ path: p, label: "demo", repo: "r", sessions: [session(kind)] }];
  const sent = [];
  const opts = (id, events = []) => ({ events, idOf: () => id, send: (tag, text) => (sent.push(text), { ok: true, out: `[${tag}] 已送出` }) });
  deliverReview(rows("busy"), p, "第一次", ["s1"], opts("s1"));
  deliverReview(rows("busy"), p, "第二次", ["s1"], opts("s1"));
  deliverReview([], "/wt/none", "沒有 session 的", ["s9"], opts("s9"));
  assert.equal(readOutbox().length, 3);
  assert.deepEqual(flushOutbox(rows("busy"), opts("s1")), []);
  flushOutbox(rows("done"), opts("s1"));
  assert.deepEqual(sent, ["第一次\n\n第二次"]);
  assert.deepEqual(readOutbox().map((x) => x.message), ["沒有 session 的"], "不存在的留著");
  const handoff = (hours) => [{ event: "handoff", ok: true, oldSessionId: "s1", newSessionId: "s2", ts: new Date(Date.now() - hours * 3600_000).toISOString() }];
  for (const h of [1, 30]) {
    deliverReview(rows("done"), p, `交棒 ${h} 小時`, ["s1"], opts("s2", handoff(h)));
    assert.equal(sent.at(-1), `交棒 ${h} 小時`);
  }
  queueReview(p, "送失敗的", ["s1"]);
  flushOutbox(rows("done"), { ...opts("s1"), send: () => ({ ok: false, out: "x" }) });
  assert.ok(readOutbox().some((x) => x.message === "送失敗的"), "沒送出就留著");
  flushOutbox(rows("done"), opts("s1"));
  assert.equal(sent.at(-1), "送失敗的");
});

test("只送一個 session 的審核：同一個 worktree 另一個 session 沒審完的不受影響；全部通過也通知", () => {
  clear();
  const { wt } = repo("feat/split");
  item(wt);
  item(wt, { session: "s2" });
  review.append(wt, { event: "pass", n: 1, by: "page" });
  const { cells } = reviewCells();
  const one = cells.find((c) => c.session === "s1");
  assert.equal(finishRound(wt, { cell: cells.find((c) => c.session === "s2").key }).ok, false);
  const r = finishRound(wt, { cell: one.key });
  assert.match(r.message, /審核完成：1 件通過、0 件調整，可以繼續$/);
  assert.deepEqual(review.stateOf(wt).open.map((x) => x.n), [2]);
});

test("打字問的模型沒回答時不當成答案", async () => {
  const { wt } = repo("feat/none");
  item(wt);
  const saved = process.env.WORKTREE_CONSOLE_REVIEW_STREAM_CMD;
  process.env.WORKTREE_CONSOLE_REVIEW_STREAM_CMD = "exit 1";
  try {
    assert.equal(await streamAnswer(wt, review.stateOf(wt).items[0], "x？", () => {}), null);
  } finally {
    process.env.WORKTREE_CONSOLE_REVIEW_STREAM_CMD = saved;
  }
});

test("只列清單的件：不算待審、不提醒、不擋合併；想改就按「調整為」，送出後子 session 收到；不能按通過", async () => {
  clear();
  const a = repo("feat/listed");
  const b = repo("feat/other");
  const list = { type: "test", question: "測試放哪裡？" };
  assert.match(cli(a.dir, addArgs(list)).stdout, /只列清單/);
  item(b.wt);
  const { cells } = reviewCells();
  assert.deepEqual(cells.map((c) => [c.id, c.items.length, c.listed.length, c.due]), [["other", 1, 0, true], ["listed", 0, 1, false]], "有件要按的排前面");
  assert.equal(waitingTally().count, 1);
  assert.deepEqual(review.unreviewed(review.stateOf(a.wt)), []);

  const before = opened().length;
  await openTab(before);
  const url = opened()[before];
  const page = await browse(url);
  const cell = () => page.cell("listed");
  const [x] = cell().listed;
  assert.equal((await page.post("send", { key: cell().key })).status, 409, "沒有調整就沒有東西要送");
  assert.equal((await page.post("act", { a: "pass", id: x.id, seen: x.stamp })).status, 409);
  assert.equal((await page.post("act", { a: "edit", id: x.id, seen: x.stamp, to: "放在程式旁邊" })).status, 200);
  await until(() => cell().due);
  assert.equal(cell().listed[0].status, "edited", "留在原來的區塊");
  await page.post("act", { a: "undo", id: x.id, seen: x.stamp });
  await until(() => !cell().due);
  await page.post("act", { a: "edit", id: x.id, seen: x.stamp, to: "放在程式旁邊" });
  await until(() => cell().due);
  assert.equal(review.unreviewed(review.stateOf(a.wt)).length, 1, "調整了還沒送出時先不合併");
  assert.equal((await page.post("send", { key: cell().key })).status, 200);
  await until(() => cell()?.sent, 20_000);
  assert.deepEqual([cell().passed, cell().edited, cell().listed.length], [0, 1, 0]);
  assert.match(readOutbox().find((o) => o.path === a.wt.path).message, /0 件通過、1 件調整[\s\S]*測試放哪裡？：調整為 放在程式旁邊/);
  assert.deepEqual(review.unreviewed(review.stateOf(a.wt)), []);

  review.correctItem(a.wt, 1, { plan: "放在程式旁邊" });
  await until(() => cell().listed.length === 1, 5000);
  assert.equal(cell().listed[0].plan, "放在程式旁邊", "照調整改完後再列出來");
  assert.equal(cell().sent, true, "還是已送出，不會變成待審");
  page.close();
});

test("只列清單的件也在背景備好圖與說明；子 session 作廢的不列", async () => {
  clear();
  const { wt } = repo("feat/listed-prep");
  item(wt, { type: "test" });
  assert.ok(await prepare(wt, 1, { model: async () => JSON.stringify(PREP) }));
  assert.equal(reviewCells().cells[0].listed[0].help, "ready");
  assert.equal(reviewCells().cells[0].listed[0].pics.length, 2);
  review.voidItem(wt, 1, "不用了");
  assert.equal(reviewCells().cells.length, 0);
});
