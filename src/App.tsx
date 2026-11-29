import { useLiveQuery } from 'dexie-react-hooks'
import { db } from './db/db'
import { isReviewableConflict, isUnreviewedSyncVersion } from './lib/conflicts'
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { getCloudConfig, getSyncStatus, onSyncStatus, startCloudSync, type SyncStatus } from './db/cloud'
import { documentChapterName, writingScene, useProjectData, useProjects, type ProjectData } from './lib/hooks'
import { recountChars, recountWords, tidyImportedScenes } from './db/repo'
import { go, useRoute, type Route } from './lib/router'
import { getCurrentProjectId, hotkey, returnFocus, session, setCurrentProjectId } from './lib/session'
import { Modal, toast, Toaster } from './lib/ui'
import { Icon } from './components/Icon'
import { QuickCapture } from './components/QuickCapture'
import { FocusDone } from './components/Focus'
import { SearchModal } from './components/SearchModal'
import { BoardView } from './views/BoardView'
import { CharactersView } from './views/CharactersView'
import { InboxView } from './views/InboxView'
import { ChaptersView } from './views/ChaptersView'
import { NotesDesk, QuickNote } from './views/NotesDesk'
import { SettingsView } from './views/SettingsView'
import { WriteView } from './views/WriteView'
import { Welcome } from './views/Welcome'
import { LibraryView } from './views/LibraryView'
import { BookView } from './views/BookView'
import { HelpView } from './views/HelpView'
import { LoreView } from './views/LoreView'
import { backupDue, downloadBackup, snoozeBackup } from './lib/backup'
import { clearHistory } from './lib/undo'
import { remoteSyncAllowed } from './lib/environment'
import { getFileSyncState, onFileSyncState, type FileSyncState } from './lib/filesync'
import { getYandexToken } from './lib/yandex'
import { dataSafetyStatus, type DataSafetyStatus } from './lib/data-safety'

const TABS: { view: Route['view']; label: string; ico: string }[] = [
  { view: 'text', label: 'Текст', ico: 'pen' },
  { view: 'board', label: 'Доска', ico: 'plan' },
  { view: 'characters', label: 'Герои', ico: 'people' },
]

const phoneDocumentsQuery = '(max-width: 1000px) and (pointer: coarse)'
const phoneDocumentsSnapshot = () => matchMedia(phoneDocumentsQuery).matches
function subscribeToPhoneDocuments(change: () => void) {
  const media = matchMedia(phoneDocumentsQuery)
  media.addEventListener('change', change)
  return () => media.removeEventListener('change', change)
}

