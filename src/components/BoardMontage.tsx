import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useDndContext, useDraggable, useDroppable } from '@dnd-kit/core'
import { rectSortingStrategy, SortableContext } from '@dnd-kit/sortable'
import type { Chapter, Scene } from '../db/db'
import { chronologyOf, momentLabel } from '../lib/chronology'
import { isPlaceholder, sceneName, type ProjectData } from '../lib/hooks'
import { Icon } from './Icon'
import { SceneActions, SceneGestureButton } from './SceneActions'

const WINDOW = 3
const MAX_OVERVIEW_COLUMNS = 24

type ChapterGroup = ProjectData['outline'][number]
type OverviewGroup = { id: string; title: string; scenes: Scene[] }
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
      {lines.map((line) => (
        <span key={line.id}><i aria-hidden="true" style={{ background: line.color }} />{line.name}</span>
      ))}
    </span>
  )
}

function EventCard({ data, scene, dim, touch, onOpen, onActions, actionsOpen }: { data: ProjectData; scene: Scene; dim: boolean; touch: boolean; onOpen: () => void; onActions: () => void; actionsOpen: boolean }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `event:${scene.id}`, disabled: touch })
  const className = `montage-event-card ${dim ? 'montage-dim' : ''}`
  const content = <>
    <span className="montage-event-chapter small muted"><Icon name="note" size={14} /><span>{data.chapterById.get(scene.chapterId)?.title ?? 'Пока без места'}</span></span>
    <strong>{sceneName(data, scene)}</strong>
    <SceneBranchLabels data={data} scene={scene} />
  </>
  return touch
    ? <SceneGestureButton className={className} ariaExpanded={actionsOpen} onOpen={onOpen} onActions={onActions}>{content}</SceneGestureButton>
    : <button type="button" ref={setNodeRef} {...attributes} {...listeners} aria-disabled={undefined}
        className={`${className} montage-event-draggable`} style={isDragging ? { opacity: .35 } : undefined} onClick={onOpen}>{content}</button>
}

