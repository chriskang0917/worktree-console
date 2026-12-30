# Advisor

給中控台用。所有紀錄、門檻判斷、前例查找都由 script 做（`<base>` 是 worktree-console skill 的 base directory）：

```
node <base>/scripts/advisor.mjs <指令> …
```

紀錄資料夾由 script 決定：搬過家的用 `~/.worktree-console/advisor/`，還沒搬的照舊用 `~/.advisor/`。中控台不自己改這個目錄的檔案。沒有紀錄資料夾就是還沒開啟：不預測、不代回，使用者要用時跑 `node <base>/scripts/advisor.mjs init` 建立。

## 中控台開啟時

中控台 prompt 叫你讀本檔時，讀完就好，不跑任何 `advisor.mjs` 指令；`<base>` 就是已經載入的 worktree-console skill 的 base directory。其他段落照〈用到才讀〉在要用時用 Read 讀。

## 用到才讀

| 時機 | 讀 `<base>/references/` 的 | 段落 |
| --- | --- | --- |
| watcher 回報 💬 文字題、選單題或 ⏸ 回覆完畢，要給建議 | `advisor-suggest-and-auto-reply.md` | 〈界線（其餘）〉〈背景預測（Stop hook）〉〈watcher 回報之後（每題一段）〉 |
| 代回、代回送出失敗、審完審核單寫回 `verdict` | `advisor-suggest-and-auto-reply.md` | 〈代回〉 |
| 使用者在中控台回答某個代號的題目 | `advisor-console-answer.md` | 〈使用者在中控台回答〉〈猜中〉 |
| 使用者說「<代號> 代錯了，改成 Y」 | `advisor-console-answer.md` | 〈代錯了〉 |
| 匯入過去回答 | `advisor-records-and-trial.md` | 〈匯入過去回答（只需一次，重跑會整份重建）〉 |
| 看題型猜中率（`state`）、改門檻 | `advisor-records-and-trial.md` | 〈門檻〉 |
| 「回測」「看哪些題型準」 | `advisor-records-and-trial.md` | 〈歷史回測（只供參考）〉 |
| 要把紀錄從 `~/.advisor/` 搬過來 | `advisor-records-and-trial.md` | 〈搬紀錄〉 |
| 試營運、`automation.json`、補判、到期報告、紀錄檔格式 | `advisor-records-and-trial.md` | 〈試營運〉〈紀錄〉 |

## 界線

- 代回只能用 worktree-console 的 `console.mjs reply` 送出；不用任何其他方式把字送進子 session。
- 🔐 等你授權：不建議、不代回、不跑 `advisor.mjs` 的任何指令，背景也不預測。
- ⏸ 回覆完畢：只建議，從不代回。
