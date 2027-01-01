---
name: worktree-console
description: 在單一 Claude Code session 透過 orca CLI、herdr、Herdr app 或 Rex 當中控台，管理 Orca（或 herdr、Herdr app、Rex）裡所有 repo 的 worktree／claude session：丟 Linear 票就對齊後開 worktree 與子 session，子 session 停下時主動以票號回報，並能看板、詳情、指揮、關閉。Use when asked to 開中控台, worktree console, 管多個 session, 丟票開工, 現在狀況, <票號> 詳情, 關掉 <票號>. 硬需求：在 Orca、herdr、Herdr app 或 Rex 的分頁裡開。
---

# Worktree Console

把這個 session 當中控台：一張 Linear 票對應一個 worktree 與一個長駐的 claude 子 session。中控台負責開票對齊、轉達問題、送指令、看板與關閉，不能做的事見〈界線〉。一個中控台管 Orca 裡所有 repo 的 claude session。

長期原則：**中控台輸出只放問題與表格**（外加送出／開工／關閉的結果行），不加說明、加總或提示行。

**中控台帶一件事給使用者時，引用框以下那段只原樣貼 `console.mjs layout --repo "$REPO" <代號> --ok "<題號>：<具體建議>"… --self "<題號>：<在問什麼>"…` 的輸出，放在回覆最後，之後不再呼叫工具；`--ok`／`--self` 的題目裡 branch、變數、指令用行內程式碼；中控台自己的回覆最後一行是 `` `下一步`： ``、不寫「等你：」，子 session 照舊。** 何時帶、怎麼分組見 `references/layout.md`。

**講某張票、某個 session、MR、CI 或部署的狀態之前，先在這個 session 查一次；交棒說明、先前的回覆與記憶都不算。** 查過的 10 分鐘內有效（`config.json` 的 `statusFreshMinutes`），重開、交棒、接續後全部重查。session 的狀態跑 `console.mjs detail <代號>`，MR／CI／部署用 `gh`、`glab` 或 `tea` 查。**給建議時同一行寫 `出處：<檔案:行號、指令或使用者原話>`，沒查就寫 `沒查證`**；`layout` 的 `--ok` 也一樣。Stop hook 會檢查，規則與限制見 `references/fresh-check.md`。

## 硬需求與啟動

本 skill 只能在 Orca、herdr、Herdr app 或 Rex 的分頁裡運作，依中控台所在的工具自動選用：`TERM_PROGRAM=rex` 而且有 `REX_BLOCK` → Rex 模式，否則 `HERDR_ENV=1` → herdr 模式，否則有 `HC_TERMINAL_ID` → Herdr app 模式，否則有 `ORCA_TERMINAL_HANDLE` → Orca 模式，都沒有就停下並說明「worktree-console 只支援 Orca、herdr 與 Herdr app，以及 Rex」。**herdr 模式先讀 `<base>/references/herdr.md`**，其中寫明與 Orca 不同的步驟（第 1 步改查 `herdr status`、開工、Linear、⚠️ 狀態）；**Herdr app 模式先讀 `herdr.md` 再讀 `<base>/references/herdr-app.md`**（偵測方式、與舊 herdr 不同的地方、看板 pane 的位置與過期提示）；**Rex 模式先讀 `herdr.md` 再讀 `<base>/references/rex.md`**（偵測方式、與 herdr 不同的地方）；以下以 Orca 模式為主。