export function BoardMontage({
  data, touch, chapterDestination, dim, onOpenEvent, renderChapter, renderPool, onAddChapter, onOpenPremise, onStartScene,
}: {
  data: ProjectData
  touch: boolean
  chapterDestination?: { id: string }
  dim: (scene: Scene) => boolean
  onOpenEvent: (id: string) => void
  renderChapter: (group: ChapterGroup, focused: boolean) => ReactNode
  renderPool: () => ReactNode
  onAddChapter: () => Promise<Chapter>
  onOpenPremise: () => void
  onStartScene: () => void
}) {
  const { active } = useDndContext()
  const draggedEvent = String(active?.id ?? '').startsWith('event:') ? String(active?.id).slice(6) : undefined
  const [chronological, setChronological] = useState(false)
  const focusKey = `manuscript.montage.chapter.${data.project.id}`
  const [chapterFocus, setChapterFocus] = useState(() => {
    const current = data.sceneById.get(data.project.lastSceneId ?? '')?.chapterId ?? ''
    if (!touch) return current
    try {
      const saved = sessionStorage.getItem(focusKey)
      return saved && data.chapterIndex.has(saved) ? saved : current
    } catch {
      return current
    }
  })
  const [eventFocus, setEventFocus] = useState('')
  const [selectedEvent, setSelectedEvent] = useState<string>()
  useEffect(() => { if (chapterDestination) setChapterFocus(chapterDestination.id) }, [chapterDestination])
  useEffect(() => {
    if (!touch || !chapterFocus) return
    try { sessionStorage.setItem(focusKey, chapterFocus) } catch { /* private storage may be restricted */ }
  }, [touch, chapterFocus, focusKey])
  const reading = useMemo<OverviewGroup[]>(() => data.outline.map(({ chapter, scenes }) => ({
    id: chapter.id, title: chapter.title, scenes: scenes.filter((scene) => !isPlaceholder(scene, data)),
  })), [data])
  const { moments, unplaced } = useMemo(() => chronologyOf(
    [...reading.flatMap((chapter) => chapter.scenes), ...data.pool.scenes],
  ), [reading, data.pool.scenes])
  const events = useMemo<OverviewGroup[]>(() => moments.map((moment, index) => ({
    id: moment.id, title: momentLabel(moment, index), scenes: moment.scenes,
  })), [moments])
  const groups = chronological ? events : reading
  const activeId = chronological ? eventFocus : chapterFocus
  const focus = Math.max(0, groups.findIndex((group) => group.id === activeId))
  const start = Math.min(Math.max(0, focus - 1), Math.max(0, groups.length - WINDOW))
  const end = Math.min(start + WINDOW, groups.length)
  const jump = (index: number) => {
    const id = groups[index]?.id
    if (id !== undefined) (chronological ? setEventFocus : setChapterFocus)(id)
  }
  const step = (direction: -1 | 1) => {
    const next = Math.min(Math.max(0, start + WINDOW * direction), Math.max(0, groups.length - WINDOW))
    jump(next + (groups.length > WINDOW ? 1 : 0))
  }
  const visible = groups.slice(start, end)
  const overviewStep = Math.max(1, Math.ceil(groups.length / MAX_OVERVIEW_COLUMNS))
  const bins = Array.from({ length: Math.ceil(groups.length / overviewStep) }, (_, index) => {
    const from = index * overviewStep
    const to = Math.min(from + overviewStep, groups.length)
    const scenes = groups.slice(from, to).flatMap((group) => group.scenes)
    const lines = new Set(scenes.flatMap((scene) => scene.lineIds ?? []))
    return { from, lines, filled: scenes.length > 0, active: from < end && to > start, focused: from <= focus && focus < to, label: to === from + 1 ? String(to) : `${from + 1}–${to}` }
  })
  const overviewLines = chronological ? data.lines.filter((line) => bins.some((bin) => bin.lines.has(line.id))) : data.lines
  const showOverview = groups.length > WINDOW || overviewLines.length > 0
  const placeName = chronological ? 'Момент' : 'Глава'
  const progress = `${chronological ? 'Моменты' : 'Главы'} ${end === start + 1 ? end : `${start + 1}–${end}`} из ${groups.length}`

  const eventCard = (scene: Scene) => {
    const openEvent = () => { setSelectedEvent(undefined); onOpenEvent(scene.id) }
    const card = <EventCard key={scene.id} data={data} scene={scene} dim={dim(scene)} touch={touch} actionsOpen={selectedEvent === scene.id}
      onOpen={openEvent} onActions={() => setSelectedEvent(scene.id)} />
    if (!touch) return card
    return <div key={scene.id} className={`gesture-item ${selectedEvent === scene.id ? 'actions-open' : ''}`}>
      {card}
      {selectedEvent === scene.id && <SceneActions data={data} scene={scene} onEdit={openEvent} onClose={() => setSelectedEvent(undefined)} />}
    </div>
  }
  const columnsStyle = { '--montage-visible': visible.length } as CSSProperties

  return (
    <section className="board-montage" aria-label="Монтажная">
      {touch && !chronological && <div className="montage-starter">
        <button type="button" className="montage-premise" onClick={onOpenPremise}>
          <Icon name="note" size={17} /><span><strong>Замысел</strong>{data.project.premise && <small>{data.project.premise}</small>}</span>
          <Icon name="right" size={14} />
        </button>
        <button type="button" className="btn primary" onClick={onStartScene}>+ Сцена</button>
      </div>}
      <div className="row montage-controls">
        <div className="montage-modes" role="group" aria-label="Порядок сцен">
          <button type="button" aria-pressed={!chronological} onClick={() => setChronological(false)}>Порядок чтения</button>
          <button type="button" aria-pressed={chronological} onClick={() => setChronological(true)}>Хронология событий</button>
        </div>
        {!chronological && <button type="button" className="montage-add-chapter" onClick={() => void onAddChapter().then((chapter) => setChapterFocus(chapter.id))}>+ Глава</button>}
      </div>
      {showOverview && groups.length > 0 && (
          <section className="montage-overview" aria-label={chronological ? 'Обзор хронологии' : 'Вся книга'}>
            <div className="row montage-overview-title">
              <strong>{chronological ? 'Все моменты' : 'Вся книга'}</strong>
              <label className="row small">
                {chronological ? 'К моменту' : 'К главе'}
                <select className="select" value={groups[focus].id} onChange={(event) => jump(groups.findIndex((group) => group.id === event.target.value))}>
                  {groups.map((group, index) => <option key={group.id} value={group.id}>{chronological ? group.title : `${index + 1} · ${group.title}`}</option>)}
                </select>
              </label>
            </div>
            {touch && overviewLines.length > 0 && <details className="montage-mobile-overview">
              <summary>Линии по {chronological ? 'моментам' : 'главам'}</summary>
              <ul>{overviewLines.map((line) => {
                const places = groups.flatMap((group, index) => group.scenes.some((scene) => scene.lineIds?.includes(line.id))
                  ? [chronological ? group.title : String(index + 1)] : [])
                return <li key={line.id} style={{ '--montage-line': line.color } as CSSProperties}>
                  <strong>{line.name}</strong><span>{places.join(', ') || 'Пока без сцен'}</span>
                </li>
              })}</ul>
            </details>}
            <div className={`montage-map ${bins.length > 12 ? 'montage-map-wide' : ''}`} style={{ '--montage-count': bins.length } as CSSProperties}>
              <div className="montage-map-row montage-map-index">
                <span>{placeName}</span>
                {bins.map((bin, index) => (
                  <div className={`montage-map-tick ${bin.active ? 'montage-map-active' : ''} ${bin.filled ? 'montage-map-filled' : ''}`} key={bin.from}>
                    <button
                      type="button"
                      aria-label={`${placeName} ${bin.label}`}
                      aria-pressed={bin.active}
                      aria-current={bin.focused ? 'location' : undefined}
                      onClick={() => jump(bin.from)}
                    >
                      {bin.label}
                    </button>
                    <span aria-hidden="true">
                      {index === 0 ? 1 : index === bins.length - 1 ? groups.length : ''}
                    </span>
                  </div>
                ))}
              </div>
              {overviewLines.map((line) => (
                <div className="montage-map-row" key={line.id} style={{ '--montage-line': line.color } as CSSProperties}>
                  <span className="montage-map-label" title={line.name}>{line.name}</span>
                  {bins.map((bin) => (
                    <span
                      className={`montage-map-mark ${bin.active ? 'montage-map-active' : ''} ${bin.lines.has(line.id) ? 'montage-map-hit' : ''}`}
                      key={bin.from}
                      aria-hidden="true"
                      title={bin.lines.has(line.id) ? `${line.name} · ${bin.label}` : undefined}
                    />
                  ))}
                  <span className="sr-only">{bins.filter((bin) => bin.lines.has(line.id)).map((bin) => bin.label).join(', ')}</span>
                </div>
              ))}
            </div>
          </section>
      )}
      {groups.length > WINDOW && (
          <div className="row montage-range">
            <strong aria-live="polite">{progress}</strong>
            <div className="montage-stepper" role="group" aria-label="Перейти к соседним главам или моментам">
              <button type="button" aria-label="Предыдущие" disabled={start === 0} onClick={() => step(-1)}>←</button>
              <button type="button" aria-label="Следующие" disabled={end === groups.length} onClick={() => step(1)}>→</button>
            </div>
          </div>
      )}
      {chronological ? visible.length > 0 && (
        <div className={`montage-columns ${visible.length === 1 ? 'montage-single' : ''}`} style={columnsStyle}>
          {visible.map((group, index) => {
            const canDrop = draggedEvent && group.scenes.some((scene) => scene.id !== draggedEvent)
            return <section className={`montage-moment ${start + index === focus ? 'montage-focused' : ''}`} key={group.id}>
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
        </div>
      ) : (
        <div className="montage-workspace">
          {touch && renderPool()}
          {visible.length > 0 && <SortableContext items={visible.map((group) => `col:${group.id}`)} strategy={rectSortingStrategy}>
            <div className={`montage-columns ${visible.length === 1 ? 'montage-single' : ''}`} style={columnsStyle}>
              {data.outline.slice(start, end).map((group, index) => renderChapter(group, start + index === focus))}
            </div>
          </SortableContext>}
          {!touch && renderPool()}
        </div>
      )}
      {chronological && !moments.length && !unplaced.length && (
        <div className="montage-empty-events">
          <Icon name="clock" size={22} />
          <div><strong>Пока нет событий</strong><p>Добавь сцену в главу, чтобы указать, когда она происходит.</p></div>
          <button type="button" className="btn sm" onClick={() => setChronological(false)}>К главам</button>
        </div>
      )}
      {chronological && unplaced.length > 0 && (
          <details className="montage-unplaced" open>
            <summary><Icon name="clock" size={18} />Без времени <span className="small muted">{unplaced.length}</span><Icon name="down" size={14} /></summary>
            {draggedEvent && !events.length && <MomentDrop target={{ position: 'first' }}>Первое событие</MomentDrop>}
            <div className="montage-unplaced-scenes">{unplaced.map(eventCard)}</div>
          </details>
      )}
    </section>
  )
}
