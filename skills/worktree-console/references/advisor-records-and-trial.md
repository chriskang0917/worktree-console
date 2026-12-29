# 紀錄與試營運

`<base>` 是 worktree-console skill 的 base directory。

## 門檻

設定在紀錄資料夾的 `config.json`，每次判斷都重讀，改了立刻生效：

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
- 使用者在子 session 分頁直接回答時，本 plugin 的 hook 寫入「上一則題目＋預測＋回答」；上一則不是照出題格式出的題、也不是選單時不寫。試用中的題目由 hook 在背景判定猜中並寫回：回答只有選項字母（`b`、`a、c`）時程式比對，帶補充文字或其他回答才用 `claude -p` 判。hook 在中控台自己的 session、或沒有紀錄資料夾時什麼都不做，從不擋使用者送出、不輸出任何東西。
- `state.json`：各題型目前是試用中還是已開放代回（只供到期報告與 `state` 看猜中率，不決定代回），每寫一筆回答就更新；沒有程式靠它找 script 的路徑。
- `history.jsonl`：過去回答的匯入結果，只供建議與找前例，不算進任何題型的猜中率。
- `reports/trial-<到期日>.md`：試營運的到期報告，見〈試營運〉。

## 搬紀錄

紀錄從 `~/.advisor/` 搬到 `~/.worktree-console/advisor/`，只在使用者說要搬時跑，沒有程式會自動搬：

```
node <base>/scripts/advisor.mjs migrate --dry-run
node <base>/scripts/advisor.mjs migrate
```

- `--dry-run` 只列出要搬的檔、行數與有沒有撞名，不寫任何東西。
- `migrate` 是複製：逐檔印「舊 N 行、新 N 行」並逐行比對，全部相同才切換；對不上就照舊用 `~/.advisor/`。`~/.advisor/` 不改也不刪。
- 安裝中的 agent-skills 還帶著舊 hook 時拒絕搬，並印出是哪一份。
- 搬完後還開著的舊 session 會繼續寫進 `~/.advisor/`，下次讀紀錄時自動補進來，每行只補一次。
- 搬過去的紀錄只留本機：自己的 git 庫一天最多備份一次，沒有遠端。

## 匯入過去回答（只需一次，重跑會整份重建）

```
node <base>/scripts/advisor.mjs import
```

讀 `~/.worktree-console/*.jsonl` 的回答事件，用 sessionId 對回 `~/.worktree-console/transcripts/` 與 `~/.claude/projects/` 的對話紀錄找題目原文，整理成「題目＋子 session 建議＋回答＋題型」。輸出匯入筆數與找不到題目原文的筆數，原樣貼給使用者。

## 歷史回測（只供參考）

使用者說「回測」「看哪些題型準」時跑：

```
node <base>/scripts/advisor.mjs backtest [--limit 30 | --all] [--type <題型>]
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
node <base>/scripts/advisor.mjs judge-backlog
```

到期報告由 script 照紀錄產生，不叫模型：

```
node <base>/scripts/advisor.mjs trial-report [--final] [--from YYYY-MM-DD] [--until YYYY-MM-DD] [--out <路徑>]
```

- 期間預設照 `trial.from`、`trial.until`；只帶 `--until` 時從 14 天前算起。不帶 `--final`／`--out` 印在畫面上；`--final` 寫進紀錄資料夾的 `reports/trial-<until>.md` 並印路徑，檔案已存在就只印路徑、不重寫；`--out` 寫到指定路徑。
- 固定四段：結論、怎麼調整流程、下一步、要你決定的事；附錄列出碰到資料或 API 的訪談題自動代回，每題寫代回了什麼、之後有沒有被推翻；另一段附錄列出每一題被推翻的自動代回與推翻原因。每條建議都附數字與要改的設定。
- 覆蓋率＝期間內中控台事件紀錄（`~/.worktree-console/<日期>.jsonl`）裡等人的停下，有幾成有預測；判定率＝你回的有預測題，有幾成判了猜中與否。任一不到 90%／95% 就寫「記錄不完整」。
- 安全區：不在規劃中、題目沒碰資料／API／權限／客戶這類字、不是第二三級動作、有前例的題。有答案的不到 100 題寫「樣本不足」建議延長一週；已延長兩次就照現有資料下結論並註明樣本小。猜中 95% 以上建議第 3 階段開放。
- 推翻：自動代回後 48 小時內，你說了「代錯了」、這張票的 dev-flow ledger 記了 `reopen`、記了改掉同一題（同一個「第 N 題」、答案和代回不同，或寫了要改；只照代回的答案記下的不算）的 `goal-change`、或你在同一個子 session 接下來兩則回答的前 60 個字裡有「改回」「重做」「不對」「不太對」「代錯」「作廢」「重新檢視」。推翻率只算代回滿 48 小時的題，未滿的另外註明有幾題已被推翻。某題型推翻率超過 5% 建議收回代回，5% 以下保留；只被推翻 1 題時不直接建議收回，附那一題列進〈要你決定的事〉。報告判到的推翻不會讓題型退回試用，只有「代錯了」會。
- 規劃題（階段是規劃中）裡，改答機率 50 以上抓到九成以上沒猜中的題、而且攔下的題不到八成時，建議把改答機率低於 50 的規劃題也放進第 3 階段的代回範圍。
