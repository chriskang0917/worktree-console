# Changelog

## 1.34.1

- fix(console): start new branches from the freshly fetched default branch

## 1.34.0

- feat(console): the console runs in Rex tabs: kickoff, board, details, commands, answering, handoff, moving and closing work as in herdr, and Rex sessions and tabs you opened yourself are never renamed or closed
- feat(console): automatic handoff opens the next session in the same Rex session and closes the old tab last
- refactor(console): the scripts, the hooks and the focus band tell the terminal manager apart by one shared rule

## 1.33.0

- feat(console): send the console back when a status or advice rests on no recent lookup

## 1.32.0

- feat(console): keep the review page at one fixed address and list only open sessions

## 1.31.0

- feat(console): the advisor (background predictions, auto-reply records, hit rates, trial report) now ships with this plugin; its commands and output stay the same
- feat(console): the advisor is off until you turn it on with `advisor.mjs init`; records in `~/.advisor` keep being used while agent-skills is installed
- feat(console): `advisor.mjs migrate` copies the records from `~/.advisor` to `~/.worktree-console/advisor`, compares them line by line, and picks up lines older sessions add afterwards; it never runs by itself and `--dry-run` only lists
- feat(console): an auto-reply the advisor cannot write down is no longer sent; the question goes to you
- feat(console): `undo` takes out only its own line, and record files are written under a lock

## 1.30.0

- feat(console): before asking you something, the console looks up whether it asked before; `console.mjs asked-before <keywords>` lists past questions with your answers, and the Stop hook sends the console back once a turn when it asks without looking
- feat(console): keep what you type in the console, with the reply it answers, in `console-answers.jsonl`

## 1.29.0

- feat(console): show 只列清單 decisions on the review page in a folded section, laid out like the others; they are not counted, reminded or held back from merging, and can still be changed there
- feat(console): `review add` needs `--why`, `--then` and `--else` for every decision, 只列清單 included

## 1.28.0

- feat(console): sort recorded decisions into 必問, 每天看 and 只列清單 by rule, so far fewer need a keypress; only 必問 holds back edits, and unreviewed items hold back merging
- feat(console): review everything on one page (`console.mjs review page`, or say 「開審核頁」), opened at 11:30 and 17:30 when something waits and at once for 必問
- feat(console): list decisions made without asking in the draft PR/MR description, and print `review stats`
- fix(console): stop a child session from changing a review with `;`, `&&`, `cd` or an environment variable in front of the command

## 1.27.3

- fix(console): count a long first instruction stored as pasted content as started in await-start

## 1.27.2

- fix(console): omit the advice line from console.mjs layout when there is no advice

## 1.27.1

- fix(console): put a blank line between every item of console.mjs layout

## 1.27.0

- feat(console): print the one-item reply layout with console.mjs layout and check it in the Stop hook

## 1.26.3

- fix: keep the reply when a stop quotes a draft or code in /focus-show

## 1.26.2

- fix: show queued questions and numbered question lists in the console conversation

## 1.26.1

- fix: put stopped questions on the console band within 20 s and print them as question and advice

## 1.26.0

- feat: tell the console when a session is done, act on saved close and start intents, drop advisor hints

## 1.25.4

- docs(skill): trim script internals and stale notes from console prompts

## 1.25.3

- refactor(skill): move rarely used SKILL.md sections into references

## 1.25.2

- revert: roll back #58 and #59 to 1.24.2

## 1.24.2

- fix(handoff): open /goal with the CLAUDE.md stop-point rule and let child sessions push feature branches

## 1.24.1

- fix(review): let review ask read the worktree and this ticket's plans, and mark the done message as automatic

## 1.24.0

- feat: run implementation sessions on omp when Claude usage is near its limit

## 1.23.1

- fix(waiting-line): end a finished stop with 已完成 instead of 不用等你

## 1.23.0

