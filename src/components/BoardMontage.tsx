import { useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { Chapter, Scene } from '../db/db'
import { chronologyOf, momentLabel } from '../lib/chronology'
import { isPlaceholder, sceneName, type ProjectData } from '../lib/hooks'

const WINDOW = 3
const MAX_OVERVIEW_COLUMNS = 24

type ChapterGroup = ProjectData['outline'][number]
type OverviewGroup = { id: string; title: string; scenes: Scene[] }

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

export function BoardMontage({
  data, dim, onOpenEvent, renderChapter, renderPool, onAddChapter,
}: {
  data: ProjectData
  dim: (scene: Scene) => boolean
  onOpenEvent: (id: string) => void
  renderChapter: (group: ChapterGroup) => ReactNode
  renderPool: () => ReactNode
  onAddChapter: () => Promise<Chapter>
}) {
  const [chronological, setChronological] = useState(false)
  const [chapterFocus, setChapterFocus] = useState(data.sceneById.get(data.project.lastSceneId ?? '')?.chapterId ?? '')
  const [eventFocus, setEventFocus] = useState('')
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
    const lines = new Set(groups.slice(from, to).flatMap(({ scenes }) => scenes.flatMap((scene) => scene.lineIds ?? [])))
    return { from, to, lines, active: from < end && to > start, label: to === from + 1 ? String(to) : `${from + 1}–${to}` }
  })
  const placeName = chronological ? 'Момент' : 'Глава'
  const progress = `${chronological ? 'Моменты' : 'Главы'} ${end === start + 1 ? end : `${start + 1}–${end}`} из ${groups.length}`

  const eventCard = (scene: Scene) => (
    <button
      type="button"
      key={scene.id}
      className={`montage-event-card ${dim(scene) ? 'montage-dim' : ''}`}
      onClick={() => onOpenEvent(scene.id)}
    >
      <strong>{sceneName(data, scene)}</strong>
      <span className="small muted">{data.chapterById.get(scene.chapterId)?.title ?? 'Пока без места'}</span>
      <SceneBranchLabels data={data} scene={scene} />
    </button>
  )

  return (
    <section className="board-montage" aria-label="Монтажная">
      <div className="row montage-controls">
        <div className="seg" role="group" aria-label="Порядок сцен">
          <button type="button" aria-pressed={!chronological} onClick={() => setChronological(false)}>Порядок чтения</button>
          <button type="button" aria-pressed={chronological} onClick={() => setChronological(true)}>Хронология событий</button>
        </div>
        {!chronological && <button type="button" className="btn sm" onClick={() => void onAddChapter().then((chapter) => setChapterFocus(chapter.id))}>+ Глава</button>}
      </div>
      {groups.length > 0 && (
        <>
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
            <div className={`montage-map ${bins.length > 12 ? 'montage-map-wide' : ''}`} style={{ '--montage-count': bins.length } as CSSProperties}>
              <div className="montage-map-row montage-map-index">
                <span>{placeName}</span>
                {bins.map((bin, index) => (
                  <div className="montage-map-tick" key={bin.from}>
                    <button
                      type="button"
                      aria-label={`${placeName} ${bin.label}`}
                      aria-pressed={bin.active}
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
              {data.lines.map((line) => (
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
          <div className="row montage-range">
            <strong aria-live="polite">{progress}</strong>
            {groups.length > WINDOW && (
              <div className="row montage-stepper">
                <button type="button" className="btn sm" aria-label="Предыдущие" disabled={start === 0} onClick={() => step(-1)}>←</button>
                <button type="button" className="btn sm" aria-label="Следующие" disabled={end === groups.length} onClick={() => step(1)}>→</button>
              </div>
            )}
          </div>
          <div className="montage-columns">
            {chronological ? visible.map((group) => (
              <section className="montage-moment" key={group.id}>
                <h3>{group.title}</h3>
                {group.scenes.length > 1 && <span className="small muted">Одновременно</span>}
                {group.scenes.map(eventCard)}
              </section>
            )) : data.outline.slice(start, end).map(renderChapter)}
          </div>
        </>
      )}
      {chronological ? (
        unplaced.length > 0 && (
          <details className="montage-unplaced" open={events.length === 0}>
            <summary>Без времени <span className="small muted">{unplaced.length}</span></summary>
            <div className="montage-unplaced-scenes">{unplaced.map(eventCard)}</div>
          </details>
        )
      ) : renderPool()}
    </section>
  )
}
