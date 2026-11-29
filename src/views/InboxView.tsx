import { useRef, useState } from 'react'
import { uid, type Note, type NoteKind } from '../db/db'
import { updateBeats } from '../components/ScenePlan'
import { createMarker, createNote, patch, remove } from '../db/repo'
import { sceneLabel, sceneName, type ProjectData } from '../lib/hooks'
import { go } from '../lib/router'
import { returnToText } from '../lib/stash'
import { NOTE_KINDS, noteKind, timeAgo } from '../lib/status'
import { InlineEdit, toast } from '../lib/ui'

type Filter = 'inbox' | 'questions' | 'attached' | 'archive'

export function InboxView({ data }: { data: ProjectData }) {
  const [filter, setFilter] = useState<Filter>('inbox')
  const [text, setText] = useState('')
  const [kind, setKind] = useState<NoteKind>('idea')
  const [composing, setComposing] = useState(false)
  const saving = useRef(false)

  const lists: Record<Filter, Note[]> = {
    inbox: data.notes.filter((n) => !n.archived && !n.used && (n.sceneId || !(n.characterIds ?? []).length)),
    questions: data.notes.filter((n) => !n.archived && n.kind === 'question'),
    attached: data.notes.filter((n) => !n.archived && n.sceneId),
    archive: data.notes.filter((n) => n.archived),
  }
  const shown = lists[filter]

  const add = async () => {
    if (!text.trim() || saving.current) return
    saving.current = true
    try {
      await createNote(text.trim(), kind, data.project.id)
      setText('')
      setKind('idea')
      setComposing(false)
      setFilter('inbox')
    } catch {
      toast('Не удалось сохранить заметку. Попробуй ещё раз.')
    } finally {
      saving.current = false
    }
  }

  return (
    <div>
      <div className="toolbar">
        <h1 style={{ marginRight: 'auto' }}>Заметки</h1>
        <button className="btn" onClick={() => go({ view: 'inbox', organize: true })}>Разобрать по главам</button>
        <button className="btn primary" aria-expanded={composing} onClick={() => setComposing((open) => !open)}>
          {composing ? 'Свернуть' : '+ Заметка'}
        </button>
      </div>

      {composing && <div className="card inbox-capture">
        <textarea
          autoFocus
          className="capture-text"
          style={{ minHeight: 50 }}
          aria-label="Текст заметки"
          placeholder="Записать мысль…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault()
              void add()
            }
          }}
        />
        <div className="inbox-capture-actions">
          <select className="input note-kind-select" aria-label="Тип записи" value={kind} onChange={(event) => setKind(event.target.value as NoteKind)}>
            {NOTE_KINDS.map((k) => (
              <option key={k.id} value={k.id}>{k.icon} {k.label}</option>
            ))}
          </select>
          <span className="spacer" />
          <button className="btn primary sm" disabled={!text.trim()} onClick={() => void add()}>
            Сохранить
          </button>
        </div>
      </div>}

      {(lists.questions.length > 0 || lists.attached.length > 0 || lists.archive.length > 0 || filter !== 'inbox') && <div className="seg inbox-filters">
        {(
          [
            ['inbox', 'Все'],
            ['questions', 'Вопросы'],
            ['attached', 'Привязанные к сценам'],
            ['archive', 'Архив'],
          ] as [Filter, string][]
        ).filter(([f]) => f === 'inbox' || f === filter || lists[f].length > 0).map(([f, label]) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)}>
            {label}
          </button>
        ))}
      </div>}

      {shown.length === 0 ? (
        <div className="empty inbox-empty">{filter === 'inbox' ? 'Здесь будут мысли и отложенные фрагменты по этой истории.' : 'Здесь пока нет заметок.'}</div>
      ) : (
        <div className="card" style={{ padding: 0 }}>
          {shown.map((n) => (
            <NoteRow key={n.id} note={n} data={data} />
          ))}
        </div>
      )}
    </div>
  )
}

