// The four-layer recap scripts/summary.mjs writes, read the same way by the reports, the child tab's band and the console's popovers.
export const LAYER_LABELS = { doing: "在做什麼", stuck: "卡在哪", done: "做了什麼", decide: "要你決定", next: "下一步" };
export const DECIDE_MARK = "▶ ";
export const DIGEST_RULE = "摘要";
const ORDER = ["doing", "stuck", "done", "decide", "next"];
const LAYER_MAX_LINES = 2;
// Recaps written before the labels changed: 前提, 問題, 解法, 建議.
const OLD = { 前提: "doing", 問題: "stuck", 解法: "done" };
const NEW = Object.fromEntries(Object.entries(LAYER_LABELS).map(([k, v]) => [v, k]));
const LINE = /^(在做什麼|卡在哪|做了什麼|要你決定|下一步|前提|問題|解法|建議)\s*[：:]\s*(.*)$/;
const NOTHING = /^(無|沒有|none|n\/a|—|-)?[。.]?$/i;

const clean = (line) => line.replace(/^\s*(?:[-*•]\s+)?(?:\*\*)?(?:▶\s*)?/, "").replace(/\*\*/g, "").trim();

function joinAdvice(line, advice) {
  if (!line) return `建議：${advice}`;
  return /[？?。！!，,：:]$/.test(line) ? `${line}建議：${advice}` : `${line}，建議：${advice}`;
}

// The recap's layers in order, each { key, label, lines } with at most two lines; null when no line carries a label.
export function digestLayers(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const layers = new Map();
  let last = null;
  const add = (key, line) => {
    if (!layers.has(key)) layers.set(key, []);
    if (line) layers.get(key).push(line);
    last = key;
  };
  for (const raw of text.split(/\r?\n/)) {
    const line = clean(raw);
    if (!line) continue;
    const m = LINE.exec(line);
    if (!m) {
      if (last) layers.get(last).push(line);
      continue;
    }
    const [, label, rest] = m;
    const body = rest.trim();
    if (label === "建議") {
      const decide = /^要你決定\s*[：:]\s*(.*)$/.exec(body);
      if (decide) add("decide", decide[1].trim());
      else {
        const key = layers.has("next") && !layers.has("decide") ? "next" : "decide";
        const lines = layers.get(key) ?? [];
        layers.set(key, lines.length ? [joinAdvice(lines[0], body), ...lines.slice(1)] : [joinAdvice("", body)]);
        last = key;
      }
      continue;
    }
    const key = NEW[label] ?? OLD[label];
    if (key === "stuck" && NOTHING.test(body)) {
      last = null;
      continue;
    }
    add(key, body);
  }
  const out = ORDER.filter((k) => layers.get(k)?.length).map((key) => ({ key, label: LAYER_LABELS[key], lines: layers.get(key).slice(0, LAYER_MAX_LINES) }));
  return out.length ? out : null;
}

// U+3000 is two columns and Markdown keeps it, so the labels line up as a column in /focus-show.
const WIDE_SPACE = "　";
const LABEL_COLS = 12;
const cols = (s) => [...s].reduce((n, c) => n + (/[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦　]/.test(c) ? 2 : 1), 0);
const pad = (label) => WIDE_SPACE.repeat(Math.max(1, Math.round((LABEL_COLS - cols(label)) / 2)));

// The recap as Markdown under a report: a 摘要 rule, one bold label per layer, a blank line before ▶ 要你決定.
export function digestMarkdown(layers) {
  if (!layers?.length) return [];
  const out = ["", `── ${DIGEST_RULE} ──`, ""];
  for (const layer of layers) {
    const label = layer.key === "decide" ? `${DECIDE_MARK}${layer.label}` : layer.label;
    if (layer.key === "decide" && out.at(-1) !== "") out.push("");
    layer.lines.forEach((line, i) => {
      const head = i === 0 ? `**${label}**${pad(label)}` : WIDE_SPACE.repeat(LABEL_COLS / 2);
      out.push(`${head}${line}`);
    });
  }
  return out.map((l, i, all) => (l && all[i + 1] ? `${l}  ` : l));
}

