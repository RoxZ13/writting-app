import { useEffect, useRef, useState } from 'react'
import type { Scene } from '../db/db'
import { changeSceneOrderRule, type SceneDestination } from '../db/repo'
import { isLocked, isPlaceholder, sceneName, type ProjectData } from '../lib/hooks'
import { hasScenePlan, type SceneOrderRule } from '../lib/scene-order'
import { toastUndo, undoable } from '../lib/undo'

export type MoveBoardScene = (sceneId: string, destination: SceneDestination) => Promise<boolean>

export function ScenePlacement({ data, scene, onMove, expanded = false }: { data: ProjectData; scene: Scene; onMove: MoveBoardScene; expanded?: boolean }) {
  const [open, setOpen] = useState(expanded)
  const section = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (!expanded) return
    const frame = requestAnimationFrame(() => section.current?.scrollIntoView({ block: 'nearest' }))
    return () => cancelAnimationFrame(frame)
  }, [expanded])
  const [chapterId, setChapterId] = useState(scene.chapterId === data.pool.chapter?.id ? 'pool' : scene.chapterId)
  const [slot, setSlot] = useState('end')
  const [busy, setBusy] = useState(false)
  if (isLocked(data, scene.chapterId)) return <p className="small muted">Глава зафиксирована</p>
  const siblings = (chapterId === 'pool' ? data.pool.scenes : data.scenes).filter((item) => (
    item.id !== scene.id && (chapterId === 'pool' || item.chapterId === chapterId) && !isPlaceholder(item, data)
  ))
  const submit = async () => {
    setBusy(true)
    try {
      if (await onMove(scene.id, { chapterId, slot: slot === 'start' || slot === 'end' ? slot : { before: slot } })) setOpen(false)
    } finally {
      setBusy(false)
    }
  }
  return (
    <details ref={section} className="scene-placement" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Переместить сцену</summary>
      <div className="scene-placement-fields">
        <label>Куда<select className="select" value={chapterId} onChange={(e) => { setChapterId(e.target.value); setSlot('end') }}>
          <option value="pool">Пока без места</option>
          {data.chapters.map((chapter) => <option key={chapter.id} value={chapter.id} disabled={chapter.locked}>{chapter.title}</option>)}
        </select></label>
        {siblings.length > 0 && <label>На какое место<select className="select" value={slot} onChange={(e) => setSlot(e.target.value)}>
          <option value="start">В начало</option>
          {siblings.map((item) => <option key={item.id} value={item.id}>Перед «{sceneName(data, item)}»</option>)}
          <option value="end">В конец</option>
        </select></label>}
        <button type="button" className="btn" disabled={busy} onClick={() => void submit()}>Перенести</button>
      </div>
    </details>
  )
}

export function SceneOrderRules({ data, scene, expanded }: { data: ProjectData; scene: Scene; expanded?: boolean }) {
  const [position, setPosition] = useState<SceneOrderRule['position']>('after')
  const [anchorId, setAnchorId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const anchors = [...data.scenes, ...data.pool.scenes].filter((item) => item.id !== scene.id && !isPlaceholder(item, data))
  const currentRules = (scene.orderRules ?? []).filter((rule) => data.sceneById.has(rule.sceneId))
  const ready = hasScenePlan(scene)
  const save = async (id: string, next?: SceneOrderRule['position']) => {
    setBusy(true)
    setError('')
    try {
      const result = await undoable('связь сцен', () => changeSceneOrderRule(scene.id, id, next))
      if (result === 'saved') {
        setAnchorId('')
        toastUndo(next ? 'Связь сохранена' : 'Связь снята')
      } else {
        setError(result === 'cycle' ? 'Эта связь противоречит уже заданным связям.' : result === 'incomplete' ? 'Заполни название и описание сцены.' : 'Связанная сцена больше недоступна.')
      }
    } catch {
      setError('Не удалось сохранить связь. Попробуй ещё раз.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <details className="sheet-section sheet-ref-fold scene-order-rules" open={expanded || undefined}>
      <summary><span>Связи в порядке чтения</span>{currentRules.length > 0 && <span className="small muted">{currentRules.length}</span>}</summary>
      <div className="sheet-fold-body stack">
        {currentRules.map((rule) => {
          const name = sceneName(data, data.sceneById.get(rule.sceneId)!)
          return <div className="scene-order-rule" key={rule.sceneId}>
            <span>{rule.position === 'after' ? 'После' : 'Перед'} «{name}»</span>
            <button type="button" className="icon-btn" disabled={busy} aria-label={`Снять связь со сценой «${name}»`} onClick={() => void save(rule.sceneId)}>×</button>
          </div>
        })}
        {!ready ? <p className="small muted">Заполни название и описание сцены, чтобы закрепить её порядок.</p>
          : anchors.length > 0 && <div className="scene-placement-fields">
            <label>Эта сцена идёт<select className="select" value={position} onChange={(event) => setPosition(event.target.value as SceneOrderRule['position'])}>
              <option value="after">После</option><option value="before">Перед</option>
            </select></label>
            <label>Связанная сцена<select className="select" value={anchorId} onChange={(event) => setAnchorId(event.target.value)}>
              <option value="">Выбери сцену</option>
              {anchors.map((anchor) => <option key={anchor.id} value={anchor.id}>{sceneName(data, anchor)} · {data.chapterById.get(anchor.chapterId)?.title}</option>)}
            </select></label>
            <button type="button" className="btn" disabled={busy || !anchorId} onClick={() => void save(anchorId, position)}>Закрепить связь</button>
          </div>}
        {error && <p className="small" role="alert">{error}</p>}
      </div>
    </details>
  )
}