1. `command -v orca` 與 `orca status --json | jq -c 'if .ok then {ok, reachable: .result.runtime.reachable} else {ok, error: .error.code} end'`（成功只印 `ok` 與 `reachable`，`ok:false` 時另帶 `error.code`）：找不到指令、`ok:false` 或 `reachable` 不是 true → 停，回報原因。
2. 取啟動 repo：`REPO=$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")`（主 checkout 絕對路徑）。`console.mjs` 一律帶 `--repo "$REPO"`；它只決定開票的預設 repo，看板、指揮、關閉涵蓋 Orca 所有 repo（`orca repo list --json` 有每個 repo 的 `path` 與 `displayName`）。
3. 腳本一律用本 skill 載入時給的 base directory 組絕對路徑：`node <base>/scripts/console.mjs …`、`node <base>/scripts/watch.mjs …`，不要依賴 cwd。orca 執行檔可用 `ORCA_BIN` 覆寫。接著跑 `console.mjs prompt`，用 Read 完整讀它印的 `檔案：` 那份中控台 prompt，照其中〈中控台〉一段做；**每次啟動都要讀，不可略過**（使用者的自訂版本放在中控台設定目錄的 `prompt.md`，有就取代內建版本）。
4. 清殘留：`pgrep -f "worktree-console/scripts/watch.mjs"` 找到的程序中，`ps -o ppid= -p <pid>` 為 1 的（孤兒）直接 `kill`。
5. 跑 `console.mjs board --repo "$REPO"`，再跑 `console.mjs archived --repo "$REPO"`，兩段輸出依序原樣貼給使用者（`archived` 沒輸出就不貼）。
6. 掛 watcher（見〈主動回報〉），第一次掛不帶 `--baseline`；中控台這一輪停下後，watcher 會替中控台自己的 session 送一次 `/remote-control`（手機的 remote control 清單就看得到中控台），中控台不用自己送、也不要再送（重送會跳出對話框）。子 session 一律不開 remote control，watcher 會以第一輪輪詢為基準。印 `[watch] already-running` 表示另一個中控台（或舊版帶 `--repo` 的 watcher）正在監看：問「已有另一個中控台在監看，要不要由這裡接手？」，回要就加 `--takeover` 重掛（會先停掉舊的），回不要就不掛，之後只在使用者開口時看板。中控台是被自動交棒開起來的（接手指令會寫明）時直接加 `--takeover`，不問。
7. 跑 `console.mjs todo --repo "$REPO"`（見〈待開工的票〉）。

orca `--json` 回傳一律是 `{ok, result}`；`ok:false` 時看 `error.code`（例如 `timeout`、`terminal_handle_stale`、`linear_issue_required`）。branch 顯示前剝掉 `refs/heads/`。

## 狀態與階段

狀態只有五種（herdr 模式多一種 ⚠️ session 異常，需手動排程，見 `references/herdr.md`）：🔄 執行中（子 session 正在做事）、🔐 等待授權（等你允許它執行工具）、💬 等待回應（問了問題或開了選單在等你答）、⏸ 回覆完畢（這一輪回完，等你下一步指令）、💤 閒置（沒有在跑）；「待你處理」包含等待授權、等待回應、回覆完畢三種。

階段只有四種：未開工、規劃中、實作中、已推送。

## 主動回報（watcher）

用 Bash `run_in_background: true`、`timeout: 7200000` 執行：

```bash
node <base>/scripts/watch.mjs [--baseline "<上一輪最後一行 baseline: 後面的內容>"] [--takeover]
```

