import { diffLines } from 'diff'

// 預覽的逐行比對（docs/sync-design.md §7）：把左右兩段文字轉成「對齊的列」給比對表顯示。
// 純函式，不含畫面，可直接用 node:test 測。
//
// 回傳 { rows, hunks, identical, lineEndingOnly, eolDiffers }
//   rows：[{ type, left, right }]，left / right 為 { no, text } 或 null（該側補空白列）
//     type：'same' 兩邊相同 / 'change' 被修改的行左右並排 / 'del' 只在左邊 / 'add' 只在右邊
//   hunks：每個差異區塊（連續的非 same 列）第一列的索引，給「上一處 / 下一處」用
//   identical：兩段文字完全相同
//   lineEndingOnly：只差在換行字元（CRLF / LF 或檔尾有沒有換行），逐行內容相同
//   eolDiffers：換行字元不同（內容也有差異時，提示使用者另外還有這項差異）

// 統一成 LF，並確保檔尾有換行：否則 diffLines 會把最後一行的「x」與「x\n」當成不同行
function normalize(text) {
  const t = text.replace(/\r\n/g, '\n')
  return t === '' || t.endsWith('\n') ? t : t + '\n'
}

function splitLines(value) {
  const lines = value.split('\n')
  if (lines[lines.length - 1] === '') lines.pop()
  return lines
}

export function buildDiffRows(leftText, rightText) {
  const a = normalize(leftText)
  const b = normalize(rightText)
  const identical = leftText === rightText
  const lineEndingOnly = !identical && a === b
  const eolDiffers = leftText.includes('\r\n') !== rightText.includes('\r\n')

  const rows = []
  let ln = 1
  let rn = 1
  const parts = diffLines(a, b)
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]
    const lines = splitLines(part.value)
    if (!part.added && !part.removed) {
      for (const text of lines) {
        rows.push({ type: 'same', left: { no: ln++, text }, right: { no: rn++, text } })
      }
      continue
    }
    // 刪除區塊緊接新增區塊 = 這幾行被修改：逐行左右並排，多出的行另一邊補空白列
    let removed = []
    let added = []
    if (part.removed) {
      removed = lines
      if (parts[i + 1] && parts[i + 1].added) added = splitLines(parts[++i].value)
    } else {
      added = lines
    }
    const n = Math.max(removed.length, added.length)
    for (let k = 0; k < n; k++) {
      const l = k < removed.length ? { no: ln++, text: removed[k] } : null
      const r = k < added.length ? { no: rn++, text: added[k] } : null
      rows.push({ type: l && r ? 'change' : l ? 'del' : 'add', left: l, right: r })
    }
  }

  const hunks = []
  rows.forEach((row, i) => {
    if (row.type !== 'same' && (i === 0 || rows[i - 1].type === 'same')) hunks.push(i)
  })

  return { rows, hunks, identical, lineEndingOnly, eolDiffers }
}
