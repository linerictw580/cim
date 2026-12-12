import { useEffect, useMemo, useRef, useState } from 'react'
import { buildDiffRows } from '../diffRows'

// 兩邊文字的逐行比對（docs/sync-design.md §7）。整張表只有一個捲軸，左右一定一起捲動；
// 每一列左右是同一段內容，長行換行後仍對齊。
// left / right：syncPreviewItem 的結果（已確認是文字）；heads：兩邊的標題列（由 UnitPreview 提供）

function Cell({ line, kind }) {
  if (!line) return <div className="diff__no diff__no--empty" />
  return <div className={kind ? `diff__no diff__no--${kind}` : 'diff__no'}>{line.no}</div>
}

function Text({ line, kind }) {
  if (!line) return <div className="diff__text diff__text--empty" />
  return <div className={kind ? `diff__text diff__text--${kind}` : 'diff__text'}>{line.text || ' '}</div>
}

export default function DiffView({ left, right, heads }) {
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
  const [cur, setCur] = useState(-1)
  useEffect(() => setCur(-1), [diff])
  const total = diff.hunks.length

  const goTo = (h) => {
    setCur(h)
    const row = bodyRef.current?.querySelector(`[data-row="${diff.hunks[h]}"]`)
    // 差異區塊上方留一列相同內容當作上下文
    if (row) bodyRef.current.scrollTo({ top: Math.max(row.offsetTop - 18, 0), behavior: 'smooth' })
  }

  // 目前差異區塊涵蓋的列：從起點到下一個相同列之前
  const curStart = cur >= 0 ? diff.hunks[cur] : -1
  let curEnd = curStart
  while (curStart >= 0 && curEnd < diff.rows.length && diff.rows[curEnd].type !== 'same') curEnd++

  return (
    <div className="diff">
      <div className="diff__heads">{heads}</div>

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
              <span className="diff__pos">
                第 {cur + 1} / {total} 處
              </span>
            )}
            <button className="btn btn--sm" disabled={cur <= 0} onClick={() => goTo(cur - 1)}>
              上一處
            </button>
            <button
              className="btn btn--sm"
              disabled={cur >= total - 1}
              onClick={() => goTo(cur + 1)}
            >
              下一處
            </button>
          </span>
        )}
      </div>

      <div ref={bodyRef} className="diff__body" style={{ '--no-w': `calc(${String(maxNo).length}ch + 12px)` }}>
        {diff.rows.map((r, i) => {
          const lk = r.type === 'del' || r.type === 'change' ? 'del' : null
          const rk = r.type === 'add' || r.type === 'change' ? 'add' : null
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