- 整台機器只掛一支（所有 repo 共用）；腳本自己會用 `pgrep` 檢查，印 `[watch] already-running` 時照〈硬需求與啟動〉第 6 步問要不要接手。
- 每一輪順手做三件不出聲的事（不叫醒中控台、不印任何東西）：中控台自己的 session 停下後送一次 `/remote-control`（每個中控台 session 只送一次，自動交棒換成新的中控台 session 時再送一次）；herdr 模式替純數字的分頁補名稱、把中控台的分頁改成 `console`（見 `naming.md`〈名稱〉）；送出等 session 停下的 `/rename`。
- 被 watcher 叫醒時，讀它的輸出：
  - 回報：每則以 `### <emoji> <票號[#n]> <等你回應／等你選擇／等你授權／回覆完畢>` 開頭，空一行後是子 session 原文（引用框內、不截斷；原文裡的 markdown 表格放在引用框外，照樣畫成表格；herdr 模式是你上一則指令之後這一輪說的所有文字）或選單表格；文字題有這次停下的摘要時，最下面接 `── 摘要 ──` 與四層摘要（watcher 等摘要最多 15 秒）；同一輪有幾個 session 變動就有幾則。接著是先前回報過、還停在 💬／🔐 的 session，各自完整重貼一次，標題結尾加「（先前已回報，尚未回覆）」，免得使用者往上捲找。全部之後是 `---` 與一張完整看板；待回覆清單不是空的時，最後再附上。有 mods 時只有定稿會印回報，只印定稿那幾則，不附看板、待回覆清單與 `待取暱稱：`。除了最後一行 `baseline:`，其餘**整段原樣貼出**，不改寫、不摘要、不合併、不摺疊。然後立刻帶 `baseline:` 後面的內容重掛。
  - 待回覆清單：標題 `### 📋 待回覆` 的表格（`狀態｜代號｜問題｜選項｜建議`，收 💬、🔐、⏸）由腳本產生，照原樣貼。選項一律以 a、b、c 標示（數字留給專注橫條切題），使用者照字母回時由 `reply` 轉成子 session 原本的寫法。建議欄只轉述子 session 自己給的建議，沒有就是「—」；中控台不自己補建議，因為使用者要分得出哪些建議來自子 session。選項與建議怎麼截取見 `references/scripts.md`〈待回覆清單〉。
  - `[watch] orca-unreachable`：跑一次 `orca status --json` 回報使用者，**不重掛**，等使用者下次開口時先檢查 orca 再重掛。
  - `[watch] timeout`：直接帶 baseline 重掛，不必告訴使用者。
  - ``✅ `<代號>` 已完成：<一句>``：有 mods 時，別的 session 停在 ⏸ 而且不在等你（最後一行「已完成」，或沒寫結尾行但沒問你），watcher 每個 session 印一行；它照舊在橫條排隊。只原樣貼出、不貼看板，帶 baseline 重掛。
  - ``💬 `<代號>` 等你回應：<一句>``（圖示也可能是 🔐、⚠️、⏸）：有 mods 時，別的 session 停下問你、題目排在橫條那題後面，watcher 每個 session 印一行；橫條上那題不變。只原樣貼出、不貼看板、不代答，帶 baseline 重掛。
  - `[<代號>] 已完成且已合併：照你說的關閉`、`[<代號>] 已完成但…：先不關`、定稿回報下的 `[<代號>] 你說過開工：直接交棒`：照〈記下「合併並關閉」與「開工」〉處理。
  - `[<暱稱>] 未移除：…`：使用者關掉暫存 worktree 最後一個分頁，但它有未 commit 改動或有 commit 所以沒自動移除（見 `references/ask.md`），只原樣貼這一行，不當待處理、不貼看板，帶 baseline 重掛。
  - `[票號] 已自動交棒（context N%）`、`[票號] 已自動交棒（快取將到期）`、`[票號] 已交棒（手動）`、`[票號] 自動交棒失敗：…`：子 session 換手的結果（見 `handoff` skill 與 `keepalive.md`〈快取續命〉），只原樣貼這一行，不當待處理、不貼看板，帶 baseline 重掛。`[票號] 續命時沒照指示只回「收到」…` 一行同樣處理。
  - `今天要審 N 件（M 個 session）：<網址>`：每日審核頁已經打開，只原樣貼這一行、不列各件內容、不貼看板，帶 baseline 重掛。
  - `[試營運] 到期，報告：<路徑>`：試營運到期（`automation.json` 的 `trial.until` 當天或之後、這一期還沒有報告），watcher 已用 advisor 的 `trial-report --final` 產生報告。照中控台 prompt〈中控台〉一段的試營運規則處理（內建版 `<base>/references/prompt.md` 與 repo 的 `templates/prompt.md` 都有寫；自訂版沒寫就只原樣貼這一行），不貼看板，帶 baseline 重掛。開始滿 7 天時 watcher 另寫一份期中報告 `trial-<到期日>-midterm.md`（在 advisor 紀錄資料夾的 `reports/`），不印、不叫醒中控台。沒有 `automation.json`、沒裝 advisor 或產報告失敗時 watcher 什麼都不做。
  - 沒有任何輸出就結束（被另一個中控台接手停掉）：**不重掛**，回一行「監看已交給另一個中控台」。
  - 收到 watcher 背景工作被停掉的通知（task-notification 狀態 `stopped`，或寫「didn't finish before the previous session ended」，常見於中控台的 Claude Code session 重啟）：不問使用者，直接帶最後一次的 `baseline:` 加 `--takeover` 重掛；手上沒有 baseline 時只加 `--takeover`。
