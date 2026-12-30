const E = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const svg = (d) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ic = { ok: svg('<path d="M5 12.5l4.5 4.5L19 7.5"/>'), stop: svg('<path d="M9 6v12M15 6v12"/>'), go: svg('<path d="M8 5.5l10 6.5-10 6.5z"/>') };
const $ = (q) => document.querySelector(q);

// Opened by the console the address ends in #key=<one-time key>&at=<session>; else in #<session>, or nothing.
const opened = new URLSearchParams(location.hash.slice(1));
let key = opened.get("key");

let S = null;
let cur = (key ? opened.get("at") : location.hash.slice(1)) || null;
if (key) history.replaceState(null, "", cur ? `#${cur}` : "/");
// Opened by hand: a session with nothing to review stays on screen.
let picked = !!cur;
let lost = false;
let held = false;
let composing = false;
const ui = new Map();
const fresh = new Set();
const local = (id) => ui.get(id) ?? ui.set(id, { open: new Set(), ask: "", eval: "" }).get(id);

const every = (c) => [...c.items, ...c.listed];
// Items on the list never wait.
const wait = (c) => c.items.filter((x) => x.status === "pending");
const count = (c, s) => every(c).filter((x) => x.status === s).length;
const due = (c) => !c.sent && (c.items.length > 0 || c.listed.some((x) => x.status === "edited"));
const stopped = (c) => c.items.some((x) => x.tier === "must" && x.status === "pending");
const cell = () => S.cells.find((c) => c.key === cur);
const itemOf = (id) => S.cells.flatMap(every).find((x) => x.id === id);

// --- pictures: the server sends words and shapes, never markup ---

const MARK = { good: "hl", bad: "bad" };
const cls = (m) => MARK[m] ?? "";
const block = (b) =>
  b.type === "flow"
    ? `<div class="f">${b.steps.map((s) => `<span class="${cls(s.mark)}">${E(s.text)}</span>`).join('<i aria-hidden="true"></i>')}</div>`
    : `<div class="w">${b.title ? `<div class="wt">${E(b.title)}</div>` : ""}${b.rows.map((r) => `<div class="r ${cls(r.mark)}"><span>${E(r.left)}</span><span>${E(r.right)}</span></div>`).join("")}${b.buttons.length ? `<div class="bs">${b.buttons.map((x) => `<span class="b ${cls(x.mark)}">${E(x.text)}</span>`).join("")}</div>` : ""}</div>`;

function figure(x, p) {
  if (!p) return "";
  if (p.shot) return `<figure><div class="pic"><img data-shot="shot/${encodeURIComponent(x.id)}/${p.shot}" alt="${E(p.cap)}"></div><figcaption>${E(p.cap)}</figcaption></figure>`;
  if (p.blocks) return `<figure><div class="pic" role="img" aria-label="${E(p.cap)}">${p.blocks.map(block).join("")}</div><figcaption>示意圖：${E(p.cap)}</figcaption></figure>`;
  return `<figure><div class="pic note">${p.state === "wait" ? "圖還在畫，文字可以先審" : "這張圖沒有畫出來，請看文字"}</div><figcaption></figcaption></figure>`;
}

const side = (c, label, head, text, pic) => `<section class="${c}"><h4><span>${label}</span>${E(head)}</h4>${pic}<p>${E(text)}</p></section>`;

// --- one item ---

const STATE = { spec: "正在看規格…", code: "規格裡沒寫，正在翻程式碼。可以先審別件。", failed: "這題沒有得到回答，可以再問一次。" };
const answer = (a) => `<div class="a"><p class="aq">${E(a.q)}</p><p id="a-${E(a.id)}" aria-live="polite">${E(a.a || STATE[a.state])}</p>${a.src ? `<small>出處：${E(a.src)}</small>` : ""}</div>`;
const fold = (x, k, title, body, c = "") => `<details class="${c}" data-id="${E(x.id)}" data-d="${k}" ${local(x.id).open.has(k) ? "open" : ""}><summary>${E(title)}</summary>${body}</details>`;

function help(x) {
  const ready =
    x.help === "ready"
      ? `<dt>換個說法</dt><dd>${E(x.plain)}</dd><dt>常見追問</dt><dd>${x.faq.map((f, i) => fold(x, `f${i}`, f.q, `<p>${E(f.a)}</p>`)).join("")}</dd>`
      : `<dt>換個說法</dt><dd>${x.help === "wait" ? "說明還在準備，可以先在下面直接打字問。" : "這件沒有備好的說明，可以在下面直接打字問。"}</dd>`;
  return `<div class="help"><dl class="kv">${ready}<dt><label for="t-${E(x.id)}">還是不懂</label></dt><dd>${x.asks.map(answer).join("")}<form data-id="${E(x.id)}" data-f="ask"><textarea id="t-${E(x.id)}" rows="2" placeholder="哪裡不懂，直接打">${E(local(x.id).ask)}</textarea><button>送出問題</button></form></dd></dl></div>`;
}

