import { useMemo, useRef, useState } from 'react'
import type { Scene } from '../db/db'
import { placeSceneEvent, renameSceneMoment } from '../db/repo'
import { chronologyOf, eventMomentOf, momentLabel } from '../lib/chronology'
import { isPlaceholder, sceneName, type ProjectData } from '../lib/hooks'
import { InlineEdit } from '../lib/ui'
import { toastUndo, undoable } from '../lib/undo'

export function SceneChronology({ data, scene, expanded }: { data: ProjectData; scene: Scene; expanded?: boolean }) {
  const [relation, setRelation] = useState<'before' | 'after' | 'together'>('after')
  const [anchorId, setAnchorId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const pending = useRef(false)
  const { moments } = useMemo(() => chronologyOf([...data.scenes, ...data.pool.scenes].filter((item) => !isPlaceholder(item, data))), [data])
  const momentId = eventMomentOf(scene)?.id
  const current = moments.findIndex((moment) => moment.id === momentId)
  const currentMoment = moments[current]
  const targets = moments.flatMap((moment, index) => {
    const anchor = moment.scenes.find((item) => item.id !== scene.id)
    return anchor ? [{ anchor, title: momentLabel(moment, index) }] : []
  })
  const selected = targets.find(({ anchor }) => anchor.id === anchorId)?.anchor
  const setPlacement = async (placement: Parameters<typeof placeSceneEvent>[1]) => {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError(false)
    try {
      const result = await undoable('хронология сцены', () => placeSceneEvent(scene.id, placement))
      if (result === 'unavailable') setError(true)
      if (result === 'changed') toastUndo(placement.position === 'unset' ? 'Время сцены убрано' : 'Хронология обновлена')
    } catch {
      setError(true)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const renameMoment = async (title: string) => {
    if (!currentMoment) return
    setError(false)
    try {
      if (!await undoable('название момента', () => renameSceneMoment(scene.id, currentMoment.id, title))) setError(true)
    } catch {
      setError(true)
    }
  }

  return (
    <details className="sheet-section sheet-ref-fold scene-chronology" open={expanded || undefined}>
      <summary><span>Хронология</span><span className="small muted">{currentMoment ? momentLabel(currentMoment, current) : 'Без времени'}</span></summary>
      <div className="sheet-fold-body stack scene-chronology-controls">
        {currentMoment && (
          <label>
            <span className="field-label">Название момента</span>
            <InlineEdit className="input" label="Название момента" placeholder="Например, ночь перед советом" value={currentMoment.label ?? ''} onSave={(title) => void renameMoment(title)} />
          </label>
        )}
        {targets.length > 0 && (
          <>
            <label>
              <span className="field-label">Когда происходит</span>
              <select className="select" value={relation} disabled={busy} onChange={(event) => setRelation(event.target.value as typeof relation)}>
                <option value="before">До другого момента</option>
                <option value="after">После другого момента</option>
                <option value="together">Одновременно</option>
              </select>
            </label>
            <label>
              <span className="field-label">Момент для привязки</span>
              <select className="select" value={selected?.id ?? ''} disabled={busy} onChange={(event) => setAnchorId(event.target.value)}>
                <option value="">Выбери момент</option>
                {targets.map(({ anchor, title }) => (
                  <option key={anchor.id} value={anchor.id}>{title} · {sceneName(data, anchor)}</option>
                ))}
              </select>
            </label>
          </>
        )}
        {error && <p className="small" role="alert">Момент изменился или не сохранился. Выбери позицию и попробуй ещё раз.</p>}
        <div className="row">
          {targets.length > 0 ? (
            <button type="button" className="btn" disabled={!selected || busy} onClick={() => { if (selected) void setPlacement({ position: relation, anchorId: selected.id }) }}>
              Поставить в хронологию
            </button>
          ) : current < 0 && (
            <button type="button" className="btn" disabled={busy} onClick={() => void setPlacement({ position: 'first' })}>
              Поставить первой
            </button>
          )}
          {current >= 0 && <button type="button" className="btn ghost" disabled={busy} onClick={() => void setPlacement({ position: 'unset' })}>Убрать время</button>}
        </div>
      </div>
    </details>
  )
}