export function App() {
  const requestedRoute = useRoute()
  const phoneDocuments = useSyncExternalStore(subscribeToPhoneDocuments, phoneDocumentsSnapshot)
  useEffect(() => {
    if (phoneDocuments && requestedRoute.view === 'board') go({ view: 'chapters' }, { replace: true })
  }, [phoneDocuments, requestedRoute.view])
  const projects = useProjects()
  const [projectId, setProjectId] = useState(getCurrentProjectId)
  const [capture, setCapture] = useState<'note' | 'tools' | null>(null)
  const [searching, setSearching] = useState<string | null>(null)
  const [sync, setSync] = useState<SyncStatus>(getSyncStatus)
  const [fileSync, setFileSync] = useState<FileSyncState>(getFileSyncState)
  const reveal = useReveal(requestedRoute.view === 'text')
  // A brand-new, still empty story keeps its header in view until the first key: the author sees once where things are.
  const [fresh, setFresh] = useState(false)
  useEffect(() => {
    const viewport = window.visualViewport
    let viewportWidth = window.innerWidth
    let fullHeight = viewport?.height ?? window.innerHeight
    let viewportScrollTimer: number | undefined
    const syncVisibleViewport = () => {
      const visibleHeight = viewport?.height ?? window.innerHeight
      if (window.innerWidth !== viewportWidth) {
        // Orientation changed: the old portrait height is not a keyboard baseline.
        viewportWidth = window.innerWidth
        fullHeight = visibleHeight
      } else {
        fullHeight = Math.max(fullHeight, visibleHeight)
      }
      const visibleBottom = (viewport?.offsetTop ?? 0) + visibleHeight
      const hiddenBottom = Math.max(0, window.innerHeight - visibleBottom)
      // A browser toolbar can cover a few pixels at the bottom; the software
      // keyboard covers hundreds. Moving fixed navigation above the latter made
      // it jump into the editor, so keyboard-open is a separate state instead.
      const keyboardOpen = !!viewport && window.innerWidth <= 900 && (hiddenBottom > 120 || fullHeight - visibleHeight > 120)
      document.documentElement.dataset.keyboard = keyboardOpen ? 'open' : 'closed'
      document.documentElement.style.setProperty('--visual-top-offset', `${keyboardOpen ? Math.max(0, viewport?.offsetTop ?? 0) : 0}px`)
      document.documentElement.style.setProperty('--visual-bottom-offset', `${keyboardOpen ? 0 : hiddenBottom}px`)
    }
    syncVisibleViewport()
    const settleTimer = window.setTimeout(syncVisibleViewport, 250)
    viewport?.addEventListener('resize', syncVisibleViewport)
    const afterViewportScroll = () => {
      window.clearTimeout(viewportScrollTimer)
      viewportScrollTimer = window.setTimeout(syncVisibleViewport, 140)
    }
    viewport?.addEventListener('scroll', afterViewportScroll)
    window.addEventListener('resize', syncVisibleViewport)
    return () => {
      window.clearTimeout(settleTimer)
      viewport?.removeEventListener('resize', syncVisibleViewport)
      window.clearTimeout(viewportScrollTimer)
      viewport?.removeEventListener('scroll', afterViewportScroll)
      window.removeEventListener('resize', syncVisibleViewport)
      document.documentElement.style.removeProperty('--visual-bottom-offset')
      document.documentElement.style.removeProperty('--visual-top-offset')
      delete document.documentElement.dataset.keyboard
    }
  }, [requestedRoute.view])

  useEffect(() => {
    // iOS Safari may still emit proprietary pinch gestures even with a locked
    // viewport. Manuscript is an app surface, so keep zooming inside text and
    // typography controls rather than scaling the whole interface.
    const stopPageZoom = (event: Event) => event.preventDefault()
    document.addEventListener('gesturestart', stopPageZoom, { passive: false })
    document.addEventListener('gesturechange', stopPageZoom, { passive: false })
    return () => {
      document.removeEventListener('gesturestart', stopPageZoom)
      document.removeEventListener('gesturechange', stopPageZoom)
    }
  }, [])
  useEffect(() => {
    const on = (e: Event) => setFresh((e as CustomEvent<boolean>).detail)
    window.addEventListener('manuscript:fresh', on)
    return () => window.removeEventListener('manuscript:fresh', on)
  }, [])

  // Tell the boot watchdog in index.html that storage answered and the app is alive.
  useEffect(() => {
    if (projects !== undefined) document.getElementById('root')?.setAttribute('data-ready', '1')
  }, [projects])

  useEffect(() => {
    if (remoteSyncAllowed() && !getYandexToken()) startCloudSync()
    const stopCloud = onSyncStatus(setSync)
    const stopFile = onFileSyncState(setFileSync)
    return () => {
      stopCloud()
      stopFile()
    }
  }, [])

  const yandex = remoteSyncAllowed() && !!getYandexToken()
  const pendingReviews = useLiveQuery(async () => {
    const [metadata, versions] = await Promise.all([
      db.conflicts.filter(isReviewableConflict).count(),
      db.snapshots.filter(isUnreviewedSyncVersion).count(),
    ])
    return metadata + versions
  }, [])
  const safety = dataSafetyStatus({
    yandex,
    supabase: remoteSyncAllowed() && !yandex && !!getCloudConfig(),
    file: fileSync,
    pendingReviews,
    cloud: sync,
    preview: __PREVIEW__,
  })

  // Fall back to the most recently touched project if the remembered one is gone.
  useEffect(() => {
    if (!projects) return
    if (!projects.find((p) => p.id === projectId) && projects[0]) {
      setProjectId(projects[0].id)
      setCurrentProjectId(projects[0].id)
    }
  }, [projects, projectId])

  const data = useProjectData(projectId)
  useEffect(() => {
    if (requestedRoute.view !== 'text' || !requestedRoute.resume || requestedRoute.sceneId || !data || data.project.id !== projectId) return
    const scene = writingScene(data)
    // Resolve once, so a bookmark arriving from another device cannot switch the open editor.
    go(scene ? { view: 'text', sceneId: scene.id, resume: true } : { view: 'chapters' }, { replace: true })
  }, [data, projectId, requestedRoute])
  // The board's undo history belongs to one story: switching stories starts it afresh.
  useEffect(() => clearHistory(), [projectId])
  useEffect(() => {
    if (!projectId) return
    // Each step on its own: one failing must not keep the others (the chapter lengths) from running.
    void tidyImportedScenes(projectId)
      .catch(() => {})
      .then(() => recountWords(projectId))
      .catch(() => {})
      .then(() => recountChars(projectId))
  }, [projectId])

  const selectProject = useCallback((id: string, view?: 'text' | 'board' | 'book', sceneId?: string) => {
    setProjectId(id)
    setCurrentProjectId(id)
    if (view === 'board') go({ view: phoneDocuments ? 'chapters' : 'board' })
    else go(view === 'book' ? { view } : { view: 'text', sceneId, resume: !view && !sceneId })
  }, [phoneDocuments])
  // Another page can open a story (a new edition, for one) without knowing how stories are switched.
  useEffect(() => {
    const on = (e: Event) => {
      const { id, sceneId } = (e as CustomEvent<{ id: string; sceneId?: string }>).detail
      setProjectId(id)
      setCurrentProjectId(id)
      go({ view: 'text', sceneId, resume: !sceneId })
    }
    window.addEventListener('manuscript:open', on)
    return () => window.removeEventListener('manuscript:open', on)
  }, [])

  useEffect(() => {
    const captureNow = () => setCapture('tools')
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.code === 'KeyJ') {
        e.preventDefault()
        setCapture('tools')
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === 'KeyF') {
        e.preventDefault()
        setSearching('')
      }
    }
    window.addEventListener('manuscript:capture', captureNow)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('manuscript:capture', captureNow)
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  if (projects === undefined || (projects.length > 0 && (!projectId || data === undefined || (data && data.project.id !== projectId)))) {
    return <div className="empty" style={{ paddingTop: '30vh' }}>Открываю…</div>
  }
  if (!projects.length || !data)
    return (
      <>
        <Welcome onCreated={selectProject} sync={sync} />
        <Toaster />
      </>
    )

  const closeCapture = () => {
    setCapture(null)
    returnFocus()
  }

  const bookmark = writingScene(data)
  const showChapters = (phoneDocuments && requestedRoute.view === 'board') ||
    (requestedRoute.view === 'text' && !requestedRoute.sceneId && !bookmark && (requestedRoute.resume || !data.scenes.length))
  const route: Route = showChapters ? { view: 'chapters' } : requestedRoute
  const textScene = route.view === 'text'
    ? (route.sceneId && data.sceneById.has(route.sceneId) ? route.sceneId : undefined) ?? bookmark?.id ?? data.scenes[0]?.id
    : undefined
  const resumePosition = route.view === 'text' && route.resume && data.project.lastWriting?.sceneId === textScene
    ? data.project.lastWriting?.position
    : undefined

  if (route.view === 'library' || route.view === 'settings' || route.view === 'help') {
    return (
      <div className="lib-shell">
        <aside className="lib-side">
          <div className="brand">
            <div className="logo">Manuscript.</div>
            <div className="tagline">тихое место для историй</div>
          </div>
          <nav className="lib-nav">
            {(
              [
                ['library', 'Истории', 'book'],
                ['settings', 'Настройки', 'settings'],
                ['help', 'Справка', 'help'],
              ] as [Route['view'], string, string][]
            ).map(([v, label, ico]) => (
              <button key={v} aria-current={route.view === v ? 'page' : undefined} onClick={() => go({ view: v } as Route)}>
                <Icon name={ico} />
                {label}
              </button>
            ))}
          </nav>
          {route.view !== 'library' && <button className="lib-back" onClick={() => go({ view: 'text', resume: true })}>
            <span aria-hidden="true">←</span>
            <span className="lib-back-title">{data.project.title}</span>
          </button>}
        </aside>
        <main className="lib-main">
          {route.view === 'library' && <LibraryView projects={projects} currentId={data.project.id} onOpen={selectProject} />}
          {route.view === 'settings' && <SettingsView sync={sync} showVersions={route.versions} phoneDocuments={phoneDocuments} />}
          {route.view === 'help' && <HelpView />}
        </main>
        <Toaster />
      </div>
    )
  }

  return (
    <div className={`app app-${route.view}${phoneDocuments ? ' app-phone-documents' : ''} ${reveal || (fresh && route.view === 'text') ? 'reveal' : ''}`}>
      <AppHeader data={data} route={route} sceneId={textScene} safety={safety} phoneDocuments={phoneDocuments} onSearch={() => setSearching('')} />
      <BackupReminder />
      {route.view === 'text' && textScene && (
        <WriteView key={`${textScene}:${route.resume ? 'resume' : 'scene'}`} data={data} sceneId={textScene} resumePosition={resumePosition}
          phoneDocuments={phoneDocuments} onQuickNote={() => setCapture('note')} onSearch={(q) => setSearching(q ?? '')} />
      )}
      {route.view === 'text' && !textScene && (
        <main className="page">
          <div className="empty card">
            <h2>Пока нет ни одной сцены</h2>
            <button className="btn primary" onClick={() => go({ view: 'chapters' })}>
              Открыть главы
            </button>
          </div>
        </main>
      )}
      {route.view !== 'text' && (
        <main className={`page ${route.view === 'board' ? 'wide' : ''}`}>
          {route.view === 'chapters' && <ChaptersView key={data.project.id} data={data} phoneDocuments={phoneDocuments} />}
          {route.view === 'board' && <BoardView data={data} />}
          {route.view === 'characters' && <CharactersView data={data} />}
          {route.view === 'lore' && <LoreView data={data} />}
          {route.view === 'inbox' && (route.organize ? <NotesDesk data={data} /> : <InboxView data={data} />)}
          {route.view === 'book' && <BookView data={data} />}
        </main>
      )}
      {route.view !== 'text' && route.view !== 'chapters' && route.view !== 'inbox' && (
        <button className="fab" title="Быстрая запись: мысль, цитата, маячок (Ctrl/⌘ + J)" aria-label="Быстрая запись" onClick={() => setCapture('note')}>
          <Icon name="bolt" size={22} />
        </button>
      )}
      <FocusDone data={data} />
      {capture === 'note' && <QuickNote projectId={data.project.id} onClose={() => setCapture(null)} />}
      {capture === 'tools' && <QuickCapture data={data} onClose={closeCapture} />}
      {searching !== null && <SearchModal data={data} initial={searching} onClose={() => setSearching(null)} />}
      <Toaster />
    </div>
  )
}