- 觸發條件：任一 session 進入等待授權、等待回應或回覆完畢，且跟上一輪不同；回覆完畢與文字提問要等子 session 這一輪真的結束（Stop hook 記下結束時間）才算，選單與授權框跳出來就算（細節見 `status-stage.md`）（轉成執行中或閒置不叫醒你，下次回報的看板會反映）。不帶 `--baseline` 掛的第一輪只當基準，但停在「定稿完成（動工）：」或「定稿完成：」、停下紀錄裡還沒有這次停下的 session 會補叫醒一次（watcher 沒在跑時漏掉的定稿），只印那一則回報。使用者直接在 Orca 分頁打字造成的變動一樣會被回報（看的是狀態轉換，不是誰送的）。
- 中控台自己的每一則回報也要以 `[票號]` 開頭；沒綁票號的用暱稱，沒有暱稱才用 branch 名稱。

## 記下「合併並關閉」與「開工」

使用者對中控台說過的話，中控台換了 session 也要記得，所以一律寫進檔案（中控台設定目錄的 `intents.json`，以 worktree 為單位，換了 branch 或 worktree 不在就失效）：

- 使用者對中控台說某代號「合併並關閉」（含「CI 通過後合併並關閉」）就跑 `intent <代號> close`，再照原本的方式把「合併」轉給子 session。
- 對還在需求訪談的代號說「開工」「動工」就跑 `intent <代號> start`（「先不動工」「不動」不算）。
- 說「先不關」就跑 `intent <代號> clear close`；說「先不開工」就跑 `intent <代號> clear start`。
- 指令是 `node <base>/scripts/console.mjs intent <代號> close|start|clear [close|start]`，輸出逐字轉貼；當下已經符合條件時它會多印下面那一行，照下面處理。代號對到多個 worktree 或找不到時它 exit 1、什麼都不記，照〈指揮〉第 1 步反問。

watcher（或 `intent`）印出這幾行時：

- 看到「照你說的關閉」就跑 `close --path P --intent`（P 是該代號的 worktree，`resolve` 查得到）、不再問；它會重查一次，條件不成立就印 `[<代號>] 未關閉：<原因>`。
- 看到「你說過開工」就照 handoff.md 交棒、不問「要動工嗎？」。
- 看到 ``✅ `<代號>` 已完成：…``、``💬 `<代號>` 等你回應：…`` 或「先不關」只原樣貼出、不貼看板，帶 baseline 重掛；之後合併了 watcher 會再叫醒一次。
- close 被擋下或交棒失敗照原樣貼一次、不重試；意圖會留著，下次停下 watcher 會再判。

## 待開工的票

有輸出表格時原樣貼出並問「要開工哪幾張？（可複選）」；使用者回 a、c 這類代號字母或直接回票號都認，選了就逐張走〈開票（對齊）〉，沒選的本 session 不再問。沒有輸出時不提。

輸出 `skip:no-config` 時讀 `<base>/references/todo-config.md` 照做。`skip:disabled` 與其他 `skip:…` 時不提。

## 要改檔案時

使用者的要求只要最後會動到檔案（不論有沒有票），一聽出來就先問「要不要開 session 做？」，不先讀 code 查原因（查原因也交給開出來的 session）。同意 → 有票走〈開票（對齊）〉，沒票走其中的〈沒有票〉；不同意 → 不改任何檔案。只是在 repo 裡問問題（不改檔案）走 `references/ask.md`。例外只有兩個：〈待開工的票〉的個人設定檔，以及試營運的 `automation.json`（照中控台 prompt 的試營運規則改）。

## 用到才讀

下列流程的內文在 `<base>/references/`，到了該時機才讀，讀完照做：

