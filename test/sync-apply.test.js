import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { runGit } from '../src/main/sync/git.js'
import { connect, alignRemote, mutateManifest, commitMutation } from '../src/main/sync/repo.js'
import { readManifest, addProfile, setDeviceProfiles } from '../src/main/sync/manifest.js'
import { planSync } from '../src/main/sync/engine.js'
import { applySync } from '../src/main/sync/apply.js'
import { readState, writeState } from '../src/main/sync/state.js'
import { hashPath } from '../src/main/sync/units.js'

// 整合測試：本機 bare repo 當 remote，兩台模擬裝置各有自己的 ~/.claude、clone、同步狀態，
// 且 home 路徑不同（模擬不同使用者名稱的電腦）。

let root, remote

function makeDevice(name, home) {
  const d = join(root, name)
  mkdirSync(join(d, 'claude'), { recursive: true })
  return {
    id: name,
    home,
    claudeDir: join(d, 'claude'),
    repoDir: join(d, 'sync-repo'),
    statePath: join(d, 'sync-state.json'),
    backupDir: join(d, 'backups', 'run')
  }
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'cim-apply-test-'))
  remote = join(root, 'remote.git')
  await runGit(['init', '--bare', '-q', remote], root)
})

afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

function write(p, content) {
  mkdirSync(join(p, '..'), { recursive: true })
  writeFileSync(p, content)
}
const read = (p) => readFileSync(p, 'utf8')

async function preview(dev) {
  const a = await alignRemote(dev.repoDir)
  assert.ok(a.ok, a.error)
  const { items } = planSync({
    ...dev,
    deviceId: dev.id,
    manifest: readManifest(dev.repoDir),
    state: readState(dev.statePath)
  })
  return Object.fromEntries(items.map((i) => [i.path, i]))
}

function apply(dev, decisions) {
  return applySync({ ...dev, deviceId: dev.id, decisions })
}

// 把預覽中所有「新項目」指派到某 profile（模擬首次同步的批次指派）
async function assignAllNew(dev, profile) {
  const plan = await preview(dev)
  const decisions = {}
  for (const i of Object.values(plan)) {
    if (i.action === 'new') decisions[i.path] = { action: 'new', choice: 'assign', profile }
  }
  return apply(dev, decisions)
}

async function twoDevices() {
  const A = makeDevice('workPC', 'C:\\Users\\alice')
  const B = makeDevice('homePC', 'C:\\Users\\bob')
  assert.ok((await connect({ repoDir: A.repoDir, remoteUrl: remote, deviceId: A.id })).ok)
  assert.ok((await connect({ repoDir: B.repoDir, remoteUrl: remote, deviceId: B.id })).ok)
  return { A, B }
}

// 核心情境：在一台電腦建立的設定，另一台按同步就拿到；拿到後再同步不應再有任何動作
test('A 的設定推送後，B 同步會拉到；之後兩邊都是已同步狀態', async () => {
  const { A, B } = await twoDevices()
  write(join(A.claudeDir, 'CLAUDE.md'), '# rules')
  write(join(A.claudeDir, 'skills', 'release', 'SKILL.md'), 'release v1')
  write(join(A.claudeDir, 'skills', 'release', 'ref', 'x.md'), 'ref')

  const ra = await assignAllNew(A, 'common')
  assert.ok(ra.ok, ra.error)
  assert.equal(ra.counts.push, 2)

  const pb = await preview(B)
  assert.equal(pb['CLAUDE.md'].action, 'pull')
  assert.equal(pb['skills/release'].action, 'pull')
  const rb = await apply(B, {})
  assert.ok(rb.ok, rb.error)
  assert.equal(read(join(B.claudeDir, 'skills', 'release', 'ref', 'x.md')), 'ref')

  for (const dev of [A, B]) {
    const p = await preview(dev)
    assert.ok(
      Object.values(p).every((i) => i.action === 'none'),
      `${dev.id} 應全部為已同步：${JSON.stringify(Object.values(p).map((i) => [i.path, i.action]))}`
    )
  }
})

