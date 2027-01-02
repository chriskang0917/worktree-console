# Rex 模式

`<base>` 是 worktree-console 的 base directory。Rex 是終端機程式，指令是 `rex`。中控台在 Rex 的分頁裡開就是 Rex 模式，只管 Rex 裡的 session，不碰 herdr、Herdr app 與 Orca。

Rex 的稱呼和這裡其他文件的對照：Rex session＝工作區，window＝分頁，block＝分頁裡的一格終端機。

## 怎麼偵測

只看環境變數，沒有設定檔，由上往下第一個成立的為準：

| 環境 | 模式 |
| --- | --- |
| `TERM_PROGRAM=rex` 而且有 `REX_BLOCK` | Rex（就算殘留 `HERDR_ENV=1`） |
| `HERDR_ENV=1` | herdr |
| 有 `HC_TERMINAL_ID` | Herdr app |
| 有 `ORCA_TERMINAL_HANDLE` | Orca |
| 都沒有 | 腳本報「worktree-console 只支援 Orca、herdr 與 Herdr app，以及 Rex」 |

只有 `REX_BLOCK` 不算 Rex：在 Rex 裡開 herdr 時，herdr 的分頁也會帶著它。規則寫在 `hooks/terminal-env.mjs`，腳本、各個 hook 與專注橫條都用這一份。

Rex 沒開、`rex` 叫不到、回應逾時或讀到不完整的清單（清單裡沒有中控台自己的分頁）時，腳本報 `[console] rex-unreachable` 並停下，不改用別的工具，也不會把 Rex 叫起來。

## 啟動檢查（取代 SKILL.md 第 1 步）

`rex --autostart=false ls --json` 成功才繼續，失敗就停下回報（多半是 Rex 沒開）。其餘啟動步驟照 SKILL.md；Linear 一律用 `<base>/scripts/linear.mjs`，規則同 `herdr.md`〈開工〉。

中控台在哪個 Rex session 開就留在哪，只把自己的分頁命名為 `console`。建議使用者先開一個叫 `console` 的 Rex session，在那裡開中控台：`rex new console`。

## 跟 herdr 不同的地方

狀態判斷、⚠️ session 異常、repo 名單、票號自記、暫存 session、新 worktree 的位置都照 `herdr.md`。不同的只有下表：

| 項目 | Rex 模式 |
| --- | --- |
| 代號 | 子 session 的 handle 是完整的 block 編號（`block:` 開頭）。`send --terminal`、`--from` 只收完整編號，不收尾碼與標籤 |
| 新分頁放哪個 Rex session | 標籤等於 repo 資料夾名的那個；沒有就新建；同名有好幾個就用編號最小的。repo 剛好叫 `console` 時用 `console-repo`，不開進中控台那個 |
| 分頁名稱與畫面 | 每個新分頁都有名稱（session 名稱或代號），使用者正在看的分頁不會被換掉。只有中控台開的、還是 Rex 預設名稱的分頁會補名稱，使用者自己的分頁不改名 |
| 對話紀錄 | 開 claude 時用 `--session-id` 指定並記在 `~/.config/worktree-console/rex-sessions.json`；子 session `/clear` 後換成 console-log hook 登記的那份（兩份取最近寫入的） |
| 狀態 | Claude Code 自己回報給 Rex。任何一個子代理在等授權就算 🔐；Rex 說執行中、但畫面上開著授權或選單時，以畫面為準 |
| 送文字 | 逐字打進去再按 Enter，不用貼上（長 `/goal` 貼上會被收起來，不會執行）。卡在選單、授權、狀態不明或讀不到畫面時不送並說原因；按 Enter 前再查一次，這時才跳出授權就不按，回 `字已在輸入框，沒有按 Enter` |
| 中控台自己的分頁 | 不送字、不按鍵、不關。只有 watcher 的 `/remote-control` 例外 |
| 關閉 | 一格一格關，整個分頁都關完分頁才消失；同分頁裡別的 worktree 那格留著。只關在那個 worktree 裡跑的 claude 與中控台開的分頁，使用者自己開的 shell 留著 |
| 交棒與搬移 | 手動與自動交棒都在舊分頁所在的 Rex session 開新分頁（沿用名稱、同一個 `--permission-mode`），全部成功才關舊分頁。`move` 在目標 Rex session 開新分頁 `--resume` 同一段對話，新分頁就緒才關舊分頁 |
| 試跑紀錄 | `herdr-audit.jsonl` 的狀態與人工誤判多帶 `terminal: "rex"` |

〈指揮〉裡寫 `orca terminal …` 的步驟在 Rex 模式改成：讀畫面 `rex capture -s <block> -b <block> --trim`、送按鍵 `rex send-key -s <block> -b <block> <鍵>`（`enter`、`esc`、數字）、開 claude 分頁 `console.mjs open`。每個 `rex` 指令的 `-s` 與 `-b` 都帶同一個完整編號：只帶 `-b` 會找不到別的 Rex session 裡的分頁，都不帶就會作用在中控台自己的分頁。不用 `rex kill`。

`未開工：新分頁沒就緒` 時用 `rex capture` 看畫面：`timeout` 多半停在信任資料夾，游標預設在「No, exit」，所以先送 `down`、再送 `enter`（分兩個 `rex send-key`），看到輸入框後再送首則指令；`exited` 是 claude 一開就結束了。

## 指令

與 `herdr.md`〈指令〉相同（`start`、`open`、`move`、`misjudge` 都能用），`start` 一樣要帶 `--dir`。