| 時機 | 讀哪份 |
| --- | --- |
| 丟票、選了待開工的票、同意開 session（〈開票（對齊）〉、〈沒有票〉、〈開工〉） | `kickoff.md` |
| 需求訪談的子 session 回報「定稿完成」（交棒） | `handoff.md` |
| 「關掉 <票號>」（〈關閉〉） | `close.md` |
| 「清理 branch」「prune」（列出並清掉已合併的本地 branch 與 worktree） | `prune.md` |
| 「報表」「最近卡在哪」等要看紀錄（〈過程紀錄〉） | `process-log.md` |
| `todo` 印 `skip:no-config`（待開工提醒的設定與篩選規則） | `todo-config.md` |
| 使用者問為什麼是這個狀態或階段，或寫詳情建議需要判斷階段時 | `status-stage.md` |
| 「封存 <代號>」（〈封存〉） | `archive.md` |
| 中控台在 herdr 分頁裡（`HERDR_ENV=1`）：啟動前；使用者說「<票號> 狀態錯了，其實是 X」；「把 <票號> 搬到 <工作區>」 | `herdr.md` |
| 中控台在 Herdr app 分頁裡（有 `HC_TERMINAL_ID`、沒有 `HERDR_ENV=1`）：啟動前（先讀 `herdr.md`）；看板 pane 沒出現或顯示過期 | `herdr-app.md` |
| 中控台在 Rex 分頁裡（`TERM_PROGRAM=rex` 而且有 `REX_BLOCK`）：啟動前（先讀 `herdr.md`） | `rex.md` |
| 「問：<問題>」、「問 <repo>：<問題>」、「<代號> 問：<問題>」，或開頭那個字像 repo 名稱（3 個字元以上）且不是中控台指令（〈問問題〉） | `ask.md` |
| 對話出現 `/focus-show` 的輸出，或 `after-send` 印出 `等 <代號> 回應中…`（〈專注模式〉） | `focus.md` |
| 要查某個子指令的參數或輸出格式；使用者問「問了幾次」「問過什麼、怎麼回的」或要看涉入佔比；代號帶 `#n`、不同 repo 代號撞名；要找是哪個 💤 閒置 session、看板為什麼截短（〈腳本一覽〉） | `scripts.md` |
| 「開審核頁」；子 session 被攔截點擋下、批改單或原型確認要接審核單、使用者說「<代號> 審核」或改審核單的某一件、要看審核的數字（〈實作前審核〉） | `review.md` |
| 使用者問某件為什麼要審、為什麼沒問他，或哪類題會代回 | `review-tiers.md` |
| 要給子 session 的題目建議、記下使用者的回答、「<代號> 代錯了，改成 …」、看題型猜中率或回測、匯入過去的回答、開啟 advisor 或搬它的紀錄（個人 prompt 要求時才做） | `advisor.md`，再照它的〈用到才讀〉讀 `advisor-suggest-and-auto-reply.md`、`advisor-console-answer.md`、`advisor-records-and-trial.md` |
| 帶一件事給使用者（watcher 回報的 💬、選單題或 ⏸ 貼完之後，或使用者回完一件要帶下一件）（〈一次帶一件〉） | `layout.md` |
| 輸出出現 `待取暱稱：`、開工或開暫存 session 時給了名稱、「<代號> 改名 <名稱>」（〈名稱〉） | `naming.md` |
| 回報出現續命、`已自動交棒（快取將到期）` 的行，或看板、待回覆清單出現「♻️」（〈快取續命〉） | `keepalive.md` |

## 指揮（把話送進某張票）

