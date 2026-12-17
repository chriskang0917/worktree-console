import { advisorHome, latestFor, loadAdvice } from "./advice.mjs";
import { waitingLine } from "./waiting-line.mjs";

export const OK_TITLE = "`照建議就行`";
export const SELF_TITLE = "`要你本人回`";
export const CONFIRM = "照這樣回嗎？";
export const HEAD = /^### 📌 /;

// Why one --ok/--self value cannot go into the layout, or null when it can.
export function itemProblem(value) {
  const v = String(value ?? "");
  if (/[\r\n]/.test(v)) return "要寫成一行";
  if (/^\s*[#>|`]/.test(v)) return "不能以 #、>、|、` 開頭";
  if (!/^\d+：\S/.test(v)) return "要以「<題號>：」開頭，例如「1：用 `fetchOrders`」";
  return null;
}

// The 等待 cell of the waiting line without this item's tags, so both always agree.
export function othersWaiting(line, exclude) {
  const cell = /^等待：([^｜]*)/.exec(line)?.[1] ?? "無";
  return cell === "無" ? [] : cell.split("、").filter((t) => !exclude.has(t));
}

// The advisor's line for this stop: ready, none (pending, failed, no ~/.advisor), or null for a 🔐 stop.
export function adviceLine(tag, { byPath, target, status, since }) {
  if (status?.kind === "permission") return null;
  const p = byPath && target ? latestFor(byPath, target, since) : null;
  if (p?.status !== "ready" || !p.answer) return `\`[${tag}]\` 這題沒有建議`;
  const reason = p.reason ? `，${p.reason}` : "";
  return `\`[${tag}]\` 建議：${p.answer}${reason}（前例：${p.precedentText || "無"}）`;
}

// Markdown joins adjacent lines into one paragraph, so every item is followed by a blank line.
export function layoutLines({ tag, ok = [], self = [], advice, others = [] }) {
  const items = [`### 📌 ${tag} 要你決定`];
  if (ok.length) items.push(OK_TITLE, ...ok);
  if (self.length) items.push(SELF_TITLE, ...self);
  if (advice) items.push(advice);
  items.push(CONFIRM, `\`其他還在等\`：${others.length ? others.join("、") : "無"}`, `\`下一步\`：回 ${tag} 這件`);
  return items.flatMap((item, i) => (i ? ["", item] : [item]));
}

// Everything `console.mjs layout` prints, from the sessions the waiting line reads.
export function layoutFor(rows, query, { ok, self, hits, tagOf, home = advisorHome(), line = waitingLine(rows) }) {
  const sessions = hits.filter((h) => h.session);
  const tag = sessions.length === 1 ? tagOf(sessions[0].row, sessions[0].session) : query;
  const exclude = new Set([query, ...sessions.map((h) => tagOf(h.row, h.session))]);
  const one = sessions.length === 1 ? sessions[0] : null;
  let byPath = null;
  try {
    byPath = loadAdvice(home);
  } catch {}
  const status = one?.session.status ?? null;
  const advice = adviceLine(tag, {
    byPath,
    target: one?.row.path ?? null,
    status,
    since: one ? (one.session.since ?? one.session.agent?.stateStartedAt ?? null) : null,
  });
  return layoutLines({ tag, ok, self, advice, others: othersWaiting(line, exclude) });
}
