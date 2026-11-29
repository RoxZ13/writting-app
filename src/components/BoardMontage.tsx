import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useDndContext, useDraggable, useDroppable } from '@dnd-kit/core'
import { rectSortingStrategy, SortableContext } from '@dnd-kit/sortable'
import type { Chapter, Scene } from '../db/db'
import { chronologyOf, momentLabel } from '../lib/chronology'
import { documentChapterName, isPlaceholder, sceneName, type ProjectData } from '../lib/hooks'
import { Icon } from './Icon'

type ChapterGroup = ProjectData['outline'][number]
type PlanGroup = { id: string; title: string; scenes: Scene[] }
export type MomentDropTarget = { position: 'first' } | { position: 'before' | 'after' | 'together'; momentId: string }

function MomentDrop({ target, children }: { target: MomentDropTarget; children: ReactNode }) {
  const id = target.position === 'first' ? 'event-drop:first' : `event-drop:${target.position}:${target.momentId}`
  const { setNodeRef, isOver } = useDroppable({ id, data: target })
  return <div ref={setNodeRef} className={`montage-moment-drop ${isOver ? 'over' : ''}`}>{children}</div>
}

export function SceneBranchLabels({ data, scene }: { data: ProjectData; scene: Scene }) {
  const lines = (scene.lineIds ?? []).flatMap((id) => data.lineById.get(id) ?? [])
  return lines.length > 0 && (
    <span className="montage-branches">
      {lines.map((line) => <span key={line.id}><i aria-hidden="true" style={{ background: line.color }} />{line.name}</span>)}
    </span>
  )
}

function EventCard({ data, scene, dim, onOpen }: { data: ProjectData; scene: Scene; dim: boolean; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `event:${scene.id}` })
  const chapter = data.chapterById.get(scene.chapterId)
  return <button type="button" ref={setNodeRef} {...attributes} {...listeners} aria-disabled={undefined}
    className={`montage-event-card montage-event-draggable ${dim ? 'montage-dim' : ''}`} style={isDragging ? { opacity: .35 } : undefined} onClick={onOpen}>
    <span className="montage-event-chapter small muted"><Icon name="note" size={14} />
      <span>{chapter ? documentChapterName(data, chapter) : 'Пока без главы'}</span></span>
    <strong>{sceneName(data, scene)}</strong>
    <SceneBranchLabels data={data} scene={scene} />
  </button>
}

