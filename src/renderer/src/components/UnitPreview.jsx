import { useEffect, useState } from 'react'
import DiffView from './DiffView'

// 同步單元的內容預覽（唯讀）。sides 有兩個時：兩邊都是文字就逐行比對（DiffView），
// 否則並排顯示（資料夾、二進位檔、只有一邊存在）。規格見 docs/sync-design.md §7。
// sides: [{ side: 'local' | 'repo', profile?, title }]

function formatSize(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function TextBlock({ data }) {
  if (data.binary)
    return <p className="field__hint">二進位檔（{formatSize(data.size)}），不顯示內容。</p>
  return (
    <>
      <pre className="unit-preview__pre">{data.text || '（空白）'}</pre>
      {data.truncated && (
        <p className="field__hint">檔案較大（{formatSize(data.size)}），只顯示開頭 100 KB。</p>
      )}
    </>
  )
}

function PaneHead({ path, side, profile, title, data }) {
  return (
    <div className="unit-preview__head">
      <span>{title}</span>
      {data?.ok && data.exists && (
        <button
          className="link-btn"
          title={data.type === 'key' ? '選取 settings.json' : undefined}
          onClick={() => window.api.syncRevealItem(path, side, profile)}
        >
          在檔案總管中顯示
        </button>
      )}
    </div>
  )
}

function Pane({ path, side, profile, title, data }) {
  return (
    <div className="unit-preview__pane">
      <PaneHead path={path} side={side} profile={profile} title={title} data={data} />
      {!data ? (
        <p className="field__hint">讀取中…</p>
      ) : !data.ok ? (
        <p className="field__hint field__hint--error">{data.error}</p>
      ) : !data.exists ? (
        <p className="field__hint">（不存在）</p>
      ) : data.type === 'dir' ? (
        <>
          <ul className="unit-preview__files">
            {data.files.map((f) => (
              <li key={f.path}>
                {f.path}
                <span className="sync-list__count"> · {formatSize(f.size)}</span>
              </li>
            ))}
          </ul>
          {data.main ? (
            <>
              <div className="unit-preview__sub">{data.main.path}</div>
              <TextBlock data={data.main} />
            </>
          ) : (
            <p className="field__hint">沒有可預覽的 .md 檔。</p>
          )}
        </>
      ) : (
        <TextBlock data={data} />
      )}
    </div>
  )
}

// 可以逐行比對：存在、是單一檔案或 settings 鍵、不是二進位檔
const isText = (d) => d?.ok && d.exists && (d.type === 'file' || d.type === 'key') && !d.binary

export default function UnitPreview({ path, sides }) {
  const sideKey = sides.map((s) => `${s.side}:${s.profile || ''}`).join('|')
  const [data, setData] = useState({}) // sideKey 中每一邊的 key → 預覽結果

  useEffect(() => {
    let alive = true
    setData({})
    for (const s of sides) {
      const k = `${s.side}:${s.profile || ''}`
      window.api
        .syncPreviewItem(path, s.side, s.profile)
        .then((r) => alive && setData((prev) => ({ ...prev, [k]: r })))
    }
    return () => {
      alive = false
    }
    // sides 每次 render 都是新陣列，以 sideKey 判斷來源是否真的改變
  }, [path, sideKey])

  const dataOf = (s) => data[`${s.side}:${s.profile || ''}`]
  if (sides.length === 2 && sides.every((s) => isText(dataOf(s)))) {
    return (
      <div className="unit-preview unit-preview--diff">
        <DiffView
          left={dataOf(sides[0])}
          right={dataOf(sides[1])}
          heads={sides.map((s) => (
            <PaneHead key={`${s.side}:${s.profile || ''}`} path={path} {...s} data={dataOf(s)} />
          ))}
        />
      </div>
    )
  }
  return (
    <div className="unit-preview" style={{ '--cols': sides.length }}>
      {sides.map((s) => (
        <Pane key={`${s.side}:${s.profile || ''}`} path={path} {...s} data={dataOf(s)} />
      ))}
    </div>
  )
}
