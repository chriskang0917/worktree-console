# 腳本一覽與代號規則

`<base>` 是 worktree-console 的 base directory。

## 腳本一覽（除 `answer`、`send`、`close`、`prune`、`handoff`、`ask`、`ask-tab`、`rename`、`review done` 外不動 Orca 與 git；封存、專注模式與問問題的子指令見各自段落）

| 指令 | 用途 |
| --- | --- |
| `console.mjs board --repo R [--aligning "[<repo>/]<票號>=<票名>"]…` | 看板：依 repo 分成多張 markdown 表格，每張上方一行 `**<repo 名稱>**`（只有一個 repo 也照樣有），表頭 `狀態｜票號｜摘要｜階段｜最後動態`，一個 session 一列（多 session 的 worktree 標 `<票號>#n`）；💤 閒置與封存的 session 移出表格，整張看板最下面空一行列跨 repo 合計 `封存 N 個、閒置 M 個`（只有數量、同一 worktree 的多個 session 各算一個；為 0 的項目不寫，全 0 不印），某 repo 全部閒置／封存時只有 `**<repo 名稱>**` 與一行 `全部閒置／封存`；只列有 claude session 的 worktree；待回覆清單不是空的時，空一行後附上。順便把自己登記成中控台 |
| `console.mjs after-send --repo R <票號>[#n]… [--aligning …]` | 送出後接著跑，可一次帶多個 tag；印出什麼見 SKILL.md〈指揮〉第 6 步。有 mods 時改印一行 `等 <代號> 回應中…　還有 N 題排隊`（見〈專注模式〉） |
| `console.mjs detail --repo R <票號或數字>[#n]` | `摘要：<完整票名>`、repo、branch、worktree 路徑；單一 session 列 terminal 與狀態，多 session 時逐一列出 `#n <狀態>｜<handle>｜最後指令：…`，帶 `#n` 只看該 session；其下每個待你處理的 session 各空一行接一段回報，與 watcher 回報同一格式（標題＋完整引用框或選單表格），🔄 執行中、💤 閒置不出 |
| `console.mjs resolve --repo R <票號或數字>[#n]` | `{match:"none"\|"one"\|"many", rows:[{repo,main,ticket,branch,path,handle,session,tag,status,prompt}]}`，一筆＝一個 session；沒有 session 的 worktree 也找得到（handle 為 null）|
| `console.mjs answer --repo R <票號>[#n] <答案>` | 代按子 session 開著的選單，或回 🔐 授權請求 `允許`／`拒絕`（見 SKILL.md〈指揮〉），送完等它離開等待狀態；輸出 `[票號] 已選擇：…`／`[票號] 已允許`／`[票號] 已拒絕`，失敗 exit 1 且不送任何按鍵 |
| `console.mjs send --terminal H --tag T -- <文字>` | 把文字送進子 session 並讀畫面確認（見 SKILL.md〈指揮〉第 1 步）：`[T] 已送出`、`[T] 已送出（排隊中）`、`[T] 已送出（已按 Esc 退回對話後重送）`；子 session 執行中卻還沒在畫面上看到那句時印未確認狀態 `[T] 已送出（子 session 執行中，畫面上還沒看到這句，等它停下再確認）` 並 exit 0；未送達印 `[T] 未送達：<原因>` 加畫面最後幾行並 exit 1。判斷：那句話已進對話或排隊中才算送達；子 session 執行中（畫面有轉圈行、Orca 回報不是停下，或查不到狀態都算）卻沒看到那句時，不送 Esc、不重送，印未確認；已停下但畫面不是一般對話（看不到輸入框或認出檢視頁）就送 Esc 退回對話重送一次；一般對話畫面卻沒看到（可能被收成 `Pasted text`）時改讀對話紀錄的最後一則指令，含這段文字就算送達，也沒有才印未送達 |
| `console.mjs nickname --repo R <branch 或代號> <暱稱>` | 存中控台替 worktree 取的暱稱（3～5 個英文小寫字母）：`[<暱稱>] 已存暱稱：<branch>（<repo>）`；格式不對印 `[<暱稱>] 暱稱要 3～5 個英文小寫字母`、跟任何 repo 已有的暱稱或代號撞名印 `[<暱稱>] 暱稱已被使用，請換一個`，都 exit 1 |
| `console.mjs rename --repo R <代號> <名稱>` | 「<代號> 改名 <名稱>」：存下名稱，看板、專注橫條、待回覆清單、herdr 分頁名稱立刻換成新名稱；停著的 session 立刻送 `/rename <名稱>` 改 Claude Code session 名稱，還在跑（或等你回應、授權）的記下來，等它停下由 watcher 送。輸出 `[<名稱>] 已改名：<舊代號> → <名稱>`，有沒停下的再加一行 `<代號> 還沒停下，Claude Code session 名稱等它停下再改`；名稱不合格式或撞名印 `[<名稱>] 不能用：<原因>` 並 exit 1 |
| `console.mjs asks [--since YYYY-MM-DD] [--days N]` | 使用者說「問了幾次」「被問幾次」時跑，輸出原樣貼出。只讀 advisor 的 `answers.jsonl`（`ADVISOR_HOME`，預設 `~/.advisor`），期間預設 `--days 7`、結束在今天（帶 `--since` 就從那天起算）。每個 worktree 一列 `代號｜問你幾次｜agent 自己能回答｜比例`，依問的次數由多到少；最下面一行本期合計，再一行前一個等長期間的合計與差值。「問你幾次」只算 `source` 是 `console` 或 `tab`、`kind` 是 `text` 或 `menu` 的回答（代回、代錯改正、自由提問不算）；「自己能回答」＝有 `childSuggestion`，且回答開頭的選項字母和它相同、回「照建議」「全照建議」開頭，或批改單回 a、b。同一個 worktree 跨交棒的 session 合成一列（`path` 往上找到 `.git` 所在的目錄），代號用它最後一筆紀錄的 `tag`。沒有紀錄印 `期間內沒有回答紀錄`。最後一行 `等待判斷：看板顯示回覆完畢、沒列入等待 N 次，其中你接著回答了 M 次（P%）` 讀事件紀錄的停下事件：⏸ 而且沒列入等待的停下，在它下次停下前你回答了它（選項字母、照建議、好／確認這類短回答，或題目裡「」引起來的字）就算一次；你另外下的新指令、續命那輪的「收到」、還沒記「有沒有列入等待」的舊停下都不算。不登記中控台、不需要 Orca 或 herdr |
| `console.mjs qa [<代號>…] [--grep 關鍵字] [--days N \| --since 時間 [--until 時間]] [--limit N]` | 使用者要查「問過什麼、怎麼回的」時跑，輸出原樣貼出。一題一行 `時間｜代號｜問什麼｜怎麼回｜誰回的`（使用者／代回／分頁直接回），時間由舊到新。只讀不寫 advisor 的 `answers.jsonl`；沒記題目的，用同一個 session 稍早的停下事件，或子 session 最後一段補上（先讀對話副本，副本已刪就讀 `~/.claude/projects` 的原始對話），補不到寫 `（沒記到題目）`。時間接受 `YYYY-MM-DD`、`YYYY-MM-DD HH:mm`、`today`、`yesterday`、`3h`、`2d`，`--until` 給日期時算到那天結束；不帶時間只列今天，`--days N` 是含今天往前 N 天。沒有符合的印 `這段時間沒有問答紀錄`。不登記中控台、不需要 Orca 或 herdr |
| `console.mjs waiting-line --repo R` | 印一行 `等待：…｜自動處理中：…｜在跑：…｜已跳過：…`（代號以「、」分隔，空的寫「無」）。先看子 session 回覆的最後一行（續命中的 session 看續命前記下的原題，不看「收到」）：`等你：…` 算等待、`已完成`（舊寫法 `不用等你`）不算；沒寫這行時，等待＝💬、🔐、⚠️，以及最後一段（後面只接備註、提醒、標題、分隔線時往前看，最多倒數第 4 段）在等使用者的 ⏸（「等你」「請確認」「說「定稿」」「按「送出決定」」「審核頁＋按／勾／選」「回 a／b／c」這類字，「跟我說」「告訴我」不算）；選單、🔐、⚠️ 一律算等待。自動處理中＝中控台代回後還在跑這一輪的（卡片顯示「↻ 代回中」）；在跑＝其他 🔄；已跳過＝在等你、但你在焦點橫條按過延後處理（`focus.json` 的 `bumped`）的，停下超過一天加 `（等了 N 小時）`。**中控台每則回覆的第一行原樣貼它的輸出。** |
| `console.mjs stage --path <worktree>` | 印一行 JSON `{"stage":"<未開工｜規劃中｜實作中｜已推送>","source":"<判斷依據>"}`，判斷規則同看板的「階段」欄（見 `references/status-stage.md`），`source` 是 `dirty`、`pushed`、`ahead`、`dev-flow-plan`、`goal-file`、`interview-comment` 或 `none`；不是 git worktree 印 `{"stage":"unknown","source":"not-a-worktree"}`。只讀 git 與檔案，不登記中控台、不需要 Orca 或 herdr；給 advisor 這類背景腳本查階段用（腳本路徑記在 `~/.worktree-console/.state/managed.json` 的 `script`） |
| `console.mjs review add --question Q --plan P (--basis 沒有前例[；補充] \| --source <出處>) --impact I --by advisor\|child --stop S [--path W]` | 記一筆沒問使用者就做的決定，寫進 `~/.worktree-console/reviews/<repo>/<branch>/review.jsonl`（編號、時間、repo、branch、票號、worktree 路徑、session、題目、當前方案、依據、影響範圍、誰代回、對應停點）。寫入時就檢查格式：缺欄位、說明句超過 40 字、程式碼區塊或行內程式碼以外的程式碼都當場拒寫並印 `第 N 件「欄位」不合格：…`。`review correct --n N …` 寫一行更正覆蓋該件內容。紀錄只往後追加，以 worktree 路徑＋編號對應，branch 改名後照樣找得到 |
| `console.mjs review sheet [--path W] [--markdown]` | 印出這個 worktree 還沒審的審核單（格式見 `review.md`〈實作前審核〉）；有不合格的件就拒絕產生並印哪一件哪一欄。`--markdown` 印給 draft PR／MR 說明用的版本 |
| `console.mjs review data\|pass\|edit\|undo\|pass-all\|ask\|done --path W …` | 焦點面板的審核單畫面用：`data` 給 JSON、`pass --n N` 通過、`edit --n N --to T` 改、`undo --n N` 把通過或改過的那件退回待審、`pass-all` 通過「照你過去的回答」那區剩下的、`ask --n N [--q Q]` 就地問（不帶 `--q` 是要範例；帶 `--q` 時在背景的 claude 答：工作目錄是這個 worktree，只開 Read、Grep、Glob，帶 `--restricted --strict-mcp-config`，用 `--add-dir` 加上這張票存在的規劃資料夾（`~/.sara-dev-flow/<repo>/<branch>`、主 checkout 的 `.goals/`），100 秒逾時；prompt 列這張票的規劃檔路徑（dev-flow 規劃資料夾裡的檔、`.goals/<slug>.md` 與它的 checklist、這條 branch 相對 base 新增或改過、或未追蹤的 spec／plan／goal／userflow／handoff／decisions／assumptions .md；找不到 base 時只列未追蹤的）並貼子 session 的對話最後一段，要它先讀規劃檔與相關程式碼再答、三句內、最後一行寫「出處：<檔案:行號>」，讀完仍查不到才回「查不到：…」）、`done` 審完：寫已審標記、把結果寫回 advisor、送一則「（中控台自動訊息，不是使用者的新指令）審核完成：N 件通過、M 件已改，請重跑剛才被擋的指令」回原 session。改狀態的子指令只有中控台與面板能跑，子 session 跑會被 hook 擋下 |
| `node <base>/scripts/involvement.mjs [--from D] [--until D] [--days N]` | 印出涉入佔比（你回答÷全部回答）、每天回答次數、每天超過 25 分鐘沒被打斷的段數；只讀事件紀錄與 advisor 的 `answers.jsonl` |
| `watch.mjs [--baseline <快照>] [--takeover]` | 全機唯一的常駐監看，涵蓋 Orca 所有 repo；有 session 進入待你處理的狀態就輸出回報＋完整看板並結束（有 mods 時只為定稿叫醒，只印那一則回報）；暫存 worktree 的最後一個分頁關掉後，乾淨的自動移除（見 `references/ask.md`） |