// 使用者的主要需求：在某台改進 skill 後，其他台同步即取得
test('A 修改 skill 後同步，B 同步會更新到新版本', async () => {
  const { A, B } = await twoDevices()
  write(join(A.claudeDir, 'skills', 'release', 'SKILL.md'), 'v1')
  await assignAllNew(A, 'common')
  await apply(B, {})

  write(join(A.claudeDir, 'skills', 'release', 'SKILL.md'), 'v2')
  const pa = await preview(A)
  assert.equal(pa['skills/release'].action, 'push')
  assert.ok((await apply(A, {})).ok)

  const pb = await preview(B)
  assert.equal(pb['skills/release'].action, 'pull')
  const rb = await apply(B, {})
  assert.ok(rb.ok)
  assert.equal(read(join(B.claudeDir, 'skills', 'release', 'SKILL.md')), 'v2')
  assert.ok(rb.backupDir, '覆寫本機前要備份')
  assert.equal(read(join(rb.backupDir, 'skills', 'release', 'SKILL.md')), 'v1')
})

// 兩邊都改時，未經決定不可覆蓋任何一邊；選擇保留遠端時本機舊版要有備份
test('兩邊都修改 → 衝突；未決定前不動，選保留遠端後本機有備份', async () => {
  const { A, B } = await twoDevices()
  write(join(A.claudeDir, 'CLAUDE.md'), 'base')
  await assignAllNew(A, 'common')
  await apply(B, {})

  write(join(A.claudeDir, 'CLAUDE.md'), 'from A')
  await apply(A, {})
  write(join(B.claudeDir, 'CLAUDE.md'), 'from B')

  const pb = await preview(B)
  assert.equal(pb['CLAUDE.md'].action, 'conflict')
  const undecided = await apply(B, {})
  assert.ok(undecided.ok)
  assert.equal(undecided.pending, 1)
  assert.equal(read(join(B.claudeDir, 'CLAUDE.md')), 'from B', '未決定不可覆蓋')

  const r = await apply(B, { 'CLAUDE.md': { action: 'conflict', choice: 'keep-remote' } })
  assert.ok(r.ok, r.error)
  assert.equal(read(join(B.claudeDir, 'CLAUDE.md')), 'from A')
  assert.equal(read(join(r.backupDir, 'CLAUDE.md')), 'from B')
  assert.equal((await preview(B))['CLAUDE.md'].action, 'none')
})

// 使用者名稱不同的兩台電腦：hook 路徑要換成各自的 home，且之後不會一直被判定為有變更
test('settings 鍵：home 路徑跨機器轉換，同步後雙方穩定為已同步', async () => {
  const { A, B } = await twoDevices()
  const cmdA = `powershell.exe -File "${A.home}\\.claude\\hooks\\notify.ps1"`
  write(join(A.claudeDir, 'settings.json'), JSON.stringify({ hooks: { cmd: cmdA }, theme: 'dark' }))
  write(join(B.claudeDir, 'settings.json'), JSON.stringify({ localOnly: true }))
  const pa = await preview(A)
  const ra = await apply(A, {
    'settings.json#hooks': { action: 'new', choice: 'assign', profile: 'common' },
    'settings.json#theme': { action: 'new', choice: 'ignore' }
  })
  assert.ok(ra.ok, ra.error)
  assert.ok(pa['settings.json#hooks'])

  const repoSettings = JSON.parse(read(join(A.repoDir, 'profiles', 'common', 'settings.json')))
  assert.equal(repoSettings.hooks.cmd, 'powershell.exe -File "{{HOME}}\\.claude\\hooks\\notify.ps1"')
  assert.equal(repoSettings.theme, undefined, 'ignore 的鍵不可進 repo')

  const pb = await preview(B)
  assert.equal(pb['settings.json#hooks'].action, 'pull')
  assert.equal(pb['settings.json#theme'], undefined)
  assert.equal(pb['settings.json#localOnly'].action, 'new')
  assert.ok((await apply(B, {})).ok)

  const bSettings = JSON.parse(read(join(B.claudeDir, 'settings.json')))
  assert.equal(bSettings.hooks.cmd, `powershell.exe -File "${B.home}\\.claude\\hooks\\notify.ps1"`)
  assert.equal(bSettings.localOnly, true, '本機未同步的鍵要保留')
  assert.equal((await preview(B))['settings.json#hooks'].action, 'none')
  assert.equal((await preview(A))['settings.json#hooks'].action, 'none')
})