function AppHeader({ data, route, sceneId, safety, phoneDocuments, onSearch }: { data: ProjectData; route: Route; sceneId?: string; safety: DataSafetyStatus; phoneDocuments: boolean; onSearch: () => void }) {
  const [syncDetails, setSyncDetails] = useState(false)
  const scene = sceneId ? data.sceneById.get(sceneId) : undefined
  const chapter = scene && data.chapterById.get(scene.chapterId)
  const chapterTitle = chapter ? (phoneDocuments ? documentChapterName(data, chapter) : chapter.title) : (scene ? 'Пока без главы' : undefined)
  const inbox = data.notes.filter((n) => !n.archived && !n.sceneId && !n.used && !n.chapterIds?.some((id) => data.chapterIndex.has(id)) && !n.characterIds?.length).length
  const openLibrary = async () => {
    if (route.view !== 'text' || !session.flushEditor || await session.flushEditor()) go({ view: 'library' })
  }
  return (
    <>
      <header className="app-header">
        <div className="crumb">
          <button className="logo" title="Все истории" onClick={() => void openLibrary()}>Manuscript.</button>
          <span className="slash">/</span>
          <button className="project-name project-home" aria-label={`Все истории · ${data.project.title}`} onClick={() => void openLibrary()}>
            <span className="project-home-back" aria-hidden="true">‹</span>
            <span className="project-home-mobile">Все истории</span>
            <span className="project-home-title">{data.project.title}</span>
          </button>
          {chapterTitle
            ? <span className="mobile-current-chapter" title={chapterTitle}>{chapterTitle}</span>
            : <span className="project-current-title" title={data.project.title}>{data.project.title}</span>}
          <button className="project-book-settings icon-btn" aria-label="Параметры книги" onClick={() => go({ view: 'book' })}>
            <Icon name="settings" size={16} />
          </button>
          <button
            className="data-safety"
            data-state={safety.state}
            title={safety.title}
            aria-label={`${safety.label}. ${safety.title}`}
            onClick={() => safety.state === 'conflict' ? go({ view: 'settings', versions: true }) : setSyncDetails(true)}
          >
            <Icon name={safety.state === 'local' ? 'device' : 'cloud'} size={17} />
            <span className="data-safety-label">{safety.label}</span>
          </button>
        </div>
        <WorkspaceTabs className="tabs tabs-desktop" route={route} inbox={inbox} onSearch={onSearch} />
      </header>
      <WorkspaceTabs className="tabs tabs-mobile" route={route} inbox={inbox} onSearch={onSearch} phoneDocuments={phoneDocuments} />
      {syncDetails && <Modal label="Синхронизация" className="sync-details stack" onClose={() => setSyncDetails(false)}>
        <h2>{safety.label}</h2>
        <p>{safety.title}</p>
        <div className="row">
          <button className="btn ghost" onClick={() => { setSyncDetails(false); go({ view: 'settings' }) }}>Настройки</button>
          <button className="btn" onClick={() => setSyncDetails(false)}>Готово</button>
        </div>
      </Modal>}
    </>
  )
}

