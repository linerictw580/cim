import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { previewUnit, resolveUnitPath, MAX_TEXT_BYTES } from '../src/main/sync/preview.js'

let root, claude, repo
const HOME = 'C:\\Users\\me'

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cim-preview-test-'))
  claude = join(root, 'claude')
  repo = join(root, 'repo')
  mkdirSync(claude)
  mkdirSync(repo)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function write(p, content) {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, content)
}

const preview = (unitPath, side = 'local', profile) =>
  previewUnit({ claudeDir: claude, repoDir: repo, home: HOME, unitPath, side, profile })

// 預覽的路徑來自 renderer，必須擋掉白名單以外的檔案，否則可被用來讀取 OAuth token 等機密
test('拒絕預覽排除清單、跳脫目錄與不合法的 profile', () => {
  write(join(claude, '.credentials.json'), 'secret')
  for (const bad of [
    '.credentials.json',
    'skills/synced/x',
    'projects/a',
    'skills/../.credentials.json',
    'skills\\..\\.credentials.json', // Windows 上 \ 也是路徑分隔
    'skills/x#/../../.credentials.json', // # 之後的部分也要檢查
    ''
  ]) {
    assert.equal(preview(bad).ok, false, bad)
  }
  assert.equal(preview('CLAUDE.md', 'repo', '../..').ok, false)
  assert.equal(preview('CLAUDE.md', 'other').ok, false)
  assert.ok(resolveUnitPath({ claudeDir: claude, repoDir: repo, unitPath: 'CLAUDE.md', side: 'local' }).path)
})

test('settings 鍵顯示格式化的值；repo 版本把 {{HOME}} 換回本機路徑以便比較', () => {
  write(join(claude, 'settings.json'), JSON.stringify({ hooks: { cmd: `${HOME}\\a.ps1` } }))
  write(join(repo, 'profiles', 'common', 'settings.json'), JSON.stringify({ hooks: { cmd: '{{HOME}}\\a.ps1' } }))

  const local = preview('settings.json#hooks')
  const remote = preview('settings.json#hooks', 'repo', 'common')
  assert.equal(local.type, 'key')
  assert.equal(local.text, JSON.stringify({ cmd: `${HOME}\\a.ps1` }, null, 2))
  assert.equal(remote.text, local.text, '內容相同時兩邊預覽應一致')
  assert.equal(preview('settings.json#missing').exists, false)
})

test('檔案顯示文字內容；超過上限截斷；二進位檔不顯示內容', () => {
  write(join(claude, 'CLAUDE.md'), '\uFEFF# 指示')
  const f = preview('CLAUDE.md')
  assert.equal(f.type, 'file')
  assert.equal(f.text, '# 指示', '去掉 BOM')
  assert.equal(f.truncated, false)

  write(join(claude, 'hooks', 'big.ps1'), 'a'.repeat(MAX_TEXT_BYTES + 10))
  const big = preview('hooks/big.ps1')
  assert.equal(big.truncated, true)
  assert.equal(big.text.length, MAX_TEXT_BYTES)

  write(join(claude, 'hooks', 'bin.exe'), Buffer.from([0x4d, 0x5a, 0x00, 0x01]))
  const bin = preview('hooks/bin.exe')
  assert.equal(bin.binary, true)
  assert.equal(bin.text, undefined)
})

// # 只在 settings.json 是鍵的分隔符號，其他地方是檔名的一部分
test('檔名含 # 的檔案可以正常預覽', () => {
  write(join(claude, 'skills', 'lang', 'c#.md'), 'C sharp')
  assert.equal(preview('skills/lang/c#.md').text, 'C sharp')
})

// skill 是目錄：使用者要看的是 SKILL.md 寫了什麼，以及附帶哪些檔案
test('目錄列出所有檔案並預覽 SKILL.md', () => {
  write(join(claude, 'skills', 'release', 'SKILL.md'), 'do release')
  write(join(claude, 'skills', 'release', 'ref', 'notes.md'), 'n')
  const d = preview('skills/release')
  assert.equal(d.type, 'dir')
  assert.deepEqual(
    d.files.map((x) => x.path),
    ['SKILL.md', 'ref/notes.md']
  )
  assert.equal(d.main.path, 'SKILL.md')
  assert.equal(d.main.text, 'do release')

  write(join(claude, 'agents', 'reviewer', 'b.md'), 'B')
  write(join(claude, 'agents', 'reviewer', 'a.md'), 'A')
  assert.equal(preview('agents/reviewer').main.path, 'a.md', '沒有 SKILL.md 時取第一個 .md')
})

test('不存在時回報 exists: false', () => {
  assert.deepEqual(preview('CLAUDE.md'), { ok: true, exists: false })
  assert.equal(preview('skills/x', 'repo', 'common').exists, false)
})
