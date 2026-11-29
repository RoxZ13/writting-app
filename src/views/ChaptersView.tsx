import { useRef, useState } from 'react'
import { db, type Chapter, type Scene } from '../db/db'
import { alive, atomic, createChapter, createScene, movePlannedScene, patch } from '../db/repo'
import { documentChapterName, isLocked, sceneName, writingScene, type ProjectData } from '../lib/hooks'
import { go } from '../lib/router'
import { undoable, toastUndo } from '../lib/undo'
import { Modal, toast } from '../lib/ui'
import { isChapterDraftComplete } from '../lib/writing-progress'
import { Icon } from '../components/Icon'
import { GestureActionButton } from '../components/SceneActions'

type DocumentAction = 'actions' | 'edit' | 'move'

function documentName(data: ProjectData, scene: Scene, chapterName: string, siblings: Scene[]) {
  const title = scene.title.trim()
  if (title && title !== 'Первая сцена') return title
  if (siblings.length === 1 && data.chapterIndex.has(scene.chapterId)) return chapterName
  return `Сцена ${siblings.findIndex(({ id }) => id === scene.id) + 1}`
}

export function ChaptersView({ data, phoneDocuments }: { data: ProjectData; phoneDocuments: boolean }) {
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const [chapterMenu, setChapterMenu] = useState<string>()
  const [selected, setSelected] = useState<string>()
  const opening = useRef(false)
  const recent = writingScene(data)
  const recentChapter = recent && data.chapterById.get(recent.chapterId)
  const ready = data.outline.filter(({ chapter, scenes }) => isChapterDraftComplete(chapter, scenes)).length
  const selectedScene = selected && data.sceneById.get(selected)
  const groups: { chapter?: Chapter; scenes: Scene[] }[] = [...data.outline, ...(data.pool.scenes.length ? [data.pool] : [])]

  const openDraft = async (existing?: Chapter, append = false) => {
    if (opening.current) return
    opening.current = true
    try {
      const scene = await atomic(['chapters', 'scenes', 'texts'], async () => {
        const chapter = existing ? await db.chapters.get(existing.id) : await createChapter(data.project.id, title.trim() || `Глава ${data.chapters.length + 1}`)
        if (!chapter || chapter.deleted) throw new Error('Chapter unavailable')
        const first = alive(await db.scenes.where('chapterId').equals(chapter.id).toArray()).sort((a, b) => a.order - b.order)[0]
        if (first && !append) return first
        if (chapter.locked) throw new Error('Chapter locked')
        if (chapter.draftComplete) await patch<Chapter>('chapters', chapter.id, { draftComplete: false })
        return createScene(data.project.id, chapter.id, '')
      })
      setAdding(false)
      setTitle('')
      go({ view: 'text', sceneId: scene.id })
    } catch {
      toast('Не удалось открыть черновик. Проверь, что глава доступна для записи.')
    } finally {
      opening.current = false
    }
  }

  const toggleComplete = async (chapter: Chapter, complete: boolean) => {
    try {
      await undoable('готовность главы', () => patch<Chapter>('chapters', chapter.id, { draftComplete: complete }))
      setChapterMenu(undefined)
      toastUndo(complete ? 'Глава дописана' : 'Глава возвращена в работу')
    } catch {
      toast('Не удалось изменить готовность главы.')
    }
  }

  return (
    <section className="writing-hub document-library">
      <header className="writing-hub-head">
        <div><h1>Главы</h1>{data.chapters.length > 0 && <span className="small muted document-tally">{ready} из {data.chapters.length} дописано</span>}</div>
        <button type="button" className="btn" aria-expanded={adding} onClick={() => setAdding(!adding)}>+ Глава</button>
      </header>
      {adding && <form className="chapter-create" onSubmit={(event) => { event.preventDefault(); void openDraft() }}>
        <input autoFocus className="input" aria-label="Название главы" placeholder={`Глава ${data.chapters.length + 1}`} value={title} onChange={(event) => setTitle(event.target.value)} />
        <button className="btn primary">Открыть черновик</button>
      </form>}
      {recent && <button type="button" className="continue-draft" onClick={() => go({ view: 'text', resume: true })}>
        <Icon name="pen" size={19} />
        <span><strong>Продолжить писать</strong><span>{recentChapter ? documentChapterName(data, recentChapter) : sceneName(data, recent)}</span></span>
        <span aria-hidden="true">→</span>
      </button>}

      {groups.map(({ chapter, scenes }) => {
        const chapterName = chapter ? documentChapterName(data, chapter) : 'Пока без главы'
        const complete = !!chapter && !chapter.pool && isChapterDraftComplete(chapter, scenes)
        return <section className="document-chapter" key={chapter?.id ?? 'unplaced'} aria-label={chapterName} data-draft-complete={complete || undefined}>
          <header className="document-chapter-head">
            <h2>{chapterName}</h2>
            {complete && <span className="document-ready"><Icon name="check" size={14} /> Дописана</span>}
            {chapter && !chapter.locked && <button type="button" className="icon-btn" aria-label={`Новый документ в «${chapterName}»`}
              onClick={() => void openDraft(chapter, true)}>+</button>}
            {chapter && !chapter.pool && <button type="button" className="icon-btn" aria-label={`Действия с главой «${chapterName}»`}
              aria-expanded={chapterMenu === chapter.id} onClick={() => setChapterMenu(chapterMenu === chapter.id ? undefined : chapter.id)}><Icon name="more" size={18} /></button>}
          </header>
          {chapter && chapterMenu === chapter.id && <div className="document-chapter-actions">
            <button className="btn ghost" disabled={!scenes.length && !complete} onClick={() => void toggleComplete(chapter, !complete)}>
              {complete ? 'Вернуть главу в работу' : 'Отметить главу дописанной'}
            </button>
          </div>}
          <div className="chapter-documents">
            {scenes.map((scene, index) => {
              const name = documentName(data, scene, chapterName, scenes)
              const preview = scene.excerpt?.trim() || scene.goal.trim() || (index === 0 && chapter?.goal.trim())
              return <GestureActionButton key={scene.id} className="chapter-document-open" ariaLabel={name === chapterName ? name : `${chapterName} · ${name}`}
                ariaDescription="Нажми для текста, удерживай для действий" swipe={false}
                onOpen={() => go({ view: 'text', sceneId: scene.id })} onActions={() => setSelected(scene.id)}>
                <span className="chapter-document-preview">
                  <span className="chapter-document-head" aria-hidden="true"><Icon name="note" size={17} />
                    <span className="chapter-document-title" title={chapterName}>{chapterName}</span></span>
                  {name !== chapterName && <strong className="document-scene-name">{name}</strong>}
                  {preview && <p aria-hidden="true">{preview}</p>}
                </span>
              </GestureActionButton>
            })}
            {!scenes.length && chapter && !chapter.locked && <button className="btn ghost document-empty" onClick={() => void openDraft(chapter)}>+ Первый документ</button>}
            {!scenes.length && chapter?.locked && <p className="small muted">Глава зафиксирована</p>}
          </div>
        </section>
      })}
      {!data.chapters.length && !adding && <div className="empty">Создай главу, чтобы начать писать.</div>}

      {!phoneDocuments && <nav className="writing-hub-tools" aria-label="Планирование">
        <button className="btn ghost" onClick={() => go({ view: 'inbox', organize: true })}><Icon name="inbox" size={17} /> Разобрать заметки</button>
        <button className="btn ghost" onClick={() => go({ view: 'board' })}><Icon name="plan" size={17} /> Доска сюжета</button>
        <button className="btn ghost" onClick={() => go({ view: 'book' })}><Icon name="settings" size={17} /> Параметры книги</button>
      </nav>}
      {selectedScene && <DocumentMenu key={selectedScene.id} data={data} scene={selectedScene} onClose={() => setSelected(undefined)} />}
    </section>
  )
}

