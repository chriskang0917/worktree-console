# 實作前審核

`<base>` 是 worktree-console 的 base directory。

## 實作前審核

子 session 自己推測的決定、中控台替使用者代回的題都記成審核項目，由程式分成必問、每天看、只列清單三級（判法見 `references/review-tiers.md`）。要看的集中在每日審核頁，焦點面板的審核單也能審（按鍵見 `references/focus-ui.md`〈審核單〉），兩邊是同一份紀錄。

- 開場規則：worktree-console 的 SessionStart hook 替每個 session 加四條規則：緊急名單 10 類一律停下問使用者；其他推測的決定用 `console.mjs review add` 記下；CLAUDE.md〈停點〉五個條件都成立就直接做，不在結尾等「開工」「OK」「繼續」，「送出並合併」仍等使用者本人說；每次停下，最後一行固定寫 `等你：<要使用者做什麼>` 或 `已完成`。
- 記一件要附的事實：`--type`、`--undo easy|hard`、`--stake low|high`；`--why`（120 字內）、`--then`、`--else`。缺任一個就不寫入並印缺哪個。印 `[<代號>] 已記下第 N 件：只列清單`、`：每天審核` 或 `：要先審才能動工`。
- 緊急名單 10 類（一律不代回、當下上待回覆）：等待授權、session 異常、不可逆或對外動作（推 main、force push、合併、刪資料或 branch、寫 Linear／Slack、改遠端設定）、代價高的決定（方向、範圍、資料寫入、權限）、需使用者本人判定的驗收與原型確認、加進〈不做〉或拿掉先前決定、要用秘密值、要連 SSH 或 RDS、連續 3 個假設失敗、判斷不出是否緊急。一則訊息只要有一題緊急，整則算緊急。判斷由 advisor 的背景預測做（模型＋關鍵字補網），停下滿 20 秒判不出來算緊急；沒有「第 N 題」標題的自由提問、提到 force push、推 main、SSH、RDS 的題不等判斷，一停下就上橫條。
- 代回：watcher 每一輪把判成非緊急的題先記成每天看的審核項目（附子 session 當時的原文），再用 `console.mjs reply --only <代號>` 送出，送失敗補一行「未送出」；中控台輸入框有字時不代回。哪些題照常上橫條、批改單與 implement 的「送審」怎麼處理，見 `references/focus.md`〈只有緊急題上橫條〉〈代回〉。命令列的 `review add` 只收子 session 自己的決定，不能自稱是代回。

## 每日審核頁

- 什麼時候開：使用者說「開審核頁」就跑 `console.mjs review page`；子 session 記下必問的件時程式自己打開，停在那個 session；每天 11:30 與 17:30（設定檔 `reviewTimes` 可改，例如 `["10:00", "16:00"]`）有待審時 watcher 印 `今天要審 N 件（M 個 session）：<網址>` 並打開。沒有待審就什麼都不印；錯過的時段由下次啟動的 watcher 補。頁面已經開著時不再開新分頁，只更新原本那頁（說「開審核頁」也一樣，那時印「每日審核頁已經開著」）。
- 網址固定是 `http://127.0.0.1:4517/`，可以加書籤或釘選。被別的程式占用時不換網址：等 10 秒還不行就印打不開與原因。
- 只列仍打開的 session（看 `~/.claude/sessions/` 的登記與行程是否還在；omp 看中控台最後看到的分頁）。關掉的 session 留下的件只是不列，也不算進提醒的件數：紀錄不動、不算通過、合併照擋，session 重新打開就再出現。有人接手就算到接手的 session：自動交棒、同一個分頁 `/clear`、同一個 worktree 裡開著的另一個 session（主 checkout 不算，裡面的 session 各做各的）。這些件擋到某個開著的 session 時，也會列在它那一格。判斷不出誰開著時全部照列。
- 畫面：左邊一個 session 一格，有必問的排前面；右邊一次一個 session，最上面寫這張票在做什麼（取自目標檔或規格的目標句，沒有就用開工時的描述）。每件依序是題目、為什麼要決定、目前打算、不這樣做的話，兩種做法各配一張圖：子 session 給的截圖優先，沒有就用背景畫的示意圖。
- 每件個別按「通過」或「調整為」，沒有整批通過；「看不懂」展開事先備好的說明與兩題追問，再不懂就打字問，回答先看規格與對話，查不到才翻程式碼。作廢的件按「收掉」。
- 要按的件下面有一塊「只列清單（N 件）」，預設收合，每件版面一樣。不算進待審件數、不提醒、不擋合併，也不用按；想改就按「調整為」再送出，子 session 會收到，送出前那個 worktree 先不能合併。只有這種件的 session 排在左邊最下面，寫「只列清單，不用審」。
- 都按過就能「送出」。頁面是自己的背景程式，watcher 結束照樣能按，沒人看也不會自己關；只聽 127.0.0.1。
- 認證：中控台打開的分頁帶一次性的憑證（60 秒內有效），瀏覽器換成自己的憑證後存在這個網址的 localStorage，之後直接打開網址就能審；本機只存它的 SHA-256（審核紀錄資料夾的 `page-browsers.json`）。沒認證的瀏覽器只看到「這個瀏覽器還沒認證」。
- 開機自動啟動：使用者要求時才跑 `console.mjs review autostart on`（macOS 登入時啟動、當掉會重開），`off` 關掉、`status` 看現況。寫入 `~/Library/LaunchAgents/com.worktree-console.review-page.plist` 與設定目錄的 `start-review-page.mjs`，每次啟動用最新安裝的版本。
- 圖與說明在記下那件時由背景的 claude 備好，約半分鐘；還沒好或做不出來時頁面會寫明，文字照樣能審。