const button = (a, x, text, c = "", more = "") => `<button ${c ? `class="${c}"` : ""} data-a="${a}" data-id="${E(x.id)}" ${more}>${text}</button>`;

function item(x, no, all) {
  if (x.status !== "pending") {
    const how = x.status === "edited" ? `調整為：${E(x.edit)}` : `${ic.ok}${x.status === "dismissed" ? " 已收掉" : " 通過"}`;
    return `<div class="did"><div><b class="${x.status === "edited" ? "go" : "fin"}">${how}</b><p>${E(x.question)}</p></div>${button("undo", x, "復原", "text")}</div>`;
  }
  const listed = x.tier === "list";
  const kind = x.voided ? "已作廢" : listed ? `只列清單：${E(x.tierWhy)}` : x.tier === "must" ? `必問：${E(x.tierWhy)}` : x.fromConsole ? "每天看，中控台代你回的" : "每天看";
  const head = `<h3>${E(x.question)}</h3><p class="no"><span>第 ${no} 件，共 ${all} 件</span><span class="${x.tier === "must" && !x.voided ? "stop" : ""}">${kind}</span></p>`;
  if (x.voided) return `<article class="q">${head}<p class="v">子 session 把這件作廢了，原因是「${E(x.voided)}」。按「收掉」就結案。</p><div class="acts">${button("gone", x, "收掉")}</div></article>`;
  const u = local(x.id);
  const alt = x.altHead || x.pics.length;
  const altHead = x.altHead || (x.help === "wait" ? "還在準備" : "沒有寫");
  const acts = u.edit
    ? `<form data-id="${E(x.id)}" data-f="eval" class="ed"><label for="e-${E(x.id)}">調整為</label><textarea id="e-${E(x.id)}" rows="3">${E(u.eval)}</textarea><div class="acts"><button class="main">存下調整</button>${button("close", x, "取消", "", 'type="button"')}</div></form>`
    : `<div class="acts">${listed ? "" : button("pass", x, "通過", "main", `aria-label="通過：${E(x.plan)}"`)}${button("edit", x, "調整為")}${button("help", x, u.help ? "收起說明" : "看不懂", "", `aria-expanded="${!!u.help}"`)}</div>`;
  const more = `<dl class="kv"><dt>影響範圍</dt><dd>${E(x.impact)}</dd><dt>依據</dt><dd>${E(x.basis)}</dd>${x.raw ? `<dt>當時的原文</dt><dd class="raw">${E(x.raw)}</dd>` : ""}</dl>`;
  return `<article class="q">${head}
 <dl class="kv"><dt>為什麼要決定</dt><dd>${E(x.why || "說明還在準備。")}</dd></dl>
 <div class="pick ${alt ? "" : "one"}">${side("plan", "目前打算", x.plan, x.then, figure(x, x.pics[0]))}${alt ? side("alt", "不這樣做的話", altHead, x.altRest, figure(x, x.pics[1])) : ""}</div>
 ${acts}${u.help ? help(x) : ""}
 ${fold(x, "more", `影響範圍與依據${x.raw ? "、當時的原文" : ""}`, more, "more")}</article>`;
}

const list = (c) => (c.listed.length ? fold({ id: c.key }, "list", `只列清單（${c.listed.length} 件）`, `<p class="hint">已經照做，不用按。想改哪一件，按那件的「調整為」再送出。</p>${c.listed.map((x, i) => item(x, i + 1, c.listed.length)).join("")}`, "list") : "");

// --- the page ---

function drawSide() {
  const cells = S.cells;
  const all = cells.flatMap(wait);
  $("header").innerHTML = `<h1>每日審核</h1><p>待審 ${all.length} 件，分在 ${cells.filter((c) => wait(c).length).length} 個 session</p>${S.broken ? `<p class="warn">有 ${S.broken} 個審核紀錄檔讀不出來，那裡的件沒有列在這頁</p>` : ""}${lost ? '<p class="warn">和中控台斷線了，按了不會存下。請在中控台說「開審核頁」</p>' : ""}`;
  document.title = all.length ? `(${all.length}) 每日審核` : "每日審核";
  const list = cells
    .map((c) => {
      const n = wait(c).length;
      const st = c.sent ? `${ic.ok} 已送出` : c.sending ? `${ic.go} 正在送出` : !due(c) ? "只列清單，不用審" : stopped(c) ? `${ic.stop} 停著等你審` : n ? `${ic.go} 照做中，合併前要審完` : `${ic.ok} 審完了，還沒送出`;
      return `<li><button data-a="open" data-id="${E(c.key)}" aria-current="${c.key === cur}"><span class="id"><span>${E(c.id)}</span><span>${n ? `${n} 件待審` : due(c) || c.sent ? "" : `${c.listed.length} 件`}</span></span><span class="ti">${E(c.title)}</span><span class="st ${c.sent ? "fin" : stopped(c) ? "stop" : ""}">${st}</span><span class="where">${E(c.repo)}　${E(c.name)}${c.none ? "，沒有票" : ""}</span>${fresh.has(c.key) ? '<span class="new">你問的有回答了</span>' : ""}</button></li>`;
    })
    .join("");
  const nav = $("nav");
  const focused = nav.contains(document.activeElement) ? document.activeElement.dataset.id : null;
  nav.innerHTML = `<ul>${list}</ul>`;
  if (focused) nav.querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus();
}

