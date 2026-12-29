---
name: advisor
description: 中控台（worktree-console）的回覆顧問：子 session 出題時，Stop hook 在背景依它的目標檔、子 session 自己的建議與使用者過去的回答產生建議，並判這則訊息是不是緊急名單 10 類；不緊急的題由 worktree-console 直接代回、記成審核項目，進入實作前交給使用者一次審完，審核結果用本 skill 的 verdict 寫回猜中與否。記下每次回答與預測。附 hook：子 session 停下時背景預測，使用者直接在子 session 分頁回答時也記下題目、預測與回答。Use when 中控台 prompt 要求載入 agent-skills:advisor、使用者說「<代號> 代錯了，改成 …」、或要匯入過去的回答、看題型猜中率。硬需求：node、worktree-console。
---

# Advisor

給中控台用。所有紀錄、門檻判斷、前例查找都由 script 做（`<dir>` 是本 skill 的 base directory）：

```
node <dir>/scripts/advisor.mjs <指令> …
```

紀錄在 `~/.advisor/`（第一次寫入時自動建立並登記進 records-sync）。中控台不自己改這個目錄的檔案。

## 界線

- 代回只能用 worktree-console 的 `console.mjs reply` 送出；不用任何其他方式把字送進子 session。
- 🔐 等你授權：不建議、不代回、不跑本 skill 的任何指令，背景也不預測。
- ⏸ 回覆完畢：只建議，從不代回。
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
- 不預測：最後回覆不是出題格式也不是選單（續命的「收到」、⏸ 回覆完畢）、🔐 等你授權、中控台自己的 session、不在 worktree-console 管理名單裡的 session、`~/.advisor/` 不存在。試營運打開自由提問預測時例外，見〈試營運〉。
- 交棒後新 session 原樣重貼的原題（同 worktree＋同題目原文）沿用原本那份，不再預測一次。
- 預測失敗（逾時或回傳無法解析）記一筆失敗、不重試。
- 有專注模式時，worktree-console 的橫條直接讀這份預測顯示建議，中控台不做任何事。

題型用短名稱，同類題目用同一個名字（背景預測會先看既有題型），例如：`流程關卡`（要不要跑測試、繼續下一步、交棒）、`技術做法選擇`（兩種實作取一）、`照不照子 session 建議`、`範圍與目標`。猜中率按題型分開算。

## watcher 回報之後（每題一段）

watcher 回報的每一則 💬 文字題、選單題，在整段照貼完之後：

1. `console.mjs resolve --repo "$REPO" <代號>` 取 `path`。
2. 跑 `node <dir>/scripts/advisor.mjs suggestion --tag <代號> --path <path>`，輸出 JSON `{mode, text}`：
   - `leave`、`trial`：把 `text` 原樣貼在回報之後，不送任何東西，等使用者回答。`text` 第一行是 `[代號] 建議：<答案>，<理由>（前例：<過去那則題目與回答>）`；原則性題目第二行註明類別；不要自己改寫。
   - `none`：貼 `text`（`[代號] 這題沒有建議`）。
   - `wait`：預測還沒好。不等它、先回到使用者；用 Bash `run_in_background` 跑 `node <dir>/scripts/advisor.mjs suggestion --tag <代號> --path <path> --wait 180`，指令結束叫醒中控台時照上面 `leave`／`trial`／`none` 處理（逾時是 `none`）。這時使用者已經回了那題就什麼都不做。

⏸ 回覆完畢照舊由中控台自己給建議，不記預測、不代回：

1. 把最後一段用 stdin 交給 `node <dir>/scripts/advisor.mjs context --tag <代號> --path <path> --question -`，輸出目標檔路徑、各題型狀態、待判定紀錄與相似的過去回答（每則有 id）。目標檔用 Read 讀完。
2. 決定下一步、一句理由、前例（只能從 `context` 列出的 id 挑）、是不是不可逆或沒有前例，跑：

   ```
   node <dir>/scripts/advisor.mjs suggest --tag <代號> --kind done --type 下一步指令 \
     --answer <下一步> --reason <一句理由> [--precedent <id>] [--principle 不可逆|沒有前例] --question - <<'EOF'
   <最後一段>
   EOF
   ```

   把輸出 JSON 的 `text` 原樣貼在回報之後。

