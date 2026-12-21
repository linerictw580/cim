import { useEffect, useMemo, useRef, useState } from 'react'
import { buildDiffRows } from '../diffRows'
import { diffTones } from '../syncDecisions'

// 兩邊文字的逐行比對（docs/sync-design.md §7）。整張表只有一個捲軸，左右一定一起捲動；
// 每一列左右是同一段內容，長行換行後仍對齊。
// left / right：syncPreviewItem 的結果（已確認是文字）；heads：兩邊的標題列（由 UnitPreview 提供）；
// direction：同步方向，決定兩邊獨有的內容標成新增或刪除（見 diffTones）

function Cell({ line, kind }) {
  if (!line) return <div className="diff__no diff__no--empty" />
  return <div className={kind ? `diff__no diff__no--${kind}` : 'diff__no'}>{line.no}</div>
}

function Text({ line, kind }) {
  if (!line) return <div className="diff__text diff__text--empty" />
  return <div className={kind ? `diff__text diff__text--${kind}` : 'diff__text'}>{line.text || ' '}</div>
}

export default function DiffView({ left, right, heads, direction }) {
  const [leftTone, rightTone] = diffTones(direction)
  const diff = useMemo(
    () => buildDiffRows(left.text || '', right.text || ''),
    [left.text, right.text]
  )
  const maxNo = Math.max(
    ...diff.rows.map((r) => Math.max(r.left?.no || 0, r.right?.no || 0)),
    1
  )
  const truncated = left.truncated || right.truncated

  // 「上一處 / 下一處」：cur 為目前所在的差異區塊（-1 表示尚未跳轉）
  const bodyRef = useRef(null)
  const headsRef = useRef(null)
  const [cur, setCur] = useState(-1)
  useEffect(() => setCur(-1), [diff])
  const total = diff.hunks.length

  // 差異區塊涵蓋的列：從起點到下一個相同列之前（不含）
  const endOf = (start) => {
    let end = start
    while (end < diff.rows.length && diff.rows[end].type !== 'same') end++
    return end
  }
  const curStart = cur >= 0 ? diff.hunks[cur] : -1
  const curEnd = cur >= 0 ? endOf(curStart) : -1

  // 捲動到第 h 處並置中；區塊太長放不下時從開頭顯示，上方留一列相同內容當作上下文
  const goTo = (h) => {
    setCur(h)
    const body = bodyRef.current
    const rowAt = (i) => body.querySelector(`[data-row="${i}"]`)
    const first = rowAt(diff.hunks[h])
    const last = rowAt(endOf(diff.hunks[h]) - 1)
    const height = last.offsetTop + last.offsetHeight - first.offsetTop
    const headH = headsRef.current.offsetHeight // 固定的標題列會蓋住最上方，可見範圍要扣掉
    const above = headH + Math.max((body.clientHeight - headH - height) / 2, 18)
    body.scrollTo({ top: Math.max(first.offsetTop - above, 0), behavior: 'smooth' })
  }

  return (
    <div className="diff">
      <div className="diff__summary">
        <span className="diff__summary-text">
          {diff.identical
            ? '兩邊內容相同。'
            : diff.lineEndingOnly
              ? '兩邊內容相同，只有換行字元不同（CRLF / LF 或檔尾換行）。'
              : `共 ${total} 處差異。`}
          {!diff.lineEndingOnly && diff.eolDiffers && ' 另外，兩邊的換行字元（CRLF / LF）不同。'}
          {truncated && ' 檔案較大，只比對開頭 100 KB。'}
        </span>
        {total > 0 && (
          <span className="diff__nav">
            {cur >= 0 && (
              <button
                className="link-btn diff__pos"
                title="回到目前這一處差異"
                onClick={() => goTo(cur)}
              >
                第 {cur + 1} / {total} 處
              </button>
            )}
            {/* 循環跳轉：只有一處差異時，捲走後再按一次就能回到該處 */}
            <button className="btn btn--sm" onClick={() => goTo(cur <= 0 ? total - 1 : cur - 1)}>
              上一處
            </button>
            <button className="btn btn--sm" onClick={() => goTo((cur + 1) % total)}>
              下一處
            </button>
          </span>
        )}
      </div>

      <div ref={bodyRef} className="diff__body" style={{ '--no-w': `calc(${String(maxNo).length}ch + 12px)` }}>
        {/* 放在捲動區內並固定於頂端：欄寬與下方內容一致，捲動時仍看得出哪一邊是本機 */}
        <div ref={headsRef} className="diff__heads">
          {heads}
        </div>
        {diff.rows.map((r, i) => {
          const lk = r.type === 'del' || r.type === 'change' ? leftTone : null
          const rk = r.type === 'add' || r.type === 'change' ? rightTone : null
          return (
            <div
              key={i}
              data-row={i}
              className={i >= curStart && i < curEnd ? 'diff__row diff__row--current' : 'diff__row'}
            >
              <Cell line={r.left} kind={lk} />
              <Text line={r.left} kind={lk} />
              <Cell line={r.right} kind={rk} />
              <Text line={r.right} kind={rk} />
            </div>
          )
        })}
      </div>
    </div>
  )
}
