// Asks ten questions about one item with the real model, one at a time, and prints how long each took to show its first word.
// Usage: node review-ask-timing.mjs <worktree> <item number> [file with one question per line]
import fs from "node:fs";
import { streamAnswer } from "../../skills/worktree-console/scripts/review-ask.mjs";
import { stateOf, worktreeOf } from "../../skills/worktree-console/scripts/review.mjs";

const QUESTIONS = process.argv[4] ? fs.readFileSync(process.argv[4], "utf8").split("\n").filter(Boolean) : [
  "這會影響到誰？",
  "什麼時候會遇到這個情況？",
  "照這樣做，我會看到什麼不一樣？",
  "不這樣做會怎樣？",
  "能舉一個例子嗎？",
  "之後反悔改得回來嗎？",
  "日期是用哪裡的時間？",
  "檔名完整會長什麼樣子？",
  "客戶需要多做什麼嗎？",
  "這件事規格裡有寫嗎？",
];
const wt = worktreeOf(process.argv[2]);
const x = stateOf(wt).items.find((i) => i.n === Number(process.argv[3]));
let quick = 0;
for (const [i, q] of QUESTIONS.entries()) {
  const t0 = Date.now();
  let first = null;
  let code = false;
  const a = await streamAnswer(wt, x, q, (s, t) => {
    if (s === "code") code = true;
    if (t && first === null) first = Date.now() - t0;
  });
  if (first !== null && first <= 5000) quick++;
  console.log(`${i + 1}. ${q}　第一個字 ${first === null ? "沒有" : `${(first / 1000).toFixed(1)} 秒`}，答完 ${((Date.now() - t0) / 1000).toFixed(1)} 秒${code ? "，翻了程式碼" : ""}${a ? "" : "，沒有回答"}`);
}
console.log(`5 秒內出現第一個字：${quick}／${QUESTIONS.length}`);
