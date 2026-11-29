import { useRef, useState } from 'react'
import { db, type Chapter } from '../db/db'
import { alive, atomic, createChapter, createScene } from '../db/repo'
import { sceneName, writingScene, type ProjectData } from '../lib/hooks'
import { go } from '../lib/router'
import { toast } from '../lib/ui'
import { Icon } from '../components/Icon'
import { SceneActions, SceneGestureButton } from '../components/SceneActions'
import { chapterNotes, chapterPreview } from './NotesDesk'

export function ChaptersView({ data }: { data: ProjectData }) {
  const [expanded, setExpanded] = useState<string>()
  const [selectedScene, setSelectedScene] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [title, setTitle] = useState('')
  const opening = useRef(false)
  const recent = writingScene(data)
  const recentChapter = recent && data.chapterById.get(recent.chapterId)

  const openChapter = async (existing?: Chapter) => {
    if (opening.current) return
    opening.current = true
    try {
      const scene = await atomic(['chapters', 'scenes', 'texts'], async () => {
        const chapter = existing ? await db.chapters.get(existing.id) : await createChapter(data.project.id, title.trim() || `Глава ${data.chapters.length + 1}`)
        if (!chapter || chapter.deleted) throw new Error('Chapter unavailable')
        const first = alive(await db.scenes.where('chapterId').equals(chapter.id).toArray()).sort((a, b) => a.order - b.order)[0]
        if (first) return first
        if (chapter.locked) throw new Error('Chapter locked')
        return createScene(data.project.id, chapter.id, '')
      })
      setAdding(false)
      setTitle('')
      go({ view: 'text', sceneId: scene.id })
    } catch {
      toast('Не удалось открыть главу. Проверь, что она доступна для записи.')
    } finally {
      opening.current = false
    }
  }

  return (
    <section className="writing-hub">
      <header className="writing-hub-head">
        <h1>Главы</h1>
        <button type="button" className="btn" aria-expanded={adding} onClick={() => setAdding(!adding)}>+ Глава</button>
      </header>
      {adding && <form className="chapter-create" onSubmit={(event) => { event.preventDefault(); void openChapter() }}>
        <input autoFocus className="input" aria-label="Название главы" placeholder={`Глава ${data.chapters.length + 1}`} value={title} onChange={(event) => setTitle(event.target.value)} />
        <button className="btn primary">Открыть черновик</button>
      </form>}

      {recent && <button type="button" className="continue-draft" onClick={() => go({ view: 'text', resume: true })}>
        <Icon name="pen" size={19} />
        <span><strong>Продолжить писать</strong><span>{recentChapter?.title ?? sceneName(data, recent)}</span></span>
        <span aria-hidden="true">→</span>
      </button>}

      <div className="chapter-documents">
        {data.outline.map(({ chapter, scenes }) => {
          const preview = chapterPreview(chapter, scenes)
          const notesCount = chapterNotes(data, chapter.id).length
          return <article className="chapter-document" key={chapter.id}>
              <button type="button" className="chapter-document-open" onClick={() => void openChapter(chapter)}>
                <div className="chapter-document-preview">
                  <span className="chapter-document-head">
                    <Icon name="note" size={17} />
                    <span className="chapter-document-title" title={chapter.title}>{chapter.title}</span>
                  </span>
                  {preview && <p aria-hidden="true">{preview}</p>}
                </div>
              </button>
              {(scenes.length > 1 || notesCount > 0) && <div className="chapter-document-tools">
                {scenes.length > 1 && <button className="btn ghost sm" aria-expanded={expanded === chapter.id} onClick={() => setExpanded(expanded === chapter.id ? undefined : chapter.id)}>Сцены</button>}
                {notesCount > 0 && <button className="btn ghost sm" onClick={() => go({ view: 'inbox', organize: true })}>Заметки · {notesCount}</button>}
              </div>}
              {expanded === chapter.id && <ul className="chapter-document-scenes" aria-label={`Сцены главы «${chapter.title}»`}>
                {scenes.map((scene) => <li key={scene.id} className={`gesture-item ${selectedScene === scene.id ? 'actions-open' : ''}`}>
                  <SceneGestureButton ariaExpanded={selectedScene === scene.id} onOpen={() => go({ view: 'text', sceneId: scene.id })}
                    onActions={() => setSelectedScene(scene.id)}>{sceneName(data, scene)}</SceneGestureButton>
                  {selectedScene === scene.id && <SceneActions data={data} scene={scene} onClose={() => setSelectedScene(undefined)} />}
                </li>)}
              </ul>}
            </article>
        })}
      </div>

      {!data.chapters.length && !adding && <div className="empty">Создай главу, чтобы начать писать.</div>}

      <nav className="writing-hub-tools" aria-label="Планирование">
        <button className="btn ghost" onClick={() => go({ view: 'inbox', organize: true })}><Icon name="inbox" size={17} /> Разобрать заметки</button>
        <button className="btn ghost" onClick={() => go({ view: 'board' })}><Icon name="plan" size={17} /> Доска сюжета</button>
        <button className="btn ghost" onClick={() => go({ view: 'book' })}><Icon name="settings" size={17} /> Параметры книги</button>
      </nav>
    </section>
  )
}