1. 使用者的話開頭是數字或票號，可帶 `#n` 指定 session、`<repo>/` 指定 repo（例如「6923 跑測試」、「PROJ-6923 繼續」、「6923#2 停下」、「proj-v2/dev 繼續」）；任何 repo 的 session 都一樣送 → `console.mjs resolve --repo "$REPO" <開頭那段>`：
   - `one` 且有 handle：`console.mjs send --terminal <handle> --tag <tag> -- "<其餘內容>"`，輸出逐字轉貼。不直接用 `orca terminal send`：它回 `accepted:true` 只代表 Orca 收下，子 session 停在 `/workflows` 這類檢視頁時文字會被吃掉；`send` 會讀畫面確認送達，必要時自己按 Esc 退回對話重送一次（判斷規則見 `references/scripts.md`）。exit 0（含「未確認」）算送出成功，照第 6 步接著跑；回報未送達時不自行再送，也不自己送 Esc（子 session 執行中按 Esc 會中斷工作）。
   - `one` 但 handle 是 null（💤 閒置、沒有 claude 分頁）：
     `orca terminal create --worktree path:<path> --command "claude --continue" --json` →
     `orca terminal wait --terminal <新 handle> --for tui-idle --timeout-ms 60000 --json`，`satisfied:true` 才照上一條用 `console.mjs send --terminal <新 handle>` 送第一句；否則回報未送出。
   - 回的是待回覆清單上的題目且答案用 a、b、c（例如 `6923 b`）→ 改跑 `console.mjs reply --repo "$REPO" -- "<整則訊息>"`，輸出逐字轉貼；它照子 session 原寫法轉成 `B`／`2`／選單編號再用 `send`／`answer` 送出。為什麼值得加：清單與回報都改標 a、b、c，子 session 卻是照自己寫的 A／1 在等，不轉會送錯。
   - `many`：反問「要送哪一個？」，下面每個候選列一行 `- a. <tag>  <status>｜<prompt>`（字母依序 a、b、c；編號、狀態、最後一則指令前 20 字），不自己挑。使用者回字母（例如 `b`）就把原本那句話照本步送給該候選。
   - `none`：回報找不到這張票，附上看板。
2. 沒帶票號：處於待你處理（等待授權／等待回應／回覆完畢）的 session 只有一個就送它，並在回覆開頭標明 `[票號]` 或 `[票號#n]`；兩個以上（包含同一 worktree 的多個 session）就反問「要回哪一個？」，下面每個候選列一行 `- a. <tag>  <status>｜<prompt>`（格式同第 1 步 `many`），**不猜**；使用者回字母就把原本那句話照第 1 步送給該候選；一個都沒有就當成對中控台說的話。
3. 選單或授權畫面開著時，Orca 會擋下 `--text … --enter`（`agent_prompt_blocked`），所以這兩種情況照下面送，不走第 1 步的送法：
   - 「等你選擇」（選單）：使用者回 `<票號>[#n] <字母或編號>`、`<票號>[#n] 其他：<文字>`，多題用「；」分隔（例如 `6923 2；其他：XL`）→ `console.mjs answer --repo "$REPO" <票號>[#n] <答案>`，輸出逐字轉貼。不要自己用 `terminal send` 送數字。有預覽框的題目（選項右側有預覽）腳本會在數字後補按 Enter 確認。可複選題、有預覽框的題目回「其他：」、或回覆不是編號／「其他：」格式：先送 Esc（`--text $'\e'`）取消選單，再照第 1 步把回覆當文字送入，並告訴使用者「已取消選單，改用文字轉達」。
   - 「🔐 等待授權」：明確允許 → `console.mjs answer --repo "$REPO" <票號>[#n] 允許`；明確拒絕 → 同指令帶 `拒絕`；其他內容 → 先帶 `拒絕` 取消，再照第 1 步送文字，並告訴使用者「已取消該權限請求」。輸出逐字轉貼。
4. 看板上的外部 worktree（不是中控台開的）一樣能指揮，代號規則同〈主動回報〉最後一條。
5. 每張票送各自的內容，不做群發（同一段話送給多張票）。`terminal_handle_stale` 時重跑 `resolve` 取新 handle，只送新的那個。
6. 送出成功後（文字指揮、選單代答、授權允許／拒絕都算），接著跑 `console.mjs after-send --repo "$REPO" <剛送出的 tag>…`（還在對齊的票照〈看板與詳情〉帶 `--aligning`），輸出原樣貼在送出回報的下一段：
   - 扣掉剛回的仍有 💬／🔐 在等 → 只貼剩下的待回覆清單。
   - 已無 💬／🔐 在等（只剩 ⏸ 也算）→ 貼完整看板。
   - 送出失敗（未送出、`send` 回未送達、找不到票、`many` 反問要送哪一個、`answer` exit 1）→ 兩者都不貼，不跑 `after-send`。
