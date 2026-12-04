import { useEffect, useState } from 'react'

// 同步單元的內容預覽（唯讀）。sides 有兩個時並排顯示，方便比較本機與 repo 的差異。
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

function Pane({ path, side, profile, title }) {
  const [data, setData] = useState(null)

  useEffect(() => {
    let alive = true
    window.api.syncPreviewItem(path, side, profile).then((r) => alive && setData(r))
    return () => {
      alive = false
    }
  }, [path, side, profile])

  return (
    <div className="unit-preview__pane">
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

export default function UnitPreview({ path, sides }) {
  return (
    <div className="unit-preview" style={{ '--cols': sides.length }}>
      {sides.map((s) => (
        <Pane key={`${s.side}:${s.profile || ''}`} path={path} {...s} />
      ))}
    </div>
  )
}