function NoteRow({ note, data }: { note: Note; data: ProjectData }) {
  const [open, setOpen] = useState(false)
  const k = noteKind(note.kind)
  const scene = note.sceneId ? data.sceneById.get(note.sceneId) : undefined

  const toBeat = async () => {
    if (!scene) return
    await updateBeats(scene.id, (all) => [...all, { id: uid(), text: note.text, done: false }])
    await patch<Note>('notes', note.id, { archived: true })
    toast('Добавлено в пункты сцены')
  }
  const toMarker = async () => {
    await createMarker(data.project.id, { title: note.text, setupSceneId: note.sceneId })
    await patch<Note>('notes', note.id, { archived: true })
    toast('Теперь это маячок')
  }

  return (
    <div className="note-item">
      <span className="note-kind" title={k.label}>
        {k.icon}
      </span>
      <div className="note-main">
        {open
          ? <InlineEdit className="input note-text" multiline label="Текст заметки" value={note.text}
            onSave={(value) => { if (value.trim()) void patch<Note>('notes', note.id, { text: value.trim() }) }} />
          : <div className="note-text">{note.text}</div>}
        <div className="small muted" style={{ marginTop: 4 }}>
          {timeAgo(note.createdAt)}
          {scene && (
            <>
              {' · '}
              <a href="#" onClick={(e) => (e.preventDefault(), go({ view: 'write', sceneId: scene.id }))}>
                {note.content ? `из сцены «${sceneName(data, scene)}»` : sceneLabel(data, scene.id)}
              </a>
            </>
          )}
        </div>
        {open && (
          <div className="stack" style={{ marginTop: 10, gap: 8 }}>
            <select
              className="select"
              value={note.sceneId ?? ''}
              onChange={(e) => void patch<Note>('notes', note.id, { sceneId: e.target.value || undefined })}
            >
              <option value="">Привязать к сцене…</option>
              {data.outline.map(({ chapter, scenes }) => (
                <optgroup key={chapter.id} label={chapter.title}>
                  {scenes.map((s) => (
                    <option key={s.id} value={s.id}>
                      {sceneName(data, s)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {(note.kind === 'quote' || note.kind === 'dialogue') && (
              <div className="chips">
                {data.characters.map((c) => {
                  const on = (note.characterIds ?? []).includes(c.id)
                  return (
                    <button
                      key={c.id}
                      className={`ref-chip ${on ? 'on' : ''}`}
                      style={{ '--c': c.color } as React.CSSProperties}
                      onClick={() =>
                        void patch<Note>('notes', note.id, {
                          characterIds: on ? (note.characterIds ?? []).filter((x) => x !== c.id) : [...(note.characterIds ?? []), c.id],
                        })
                      }
                    >
                      <span className="dot" />
                      {c.name}
                    </button>
                  )
                })}
              </div>
            )}
            <div className="note-detail-actions">
              {scene && (
                <button className="btn sm" onClick={() => void toBeat()}>
                  ☑ В пункты сцены
                </button>
              )}
              <button className="btn sm" onClick={() => void toMarker()}>
                ✦ Сделать маячком
              </button>
              <div className="seg">
                {NOTE_KINDS.map((x) => (
                  <button key={x.id} aria-pressed={note.kind === x.id} onClick={() => void patch<Note>('notes', note.id, { kind: x.id })}>
                    {x.icon}
                  </button>
                ))}
              </div>
              <button className="btn sm ghost" onClick={() => void remove('notes', note.id)}>
                Удалить
              </button>
              <button className="btn sm ghost" onClick={() => void patch<Note>('notes', note.id, { archived: !note.archived })}>
                {note.archived ? 'Из архива' : note.kind === 'question' ? 'Вопрос решён' : 'В архив'}
              </button>
            </div>
          </div>
        )}
      </div>
      <div className="note-row-actions">
        {!!note.content && scene && !note.archived && (
          <button className="btn sm" onClick={() => void returnToText(note)}>Вернуть</button>
        )}
        <button className="btn sm ghost" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Готово' : 'Разобрать'}</button>
      </div>
    </div>
  )
}