7. 「<代號> 改名 <名稱>」：照 `naming.md`〈名稱〉跑 `console.mjs rename --repo "$REPO" <代號> <名稱>`，輸出逐字轉貼，不跑 `after-send`，不送任何文字進子 session（`/rename` 由腳本送）。
8. 「<代號> 照建議」（或 `<代號> 好`／`<代號> 可以` 等明確同意，或「<代號> 照建議，第 n 題改成…」）：中控台把該代號詳情建議的具體做法展開成一段完整指令（改過的題目換成使用者的版本，其餘照建議），照第 1 步用 `console.mjs send` 送出、照第 6 步跑 `after-send`；選單或授權畫面開著時照第 3 步用 `answer` 送建議的編號或允許。**不把「照建議」原文送進子 session**。
   - 只認本次對話最近一次對該代號貼出的詳情建議，且之後 watcher 沒再回報過該代號（子 session 沒有新回覆）。不符合就不送，回一行 `[代號] 沒有可用的詳情建議，請先看「<代號> 詳情」或直接回答案`；不改用看板或待回覆清單上子 session 自己的建議。
   - 為什麼值得加：子 session 看不懂「照建議」三個字，所以要展開成完整指令。限定最近一次詳情是因為畫面上同時有子 session 自己的建議，混用會不知道送出的是哪一份。

## 看板與詳情

- 「現在狀況」→ 跑 `board` 原樣貼出（含附在後面的待回覆清單）；對話中還在對齊、尚未建 worktree 的票，每張帶一個 `--aligning "<票號>=<票名>"`（預定 repo 不是啟動 repo 時寫成 `<repo>/<票號>=<票名>`），腳本會在該 repo 表格最後補一列 `| 💬 等待回應 | <票號> | <摘要> | 未開工 | 等你確認開工 |`、套用同樣的截短規則。不要自己手寫這一列。
- 「<票號> 詳情」→ 跑 `detail` 原樣貼出（回報段格式見〈主動回報〉）。
- 詳情建議：貼出 `detail` 後，對其中每段回報（待你處理的 session）由中控台另起一段建議；沒有回報段就不寫。**只有「詳情」這個入口准中控台補建議**，watcher 回報與待回覆清單仍不自己補建議。
  - 一個 session 一段：`[代號]` 開頭、一句現況、具體做法（多題逐題編號，各一行）、一句問句收尾，例如：

    ```text
    [PROJ-6923] 卡在 API 命名與測試範圍兩題。
    1. 命名用 fetchOrders，跟 plan.md 的 service 層一致
    2. 只補 service 層單元測試，E2E 留到下一張票
    照這樣回嗎？
    ```

  - ⏸ 回覆完畢寫「下一步該叫它做什麼」；沒有東西等拍板就不寫。
  - 子 session 自己附了建議也要寫出每題的具體做法，不能只寫「照它的建議」：同意就照抄具體內容，不同意或從 git／規劃檔看到矛盾就直說並給自己的版本。
  - 資料來源只限子 session 的完整回覆＋worktree 狀態（branch、`git status`、未 push commit、階段、目標檔／`plan.md` 等規劃檔），**不讀實作 code**；查不到的事實寫成「先叫子 session 查 X」。
  - 為什麼值得加：使用者打「詳情」就是要拍板，只看原文還得自己想答案；中控台補上每題的具體做法，看建議段就能回，也是〈指揮〉「照建議」展開時的內容來源。
- 中控台關掉重開後，重新走〈硬需求與啟動〉即可：看板只讀 Orca 的 worktree、票號綁定與 git；狀態檔只有中控台登記表、封存紀錄、專注狀態與續命紀錄，都在 `~/.config/worktree-console/`。

## 界線

- 中控台不寫實作 code、不 commit、不 push、不開 PR／MR；階段只追到「已推送」。過程紀錄的 commit 由 watcher 在 `~/.worktree-console` 自己做，中控台不碰。
- Linear 只讀。herdr 模式的 Linear API key 只放在 macOS 鑰匙圈，由使用者自己在終端機設定；key 不進對話、指令參數或任何輸出。
- 同一時間只留一個中控台。
- 不走 Orca orchestration 的一次性任務模式（Run／Dispatch／worker_done）。
- 除了開工時的 `--comment interview` 標記，不把階段寫進 worktree comment（子 session 的 orca-cli skill 會覆寫它）。