- fix(waiting-line): catch the asks it missed: the ending line 「等你：…」/「不用等你」 a child now writes decides first, then a wider phrase list (按「…」、送出決定、審核頁＋動作、回 a／b／c …) that also looks past trailing notes
- feat(waiting-line): list questions skipped on the focus band in a fourth cell 「已跳過」, with the hours waited past a day
- feat(asks): count ⏸ stops left off the waiting line that you then replied to
- feat(qa): `console.mjs qa` lists each question and answer by 代號, keyword and a flexible time range
- fix(audit): write a session's audit line only when its states or waiting change, and report an unreadable last-state file instead of treating it as empty
- feat(herdr): remove `herdr-report`, the distill reminder and `distilled`, and the focus-show debug log
- feat(log): delete transcript copies whose session has not changed for 30 days
- fix(waiting-line): judge a kept-alive session by the question it had before the keepalive, never by its 「收到」 turn
- feat(review): number the sheet top to bottom, space its items, wrap a long 改／問 field, focus it at once, drop ** from answers, and add u to take back the last pass or edit
- fix(review): answer 問 from the worktree's plans and the child's conversation when there is no goal file, and say 查不到 instead of guessing

## 1.22.0

- feat(review): auto-reply open and plain-sentence questions, and show 💬 only when a reply asks
- feat(focus): mark auto-replied sessions as ↻ 代回中, add `waiting-line`, and let `autoShow: false` stop printing questions automatically

## 1.21.0

- feat(review): auto-reply non-urgent questions and review them in the focus pane before implementation

## 1.20.0

- feat(focus): print the original question with a four-layer digest below it and switch a card's Enter to its question

## 1.19.2

- fix(advisor): hold the countdown while you type and never count down a message with two or more questions

## 1.19.1

- fix(summary): skip the turn a keepalive or cache handoff message starts and hide a recap that is not the card's stop

## 1.19.0

- feat(asks): show how long each worktree's questions waited for you

## 1.18.2

- fix(template): record unsourced guesses as decided and finalize without a sheet when nothing is left to decide

## 1.18.1

- fix(focus): resend a /focus-show that answers without the report and write focus.json atomically

## 1.18.0

- feat(handoff): let the /goal opening skip ⚠️ human-judged criteria and list them for the user

## 1.17.0

- feat(console): report how often each worktree asks you with console.mjs asks

## 1.16.5

- fix(template): make inferred non-goals and dropped decisions need confirmation on the batch sheet

## 1.16.4

- fix(handoff): let follow-up instructions decide commit and push in the handoff /goal

## 1.16.3

- fix(handoff): wait for background workflows and subagents before handing off

## focus-show 0.4.2

- fix(focus-show): keep the quote rail off the blank lines between option groups and start lines outside the quote two columns in

## 1.16.2

- fix(focus): drop the 工作中 N · 已回覆 M counts from the console prompt hint

## focus-show 0.4.1

- fix(console): list each question's options in multi-question reports and align tables with the quote in /focus-show

## 1.16.1

- fix(console): list each question's options in multi-question reports and align tables with the quote in /focus-show

## 1.16.0

- feat(focus): right-align the repo on every card tab, drop the stage and lead popovers with their content

## 1.15.0

- feat(focus): show the repo on pending cards, dim all but the nickname, spread the tabs and drop the panel background

## focus-show 0.4.0

- feat(focus-show): draw the quote rail beside the child session's report again

## 1.14.0

- feat(focus): compact frameless cards with a spinning selection mark and in-pane popovers

## focus-show 0.3.0

- feat(focus-show): draw the report without the quote box, with questions, options and advice in theme colours

## 1.13.0

- feat(focus): make the 待決 tab readable and keep each question on one side

## 1.12.0

- feat(console): split the interview sheet into settled and open questions

## 1.11.1

- fix(console): count a Bash read of prompt.md in the transcript as an interview start

## 1.11.0

- feat(console): run the console in the Herdr app (detected by `HC_TERMINAL_ID`) with kickoff, board, details, commands, answering, manual and automatic handoff, move, misjudge and a herdr-report that counts old herdr and the Herdr app apart, plus a board pane beside the console that shows each session's status, tag, stage, wait and last activity by repo and says when the console stopped writing

## 1.10.1

- fix(focus): let only the newest focus band count down and send auto-replies, so a band left over from a plugin reload or an older console cannot send early

## 1.10.0

- feat(console): batch interview questions into one self-answered sheet

## 1.9.1

- fix(focus): keep Enter on the 待決 tab from approving and print only the report on finalize wakes

## 1.9.0

- feat(trial): remind the console when the trial ends and batch second-tier questions in a 待決 tab

## 1.8.2

- fix(stage): read dev-flow run folders under ~/.sara-dev-flow and add console.mjs stage

## 1.8.1

- fix(watch): wake the console on every finalize and catch up missed ones on restart

## 1.8.0