// A question as the console prints it in its turn: `問題` and `建議` only, every line lifted word for word from the source.
export const ASK_LABEL = "`問題`";
export const ADVICE_LABEL = "`建議`";
export const NO_ADVICE = "子 session 沒給建議";
const SETTLED = "已決定";
const WHOLE = "整張單";
const HEAD = /^(?:第\s*(\d+)\s*題|待決定\s*(\d+))\s*(?:（[^）]*）)?\s*[：:]\s*(.*)$/;
// `a.`, `a)`, `a：`, `a（建議）`, or a list item's `a` right before Chinese text.
const OPTION = /^(?:[-*+]\s+)?([a-hA-H])(?:\s*(（建議）)\s*[.)、．：:]?|\s*[.)、．：:]|\s+(?=[^\x00-\x7F]))\s*\S/;
const ADVICE = /^(?:[-*+]\s+)?建議\s*(?:[：:]\s*)?(?:選\s*)?([a-hA-H])(?![a-zA-Z])\s*[，,。、：:]?\s*(.*)$/;
const RULER = /^(?:[─━—-]\s*){3,}$/;
// Bold marks go, but not inside `code`, where ** is part of the text.
const unbold = (text) => String(text ?? "").split(/(`[^`\n]*`)/).map((p, i) => (i % 2 ? p : p.replace(/\*\*/g, ""))).join("");
const plainOf = (line) => unbold(line).trim();

// Lines outside fenced code and quote boxes, bold marks dropped.
function sourceLines(text) {
  const out = [];
  let fenced = false;
  for (const line of String(text ?? "").replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    else if (!fenced && !/^\s*>/.test(line)) out.push(line);
  }
  return out;
}

// A quote box or fenced code in the reply: a draft, a log or a diff the question may hinge on, which the two sections would drop.
export function hasQuotedContent(text) {
  return /^\s*(>|```|~~~)/m.test(String(text ?? ""));
}

// How many 「第 N 題」 and 「待決定 N」 headings the source has.
export function headingCount(text) {
  return sourceLines(text).filter((l) => HEAD.test(plainOf(l))).length;
}

// One topic's lines from its heading to the next: background, options (with their indented lines) and the 建議 line.
function topicOf(label, question, part) {
  const topic = { label, question, background: [], options: [], pick: null, reason: "" };
  for (const raw of part) {
    const line = plainOf(raw);
    if (!line || RULER.test(line)) continue;
    const advice = line.match(ADVICE);
    if (advice) {
      topic.pick ??= advice[1].toLowerCase();
      topic.reason ||= advice[2].trim();
      continue;
    }
    const option = line.match(OPTION);
    if (option) {
      topic.options.push({ code: option[1].toLowerCase(), lines: [line.replace(/^[-*+]\s+/, "")] });
      if (option[2]) topic.marked ??= option[1].toLowerCase();
      continue;
    }
    if (topic.options.length && /^\s/.test(raw)) topic.options.at(-1).lines.push(line);
    else if (!topic.options.length && !topic.pick) topic.background.push(line);
  }
  topic.pick ??= topic.marked ?? null;
  return topic;
}

// A question whose title line names 批改單 is 需求訪談's batch sheet.
export const namesSheet = (title) => String(title ?? "").includes("批改單");