// 刪除要雙向確認：A 刪了並確認從 repo 刪除，B 也要再確認一次才刪本機
test('A 刪除項目並確認後，B 收到遠端刪除，確認後才刪除本機（並備份）', async () => {
  const { A, B } = await twoDevices()
  write(join(A.claudeDir, 'skills', 'old', 'SKILL.md'), 'old')
  await assignAllNew(A, 'common')
  await apply(B, {})

  rmSync(join(A.claudeDir, 'skills', 'old'), { recursive: true })
  const pa = await preview(A)
  assert.equal(pa['skills/old'].action, 'local-deleted')
  const ra = await apply(A, { 'skills/old': { action: 'local-deleted', choice: 'delete-remote' } })
  assert.ok(ra.ok, ra.error)

  const pb = await preview(B)
  assert.equal(pb['skills/old'].action, 'remote-deleted')
  await apply(B, {})
  assert.ok(existsSync(join(B.claudeDir, 'skills', 'old')), '未確認前不可刪除')
  const rb = await apply(B, { 'skills/old': { action: 'remote-deleted', choice: 'delete-local' } })
  assert.ok(rb.ok)
  assert.equal(existsSync(join(B.claudeDir, 'skills', 'old')), false)
  assert.equal(read(join(rb.backupDir, 'skills', 'old', 'SKILL.md')), 'old')
})

// profile 分組：工作用 skill 不能出現在只訂閱 common 的家裡電腦
test('屬於未訂閱 profile 的項目不會拉到該裝置', async () => {
  const { A, B } = await twoDevices()
  let workId
  await mutateManifest(A.repoDir, (m) => {
    const r = addProfile(m, '工作')
    workId = r.profile.id
    setDeviceProfiles(m, A.id, [workId])
    return { ...r, message: 'add work' }
  })
  write(join(A.claudeDir, 'skills', 'internal', 'SKILL.md'), 'secret-ish')
  write(join(A.claudeDir, 'CLAUDE.md'), 'common rules')
  const pa = await preview(A)
  const ra = await apply(A, {
    'skills/internal': { action: pa['skills/internal'].action, choice: 'assign', profile: workId },
    'CLAUDE.md': { action: pa['CLAUDE.md'].action, choice: 'assign', profile: 'common' }
  })
  assert.ok(ra.ok, ra.error)

  const pb = await preview(B)
  assert.equal(pb['skills/internal'], undefined)
  assert.equal(pb['CLAUDE.md'].action, 'pull')
  await apply(B, {})
  assert.equal(existsSync(join(B.claudeDir, 'skills', 'internal')), false)
})

// 使用者看完預覽後，其他裝置搶先推送了同名項目：舊決策（指派新項目）已不適用，必須要求重新檢查
test('預覽後遠端狀態改變，舊決策失效時要求重新檢查，且不寫入任何東西', async () => {
  const { A, B } = await twoDevices()
  write(join(A.claudeDir, 'skills', 'x', 'SKILL.md'), 'A version')
  write(join(B.claudeDir, 'skills', 'x', 'SKILL.md'), 'B version')

  const pa = await preview(A)
  assert.equal(pa['skills/x'].action, 'new')
  await assignAllNew(B, 'common') // B 搶先

  const r = await apply(A, { 'skills/x': { action: 'new', choice: 'assign', profile: 'common' } })
  assert.equal(r.ok, false)
  assert.equal(r.replan, true)
  assert.equal(read(join(A.claudeDir, 'skills', 'x', 'SKILL.md')), 'A version')
  assert.equal((await preview(A))['skills/x'].action, 'conflict')
})

test('指派到不存在的 profile 會被拒絕', async () => {
  const { A } = await twoDevices()
  write(join(A.claudeDir, 'CLAUDE.md'), 'x')
  const r = await apply(A, { 'CLAUDE.md': { action: 'new', choice: 'assign', profile: 'p-ghost' } })
  assert.equal(r.ok, false)
})

