import { existsSync, openSync, readSync, closeSync, readFileSync, readdirSync, statSync } from 'fs'
import { join } from 'path'
import { SETTINGS_FILE, isExcluded, settingsKeyOf, readSettings, fromRepoForm } from './units.js'

// 單元內容預覽（唯讀），讓使用者在決定 profile 前先看內容。不依賴 electron。
// 呼叫端只傳「單元路徑 + 本機 / repo 哪一邊」，實際檔案路徑在此組出並檢查，
// 因此不能被用來讀取白名單以外的檔案（例如 .credentials.json）。

export const MAX_TEXT_BYTES = 100 * 1024
const MAX_DIR_FILES = 200
const PROFILE_RE = /^[A-Za-z0-9._-]+$/

// 解析單元在本機 / repo 的絕對路徑；不允許的路徑回傳 { error }
// settings 鍵回傳所在的 settings.json 路徑
export function resolveUnitPath({ claudeDir, repoDir, unitPath, side, profile }) {
  if (typeof unitPath !== 'string' || !unitPath) return { error: '無效的項目。' }
  // 只有 settings 鍵的 # 是分隔符號；其他路徑的 # 是檔名的一部分（例如 c#.md）
  const filePart = settingsKeyOf(unitPath) !== null ? SETTINGS_FILE : unitPath
  // Windows 上 \ 也是路徑分隔，兩種都要拆開檢查；以 . 開頭同時涵蓋隱藏檔與 ..
  const hidden = filePart.split(/[\\/]/).some((s) => s.startsWith('.'))
  if (hidden || isExcluded(unitPath)) return { error: '此項目不允許預覽。' }

  let base
  if (side === 'local') base = claudeDir
  else if (side === 'repo') {
    if (typeof profile !== 'string' || !PROFILE_RE.test(profile)) return { error: '無效的群組。' }
    base = join(repoDir, 'profiles', profile)
  } else return { error: '無效的來源。' }

  return { base, path: join(base, filePart) }
}

// 讀取文字內容（最多 MAX_TEXT_BYTES）；前 8KB 含 NUL 視為二進位檔不顯示
function readText(p) {
  const size = statSync(p).size
  const len = Math.min(size, MAX_TEXT_BYTES)
  const buf = Buffer.alloc(len)
  const fd = openSync(p, 'r')
  try {
    readSync(fd, buf, 0, len, 0)
  } finally {
    closeSync(fd)
  }
  if (buf.subarray(0, 8192).includes(0)) return { binary: true, size }
  let text = buf.toString('utf8')
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
  return { text, truncated: size > MAX_TEXT_BYTES, size }
}

// 目錄的主要檔案：SKILL.md 優先，其次第一層的第一個 .md
function mainFileOf(dir) {
  if (existsSync(join(dir, 'SKILL.md'))) return 'SKILL.md'
  const md = readdirSync(dir)
    .filter((n) => n.toLowerCase().endsWith('.md') && statSync(join(dir, n)).isFile())
    .sort()
  return md[0] || null
}

function listFiles(dir, max = MAX_DIR_FILES) {
  const files = []
  const walk = (d, rel) => {
    for (const name of readdirSync(d).sort()) {
      if (files.length >= max) return
      const full = join(d, name)
      const r = rel ? `${rel}/${name}` : name
      const st = statSync(full)
      if (st.isDirectory()) walk(full, r)
      else files.push({ path: r, size: st.size })
    }
  }
  walk(dir, '')
  return files
}

// 預覽單元內容。
// 回傳 { ok, error?, exists, type: 'key'|'file'|'dir', text?, truncated?, binary?, size?, files?, main? }
// settings 鍵的 repo 版本會把 {{HOME}} 換回本機路徑，讓本機 / repo 並排比較時只看到真正的差異
export function previewUnit({ claudeDir, repoDir, home, unitPath, side, profile }) {
  const r = resolveUnitPath({ claudeDir, repoDir, unitPath, side, profile })
  if (r.error) return { ok: false, error: r.error }

  const key = settingsKeyOf(unitPath)
  if (key !== null) {
    const s = readSettings(r.base)
    if (!s.ok) return { ok: false, error: `settings.json 無法解析：${s.error}` }
    if (!(key in s.data)) return { ok: true, exists: false, type: 'key' }
    const value = side === 'repo' ? fromRepoForm(s.data[key], home) : s.data[key]
    return { ok: true, exists: true, type: 'key', text: JSON.stringify(value, null, 2) }
  }

  if (!existsSync(r.path)) return { ok: true, exists: false }
  try {
    if (statSync(r.path).isDirectory()) {
      const main = mainFileOf(r.path)
      return {
        ok: true,
        exists: true,
        type: 'dir',
        files: listFiles(r.path),
        main: main ? { path: main, ...readText(join(r.path, main)) } : null
      }
    }
    return { ok: true, exists: true, type: 'file', ...readText(r.path) }
  } catch (e) {
    return { ok: false, error: `讀取失敗：${e.message}` }
  }
}

// 比對資料夾單元的兩邊，列出每個檔案的狀態，有差異的排在前面。
// left / right：{ side, profile? }。以完整內容比對，與同步 hash 的判定一致；
// 不限制檔案數量，否則超出上限的差異會被漏掉。
// 回傳 { ok, error?, files: [{ path, status: 'changed'|'left'|'right'|'same' }] }
//   status 的 'left' / 'right' 表示只在那一邊
export function compareDirs({ claudeDir, repoDir, unitPath, left, right }) {
  const l = resolveUnitPath({ claudeDir, repoDir, unitPath, ...left })
  const r = resolveUnitPath({ claudeDir, repoDir, unitPath, ...right })
  if (l.error || r.error) return { ok: false, error: l.error || r.error }
  try {
    const sizes = (dir) => new Map(listFiles(dir, Infinity).map((f) => [f.path, f.size]))
    const a = sizes(l.path)
    const b = sizes(r.path)
    const statusOf = (f) => {
      if (!b.has(f)) return 'left'
      if (!a.has(f)) return 'right'
      const same =
        a.get(f) === b.get(f) && readFileSync(join(l.path, f)).equals(readFileSync(join(r.path, f)))
      return same ? 'same' : 'changed'
    }
    const files = [...new Set([...a.keys(), ...b.keys()])]
      .sort()
      .map((path) => ({ path, status: statusOf(path) }))
    return {
      ok: true,
      files: [...files.filter((f) => f.status !== 'same'), ...files.filter((f) => f.status === 'same')]
    }
  } catch (e) {
    return { ok: false, error: `讀取失敗：${e.message}` }
  }
}