要知道是哪個 💤 閒置 session，看專注面板的「全部」分頁（卡片標「閒置」），或用代號跑 `detail`（`resolve`、指揮照樣找得到閒置 session）。watcher 回報後的看板與 `after-send` 貼的看板同一規則。為了讓整列壓在 100 欄內（中文與 emoji 算 2 格），狀態、票號、階段三欄保持原字，剩下的寬度分給摘要與最後動態，放不下就截短並以「…」結尾；完整票名看「詳情」。

同一個 worktree 有兩個以上 claude session（扣掉中控台自己）時，依開啟順序編號成 `<票號>#1`、`<票號>#2`（Orca 沒給建立時間就依 paneKey 固定排序）；只有一個時不加編號。`resolve` 候選與 `detail` 用最後一則指令區分各 session；指令為空（例如接續舊對話的 session）就改顯示 `說：<該 session 最後回覆最後一段的前 20 字>`，兩者都空才顯示「（無）」。回報標題、看板列、`resolve` 的 `tag`、`detail` 都用同一套編號。不同 repo 的代號撞名時，看板、回報、待回覆清單、`resolve` 都改用加了 repo 的代號，指揮也用它；沒撞名時代號不加 repo：

- 同一張票開在多個 repo：票號後面接 repo 的縮寫，例如 `sara-v2-frontend` 與 `sara-v2-backend` 的 `SARA-7063` 顯示成 `SARA-7063-fe`、`SARA-7063-be`。縮寫先看 `~/.config/worktree-console/config.json` 的 `repoAbbreviations`（`{"<repo 名稱>": "<縮寫>"}`），沒設定就把這幾個 repo 名稱共同的開頭字去掉，再把 `frontend`／`backend` 縮成 `fe`／`be`；縮完兩邊還是一樣時改接完整 repo 名稱（`SARA-7063-sara-v2-frontend`），不會出現兩個一樣的代號。
- 其他代號撞名（例如兩個 repo 的主 checkout 都是 `dev`）：改用 `<repo 名稱>/<代號>`（如 `proj-v2/dev`）。

