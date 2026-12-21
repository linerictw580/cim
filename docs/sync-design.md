# 使用者層級設定跨裝置同步 — 設計規格 v2

CIM 內建的「同步」功能：把使用者層級的 Claude Code 設定（`~/.claude`）以**私有 git repo**
為傳輸層，在多台裝置間**雙向**同步；並以**profile（設定組）**區分「所有裝置共用」與
「僅部分裝置使用」（例：工作用設定只套用到公司桌電與公司筆電，不套用到家裡的電腦）。

本文件為實作的單一事實來源（single source of truth）。分階段實作，逐 stage commit。

> **v1 → v2**：v1（2026-07 實作 Stage 1–4）採「shared + 單一裝置 overlay」兩層模型與分開的推送 / 拉取。
> 2026-12 重新檢討後改為 v2，主要原因：
> 1. 兩層模型無法表達「部分裝置共用」（公司桌電 + 筆電），只能在每台裝置目錄各放一份，改一次要改多處。
> 2. 本機修改無法偵測（managed 清單只記路徑），雙向同步與衝突處理無從做起。
> 3. 依賴 git merge 處理衝突，push 被拒時本機 clone 會卡在分歧狀態。
> 4. `settings.json` 整檔同步，內含機器特定路徑（hook 指令寫死 `C:\Users\<名稱>`）。
> 5. 掃描會把 Claude 帳號同步的 `skills/synced/` 當成可推送單元，與官方機制互相干擾。
>
> v2 為重建，不相容 v1 repo 格式（v1 repo 由 CIM 引導重新初始化，見 §9）。

---

## 1. 目標與非目標

**目標**
- 在任一台裝置修改 / 新增設定（例：優化某個 skill、新增 skill），按一下「同步」即可帶到其他裝置；
  其他裝置按「同步」即取得。
- 以使用者自訂的 profile 分組：每個設定項目屬於一個 profile，每台裝置訂閱若干 profile。
- 全程安全：機密與機器特定檔案永不離開本機；覆寫 / 刪除本機檔案前一律備份；刪除需確認。

**非目標（v2）**
- 不同步 MCP 使用者層級設定（存於 `~/.claude.json`，混雜 token/trust）。
- 不同步 plugin 安裝狀態（`plugins/` 目錄）；`enabledPlugins` 鍵可隨 settings 同步，但不代為安裝。
- 不同步對話 / session 歷史（`~/.claude/projects/` 等）。
- 不同步 Claude 帳號層級同步下來的 skills（`skills/synced/`，由 Claude Code 自行管理）。
- 不自動同步：v2 只有手動「同步」按鈕（後續可加「開啟 CIM 時檢查並提示」，但不自動套用）。
- 不做內容端對端加密（以「私有 repo + 白名單」為安全邊界）。
- 不做單一裝置專屬層；需要時建立一個只有該裝置訂閱的 profile 即可。

---

## 2. Profile 模型

> **用語**：介面、錯誤訊息與同步 repo 的 commit 訊息一律稱為「**群組**」，較直覺；
> 程式碼、本文件、repo 目錄（`profiles/`）與 manifest 欄位沿用 `profile`，資料格式不變。

| | `common` | 自訂 profile（例：work、home） |
|---|---|---|
| 存在 | 內建，永遠存在 | 使用者自行新增 |
| 改名 / 刪除 | 不可 | 可改名；刪除僅限 profile 內已無任何項目 |
| 裝置訂閱 | 每台裝置**自動訂閱**、不可取消 | 每台裝置各自勾選，可訂閱多個 |

- 每個 profile 有不可變的 `id`（建立時產生，作為 repo 目錄名）與可自由修改的 `label`。
  改名只改 `label`，不搬動 repo 內任何檔案。`common` 的 id 固定為 `common`。
- **每個同步單元（§4）只屬於一個 profile。** 因此一台裝置即使同時訂閱多個 profile，
  也不會出現同名項目互相覆蓋，不需要覆寫順序。
- 某台裝置「生效」的設定 = 它訂閱的所有 profile（含 common）內的單元聯集。
- 範例：公司桌電、公司筆電訂閱 `common + work`；家裡各台訂閱 `common + home`。

