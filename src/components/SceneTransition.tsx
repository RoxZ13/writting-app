import { useRef, useState, type FormEvent } from 'react'
import type { Scene } from '../db/db'
import { canInsertSceneTransition, createNote, createSceneTransition } from '../db/repo'
import { isPlaceholder, sceneName, type ProjectData } from '../lib/hooks'
import { Modal } from '../lib/ui'
import { toastUndo, undoable } from '../lib/undo'

export function SceneTransition({ data, from, onClose }: { data: ProjectData; from: Scene; onClose: () => void }) {
  const [targetId, setTargetId] = useState('')
  const [variants, setVariants] = useState([''])
  const [chosen, setChosen] = useState(0)
  const [putBefore, setPutBefore] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const to = data.sceneById.get(targetId)
  const canInsert = !!to && canInsertSceneTransition(from, to, data.chapterById.get(to.chapterId))
  const insert = canInsert && putBefore
  const text = variants[chosen].trim()
  const groups = [
    ...data.outline.map(({ chapter, scenes }) => ({ title: chapter.title, id: chapter.id, scenes })),
    { title: 'Пока без места', id: 'pool', scenes: data.pool.scenes },
  ].map((group) => ({
    ...group,
    scenes: group.scenes.filter((scene) => scene.id !== from.id && !isPlaceholder(scene, data)),
  })).filter((group) => group.scenes.length > 0)

  const save = async (asScene: boolean) => {
    if (!to || (asScene && !text) || pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      if (asScene) {
        await undoable('сцена-переход', () => createSceneTransition(data.project.id, from.id, to.id, text, insert))
      } else {
        const question = `Что должно измениться между «${sceneName(data, from)}» и «${sceneName(data, to)}», чтобы вторая сцена стала возможной?`
        const ideas = variants.map((variant) => variant.trim()).filter(Boolean).map((variant) => `• ${variant}`)
        await undoable('вопрос о переходе', () => createNote([question, ...ideas].join('\n\n'), 'question', data.project.id))
      }
      onClose()
      toastUndo(asScene ? (insert ? 'Сцена добавлена перед второй сценой' : 'Сцена в «Пока без места»') : 'Вопрос во «Входящих»')
    } catch (failure) {
      setError(failure instanceof Error && failure.name === 'SceneTransitionError'
        ? failure.message
        : 'Не удалось сохранить переход. Попробуй ещё раз.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void save(true)
  }

  const changeVariant = (index: number, value: string) => {
    setVariants((current) => current.map((variant, at) => at === index ? value : variant))
    setChosen(index)
  }

  const sceneCard = (scene: Scene, position: string) => (
    <div className="transition-anchor">
      <span className="small muted">{position} · {data.chapterById.get(scene.chapterId)?.title ?? 'Пока без места'}</span>
      <strong>{sceneName(data, scene)}</strong>
      {(scene.goal || scene.excerpt) && <p>{scene.goal || scene.excerpt}</p>}
    </div>
  )

  return (
    <Modal label="Придумать переход" className="scene-transition" onClose={() => { if (!pending.current) onClose() }}>
      <form className="stack" onSubmit={onSubmit}>
        <h2>Придумать переход</h2>
        <label>
          <span className="field-label">Вторая сцена</span>
          <select className="select" value={targetId} onChange={(event) => { setTargetId(event.target.value); setPutBefore(true); setError('') }} disabled={busy}>
            <option value="">Выбери сцену</option>
            {groups.map((group) => (
              <optgroup key={group.id} label={group.title}>
                {group.scenes.map((scene) => <option key={scene.id} value={scene.id}>{sceneName(data, scene)}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="transition-anchors">
          {sceneCard(from, 'Первая сцена')}
          {to && sceneCard(to, 'Вторая сцена')}
        </div>
        {to && (
          <>
            <fieldset className="transition-variants stack">
              <legend>Что делает вторую сцену возможной?</legend>
              {variants.map((variant, index) => (
                <div key={index} className="transition-variant">
                  {variants.length > 1 && (
                    <label className="row small">
                      <input type="radio" name="transition-variant" checked={chosen === index} onChange={() => setChosen(index)} disabled={busy} />
                      Вариант {index + 1}
                    </label>
                  )}
                  <textarea
                    className="textarea"
                    aria-label={variants.length === 1 ? 'Описание перехода' : `Описание варианта ${index + 1}`}
                    rows={2}
                    value={variant}
                    onChange={(event) => changeVariant(index, event.target.value)}
                    disabled={busy}
                  />
                </div>
              ))}
              {variants.length === 1 && (
                <button type="button" className="btn sm ghost transition-add" onClick={() => setVariants((current) => current.length < 2 ? [...current, ''] : current)} disabled={busy}>
                  + Ещё вариант
                </button>
              )}
            </fieldset>
            {canInsert ? (
              <label className="row small">
                <input type="checkbox" checked={putBefore} onChange={(event) => setPutBefore(event.target.checked)} disabled={busy} />
                Поставить перед второй сценой
              </label>
            ) : <p className="small muted transition-destination">Новая сцена появится в «Пока без места».</p>}
          </>
        )}
        {error && <p className="danger transition-destination" role="alert">{error}</p>}
        <div className="row transition-actions">
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy}>Отмена</button>
          <button type="button" className="btn" onClick={() => void save(false)} disabled={!to || busy}>Сохранить вопрос</button>
          <button type="submit" className="btn primary" disabled={!to || !text || busy}>Создать сцену</button>
        </div>
      </form>
    </Modal>
  )
}
