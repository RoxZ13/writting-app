import Dexie, { type Table } from 'dexie'
import type { PlatformId, PlatformUnit } from '../lib/platforms'

/** Every synced record carries these fields. `syncRev` is the conflict-ordering clock; `updatedAt` is only display time. */
export interface Base {
  id: string
  updatedAt: number
  syncRev?: string
  /** Per-record vector clock: distinguishes a later edit from two truly concurrent edits. */
  syncVersion?: Record<string, number>
  deleted?: boolean
}

export type StoryStage = 'idea' | 'writing' | 'editing' | 'publishing' | 'done'

export interface Project extends Base {
  title: string
  createdAt: number
  /** Editions of one work share the original project's id here. */
  workId?: string
  editionNumber?: number
  previousEditionId?: string
  /** Legacy scene bookmark, also maintained when text is edited. */
  lastSceneId?: string
  /** Updated with a manuscript edit, independently of navigation. */
  lastWriting?: { sceneId: string; position: number; editedAt: number }
  /** About the book: the header of an imported file (fandom, pairing, summary…) or the author's own words. */
  description?: string
  /** "Note to future self", written when finishing a session. */
  nextStep?: string
  /** Cover colour in the library. */
  color?: string
  /** Free text: «Фэнтези», «Гет, макси». */
  genre?: string
  stage?: StoryStage
  /** Target date, YYYY-MM-DD. */
  deadline?: string
  /** The essence of the story, kept in sight while planning: what it is about, how it ends, what drives it. */
  premise?: string
  ending?: string
  drive?: string
  /** Words written per day, local date YYYY-MM-DD → words added (deletions are not subtracted). */
  progress?: Record<string, number>
  /** A gentle daily target in words. */
  dailyGoal?: number
  /** Planned length of the whole book, in words. */
  targetWords?: number
  /** Fixed planned length of the whole book, in characters with spaces. It never grows when chapters are added. */
  targetChars?: number
  /** Show the manuscript's character counter. Older projects inherit it from their goals. */
  showVolume?: boolean
  /** How many chapters the book will have — a landmark besides the deadline. 0 = «не знаю» (shown as «?»). */
  targetChapters?: number
  /** The «lock the written chapters?» question after an import was asked, whatever the answer. */
  lockAsked?: boolean
  /** How long a chapter should be, in characters with spaces: the site's rule or the author's own. */
  chapterMin?: number
  chapterMax?: number
  /** Characters on one page; a standard page is 1800. */
  pageChars?: number
  /** How the author thinks of length: in pages, characters or words. The norm itself stays in characters. */
  lengthUnit?: 'pages' | 'chars' | 'words'
  /** The scene's share of the chapter norm, as a ring on the word counter. Off unless the author turns it on. */
  sceneBudget?: boolean
  /** Where the book goes up. Undefined means the author did not enable publishing tools. */
  platform?: PlatformId
  /** Custom publishing profile used when platform === 'other'. */
  platformName?: string
  platformUnit?: PlatformUnit
  platformMax?: number
  platformUrl?: string
  /** A new chapter every N days. */
  publishEvery?: number
  /** The work's page on that site (the name stayed from when only Ficbook was known); for Ficbook, taken from the imported header when empty. */
  ficbookUrl?: string
}

export interface Chapter extends Base {
  projectId: string
  title: string
  order: number
  /** What this chapter is for, in one or two sentences. */
  goal: string
  /** Target date, YYYY-MM-DD. */
  deadline?: string
  /** "Пока без места": scenes jotted down before they have a chapter. Not part of the book's reading order. */
  pool?: boolean
  /** Date the chapter went up on Ficbook, YYYY-MM-DD. */
  publishedAt?: string
  /** Explicit chapter-wide drafting milestone. Older chapters use their scene statuses. */
  draftComplete?: boolean
  /** Fixed in place: its scenes are not moved, added or removed by accident. The text stays editable. */
  locked?: boolean
  /** Optional range for this chapter. When absent, the project's common chapter range is used. */
  targetMin?: number
  targetMax?: number
}

export type SceneStatus = 'idea' | 'draft' | 'written' | 'logic' | 'style' | 'done'

export interface Beat {
  id: string
  text: string
  done: boolean
}

export interface Scene extends Base {
  projectId: string
  chapterId: string
  title: string
  order: number
  status: SceneStatus
  /** Why the scene exists. */
  goal: string
  /** "What must happen here" — the checklist that keeps the author on course. */
  beats: Beat[]
  /** Mirrored from the scene's text record, refreshed while writing. */
  wordCount: number
  /** Characters with spaces, refreshed with the word count: chapter length the way sites measure it. */
  charCount?: number
  /** Cursor position when the author last left the scene (per record, good enough across devices). */
  lastPos?: number
  /** The opening of the text, refreshed while writing — shown on cards when the scene has no title. */
  excerpt?: string
  /** A song or quote line that opens the scene. */
  epigraph?: string
  /** Story lines (ветки) this scene belongs to. */
  lineIds?: string[]
  /** Characters present in the scene. */
  characterIds?: string[]
  /** A key scene, marked by hand: one of the vivid scenes the story is built around. */
  node?: boolean
  /** Happens at the same time as the previous scene of the chapter: on «Линия истории» they share one moment. */
  together?: boolean
  /** A position in story time, independent of reading order. Scenes can share a moment ID. */
  eventMoment?: { id: string; order: number; label?: string }
  /** Explicit dependencies in the manuscript's reading order. */
  orderRules?: { sceneId: string; position: 'before' | 'after' }[]
  /** Emotional intensity, 1–5. Old field: the board now asks only for `tempo`. */
  heat?: number
  /** Pace, only when it stands out: a quiet scene or a tense one. No mark — an ordinary scene. */
  tempo?: 'calm' | 'tense'
  /** While rewriting: the snapshot holding the text as it was before, shown next to the new draft. */
  rewriteFrom?: string
}