- feat(focus): recap each child session's stop and mark ready suggestions on cards

## 1.7.0

- feat(focus): count down before the advisor auto-replies on the band

## 1.6.2

- fix(console): skip transcript-only notices and idle compaction summaries when judging a turn over

## 1.6.1

- fix(tool-dots): draw failed calls as a red ✕ after the dots

## 1.6.0

- The focus band shows the agent-skills advisor's suggestion on a row of its own under the question: `建議產生中…` while the background prediction runs, then `建議：<答案>，<一句理由>` on the next poll, with `（原則性：<類別>）` for a principle question. No row when the prediction failed, for 🔐 or ⏸, or without `~/.advisor/`; `/focus-show` reports stay as they were.

## 1.5.3

- fix(console): confirm delivery from the transcript, close a temp worktree the watcher already removed

## tool-dots 0.1.2

- A failed, denied or interrupted call is drawn as a red `✕` instead of a red dot, after the yellow and green dots of its line, so it no longer looks raised next to green dots. `✕` is one cell wide, so `tool_call:` starts in the same column as before.

## tool-dots 0.1.1

- fix(console): one-line band question, hide keepalive, align tool_call, menu lead text

## 1.5.2

- fix(console): one-line band question, hide keepalive, align tool_call, menu lead text

## 1.5.1

- fix(console): wait for the turn to end before asking, keep tables, gate cache handoff

## focus-show 0.2.0

- feat(focus): version the focus.json format focus-show reads

## 1.5.0

- feat(focus): version the focus.json format focus-show reads

## 1.4.0

- feat(console): name every session, remote control, herdr ask, CI version bumps

## 1.3.0

- The side panel has three tabs, 待回覆 (q), 全部 (w) and 封存 (e); the 閒置 tab and its `r` key are gone, and the footer reads `qwe 切分頁`. 全部 now lists every session that is not archived, idle ones included with their 閒置 status, so a pushed session that went idle no longer drops out of every tab. What counts as 待回覆 is unchanged.
- The focus band's header carries `9: 顯示問題 · 8: 延後處理` on its right, in the theme's dim colour (only `9: 顯示問題` while the queue is empty); the row of buttons under the question is gone and its row goes to the question. On a narrow band the name is cut with `…` and both buttons stay whole on the one row. The keys 9 and 8 work as before.
- Removed the classic appearance: the panel and band have one look. The `appearance` setting is gone; a `config.json` that still has it toasts once 「appearance 已移除，一律用預設外觀」 and the panel draws as usual.
- The README is in Traditional Chinese now, with the English one in `README.en.md`; each links to the other at the top. The same goes for the task-list README.
- New `tool-dots` mod in this marketplace, a separate plugin (see `tool-dots 0.1.0`). CI runs `claude plugin test mods/tool-dots`.

## tool-dots 0.1.0

- New `tool-dots` plugin: a run of tool calls with no reply text or message of yours between them draws as one line, a dot per call (yellow running, green done, red failed) and then `tool_call: Bash ×3 · Read ×2` in the order each tool first ran, with ` - N error(s)` when any failed. Reminders riding on a tool result do not split a run. Past 24 calls a dim `+N` follows the dots; MCP tools show as `server:tool`. Folded, result blocks are hidden; ctrl+o (or `--verbose`) shows every call and its result as usual.

## task-list 0.1.1

- The README is in Traditional Chinese, with the English one in `README.en.md`; each links to the other at the top.

## task-list 0.1.0

- 新增 `task-list` plugin：建立本機任務與待辦項目，提交並驗收證據（任務內檔案、URL 或一般文字），以文字圖與時間線查看進度，並可先預覽再確認地結案、封存證據。需要 Node.js、macOS／Linux 與支援程序啟動時間的 `ps`。

## 1.2.0