## 攔截點與送回

- 必問沒審完（或調整了還沒送出）時，`hooks/review-gate.mjs` 擋下前端 dev-flow 的 `approve`（含 `--auto`、`--user-said`）、後端的 `confirm-spec`、define-goal 的 `handoff-files.mjs`，以及 Edit、Write、MultiEdit、NotebookEdit 改 worktree 裡的檔（worktree 外、`.goals/`、dev-flow run folder、`spec.md`、`plan.md`、自動交棒說明檔放行），並印還有幾件與題目。動工之後才記的必問也擋。比對的是子命令：`event start --phase approve` 不擋。讀不到審核紀錄或出錯時一律擋下並寫原因。
- Bash 不比對寫法：必問沒審完時，每次 Bash 前後用 `git status` 比對 worktree，規劃產物以外多出改動就鎖住這個 session（之後的改檔工具與 Bash 一律擋下，只放行 `console.mjs review` 開頭的指令），不還原檔案；必問審完就解鎖。
- 合併：每天看或必問還沒審時，擋下 `gh pr merge`、`gh pr ready`、`glab mr merge`、`glab mr update --ready`、`tea pr merge`、用 `gh api`／`glab api` 合併、`--auto` 合併、直接開非 draft 的 PR／MR，以及合併類的 MCP 工具，印 `還有 N 件沒審，先不能合併`。
- 規劃階段改到規劃產物以外的檔：印一行提示，不進審核單、不擋。檔名像秘密檔時才記成必問。
- 審核狀態只有登記過的中控台、焦點面板與審核頁能改。子 session 不管用什麼寫法跑 `review pass`、`edit`、`undo`、`done`、`page` 都會被擋，自己載入本 skill 也不算中控台。
- 審完送回：每個 session 一則 `審核完成：N 件通過、M 件調整`，後面附調整的內容；全部通過也送。先寫進佇列再送：它在工作就等停下；已交棒就沿交棒事件找到現在的 session；找不到（超過 24 小時或 dev-flow 自己換分頁）就送給那個 worktree 目前沒封存的 session。通過的件記成 advisor 猜中、調整的記成猜錯（用 advisor 的 `verdict`）。
- 審過的件被子 session 改了做法，會退回待審。子 session 用 `review correct --n N --void "<原因>"` 作廢自己的件，使用者收掉才結案。
- 工作資料夾不在了：watcher 把沒審的件記成 `expired`，不算通過、不回報 advisor。
- draft PR／MR：watcher 每 10 分鐘看一次，把只列清單的件（題目、選了什麼、為什麼沒問）與審過的件（標「已審」）寫進說明的「請先看」；之後有變就改同一段。

## 審核單（文字版）

- 格式：第一行 `審核單：<代號>`；第二行左邊 branch（有 PR／MR 時接 ` · PR #N`）、右邊 repo；只分「先看：沒有前例」（每件四行：題目、當前方案、依據、影響範圍，必問多一行原因）與「照你過去的回答」（每件兩行：題目、當前方案＋出處）；沒有開頭說明句、沒有提醒。每欄一句白話、40 字內、不放程式碼（寫入時就檢查）。
- 什麼時候給使用者看：子 session 記下必問或被攔截點擋下時照擋下訊息貼出審核單並停下；define-goal 與前端精簡路徑的批改單、前端完整路徑原型開好那次停下時，回報後面直接接上審核單，使用者回批改單時只有附在那則訊息裡的件記成通過。子 session 因攔截點停下的那則訊息一律不代回。
- 沒有 mods 時：使用者說「<代號> 審核」就跑 `review sheet` 原樣貼出；回「<代號> 第 N 件改成 …」跑 `review edit`，「<代號> 審核通過」把貼出來的件逐件 `review pass` 後跑 `review done`，輸出逐字轉貼。
- 看數字：`console.mjs review stats --days 14` 印每週要按幾件、按的裡面改了幾成、事後返工幾次、3 秒內連按通過的比例。