**整檔單元的分組建議**：`CLAUDE.md` 是單一單元，只能整份屬於一個 profile。若需要「通用指示 + 工作專用指示」，
把工作專用的部分寫成 `~/.claude/rules/<name>.md` 並指派給 work profile。Claude Code 會自動載入使用者層級的
`rules/*.md`（無 `paths:` frontmatter 時於 session 啟動載入），不需要在 `CLAUDE.md` 中 import。
（來源：https://code.claude.com/docs/en/memory.md 的 User-level rules）

---

## 3. Repo 佈局

```
<private-repo>/
  cim-sync.json                 # manifest（§3.1）
  README.md
  profiles/
    common/
      CLAUDE.md
      settings.json             # 只含「指派給 common」的 settings 頂層鍵（§6）
      skills/<name>/…
      hooks/notify.ps1
      cim-docs/<name>…          # CIM 自訂目錄（§4）
    <workId>/
      settings.json
      skills/<name>/…
    <homeId>/
      …
```

**單元屬於哪個 profile，由「它在哪個 `profiles/<id>/` 底下」決定**，manifest 不重複記錄，
避免 manifest 與實際檔案不一致。若同一單元同時出現在兩個 profile（手動修改 repo 或極端競態），
視為錯誤並提示使用者擇一。

### 3.1 manifest：`cim-sync.json`

```json
{
  "schemaVersion": 2,
  "profiles": [
    { "id": "common", "label": "通用", "builtin": true },
    { "id": "p-k3x9", "label": "工作" }
  ],
  "devices": [
    { "id": "workDesktop", "label": "workDesktop", "profiles": ["p-k3x9"] }
  ],
  "ignored": ["settings.json#remoteControlAtStartup", "skills/scratch"]
}
```

- `devices[].profiles`：該裝置訂閱的自訂 profile（common 隱含，不列出）。只由該裝置自己修改。
- `ignored`：使用者明確標為「不同步」的單元路徑。全域生效（單元路徑在所有裝置上指同一個東西），
  之後掃描到不會再詢問。

---

## 4. 同步單元與白名單

「單元」是同步、比對、指派 profile 的最小粒度：

| 單元路徑 | 來源 | 類型 |
|---|---|---|
| `CLAUDE.md` | 整檔 | file |
| `keybindings.json` | 整檔 | file |
| `settings.json#<key>` | `settings.json` 的**每個頂層鍵** | key |
| `skills/<name>` | 目錄下每個子項目 | dir / file |
| `agents/<name>` | 同上 | dir / file |
| `commands/<name>` | 同上 | dir / file |
| `output-styles/<name>` | 同上 | dir / file |
| `rules/<name>` | 同上 | dir / file |
| `hooks/<name>` | 同上（hook 腳本檔；hook 定義在 `settings.json#hooks`） | dir / file |
| `themes/<name>` | 同上 | dir / file |
| `workflows/<name>` | 同上 | dir / file |
| `cim-docs/<name>` | 同上（CIM 自訂目錄，見下方說明） | dir / file |

白名單以外一律不碰。

**`cim-docs/`**：不是 Claude Code 的內建目錄，Claude Code 不會自動載入裡面的內容，純粹讓使用者放
需要跨裝置同步的全域文件（例：說明自己各專案架構的知識文件）。底下結構由使用者自由分類；
與其他目錄相同，第一層每個子項目是一個單元，資料夾單元整包同步、子目錄層數不限。
要讓 Claude 讀取，由使用者在 `~/.claude/CLAUDE.md` 以一般文字寫路徑與使用時機
（刻意不用 `@` 引用，避免每次對話都整份載入）；CIM 不產生也不維護這份索引。
命名為 `cim-docs` 而非 `docs`，避免與 Claude Code 將來可能使用的目錄名稱相撞。

**空目錄不是單元**：不含任何檔案的目錄（包括只有空子目錄的目錄）視同不存在，不掃描、hash 為 ∅。
git 不記錄空目錄，若把空目錄當成單元，推送後 repo 中不會有它，下次同步會被誤判為「遠端刪除」。

**檔案大小上限**：單元內任一檔案超過 **5 MB**，該單元標為錯誤、不參與同步（不推送、不拉取、不刪除），
並顯示是哪個檔案過大。檔案一旦推送，即使之後刪除也會永久留在 git 歷史中、撐大 repo；
GitHub 對單一檔案在 50 MB 警告、100 MB 拒絕。只檢查本機內容，不限制檔案類型。