// git 不記錄空目錄：若把空目錄當單元，推送後 repo 中沒有它，下次同步會一直被問「遠端已刪除」
test('空目錄（含只有空子目錄）不是單元，同步後不會被誤判為遠端刪除', async () => {
  const { A } = await twoDevices()
  write(join(A.claudeDir, 'skills', 'release', 'SKILL.md'), 'v1')
  mkdirSync(join(A.claudeDir, 'skills', 'empty'), { recursive: true })
  mkdirSync(join(A.claudeDir, 'skills', 'nested', 'sub'), { recursive: true })

  const p1 = await preview(A)
  assert.equal(p1['skills/empty'], undefined, '空目錄不應列為新項目')
  assert.equal(p1['skills/nested'], undefined, '只有空子目錄的目錄不應列為新項目')
  assert.ok((await assignAllNew(A, 'common')).ok)

  const p2 = await preview(A)
  assert.ok(
    Object.values(p2).every((i) => i.action === 'none'),
    JSON.stringify(Object.values(p2).map((i) => [i.path, i.action]))
  )
})

// 檔案一旦推送就永久留在 git 歷史中，過大的檔案必須在推送前擋下
test('單元內有超過 5 MB 的檔案時標為錯誤，不推送；原本已同步的版本也不受影響', async () => {
  const { A, B } = await twoDevices()
  const big = Buffer.alloc(5 * 1024 * 1024 + 1, 'x')
  write(join(A.claudeDir, 'skills', 'release', 'SKILL.md'), 'v1')
  write(join(A.claudeDir, 'skills', 'media', 'clip.bin'), big)
  write(join(A.claudeDir, 'skills', 'ok', 'SKILL.md'), 'ok')

  const p1 = await preview(A)
  assert.equal(p1['skills/media'].action, 'error')
  assert.match(p1['skills/media'].error, /clip\.bin/)
  assert.ok((await assignAllNew(A, 'common')).ok)
  await apply(B, {})
  assert.equal(existsSync(join(B.claudeDir, 'skills', 'media')), false, '過大的單元不應進入 repo')

  // 已同步的單元之後被放進大檔案：不推送，其他裝置維持原版本
  write(join(A.claudeDir, 'skills', 'release', 'big.bin'), big)
  const p2 = await preview(A)
  assert.equal(p2['skills/release'].action, 'error')
  assert.match(p2['skills/release'].error, /big\.bin/)
  assert.ok((await apply(A, {})).ok)
  const pb = await preview(B)
  assert.equal(pb['skills/release'].action, 'none')

  // 移除大檔案後恢復正常同步（同步基準沒有因錯誤而遺失）
  rmSync(join(A.claudeDir, 'skills', 'release', 'big.bin'))
  const p3 = await preview(A)
  assert.equal(p3['skills/release'].action, 'none')
})

// 使用者情境：全域知識文件放在 ~/.claude/cim-docs/，跨電腦同步；B 原本沒有 cim-docs/ 目錄
test('cim-docs：A 新增後 B 拉到（自動建立目錄、多層子目錄），B 修改後 A 拿到，兩邊同改為衝突', async () => {
  const { A, B } = await twoDevices()
  write(join(A.claudeDir, 'cim-docs', 'game-ecosystem.md'), '# games v1')
  write(join(A.claudeDir, 'cim-docs', 'games', 'portal', 'deep', 'arch.md'), 'portal')
  write(join(A.claudeDir, 'cim-docs', 'games', 'whospy.md'), 'whospy')

  const pa = await preview(A)
  assert.equal(pa['cim-docs/game-ecosystem.md'].action, 'new', '新文件要詢問指派群組')
  assert.equal(pa['cim-docs/games'].action, 'new')
  assert.ok((await assignAllNew(A, 'common')).ok)

  assert.equal(existsSync(join(B.claudeDir, 'cim-docs')), false)
  const pb = await preview(B)
  assert.equal(pb['cim-docs/game-ecosystem.md'].action, 'pull')
  assert.equal(pb['cim-docs/games'].action, 'pull')
  assert.ok((await apply(B, {})).ok)
  assert.equal(read(join(B.claudeDir, 'cim-docs', 'game-ecosystem.md')), '# games v1')
  assert.equal(read(join(B.claudeDir, 'cim-docs', 'games', 'portal', 'deep', 'arch.md')), 'portal')
  assert.equal(read(join(B.claudeDir, 'cim-docs', 'games', 'whospy.md')), 'whospy')

  // B 修改（含資料夾單元深層的檔案）→ A 同步拿到
  write(join(B.claudeDir, 'cim-docs', 'game-ecosystem.md'), '# games v2')
  write(join(B.claudeDir, 'cim-docs', 'games', 'portal', 'deep', 'arch.md'), 'portal v2')
  assert.equal((await preview(B))['cim-docs/games'].action, 'push')
  assert.ok((await apply(B, {})).ok)
  const pa2 = await preview(A)
  assert.equal(pa2['cim-docs/game-ecosystem.md'].action, 'pull')
  assert.ok((await apply(A, {})).ok)
  assert.equal(read(join(A.claudeDir, 'cim-docs', 'game-ecosystem.md')), '# games v2')
  assert.equal(read(join(A.claudeDir, 'cim-docs', 'games', 'portal', 'deep', 'arch.md')), 'portal v2')

  // 兩邊同時修改 → 衝突，未決定前兩邊都不動
  write(join(A.claudeDir, 'cim-docs', 'game-ecosystem.md'), '# A edit')
  write(join(B.claudeDir, 'cim-docs', 'game-ecosystem.md'), '# B edit')
  assert.ok((await apply(A, {})).ok)
  const pb3 = await preview(B)
  assert.equal(pb3['cim-docs/game-ecosystem.md'].action, 'conflict')
  assert.ok((await apply(B, {})).ok)
  assert.equal(read(join(B.claudeDir, 'cim-docs', 'game-ecosystem.md')), '# B edit')
})

