import { useRef, useState } from 'react'
import type { Chapter, Note, Scene } from '../db/db'
import { createNote, patch } from '../db/repo'
import type { ProjectData } from '../lib/hooks'
import { go } from '../lib/router'
import { Modal, toast } from '../lib/ui'

function isDeskNote(note: Note) {
  return !note.archived && !note.sceneId && !note.characterIds?.length
}

export function chapterNotes(data: ProjectData, chapterId: string) {
  return data.notes.filter((note) => isDeskNote(note) && note.chapterIds?.includes(chapterId))
}

export function chapterPreview(chapter: Chapter, scenes: Scene[]) {
  return chapter.goal.trim() || scenes.find((scene) => scene.excerpt?.trim())?.excerpt?.trim() || scenes.find((scene) => scene.goal.trim())?.goal.trim() || ''
}

export function QuickNote({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)

  const saveNote = async () => {
    if (!body.trim() || busy.current) return
    busy.current = true
    setSaving(true)
    try {
      await createNote(body.trim(), 'idea', projectId)
      onClose()
      toast('Заметка во входящих')
    } catch {
      busy.current = false
      setSaving(false)
      toast('Не удалось сохранить заметку. Попробуй ещё раз.')
    }
  }

  return <Modal label="Быстрая заметка" className="quick-draft-note" onClose={() => { if (!busy.current) onClose() }}>
    <form className="stack" onSubmit={(event) => { event.preventDefault(); void saveNote() }}>
      <h2>Быстрая заметка</h2>
      <textarea autoFocus className="textarea" rows={5} aria-label="Текст заметки" placeholder="Фраза, идея или кусок диалога…" value={body}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void saveNote() }
        }} />
      <div className="row">
        <button type="button" className="btn ghost" disabled={saving} onClick={onClose}>Отмена</button>
        <span className="spacer" />
        <button className="btn primary" disabled={saving || !body.trim()}>Во входящие</button>
      </div>
    </form>
  </Modal>
}

export function NotesDesk({ data }: { data: ProjectData }) {
  const [capturing, setCapturing] = useState(false)
  const [dragging, setDragging] = useState<string>()
  const [target, setTarget] = useState<string>()
  const [moving, setMoving] = useState<{ note: Note; from: string }>()
  const [destination, setDestination] = useState('')
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)

  const unfiled = data.notes.filter((note) => isDeskNote(note) && !note.used && !note.chapterIds?.some((id) => data.chapterIndex.has(id)))
  const groups = [
    { id: '', title: 'Входящие', preview: '', notes: unfiled },
    ...data.outline.map(({ chapter, scenes }) => ({
      id: chapter.id, title: chapter.title, preview: chapterPreview(chapter, scenes), notes: chapterNotes(data, chapter.id),
    })),
  ]

  const destinationPreview = groups.find((group) => group.id === destination)?.preview

  const assign = async (note: Note, from: string, to: string) => {
    if (from === to || busy.current || (to && !data.chapterIndex.has(to))) return
    const previous = note.chapterIds ?? []
    const remaining = to ? previous.filter((id) => id !== from) : previous.filter((id) => !data.chapterIndex.has(id))
    const links = to ? [...new Set([...remaining, to])] : remaining
    busy.current = true
    setSaving(true)
    try {
      await patch<Note>('notes', note.id, { chapterIds: links, projectId: note.projectId ?? data.project.id })
      setMoving(undefined)
      toast(to ? `Заметка в главе «${data.chapterById.get(to)?.title}»` : 'Заметка во входящих')
    } catch {
      toast('Не удалось переместить заметку. Попробуй ещё раз.')
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  return (
    <section className="writing-hub">
      <header className="writing-hub-head">
        <h1>Разбор заметок</h1>
        <button className="btn primary" onClick={() => setCapturing(true)}>+ Заметка</button>
      </header>
      <nav className="writing-hub-tools notes-desk-nav" aria-label="Навигация заметок">
        <button className="btn ghost" onClick={() => go({ view: 'chapters' })}>← Главы</button>
        <button className="btn ghost" onClick={() => go({ view: 'inbox' })}>Все заметки</button>
      </nav>

      <div className="notes-desk">
        {groups.map((group) => <section key={group.id} className="notes-lane" aria-label={group.title}
          data-empty-chapter={!!group.id && group.notes.length === 0 || undefined} data-drop-target={!!dragging && target === group.id || undefined}
          onDragOver={(event) => {
            if (!dragging) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setTarget(group.id)
          }}
          onDragLeave={(event) => {
            if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget as Node)) setTarget((prior) => prior === group.id ? undefined : prior)
          }}
          onDrop={(event) => {
            if (!dragging) return
            event.preventDefault()
            const source = groups.find((item) => item.id === event.dataTransfer.getData('application/x-manuscript-chapter'))
            const note = source?.notes.find((item) => item.id === dragging)
            setDragging(undefined)
            setTarget(undefined)
            if (source && note) void assign(note, source.id, group.id)
          }}>
          <header><h2>{group.title}</h2>{group.preview && <p>{group.preview}</p>}</header>
          {group.notes.map((note) => <article key={note.id} className="desk-note" draggable={!note.used} data-dragging={dragging === note.id || undefined}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('application/x-manuscript-chapter', group.id)
              event.dataTransfer.setData('text/plain', note.text)
              setDragging(note.id)
            }}
            onDragEnd={() => { setDragging(undefined); setTarget(undefined) }}>
            <p>{note.text}</p>
            {note.used ? <span className="desk-note-used">Вставлено в текст</span> : <button className="btn ghost sm" onClick={() => { setMoving({ note, from: group.id }); setDestination(group.id) }}>Куда?</button>}
          </article>)}
          {group.notes.length === 0 && <p className="notes-lane-empty">{group.id ? 'Нет заметок к главе' : 'Входящие пусты'}</p>}
        </section>)}
      </div>

      {capturing && <QuickNote projectId={data.project.id} onClose={() => setCapturing(false)} />}
      {moving && <Modal label="Переместить заметку" className="quick-draft-note stack" onClose={() => { if (!saving) setMoving(undefined) }}>
        <h2>Переместить заметку</h2>
        <label className="stack">
          <span>Куда</span>
          <select className="select" value={destination} onChange={(event) => setDestination(event.target.value)}>
            {groups.map((group) => <option key={group.id} value={group.id}>{group.title}</option>)}
          </select>
        </label>
        {destinationPreview && <p className="muted">{destinationPreview}</p>}
        <button className="btn primary" disabled={saving || destination === moving.from} onClick={() => void assign(moving.note, moving.from, destination)}>Переместить</button>
      </Modal>}
    </section>
  )
}