function DocumentMenu({ data, scene, onClose }: { data: ProjectData; scene: Scene; onClose: () => void }) {
  const [action, setAction] = useState<DocumentAction>('actions')
  const [name, setName] = useState(scene.title === 'Первая сцена' ? '' : scene.title)
  const [goal, setGoal] = useState(scene.goal)
  const [destination, setDestination] = useState(data.chapterIndex.has(scene.chapterId) ? scene.chapterId : 'pool')
  const [slot, setSlot] = useState('end')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const chapter = data.chapterById.get(scene.chapterId)
  const own = !chapter || chapter.pool ? data.pool.scenes : data.outline.find((group) => group.chapter.id === scene.chapterId)?.scenes ?? []
  const label = documentName(data, scene, chapter ? documentChapterName(data, chapter) : 'Пока без главы', own)
  const chapters = data.chapters.filter((item) => !item.locked || item.id === scene.chapterId)
  const siblings = (destination === 'pool' ? data.pool.scenes : data.scenes.filter((item) => item.chapterId === destination)).filter(({ id }) => id !== scene.id)
  const locked = isLocked(data, scene.chapterId)
  const shift = (next: DocumentAction) => { setError(''); setAction(next) }

  const save = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (action === 'edit') {
        await patch<Scene>('scenes', scene.id, { title: name.trim(), goal: goal.trim() })
      } else {
        const result = await undoable('перенос документа', () => movePlannedScene(scene.id, {
          chapterId: destination, slot: slot === 'end' ? 'end' : { before: slot },
        }))
        if (typeof result === 'object') {
          setError('Перенос нарушит закреплённый порядок сцен. Связь можно изменить на доске с компьютера.')
          return
        }
        if (result === 'locked') { setError('Глава зафиксирована.'); return }
        if (result === 'moved') toastUndo('Документ перенесён')
      }
      onClose()
    } catch {
      setError(action === 'edit' ? 'Не удалось сохранить карточку.' : 'Не удалось перенести документ.')
    } finally {
      setBusy(false)
    }
  }

  return <Modal label={`Документ «${label}»`} className="document-menu stack" onClose={() => { if (!busy) onClose() }}>
    <h2>{action === 'move' ? 'Перенести документ' : action === 'edit' ? 'Карточка документа' : label}</h2>
    {action === 'actions' ? <>
      <button className="btn" onClick={() => shift('edit')}>Редактировать карточку</button>
      <button className="btn" disabled={locked} onClick={() => shift('move')}>Перенести</button>
      {locked && <p className="small muted">Глава зафиксирована</p>}
      <button className="btn ghost" onClick={onClose}>Закрыть</button>
    </> : <form className="stack" onSubmit={(event) => { event.preventDefault(); void save() }}>
      {action === 'edit' ? <>
        <label>Название<input className="input" value={name} placeholder={label} onChange={(event) => setName(event.target.value)} /></label>
        <label>Описание<textarea className="textarea" rows={3} value={goal} onChange={(event) => setGoal(event.target.value)} /></label>
      </> : <>
        <label>Куда<select className="select" value={destination} onChange={(event) => { setDestination(event.target.value); setSlot('end') }}>
          {chapters.map((item) => <option value={item.id} key={item.id}>{documentChapterName(data, item)}</option>)}
          <option value="pool">Пока без главы</option>
        </select></label>
        {siblings.length > 0 && <label>Место<select className="select" value={slot} onChange={(event) => setSlot(event.target.value)}>
          {siblings.map((item, index) => <option value={item.id} key={item.id}>Перед «{item.title && item.title !== 'Первая сцена' ? item.title : `Сцена ${index + 1}`}»</option>)}
          <option value="end">В конец</option>
        </select></label>}
      </>}
      {error && <p role="alert">{error}</p>}
      <div className="row"><button type="button" className="btn ghost" disabled={busy} onClick={() => shift('actions')}>Назад</button>
        <button className="btn primary" disabled={busy}>{action === 'move' ? 'Перенести' : 'Сохранить'}</button></div>
    </form>}
  </Modal>
}