// 版本落差：較新版 CIM 支援的單元（例：v0.7.0 之後才加入的 cim-docs/）同步過後，這台改用較舊版本。
// 舊版本掃描 repo 時看不到這類單元，本機卻能用路徑算出 L = B，若照判定表會變成「遠端刪除」，
// 使用者可能因此選「刪除本機」而刪掉實際存在的檔案。這裡用 future-dir/ 模擬「目前版本不認得的目錄」。
async function deviceWithFutureUnit() {
  const { A } = await twoDevices()
  write(join(A.claudeDir, 'CLAUDE.md'), '# v1')
  write(join(A.claudeDir, 'skills', 'release', 'SKILL.md'), 'release')
  assert.ok((await assignAllNew(A, 'common')).ok)

  // 新版本推送到 repo 的檔案（本機與 repo 內容相同）
  write(join(A.claudeDir, 'future-dir', 'x.md'), 'future')
  const pushed = await commitMutation(A.repoDir, () => {
    write(join(A.repoDir, 'profiles', 'common', 'future-dir', 'x.md'), 'future')
    return { ok: true, message: 'newer CIM pushes future-dir/x.md' }
  })
  assert.ok(pushed.ok, pushed.error)

  // 新版本留下的同步基準
  const entry = { hash: hashPath(join(A.claudeDir, 'future-dir', 'x.md')), profile: 'common' }
  const state = readState(A.statePath)
  state.units['future-dir/x.md'] = entry
  writeState(A.statePath, state)
  return { A, entry }
}

test('目前版本不認得的單元路徑不列入計畫，不會被誤判為遠端刪除', async () => {
  const { A } = await deviceWithFutureUnit()
  const p = await preview(A)
  assert.equal(p['future-dir/x.md'], undefined, '不認得的路徑不應產生任何項目（尤其不可是 remote-deleted）')
  // 認得的單元照常判定
  assert.equal(p['CLAUDE.md'].action, 'none')
  assert.equal(p['skills/release'].action, 'none')
})

// 若基準在套用後消失，之後升級到認得它的版本時 B = ∅，會被誤判為「兩邊各自新增同名」的衝突
test('套用同步後，不認得的單元路徑的同步基準原封不動保留', async () => {
  const { A, entry } = await deviceWithFutureUnit()
  write(join(A.claudeDir, 'CLAUDE.md'), '# v2')
  assert.equal((await preview(A))['CLAUDE.md'].action, 'push')
  const r = await apply(A, {})
  assert.ok(r.ok, r.error)
  assert.equal(r.counts.push, 1)

  const after = readState(A.statePath)
  assert.deepEqual(after.units['future-dir/x.md'], entry)
  assert.equal(after.units['CLAUDE.md'].hash, hashPath(join(A.claudeDir, 'CLAUDE.md')), '認得的單元照常更新基準')
  assert.ok(existsSync(join(A.claudeDir, 'future-dir', 'x.md')), '本機檔案不受影響')
})