function WorkspaceTabs({ className, route, inbox, onSearch, phoneDocuments }: { className: string; route: Route; inbox: number; onSearch: () => void; phoneDocuments?: boolean }) {
  const tabs = phoneDocuments ? TABS.map((tab) => tab.view === 'board' ? { view: 'chapters' as const, label: 'Главы', ico: 'note' } : tab) : TABS
  const navigate = async (view: Route['view']) => {
    if (route.view === 'text' && view !== 'text' && session.flushEditor && !(await session.flushEditor())) return
    go(view === 'text' ? { view: 'text', resume: true } : { view } as Route)
  }
  return (
    <nav className={className} aria-label="Разделы книги">
        {tabs.map((t) => (
          <button
            key={t.view}
            aria-current={route.view === t.view || (!phoneDocuments && t.view === 'text' && route.view === 'chapters') || (t.view === 'characters' && route.view === 'lore') ? 'page' : undefined}
            onClick={() => void navigate(t.view)}
          >
            <span className="tab-ico">
              <Icon name={t.ico} />
            </span>
            <span className="tab-label">{t.label}</span>
          </button>
        ))}
        <button className="tab-aux hide-on-phone" title={`Поиск по истории${hotkey(' (⌘/Ctrl + Shift + F)')}`} onClick={onSearch}>
          <span className="tab-ico">
            <Icon name="search" />
          </span>
          <span className="tab-label">Поиск</span>
        </button>
        <button className="tab-aux" aria-current={route.view === 'inbox' ? 'page' : undefined} title="Заметки и быстрые мысли" onClick={() => void navigate('inbox')}>
          <span className="tab-ico">
            <Icon name="inbox" />
          </span>
          <span className="tab-label">Заметки</span>
          {inbox > 0 && <span className="badge">{inbox}</span>}
        </button>
    </nav>
  )
}