const shots = new Map();

// An <img> cannot send the token: the last copy shows at once, a fresh one replaces it.
function loadShots() {
  for (const img of document.querySelectorAll("img[data-shot]")) {
    const from = img.dataset.shot;
    if (shots.has(from)) img.src = shots.get(from);
    call(from)
      .then(async (r) => {
        const next = r.ok ? URL.createObjectURL(await r.blob()) : "data:,";
        URL.revokeObjectURL(shots.get(from));
        shots.set(from, next);
        for (const i of document.querySelectorAll("img[data-shot]")) if (i.dataset.shot === from) i.src = next;
      })
      .catch(() => {});
  }
}

function drawMain() {
  held = false;
  paintMain();
  loadShots();
}

function paintMain() {
  const M = $("main");
  const c = cell();
  if (!c) {
    M.innerHTML = `<div class="empty"><h2>都審完了</h2><p>可以關掉這一頁。下次提醒是 ${E(S.next)}。</p>${S.cells.some((x) => x.listed.length) ? "<p>左邊還能看各個 session 只列清單的件。</p>" : ""}</div>`;
    return;
  }
  const sum = `${count(c, "passed")} 件通過、${count(c, "edited")} 件調整`;
  const top = `<div class="top"><h2>${E(c.id)}　${E(c.title)}</h2><p>${E(c.goal || "找不到這個工作的目標檔，也沒有開工時的描述。")}</p><p class="meta">${E(c.repo)}　session：${E(c.name)}　${E(c.step)}${c.none ? "　沒有票" : ""}</p>${stopped(c) ? `<p class="stop">${ic.stop} 這個 session 停著，審完 ${wait(c).filter((x) => x.tier === "must").length} 件必問才能繼續改檔</p>` : ""}</div>`;
  if (c.sent) {
    M.innerHTML = `${top}<div class="send"><p>已送出：${c.passed} 件通過、${c.edited} 件調整${c.queued ? "。它現在正在工作，停下時會收到" : ""}</p></div>${list(c)}`;
    return;
  }
  if (!due(c)) {
    M.innerHTML = `${top}${list(c)}`;
    return;
  }
  const left = wait(c).length;
  M.innerHTML = `${top}${c.items.map((x, i) => item(x, i + 1, c.items.length)).join("")}${list(c)}<div class="send"><button class="main" data-a="send" data-id="${E(c.key)}" ${left || c.sending ? "disabled" : ""}>送出 ${E(c.id)} 的審核</button><p>${left ? `還有 ${left} 件沒審` : c.sending ? "正在送出…" : sum}</p></div>`;
}

const typing = () => composing || !!document.activeElement?.matches?.("main textarea");

function draw({ mine = false } = {}) {
  if (!S) return;
  if (!cell() || (!picked && !due(cell()))) cur = S.cells.find(due)?.key ?? null;
  drawSide();
  // Words being typed are never redrawn under the person: the rest catches up once the field is left.
  if (!mine && typing()) held = true;
  else drawMain();
}

let noticeTimer;
function notice(text) {
  $("#notice").textContent = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => ($("#notice").textContent = ""), 8000);
}

// Kept for this address alone, port included; a cookie would go to every other server on 127.0.0.1.
const TOKEN = "wtc-review-token";
const call = (what, init = {}) => fetch(what, { ...init, headers: { ...init.headers, "x-review-token": localStorage.getItem(TOKEN) ?? "" } });