/** A story line (ветка): the main plot or a character's micro-line running in parallel. */
export interface Line extends Base {
  projectId: string
  name: string
  color: string
  order: number
}

export interface Character extends Base {
  projectId: string
  name: string
  color: string
  /** Narrative weight, chosen by the author so a long cast keeps a visible hierarchy. */
  role?: 'main' | 'supporting' | 'episodic'
  /** Free-form notes: who they are, what they want, what they hide. */
  about: string
  appearance?: string
  portrait?: string
  order: number
  /** Other names the text uses: «Реддл, Лорд». Found in the text like the main name. */
  aliases?: string
  /** Scenes where a found name turned out to be someone else («не то»). */
  ignoreSceneIds?: string[]
}

/**
 * A marker (маячок): something planted in one place that must pay off in another.
 * State is derived: no payoff planned → "hanging", payoff planned → "waiting", resolved → "closed".
 */
export interface Marker extends Base {
  projectId: string
  title: string
  note: string
  setupSceneId?: string
  payoffSceneId?: string
  /** Planned at chapter level on the board, before the exact scene is known. */
  setupChapterId?: string
  payoffChapterId?: string
  /** «Эхо»: scenes where it is mentioned again between planting and payoff, so the reader does not forget it. */
  echoSceneIds?: string[]
  resolved: boolean
  createdAt: number
}

export type NoteKind = 'idea' | 'question' | 'note' | 'quote' | 'dialogue' | 'lore'

/** A quick capture. Lives in the inbox until the author attaches or archives it. */
export interface Note extends Base {
  projectId?: string
  sceneId?: string
  text: string
  kind: NoteKind
  archived: boolean
  createdAt: number
  /** For quotes and dialogues: whose words these are. */
  characterIds?: string[]
  /** A quote or dialogue that has already made it into the text. */
  used?: boolean
  /** Матчасть (kind 'lore'): the entry's name — a place, a spell, an event — and its topic. */
  title?: string
  topic?: string
  /** Матчасть pinned to places in the book; heroes go in characterIds. */
  sceneIds?: string[]
  chapterIds?: string[]
  /** Матчасть: other names for the same thing. */
  aliases?: string
  /** «Убрать в запас»: the piece taken out of the scene's text, as TipTap JSON, so it can go back with its italics. */
  content?: unknown
  /** Scenes where a match turned out to be something else («не то»). */
  ignoreSceneIds?: string[]
}

/** A scene's text, stored apart from its card so plan edits and writing never collide. id = scene id. */
export interface SceneText extends Base {
  projectId: string
  /** TipTap JSON document. */
  content: unknown
  wordCount: number
}

/** A saved copy of a scene's text: manual versions and sync-conflict copies. */
export interface Snapshot extends Base {
  sceneId: string
  projectId: string
  content: unknown
  wordCount: number
  reason: string
  createdAt: number
  syncReviewed?: boolean
}

/** A losing side of a concurrent non-text edit. Kept in backups even before a recovery UI is added. */
export interface SyncConflict extends Base {
  table: string
  recordId: string
  projectId?: string
  losing: Base
  winning: Base
  reason: string
  createdAt: number
}

export const SYNCED_TABLES = ['projects', 'chapters', 'scenes', 'texts', 'markers', 'notes', 'snapshots', 'lines', 'characters', 'conflicts'] as const
export type SyncedTable = (typeof SYNCED_TABLES)[number]

export interface OutboxEntry {
  key: string // `${table}:${id}`
  table: SyncedTable
  id: string
}

export interface Meta {
  key: string
  value: unknown
}

export class ManuscriptDB extends Dexie {
  projects!: Table<Project, string>
  chapters!: Table<Chapter, string>
  scenes!: Table<Scene, string>
  texts!: Table<SceneText, string>
  markers!: Table<Marker, string>
  notes!: Table<Note, string>
  snapshots!: Table<Snapshot, string>
  lines!: Table<Line, string>
  characters!: Table<Character, string>
  conflicts!: Table<SyncConflict, string>
  outbox!: Table<OutboxEntry, string>
  meta!: Table<Meta, string>

  // The test version on /preview/ keeps its own database: it must never touch the real books.
  constructor(name = (import.meta.env.VITE_DB_NAME as string | undefined) || 'manuscript') {
    super(name)
    this.version(1).stores({
      projects: 'id, updatedAt',
      chapters: 'id, projectId, updatedAt',
      scenes: 'id, projectId, chapterId, updatedAt',
      texts: 'id, projectId, updatedAt',
      markers: 'id, projectId, setupSceneId, payoffSceneId, updatedAt',
      notes: 'id, projectId, sceneId, updatedAt',
      snapshots: 'id, sceneId, updatedAt',
      outbox: 'key',
      meta: 'key',
    })
    this.version(2).stores({
      lines: 'id, projectId, updatedAt',
      characters: 'id, projectId, updatedAt',
    })
    this.version(3).stores({
      conflicts: 'id, table, recordId, projectId, updatedAt',
    })
  }
}

export let db = new ManuscriptDB()

/** Tests swap in a fresh database. */
export function useDatabase(next: ManuscriptDB) {
  db = next
}

export const uid = () =>
  (crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`)