`context` 有「待判定」紀錄時（分頁回答的背景判定沒判出來），逐筆照〈猜中〉判斷後跑 `advisor.mjs judge --id <id> --hit yes|no`，不輸出任何東西。

## 使用者在中控台回答

使用者回某個代號的題目（`6923 b`、`6923 照建議` 展開後的內容等），有沒有專注模式都一樣，在照 worktree-console〈指揮〉送出之前先跑：

```
node <dir>/scripts/advisor.mjs answer --tag <代號> --path <path> --answer "<使用者的回答原文>" [--hit yes|no]
```

- `path` 用 `console.mjs resolve` 取。script 自己找 Stop hook 替這題記的預測，把題目原文、題型、預測一起記下。
- 預測還沒好就回答的那筆記成「預測沒趕上」，不算進任何題型的猜中率。
- 有預測可比的題目（試用中的題型）：回答只有選項字母時 script 自己比對；帶補充文字或其他回答時 script 會拒絕並印出預測，照〈猜中〉判斷後帶 `--hit` 重跑。
- 先記錄再送出：script 會替該 worktree 留一個記號，子 session 的 hook 看到記號就不重複記。送出失敗時跑 `advisor.mjs undo --tag <代號>` 撤回這筆。
- 這個 worktree 一分鐘內剛被自動代回過時，script 拒絕並印 `[代號] N 秒前已代回「X」…這次回答沒記也沒送`：不要送，把這行原樣貼出，問使用者這個回答要不要送給子 session 現在的題目；使用者確定才加 `--force` 重跑再送。

## 猜中

回答與預測同選項或同意思算猜中（預測 b、回「b，順便跑測試」算中）；換選項、改寫成別的做法算錯。

## 代回

代回由 worktree-console 的 watcher 做，中控台與本 skill 都不倒數、不看題型猜中率：

1. 預測的 `urgent` 是 `null`、而且有 `brief`（每題一句題目、當前方案、影響範圍，40 字內）時，worktree-console 先把每題記成一件審核項目（`console.mjs review add --by advisor`，有前例時依據寫 `precedentText`），再跑 `node <dir>/scripts/advisor.mjs auto --tag <代號> --path <path>` 記成代回（`source: auto`），最後用 `console.mjs reply --only <代號>` 送出。
2. 送出失敗時 worktree-console 跑 `advisor.mjs undo --tag <代號>` 撤回這筆，題目改上橫條給使用者回。
3. 使用者審完審核單後，worktree-console 對每個代回過的預測跑 `node <dir>/scripts/advisor.mjs verdict --prediction <預測 id> --hit yes|no`：整題的件都通過算猜中，有一件被改算猜錯。本 skill 只用自己的指令寫 `~/.advisor/`，別的程式不直接改這個目錄。

## 代錯了

使用者說「<代號> 代錯了，改成 Y」：

1. `node <dir>/scripts/advisor.mjs override --tag <代號> --answer "Y"`：該題型退回試用、計數歸零，印出題型的新狀態（不用貼）。使用者指明第幾題（「<代號> 第 33 題代錯了」）時加 `--question 33`，改那一題的代回；沒指明就改這個代號最後一題代回。
2. 用 `console.mjs reply --repo "$REPO" -- "<代號> <Y>"` 送出。Y 是上一題的 a、b、c 時，展開成「上一題改選 <字母>：<選項內容>」再送，因為子 session 已經在處理下一步。
3. 該代號不在待回覆清單（子 session 還在執行）時先不送，等 watcher 回報它停下後再用 `reply` 送 Y。

## 門檻

設定在 `~/.advisor/config.json`，每次判斷都重讀，改了立刻生效：

| 鍵 | 預設 | 意思 |
| --- | --- | --- |
| `window` | 8 | 看同題型最近幾題試用預測 |
| `need` | 7 | 其中猜中幾題才開放代回 |
| `missLimit` | 2 | 試用中連續猜錯幾題就重新累積 |
| `overrideLimit` | 1 | 開放後被推翻幾次就退回試用 |

過去被標成範圍與目標或產品行為、因此沒進試用的回答，只回選項字母的由程式拿預測比對、補進該題型的猜中率；帶補充文字的不補算。

