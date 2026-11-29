import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardCode,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  TouchSensor,
  useDndContext,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type CollisionDetection,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core'
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useEffect, useRef, useState } from 'react'
import type { Chapter, Line, Marker, Project, Scene } from '../db/db'
import {
  createChapter,
  createLine,
  createMarker,
  createScene,
  deleteChapter,
  ensurePool,
  mergeIntoPrevious,
  movePlannedChapter,
  movePlannedScene,
  placeSceneEvent,
  PALETTE,
  patch,
  remove,
  reorderChapters,
  type PlanMoveResult,
} from '../db/repo'
import { MarkerCard } from '../components/MarkerCard'
import { Essence, EssenceFields } from '../components/Plot'
import { SceneSheet } from '../components/SceneSheet'
import type { MoveBoardScene } from '../components/ScenePlacement'
import { BoardMontage, SceneBranchLabels, type MomentDropTarget } from '../components/BoardMontage'
import { SceneTransition } from '../components/SceneTransition'
import { GestureActionButton, SceneActions, SceneGestureButton } from '../components/SceneActions'
import { StoryLine } from '../components/StoryLine'
import { HeroBranches } from '../components/HeroBranches'
import { isLocked, isPlaceholder, markerPayoffChapter, markerQuiet, markerSetupChapter, markerStatus, sceneName, type ProjectData } from '../lib/hooks'
import { MARKER_STATES, statusOf } from '../lib/status'
import { InlineEdit, Modal, toast } from '../lib/ui'
import { deadlineText } from '../lib/stories'
import { formatScenes } from '../lib/text'
import { go } from '../lib/router'
import { getBoardLayout } from '../lib/session'
import { Icon } from '../components/Icon'
import { offerUndo, once, redo, toastUndo, undo, undoable, undoKey } from '../lib/undo'
import { chapterWritingProgress, isChapterDraftComplete, showManuscriptVolume } from '../lib/writing-progress'
import { ChapterVolumeIndicator } from '../components/VolumeCounter'
import type { SceneOrderConflict } from '../lib/scene-order'
import { eventMomentOf } from '../lib/chronology'

type Lens = { kind: 'all' } | { kind: 'line'; id: string } | { kind: 'markers' } | { kind: 'hero'; id: string }

const isChapterDrop = (id: unknown) => String(id).startsWith('col:') && id !== 'col:pool'
const montageCollision: CollisionDetection = (args) => {
  const eventDrag = String(args.active.id).startsWith('event:')
  const droppableContainers = args.droppableContainers.filter(({ id }) => {
    if (eventDrag) return String(id).startsWith('event-drop:')
    if (isChapterDrop(args.active.id)) return isChapterDrop(id)
    return !String(id).startsWith('event-drop:')
  })
  const candidates = { ...args, droppableContainers }
  if (!args.pointerCoordinates) return closestCorners(candidates)
  const pointerY = args.pointerCoordinates.y
  return pointerWithin(candidates)
    .sort((left, right) => Number(String(left.id).startsWith('col:')) - Number(String(right.id).startsWith('col:')))
    .map((hit) => {
      const rect = args.droppableRects.get(hit.id)
      return rect ? { ...hit, data: { ...hit.data, side: pointerY < rect.top + rect.height / 2 ? 'before' : 'after' } } : hit
    })
}

/** Whether a scene steps back under the chosen lens: another line, no markers, or the hero is not in it. */
function dims(lens: Lens, scene: Scene, data: ProjectData) {
  if (lens.kind === 'line') return !scene.lineIds?.includes(lens.id)
  if (lens.kind === 'hero') return !scene.characterIds?.includes(lens.id)
  if (lens.kind === 'markers') return !data.markers.some((m) => m.setupSceneId === scene.id || m.payoffSceneId === scene.id)
  return false
}

