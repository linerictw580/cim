# CIM 開發規則

## 分支

- **日常開發一律在 `dev`**，commit 和 push 都在 `dev`。
- `master` 只放已發版的內容，不直接在上面 commit 或 push，只透過上版從 `dev` 合併。
- 動工前先用 `git branch --show-current` 確認目前在 `dev`。本機沒有 `dev` 時（例如剛 clone），
  用 `git switch dev` 從 `origin/dev` 建立；不要因為停在 `master` 就直接開始改。
- 只有使用者明確說要上版時，才合併到 `master` 並打 tag：推送 `v*` tag 會觸發
  `.github/workflows/` 的發版流程，發佈新版給使用者。
