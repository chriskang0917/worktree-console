# 建議與代回

`<base>` 是 worktree-console skill 的 base directory。主檔〈界線〉的三行同樣適用。

## 界線（其餘）

- 原則性題目在任何猜中率下都不代回，也不算進試用：
  - 不可逆：只算會離開本機或刪資料的動作——push、合併、刪資料或 branch、寫 Linear／Slack／MR、關 MR、寄信或通知客戶、發佈上線、寫正式資料庫。定稿、動工、開工、開 worktree、本機 commit、跑測試都不算。背景預測的模型只判這一類，另有關鍵字補網；動作落在 `automation.json` 的 `actions.batch`／`actions.ask`（第二、三級）也一律算不可逆。
  - 沒有前例：找不到夠像的過去題目。
  - 批改單不算原則性題目：照一般題給建議、記下預測與回答（`format: 批改單`）。要不要代回由 worktree-console 看路徑決定（前端完整路徑代回全照建議，define-goal 與前端精簡路徑的批改單就是實作前審核），見 worktree-console 的 `references/focus.md`〈代回〉。
  - 未定題：dev-flow 開 LIVE 時列的未定題，只收使用者本人回答。子 session 停下時的整則訊息裡，只要有一行符合 `第 N 題（gate#<8 碼>-<序號>）：`，這則訊息裡的每一題都算未定題（Stop hook 在預測的 start 行記 `undecided: true`）：不代回（緊急名單第 5 類）、`tier` 一律 `null`，照常給建議、記下預測與回答，不算進試用。
- 緊急名單：背景預測另判 `urgent`：這則訊息只要有一題屬於等待授權、session 異常、不可逆或對外動作（push、合併、刪資料或 branch、寫 Linear／Slack、改遠端設定）、代價高的決定（方向、範圍、資料寫入、權限）、需使用者本人判定的驗收與原型確認、加進〈不做〉或拿掉先前決定、要用秘密值、要連 SSH 或 RDS、連續 3 個假設失敗、判斷不出是否緊急這 10 類，就記那一類，都不是記 `null`。模型沒判出來時用關鍵字補網；模型回名單外的字算判斷不出。緊急題 `auto` 一律拒絕。
- 範圍與目標（要不要做、做多少、要不要定稿）、產品行為與 UX 不算原則性，照一般題目走試用；做錯時說一句「代錯了」就能改回，試用期本身就是把關。
- 建議的背景只限：目標檔、子 session 原文與它的建議、過去回答。不讀子 session 的實作 code。預測一定在看到使用者回答之前產生。
- 不改 watcher 回報原文與待回覆清單：建議段一律接在照貼的回報之後。

## 背景預測（Stop hook）

文字題與選單題的建議、題型、原則性類別與前例，一律由本 plugin 的 hook 在子 session 停下時於背景產生，中控台不自己決定：

- 子 session 停下、最後回覆是出題格式（`**第 N 題：…**`），或選單出現時，hook 記一筆「預測中」並在背景跑 `claude -p --model sonnet`（關掉 hook，逾時 180 秒），背景只有目標檔、題目原文、子 session 的建議、既有題型與相似的過去回答。hook 立刻結束、不輸出任何東西、不擋子 session。
- 不預測：最後回覆不是出題格式也不是選單（續命的「收到」、⏸ 回覆完畢）、🔐 等你授權、中控台自己的 session、不在 worktree-console 管理名單裡的 session、沒有紀錄資料夾、安裝中的 agent-skills 還帶著舊的 advisor hook（由它記）。試營運打開自由提問預測時例外，見〈試營運〉。
- 交棒後新 session 原樣重貼的原題（同 worktree＋同題目原文）沿用原本那份，不再預測一次。
- 預測失敗（逾時或回傳無法解析）記一筆失敗、不重試。
- 有專注模式時，worktree-console 的橫條直接讀這份預測顯示建議，中控台不做任何事。

題型用短名稱，同類題目用同一個名字（背景預測會先看既有題型），例如：`流程關卡`（要不要跑測試、繼續下一步、交棒）、`技術做法選擇`（兩種實作取一）、`照不照子 session 建議`、`範圍與目標`。猜中率按題型分開算。

## watcher 回報之後（每題一段）

watcher 回報的每一則 💬 文字題、選單題，在整段照貼完之後：

1. `console.mjs resolve --repo "$REPO" <代號>` 取 `path`。
2. 跑 `node <base>/scripts/advisor.mjs suggestion --tag <代號> --path <path>`，輸出 JSON `{mode, text}`：
   - `leave`、`trial`：把 `text` 原樣貼在回報之後，不送任何東西，等使用者回答。`text` 第一行是 `[代號] 建議：<答案>，<理由>（前例：<過去那則題目與回答>）`；原則性題目第二行註明類別；不要自己改寫。
   - `none`：貼 `text`（`[代號] 這題沒有建議`）。
   - `wait`：預測還沒好。不等它、先回到使用者；用 Bash `run_in_background` 跑 `node <base>/scripts/advisor.mjs suggestion --tag <代號> --path <path> --wait 180`，指令結束叫醒中控台時照上面 `leave`／`trial`／`none` 處理（逾時是 `none`）。這時使用者已經回了那題就什麼都不做。

⏸ 回覆完畢照舊由中控台自己給建議，不記預測、不代回：

1. 把最後一段用 stdin 交給 `node <base>/scripts/advisor.mjs context --tag <代號> --path <path> --question -`，輸出目標檔路徑、各題型狀態、待判定紀錄與相似的過去回答（每則有 id）。目標檔用 Read 讀完。
2. 決定下一步、一句理由、前例（只能從 `context` 列出的 id 挑）、是不是不可逆或沒有前例，跑：

   ```
   node <base>/scripts/advisor.mjs suggest --tag <代號> --kind done --type 下一步指令 \
     --answer <下一步> --reason <一句理由> [--precedent <id>] [--principle 不可逆|沒有前例] --question - <<'EOF'
   <最後一段>
   EOF
   ```

   把輸出 JSON 的 `text` 原樣貼在回報之後。

`context` 有「待判定」紀錄時（分頁回答的背景判定沒判出來），逐筆照〈猜中〉判斷後跑 `advisor.mjs judge --id <id> --hit yes|no`，不輸出任何東西。

## 代回

代回由 worktree-console 的 watcher 做，中控台與 advisor 都不倒數、不看題型猜中率：

1. 預測的 `urgent` 是 `null`、而且有 `brief`（每題一句題目、當前方案、影響範圍，40 字內）時，worktree-console 先把每題記成一件審核項目（`console.mjs review add --by advisor`，有前例時依據寫 `precedentText`），再跑 `node <base>/scripts/advisor.mjs auto --tag <代號> --path <path> --prediction <預測 id>` 記成代回（`source: auto`），最後用 `console.mjs reply --only <代號>` 送出。記成代回失敗時不送出，題目改上橫條給使用者回。
2. 送出失敗時 worktree-console 跑 `advisor.mjs undo --tag <代號> --prediction <預測 id>` 撤回這筆，題目改上橫條給使用者回。
3. 使用者審完審核單後，worktree-console 對每個代回過的預測跑 `node <base>/scripts/advisor.mjs verdict --prediction <預測 id> --hit yes|no`：整題的件都通過算猜中，有一件被改算猜錯。紀錄只由 `advisor.mjs` 與它的 hook 寫，別的程式不直接改這個目錄。