`advisor.mjs state` 列出每個題型目前是試用中還是已開放代回。

## 紀錄

- `predictions.jsonl`：Stop hook 的背景預測，每題一筆 `start`（題目原文、worktree、代號、`kind`：`text` 訪談題、`menu` 選單），之後一筆 `done`（答案、理由、題型、原則性類別、前例 id、`urgent` 緊急類別、`brief` 每題的審核卡片、`precedentText` 前例出處）或 `fail`（逾時或無法解析）；交棒重貼同一題時多一筆 `repost`。worktree-console 的專注橫條讀這份顯示建議。
  - 有 `automation.json` 時 `done` 多記幾欄，只供到期報告對帳，代回與建議都不讀：`stage`（`console.mjs stage` 給的階段，叫不到是 `unknown`）與 `stageSource`（判斷依據）、`format`（訪談題／選單／自由提問／批改單）、`keywords`（題目最後 400 字命中的資料、API、權限、客戶這類字）、`change`（0～100，模型估你不照建議回的機率）、`verb`（模型從 `actions` 挑的動作代號，不是動作題是 `null`）、`tier`（`auto`／`batch`／`ask`／`null`，見〈試營運〉）、`flowDir`（這張票的 dev-flow run folder，沒有是 `null`）。
- `free-predictions.jsonl`：自由提問（`kind: free`）的背景預測，格式同上。另存一份是為了不讓專注橫條讀到：自由提問的預測不顯示、不代回，`suggestion` 一律回 `none`，`auto` 拒絕。
- `answers.jsonl`：每次回答一筆，含題目原文（批改單另帶 `format: 批改單`）、子 session 建議、預測（`predictionStatus`：`ready` 有預測、`late` 預測沒趕上、`failed` 預測失敗、`none` 沒有預測）、預測產生時間、實際回答、猜中與否、題型、來源（`console` 中控台回、`tab` 使用者在子 session 分頁回、`auto` 代回、`override` 代錯改正）。只有 `ready` 的試用題算進猜中率。
- 使用者在子 session 分頁直接回答時，本 plugin 的 hook 寫入「上一則題目＋預測＋回答」；上一則不是照出題格式出的題、也不是選單時不寫。試用中的題目由 hook 在背景判定猜中並寫回：回答只有選項字母（`b`、`a、c`）時程式比對，帶補充文字或其他回答才用 `claude -p` 判。hook 在中控台自己的 session、或 `~/.advisor/` 不存在時什麼都不做，從不擋使用者送出、不輸出任何東西。
- `state.json`：各題型目前是試用中還是已開放代回（只供到期報告與 `state` 看猜中率，不決定代回）與本 script 的路徑，每寫一筆回答就更新；worktree-console 讀 `script` 找到本 script。
- `history.jsonl`：過去回答的匯入結果，只供建議與找前例，不算進任何題型的猜中率。
- `reports/trial-<到期日>.md`：試營運的到期報告，見〈試營運〉。

## 匯入過去回答（只需一次，重跑會整份重建）

```
node <dir>/scripts/advisor.mjs import
```

讀 `~/.worktree-console/*.jsonl` 的回答事件，用 sessionId 對回 `~/.worktree-console/transcripts/` 與 `~/.claude/projects/` 的對話紀錄找題目原文，整理成「題目＋子 session 建議＋回答＋題型」。輸出匯入筆數與找不到題目原文的筆數，原樣貼給使用者。

## 歷史回測（只供參考）

使用者說「回測」「看哪些題型準」時跑：

```
node <dir>/scripts/advisor.mjs backtest [--limit 30 | --all] [--type <題型>]
```

- 把匯入的每題遮住答案，只用該題之前就有的資料（子 session 原文與建議、更早的過去回答）讓模型預測，再和真正的回答比對。目標檔只有最新版，可能寫著事後的決定，所以不放進背景。
- 預設平均抽 30 題，`--all` 跑全部；做過的題不重跑。結果存在 `backtest.jsonl`，輸出各題型的回測題數、猜中數與猜中率，原樣貼給使用者。
- 回測結果不改變任何題型的試用狀態與開放門檻；代回仍只看〈門檻〉的真實試用。`state` 也會列出回測結果。
- 模型預設用 `claude -p --model sonnet`（關掉 hook），可用環境變數 `ADVISOR_MODEL` 換模型。