**排除清單**（即使在白名單目錄底下也不納入；並作為寫入前的硬性防呆）：
- 名稱以 `.` 開頭的項目（含 `skills/.trash`）。
- `skills/synced`：Claude 帳號層級同步的 skills。官方文件明示 Claude Code「只下載、從不上傳」，
  本機修改會被覆寫；`synced` 為保留名稱。可用 settings 的 `syncClaudeAiSkills` 開關控制。
  （來源：https://code.claude.com/docs/en/skills.md 的 Synced skills）
- `NEVER_SYNC`：`.credentials.json`、`settings.local.json`、`CLAUDE.local.md`、`projects/`、
  `history` / `history.jsonl`、`todos/`、`shell-snapshots/`、`statsig/`、`plugins/`。
  另 `~/.claude.json`（含 token/trust/MCP）位於 `.claude` 之外，掃描不會觸及。

---

## 5. 雙向同步演算法

### 5.1 本機同步狀態

每台裝置在 `userData/sync-state.json` 記錄每個單元「上次同步成功時的內容 hash」（基準 B）：

```json
{ "units": { "skills/release": "sha256:…", "settings.json#theme": "sha256:…" } }
```

hash 一律以 **repo 形式**計算（即已套用 §6.2 路徑範本化、settings 鍵以穩定排序序列化），
讓本機與 repo 可直接比對：
- 檔案：sha256(bytes)。
- 目錄：sha256(排序後每個檔案的「相對路徑 + bytes」)。不含任何檔案的目錄 hash 為 ∅（§4）。
- settings 鍵：sha256(鍵值以穩定鍵序序列化的 JSON)。

### 5.2 三方比對

一次「同步」的流程：

1. **對齊遠端**：`git fetch` 後 `git reset --hard origin/<branch>` + `git clean -fd`。
   本機 clone 完全由 CIM 管理，不保留任何未推送狀態；**CIM 不做 git merge，也就不會有 git 衝突**。
   fetch 失敗（離線、認證）→ 中止並顯示 git 錯誤。
2. **計算**：對每個單元取 L（本機 hash，不存在為 ∅）、R（repo hash）、B（基準），
   以及它在 repo 中屬於哪個 profile。
3. **預覽**：列出所有動作，自動動作直接列出，需要決定的項目等使用者選擇。
4. **套用**（§5.3）。

**單元屬於本機訂閱的 profile 時：**

| 情況 | 判定 | 動作 |
|---|---|---|
| L = R | 已同步 | 無（更新 B = L） |
| B = ∅，L = ∅，R ≠ ∅ | 遠端新增 | 自動拉取 |
| B = ∅，L ≠ ∅，R ≠ ∅，L ≠ R | 兩邊各自新增同名 | **衝突** |
| L = B，R ≠ B，R ≠ ∅ | 遠端修改 | 自動拉取 |
| L ≠ B，R = B，L ≠ ∅ | 本機修改 | 自動推送 |
| L = B，R = ∅ | 遠端刪除 | **刪除確認**（刪本機 / 保留並重新推送） |
| L = ∅，R = B | 本機刪除 | **刪除確認**（從 repo 刪除 / 從 repo 還原到本機） |
| 其他（L ≠ B 且 R ≠ B 且 L ≠ R） | 兩邊都改了（含一邊刪、一邊改） | **衝突** |

**單元不屬於本機訂閱的 profile 時：**

| 情況 | 動作 |
|---|---|
| repo 中屬於其他 profile、本機有同名、B = ∅ | 標示「名稱已被 <profile> 使用」，不動作 |
| B ≠ ∅（曾經同步過，現在 profile 改了 / 本機取消訂閱 / 被移出 repo）且 L = B | **刪除確認**（刪本機 / 保留為本機項目） |
| 同上但 L ≠ B（本機有修改） | 同上，另標示「本機有修改」 |
| 在 `ignored` 中 | 略過 |
| 不在 repo、B = ∅、L ≠ ∅ | **新項目**：選擇 profile 或「不同步」（加入 `ignored`） |

衝突的選項：**保留本機**（推送覆蓋 repo）/ **保留遠端**（拉取覆蓋本機，先備份）。
v2 不做內容層級的自動合併。