export function BoardView({ data }: { data: ProjectData }) {
  const [lens, setLens] = useState<Lens>(() => {
    const wanted = sessionStorage.getItem('manuscript.lens')
    sessionStorage.removeItem('manuscript.lens')
    return wanted === 'markers' ? { kind: 'markers' } : { kind: 'all' }
  })
  const [newLine, setNewLine] = useState<string | null>(null)
  const [fromHeroes, setFromHeroes] = useState(false)
  // The layout is chosen in Settings → «Как планировать», so the board keeps one row of controls.
  const [view] = useState(getBoardLayout)

  // Open on "ты здесь", not wherever the previous screen was scrolled to. On the phone the page
  // is the story's home and starts at the top: «Продолжить» already leads there.
  const phone = useMedia('(max-width: 760px)')
  const touchInput = useMedia('(pointer: coarse)')
  const touchMontage = view === 'montage' && touchInput
  useEffect(() => {
    window.scrollTo(0, 0)
    if (phone || view === 'montage') return
    requestAnimationFrame(() =>
      document
        .querySelector('.card-scene.current, .tl-scene.current')
        ?.scrollIntoView({ inline: 'center', block: phone ? 'center' : 'nearest' }),
    )
  }, [phone, view])
  const [openScene, setOpenScene] = useState<string | null>(null)
  const [mobileActions, setMobileActions] = useState<string | null>(null)
  const [eventSceneId, setEventSceneId] = useState<string | null>(null)
  const [orderSceneId, setOrderSceneId] = useState<string | null>(null)
  const [placementSceneId, setPlacementSceneId] = useState<string | null>(null)
  const [openPremise, setOpenPremise] = useState(false)
  const [moveConflict, setMoveConflict] = useState<SceneOrderConflict | null>(null)
  const [chapterDestination, setChapterDestination] = useState<{ id: string }>()
  const [transitionFrom, setTransitionFrom] = useState<string | null>(null)
  const sceneInSheet = openScene ? data.sceneById.get(openScene) : undefined
  const sourceScene = transitionFrom ? data.sceneById.get(transitionFrom) : undefined
  const transitionCandidates = [...data.scenes, ...data.pool.scenes].filter((scene) => !isPlaceholder(scene, data))
  const canPlanTransition = (id: string) => transitionCandidates.length > 1
    || (transitionCandidates.length === 1 && transitionCandidates[0].id !== id)
  const closePremise = () => {
    const field = document.activeElement
    if (field instanceof HTMLElement && field.closest('.montage-premise-sheet')) field.blur()
    setOpenPremise(false)
  }
  const openTransition = (id: string) => {
    setOpenScene(null)
    setEventSceneId(null)
    setOrderSceneId(null)
    setPlacementSceneId(null)
    setTransitionFrom(id)
  }
  const [openMarker, setOpenMarker] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const pointerSensor = useSensor(PointerSensor, { activationConstraint: { distance: 8 } })
  const touchSensor = useSensor(TouchSensor, { activationConstraint: { delay: touchMontage ? 360 : 250, tolerance: 8 } })
  const keyboardSensor = useSensor(KeyboardSensor, {
    coordinateGetter: sortableKeyboardCoordinates,
    keyboardCodes: { start: [KeyboardCode.Space], cancel: [KeyboardCode.Esc], end: [KeyboardCode.Space, KeyboardCode.Enter] },
  })
  const sensors = useSensors(touchMontage ? undefined : pointerSensor, touchSensor, touchMontage ? undefined : keyboardSensor)

  // Ctrl/⌘ Z takes back the last board action, Ctrl/⌘ Shift Z (and Ctrl Y) does it again. Text fields keep their own undo.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const kind = undoKey(e)
      if (!kind || e.defaultPrevented || e.isComposing) return
      const t = e.target as HTMLElement | null
      if (t?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
      e.preventDefault()
      void (kind === 'undo' ? undo() : redo())
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // What a screen reader says while a card is moved with the keyboard.
  const place = (id: unknown) => {
    const key = String(id)
    if (key === 'col:pool') return 'Пока без места'
    if (key.startsWith('col:')) return `глава «${data.chapterById.get(key.slice(4))?.title ?? ''}»`
    if (key.startsWith('event-drop:')) return 'место в хронологии'
    const s = data.sceneById.get(key.startsWith('event:') ? key.slice(6) : key)
    return s ? `сцена «${sceneName(data, s)}»` : ''
  }
  const nameScene = (id: string) => {
    const item = data.sceneById.get(id)
    return item ? sceneName(data, item) : 'Сцена'
  }
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Поднята ${place(active.id)}. Стрелками выбери место, пробел — положить, Escape — отменить.`,
    onDragOver: ({ active, over }) => (over && over.id !== active.id ? `${place(active.id)} — над: ${place(over.id)}` : undefined),
    onDragEnd: ({ over }) => over ? `Выбрано место: ${place(over.id)}` : 'Перенос отменён',
    onDragCancel: ({ active }) => `Перенос отменён, ${place(active.id)} на месте`,
  }
  const onDragStart = (e: DragStartEvent) => {
    setDragging(String(e.active.id))
    if (touchMontage) navigator.vibrate?.(12)
  }
  const finishMove = (result: PlanMoveResult, label: string) => {
    if (typeof result === 'object') {
      setMoveConflict(result.conflict)
      return false
    }
    if (result === 'locked') {
      toast('Зафиксированная глава стоит на своём месте')
      return false
    }
    if (result === 'moved') offerUndo(label)
    return true
  }
  const placeScene: MoveBoardScene = async (sceneId, destination) => {
    try {
      const result = await undoable('перенос сцены', () => movePlannedScene(sceneId, destination))
      if (touchMontage && result === 'moved' && destination.chapterId !== 'pool') setChapterDestination({ id: destination.chapterId })
      const target = data.chapterById.get(destination.chapterId)?.title
      return finishMove(result, target ? touchMontage ? `В «${target}»` : `Сцена перенесена в «${target}»` : 'Сцена перенесена')
    } catch {
      toast('Не удалось перенести сцену')
      return false
    }
  }
  const placeChapter = async (chapterId: string, targetId: string) => {
    try {
      finishMove(await undoable('сдвиг главы', () => movePlannedChapter(chapterId, targetId)), 'Глава сдвинута')
    } catch {
      toast('Не удалось перенести главу')
    }
  }
  const placeEvent = async (sceneId: string, target?: MomentDropTarget) => {
    if (!target) return
    const anchor = 'momentId' in target
      ? [...data.sceneById.values()].find((scene) => scene.id !== sceneId && eventMomentOf(scene)?.id === target.momentId)
      : undefined
    const placement = target.position === 'first' ? target : anchor && { position: target.position, anchorId: anchor.id }
    if (!placement) return
    try {
      const result = await undoable('хронология сцены', () => placeSceneEvent(sceneId, placement))
      if (result === 'changed') offerUndo('Хронология обновлена')
      if (result === 'unavailable') toast('Момент изменился. Попробуй снова')
    } catch {
      toast('Не удалось обновить хронологию')
    }
  }
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null)
    const over = e.over?.id ? String(e.over.id) : null
    if (!over || over === e.active.id) return
    const sceneId = String(e.active.id)
    if (sceneId.startsWith('event:')) return void placeEvent(sceneId.slice(6), e.over?.data.current as MomentDropTarget | undefined)
    if (isChapterDrop(sceneId)) return void placeChapter(sceneId.slice(4), over.slice(4))
    if (over.startsWith('col:')) return void placeScene(sceneId, { chapterId: over.slice(4), slot: 'end' })
    const target = data.sceneById.get(over)
    if (!target) return
    const moving = data.sceneById.get(sceneId)
    const side = e.collisions?.[0]?.data?.side
    const after = side ? side === 'after' : moving?.chapterId === target.chapterId && moving.order < target.order
    void placeScene(sceneId, { chapterId: target.chapterId, slot: after ? { after: over } : { before: over } })
  }

  const hanging = data.markers.filter((m) => ['hanging', 'late'].includes(markerStatus(m, data)))
  const quiet = data.markers.filter((m) => markerQuiet(m, data))
  const filters = data.markers.length > 0 || data.lines.length > 0 || data.characters.length > 0 || lens.kind !== 'all'
  const lensTitle = lens.kind === 'markers'
    ? 'Маячки'
    : lens.kind === 'line'
      ? (data.lineById.get(lens.id)?.name ?? 'Линия')
      : lens.kind === 'hero'
        ? (data.characterById.get(lens.id)?.name ?? 'Герой')
        : 'Все сцены'

  const addChapterAfter = (i: number) =>
    undoable('новая глава', async () => {
      const c = await createChapter(data.project.id, `Глава ${i + 2}`)
      const ids = data.chapters.map((x) => x.id)
      ids.splice(i + 1, 0, c.id)
      await reorderChapters(ids)
    }).then(() => offerUndo('Глава добавлена'))

  const moveChapter = (i: number, dir: -1 | 1) => {
    const target = data.chapters[i + dir]
    if (target) void placeChapter(data.chapters[i].id, target.id)
  }

  const renderTouchScene = touchMontage ? (scene: Scene) => (
    <MobileMontageScene
      key={scene.id}
      data={data}
      scene={scene}
      lens={lens}
      actionsOpen={mobileActions === scene.id}
      onActions={() => setMobileActions(scene.id)}
      onCloseActions={() => setMobileActions(null)}
      onOpen={() => { setMobileActions(null); setPlacementSceneId(null); setOpenScene(scene.id) }}
      onPickPosition={() => { setMobileActions(null); setPlacementSceneId(scene.id); setOpenScene(scene.id) }}
    />
  ) : undefined
  const renderChapter = ({ chapter, scenes }: ProjectData['outline'][number], focused = false) => {
    const index = data.chapterIndex.get(chapter.id) ?? 0
    return (
      <Column
        key={chapter.id}
        data={data}
        chapter={chapter}
        scenes={scenes}
        lens={lens}
        isFirst={index === 0}
        montage={view === 'montage'}
        chapterDrag={view === 'montage' && !touchMontage}
        touchMontage={touchMontage}
        focused={focused}
        renderTouchScene={renderTouchScene}
        onMove={(direction) => moveChapter(index, direction)}
        onAddAfter={() => void addChapterAfter(index)}
        onOpenScene={setOpenScene}
        onOpenMarker={setOpenMarker}
      />
    )
  }
  const ghost = dragging && data.sceneById.get(dragging.startsWith('event:') ? dragging.slice(6) : dragging)

  return (
    <div className={`board-page ${view === 'montage' ? 'board-page-montage' : ''} ${touchMontage ? 'montage-touch' : ''}`}>
      {phone && view !== 'montage' && <h1 className="sr-only">Доска</h1>}
      {phone && view !== 'montage' && <ContinueCard data={data} />}
      <div className={`board-bar ${phone && !filters && view !== 'montage' ? 'phone-empty' : ''}`}>
        {(!phone || view === 'montage') && <h1>{view === 'montage' ? 'План сюжета' : 'Доска'}</h1>}
        {view === 'montage' && <button className="btn ghost planning-premise" onClick={() => setOpenPremise(true)}><Icon name="note" size={17} /> Замысел</button>}
        {/* Filters only once there is something to filter; «+ линия» is always there. */}
        {filters && view !== 'montage' && <span className="lens-label hide-sm">Показать:</span>}
        <details className={`board-filter-fold ${filters ? 'has-filters' : ''}`} open={view !== 'montage' && (!phone || !filters) ? true : undefined}>
          <summary>
            {view === 'montage' ? <><Icon name="plan" size={16} /><span>{lens.kind !== 'all' ? lensTitle : 'Линии и фильтры'}</span><Icon name="down" size={14} /></>
              : <><span>Фильтры</span><span className="muted">{lensTitle}</span></>}
          </summary>
          <div className={`seg lens ${filters ? '' : 'bare'}`}>
          {filters && (
            <>
              <button aria-pressed={lens.kind === 'all'} onClick={() => setLens({ kind: 'all' })}>
                Всё
              </button>
              <button aria-pressed={lens.kind === 'markers'} onClick={() => setLens({ kind: 'markers' })}>
                Маячки{hanging.length > 0 && <span className="lens-count">{hanging.length}</span>}
              </button>
            </>
          )}
          {data.lines.map((l) => (
            <button
              key={l.id}
              aria-pressed={lens.kind === 'line' && lens.id === l.id}
              onClick={() => setLens({ kind: 'line', id: l.id })}
            >
              <span className="dot" style={{ background: l.color }} /> {l.name}
            </button>
          ))}
          {data.characters.length > 0 && <span className="lens-sep" aria-hidden="true" />}
          {data.characters.map((c) => (
            <button
              key={c.id}
              className="lens-hero"
              aria-pressed={lens.kind === 'hero' && lens.id === c.id}
              title={`Сцены, где есть ${c.name}`}
              style={{ '--hero': c.color } as React.CSSProperties}
              onClick={() => setLens(lens.kind === 'hero' && lens.id === c.id ? { kind: 'all' } : { kind: 'hero', id: c.id })}
            >
              {c.name.trim()[0]?.toUpperCase()}
            </button>
          ))}
          {newLine === null ? (
            <>
              <button className="lens-add" title="Новая линия — например, второстепенного героя" onClick={() => setNewLine('')}>
                + линия
              </button>
              {/* A written book already has its lines: the heroes' scenes. */}
              {!data.lines.length && data.characters.length > 0 && (
                <button className="lens-add" title="Каждый главный герой — своя линия через его сцены" onClick={() => setFromHeroes(true)}>
                  линии из героев
                </button>
              )}
            </>
          ) : (
            <input
              className="ref-input"
              autoFocus
              placeholder="Например, «линия второго героя»"
              value={newLine}
              onChange={(e) => setNewLine(e.target.value)}
              onBlur={() => setNewLine(null)}
              onKeyDown={async (e) => {
                if (e.key === 'Escape') setNewLine(null)
                if (e.key !== 'Enter' || !newLine.trim()) return
                const name = newLine.trim()
                // A second Enter while the first is still writing would make a twin line.
                const l = await once('new-line', () => undoable('новая линия', () => createLine(data.project.id, name)))
                if (!l) return
                setNewLine(null)
                setLens({ kind: 'line', id: l.id })
                toastUndo(view === 'line' ? 'Линия создана — перетаскивай в её строку сцены' : 'Линия создана. Сцены отмечай: клик по сцене → «Линии»')
              }}
            />
          )}
          </div>
        </details>
        {view !== 'montage' && <PlanLock data={data} />}
      </div>

      <AskLock data={data} />
      {fromHeroes && <HeroBranches data={data} onClose={() => setFromHeroes(false)} />}
      {view !== 'montage' && <Essence project={data.project} />}

      {lens.kind === 'markers' && (
        <div className="lens-note">
          {hanging.length === 0 ? (
            'Все маячки на месте: у каждого есть глава, где он раскроется.'
          ) : (
            <>
              <strong>{hanging.length} без места раскрытия или пропущены:</strong> <MarkerLinks list={hanging} onOpen={setOpenMarker} />
            </>
          )}
          {quiet.length > 0 && (
            <div>
              <strong>Давно не мелькали — читатель мог забыть:</strong> <MarkerLinks list={quiet} onOpen={setOpenMarker} />
            </div>
          )}
        </div>
      )}
      {lens.kind === 'line' && data.lineById.get(lens.id) && <LineNote data={data} lineId={lens.id} montage={view === 'montage'} onGone={() => setLens({ kind: 'all' })} />}

      {phone && view !== 'montage' ? (
        <Timeline data={data} lens={lens} onOpenScene={setOpenScene} onOpenMarker={setOpenMarker} onMove={placeScene} transitionAction={(id) => canPlanTransition(id) ? () => openTransition(id) : undefined} />
      ) : view === 'line' ? (
        <StoryLine
          data={data}
          onOpenScene={setOpenScene}
          dim={(s) => dims(lens, s, data)}
          onConflict={setMoveConflict}
        />
      ) : (
        <DndContext
          sensors={sensors}
          autoScroll={touchMontage ? { threshold: { x: .04, y: .08 }, acceleration: 6 } : true}
          accessibility={{
            announcements,
            screenReaderInstructions: { draggable: 'Пробел поднимает карточку, стрелки двигают, пробел кладёт, Escape отменяет. Enter открывает сцену.' },
          }}
          collisionDetection={view === 'montage' ? montageCollision : closestCorners}
          onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
          {view === 'montage' ? (
            <BoardMontage
              key={data.project.id}
              data={data}
              chapterDestination={chapterDestination}
              dim={(scene) => dims(lens, scene, data)}
              onOpenEvent={(id) => { setEventSceneId(id); setOpenScene(id) }}
              renderChapter={renderChapter}
              renderPool={() => (
                <details className="montage-pool" open={!touchMontage || data.pool.scenes.length > 0 || !data.scenes.some((item) => !isPlaceholder(item, data)) ? true : undefined}>
                  <summary><Icon name="inbox" size={18} />Пока без места
                    {data.pool.scenes.length > 0 && <span className="small muted">{formatScenes(data.pool.scenes.length)}</span>}
                    <Icon name="down" size={14} />
                  </summary>
                  <PoolColumn data={data} lens={lens} onOpenScene={setOpenScene} montage mobileStarter={touchMontage} renderTouchScene={renderTouchScene} />
                </details>
              )}
              onAddChapter={() => newChapter(data)}
            />
          ) : (
            <div className="board">
              <PoolColumn data={data} lens={lens} onOpenScene={setOpenScene} />
              {data.outline.map((group) => renderChapter(group))}
              <button className="add-column" onClick={() => void newChapter(data)}>+ Глава</button>
            </div>
          )}
          <DragOverlay dropAnimation={touchMontage ? null : undefined}
            modifiers={touchMontage ? [({ transform }) => ({ ...transform, y: transform.y - 44 })] : undefined}>{ghost ? (
            <Card data={data} scene={ghost} lens={lens} montage={view === 'montage'} overlay />
          ) : dragging && isChapterDrop(dragging) ? (
            <div className="montage-chapter-ghost"><Icon name="plan" size={18} /><strong>{data.chapterById.get(dragging.slice(4))?.title}</strong></div>
          ) : null}</DragOverlay>
        </DndContext>
      )}

      {openPremise && <Modal label="Замысел" className="planning-premise-dialog" onClose={closePremise}>
        <div className="stack">
          <h2>Замысел</h2>
          <EssenceFields project={data.project} />
          <button type="button" className="btn primary" onClick={closePremise}>Готово</button>
        </div>
      </Modal>}
      {sceneInSheet && !moveConflict && (
        <SceneSheet
          data={data}
          scene={sceneInSheet}
          onClose={() => { setOpenScene(null); setEventSceneId(null); setOrderSceneId(null); setPlacementSceneId(null) }}
          chronologyOpen={eventSceneId === sceneInSheet.id}
          orderOpen={orderSceneId === sceneInSheet.id}
          placementOpen={placementSceneId === sceneInSheet.id}
          onMove={placeScene}
          montage={view === 'montage'}
          onTransition={canPlanTransition(sceneInSheet.id) ? () => openTransition(sceneInSheet.id) : undefined}
        />
      )}
      {moveConflict && (
        <Modal label="Перенос нарушает связь" className="scene-move-conflict" onClose={() => setMoveConflict(null)}>
          <div className="stack">
            <h2>Сцены связаны</h2>
            <p>Сцена «{nameScene(moveConflict.ownerId)}» должна идти {moveConflict.position === 'after' ? 'после' : 'перед'} «{nameScene(moveConflict.anchorId)}».</p>
            <div className="row">
              <button className="btn primary" onClick={() => {
                setOpenScene(moveConflict.ownerId)
                setOrderSceneId(moveConflict.ownerId)
                setEventSceneId(null)
                setPlacementSceneId(null)
                setMoveConflict(null)
              }}>Изменить связь</button>
              <button className="btn ghost" onClick={() => setMoveConflict(null)}>Оставить на месте</button>
            </div>
          </div>
        </Modal>
      )}
      {sourceScene && <SceneTransition data={data} from={sourceScene} onClose={() => setTransitionFrom(null)} />}
      {openMarker && data.markers.find((m) => m.id === openMarker) && (
        <Modal onClose={() => setOpenMarker(null)} label="Маячок">
          <MarkerCard data={data} marker={data.markers.find((m) => m.id === openMarker)!} open />
        </Modal>
      )}
    </div>
  )
}

/** «+ Глава» at the end of the book. */
function newChapter(data: ProjectData) {
  return undoable('новая глава', () => createChapter(data.project.id, `Глава ${data.chapters.length + 1}`)).then((chapter) => {
    offerUndo('Глава добавлена')
    return chapter
  })
}

function QuickSceneInput({ label, placeholder, onCommit }: { label: string; placeholder: string; onCommit: (title: string) => Promise<unknown> }) {
  const [draft, setDraft] = useState('')
  const pending = useRef('')
  const commit = () => {
    const title = pending.current.trim()
    if (!title) return
    pending.current = ''
    setDraft('')
    void onCommit(title).catch(() => {
      if (!pending.current) {
        pending.current = title
        setDraft(title)
      }
      toast('Не удалось сохранить сцену')
    })
  }
  return <input
    className="quick-add montage-scene-add"
    value={draft}
    aria-label={label}
    placeholder={placeholder}
    enterKeyHint="done"
    onChange={(event) => { pending.current = event.target.value; setDraft(pending.current) }}
    onBlur={commit}
    onKeyDown={(event) => {
      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
        event.preventDefault()
        commit()
      }
      if (event.key === 'Escape') {
        pending.current = ''
        setDraft('')
        event.currentTarget.blur()
      }
    }}
  />
}

function Column({
  data,
  chapter,
  scenes,
  lens,
  isFirst,
  montage,
  chapterDrag,
  touchMontage,
  focused,
  renderTouchScene,
  onMove,
  onAddAfter,
  onOpenScene,
  onOpenMarker,
}: {
  data: ProjectData
  chapter: Chapter
  scenes: Scene[]
  lens: Lens
  isFirst: boolean
  montage: boolean
  chapterDrag: boolean
  touchMontage: boolean
  focused: boolean
  renderTouchScene?: (scene: Scene) => React.ReactNode
  onMove: (dir: -1 | 1) => void
  onAddAfter: () => void
  onOpenScene: (id: string) => void
  onOpenMarker: (id: string) => void
}) {
  const locked = !!chapter.locked
  const { setNodeRef, setActivatorNodeRef, attributes, listeners, transform, transition, isDragging, isOver } = useSortable({
    id: `col:${chapter.id}`, disabled: { draggable: !chapterDrag || locked, droppable: locked },
  })
  const [draft, setDraft] = useState('')
  const [markerDraft, setMarkerDraft] = useState('')
  const [markerSide, setMarkerSide] = useState<'setup' | 'payoff'>('setup')
  const plant = data.markers.filter((m) => markerSetupChapter(m, data) === chapter.id)
  const pay = data.markers.filter((m) => markerPayoffChapter(m, data) === chapter.id)
  const lineMissing = lens.kind === 'line' && !scenes.some((s) => s.lineIds?.includes(lens.id))
  const hasCurrent = scenes.some((s) => s.id === data.project.lastSceneId)
  // The untouched «Первая сцена» of a new story is not shown: it only stands in the way of planning.
  const shown = scenes.filter((s) => !isPlaceholder(s, data))
  // On phones chapters are a list; only the chapter you are in starts unfolded.
  const [folded, setFolded] = useState(touchMontage ? !focused : !montage && !hasCurrent && !isFirst)
  useEffect(() => { if (touchMontage) setFolded(!focused) }, [touchMontage, focused])

  const addScene = async (value: string) => {
    const title = value.trim()
    if (!title) return
    setDraft('')
    await undoable('новая сцена', () => createScene(data.project.id, chapter.id, title, { status: 'idea', lineIds: lens.kind === 'line' ? [lens.id] : [] }))
    offerUndo('Сцена добавлена')
  }
  const addMarker = async () => {
    const title = markerDraft.trim()
    if (!title) return
    setMarkerDraft('')
    await undoable('новый маячок', () =>
      createMarker(data.project.id, markerSide === 'setup' ? { title, setupChapterId: chapter.id } : { title, payoffChapterId: chapter.id }),
    )
  }
  const edit = (label: string, changes: Partial<Chapter>) => void undoable(label, () => patch<Chapter>('chapters', chapter.id, changes))
  const [toolsOpen, setToolsOpen] = useState(false)
  const chapterTools = <>
      <label className="menu-field" style={{ padding: '4px 10px 8px' }}>
        <span>Дедлайн главы</span>
        <input
          className="input"
          type="date"
          defaultValue={chapter.deadline ?? ''}
          onChange={(e) => edit('дедлайн главы', { deadline: e.target.value || undefined })}
        />
      </label>
      <button onClick={() => edit(locked ? 'открепление главы' : 'фиксация главы', { locked: !locked || undefined })}>
        {locked ? 'Открепить главу' : 'Зафиксировать главу'}
      </button>
      <button onClick={() => edit('готовность главы', { draftComplete: !isChapterDraftComplete(chapter, scenes) })}>
        {isChapterDraftComplete(chapter, scenes) ? 'Вернуть главу в работу' : 'Отметить главу дописанной'}
      </button>
      <button onClick={onAddAfter}>+ Новая глава после этой</button>
      {!locked && (
        <>
          <button onClick={() => onMove(-1)}>← Сдвинуть левее</button>
          <button onClick={() => onMove(1)}>Сдвинуть правее →</button>
        </>
      )}
      {!isFirst && !locked && !data.chapters[data.chapterIndex.get(chapter.id)! - 1]?.locked && (
        <button
          onClick={() =>
            void undoable('склейка глав', () => mergeIntoPrevious(chapter.id)).then(() => toastUndo('Сцены перенесены в предыдущую главу'))
          }
        >
          Склеить с предыдущей главой
        </button>
      )}
      {!locked && (
        <button
          className="danger"
          onClick={() =>
            confirm(`Удалить «${chapter.title}» вместе со сценами (${scenes.length})?`) &&
            void undoable('удаление главы', () => deleteChapter(chapter.id)).then(() => toastUndo('Глава удалена'))
          }
        >
          Удалить главу
        </button>
      )}

  </>
  return (
    <section ref={setNodeRef} data-chapter-id={chapter.id} aria-label={montage ? chapter.title : undefined} className={`column ${focused ? 'montage-focused' : ''} ${isOver ? 'over' : ''} ${folded ? 'folded' : ''} ${locked ? 'locked' : ''}`}
      style={chapterDrag ? { transform: CSS.Translate.toString(transform), transition, opacity: isDragging ? 0.35 : undefined } : undefined}>
      <header className="column-head">
        <div className="row" style={{ flexWrap: 'nowrap', gap: 6 }}>
          {chapterDrag && !locked && <button type="button" ref={setActivatorNodeRef} className="montage-grip" {...attributes} {...listeners}
            aria-label={`Перетащить главу «${chapter.title}»`} title="Перетащить главу"><Icon name="grip" size={17} /></button>}
          <button className="fold-btn" aria-expanded={!folded} aria-label={folded ? 'Развернуть главу' : 'Свернуть главу'} onClick={() => setFolded(!folded)}>
            {folded ? '▸' : '▾'}
          </button>
          <InlineEdit className="column-title" label="Название главы" value={chapter.title} onSave={(title) => edit('название главы', { title })} />
          {locked && (
            <span className="lock-mark" title="Глава зафиксирована: сцены не двигаются, текст править можно">
              <Icon name="lock" size={14} />
            </span>
          )}
          <span className="column-count">
            {(!montage || shown.length > 0) && formatScenes(shown.length)}
            {chapter.publishedAt && (
              <span className="published" title="Выложена">
                ✓ {new Date(chapter.publishedAt + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' })}
              </span>
            )}
          </span>
          {montage ? <>
            <button type="button" className="icon-btn" aria-label="Действия с главой" onClick={() => setToolsOpen(true)}>
              <Icon name="more" size={18} />
            </button>
            {toolsOpen && <Modal label={`Действия с главой «${chapter.title}»`} className="planning-chapter-dialog stack" onClose={() => setToolsOpen(false)}>
              <h2>{chapter.title}</h2>
              {chapterTools}
              <button className="btn" onClick={() => setToolsOpen(false)}>Готово</button>
            </Modal>}
          </> : <details className="menu">
            <summary className="icon-btn" aria-label="Действия с главой"><Icon name="more" size={18} /></summary>
            <div className="menu-list card">{chapterTools}</div>
          </details>}
        </div>
        {touchMontage && locked && <div className="montage-chapter-lock">
          <span>Глава зафиксирована</span>
          <button type="button" className="link" onClick={() => edit('открепление главы', { locked: undefined })}>Открепить главу</button>
        </div>}
        {(!touchMontage || !folded) && <InlineEdit
          className="column-goal"
          multiline
          placeholder="+ о чём глава"
          value={chapter.goal}
          onSave={(goal) => edit('цель главы', { goal })}
        />}
        {montage && isChapterDraftComplete(chapter, scenes) && <span className="column-draft-complete small muted">✓ Дописана</span>}
        {(!touchMontage || !folded) && !montage && <BoardChapterProgress data={data} chapter={chapter} scenes={scenes} touchMontage={touchMontage} />}
        {(!touchMontage || !folded) && deadlineText(chapter.deadline) && (
          <div className={`deadline column-deadline ${deadlineText(chapter.deadline)!.late ? 'late' : ''}`}>
            <Icon name="clock" size={13} /> {deadlineText(chapter.deadline)!.text}
            {scenes.some((x) => x.status !== 'done') && ` · не готово ${scenes.filter((x) => x.status !== 'done').length} сц.`}
          </div>
        )}
      </header>

      <SortableContext items={shown.map((s) => s.id)} strategy={verticalListSortingStrategy}>
        <div className="cards">
          {shown.map(renderTouchScene ?? ((s) => (
            <SortableCard key={s.id} data={data} scene={s} lens={lens} locked={locked} montage={montage} onOpen={() => onOpenScene(s.id)} />
          )))}
          {lineMissing && <div className="gap-slot">нет сцен этой линии</div>}
          {!montage && !shown.length && !lineMissing && !locked && <EmptyChapterHint />}
        </div>
      </SortableContext>

      {!locked && (montage ? <QuickSceneInput label={`Новая сцена в главе «${chapter.title}»`} placeholder="Новая сцена" onCommit={addScene} /> : (
        <input className="quick-add" placeholder="+ сцена: кратко, что происходит" value={draft} onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void addScene(draft)} />
      ))}

      {lens.kind === 'markers' && (
        <div className="column-markers">
          {pay.map((m) => (
            <MarkerPill key={m.id} data={data} marker={m} side="payoff" onOpen={() => onOpenMarker(m.id)} />
          ))}
          {plant.map((m) => (
            <MarkerPill key={m.id} data={data} marker={m} side="setup" onOpen={() => onOpenMarker(m.id)} />
          ))}
        </div>
      )}
      {lens.kind === 'markers' && (
      <div className="marker-add">
        <input
          className="quick-add small"
          placeholder={markerSide === 'setup' ? '✦ заложить маячок здесь…' : '◎ здесь раскрыть…'}
          value={markerDraft}
          onChange={(e) => setMarkerDraft(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && void addMarker()}
        />
        <button
          className="side-toggle"
          title="Переключить: заложить / раскрыть"
          onClick={() => setMarkerSide(markerSide === 'setup' ? 'payoff' : 'setup')}
        >
          {markerSide === 'setup' ? '✦' : '◎'}
        </button>
      </div>
      )}
    </section>
  )
}

/** A quiet hint in an empty chapter, gone as soon as the first scene lands. Nothing pops up, nothing asks. */
function EmptyChapterHint() {
  return (
    <div className="empty-hint">
      о чём глава — строкой выше · чем зацепить в конце · перетащи сцены из «Пока без места» или добавь строкой ниже
    </div>
  )
}

/** "Пока без места": scenes from the author's head, jotted down before they have a chapter. */
/** The chosen branch: its name, colour and removal live right where it is looked at. */
function LineNote({ data, lineId, montage, onGone }: { data: ProjectData; lineId: string; montage: boolean; onGone: () => void }) {
  const line = data.lineById.get(lineId)!
  const del = async () => {
    if (!confirm(`Удалить линию «${line.name}»? Сцены останутся, с них просто снимется отметка.`)) return
    await undoable('удаление линии', async () => {
      for (const s of [...data.scenes, ...data.pool.scenes])
        if (s.lineIds?.includes(line.id)) await patch<Scene>('scenes', s.id, { lineIds: s.lineIds.filter((x) => x !== line.id) })
      await remove('lines', line.id)
    })
    onGone()
    toastUndo('Линия удалена')
  }
  return (
    <div className="lens-note line-note">
      <div className="line-note-head">
        <InlineEdit className="line-name" label="Название линии" value={line.name} placeholder="Название линии" onSave={(name) => name.trim() && void undoable('название линии', () => patch<Line>('lines', line.id, { name: name.trim() }))} />
        <div className="swatches" role="radiogroup" aria-label="Цвет линии">
          {PALETTE.map((c) => (
            <button
              key={c}
              role="radio"
              aria-checked={line.color === c}
              aria-label={`Цвет ${c}`}
              className="swatch"
              style={{ background: c }}
              onClick={() => void undoable('цвет линии', () => patch<Line>('lines', line.id, { color: c }))}
            />
          ))}
        </div>
        <button className="link small muted" onClick={() => void del()}>
          удалить линию
        </button>
      </div>
      {!montage && <div>Пунктир — главы, где её сцен нет. Так видно, где линия пропадает надолго.</div>}
    </div>
  )
}

/**
 * «План зафиксирован»: every chapter stays in place with its scenes, so nothing moves by accident.
 * One tap fixes the whole plan, one more frees it. The text can be edited either way.
 */
function PlanLock({ data }: { data: ProjectData }) {
  const placed = data.scenes.some((s) => !isPlaceholder(s, data))
  if (data.chapters.length < 2 && !placed) return null
  const locked = data.chapters.filter((c) => c.locked).length
  const all = locked === data.chapters.length
  const setAll = async (on: boolean) => {
    await undoable(on ? 'фиксация плана' : 'открепление плана', async () => {
      for (const c of data.chapters) if (!!c.locked !== on) await patch<Chapter>('chapters', c.id, { locked: on || undefined })
    })
    toastUndo(on ? 'План зафиксирован: главы и сцены стоят на местах. Текст править можно' : 'План снова можно двигать')
  }
  return (
    <button
      className={`plan-lock ${all ? 'on' : ''}`}
      aria-pressed={all}
      title={all ? 'Главы и сцены стоят на местах. Нажми, чтобы снова двигать' : 'Главы и сцены перестанут двигаться — только текст'}
      onClick={() => void setAll(!all)}
    >
      <Icon name="lock" size={14} />
      {all ? 'План зафиксирован' : locked ? 'Зафиксировать остальные главы' : 'Зафиксировать план'}
    </button>
  )
}

/** Asked once, right after a written book is imported: fix its chapters in place? */
function AskLock({ data }: { data: ProjectData }) {
  if (data.project.lockAsked !== false) return null
  const written = data.outline.filter(({ chapter, scenes }) => !chapter.locked && scenes.length > 0 && scenes.every((s) => s.wordCount > 0))
  if (written.length < 2) return null
  const answer = async (lock: boolean) => {
    await undoable(lock ? 'фиксация написанных глав' : 'ответ «Не надо»', async () => {
      if (lock) for (const { chapter } of written) await patch<Chapter>('chapters', chapter.id, { locked: true })
      await patch<Project>('projects', data.project.id, { lockAsked: true })
    })
  }
  return (
    <div className="lens-note ask-lock">
      <Icon name="lock" size={16} />
      <span>
        <strong>Эти главы уже написаны ({written.length}). Зафиксировать их?</strong> Сцены в них перестанут случайно сдвигаться, текст
        править можно. Новые главы останутся свободными.
      </span>
      <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
        <button className="btn sm primary" onClick={() => void answer(true)}>
          Зафиксировать
        </button>
        <button className="btn sm ghost" onClick={() => void answer(false)}>
          Не надо
        </button>
      </span>
    </div>
  )
}

function BoardChapterProgress({ data, chapter, scenes, singleChapter = false, touchMontage = false }: { data: ProjectData; chapter: Chapter; scenes: Scene[]; singleChapter?: boolean; touchMontage?: boolean }) {
  const progress = chapterWritingProgress(data.project, scenes, undefined, chapter)
  const showVolume = showManuscriptVolume(data.project, data.chapters) && Boolean(progress.target)
  if (!showVolume && (singleChapter ? !progress.ready : !progress.written && !progress.ready)) return null
  if (touchMontage) return (
    <details className="montage-chapter-progress">
      <summary><span>{showVolume ? 'Объём и готовность' : 'Готовность'}</span><span>{progress.written} из {progress.total} написано <Icon name="down" size={12} /></span></summary>
      {showVolume && <ChapterVolumeIndicator project={data.project} progress={progress} chapterTitle={chapter.title} />}
      {progress.ready > 0 && <small>Готово {formatScenes(progress.ready)}</small>}
    </details>
  )
  return (
    <div className="board-chapter-progress">
      {showVolume && <ChapterVolumeIndicator project={data.project} progress={progress} />}
      <div className="board-chapter-progress-copy">
        {singleChapter
          ? progress.ready > 0 && <strong>Глава готова</strong>
          : <><span>{progress.written} из {progress.total} написано</span><strong>{progress.ready} {progress.ready === 1 ? 'сцена готова' : 'сцен готово'}</strong></>}
      </div>
    </div>
  )
}

/** Nothing written anywhere yet: the «you are here» marks and the like mean nothing so far. */
const storyEmpty = (data: ProjectData) => ![...data.scenes, ...data.pool.scenes].some((s) => s.wordCount > 0)

function MarkerLinks({ list, onOpen }: { list: Marker[]; onOpen: (id: string) => void }) {
  return (
    <>
      {list.map((m, i) => (
        <span key={m.id}>
          {i > 0 && ' · '}
          <button className="link" onClick={() => onOpen(m.id)}>
            {m.title || 'без названия'}
          </button>
        </span>
      ))}
    </>
  )
}

function PoolColumn({ data, lens, onOpenScene, montage, mobileStarter, renderTouchScene }: {
  data: ProjectData
  lens: Lens
  onOpenScene: (id: string) => void
  montage?: boolean
  mobileStarter?: boolean
  renderTouchScene?: (scene: Scene) => React.ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({ id: 'col:pool' })
  const [draft, setDraft] = useState('')
  const scenes = data.pool.scenes
  const add = async (value: string) => {
    const title = value.trim()
    if (!title) return
    setDraft('')
    await undoable('новая сцена', async () => createScene(data.project.id, (await ensurePool(data.project.id)).id, title, { status: 'idea' }))
    offerUndo('Сцена добавлена')
  }
  return (
    <section ref={setNodeRef} className={`column pool ${isOver ? 'over' : ''}`}>
      <header className="column-head">
        {!montage && <div className="column-title pool-title">Пока без места</div>}
        {!montage && <div className="column-meta">{scenes.length ? `${formatScenes(scenes.length)} — перетащи в главу` : 'Идеи сцен, пока без главы'}</div>}
        <ThreeParts data={data} mobileStarter={mobileStarter} />
      </header>
      <SortableContext items={scenes.map((s) => s.id)} strategy={verticalListSortingStrategy}>
        <div className="cards">
          {scenes.map(renderTouchScene ?? ((s) => (
            <SortableCard key={s.id} data={data} scene={s} lens={lens} montage={montage} onOpen={() => onOpenScene(s.id)} />
          )))}
        </div>
      </SortableContext>
      {montage ? <QuickSceneInput label="Сцена без главы" placeholder="Новая сцена без главы" onCommit={add} /> : <input
        className="quick-add"
        placeholder="+ сцена из головы"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && void add(draft)}
      />}
    </section>
  )
}

/**
 * Only scenes so far, no chapters yet: three big parts are easier to sort into than chapters.
 * The empty starter chapter becomes «Начало»; the parts can be split into chapters later.
 */
function ThreeParts({ data, mobileStarter }: { data: ProjectData; mobileStarter?: boolean }) {
  const planned = data.scenes.some((s) => !isPlaceholder(s, data))
  const starter = data.chapters[0]
  if (planned || data.chapters.length > 1 || starter?.locked) return null
  if (mobileStarter ? starter && (starter.title !== 'Глава 1' || starter.goal.trim()) : data.pool.scenes.length < 2) return null
  // A double click would make two «Середина» and two «Финал» (audit B-035), so only one run at a time.
  const make = async () => {
    const done = await once('three-parts', () =>
      undoable('части «Начало · Середина · Финал»', async () => {
        const first = data.chapters[0]
        if (first) await patch<Chapter>('chapters', first.id, { title: 'Начало', goal: first.goal || 'Кто они и что сдвигает историю с места' })
        else await createChapter(data.project.id, 'Начало')
        const mid = await createChapter(data.project.id, 'Середина')
        await patch<Chapter>('chapters', mid.id, { goal: 'Всё усложняется, ставки растут' })
        const end = await createChapter(data.project.id, 'Финал')
        await patch<Chapter>('chapters', end.id, { goal: 'Развязка: чем всё кончится' })
        return true
      }),
    )
    if (done) toastUndo(mobileStarter ? 'Добавлены начало, середина и финал' : 'Перетащи сцены в части. Порядок внутри — тоже перетаскиванием. Потом часть можно разделить на главы')
  }
  return (
    <button className="link small three-parts" onClick={() => void make()}>
      Разложить по частям: Начало · Середина · Финал
    </button>
  )
}

function MarkerPill({ data, marker, side, onOpen }: { data: ProjectData; marker: Marker; side: 'setup' | 'payoff'; onOpen: () => void }) {
  const st = MARKER_STATES[markerStatus(marker, data)]
  return (
    <button className={`mk-pill ${marker.resolved ? 'done' : ''}`} style={{ '--mk-color': st.color } as React.CSSProperties} onClick={onOpen} title={st.hint}>
      <span className="mk-ico">{side === 'setup' ? '✦' : '◎'}</span>
      <span className="mk-text">{marker.title || 'без названия'}</span>
    </button>
  )
}

function SortableCard({ data, scene, lens, locked, montage, onOpen }: { data: ProjectData; scene: Scene; lens: Lens; locked?: boolean; montage?: boolean; onOpen: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver } = useSortable({ id: scene.id, disabled: locked })
  return (
    <div
      ref={setNodeRef}
      className={montage && !locked ? 'montage-draggable-scene' : undefined}
      data-scene-id={scene.id}
      data-drop-over={montage && isOver && !isDragging ? 'true' : undefined}
      style={{ transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.3 : 1 }}
      {...attributes}
      // Fixed in place, but still opens: not «disabled» for the reader.
      aria-disabled={undefined}
      {...listeners}
      onClick={onOpen}
      onKeyDown={(e) => {
        // Enter opens the scene, as a click does; Space (and the arrows while lifted) belong to dragging.
        if (e.key === 'Enter' && e.target === e.currentTarget && !isDragging) {
          e.preventDefault()
          onOpen()
          return
        }
        listeners?.onKeyDown?.(e)
      }}
    >
      <Card data={data} scene={scene} lens={lens} montage={montage} />
    </div>
  )
}

/**
 * A scene on the board, kept quiet: its name and one line about it. Details (status, words, people,
 * the song) live in the scene sheet; the marker count only shows under «Показать: маячки».
 */
function Card({ data, scene, lens, montage, overlay }: { data: ProjectData; scene: Scene; lens: Lens; montage?: boolean; overlay?: boolean }) {
  const lines = (scene.lineIds ?? []).map((id) => data.lineById.get(id)).filter(Boolean)
  const markers = data.markers.filter((m) => m.setupSceneId === scene.id || m.payoffSceneId === scene.id)
  const dim = dims(lens, scene, data)
  const current = data.project.lastSceneId === scene.id && !storyEmpty(data)
  const showMarkers = lens.kind === 'markers' && markers.length > 0
  return (
    <article className={`card-scene ${dim ? 'dim' : ''} ${overlay ? 'overlay' : ''} ${current ? 'current' : ''} ${scene.node ? 'node' : ''}`}>
      {!montage && lines.length > 0 && (
        <div className="line-strip">
          {lines.map((l) => (
            <span key={l!.id} style={{ background: l!.color }} title={l!.name} />
          ))}
        </div>
      )}
      <div className={`card-title ${scene.title.trim() ? '' : 'untitled'}`}>
        {scene.node && <span className="ln-key" title="Ключевая сцена" />}
        {sceneName(data, scene)}
      </div>
      {montage && <SceneBranchLabels data={data} scene={scene} />}
      {scene.goal ? <div className="card-goal">{scene.goal}</div> : scene.excerpt && <div className="card-excerpt">{scene.excerpt}</div>}
      {(current || showMarkers) && (
        <div className="card-foot">
          {showMarkers && <span className="mk-count">✦ {markers.length}</span>}
          {current && !storyEmpty(data) && <span className="here">ты здесь</span>}
        </div>
      )}
    </article>
  )
}

/** Phones: a horizontal board does not fit, so chapters become a quiet vertical list of scenes. */
/** On the phone this page is the story's home: one big way back into the text, then the chapters. */
function ContinueCard({ data }: { data: ProjectData }) {
  const scene = (data.project.lastSceneId && data.sceneById.get(data.project.lastSceneId)) || data.scenes[0]
  if (!scene) return null
  return (
    <a
      className="continue-card"
      href={`#/text/${scene.id}`}
      onClick={(e) => {
        e.preventDefault()
        go({ view: 'text', sceneId: scene.id })
      }}
    >
      <span className="continue-k">Продолжить</span>
      <span className="continue-t">{sceneName(data, scene)}</span>
    </a>
  )
}