async function post(what, body) {
  try {
    const r = await call(what, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (r.ok) return true;
    notice((await r.json().catch(() => null))?.error ?? "沒有存下來，請在中控台說「開審核頁」重開這一頁");
  } catch {
    notice("沒有存下來：和中控台斷線了，請在中控台說「開審核頁」");
  }
  return false;
}

async function settle(a, id, to) {
  const x = itemOf(id);
  if (!x) return;
  const was = x.status;
  if (!(await post("act", { a, id, seen: x.stamp, to }))) return;
  const now = itemOf(id);
  if (now && now.status === was) now.status = { pass: "passed", gone: "dismissed", edit: "edited", undo: "pending" }[a];
  if (now && a === "edit") now.edit = to;
  Object.assign(local(id), { edit: false, help: false }, a === "edit" ? { eval: "" } : {});
  draw({ mine: true });
}

const doing = {
  open(key) {
    cur = key;
    picked = true;
    fresh.delete(key);
    history.replaceState(null, "", `#${key}`);
    draw({ mine: true });
    $("main").scrollTop = 0;
    if (innerWidth <= 820) $("main").scrollIntoView();
  },
  pass: (id) => settle("pass", id),
  gone: (id) => settle("gone", id),
  undo: (id) => settle("undo", id),
  edit(id) {
    local(id).edit = true;
    draw({ mine: true });
    document.getElementById(`e-${id}`)?.focus();
  },
  close(id) {
    local(id).edit = false;
    draw({ mine: true });
  },
  help(id) {
    local(id).help = !local(id).help;
    draw({ mine: true });
    $(`[data-a=help][data-id="${CSS.escape(id)}"]`)?.focus();
  },
  async send(key) {
    const c = S.cells.find((x) => x.key === key);
    c.sending = true;
    draw({ mine: true });
    if (!(await post("send", { key }))) c.sending = false;
  },
};

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-a]");
  if (b && !b.disabled) doing[b.dataset.a](b.dataset.id);
});
document.addEventListener("input", (e) => {
  const f = e.target.form;
  if (f?.dataset.id) local(f.dataset.id)[f.dataset.f] = e.target.value;
});
document.addEventListener("compositionstart", () => (composing = true));
document.addEventListener("compositionend", () => (composing = false));
document.addEventListener("focusout", () => setTimeout(() => held && !typing() && drawMain(), 150));
document.addEventListener(
  "toggle",
  (e) => {
    const { id, d } = e.target.dataset ?? {};
    if (d) local(id).open[e.target.open ? "add" : "delete"](d);
  },
  true,
);
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const { id, f } = e.target.dataset;
  const v = e.target.querySelector("textarea").value.trim();
  if (!v) return;
  if (f === "eval") return settle("edit", id, v);
  if (!(await post("ask", { id, q: v }))) return;
  local(id).ask = "";
  draw({ mine: true });
});

let was = null;
let version = null;
const typed = () => typing() || [...ui.values()].some((u) => u.ask || u.eval);
const on = {
  state(s) {
    // The server was updated under a page that stays open for days.
    if (version && version !== s.version && !typed()) return location.reload();
    version ??= s.version;
    lost = false;
    S = s;
    const c = cell();
    // The session just sent: on to the next one that waits.
    if (c?.sent && was === cur) {
      cur = S.cells.find(due)?.key ?? null;
      picked = false;
      $("main").scrollTop = 0;
    }
    was = c && !c.sent ? c.key : null;
    draw();
  },
  answer(a) {
    const x = S && itemOf(a.item);
    const mine = x?.asks.find((y) => y.id === a.id);
    if (mine) Object.assign(mine, { a: a.a, state: a.state });
    const p = document.getElementById(`a-${a.id}`);
    if (p) p.textContent = a.a || STATE[a.state];
  },
  answered({ item }) {
    const c = S.cells.find((x) => every(x).some((y) => y.id === item));
    if (c && c.key !== cur) {
      fresh.add(c.key);
      drawSide();
    }
  },
  notice: ({ text }) => notice(text),
};

// Reads the event stream to its end; false when this browser is not let in.
async function listen() {
  if (key) {
    const r = await call("pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }) });
    key = null;
    const { token } = r.ok ? await r.json() : {};
    if (token) localStorage.setItem(TOKEN, token);
  }
  const r = await call("events");
  if (r.status === 403) return false;
  if (!r.ok) return true;
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return true;
    const parts = (rest + value).split("\n\n");
    rest = parts.pop();
    for (const p of parts) {
      const m = p.match(/^event: (\w+)\ndata: (.*)$/);
      if (m) on[m[1]]?.(JSON.parse(m[2]));
    }
  }
}

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

function locked() {
  S = null;
  $("header").innerHTML = "<h1>每日審核</h1>";
  $("nav").innerHTML = "";
  $("main").innerHTML = '<div class="empty"><h2>這個瀏覽器還沒認證</h2><p>請在中控台說「開審核頁」。認證一次之後，直接打開這個網址就能審。</p></div>';
}

// Another tab of this browser was let in: this one is too.
const letIn = () => new Promise((r) => addEventListener("storage", r, { once: true }));

async function run() {
  for (;;) {
    const open = await listen().catch(() => true);
    if (!open) {
      locked();
      await letIn();
      continue;
    }
    lost = true;
    if (S) drawSide();
    await pause(1000);
  }
}

addEventListener("hashchange", () => location.hash.startsWith("#key=") && location.reload());
run();
