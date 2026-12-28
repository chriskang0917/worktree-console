// What an answering model gets about one item without opening a file itself: the ticket's planning files and the end of the child's conversation.
import fs from "node:fs";
import path from "node:path";
import { scrub } from "./log.mjs";
import { secretName, specFiles } from "./review-tier.mjs";
import { talkText, ticketPlans } from "./review-cli.mjs";

const ORDER = ["spec.md", "goal.md", "plan.md", "userflow.md", "decisions.md", "assumptions.md"];
const rank = (f) => {
  const i = ORDER.indexOf(path.basename(f));
  return i < 0 ? ORDER.length : i;
};

// Numbered lines, so an answer can say where it read something; the files share the room, the most telling first.
function planText(wt, room) {
  const files = [...new Set([...specFiles(wt), ...ticketPlans(wt).files])].filter((f) => /\.(md|txt)$/i.test(f) && !secretName(f)).sort((a, b) => rank(a) - rank(b));
  const out = [];
  let left = room;
  for (const f of files) {
    if (left < 400) break;
    let text;
    try {
      text = fs.readFileSync(f, "utf8");
    } catch {
      continue;
    }
    const body = text.split("\n").map((l, i) => `${i + 1} ${l}`).join("\n").slice(0, Math.max(400, Math.floor(left * 0.6)));
    left -= body.length;
    out.push(`〈${path.basename(f)}〉\n${body}`);
  }
  return out.join("\n\n");
}

export function contextOf(wt, x, { files = 24_000, talk = 12_000 } = {}) {
  const plans = planText(wt, files);
  const said = talkText(x.session);
  return scrub([plans ? `規格與規劃檔（每行前面是行號）：\n${plans}` : "這張票沒有規格檔。", said ? `子 session 的對話（最後一段）：\n${said.slice(-talk)}` : ""].filter(Boolean).join("\n\n"));
}
