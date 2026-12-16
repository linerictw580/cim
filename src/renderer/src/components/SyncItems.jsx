import { useState } from 'react'
import Dropdown from './Dropdown'
import ConfirmDialog from './ConfirmDialog'
import UnitPreview from './UnitPreview'
import { ChevronDownIcon } from './icons'

// 項目管理：repo 內每個項目屬於哪個 profile、改變歸屬、設為 / 取消不同步；點項目名稱可預覽 repo 內容。
// 操作只改 repo；各裝置下次同步時才會套用（例如移到本機沒訂閱的 profile 後，會詢問是否刪除本機的那份）。

const IGNORE = '__ignore'

function displayName(path) {
  const i = path.indexOf('#')
  return i >= 0 ? `settings.json › ${path.slice(i + 1)}` : path
}

export default function SyncItems({ status }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(null)
  const [confirmIgnore, setConfirmIgnore] = useState(null) // path
  const [expanded, setExpanded] = useState(() => new Set()) // 展開預覽的 path

  const toggleExpand = (path) =>
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  const labelOf = (id) => (status.profiles.find((p) => p.id === id) || {}).label || id

  const load = async () => {
    setBusy(true)
    setError(null)
    const r = await window.api.syncListItems()
    setBusy(false)
    if (!r.ok) return setError(r.error || '讀取失敗')
    setData(r)
  }

  const toggle = async () => {
    if (!open && !data) await load()
    setOpen((v) => !v)
  }

  const run = async (fn) => {
    setBusy(true)
    setError(null)
    const r = await fn()
    setBusy(false)
    if (!r.ok) return setError(r.error || '操作失敗')
    await load()
  }

  const onPick = (path, value) => {
    if (value === IGNORE) return setConfirmIgnore(path)
    run(() => window.api.syncMoveItem(path, value))
  }

  const options = [
    ...status.profiles.map((p) => ({
      value: p.id,
      label: status.subscribed.includes(p.id) ? p.label : `${p.label}（本機未訂閱）`
    })),
    { value: IGNORE, label: '不同步' }
  ]

  return (
    <div className="field field--wide">
      <span className="field__label">項目管理</span>
      <div className="sync-run__bar">
        <button className="btn" disabled={busy} onClick={toggle}>
          {open ? '收合' : '檢視已同步的項目'}
        </button>
        {busy && <span className="field__hint">處理中…</span>}
      </div>
      {error && <p className="field__hint field__hint--error">{error}</p>}

      {open && data && (
        <>
          <p className="field__hint">
            改變歸屬會立即更新 repo；其他裝置下次同步時套用。移到某裝置沒訂閱的群組
            後，該裝置會詢問是否刪除本機的那份。
          </p>
          {data.units.length === 0 ? (
            <p className="empty">repo 內還沒有任何項目。</p>
          ) : (
            <ul className="sync-list sync-list--menus">
              {data.units.map((u) => (
                <li key={u.path} className="sync-list__entry">
                  <div className="sync-list__row">
                    <button
                      className={`sync-run__item unit-toggle ${expanded.has(u.path) ? 'is-open' : ''}`}
                      title="預覽內容"
                      onClick={() => toggleExpand(u.path)}
                    >
                      <span className="sync-list__name">
                        <span className="unit-toggle__chevron">
                          <ChevronDownIcon />
                        </span>
                        <span>
                          {displayName(u.path)}{' '}
                          {u.sensitive && <span className="sync-warn">可能含機密</span>}
                        </span>
                      </span>
                      {u.profiles.length > 1 && (
                        <span className="field__hint--error">
                          同時出現在多個群組，請選擇要保留的群組
                        </span>
                      )}
                    </button>
                    <Dropdown
                      align="right"
                      value={u.profiles.length === 1 ? u.profiles[0] : ''}
                      options={
                        u.profiles.length === 1
                          ? options
                          : [{ value: '', label: '請選擇…' }, ...options]
                      }
                      onChange={(v) => v && onPick(u.path, v)}
                    />
                  </div>
                  {expanded.has(u.path) && (
                    <UnitPreview
                      path={u.path}
                      sides={u.profiles.map((pid) => ({
                        side: 'repo',
                        profile: pid,
                        title: `repo（${labelOf(pid)}）`
                      }))}
                    />
                  )}
                </li>
              ))}
            </ul>
          )}

          {data.ignored.length > 0 && (
            <div className="unit-group">
              <div className="unit-group__title">
                不同步
                <span className="sync-list__count">· {data.ignored.length} 項</span>
              </div>
              <ul className="sync-list sync-list--narrow">
                {data.ignored.map((path) => (
                  <li key={path} className="sync-list__row">
                    <span className="sync-list__name">{displayName(path)}</span>
                    <button
                      className="btn btn--sm"
                      disabled={busy}
                      onClick={() => run(() => window.api.syncSetItemIgnored(path, false))}
                    >
                      恢復同步
                    </button>
                  </li>
                ))}
              </ul>
              <p className="field__hint">恢復後，下次同步時會以新項目詢問要歸到哪個群組。</p>
            </div>
          )}
        </>
      )}

      <ConfirmDialog
        open={!!confirmIgnore}
        title="設為不同步"
        message={
          confirmIgnore
            ? `「${displayName(confirmIgnore)}」會從 repo 移除，之後所有裝置都不再同步它；各裝置本機現有的檔案會保留。`
            : ''
        }
        confirmText="設為不同步"
        onConfirm={() => {
          const path = confirmIgnore
          setConfirmIgnore(null)
          run(() => window.api.syncSetItemIgnored(path, true))
        }}
        onCancel={() => setConfirmIgnore(null)}
      />
    </div>
  )
}