## 試營運

開關是中控台設定目錄的 `automation.json`（`~/.config/worktree-console/`，有設 `WORKTREE_CONSOLE_HOME` 就用它）。檔案不存在或讀不懂時，下面這些都不做，跟沒有試營運時一模一樣：

- 背景預測的 `done` 多記〈紀錄〉列的欄位。模型多回兩欄：`change` 與 `action`；沒回照樣算預測成功，欄位記 `null`。
- `tier` 的分法：`action` 在 `actions.auto`／`actions.batch`／`actions.ask` 哪一張表就是哪一級；表上沒有的代號一律 `ask`；沒有動作但題目命中不可逆的關鍵字網是 `batch`；其餘 `null`。
- `trial.predictFree` 是 `true` 時，最後回覆不是出題格式也不是選單、但在程式碼區塊、引用框、表格以外有一行帶「？」或「?」，也在背景預測，記成 `kind: free`。使用者在子 session 分頁或在中控台回這題時照樣記下回答。
- 每一題有預測的回答都判猜中與否：只回選項字母的由程式比，其他在背景用模型判。〈使用者在中控台回答〉要帶 `--hit` 的題照舊要帶；不要求的題改在背景判，不擋送出。判定結果不影響題型狀態。

`automation.json` 的格式：

```json
{
  "version": 1,
  "trial": { "from": "2026-10-30", "until": "2026-11-13", "predictFree": true },
  "batch": { "enabled": true },
  "actions": { "auto": ["local-commit", "rebase"], "batch": ["delete-remote-branch", "merge"], "ask": ["production", "credentials"] }
}
```

試營運開始前跑一次補判，把還沒判的舊回答判完（試用題留給〈watcher 回報之後〉的 `judge`）：

```
node <dir>/scripts/advisor.mjs judge-backlog
```

到期報告由 script 照紀錄產生，不叫模型：

```
node <dir>/scripts/advisor.mjs trial-report [--final] [--from YYYY-MM-DD] [--until YYYY-MM-DD] [--out <路徑>]
```

- 期間預設照 `trial.from`、`trial.until`；只帶 `--until` 時從 14 天前算起。不帶 `--final`／`--out` 印在畫面上；`--final` 寫進 `~/.advisor/reports/trial-<until>.md` 並印路徑，檔案已存在就只印路徑、不重寫；`--out` 寫到指定路徑。
- 固定四段：結論、怎麼調整流程、下一步、要你決定的事；附錄列出碰到資料或 API 的訪談題自動代回，每題寫代回了什麼、之後有沒有被推翻；另一段附錄列出每一題被推翻的自動代回與推翻原因。每條建議都附數字與要改的設定。
- 覆蓋率＝期間內中控台事件紀錄（`~/.worktree-console/<日期>.jsonl`）裡等人的停下，有幾成有預測；判定率＝你回的有預測題，有幾成判了猜中與否。任一不到 90%／95% 就寫「記錄不完整」。
- 安全區：不在規劃中、題目沒碰資料／API／權限／客戶這類字、不是第二三級動作、有前例的題。有答案的不到 100 題寫「樣本不足」建議延長一週；已延長兩次就照現有資料下結論並註明樣本小。猜中 95% 以上建議第 3 階段開放。
- 推翻：自動代回後 48 小時內，你說了「代錯了」、這張票的 dev-flow ledger 記了 `reopen`、記了改掉同一題（同一個「第 N 題」、答案和代回不同，或寫了要改；只照代回的答案記下的不算）的 `goal-change`、或你在同一個子 session 接下來兩則回答的前 60 個字裡有「改回」「重做」「不對」「不太對」「代錯」「作廢」「重新檢視」。推翻率只算代回滿 48 小時的題，未滿的另外註明有幾題已被推翻。某題型推翻率超過 5% 建議收回代回，5% 以下保留；只被推翻 1 題時不直接建議收回，附那一題列進〈要你決定的事〉。報告判到的推翻不會讓題型退回試用，只有「代錯了」會。
- 規劃題（階段是規劃中）裡，改答機率 50 以上抓到九成以上沒猜中的題、而且攔下的題不到八成時，建議把改答機率低於 50 的規劃題也放進第 3 階段的代回範圍。