// Every topic of a stop with two or more headings, or why it cannot be printed in two sections.
export function parseTopics(text) {
  const lines = sourceLines(text);
  const heads = lines.flatMap((l, i) => {
    const m = plainOf(l).match(HEAD);
    return m ? [{ at: i, label: m[1] ? `第 ${m[1]} 題` : `待決定 ${m[2]}`, sheet: !!m[2], question: m[3].trim() }] : [];
  });
  if (heads.length === 0) return numberedTopics(lines, text);
  const count = heads.length;
  if (count < 2) return { count, topics: null, settled: [], why: "不到兩題" };
  const container = heads.find((h) => !h.sheet && namesSheet(h.question) && heads.some((x) => x.sheet));
  const settled = [];
  const topics = [];
  heads.forEach((h, k) => {
    let part = lines.slice(h.at + 1, heads[k + 1]?.at ?? lines.length);
    if (h === container) {
      const at = part.findIndex((l) => plainOf(l) === SETTLED);
      if (at >= 0) {
        for (const raw of part.slice(at + 1)) {
          const line = plainOf(raw);
          if (!line) continue;
          if (/^\d+[.)、]/.test(line)) settled.push(line);
          else if (/^\s/.test(raw) && settled.length && !RULER.test(line)) settled.push(`  ${line}`);
          else break;
        }
      }
      return;
    }
    const whole = part.findIndex((l) => plainOf(l).startsWith(WHOLE));
    if (whole >= 0 && h.sheet) {
      const tail = part.slice(whole);
      part = part.slice(0, whole);
      if (container) {
        const t = topicOf(WHOLE, "", tail.slice(1));
        t.background = [];
        topics.push({ ...topicOf(h.label, h.question, part), _after: t });
        return;
      }
    }
    topics.push(topicOf(h.label, h.question, part));
  });
  const flat = topics.flatMap(({ _after, ...t }) => (_after ? [t, _after] : [t]));
  const why = (() => {
    if (flat.length !== count) return `印出 ${flat.length} 題，原文 ${count} 個標題`;
    for (const t of flat) {
      if (t.label !== WHOLE && !t.question) return `${t.label} 讀不出題目`;
      if (t.options.length < 2) return `${t.label} 選項不到兩個`;
      if (!t.pick) return `${t.label} 沒有建議`;
      if (!t.options.some((o) => o.code === t.pick)) return `${t.label} 建議的 ${t.pick} 不在選項裡`;
    }
    return null;
  })();
  return { count, topics: why ? null : flat, settled, why };
}