function useMedia(query: string) {
  const [phone, setPhone] = useState(() => matchMedia(query).matches)
  useEffect(() => {
    const mq = matchMedia(query)
    const on = () => setPhone(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [query])
  return phone
}

function Timeline({
  data,
  lens,
  onOpenScene,
  onOpenMarker,
  onMove,
  transitionAction,
}: {
  data: ProjectData
  lens: Lens
  onOpenScene: (id: string) => void
  onOpenMarker: (id: string) => void
  onMove: MoveBoardScene
  transitionAction: (id: string) => (() => void) | undefined
}) {
  const here = data.project.lastSceneId ? data.sceneById.get(data.project.lastSceneId)?.chapterId : undefined
  // In a story with no text yet, «Пока без места» is the way in, so it starts open.
  const [open, setOpen] = useState<Set<string>>(
    () => new Set([...(here ? [here] : data.chapters.slice(0, 1).map((c) => c.id)), ...(storyEmpty(data) ? ['pool'] : [])]),
  )
  const [chapterActions, setChapterActions] = useState<string | null>(null)
  const [sceneActions, setSceneActions] = useState<string | null>(null)
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const poolOpen = open.has('pool')
  return (
    <div className="timeline">
      <section className={`tl-chapter pool ${poolOpen ? 'open' : ''} ${data.pool.scenes.length ? '' : 'is-empty'}`}>
        <button className="tl-head" aria-expanded={poolOpen} onClick={() => toggle('pool')}>
          <span className="tl-caret">{poolOpen ? '▾' : '▸'}</span>
          <span className="tl-title">Идеи сцен</span>
          <span className="spacer" />
          <span className="tl-meta">{data.pool.scenes.length ? formatScenes(data.pool.scenes.length) : 'без места'}</span>
        </button>
        {poolOpen && (
          <div className="tl-body">
            {data.pool.scenes.map((s) => (
              <TimelineScene
                key={s.id}
                data={data}
                scene={s}
                lens={lens}
                onOpen={() => go({ view: 'text', sceneId: s.id })}
                onEdit={() => onOpenScene(s.id)}
                onTransition={transitionAction(s.id)}
                actionsOpen={sceneActions === s.id}
                onActions={() => setSceneActions((id) => id === s.id ? null : s.id)}
                onCloseActions={() => setSceneActions(null)}
                onMove={onMove}
              />
            ))}
            <TimelineAdd data={data} lens={lens} />
            <ThreeParts data={data} />
          </div>
        )}
      </section>
      {data.outline.map(({ chapter, scenes }) => {
        const pay = data.markers.filter((m) => !m.resolved && markerPayoffChapter(m, data) === chapter.id)
        const plant = data.markers.filter((m) => !m.resolved && markerSetupChapter(m, data) === chapter.id)
        const lineMissing = lens.kind === 'line' && !scenes.some((s) => s.lineIds?.includes(lens.id))
        const isOpen = open.has(chapter.id)
        const visibleScenes = scenes.filter((scene) => !isPlaceholder(scene, data))
        const singleScene = visibleScenes.length === 1 ? visibleScenes[0] : undefined
        return (
          <section key={chapter.id} className={`tl-chapter ${isOpen ? 'open' : ''} ${lineMissing ? 'missing' : ''} ${chapter.locked ? 'locked' : ''}`}>
            <div className="tl-head-row">
              <GestureActionButton
                className="tl-head"
                onOpen={() => singleScene ? go({ view: 'text', sceneId: singleScene.id }) : toggle(chapter.id)}
                onActions={() => setChapterActions((id) => id === chapter.id ? null : chapter.id)}
                ariaDescription={singleScene ? 'Нажми, чтобы открыть текст главы. Зажми или смахни влево для действий' : 'Нажми, чтобы раскрыть главу. Зажми или смахни влево для действий'}
                ariaExpanded={singleScene ? undefined : isOpen}
              >
                <span className="tl-caret">{singleScene ? '→' : isOpen ? '▾' : '▸'}</span>
                <span className="tl-title">{chapter.title}</span>
                {chapter.locked && (
                  <span className="lock-mark" title="Глава зафиксирована">
                    <Icon name="lock" size={13} />
                  </span>
                )}
                {chapter.id === here && !isOpen && !storyEmpty(data) && <span className="here">ты здесь</span>}
                <span className="spacer" />
                {visibleScenes.length > 1 && (
                  <span className="tl-meta">{formatScenes(visibleScenes.length)}</span>
                )}
              </GestureActionButton>
            </div>
            {singleScene && <BoardChapterProgress data={data} chapter={chapter} scenes={[singleScene]} singleChapter />}
            {chapterActions === chapter.id && (
              <TimelineChapterActions
                data={data}
                chapter={chapter}
                scenes={scenes}
                singleScene={singleScene}
                onTransition={singleScene && transitionAction(singleScene.id)}
                onOpenScene={onOpenScene}
                onClose={() => setChapterActions(null)}
              />
            )}
            {lineMissing && <div className="tl-gap">нет сцен этой линии</div>}
            {isOpen && !singleScene && (
              <div className="tl-body">
                {chapter.goal && <div className="tl-goal">{chapter.goal}</div>}
                <BoardChapterProgress data={data} chapter={chapter} scenes={scenes} />
                {visibleScenes.map((s) => (
                    <TimelineScene
                      key={s.id}
                      data={data}
                      scene={s}
                      lens={lens}
                      onOpen={() => go({ view: 'text', sceneId: s.id })}
                      onEdit={() => onOpenScene(s.id)}
                      onTransition={transitionAction(s.id)}
                      actionsOpen={sceneActions === s.id}
                      onActions={() => setSceneActions((id) => id === s.id ? null : s.id)}
                      onCloseActions={() => setSceneActions(null)}
                      onMove={onMove}
                    />
                  ))}
                {!chapter.locked && <TimelineAdd data={data} chapter={chapter} lens={lens} />}
                {(pay.length > 0 || plant.length > 0) && (
                  <div className="column-markers">
                    {pay.map((m) => (
                      <MarkerPill key={m.id} data={data} marker={m} side="payoff" onOpen={() => onOpenMarker(m.id)} />
                    ))}
                    {plant.map((m) => (
                      <MarkerPill key={m.id} data={data} marker={m} side="setup" onOpen={() => onOpenMarker(m.id)} />
                    ))}
                  </div>
                )}
              </div>
            )}
          </section>
        )
      })}
      <button className="btn ghost" onClick={() => void newChapter(data)}>
        + Глава
      </button>
    </div>
  )
}

/** Chapter operations that the desktop keeps in its column menu, exposed as a touch-friendly dialog. */
function TimelineChapterActions({
  data,
  chapter,
  scenes,
  singleScene,
  onTransition,
  onOpenScene,
  onClose,
}: {
  data: ProjectData
  chapter: Chapter
  scenes: Scene[]
  singleScene?: Scene
  onTransition?: () => void
  onOpenScene: (id: string) => void
  onClose: () => void
}) {
  const [confirmDelete, setConfirmDelete] = useState(false)
  const index = data.chapters.findIndex((c) => c.id === chapter.id)
  const previous = index > 0 ? data.chapters[index - 1] : undefined
  const addAfter = async () => {
    await undoable('новая глава', async () => {
      const created = await createChapter(data.project.id, `Глава ${index + 2}`)
      const ids = data.chapters.map((c) => c.id)
      ids.splice(index + 1, 0, created.id)
      await reorderChapters(ids)
    })
    onClose()
    toastUndo('Глава добавлена')
  }
  const addSceneHere = async () => {
    await undoable('новая сцена', () => createScene(data.project.id, chapter.id, '', { status: 'idea' }))
    onClose()
    toastUndo('Сцена добавлена')
  }
  const del = async () => {
    await undoable('удаление главы', () => deleteChapter(chapter.id))
    onClose()
    toastUndo('Глава удалена')
  }
  return (
    <div className="chapter-action-panel" role="dialog" aria-label={`Действия с главой «${chapter.title}»`}>
      <div className="scene-action-context">
        <div><strong>{chapter.title}</strong><span>{formatScenes(scenes.length)}</span></div>
        <button type="button" className="icon-btn" aria-label="Закрыть действия" onClick={onClose}>×</button>
      </div>
      <div className="chapter-action-grid">
        {singleScene && <button className="btn" onClick={() => { onClose(); onOpenScene(singleScene.id) }}>Карточка текста</button>}
        {onTransition && <button className="btn" onClick={() => { onClose(); onTransition() }}>Придумать переход</button>}
        {!chapter.locked && <button className="btn" onClick={() => void addSceneHere()}>+ Сцена в этой главе</button>}
        <button
          className="btn"
          onClick={async () => {
            await undoable(chapter.locked ? 'открепление главы' : 'фиксация главы', () => patch<Chapter>('chapters', chapter.id, { locked: !chapter.locked || undefined }))
            onClose()
          }}
        >
          {chapter.locked ? 'Открепить главу' : 'Зафиксировать главу'}
        </button>
        <button className="btn" onClick={() => void addAfter()}>
          + Новая глава после этой
        </button>
        {previous && !chapter.locked && !previous.locked && (
          <button
            className="btn"
            onClick={async () => {
              await undoable('склейка глав', () => mergeIntoPrevious(chapter.id))
              onClose()
              toastUndo('Сцены перенесены в предыдущую главу')
            }}
          >
            Склеить с предыдущей главой
          </button>
        )}
        {!chapter.locked && !confirmDelete && (
          <button className="btn ghost mobile-danger" onClick={() => setConfirmDelete(true)}>Удалить главу</button>
        )}
        {confirmDelete && (
          <div className="inline-delete-confirm">
            <strong>Удалить «{chapter.title}» и {formatScenes(scenes.length)}?</strong>
            <span>После удаления можно сразу нажать «Отменить».</span>
            <div className="row">
              <button className="btn" onClick={() => setConfirmDelete(false)}>Оставить</button>
              <button className="btn mobile-danger" onClick={() => void del()}>Удалить</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

function MobileMontageScene({ data, scene, lens, onOpen, onPickPosition, actionsOpen, onActions, onCloseActions }: {
  data: ProjectData
  scene: Scene
  lens: Lens
  onOpen: () => void
  onPickPosition: () => void
  actionsOpen: boolean
  onActions: () => void
  onCloseActions: () => void
}) {
  const locked = isLocked(data, scene.chapterId)
  const { setNodeRef, setActivatorNodeRef, listeners, isDragging, isOver } = useSortable({ id: scene.id, disabled: locked })
  const { collisions } = useDndContext()
  const side = isOver && !isDragging ? collisions?.[0]?.data?.side : undefined
  const name = sceneName(data, scene)
  const current = data.project.lastSceneId === scene.id && !storyEmpty(data)
  const sub = scene.goal || scene.excerpt
  return <div className="montage-touch-item" data-scene-id={scene.id}>
    <div ref={setNodeRef} className="montage-touch-card gesture-item" data-dragging={isDragging || undefined} data-drop-at={side}>
      <SceneGestureButton ariaExpanded={actionsOpen} onActions={onActions} onOpen={onOpen}
        className={`tl-scene card-scene ${current ? 'current' : ''} ${dims(lens, scene, data) ? 'dim' : ''} ${scene.node ? 'node' : ''}`}
        ariaLabel={name}>
        {scene.node ? <span className="ln-key" title="Ключевая сцена" /> : <span className="status-dot" style={{ background: statusOf(scene.status).color }} />}
        <span className="tl-text">
          <span className="tl-name">{name}</span>
          <SceneBranchLabels data={data} scene={scene} />
          {sub && <span className="tl-sub">{sub}</span>}
        </span>
      </SceneGestureButton>
      {!locked && <button type="button" className="montage-scene-move" ref={setActivatorNodeRef} {...listeners}
        aria-label={`Перенести сцену «${name}»`} onClick={onPickPosition} onContextMenu={(event) => event.preventDefault()}>
        <span>Перенести</span>
      </button>}
    </div>
    {actionsOpen && <SceneActions data={data} scene={scene} onClose={onCloseActions} onEdit={onOpen} onPickPosition={onPickPosition} />}
  </div>
}

function TimelineScene({
  data,
  scene,
  lens,
  onOpen,
  onEdit,
  onTransition,
  actionsOpen,
  onActions,
  onCloseActions,
  onMove,
}: {
  data: ProjectData
  scene: Scene
  lens: Lens
  onOpen: () => void
  onEdit: () => void
  onTransition?: () => void
  actionsOpen: boolean
  onActions: () => void
  onCloseActions: () => void
  onMove?: MoveBoardScene
}) {
  const markers = data.markers.filter((m) => m.setupSceneId === scene.id || m.payoffSceneId === scene.id)
  const dim = dims(lens, scene, data)
  const current = data.project.lastSceneId === scene.id
  const sub = scene.goal || scene.excerpt
  return (
    <div className={`gesture-item ${actionsOpen ? 'actions-open' : ''}`} data-scene-id={scene.id}>
      <SceneGestureButton className={`tl-scene ${dim ? 'dim' : ''} ${current ? 'current' : ''} ${scene.node ? 'node' : ''}`} onOpen={onOpen} onActions={onActions}>
        {scene.node ? <span className="ln-key" title="Ключевая сцена" /> : <span className="status-dot" style={{ background: statusOf(scene.status).color }} />}
        <span className="tl-text">
          <span className={`tl-name ${scene.title.trim() ? '' : 'untitled'}`}>{sceneName(data, scene)}</span>
          {sub && <span className="tl-sub">{sub}</span>}
        </span>
        {markers.length > 0 && <span className="tl-mk">✦ {markers.length}</span>}
        {current && !storyEmpty(data) && <span className="here">ты здесь</span>}
      </SceneGestureButton>
      {actionsOpen && <SceneActions data={data} scene={scene} onClose={onCloseActions} onEdit={onEdit} onTransition={onTransition} onMove={onMove} />}
    </div>
  )
}

/** Without a chapter, the scene goes to "Пока без места". */
function TimelineAdd({ data, chapter, lens }: { data: ProjectData; chapter?: Chapter; lens: Lens }) {
  const [draft, setDraft] = useState('')
  const add = async () => {
    const title = draft.trim()
    if (!title) return
    setDraft('')
    await undoable('новая сцена', async () => {
      const to = chapter ?? (await ensurePool(data.project.id))
      return createScene(data.project.id, to.id, title, { status: 'idea', lineIds: lens.kind === 'line' ? [lens.id] : [] })
    })
    offerUndo('Сцена добавлена')
  }
  return (
    <input
      className="quick-add small"
      placeholder={chapter ? 'Новая сцена' : 'Сцена без главы'}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={(e) => e.key === 'Enter' && void add()}
    />
  )
}
