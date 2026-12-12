import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDiffRows } from '../src/renderer/src/diffRows.js'

// 比對表的每一列左右必須是「同一段內容」，否則使用者會看錯哪裡改了
const view = (rows) =>
  rows.map((r) => [r.type, r.left && `${r.left.no}:${r.left.text}`, r.right && `${r.right.no}:${r.right.text}`])

test('被修改的行左右並排，前後相同的行對齊且行號各自正確', () => {
  const { rows, hunks } = buildDiffRows('a\nb\nc\n', 'a\nB\nc\n')
  assert.deepEqual(view(rows), [
    ['same', '1:a', '1:a'],
    ['change', '2:b', '2:B'],
    ['same', '3:c', '3:c']
  ])
  assert.deepEqual(hunks, [1])
})

// 一邊多出的行要在另一邊補空白列，之後的相同內容才會回到同一高度
test('一邊多出的行另一邊補空白列，之後的行號仍正確', () => {
  const { rows } = buildDiffRows('a\nb\nz\n', 'a\nB\nnew1\nnew2\nz\n')
  assert.deepEqual(view(rows), [
    ['same', '1:a', '1:a'],
    ['change', '2:b', '2:B'],
    ['add', null, '3:new1'],
    ['add', null, '4:new2'],
    ['same', '3:z', '5:z']
  ])

  const del = buildDiffRows('a\nx\ny\nz\n', 'a\nz\n')
  assert.deepEqual(view(del.rows), [
    ['same', '1:a', '1:a'],
    ['del', '2:x', null],
    ['del', '3:y', null],
    ['same', '4:z', '2:z']
  ])
})

// 「上一處 / 下一處」以差異區塊為單位跳轉：相連的修改算一處，被相同內容隔開才算兩處
test('差異區塊：相連的修改算一處，被相同行隔開的算兩處', () => {
  const { hunks, rows } = buildDiffRows('1\n2\n3\n4\n5\n6\n', '1\nX\nY\n4\n5\nZ\n')
  assert.deepEqual(hunks, [1, 5])
  assert.equal(rows[hunks[1]].right.text, 'Z')
  assert.deepEqual(buildDiffRows('a\n', 'b\n').hunks, [0], '第一列就不同時從第 0 列開始')
})

test('內容完全相同時標示 identical，沒有差異區塊', () => {
  const r = buildDiffRows('a\nb\n', 'a\nb\n')
  assert.equal(r.identical, true)
  assert.equal(r.lineEndingOnly, false)
  assert.deepEqual(r.hunks, [])
})

// Windows 上常見：內容一樣但換行字元不同。若照原樣比對，每一行都會被標成修改卻看不出差在哪
test('只差在換行字元（CRLF / LF、檔尾換行）時標示 lineEndingOnly，不產生差異區塊', () => {
  const crlf = buildDiffRows('a\r\nb\r\n', 'a\nb\n')
  assert.equal(crlf.identical, false)
  assert.equal(crlf.lineEndingOnly, true)
  assert.equal(crlf.eolDiffers, true)
  assert.deepEqual(crlf.hunks, [])

  const eof = buildDiffRows('a\nb', 'a\nb\n')
  assert.equal(eof.lineEndingOnly, true)
  assert.deepEqual(eof.hunks, [])
})

test('內容與換行字元都不同時，只標出內容改變的行，另外以 eolDiffers 提示', () => {
  const r = buildDiffRows('a\r\nb\r\nc\r\n', 'a\nB\nc\n')
  assert.equal(r.lineEndingOnly, false)
  assert.equal(r.eolDiffers, true)
  assert.deepEqual(r.hunks, [1])
  assert.equal(r.rows.filter((x) => x.type !== 'same').length, 1)
})

// 最後一行沒有換行時，不可把它誤判成被修改（diffLines 會把「b」與「b\n」當成不同行）
test('檔尾沒有換行的那一行不會被誤判為修改', () => {
  const { rows } = buildDiffRows('a\nb', 'a\nb\nc\n')
  assert.deepEqual(view(rows), [
    ['same', '1:a', '1:a'],
    ['same', '2:b', '2:b'],
    ['add', null, '3:c']
  ])
})

test('一邊是空白時，另一邊每一行都是新增或刪除', () => {
  assert.deepEqual(view(buildDiffRows('', 'x\n').rows), [['add', null, '1:x']])
  assert.deepEqual(view(buildDiffRows('x\n', '').rows), [['del', '1:x', null]])
})