// `1.`, `1)`, `1、`, `**1.**` or `### 1.` opening an unindented line.
const NUMBERED = /^(?:#{1,6}\s+)?(\d{1,3})(?:[.)．]\s+|、\s*)(\S.*)$/;
const ADVICE_LINE = /^(?:[-*+]\s+)?建議\s*[：:]\s*(\S.*)$/;
const SAID_COUNT = /這\s*(\d+)\s*題/g;
const indentOf = (raw) => raw.match(/^\s*/)[0].length;

// One numbered item's lines up to its 建議 line: the lines under it, and a, b options when it has them.
function numberedTopic(n, question, part) {
  const topic = { label: String(n), numbered: true, question, background: [], options: [], pick: null, advice: null };
  let optionIndent = -1;
  for (const raw of part) {
    const line = plainOf(raw);
    if (!line || RULER.test(line)) continue;
    const advice = line.match(ADVICE_LINE);
    if (advice) {
      topic.advice = advice[1].trim();
      topic.pick = line.match(ADVICE)?.[1].toLowerCase() ?? null;
      break;
    }
    const option = line.match(OPTION);
    if (option) {
      topic.options.push({ code: option[1].toLowerCase(), lines: [line.replace(/^[-*+]\s+/, "")] });
      optionIndent = indentOf(raw);
      continue;
    }
    if (topic.options.length && indentOf(raw) > optionIndent) topic.options.at(-1).lines.push(line);
    else if (!topic.options.length) topic.background.push(line);
  }
  return topic;
}

// A numbered list whose items each carry their own 建議 line; a list without any 建議 line is not questions.
function numberedTopics(lines, text) {
  const items = lines.flatMap((raw, at) => {
    const m = indentOf(raw) < 2 && plainOf(raw).match(NUMBERED);
    return m ? [{ at, n: Number(m[1]), question: m[2].trim() }] : [];
  });
  const runs = [];
  for (const it of items) {
    if (it.n === 1) runs.push([it]);
    else if (runs.at(-1)?.at(-1).n === it.n - 1) runs.at(-1).push(it);
  }
  const parsed = runs.map((run) =>
    run.map((it) => numberedTopic(it.n, it.question, lines.slice(it.at + 1, items[items.indexOf(it) + 1]?.at ?? lines.length))),
  );
  const asked = parsed.filter((run) => run.filter((t) => t.advice).length >= 2);
  if (asked.length === 0) return { count: 0, topics: null, settled: [], why: "不到兩題" };
  if (asked.length > 1) return { count: Math.max(...asked.map((r) => r.length)), topics: null, settled: [], why: "有兩份以上帶建議的編號清單" };
  const topics = asked[0];
  const count = topics.length;
  const why = (() => {
    const advised = topics.filter((t) => t.advice).length;
    if (advised !== count) return `編號清單 ${count} 項，只有 ${advised} 項有建議`;
    for (const m of String(text ?? "").matchAll(SAID_COUNT)) if (Number(m[1]) !== count) return `原文寫這 ${m[1]} 題，編號清單 ${count} 項`;
    for (const t of topics) {
      if (!t.options.length) continue;
      if (t.options.length < 2) return `第 ${t.label} 項 選項不到兩個`;
      if (!t.pick) return `第 ${t.label} 項 建議沒指到選項`;
      if (!t.options.some((o) => o.code === t.pick)) return `第 ${t.label} 項 建議的 ${t.pick} 不在選項裡`;
    }
    return null;
  })();
  return { count, topics: why ? null : topics, settled: [], why };
}

// Hard line breaks between lines, as in the recap, so Markdown keeps each on its own row.
const broken = (lines) => lines.map((l, i, all) => (l && all[i + 1] && !/^\s*$/.test(all[i + 1]) ? `${l}  ` : l));

function numberedSections(topics) {
  const ask = [ASK_LABEL];
  for (const t of topics) {
    const pad = " ".repeat(t.label.length + 2);
    if (ask.length > 1) ask.push("");
    ask.push(`${t.label}. ${t.question}`, ...t.background.map((l) => `${pad}${l}`));
    for (const o of t.options) ask.push(`${pad}- ${o.lines[0]}`, ...o.lines.slice(1).map((l) => `${pad}  ${l}`));
  }
  return broken([...ask, "", ADVICE_LABEL, ...topics.map((t) => `${t.label}：${t.advice}`)]);
}

export function topicSections(parsed) {
  if (parsed.topics[0]?.numbered) return numberedSections(parsed.topics);
  const ask = [ASK_LABEL];
  if (parsed.settled.length) ask.push(SETTLED, ...parsed.settled);
  for (const t of parsed.topics) {
    if (ask.length > 1) ask.push("");
    ask.push(t.label === WHOLE ? WHOLE : `${t.label}：${t.question}`, ...t.background);
    for (const o of t.options) ask.push(`- ${o.lines[0]}`, ...o.lines.slice(1).map((l) => `  ${l}`));
  }
  const advice = [ADVICE_LABEL, ...parsed.topics.map((t) => `${t.label} ${t.pick}${t.reason ? `：${t.reason}` : ""}`)];
  return broken([...ask, "", ...advice]);
}

// The recap writing 「建議：沒有，回覆未提供建議」 and the like instead of leaving 建議 out.
const SAID_NONE = /^[^。]{0,8}?(?:未|沒有?)(?:提供|給出?)?建議/;

// A single question from the recap's 要你決定 layer: before 建議： is the question, after it the advice.
export function decideSections(layers) {
  const decide = layers?.find((l) => l.key === "decide");
  if (!decide?.lines.length) return null;
  const ask = [];
  const advice = [];
  for (const line of decide.lines) {
    const at = line.indexOf("建議：");
    const q = (at < 0 ? line : line.slice(0, at)).replace(/[，,]\s*$/, "").trim();
    if (q) ask.push(q);
    const said = at >= 0 ? line.slice(at + 3).trim() : "";
    if (said && !SAID_NONE.test(said)) advice.push(said);
  }
  if (!ask.length) return null;
  return broken([ASK_LABEL, ...ask, "", ADVICE_LABEL, ...(advice.length ? advice : [NO_ADVICE])]);
}

const FIXED = new Set([ASK_LABEL, ADVICE_LABEL, SETTLED, WHOLE, NO_ADVICE]);
const ADVICE_HEAD = /^(?:(?:第 \d+ 題|待決定 \d+|整張單) [a-h](?:：|$)|\d{1,3}：|\d{1,3}\.\s)/;

// The printed lines not found word for word in the source once bold, list marks, line breaks and fixed labels are set aside.
export function unquoted(lines, source) {
  const plain = unbold(source);
  return lines.filter((raw) => {
    const line = unbold(raw.replace(/\s+$/, "")).trim();
    if (!line || FIXED.has(line)) return false;
    const body = line.replace(/^[-*+]\s+/, "").replace(ADVICE_HEAD, "");
    return body !== "" && !plain.includes(body);
  });
}
