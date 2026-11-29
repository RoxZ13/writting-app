import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { recordWords } from '../lib/pace'
import { BubbleMenu } from '@tiptap/react/menus'
import StarterKit from '@tiptap/starter-kit'
import { Focus, Placeholder } from '@tiptap/extensions'
import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useRef, useState } from 'react'
import { db, type Note, type Project, type Scene, type SceneText } from '../db/db'
import { atomic, patch, save, snapshotScene } from '../db/repo'
import { docCharCount, docParagraphs, docWordCount } from '../lib/text'
import { makeExcerpt } from '../lib/importer'
import { session } from '../lib/session'
import { MarkerMark } from './MarkerMark'
import { EditHints } from './EditHints'
import { Typography } from './Typography'
import { FindHighlight } from './FindHighlight'
import { CommentMark } from './CommentMark'
import { StashUndo } from './StashUndo'
import { InlineNote } from './InlineNote'
import { toast } from '../lib/ui'
import { findInEditor } from '../lib/search'
import { createSaver } from '../lib/saver'
import { applyPendingRestore } from '../lib/stash'
import { TextFormat } from './TextFormat'

export type InsertChapterNote = (note: Note) => Promise<boolean>

export interface SelectionAction {
  kind: 'setup' | 'payoff' | 'comment' | 'reference'
  from: number
  to: number
  text: string
}

/**
 * The writing surface. Saves locally ~0.8s after typing stops (and immediately when the tab
 * is hidden), so nothing is lost offline or when the app is swiped away.
 */
