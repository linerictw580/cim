import { test } from 'node:test'
import assert from 'node:assert/strict'
import { optionsFor, toDecision, directionOf, diffTones, SKIP } from '../src/renderer/src/syncDecisions.js'
import { classify } from '../src/main/sync/engine.js'

const subscribed = [
  { id: 'common', label: '通用' },
  { id: 'p-work', label: '工作' }
]
const SUB = new Set(subscribed.map((p) => p.id))

// UI 產生的每個決策都必須通過後端的驗證（同一判定、選項在允許清單內），否則使用者選了也不會生效
test('每種判定的每個選項，轉成的決策都在引擎允許的 options 內', () => {
  const cases = [
    classify({ subscribed: SUB, repoProfiles: ['common'], L: 'b', R: 'c', B: 'a' }),
    classify({ subscribed: SUB, repoProfiles: ['common'], L: null, R: 'b', B: 'a' }),
    classify({ subscribed: SUB, repoProfiles: ['common'], L: null, R: 'a', B: 'a' }),
    classify({ subscribed: SUB, repoProfiles: [], L: 'a', B: 'a', prevProfile: 'common' }),
    classify({ subscribed: SUB, repoProfiles: [], L: 'b', B: 'a', prevProfile: 'common' }),
    classify({ subscribed: SUB, repoProfiles: ['p-home'], L: 'a', R: 'a', B: 'a' })
  ]
  for (const c of cases) {
    const item = { path: 'x', ...c }
    const opts = optionsFor(item, subscribed)
    assert.equal(opts[0].value, SKIP, '第一個選項一律是略過')
    assert.equal(toDecision(item, SKIP), null)
    for (const o of opts.slice(1)) {
      const d = toDecision(item, o.value)
      assert.equal(d.action, item.action)
      assert.ok(item.options.includes(d.choice), `${item.action} 不允許 ${d.choice}`)
    }
  }
})

// 指派到本機沒訂閱的 profile，推送後本機會立刻變成「不再套用」，所以不提供
test('新項目只能指派到本機訂閱的 profile，或設為不同步', () => {
  const item = { path: 'skills/a', action: 'new', options: ['assign', 'ignore'] }
  const values = optionsFor(item, subscribed).map((o) => o.value)
  assert.deepEqual(values, [SKIP, 'assign:common', 'assign:p-work', 'ignore'])
  assert.deepEqual(toDecision(item, 'assign:p-work'), {
    action: 'new',
    choice: 'assign',
    profile: 'p-work'
  })
})

// repo 刪除後想保留：原本的 profile 若已被刪除或本機沒訂閱，要讓使用者重選推送目標
test('保留並推回 repo：原 profile 無效時改為逐一列出可選 profile', () => {
  const valid = { path: 'x', action: 'remote-deleted', options: ['delete-local', 'keep-local'], profile: 'common' }
  assert.ok(optionsFor(valid, subscribed).some((o) => o.value === 'keep-local'))

  const orphan = { ...valid, profile: 'p-deleted' }
  const values = optionsFor(orphan, subscribed).map((o) => o.value)
  assert.ok(!values.includes('keep-local'))
  assert.ok(values.includes('keep-local:p-work'))
  assert.deepEqual(toDecision(orphan, 'keep-local:p-work'), {
    action: 'remote-deleted',
    choice: 'keep-local',
    profile: 'p-work'
  })
})

// 綠色 = 套用後會多出來、紅色 = 套用後會消失。推送時標反，使用者會以為本機新增的內容要被刪掉
test('差異顏色依同步方向：推送時本機獨有的為新增，拉取時 repo 獨有的為新增', () => {
  const auto = (L, R, B) => classify({ subscribed: SUB, repoProfiles: ['common'], L, R, B })
  assert.deepEqual(diffTones(directionOf(auto('b', 'a', 'a'))), ['add', 'del'], '只有本機改過 → 推送')
  assert.deepEqual(diffTones(directionOf(auto('a', 'b', 'a'))), ['del', 'add'], '只有 repo 改過 → 拉取')
})

test('衝突在選擇前不標新增 / 刪除，選了之後依選擇的方向標示', () => {
  const item = { path: 'x', ...classify({ subscribed: SUB, repoProfiles: ['common'], L: 'b', R: 'c', B: 'a' }) }
  assert.equal(item.action, 'conflict')
  assert.deepEqual(diffTones(directionOf(item, undefined)), ['left', 'right'])
  assert.deepEqual(diffTones(directionOf(item, SKIP)), ['left', 'right'])
  assert.deepEqual(diffTones(directionOf(item, 'keep-local')), ['add', 'del'])
  assert.deepEqual(diffTones(directionOf(item, 'keep-remote')), ['del', 'add'])
})