**目前版本不認得的單元路徑**：`sync-state.json` 裡可能有新版 CIM 才支援的單元
（例：較新版本把 `cim-docs/` 加入白名單並同步過，之後這台改用舊版本）。認得的路徑只有三種：
`settings.json#<key>`、整檔單元（`CLAUDE.md` 等）、白名單目錄下剛好一層的 `<目錄>/<名稱>`；其他一律**不比對、不列出**，
其基準 B 原封不動保留。原因：舊版本掃描 repo 時看不到這類單元（R = ∅），本機卻能用路徑算出 L = B，
若照判定表會變成「遠端刪除」，使用者可能因此選「刪除本機」而刪掉實際存在的檔案。
保留 B 則是為了之後升級到認得它的版本時，不會因 B = ∅ 被誤判為「兩邊各自新增同名」的衝突。

### 5.3 套用與重試

1. 依決策把要拉取的單元寫入 `~/.claude`（覆寫 / 刪除前先備份，§7）。
2. 把要推送的單元寫入 repo 工作目錄 `profiles/<id>/…`；更新 manifest。
3. 有變更才 `git commit` + `git push`。
4. push 成功 → 更新 `sync-state.json` 的 B；記錄 `lastSyncAt`。目前版本不認得的單元路徑（§5.2）保留原本的 B。
5. push 被拒（其他裝置剛推送）→ **不更新 B**，回到步驟 1 重新計算。因為 B 未更新：
   已寫入本機的拉取在下一輪判定為「L = R 已同步」；尚未推送成功的本機修改仍判定為「本機修改」。
   自動重試最多 3 次。重算時若使用者已做的某個決定與新判定不符（例如其他裝置剛推送了同名項目），
   立即中止且不寫入，要求使用者重新檢查；新出現但尚未決定的項目只會略過，下次再詢問。

此流程是**冪等**的：任何一步中斷，下次同步都能從實際狀態重新推導，不會卡死。

### 5.4 變更 profile 歸屬

在項目管理中把單元從 profile A 改到 B = 在 repo 中把檔案從 `profiles/A/` 移到 `profiles/B/`。
其他裝置同步時自然得到正確結果：訂閱 B 的裝置會拉到它；只訂閱 A 的裝置走「不屬於本機訂閱
profile 且 B ≠ ∅」→ 刪除確認。

---

## 6. `settings.json`

### 6.1 鍵級單元

- 每個頂層鍵是一個單元 `settings.json#<key>`，各自指派 profile 或不同步。
- repo 中 `profiles/<id>/settings.json` 只含指派給該 profile 的鍵。
- 拉取時只改寫對應的鍵，**保留本機其他鍵**（包含未同步的、被 ignored 的）與原本的鍵順序。
- 本機 `settings.json` 不是合法 JSON → 所有 settings 單元標為錯誤並略過，不覆寫。

### 6.2 路徑範本化

不同電腦的使用者名稱可能不同，`hooks` 等鍵中寫死的 `C:\Users\<名稱>` 會在其他電腦失效。