export function SceneEditor({
  scene,
  initial,
  resumePosition,
  onReady,
  onWords,
  onSaved,
  onSelectionAction,
  onMarkerClick,
  onCommentClick,
  onTextTap,
  showSelectionFormat,
}: {
  scene: Scene
  initial: SceneText
  resumePosition?: number
  onReady: (editor: Editor, saveNow: () => Promise<boolean>, insertNote: InsertChapterNote) => void
  onTextTap?: () => void
  showSelectionFormat: boolean
  onWords: (n: number, chars: number) => void
  /** False while there are unsaved changes, true once they are on the device. */
  onSaved?: (saved: boolean) => void
  onSelectionAction: (a: SelectionAction) => void
  onMarkerClick: (markerId: string) => void
  onCommentClick?: (noteId: string) => void
}) {
  const lastSavedAt = useRef(initial.updatedAt)
  const pendingNote = useRef<string | undefined>(undefined)
  /** Always the newest props, so the saver (created once) never works with stale callbacks. */
  const live = useRef({ scene, initial, onWords, onSaved })
  useEffect(() => {
    live.current = { scene, initial, onWords, onSaved }
  })
  const errorShown = useRef(false)
  const touchStart = useRef<{ x: number; y: number } | null>(null)

  const [saver] = useState(() =>
    createSaver<{ state: Editor['state']; editedAt: number; noteId?: string }>({
      delay: 800,
      retryDelay: 3000,
      write: async ({ state, editedAt, noteId }) => {
        const { scene, initial, onWords } = live.current
        const content = state.doc.toJSON()
        const wordCount = docWordCount(content)
        const charCount = docCharCount(content)
        // Another device's (or tab's) text arrived while this one was being typed: keep it in versions before writing over it.
        // Check and write in one transaction, so no other write can slip in between them.
        const saved = await atomic(['projects', 'texts', 'snapshots', 'notes'], async () => {
          const stored = await db.texts.get(scene.id)
          if (stored && stored.updatedAt > lastSavedAt.current && JSON.stringify(stored.content) !== JSON.stringify(content)) {
            await snapshotScene(stored, 'Версия с другого устройства (конфликт синхронизации)')
          }
          const savedText = await save<SceneText>('texts', { ...initial, content, wordCount })
          const project = await db.projects.get(scene.projectId)
          if (project && !project.deleted && (!project.lastWriting || project.lastWriting.editedAt <= editedAt)) {
            await patch<Project>('projects', scene.projectId, {
              lastSceneId: scene.id,
              lastWriting: { sceneId: scene.id, position: state.selection.head, editedAt },
            })
          }
          if (noteId) {
            const note = await db.notes.get(noteId)
            if (note && !note.deleted && !note.used) await patch<Note>('notes', noteId, { used: true })
          }
          return savedText
        })
        if (noteId && pendingNote.current === noteId) pendingNote.current = undefined
        lastSavedAt.current = saved.updatedAt
        onWords(wordCount, charCount)
        const current = await db.scenes.get(scene.id)
        const paras = docParagraphs(content).map((p) => p.trim()).filter(Boolean)
        const excerpt = makeExcerpt(current?.epigraph && paras[0] === current.epigraph ? paras.slice(1) : paras)
        if (
          current &&
          (current.wordCount !== wordCount || current.charCount !== charCount || current.lastPos !== state.selection.from || current.excerpt !== excerpt)
        ) {
          await patch<Scene>('scenes', scene.id, { wordCount, charCount, lastPos: state.selection.from, excerpt })
        }
        // Counted only once everything is written, so a retry does not count the words twice.
        if (current) recordWords(current.projectId, wordCount - current.wordCount)
      },
      onState: (s) => {
        live.current.onSaved?.(s === 'saved')
        if (s === 'error') {
          if (!errorShown.current) toast('Не получилось сохранить текст. Пробую ещё раз…')
          errorShown.current = true
        } else if (s === 'saved') errorShown.current = false
      },
    }),
  )

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ heading: false, codeBlock: false, code: false, horizontalRule: false }),
      Placeholder.configure({ placeholder: 'Любая фраза. Можно из середины.' }),
      Focus.configure({ className: 'has-focus', mode: 'deepest' }),
      MarkerMark,
      EditHints,
      CommentMark,
      StashUndo,
      Typography,
      FindHighlight,
      InlineNote.configure({
        onNote: (id, text) => {
          const now = Date.now()
          void save<Note>('notes', { id, text, kind: 'note', projectId: scene.projectId, sceneId: scene.id, archived: false, createdAt: now, updatedAt: now })
          toast('Ушло на поля')
        },
      }),
    ],
    // Only our own typing shortcuts and **bold** / *italic*: a dash or «>» at the start of a line stays text,
    // it never turns into a list or a quote block (dialogue starts with a dash).
    enableInputRules: ['bold', 'italic', 'strike', 'mnTypography'],
    content: initial.content as object,
    editorProps: {
      // Spelling underlines follow the setting: while writing they only distract.
      attributes: () => ({ spellcheck: spellOn() ? 'true' : 'false', lang: 'ru', 'aria-label': 'Текст сцены' }),
      handleClickOn: (_view, _pos, _node, _nodePos, event) => {
        const tap = touchStart.current
        if (tap && Math.hypot(tap.x - event.clientX, tap.y - event.clientY) < 12 && onTextTap) {
          touchStart.current = null
          onTextTap()
          return false
        }
        const target = event.target as HTMLElement
        const note = target.closest('[data-comment]')
        if (note) {
          onCommentClick?.(note.getAttribute('data-comment')!)
          return false
        }
        const el = target.closest('[data-marker]')
        if (el) onMarkerClick(el.getAttribute('data-marker')!)
        return false
      },
    },
    onSelectionUpdate: ({ editor }) => keepLineCentered(editor),
    onUpdate: ({ editor }) => {
      keepLineCentered(editor)
      const edit = { state: editor.state, editedAt: Date.now() }
      saver.change(() => ({ ...edit, noteId: pendingNote.current }))
    },
  })

  // Restore the cursor where the author left it.
  useEffect(() => {
    if (!editor) return
    session.editor = editor
    session.flushEditor = saver.flush
    onReady(editor, saver.flush, async (note) => {
      if (pendingNote.current || editor.isDestroyed || !note.text.trim()) return false
      const { head } = editor.state.selection
      const content = note.text.split(/\r?\n/).flatMap((line, i) => [
        ...(i ? [{ type: 'hardBreak' }] : []),
        ...(line ? [{ type: 'text', text: line }] : []),
      ])
      pendingNote.current = note.id
      if (!editor.commands.insertContentAt(head, content)) {
        pendingNote.current = undefined
        return false
      }
      return saver.flush()
    })
    const pos = Math.min(resumePosition ?? scene.lastPos ?? editor.state.doc.content.size, editor.state.doc.content.size - 1)
    editor.commands.setTextSelection(Math.max(1, pos))
    requestAnimationFrame(() => {
      // The scene may already be closed (a quick jump to the next one).
      if (editor.isDestroyed) return
      void applyPendingRestore(editor, scene.id)
      if (session.find) {
        const q = session.find
        session.find = undefined
        if (findInEditor(editor, q)) return
      }
      if (matchMedia('(pointer: fine)').matches) editor.commands.focus(undefined, { scrollIntoView: true })
      else editor.commands.scrollIntoView()
    })
    const onHidden = () => document.visibilityState === 'hidden' && void saver.flush()
    const onPageHide = () => void saver.flush()
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', onPageHide)
    return () => {
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', onPageHide)
      if (saver.isDirty()) {
        void saver.flush()
        saver.dispose()
      }
      if (session.editor === editor) {
        session.editor = null
        session.flushEditor = undefined
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  // Closing the tab inside the quiet window, or while a write is failing, asks first.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!saver.isDirty()) return
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [saver])

  // If another device changed this scene and nothing is being typed here, show the new text.
  const remote = useLiveQuery(() => db.texts.get(scene.id), [scene.id])
  useEffect(() => {
    if (!editor || !remote || saver.isDirty()) return
    if (remote.updatedAt > lastSavedAt.current) {
      lastSavedAt.current = remote.updatedAt
      const { from } = editor.state.selection
      editor.commands.setContent(remote.content as object, { emitUpdate: false })
      editor.commands.setTextSelection(Math.min(from, editor.state.doc.content.size - 1))
      onWords(remote.wordCount, docCharCount(remote.content))
    }
  }, [remote, editor, onWords, saver])

  if (!editor) return null

  const act = (kind: SelectionAction['kind']) => {
    const { from, to } = editor.state.selection
    onSelectionAction({ kind, from, to, text: editor.state.doc.textBetween(from, to, ' ') })
  }

  return (
    <>
      <BubbleMenu
        editor={editor}
        shouldShow={({ state }) => !state.selection.empty}
        options={{ placement: onTextTap ? 'bottom' : 'top', offset: 8, flip: true, shift: { padding: 8 } }}
      >
        <div className="bubble">
          {showSelectionFormat && <TextFormat editor={editor} />}
          <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => act('reference')}>Добавить…</button>
        </div>
      </BubbleMenu>
      <EditorContent editor={editor} className="scene-text-entry" onPointerDown={(event) => {
        touchStart.current = event.pointerType === 'touch' ? { x: event.clientX, y: event.clientY } : null
      }} onPointerMove={(event) => {
        const tap = touchStart.current
        if (tap && Math.hypot(tap.x - event.clientX, tap.y - event.clientY) >= 12) touchStart.current = null
      }} onPointerCancel={() => { touchStart.current = null }} />
    </>
  )
}

/** Typewriter mode: keep the line being written a little above the middle of the screen. */
function keepLineCentered(editor: Editor) {
  if (document.documentElement.dataset.typewriter !== 'on' || !editor.view.hasFocus()) return
  const { top } = editor.view.coordsAtPos(editor.state.selection.head)
  const delta = top - window.innerHeight * 0.42
  if (Math.abs(delta) > 6) window.scrollBy({ top: delta })
}

function spellOn() {
  const { spell = 'edit', writemode } = document.documentElement.dataset
  return spell === 'always' || (spell === 'edit' && writemode === 'edit')
}
