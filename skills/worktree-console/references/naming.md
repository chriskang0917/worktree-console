# 名稱

`<base>` 是 worktree-console 的 base directory。

## 名稱

中控台開的每個 session 都有名稱：開 claude 時一律帶 `claude --name <名稱>`（正式開工、暫存 session、臨時分頁、`open`、`move`、需求訪談交棒、自動交棒都一樣；Orca 用 `orca worktree create` 開的 session 改由 watcher 在它停下時送 `/rename`），herdr 模式的分頁也一律有名稱，中控台自己的分頁叫 `console`。名稱沒另外給時就是它的代號（票號、暱稱或 branch）。

- 使用者可以在開工或開暫存 session 時給名稱（例如「PROJ-123 開工，名稱 login-fix」「問：README 在講什麼？名稱 docs」），開了之後用「<代號> 改名 <名稱>」改（跑 `console.mjs rename`，輸出逐字轉貼）。沒給名稱就照舊由中控台取暱稱。
- 名稱只收英文小寫、數字、`-`，2～20 字元，不能和既有名稱、任何代號（含票號）或 repo 名稱重複；名稱同時是指揮用的代號，所以不合格式或撞名一律拒絕並印原因（大寫、中文、空白、21 字元都會被拒絕）。
- 有名稱的 session，看板、專注橫條、待回覆清單、回報都顯示名稱，不顯示票號，也不加 repo；票號只出現在「詳情」的 `票號：` 一行。打名稱或原本的票號都指揮得到它。
- herdr 模式：watcher 每一輪會替名稱還是純數字、裡面有 claude 在跑的分頁補上名稱（有使用者名稱用名稱，否則有票號用票號，再不然用 branch 或資料夾名），已經有非數字名稱的分頁不改；中控台自己的分頁改成 `console`。Orca 模式不改分頁名稱。

沒票也沒暱稱的 worktree（同票同 repo 有多個 worktree 時括號裡那段也是）由中控台替它取暱稱：`board`、`after-send`、watcher 回報最後出現 `待取暱稱：<branch>（<repo>）、…` 時，這一輪先替每個 branch 取一個 3～5 個英文小寫字母、念得出意思的暱稱（例如 `feat/backend-api-request-comment` → `cmnt`），用 `console.mjs nickname` 存下（撞名就換一個再存），不必告訴使用者，存好再處理其他事。暱稱存在 `~/.config/worktree-console/nicknames.json`，之後看板、卡片、回報、`/focus-show` 都用它當代號（同票同 repo 是 `<票號>(<暱稱>)`），不加 repo 前綴；還沒取名前代號是拿掉類型前綴、截到 8 格加「…」的 branch（例如 `backend…`）。指揮時打暱稱、截短代號或完整 branch 名稱都認得。

中控台之間互相排除：每個中控台跑 `board` 時會把自己的 Orca 分頁登記在 `~/.config/worktree-console/consoles.json`，登記過的分頁不上看板、不被回報；分頁關掉後自動除名。正在自動交棒的舊 session（寫交棒說明起）與新 session（確認接手前）同樣不上看板、不被回報。