## 待回覆清單

`board`、`after-send` 與 watcher 回報附的 `### 📋 待回覆`（不含題數），下接表格 `狀態｜代號｜問題｜選項｜建議`，收 💬、🔐，以及 ⏸ 回覆完畢（問題欄放最後一句；已推送 的也收）。代號就是看板的 tag，選單多題時每題一列並加圈號（`6923①`）。

- 選項：文字題只看最後一個「第 N 題」之後；子 session 問「選哪個／哪一種」、建議點名清單裡的代號、或選項標「（建議）」才算選項，是非題與理由清單一律「—」；大小寫字母與數字都認，照子 session 原寫法送出。截成 `a 專注模式當預設／b 預設維持現在的全…`（行首粗體段，否則到第一個「，：。—（」為止，每項最多 8 個中文字；`**A（建議）：…**` 這種寫法也認；子 session 把選項寫成表格、第一欄是 A、B 或 1、2 這類代號時，取第一欄當代號、下一欄當標籤），選單題是「字母 標籤」。回報的選單表格同樣用 a、b、c，文字題回報在引用框後附一份 `- a. …` 對照。
- 建議：只認子 session 自己給的（選單標 Recommended、文字寫「建議是：」「我建議」「推薦」或選項行標「（建議）」「（我的建議）」「（Recommended）」、⏸ 最後一段的「下一步建議…」），沒有就是「—」。