export function BoardMontage({
  data, chapterDestination, dim, onOpenEvent, renderChapter, renderPool, onAddChapter,
}: {
  data: ProjectData
  chapterDestination?: { id: string }
  dim: (scene: Scene) => boolean
  onOpenEvent: (id: string) => void
  renderChapter: (group: ChapterGroup, focused: boolean) => ReactNode
  renderPool: () => ReactNode
  onAddChapter: () => Promise<Chapter>
}) {
  const { active } = useDndContext()
  const activeId = String(active?.id ?? '')
  const draggedEvent = activeId.startsWith('event:') ? activeId.slice(6) : undefined
  const [chronological, setChronological] = useState(false)
  const [chapterFocus, setChapterFocus] = useState(() => data.sceneById.get(data.project.lastSceneId ?? '')?.chapterId ?? '')
  const [eventFocus, setEventFocus] = useState('')
  const track = useRef<HTMLDivElement>(null)
  const chapters = useMemo<PlanGroup[]>(() => data.outline.map(({ chapter, scenes }) => ({
    id: chapter.id, title: documentChapterName(data, chapter), scenes: scenes.filter((scene) => !isPlaceholder(scene, data)),
  })), [data])
  const { moments, unplaced } = useMemo(() => chronologyOf(
    [...chapters.flatMap((chapter) => chapter.scenes), ...data.pool.scenes],
  ), [chapters, data.pool.scenes])
  const events = moments.map((moment, index) => ({ id: moment.id, title: momentLabel(moment, index), scenes: moment.scenes }))
  const groups = chronological ? events : chapters
  const requested = chronological ? eventFocus : chapterFocus
  const focused = groups.find((group) => group.id === requested) ?? groups[0]
  const at = focused ? groups.indexOf(focused) : -1
  const focusedId = focused?.id

  useEffect(() => {
    if (chapterDestination) setChapterFocus(chapterDestination.id)
  }, [chapterDestination])

  useEffect(() => {
    const rail = track.current
    if (!rail || !focusedId) return
    const property = chronological ? 'data-moment-id' : 'data-chapter-id'
    const item = rail.querySelector<HTMLElement>(`[${property}="${CSS.escape(focusedId)}"]`)
    if (!item) return
    rail.scrollLeft += item.getBoundingClientRect().left - rail.getBoundingClientRect().left - rail.clientLeft
  }, [chronological, focusedId])

  const jump = (id: string) => (chronological ? setEventFocus : setChapterFocus)(id)
  const eventCard = (scene: Scene) => <EventCard key={scene.id} data={data} scene={scene} dim={dim(scene)} onOpen={() => onOpenEvent(scene.id)} />

  return (
    <section className="board-montage clean-planning" aria-label="Монтажная">
      <div className="planning-controls">
        <div className="montage-modes" role="group" aria-label="Порядок сцен">
          <button type="button" aria-pressed={!chronological} onClick={() => setChronological(false)}>Порядок чтения</button>
          <button type="button" aria-pressed={chronological} onClick={() => setChronological(true)}>Хронология событий</button>
        </div>
        <div className="planning-navigation">
          {groups.length > 1 && <label className="planning-jump">
            <span className="sr-only">{chronological ? 'К моменту' : 'К главе'}</span>
            <select className="select" value={focused?.id} onChange={(event) => jump(event.target.value)}>
              {groups.map((group) => <option key={group.id} value={group.id}>{group.title}</option>)}
            </select>
          </label>}
          {groups.length > 2 && <div className="montage-stepper" role="group" aria-label={chronological ? 'Перейти к моменту' : 'Перейти к главе'}>
            <button type="button" aria-label="Предыдущая" disabled={at < 1} onClick={() => jump(groups[at - 1].id)}>←</button>
            <button type="button" aria-label="Следующая" disabled={at >= groups.length - 1} onClick={() => jump(groups[at + 1].id)}>→</button>
          </div>}
          {!chronological && <button type="button" className="btn primary" onClick={() => void onAddChapter().then((chapter) => jump(chapter.id))}>+ Глава</button>}
        </div>
      </div>

      {chronological ? <>
        {events.length > 0 && <div className="montage-columns planning-track" ref={track}>
          {events.map((group) => {
            const canDrop = draggedEvent && group.scenes.some((scene) => scene.id !== draggedEvent)
            return <section className="montage-moment" data-moment-id={group.id} key={group.id}>
              {canDrop && <MomentDrop target={{ position: 'before', momentId: group.id }}>До</MomentDrop>}
              <h3>{group.title}</h3>
              {group.scenes.length > 1 && <span className="small muted">Одновременно</span>}
              {group.scenes.map(eventCard)}
              {canDrop && <>
                <MomentDrop target={{ position: 'together', momentId: group.id }}>Одновременно</MomentDrop>
                <MomentDrop target={{ position: 'after', momentId: group.id }}>После</MomentDrop>
              </>}
            </section>
          })}
        </div>}
        {!events.length && !unplaced.length && <div className="montage-empty-events">
          <Icon name="clock" size={22} />
          <div><strong>Пока нет событий</strong><p>Добавь сцену в главу, чтобы указать, когда она происходит.</p></div>
          <button type="button" className="btn sm" onClick={() => setChronological(false)}>К главам</button>
        </div>}
        {unplaced.length > 0 && <details className="montage-unplaced" open>
          <summary><Icon name="clock" size={18} />Без времени <span className="small muted">{unplaced.length}</span><Icon name="down" size={14} /></summary>
          {draggedEvent && !events.length && <MomentDrop target={{ position: 'first' }}>Первое событие</MomentDrop>}
          <div className="montage-unplaced-scenes">{unplaced.map(eventCard)}</div>
        </details>}
      </> : <div className="montage-workspace planning-workspace">
        {data.outline.length > 0 && <SortableContext items={chapters.map((group) => `col:${group.id}`)} strategy={rectSortingStrategy}>
          <div className="montage-columns planning-track" ref={track}>
            {data.outline.map((group) => renderChapter(group, group.chapter.id === focused?.id))}
          </div>
        </SortableContext>}
        {renderPool()}
      </div>}

      {data.lines.length > 0 && groups.length > 0 && <details className="planning-lines">
        <summary>Линии по {chronological ? 'событиям' : 'главам'}</summary>
        <ul>{data.lines.map((line) => {
          const appearances = groups.filter((group) => group.scenes.some((scene) => scene.lineIds?.includes(line.id)))
          return <li key={line.id}>
            <strong><i aria-hidden="true" style={{ background: line.color }} />{line.name}</strong>
            <span>{appearances.length
              ? appearances.map((group) => <button key={group.id} className="btn ghost sm" type="button" onClick={() => jump(group.id)}>{group.title}</button>)
              : <span className="small muted">Пока без сцен</span>}</span>
          </li>
        })}</ul>
      </details>}
    </section>
  )
}