- Switching tabs right after `0` opens the side panel no longer leaves the highlight on a card number; it lands on the selected card's name.
- Removed the `狀態` command: typing it now goes to the conversation like any other text, and the side panel opens only from the band's `0`. On Claude Code 2.1.295 and later a dropped prompt stays in the input box, which kept the panel from taking the keys.
- Removed the reply-habit memory: the reply list no longer has a 你通常會回 column, nothing asks to remember a habit any more, and `memory.mjs` with its replay, remember and decline commands is gone. The scripts no longer read or write `~/.worktree-console/memory.md`; an existing file is left as it is.
- `0` opens the side panel at any terminal width; it no longer waits undrawn below 144 columns.
- `config.json` is read only in the console's own tab, so another tab never toasts about it, and a file that is not valid JSON now toasts once instead of silently falling back to the defaults.
- ✨ on a queued name now counts as two columns when the band lays out its keys.
- `neutral-light`, `gruvbox` and `light` borders now reach at least 3:1 contrast against their panel backgrounds; gruvbox's selected frame uses `#fbf1c7` so it differs from its secondary text.
- Added optional `neutral-light`, `dracula`, `gruvbox`, and `light` themes through `config.json`; the classic appearance ignores the theme.
- Named themes now paint their own side-panel backgrounds, including card spacing and unused rows; neutral and classic continue to follow Claude Code. Dracula borders use `#9aa1c2` to remain visible on `#282a36`. Ink border cells and Claude Code's own frame retain the host background.
- The refined focus-band reply count uses the theme's dim text color, while its trailing rule retains the border color; neutral colors remain unchanged.
- The focus panel now defaults to a refined appearance with compact status icons, terminal-native neutral colors, responsive stage labels, and optional animation. Configure `appearance`, `theme: neutral`, and `motion` in `config.json`; choose `appearance: classic` to keep the original look and shortcuts.
- Fixed refined focus-band hidden queue counts and question-height budgeting; narrow card headers no longer reserve unused trailing spaces.
- Corrected narrow-card header regression fixtures and drawn-tree lookup so both normal and archived cards are checked for complete names and full-row width at 46 and 36 columns.
- Only the primary question alternates ◆/◇ every 900ms. Every visible authorization ◆ breathes together (1.2 seconds blocked, 0.6 seconds dim), while its label and focus-band rail retain the blocked color. Rendering updates only when the visible animation frame changes; working sessions and errors remain static.
- Refined cards show the stage as a grey tag at the right of the header from 46 columns up, and first in the bottom row below that; 未開工 is omitted. Every status has its own colour: 已回覆 gets bright cyan, 待授權 moves to bright magenta for contrast, 異常 to bright red. Hierarchy by subtraction: the focus band's session name is the one bold lead; status labels, repo rules, counts and the footer stay regular or grey, and only a leading count in a summary (`1 未核對`) lifts to the foreground. The band's name is plain text now; `9: 顯示問題` prints the question. Classic keeps its look, but switching tabs and choosing cards change in both appearances: a tab key (pressed again too) puts the selection and keyboard focus on that tab's first card, ↓ then moves one card from there, and `0` reopens the panel on 待回覆 with the band's question selected.
- 修正 refined 窄版分頁列：不足 46 欄時僅縮短未選分頁為快捷鍵與計數，所選分頁保留完整名稱與計數，底線同步對齊；維持單行以防計數覆畫首卡標頭。46 欄以上維持完整標籤；classic 沒有這條分頁底線，分頁列照舊。回歸測試直接檢查隔離 tmux 中的真實終端畫面，不再以元件樹模擬裁切。

## 1.1.0

- Focus pane cards keep only one line for the question: grey, never bold even when chosen, cut with `…` when too long, and no options. The repo / ticket line at the bottom is a darker grey.
- A pushed session that stops and waits on you stays in 待回覆 instead of dropping off the band, the pane and the board list. The stage 已 push is renamed 已推送.
- `console.mjs prune` lists merged branches and worktrees, and deletes them only with `--apply`.
- Handoff: a session is told its context usage once each time it crosses 30/50/70% (off until `context-notice.mjs enable`).

## 1.0.0

- First standalone release. worktree-console, the handoff skill, the auto-handoff, console-log and focus band hooks, and the focus-show mod moved here from agent-skills.
- The console reads a prompt file when it loads: the near-empty built-in `references/prompt.md`, or your own `~/.config/worktree-console/prompt.md`. Its `## 中控台` section holds extra console rules.
- Kickoff interview: when your prompt has a `## 需求訪談` section, every ticket starts with an interview (goal, acceptance criteria, non-goals) before any coding, then the goal goes to a fresh session. No other plugin is needed. `templates/prompt.md` is a ready-to-copy example; the README lists the format the console relies on.
- herdr: new tabs go to the workspace named after the repo (lowest number when several share the name), or a new one; `console.mjs move` moves a stopped session to another workspace and keeps its conversation and ticket.
- Branch naming rules now ship inside the plugin (`references/branch-naming.md`).
