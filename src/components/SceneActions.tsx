import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { Scene } from '../db/db'
import { deleteScene, duplicateScene, movePlannedScene } from '../db/repo'
import { isLocked, sceneName, type ProjectData } from '../lib/hooks'
import { toastUndo, undoable } from '../lib/undo'
import { toast } from '../lib/ui'
import type { MoveBoardScene } from './ScenePlacement'

/** A scene row stays visually quiet: familiar gestures reveal the actions when they are wanted. */
export function GestureActionButton({
  className,
  onOpen,
  onActions,
  ariaDescription,
  ariaExpanded,
  ariaLabel,
  style,
  swipe = true,
  children,
}: {
  className?: string
  onOpen: () => void
  onActions: () => void
  ariaDescription: string
  ariaExpanded?: boolean
  ariaLabel?: string
  style?: CSSProperties
  swipe?: boolean
  children: ReactNode
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const start = useRef<{ x: number; y: number } | null>(null)
  const suppressClick = useRef(false)
  const [pressing, setPressing] = useState(false)
  const clear = () => {
    clearTimeout(timer.current)
    timer.current = undefined
  }
  useEffect(() => () => clearTimeout(timer.current), [])
  const actions = (fromGesture = false) => {
    clear()
    setPressing(false)
    if (fromGesture) {
      if (suppressClick.current) return
      suppressClick.current = true
    }
    navigator.vibrate?.(12)
    onActions()
  }
  const down = (event: ReactPointerEvent<HTMLButtonElement>) => {
    suppressClick.current = false
    if (event.pointerType === 'mouse') return
    start.current = { x: event.clientX, y: event.clientY }
    setPressing(true)
    clear()
    timer.current = setTimeout(() => actions(true), 380)
  }
  const move = (event: ReactPointerEvent<HTMLButtonElement>) => {
    if (!start.current) return
    if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 18) {
      clear()
      setPressing(false)
    }
  }
  const up = (event: ReactPointerEvent<HTMLButtonElement>) => {
    clear()
    setPressing(false)
    if (start.current) {
      const dx = event.clientX - start.current.x
      const dy = event.clientY - start.current.y
      if (swipe && dx < -56 && Math.abs(dx) > Math.abs(dy) * 1.25) actions(true)
    }
    start.current = null
  }
  return (
    <button
      type="button"
      className={`${className ?? ''} gesture-scene ${pressing ? 'gesture-pressing' : ''}`}
      aria-description={ariaDescription}
      aria-label={ariaLabel}
      aria-expanded={ariaExpanded}
      style={style}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        clear()
        setPressing(false)
        start.current = null
      }}
      onContextMenu={(event) => {
        event.preventDefault()
        actions(start.current !== null)
      }}
      onKeyDown={(event) => {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          event.preventDefault()
          actions()
        }
      }}
      onClick={(event) => {
        if (suppressClick.current && event.detail > 0) {
          suppressClick.current = false
          event.preventDefault()
          return
        }
        onOpen()
      }}
    >
      {children}
    </button>
  )
}

export function SceneGestureButton(props: Omit<Parameters<typeof GestureActionButton>[0], 'ariaDescription'>) {
  return <GestureActionButton {...props} ariaDescription="Нажми, чтобы открыть. Зажми или смахни влево для действий" />
}

/** Contextual actions stay next to their scene, so the author never loses what is being changed. */
export function SceneActions({ data, scene, onClose, onEdit, onTransition, onMove, onPickPosition }: { data: ProjectData; scene: Scene; onClose: () => void; onEdit?: () => void; onTransition?: () => void; onMove?: MoveBoardScene; onPickPosition?: () => void }) {
  const [moving, setMoving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const panel = useRef<HTMLDivElement>(null)
  useEffect(() => {
    requestAnimationFrame(() => panel.current?.scrollIntoView({ block: 'center', behavior: 'auto' }))
  }, [])
  const locked = isLocked(data, scene.chapterId)
  const inPool = scene.chapterId === data.pool.chapter?.id
  const place = async (target: string) => {
    if (target === scene.chapterId || (target === 'pool' && inPool)) return onClose()
    if (onMove) {
      if (await onMove(scene.id, { chapterId: target, slot: 'end' })) onClose()
      return
    }
    const result = await undoable('перенос сцены', () => movePlannedScene(scene.id, { chapterId: target, slot: 'end' }))
    if (typeof result === 'object') { toast('Перенос нарушает связь сцен. Связь можно изменить на доске'); return }
    if (result === 'locked') { toast('Глава зафиксирована'); return }
    onClose()
    toastUndo(target === 'pool' ? 'Сцена убрана в «Пока без места»' : 'Сцена перенесена')
  }
  return (
    <div ref={panel} className="scene-action-panel" role="dialog" aria-label={`Действия со сценой «${sceneName(data, scene)}»`}>
      <div className="scene-action-context">
        <div>
          <strong>{sceneName(data, scene)}</strong>
          <span>{data.chapterById.get(scene.chapterId)?.title ?? 'Пока без места'}</span>
        </div>
        <button type="button" className="icon-btn" aria-label="Закрыть действия" onClick={onClose}>×</button>
      </div>
      <div className="scene-action-list">
        {onPickPosition && !locked && <button onClick={() => { onClose(); onPickPosition() }}>Переместить</button>}
        {onEdit && <button onClick={() => { onClose(); onEdit() }}>Карточка сцены</button>}
        {onTransition && <button onClick={() => { onClose(); onTransition() }}>Придумать переход</button>}
        {locked ? (
          <div className="scene-action-note">Глава зафиксирована: перемещение отключено.</div>
        ) : (
          <>
          <button
            onClick={async () => {
              await undoable('дублирование сцены', () => duplicateScene(scene.id))
              onClose()
              toastUndo('Копия сцены создана рядом')
            }}
          >
            Дублировать
          </button>
          {!onPickPosition && <button onClick={() => setMoving((value) => !value)} aria-expanded={moving}>
            {moving ? 'Скрыть главы' : 'Переместить'}
          </button>}
          {!onPickPosition && moving && (
            <div className="scene-move-list">
              {!inPool && <button onClick={() => void place('pool')}>Пока без места</button>}
              {data.chapters.map((chapter) => (
                <button key={chapter.id} disabled={chapter.id === scene.chapterId || chapter.locked} onClick={() => void place(chapter.id)}>
                  {chapter.title}{chapter.id === scene.chapterId ? ' · здесь' : chapter.locked ? ' · зафиксирована' : ''}
                </button>
              ))}
            </div>
          )}
          {!onPickPosition && !inPool && <button onClick={() => void place('pool')}>Убрать из главы</button>}
          </>
        )}
        {!confirmDelete ? (
          <button className="danger" onClick={() => setConfirmDelete(true)}>Удалить сцену</button>
        ) : (
          <div className="scene-delete-confirm">
            <span>Удалить «{sceneName(data, scene)}» вместе с текстом?</span>
            <div>
              <button type="button" onClick={() => setConfirmDelete(false)}>Оставить</button>
              <button
                type="button"
                className="danger"
                disabled={deleting}
                onClick={async () => {
                  setDeleting(true)
                  try {
                    await undoable('удаление сцены', () => deleteScene(scene.id))
                    onClose()
                    toastUndo('Сцена удалена')
                  } finally {
                    setDeleting(false)
                  }
                }}
              >
                {deleting ? 'Удаляю…' : 'Удалить'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
