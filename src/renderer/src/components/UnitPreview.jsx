import { useEffect, useState } from 'react'
import DiffView from './DiffView'
import { diffTones } from '../syncDecisions'

// 同步單元的內容預覽（唯讀）。sides 有兩個時：兩邊都是文字就逐行比對（DiffView），
// 兩邊都是資料夾就列出檔案狀態並逐檔比對（DirDiff），否則並排顯示（二進位檔、只有一邊存在）。
// 規格見 docs/sync-design.md §7。
// sides: [{ side: 'local' | 'repo', profile?, title }]
// direction: 'push' | 'pull' | null（同步方向，決定差異的顏色；見 syncDecisions 的 diffTones）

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

const isDir = (d) => d?.ok && d.exists && d.type === 'dir'

// 「只在本機」/「只在 repo（通用）」：中文與英文之間留一個空格
const onlyIn = (title) => `只在${/^[a-z]/i.test(title) ? ' ' : ''}${title}`

// 兩邊都是資料夾：上方列出檔案與狀態（有差異的在前），下方以單一檔案的方式顯示選取的檔案。
// mainPath：全部相同時預設選取的檔案
function DirDiff({ path, sides, mainPath, direction }) {
  const [left, right] = sides
  const [result, setResult] = useState(null)
  const [selected, setSelected] = useState(null)

  // 來源改變時由呼叫端以 key 重新掛載，這裡只需讀取一次
  useEffect(() => {
    let alive = true
    const ref = (s) => ({ side: s.side, profile: s.profile })
    window.api.syncCompareItemDirs(path, ref(left), ref(right)).then((r) => {
      if (!alive) return
      setResult(r)
      if (r.ok) setSelected(r.files.find((f) => f.status !== 'same')?.path || mainPath)
    })
    return () => {
      alive = false
    }
  }, [])

  if (!result) return <p className="field__hint">讀取中…</p>
  if (!result.ok) return <p className="field__hint field__hint--error">{result.error}</p>

  const { files } = result
  const different = files.filter((f) => f.status !== 'same').length
  const label = {
    changed: '已修改',
    left: onlyIn(left.title),
    right: onlyIn(right.title),
    same: '相同'
  }
  const [leftTone, rightTone] = diffTones(direction)
  const tone = { changed: 'changed', left: leftTone, right: rightTone, same: 'same' }
  const file = files.find((f) => f.path === selected)
  const fileSides =
    file?.status === 'left' ? [left] : file?.status === 'right' ? [right] : sides

  return (
    <>
      <div className="unit-preview__sub">
        {different === 0
          ? `${files.length} 個檔案的內容全部相同。`
          : `${different} 個檔案有差異，${files.length - different} 個相同。`}
      </div>
      <ul className="dir-diff__files">
        {files.map((f) => (
          <li key={f.path}>
            <button
              className={`dir-diff__file ${f.path === selected ? 'is-selected' : ''}`}
              aria-pressed={f.path === selected}
              onClick={() => setSelected(f.path)}
            >
              <span className="dir-diff__name">{f.path}</span>
              <span className={`dir-diff__status dir-diff__status--${tone[f.status]}`}>
                {label[f.status]}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {file && (
        <>
          <div className="dir-diff__title">{file.path}</div>
          <UnitPreview key={file.path} path={`${path}/${file.path}`} sides={fileSides} direction={direction} />
        </>
      )}
    </>
  )
}

export default function UnitPreview({ path, sides, direction = null }) {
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
          direction={direction}
          heads={sides.map((s) => (
            <PaneHead key={`${s.side}:${s.profile || ''}`} path={path} {...s} data={dataOf(s)} />
          ))}
        />
      </div>
    )
  }
  if (sides.length === 2 && sides.every((s) => isDir(dataOf(s)))) {
    const main = sides.map((s) => dataOf(s).main).find(Boolean)
    return (
      <div className="unit-preview unit-preview--diff">
        <DirDiff
          key={`${path}|${sideKey}`}
          path={path}
          sides={sides}
          mainPath={main?.path || null}
          direction={direction}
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