/** Once a week, a quiet nudge to keep a copy of everything somewhere else. */
function BackupReminder() {
  const [days, setDays] = useState(() => backupDue())
  if (days === null) return null
  return (
    <div className="backup-note">
      <span>
        Копию всех историй не сохраняли {days} дн. Пусть будет файл на всякий случай — в «Файлах», на Яндекс Диске или в почте.
      </span>
      <button
        className="btn sm primary"
        onClick={async () => {
          await downloadBackup()
          setDays(null)
        }}
      >
        Скачать копию
      </button>
      <button
        className="btn sm ghost"
        onClick={() => {
          snoozeBackup()
          setDays(null)
        }}
      >
        Позже
      </button>
    </div>
  )
}

/**
 * «Тихий вид» (as in Calmly Writer): while writing, the header and toolbar stay hidden and come back when
 * the mouse goes to the top of the screen, or on Esc. Only with a mouse; phones keep their bars.
 */
const CALM_HINT_KEY = 'manuscript.calmHint'
function useReveal(active: boolean) {
  const [reveal, setReveal] = useState(false)
  useEffect(() => {
    if (!active || !matchMedia('(pointer: fine)').matches) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const onMove = (e: MouseEvent) => {
      const near = e.clientY < 100 || !!(e.target as HTMLElement | null)?.closest?.('.app-header, .write-top, .write-side')
      clearTimeout(timer)
      if (near) setReveal(true)
      else timer = setTimeout(() => setReveal(false), 700)
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('.modal, .sheet, .typo-pop')) setReveal((r) => !r)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('keydown', onKey)
    // The first time the header hides, say once how to get it back — otherwise it just looks gone.
    let hint: ReturnType<typeof setTimeout> | undefined
    try {
      if (document.documentElement.dataset.calm === 'on' && !localStorage.getItem(CALM_HINT_KEY)) {
        hint = setTimeout(() => {
          toast('Шапка спряталась, чтобы не мешать. Подведи мышь к верху экрана или нажми Esc')
          localStorage.setItem(CALM_HINT_KEY, '1')
        }, 1500)
      }
    } catch {
      /* ignore */
    }
    return () => {
      clearTimeout(hint)
      clearTimeout(timer)
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('keydown', onKey)
    }
  }, [active])
  return active && reveal
}
