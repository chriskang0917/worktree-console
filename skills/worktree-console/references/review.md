# 實作前審核

`<base>` 是 worktree-console 的 base directory。

## 實作前審核

子 session 規劃時，非緊急題由中控台直接代回、它自己推測的決定也記下來；這些決定在進入實作前集中成一張審核單，由使用者在焦點面板一次審完（畫面與按鍵見 `references/focus-ui.md`〈審核單〉）。

- 開場規則：worktree-console 的 SessionStart hook 替每個 session 加四條規則：緊急名單 10 類一律停下問使用者；其他推測的決定用 `console.mjs review add --by child` 記下；CLAUDE.md〈停點〉五個條件都成立就直接做，不在結尾等「開工」「OK」「繼續」，「送出並合併」仍等使用者本人說；每次停下，最後一行固定寫 `等你：<要使用者做什麼>` 或 `已完成`。
- 緊急名單 10 類（一律不代回、當下上待回覆）：等待授權、session 異常、不可逆或對外動作（推 main、force push、合併、刪資料或 branch、寫 Linear／Slack、改遠端設定）、代價高的決定（方向、範圍、資料寫入、權限）、需使用者本人判定的驗收與原型確認、加進〈不做〉或拿掉先前決定、要用秘密值、要連 SSH 或 RDS、連續 3 個假設失敗、判斷不出是否緊急。一則訊息只要有一題緊急，整則算緊急。判斷由 agent-skills advisor 的背景預測做（模型＋關鍵字補網），停下滿 20 秒判不出來算緊急；沒有「第 N 題」標題的自由提問、提到 force push、推 main、SSH、RDS 的題不等判斷，一停下就上橫條。
- 代回：watcher 每一輪把判成非緊急的題先記成審核項目，再用 `console.mjs reply --only <代號>` 送出，送失敗補一行「未送出」；中控台輸入框有字時不代回。哪些題照常上橫條、批改單與 implement 的「送審」怎麼處理，見 `references/focus.md`〈只有緊急題上橫條〉〈代回〉。
- 攔截點（`hooks/review-gate.mjs` 的 PreToolUse）：這個 worktree 有待審代回、又沒有「已通過實作前審核」標記時，擋下前端 dev-flow 的 `approve`（含 `--auto`、`--user-said`）、後端的 `confirm-spec`、define-goal 的 `handoff-files.mjs`，以及 Edit、Write、MultiEdit、NotebookEdit 改 worktree 裡的檔（worktree 外、`.goals/`、dev-flow run folder、`spec.md`、`plan.md`、自動交棒說明檔放行），並印「先跑 console.mjs review sheet、停下等使用者審核」。比對的是子命令：flow 腳本後第一個詞是 `approve`／`confirm-spec` 才擋，`event start --phase approve` 不擋；`console.mjs review` 開頭的指令一律放行。前三個攔截點另外檢查 worktree：規劃產物以外有任何改動就擋下。讀不到審核紀錄或出錯時一律擋下並寫原因。
- Bash：攔截點不比對 Bash 的寫法。有待審代回且沒有已審標記時，PostToolUse 在每次 Bash 前後用 `git status` 比對 worktree；規劃產物以外多出改動就鎖住這個 session（之後的改檔工具與 Bash 一律擋下，只放行 `console.mjs review` 開頭的指令），不還原檔案，審核單「先看」那區照編號多一件「規劃階段改了這些檔」列出檔名，由使用者決定留著或還原。
- 已審標記：審完（面板 `done`，或 define-goal／前端精簡路徑回批改單）時寫入；dev-flow `reopen` 或後端 spec 改回 `status: draft` 時清掉。有標記之後新記的代回屬於實作階段，不擋流程。
- 審核單格式：第一行 `審核單：<代號>`；第二行左邊 branch（有 PR／MR 時接 ` · PR #N`）、右邊 repo；只分「先看：沒有前例」（每件四行：題目、當前方案、依據、影響範圍）與「照你過去的回答」（每件兩行：題目、當前方案＋出處）；沒有開頭說明句、沒有提醒。每欄一句白話、40 字內、不放程式碼（寫入時就檢查）。
- 什麼時候給使用者看：子 session 被攔截點擋下時照擋下訊息貼出審核單並停下；define-goal 與前端精簡路徑的批改單、前端完整路徑原型開好那次停下時，回報後面直接接上審核單（卡片同時顯示原型確認與「需審核 N 件」），使用者回批改單時中控台用 `reply` 送出的同時把審核單記成審完。子 session 因攔截點停下的那則訊息一律不代回。
- 審完之後：整張審完一律送一則訊息回原 session（有改的件附在後面）；原 session 已交棒時沿交棒事件的舊／新 session 找到現在的 session，它正在工作就先排隊、停下再送；找不到交棒鏈（超過 24 小時或 dev-flow 自己換分頁）時送給那個 worktree 目前沒封存的 session。通過的件記成 advisor 猜中、改了的記成猜錯（用 advisor 的 `verdict`）。
- draft PR／MR：watcher 偵測到這張票的 draft PR／MR 開好後，把審核單的 Markdown 版與實作階段的代回補進說明一次，和「請先看」合成一份。
- 沒有 mods 時：使用者說「<代號> 審核」就跑 `review sheet` 原樣貼出；回「<代號> 第 N 件改成 …」跑 `review edit`，「<代號> 審核通過」把其餘的件 `review pass` 後跑 `review done`，輸出逐字轉貼。