- **推送時**：settings 鍵值中的字串，若包含本機 home 路徑（不分大小寫；`\` 與 `/` 兩種寫法）
  → 替換為 `{{HOME}}`。
- **拉取時**：把 `{{HOME}}` 換回該機器的 home 路徑（沿用原本的分隔符號寫法）。
- 範圍僅限 settings 鍵值。其他檔案（腳本、CLAUDE.md）不做替換。

**為何不改用環境變數**：官方文件只記載 `${CLAUDE_PROJECT_DIR}`、`${CLAUDE_PLUGIN_ROOT}` 等佔位符，
沒有指向家目錄或 `~/.claude` 的可攜變數；`$HOME` / `~` 是否展開取決於執行 hook 的 shell
（Windows 上為 Git Bash，未安裝時為 PowerShell），且 exec 形式（有 `args`）完全不展開。
因此由 CIM 在同步時替換最可靠，不要求使用者改寫既有設定。
（來源：https://code.claude.com/docs/en/hooks.md 的 command / shell 欄位）

---

## 7. 安全與備份

- **白名單 + 排除清單**：機密（OAuth token）、`*.local`、session 歷史、帳號同步的 skills 永不進入 repo。
  寫入 repo 前再以排除清單做一次硬性檢查。
- **備份**：任何覆寫 / 刪除本機檔案前，把原內容複製到 `userData/sync-backups/<時間戳>/`；
  完成後 UI 顯示備份位置。
- **刪除一律需確認**，雙向皆然。
- **內容預覽**：檢查變更與項目管理的列表可展開預覽單元內容（本機 / repo 並排）。renderer 只傳單元路徑與來源，
  實際路徑由主程序組出並套用排除清單與 `..` 檢查；「在檔案總管中顯示」只選取檔案，不以預設程式開啟
  （避免 `.js` / `.bat` 等腳本被執行）。
- **差異比對**：單元兩邊都是文字（單一檔案或 settings 鍵，且本機 / repo 皆存在、皆非二進位）時，
  預覽改為逐行比對：單一捲軸的對齊表（左右行號 + 內容，長行換行後仍對齊），
  顏色依同步方向決定：套用後會新增的行標綠、會消失的行標紅（推送時本機獨有的行為綠，拉取時 repo 獨有的行為綠）；
  需決定的項目在選擇保留哪一邊之前，本機標藍、repo 標黃，選了之後改依該方向標示。資料夾比對的檔案狀態同此規則。
  新增 / 刪除的行另外在內容前加上 `+` / `-`，不只靠顏色區分；方向未定時不加，複製內容時也不會帶到符號。
  被修改的行左右並排，一邊多出的行另一邊補空白列；可用「上一處 / 下一處」跳到各差異區塊並顯示目前位置。
  跳轉為循環式（最後一處的下一處是第一處），點選「第 x / n 處」可回到目前這一處；跳轉後差異區塊置中，
  太長放不下時從開頭顯示。
  兩邊相同顯示「內容相同」；只差在換行字元（CRLF / LF）時明確提示，不把每一行都標成修改。
  超過 100 KB 時只比對開頭 100 KB 並標示。只有一邊、二進位檔維持一般預覽。
  比對以 `diff` 套件（jsdiff）逐行計算，只在 renderer 執行。
- **資料夾比對**：單元兩邊都是資料夾（例如 skill）時，先列出兩邊所有檔案與狀態：已修改 / 只在其中一邊 / 相同，
  有差異的排在前面。點選檔案即以上述單一檔案的方式顯示（兩邊都有就逐行比對，只有一邊就顯示那一邊的內容）；
  預設選取第一個有差異的檔案，全部相同時選取主要檔案（`SKILL.md` 或第一個 `.md`）。
  檔案狀態由主程序比對完整內容（bytes）得出，與同步 hash 的判定一致，不受 100 KB 預覽上限影響，
  也不限制檔案數量（避免漏列有差異的檔案）。一邊是資料夾、另一邊是檔案時維持一般預覽。
- Remote 必須為私有 repo；連線時 UI 提示使用者確認。
- 指派 settings 鍵時，對可能含機密的鍵（`env`、`apiKeyHelper` 等）顯示警告，由使用者自審。
- git 換行：CIM 的 clone 設定 `core.autocrlf=false`，確保寫入與讀回的 bytes 一致，hash 才穩定。

---

## 8. 傳輸層

- **系統 git**：以 `execFile` 陣列傳參執行使用者系統的 `git`（避免引號 / 注入），偵測不到時 UI 引導安裝。
- **Repo 提供方式**：使用者自建**空的私有 repo**，把 URL 貼進 CIM；CIM clone 並初始化骨架。
  CIM 不取得任何 GitHub token / OAuth，認證沿用系統 git 既有設定（Credential Manager / SSH key）。
- **本機 clone**：`userData/sync-repo`，完全由 CIM 管理（每次同步都 reset 對齊遠端）。
- **分支**：空 repo 沿用遠端預設分支名；非空 repo 用現有分支。
- **提交者身分**：repo-local 設定，缺少時補 `CIM <cim@localhost>`。

---

## 9. 連線與 v1 遷移

- **連線**：輸入 repo URL、裝置名稱 → clone → 依 manifest 狀態：
  - 空 repo / 無 manifest → 初始化 v2 骨架（`cim-sync.json` 含內建 common、README）。
  - `schemaVersion: 2` → 註冊本機裝置。
  - `schemaVersion: 1`（v1 格式）→ 提示「此 repo 為舊格式，需重新初始化（會清空 repo 內容，
    你本機的 ~/.claude 不受影響）」，使用者確認後以一個 commit 移除舊內容並寫入 v2 骨架。
- 連線後設定本機訂閱的 profile。
- **本機殘留**：v1 的 `userData/sync-managed.json` 已無用途，v2 啟動時移除。

---

## 10. 程式結構與測試

- **純邏輯與 Electron 分離**：掃描、hash、範本化、三方比對、套用等核心邏輯放在
  不 import `electron` 的模組，所有路徑（`~/.claude`、repo、state、備份）以參數注入。
  `src/main/sync.js` 只負責從 Electron 取得路徑並轉接 IPC。
- **測試**：以 Node 內建 `node:test` 撰寫（不新增套件）：
  - 單元測試：三方比對判定表（§5.2 每一列）、範本化、settings 鍵級讀寫。
  - 整合測試：以本機 bare repo 當 remote、兩個暫存目錄當兩台裝置，跑完整「A 修改 → A 同步 →
    B 同步拉到 / 兩邊同改產生衝突 / push 被拒後重試」流程。

---

## 11. 分階段實作與現況

| # | Stage | 狀態 |
|---|---|---|
| 1 | 設計文件 v2（本文件） | ✅ 完成 |
| 2 | Repo schema v2：連線 / 初始化 / v1 重新初始化、profile 管理（新增 / 改名 / 刪除）、裝置訂閱；移除 v1 推送 / 拉取 | ✅ 完成 |
| 3 | 單元模型：掃描（含排除清單）、hash、settings 鍵單元、路徑範本化；`node:test` 單元測試 | ✅ 完成 |
| 4 | 同步引擎（計算）：三方比對、預覽 UI（唯讀）；判定表單元測試 | ✅ 完成 |
| 5 | 同步引擎（套用）：寫入本機 / repo、備份、commit + push、被拒重試、state 更新；兩裝置整合測試 | ✅ 完成 |
| 6 | 決策 UI：新項目指派 profile / 不同步（含批次指派，首次同步時所有項目都是新項目）、衝突選擇、刪除確認 | ✅ 完成 |
| 7 | 項目管理：檢視所有單元與其 profile、改變歸屬、取消 / 恢復 ignored、機密鍵警告 | ✅ 完成 |
| 8 | 收尾：README、移除 v1 殘留、退役 `~/.claude/.git` 的指引 | ✅ 完成 |

---

## 12. 後續選項（未排入）

- 開啟 CIM 時於背景檢查，有變更時提示（不自動套用）。
- 衝突時提供兩邊內容的差異檢視 / 以編輯器開啟。
- release CI 加入 `npm test`。
- 同步 MCP 使用者層級設定、plugin 安裝狀態。

---

## 13. 相關檔案

- `src/main/sync.js` — Electron 轉接層（路徑、IPC 用的進入點）
- `src/main/sync/git.js` — git 執行、能力探測、push 被拒判定
- `src/main/sync/manifest.js` — manifest 讀寫與 profile / 裝置操作（純邏輯）
- `src/main/sync/repo.js` — 本機 clone 管理：對齊遠端、commit + push 與被拒重試、連線 / v1 重新初始化
- `src/main/sync/units.js` — 單元模型：白名單 / 排除清單掃描、內容 hash、settings 鍵級讀寫、`{{HOME}}` 範本化
- `src/main/sync/engine.js` — 三方比對：`classify`（單一單元判定表）與 `planSync`（整體計畫）
- `src/main/sync/state.js` — 本機同步狀態 `userData/sync-state.json`（每單元 `{ hash, profile }`）
- `src/main/sync/apply.js` — 套用同步：在 commitMutation 內重算計畫、驗證決策是否仍有效、寫入本機 / repo、成功後更新同步狀態
- `src/main/sync/manage.js` — 項目管理：列出 repo 內項目、搬移 profile、設為 / 取消不同步
- `src/main/sync/preview.js` — 單元內容預覽（settings 鍵值、檔案文字、目錄清單 + 主要 .md）、資料夾兩邊的檔案比對與路徑防護
- `test/*.test.js` — `npm test`（`node:test`）；`src/main/sync/` 內的 import 需寫明 `.js` 副檔名才能在 Node 直接載入
- `src/main/store.js` — `sync` 持久化 key（deviceId / remoteUrl / lastSyncAt）
- `src/main/ipc.js` — `sync:*` IPC handlers
- `src/preload/index.js` — `window.api.sync*`
- `src/renderer/src/pages/SyncPage.jsx` — 同步頁 UI
