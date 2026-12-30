# 中控台回答與代錯了

`<base>` 是 worktree-console skill 的 base directory。

## 使用者在中控台回答

使用者回某個代號的題目（`6923 b`、`6923 照建議` 展開後的內容等），有沒有專注模式都一樣，在照 worktree-console〈指揮〉送出之前先跑：

```
node <base>/scripts/advisor.mjs answer --tag <代號> --path <path> --answer "<使用者的回答原文>" [--hit yes|no]
```

- `path` 用 `console.mjs resolve` 取。script 自己找 Stop hook 替這題記的預測，把題目原文、題型、預測一起記下。
- 預測還沒好就回答的那筆記成「預測沒趕上」，不算進任何題型的猜中率。
- 有預測可比的題目（試用中的題型）：回答只有選項字母時 script 自己比對；帶補充文字或其他回答時 script 會拒絕並印出預測，照〈猜中〉判斷後帶 `--hit` 重跑。
- 先記錄再送出：script 會替該 worktree 留一個記號，子 session 的 hook 看到記號就不重複記。送出失敗時跑 `advisor.mjs undo --tag <代號>` 撤回這筆。
- 這個 worktree 一分鐘內剛被自動代回過時，script 拒絕並印 `[代號] N 秒前已代回「X」…這次回答沒記也沒送`：不要送，把這行原樣貼出，問使用者這個回答要不要送給子 session 現在的題目；使用者確定才加 `--force` 重跑再送。

## 猜中

回答與預測同選項或同意思算猜中（預測 b、回「b，順便跑測試」算中）；換選項、改寫成別的做法算錯。

## 代錯了

使用者說「<代號> 代錯了，改成 Y」：

1. `node <base>/scripts/advisor.mjs override --tag <代號> --answer "Y"`：該題型退回試用、計數歸零，印出題型的新狀態（不用貼）。使用者指明第幾題（「<代號> 第 33 題代錯了」）時加 `--question 33`，改那一題的代回；沒指明就改這個代號最後一題代回。
2. 用 `console.mjs reply --repo "$REPO" -- "<代號> <Y>"` 送出。Y 是上一題的 a、b、c 時，展開成「上一題改選 <字母>：<選項內容>」再送，因為子 session 已經在處理下一步。
3. 該代號不在待回覆清單（子 session 還在執行）時先不送，等 watcher 回報它停下後再用 `reply` 送 Y。
