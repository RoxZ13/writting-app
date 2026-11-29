import { useState } from 'react'
import type { Note } from '../db/db'
import { patch, remove } from '../db/repo'
import { documentChapterName, sceneName, type ProjectData } from '../lib/hooks'
import { go } from '../lib/router'
import { returnToText } from '../lib/stash'
import { Modal, toast } from '../lib/ui'
import { toastUndo, undoable } from '../lib/undo'
import { Icon } from '../components/Icon'
import { QuickNote } from './NotesDesk'

export function InboxView({ data }: { data: ProjectData }) {
  const [composing, setComposing] = useState(false)
  const [archive, setArchive] = useState(false)
  const [editedId, setEditedId] = useState<string>()
  const archived = data.notes.some((note) => note.archived)
  const editing = data.notes.find((note) => note.id === editedId)
  const notes = data.notes.filter((note) => archive ? note.archived : !note.archived && !note.used)

  return (
    <section className="writing-hub simple-notes">
      <header className="writing-hub-head">
        <h1>{archive ? 'Архив заметок' : 'Заметки'}</h1>
        {!archive && <button className="btn primary" onClick={() => setComposing(true)}>+ Заметка</button>}
      </header>

      <nav className="simple-notes-tools" aria-label="Заметки">
        {archive
          ? <button className="btn ghost" onClick={() => setArchive(false)}>← К заметкам</button>
          : <>
            <button className="btn" onClick={() => go({ view: 'inbox', organize: true })}>Разложить по главам</button>
            {archived && <button className="btn ghost" onClick={() => setArchive(true)}>Архив</button>}
          </>}
      </nav>

      {notes.length === 0 ? <p className="empty">{archive ? 'Архив пуст.' : 'Здесь будут записи по этой истории.'}</p>
        : <div className="simple-note-list">{notes.map((note) => <NoteRow key={note.id} note={note} data={data} onEdit={() => setEditedId(note.id)} />)}</div>}
      {composing && <QuickNote projectId={data.project.id} onClose={() => setComposing(false)} />}
      {editing && <EditNote key={editing.id} note={editing} onClose={() => setEditedId(undefined)} />}
    </section>
  )
}

function NoteRow({ note, data, onEdit }: { note: Note; data: ProjectData; onEdit: () => void }) {
  const scene = note.sceneId ? data.sceneById.get(note.sceneId) : undefined
  const chapters = (note.chapterIds ?? []).flatMap((id) => {
    const chapter = data.chapterById.get(id)
    return chapter ? [documentChapterName(data, chapter)] : []
  })
  const change = async (action: 'archive' | 'delete') => {
    try {
      if (action === 'delete') {
        await undoable('удаление заметки', () => remove('notes', note.id))
        toastUndo('Заметка удалена')
      } else {
        await undoable('архив заметки', () => patch<Note>('notes', note.id, { archived: !note.archived }))
        toastUndo(note.archived ? 'Заметка возвращена' : 'Заметка в архиве')
      }
    } catch {
      toast('Не удалось изменить заметку.')
    }
  }

  return <article className="simple-note note-item">
    <div className="simple-note-content">
      <p className="note-text">{note.text}</p>
      {chapters.length > 0 && <p className="small muted">{chapters.join(', ')}</p>}
      {scene && <button className="link small" onClick={() => go({ view: 'text', sceneId: scene.id })}>
        {note.content ? `из сцены «${sceneName(data, scene)}»` : sceneName(data, scene)}
      </button>}
      {!!note.content && scene && !note.archived && <button className="btn sm" onClick={() => void returnToText(note)}>Вернуть в текст</button>}
    </div>
    <details className="menu">
      <summary className="icon-btn" aria-label="Действия с заметкой"><Icon name="more" size={18} /></summary>
      <div className="menu-list card">
        <button type="button" onClick={(event) => { event.currentTarget.closest('details')?.removeAttribute('open'); onEdit() }}>Редактировать</button>
        <button type="button" onClick={() => void change('archive')}>{note.archived ? 'Вернуть из архива' : 'В архив'}</button>
        <button type="button" className="danger" onClick={() => void change('delete')}>Удалить</button>
      </div>
    </details>
  </article>
}

function EditNote({ note, onClose }: { note: Note; onClose: () => void }) {
  const [text, setText] = useState(note.text)
  const [saving, setSaving] = useState(false)
  const save = async () => {
    if (saving || !text.trim()) return
    setSaving(true)
    try {
      await patch<Note>('notes', note.id, { text: text.trim() })
      onClose()
    } catch {
      toast('Не удалось сохранить заметку.')
      setSaving(false)
    }
  }

  return <Modal label="Редактировать заметку" className="quick-draft-note" onClose={() => { if (!saving) onClose() }}>
    <form className="stack" onSubmit={(event) => { event.preventDefault(); void save() }}>
      <h2>Заметка</h2>
      <textarea autoFocus className="textarea" rows={5} aria-label="Текст заметки" value={text} onChange={(event) => setText(event.target.value)} />
      <div className="row"><button type="button" className="btn ghost" disabled={saving} onClick={onClose}>Отмена</button>
        <button className="btn primary" disabled={saving || !text.trim()}>Сохранить</button></div>
    </form>
  </Modal>
}
