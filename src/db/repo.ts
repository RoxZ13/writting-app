import {
  db,
  uid,
  type Base,
  type Chapter,
  type Marker,
  type Note,
  type NoteKind,
  type Project,
  type Scene,
  type SceneText,
  type Snapshot,
  type Line,
  type Character,
  type SyncedTable,
} from './db'
import { docParagraphs, docCharCount, docWordCount, emptyDoc } from '../lib/text'
import { isEpigraph, makeExcerpt } from '../lib/importer'
import { nextRevision } from '../lib/revision'
import { betweenMoments, chronologyOf, eventMomentOf, type EventPlacement } from '../lib/chronology'
import { createsOrderCycle, hasScenePlan, introducedOrderConflict, type SceneOrderConflict, type SceneOrderRule } from '../lib/scene-order'

/**
 * Observer of writes, installed by lib/undo.ts only while a board action runs. It gets the row as it was
 * before (undefined when the row did not exist) and as it is after the write.
 */
export type WriteRecorder = (table: SyncedTable, before: Base | undefined, after: Base) => void
let recorder: WriteRecorder | null = null
export function setWriteRecorder(fn: WriteRecorder | null) {
  recorder = fn
}

/** Write a record locally and queue it for sync. All app writes go through here. */
async function write<T extends Base>(
  table: SyncedTable,
  id: string,
  compose: (current: T | undefined) => T | undefined,
): Promise<T | undefined> {
  // Captured now: a write that starts inside an action belongs to that action, even if it ends later.
  const rec = recorder
  let before: Base | undefined
  let next: T | undefined
  await db.transaction('rw', db.table(table), db.outbox, db.meta, async () => {
    const current = (await db.table(table).get(id)) as T | undefined
    const candidate = compose(current)
    if (!candidate) return
    if (rec) before = current
    next = {
      ...candidate,
      updatedAt: Date.now(),
      ...(await nextRevision(current ?? candidate)),
    }
    await db.table(table).put(next)
    await db.outbox.put({ key: `${table}:${id}`, table, id })
  })
  if (!next) return
  rec?.(table, before, next)
  notifyChange()
  return next
}

/** Replace a whole record. Prefer patch() when only some fields changed. */
export async function save<T extends Base>(table: SyncedTable, record: T): Promise<T> {
  return (await write<T>(table, record.id, () => record))!
}

/** Merge fields into the freshest stored record in the same transaction as the write. */
export async function patch<T extends Base>(table: SyncedTable, id: string, changes: Partial<T>) {
  return write<T>(table, id, (current) => current && { ...current, ...changes })
}

export async function remove(table: SyncedTable, id: string) {
  return patch(table, id, { deleted: true })
}

type Listener = () => void
const listeners = new Set<Listener>()
export function onLocalChange(fn: Listener) {
  listeners.add(fn)
  return () => listeners.delete(fn)
}
export function notifyChange() {
  listeners.forEach((fn) => fn())
}

export const alive = <T extends Base>(rows: T[]) => rows.filter((r) => !r.deleted)

/**
 * Hard-remove a project that never finished being created. This is deliberately
 * different from the user's recoverable «Удалить»: failed imports/editions must
 * not leave half a book, orphaned texts or sync jobs behind.
 */
export async function discardIncompleteProject(projectId: string): Promise<void> {
  const rows: { table: SyncedTable; ids: string[] }[] = [
    { table: 'chapters', ids: (await db.chapters.where('projectId').equals(projectId).primaryKeys()) as string[] },
    { table: 'scenes', ids: (await db.scenes.where('projectId').equals(projectId).primaryKeys()) as string[] },
    { table: 'texts', ids: (await db.texts.where('projectId').equals(projectId).primaryKeys()) as string[] },
    { table: 'markers', ids: (await db.markers.where('projectId').equals(projectId).primaryKeys()) as string[] },
    { table: 'notes', ids: (await db.notes.where('projectId').equals(projectId).primaryKeys()) as string[] },
    { table: 'lines', ids: (await db.lines.where('projectId').equals(projectId).primaryKeys()) as string[] },
    { table: 'characters', ids: (await db.characters.where('projectId').equals(projectId).primaryKeys()) as string[] },
    { table: 'conflicts', ids: (await db.conflicts.where('projectId').equals(projectId).primaryKeys()) as string[] },
    // projectId is not an index on snapshots in old databases.
    { table: 'snapshots', ids: (await db.snapshots.toArray()).filter((row) => row.projectId === projectId).map((row) => row.id) },
  ]
  for (const { table, ids } of rows) {
    if (ids.length) await db.table(table).bulkDelete(ids)
    await db.outbox.bulkDelete(ids.map((id) => `${table}:${id}`))
  }
  await db.projects.delete(projectId)
  await db.outbox.delete(`projects:${projectId}`)
  notifyChange()
}

/** Keep multi-record domain operations all-or-nothing, including their outbox and revision writes. */
export function atomic<T>(tables: SyncedTable[], action: () => Promise<T>): Promise<T> {
  return db.transaction('rw', [...tables.map((table) => db.table(table)), db.outbox, db.meta], action)
}

// ---------- projects ----------

export async function createProject(title: string): Promise<Project> {
  return atomic(['projects', 'chapters', 'scenes', 'texts'], async () => {
    const now = Date.now()
    const project = await save<Project>('projects', { id: uid(), title, createdAt: now, updatedAt: now })
    const chapter = await createChapter(project.id, 'Глава 1')
    const scene = await createScene(project.id, chapter.id, 'Первая сцена')
    await patch<Project>('projects', project.id, { lastSceneId: scene.id })
    return project
  })
}

// ---------- chapters ----------

export async function createChapter(projectId: string, title: string, order?: number): Promise<Chapter> {
  if (order === undefined) {
    const existing = alive(await db.chapters.where('projectId').equals(projectId).toArray())
    order = existing.length ? Math.max(...existing.map((c) => c.order)) + 1 : 0
  }
  return save<Chapter>('chapters', { id: uid(), projectId, title, order, goal: '', updatedAt: 0 })
}

/** The "Пока без места" chapter of a project, created on first use. */
export async function ensurePool(projectId: string): Promise<Chapter> {
  const existing = alive(await db.chapters.where('projectId').equals(projectId).toArray()).find((c) => c.pool)
  if (existing) return existing
  return save<Chapter>('chapters', { id: uid(), projectId, title: 'Пока без места', order: -1, goal: '', pool: true, updatedAt: 0 })
}

export async function deleteChapter(id: string) {
  return atomic(['chapters', 'scenes', 'texts'], async () => {
    const scenes = await db.scenes.where('chapterId').equals(id).toArray()
    for (const s of scenes) {
      await remove('scenes', s.id)
      await remove('texts', s.id)
    }
    await remove('chapters', id)
  })
}

// ---------- scenes ----------

export async function createScene(
  projectId: string,
  chapterId: string,
  title: string,
  extra: Partial<Scene> = {},
  content: unknown = emptyDoc(),
  wordCount = 0,
): Promise<Scene> {
  return atomic(['scenes', 'texts'], async () => {
    const siblings = alive(await db.scenes.where('chapterId').equals(chapterId).toArray())
    const order = siblings.length ? Math.max(...siblings.map((s) => s.order)) + 1 : 0
    const scene = await save<Scene>('scenes', {
      id: uid(),
      projectId,
      chapterId,
      title,
      order,
      status: 'idea',
      goal: '',
      beats: [],
      wordCount,
      charCount: docCharCount(content),
      updatedAt: 0,
      ...extra,
    })
    await save<SceneText>('texts', { id: scene.id, projectId, content, wordCount, updatedAt: 0 })
    return scene
  })
}

/** Inserting before a shared moment would separate it from the preceding scene. */
export function canInsertSceneTransition(from: Scene, to: Scene, chapter: Chapter | undefined): boolean {
  return !!chapter && !chapter.deleted && !chapter.pool && !chapter.locked
    && from.chapterId === chapter.id && to.chapterId === chapter.id && from.order < to.order && !to.together
}

class SceneTransitionError extends Error {
  override name = 'SceneTransitionError'
}

export async function createSceneTransition(projectId: string, fromId: string, toId: string, description: string, insert: boolean) {
  const text = description.trim()
  return atomic(['projects', 'chapters', 'scenes', 'texts'], async () => {
    const [project, from, to] = await Promise.all([db.projects.get(projectId), db.scenes.get(fromId), db.scenes.get(toId)])
    if (!project || project.deleted || !from || from.deleted || !to || to.deleted || fromId === toId
      || from.projectId !== projectId || to.projectId !== projectId || !text) {
      throw new SceneTransitionError('Одна из сцен изменилась или исчезла. Открой переход заново.')
    }
    const chapter = insert ? await db.chapters.get(to.chapterId) : await ensurePool(projectId)
    if (!chapter || (insert && !canInsertSceneTransition(from, to, chapter))) {
      throw new SceneTransitionError('Здесь больше нельзя вставить сцену. Сними отметку «Поставить перед второй сценой» или открой переход заново.')
    }
    const firstLine = text.split('\n', 1)[0].trim()
    const letters = Array.from(firstLine)
    const title = letters.length > 80 ? letters.slice(0, 79).join('') + '…' : firstLine
    const context = `Между «${from.title.trim() || 'без названия'}» и «${to.title.trim() || 'без названия'}».`
    const goal = [text === title ? '' : text, insert ? '' : context].filter(Boolean).join('\n\n')
    const lineIds = (from.lineIds ?? []).filter((id) => to.lineIds?.includes(id))
    const transition = await createScene(projectId, chapter.id, title, { goal, lineIds })
    if (insert) {
      const ids = alive(await db.scenes.where('chapterId').equals(chapter.id).toArray())
        .filter((scene) => scene.id !== transition.id)
        .sort((a, b) => a.order - b.order)
        .map((scene) => scene.id)
      ids.splice(ids.indexOf(to.id), 0, transition.id)
      await reorderScenes(chapter.id, ids)
    }
    return transition
  })
}

/** Change story time without moving a scene in the manuscript. */
export async function placeSceneEvent(sceneId: string, placement: EventPlacement): Promise<'changed' | 'unchanged' | 'unavailable'> {
  return atomic(['scenes'], async () => {
    const scene = await db.scenes.get(sceneId)
    if (!scene || scene.deleted) return 'unavailable'
    if (placement.position === 'unset') {
      if (scene.eventMoment === undefined) return 'unchanged'
      await patch<Scene>('scenes', scene.id, { eventMoment: undefined })
      return 'changed'
    }

    const siblings = alive(await db.scenes.where('projectId').equals(scene.projectId).toArray())
    const { moments } = chronologyOf(siblings.filter((item) => item.id !== scene.id))
    let at = 0
    if ('anchorId' in placement) {
      const index = moments.findIndex((moment) => moment.scenes.some((item) => item.id === placement.anchorId))
      if (index < 0) return 'unavailable'
      if (placement.position === 'together') {
        const { id, order, label } = moments[index]
        if (id === eventMomentOf(scene)?.id) return 'unchanged'
        await patch<Scene>('scenes', scene.id, { eventMoment: { id, order, label } })
        return 'changed'
      }
      at = index + (placement.position === 'after' ? 1 : 0)
    }
    const current = eventMomentOf(scene)
    const ownMoment = current && !moments.some((moment) => moment.id === current.id) ? current : undefined
    const before = moments[at - 1]?.order
    const after = moments[at]?.order
    if (ownMoment && (before === undefined || before < ownMoment.order) && (after === undefined || ownMoment.order < after)) {
      return 'unchanged'
    }
    const id = ownMoment?.id ?? uid()
    const label = ownMoment?.label
    const rank = betweenMoments(before, after)
    if (rank !== undefined) {
      await patch<Scene>('scenes', scene.id, { eventMoment: { id, order: rank, label } })
    } else {
      // Extreme ranks or repeated insertions in one gap can exhaust floating-point precision.
      moments.splice(at, 0, { id, order: 0, label, scenes: [scene] })
      for (const [index, moment] of moments.entries()) {
        for (const item of moment.scenes) {
          if (item.eventMoment?.id !== moment.id || item.eventMoment?.order !== index) {
            await patch<Scene>('scenes', item.id, { eventMoment: { id: moment.id, order: index, label: moment.label } })
          }
        }
      }
    }
    return 'changed'
  })
}

/** A title belongs to a moment, including all the simultaneous scenes in it. */
export async function renameSceneMoment(sceneId: string, momentId: string, name: string) {
  return atomic(['scenes'], async () => {
    const scene = await db.scenes.get(sceneId)
    if (!scene || scene.deleted || eventMomentOf(scene)?.id !== momentId) return false
    const label = name.trim() || undefined
    const scenes = alive(await db.scenes.where('projectId').equals(scene.projectId).toArray())
    for (const item of scenes) {
      const moment = eventMomentOf(item)
      if (moment?.id === momentId && moment.label !== label) {
        await patch<Scene>('scenes', item.id, { eventMoment: { ...moment, label } })
      }
    }
    return true
  })
}

/** Remove a scene as one domain action: its text disappears, and no live record keeps pointing at it. */
export async function deleteScene(sceneId: string) {
  return atomic(['projects', 'scenes', 'texts', 'markers', 'notes'], async () => {
    const scene = await db.scenes.get(sceneId)
    if (!scene || scene.deleted) return false

    const remaining = alive(await db.scenes.where('projectId').equals(scene.projectId).toArray())
      .filter((item) => item.id !== sceneId)
      .sort((a, b) => a.order - b.order)
    const project = await db.projects.get(scene.projectId)
    if (project?.lastSceneId === sceneId) {
      await patch<Project>('projects', project.id, { lastSceneId: remaining[0]?.id })
    }

    for (const marker of alive(await db.markers.where('projectId').equals(scene.projectId).toArray())) {
      const changes: Partial<Marker> = {}
      if (marker.setupSceneId === sceneId) changes.setupSceneId = undefined
      if (marker.payoffSceneId === sceneId) changes.payoffSceneId = undefined
      if (marker.echoSceneIds?.includes(sceneId)) changes.echoSceneIds = marker.echoSceneIds.filter((id) => id !== sceneId)
      if (Object.keys(changes).length) await patch<Marker>('markers', marker.id, changes)
    }

    for (const note of alive(await db.notes.where('projectId').equals(scene.projectId).toArray())) {
      const changes: Partial<Note> = {}
      if (note.sceneId === sceneId) changes.sceneId = undefined
      if (note.sceneIds?.includes(sceneId)) changes.sceneIds = note.sceneIds.filter((id) => id !== sceneId)
      if (note.ignoreSceneIds?.includes(sceneId)) changes.ignoreSceneIds = note.ignoreSceneIds.filter((id) => id !== sceneId)
      if (Object.keys(changes).length) await patch<Note>('notes', note.id, changes)
    }

    await remove('scenes', sceneId)
    await remove('texts', sceneId)
    return true
  })
}

/** Make an independent copy next to the source, including its text but not its sync identity or markers. */
export async function duplicateScene(sceneId: string): Promise<Scene | undefined> {
  const scene = await db.scenes.get(sceneId)
  if (!scene || scene.deleted) return
  const text = await db.texts.get(sceneId)
  const siblings = alive(await db.scenes.where('chapterId').equals(scene.chapterId).toArray()).sort((a, b) => a.order - b.order)
  const copy = await createScene(
    scene.projectId,
    scene.chapterId,
    scene.title.trim() ? `${scene.title} — копия` : '',
    {
      status: scene.status,
      goal: scene.goal,
      beats: scene.beats.map((beat) => ({ ...beat, id: uid() })),
      excerpt: scene.excerpt,
      epigraph: scene.epigraph,
      lineIds: scene.lineIds ? [...scene.lineIds] : undefined,
      characterIds: scene.characterIds ? [...scene.characterIds] : undefined,
      node: scene.node,
      tempo: scene.tempo,
      heat: scene.heat,
    },
    text?.content ?? emptyDoc(),
    text?.wordCount ?? 0,
  )
  await moveScene(copy.id, scene.chapterId, siblings.findIndex((item) => item.id === scene.id) + 1)
  return copy
}

/** Persist a new order (and possibly new chapter) for a list of scenes. */
export async function reorderScenes(chapterId: string, sceneIds: string[]) {
  return atomic(['scenes'], async () => {
    for (const [i, id] of sceneIds.entries()) {
      const s = await db.scenes.get(id)
      if (s && (s.order !== i || s.chapterId !== chapterId)) {
        await save<Scene>('scenes', { ...s, order: i, chapterId })
      }
    }
  })
}

export async function reorderChapters(ids: string[]) {
  return atomic(['chapters'], async () => {
    for (const [i, id] of ids.entries()) {
      const c = await db.chapters.get(id)
      if (c && c.order !== i) await save<Chapter>('chapters', { ...c, order: i })
    }
  })
}

export type SceneDestination = {
  chapterId: string
  slot: 'start' | 'end' | { before: string } | { after: string }
}
export type PlanMoveResult = 'moved' | 'unchanged' | 'locked' | { conflict: SceneOrderConflict }

async function readingPlan(projectId: string) {
  const [rawChapters, rawScenes] = await Promise.all([
    db.chapters.where('projectId').equals(projectId).toArray(),
    db.scenes.where('projectId').equals(projectId).toArray(),
  ])
  const allChapters = alive(rawChapters)
  const chapters = allChapters.filter((chapter) => !chapter.pool).sort((a, b) => a.order - b.order)
  const scenes = alive(rawScenes).sort((a, b) => a.order - b.order)
  const byChapter = new Map<string, string[]>()
  for (const scene of scenes) {
    const ids = byChapter.get(scene.chapterId) ?? []
    ids.push(scene.id)
    byChapter.set(scene.chapterId, ids)
  }
  const reading = chapters.flatMap((chapter) => byChapter.get(chapter.id) ?? [])
  return { allChapters, chapters, scenes, byChapter, reading }
}

/** All board moves read and validate the live order before writing anything. */
export async function movePlannedScene(sceneId: string, destination: SceneDestination): Promise<PlanMoveResult> {
  return atomic(['chapters', 'scenes'], async () => {
    const scene = await db.scenes.get(sceneId)
    if (!scene || scene.deleted) return 'unchanged'
    const { allChapters, chapters, scenes, byChapter, reading } = await readingPlan(scene.projectId)
    const source = allChapters.find((chapter) => chapter.id === scene.chapterId)
    const toPool = destination.chapterId === 'pool'
    const target = allChapters.find((chapter) => toPool ? chapter.pool : chapter.id === destination.chapterId)
    if (source?.locked || target?.locked) return 'locked'
    if (!toPool && !target) return 'unchanged'
    const original = byChapter.get(target?.id ?? '') ?? []
    const siblings = original.filter((id) => id !== sceneId)
    const { slot } = destination
    let index = slot === 'start' ? 0 : siblings.length
    if (typeof slot === 'object') {
      const anchor = siblings.indexOf('before' in slot ? slot.before : slot.after)
      if (anchor < 0) return 'unchanged'
      index = anchor + ('after' in slot ? 1 : 0)
    }
    if (target?.id === source?.id && original.indexOf(sceneId) === index) return 'unchanged'
    siblings.splice(index, 0, sceneId)
    const next = chapters.flatMap((chapter) => chapter.id === target?.id ? siblings : (byChapter.get(chapter.id) ?? []).filter((id) => id !== sceneId))
    const conflict = introducedOrderConflict(scenes, reading, next)
    if (conflict) return { conflict }
    await moveScene(sceneId, target?.id ?? (await ensurePool(scene.projectId)).id, index)
    if (target?.draftComplete && target.id !== source?.id && scene.status !== 'done') {
      await patch<Chapter>('chapters', target.id, { draftComplete: false })
    }
    return 'moved'
  })
}

export async function movePlannedChapter(chapterId: string, targetId: string): Promise<PlanMoveResult> {
  return atomic(['chapters', 'scenes'], async () => {
    const chapter = await db.chapters.get(chapterId)
    if (!chapter || chapter.deleted || chapter.pool || chapterId === targetId) return 'unchanged'
    const { chapters, scenes, byChapter, reading } = await readingPlan(chapter.projectId)
    const from = chapters.findIndex((item) => item.id === chapterId)
    const to = chapters.findIndex((item) => item.id === targetId)
    if (from < 0 || to < 0) return 'unchanged'
    if (chapters.slice(Math.min(from, to), Math.max(from, to) + 1).some((item) => item.locked)) return 'locked'
    const order = [...chapters]
    order.splice(from, 1)
    order.splice(to, 0, chapter)
    const conflict = introducedOrderConflict(scenes, reading, order.flatMap((item) => byChapter.get(item.id) ?? []))
    if (conflict) return { conflict }
    await reorderChapters(order.map((item) => item.id))
    return 'moved'
  })
}

export async function changeSceneOrderRule(ownerId: string, anchorId: string, position?: SceneOrderRule['position']) {
  return atomic(['scenes'], async () => {
    const owner = await db.scenes.get(ownerId)
    if (!owner || owner.deleted) return 'missing'
    const remaining = (owner.orderRules ?? []).filter((rule) => rule.sceneId !== anchorId)
    if (position) {
      const anchor = await db.scenes.get(anchorId)
      if (!anchor || anchor.deleted || anchor.projectId !== owner.projectId) return 'missing'
      if (!hasScenePlan(owner)) return 'incomplete'
      const rule = { sceneId: anchorId, position }
      const scenes = alive(await db.scenes.where('projectId').equals(owner.projectId).toArray())
      if (createsOrderCycle(scenes, ownerId, rule)) return 'cycle'
      remaining.push(rule)
    }
    await patch<Scene>('scenes', ownerId, { orderRules: remaining.length ? remaining : undefined })
    return 'saved'
  })
}

export async function snapshotScene(text: SceneText, reason: string) {
  const now = Date.now()
  return save<Snapshot>('snapshots', {
    id: uid(),
    sceneId: text.id,
    projectId: text.projectId,
    content: text.content,
    wordCount: text.wordCount,
    reason,
    createdAt: now,
    updatedAt: now,
  })
}

// ---------- markers ----------

export async function createMarker(projectId: string, fields: Partial<Marker>): Promise<Marker> {
  const now = Date.now()
  return save<Marker>('markers', {
    id: uid(),
    projectId,
    title: '',
    note: '',
    resolved: false,
    createdAt: now,
    updatedAt: now,
    ...fields,
  })
}

export type MarkerState = 'hanging' | 'waiting' | 'closed'

export function markerState(m: Marker): MarkerState {
  if (m.resolved) return 'closed'
  if (!m.payoffSceneId && !m.payoffChapterId) return 'hanging'
  return 'waiting'
}

// ---------- notes ----------

export async function createNote(text: string, kind: NoteKind, projectId?: string, sceneId?: string, extra: Partial<Note> = {}) {
  const now = Date.now()
  return save<Note>('notes', {
    id: uid(),
    text,
    kind,
    projectId,
    sceneId,
    archived: false,
    createdAt: now,
    updatedAt: now,
    ...extra,
  })
}

// ---------- restructuring the outline ----------

export type OutlineItem = { type: 'chapter'; id: string } | { type: 'scene'; id: string }

/**
 * Persist a whole outline given in reading order: every scene belongs to the nearest chapter above it.
 * Only records whose chapter or position actually changed are written.
 */
export async function applyOutline(items: OutlineItem[]) {
  return atomic(['chapters', 'scenes'], async () => {
    let chapterOrder = 0
    let sceneOrder = 0
    let chapterId: string | undefined
    for (const item of items) {
      if (item.type === 'chapter') {
        chapterId = item.id
        sceneOrder = 0
        const c = await db.chapters.get(item.id)
        if (c && c.order !== chapterOrder) await save<Chapter>('chapters', { ...c, order: chapterOrder })
        chapterOrder++
      } else if (chapterId) {
        const s = await db.scenes.get(item.id)
        if (s && (s.order !== sceneOrder || s.chapterId !== chapterId)) {
          await save<Scene>('scenes', { ...s, order: sceneOrder, chapterId })
        }
        sceneOrder++
      }
    }
  })
}

async function outlineOf(projectId: string): Promise<OutlineItem[]> {
  // The pool is not part of the reading order: splitting or merging chapters never touches it.
  const chapters = alive(await db.chapters.where('projectId').equals(projectId).toArray())
    .filter((c) => !c.pool)
    .sort((a, b) => a.order - b.order)
  const scenes = alive(await db.scenes.where('projectId').equals(projectId).toArray())
  return chapters.flatMap((c) => [
    { type: 'chapter' as const, id: c.id },
    ...scenes
      .filter((s) => s.chapterId === c.id)
      .sort((a, b) => a.order - b.order)
      .map((s) => ({ type: 'scene' as const, id: s.id })),
  ])
}

/** Start a new chapter at this scene: it and every scene after it in its chapter move to the new chapter. */
export async function splitChapterAt(sceneId: string, title: string): Promise<Chapter | undefined> {
  return atomic(['chapters', 'scenes'], async () => {
    const scene = await db.scenes.get(sceneId)
    if (!scene) return
    const chapter = await createChapter(scene.projectId, title, 1e6)
    const items = (await outlineOf(scene.projectId)).filter((i) => i.id !== chapter.id)
    const at = items.findIndex((i) => i.id === sceneId)
    items.splice(at, 0, { type: 'chapter', id: chapter.id })
    await applyOutline(items)
    return chapter
  })
}

/** Append this chapter's scenes to the previous chapter and delete the now-empty chapter. */
export async function mergeIntoPrevious(chapterId: string) {
  return atomic(['chapters', 'scenes'], async () => {
    const chapter = await db.chapters.get(chapterId)
    if (!chapter) return
    const items = await outlineOf(chapter.projectId)
    const at = items.findIndex((i) => i.id === chapterId)
    if (at <= 0) return
    items.splice(at, 1)
    await applyOutline(items)
    await remove('chapters', chapterId)
  })
}

// ---------- lines & characters ----------

export const PALETTE = ['#3b82f6', '#e5484d', '#22b573', '#a47be3', '#f08c1a', '#0ea5a4', '#e0529c', '#8a8f98', '#c9a227', '#6366f1']

export async function createLine(projectId: string, name: string): Promise<Line> {
  const existing = alive(await db.lines.where('projectId').equals(projectId).toArray())
  return save<Line>('lines', {
    id: uid(),
    projectId,
    name,
    color: PALETTE[existing.length % PALETTE.length],
    order: existing.length,
    updatedAt: 0,
  })
}

/** Find a line by name or create one, so submitting the same mobile field twice stays harmless. */
export async function findOrCreateLine(projectId: string, name: string): Promise<Line> {
  const norm = (value: string) => value.trim().toLowerCase().replace(/ё/g, 'е')
  const existing = alive(await db.lines.where('projectId').equals(projectId).toArray())
  return existing.find((line) => norm(line.name) === norm(name)) ?? createLine(projectId, name)
}

/** Find a character by name (case- and ё-insensitive) or create one — so typing a name twice never makes a twin. */
export async function findOrCreateCharacter(projectId: string, name: string): Promise<Character> {
  const norm = (s: string) => s.trim().toLowerCase().replace(/ё/g, 'е')
  const existing = alive(await db.characters.where('projectId').equals(projectId).toArray())
  return existing.find((c) => norm(c.name) === norm(name)) ?? createCharacter(projectId, name)
}

export async function createCharacter(projectId: string, name: string): Promise<Character> {
  const existing = alive(await db.characters.where('projectId').equals(projectId).toArray())
  return save<Character>('characters', {
    id: uid(),
    projectId,
    name,
    about: '',
    color: PALETTE[(existing.length + 3) % PALETTE.length],
    order: existing.length,
    updatedAt: 0,
  })
}

/** Explicitly attach or detach a reference. Repeating the same mobile action is idempotent. */
export async function setSceneRef(sceneId: string, field: 'lineIds' | 'characterIds', id: string, selected: boolean) {
  return write<Scene>('scenes', sceneId, (scene) => {
    if (!scene) return
    const list = scene[field] ?? []
    const next = selected ? [...new Set([...list, id])] : list.filter((item) => item !== id)
    return { ...scene, [field]: next }
  })
}

/** Toggle an existing chip using the freshest copy inside the write transaction. */
export async function toggleSceneRef(sceneId: string, field: 'lineIds' | 'characterIds', id: string) {
  return write<Scene>('scenes', sceneId, (scene) => {
    if (!scene) return
    const list = scene[field] ?? []
    return { ...scene, [field]: list.includes(id) ? list.filter((item) => item !== id) : [...list, id] }
  })
}

/** Move a scene to a chapter at a position (board drag and drop). */
export async function moveScene(sceneId: string, chapterId: string, index: number) {
  return atomic(['scenes'], async () => {
    const scene = await db.scenes.get(sceneId)
    if (!scene) return
    // Moved in reading order, the scene leaves its moment of story time; whoever shared it stays put.
    if (scene.together) await save<Scene>('scenes', { ...scene, together: undefined })
    else {
      const old = alive(await db.scenes.where('chapterId').equals(scene.chapterId).toArray()).sort((a, b) => a.order - b.order)
      const next = old[old.findIndex((s) => s.id === sceneId) + 1]
      if (next?.together) await save<Scene>('scenes', { ...next, together: undefined })
    }
    const siblings = alive(await db.scenes.where('chapterId').equals(chapterId).toArray())
      .filter((s) => s.id !== sceneId)
      .sort((a, b) => a.order - b.order)
    siblings.splice(Math.max(0, Math.min(index, siblings.length)), 0, scene)
    await reorderScenes(chapterId, siblings.map((s) => s.id))
  })
}

/** Glue a scene onto the end of the previous scene in its chapter (for "***" that was only a pause). */
export async function mergeSceneIntoPrevious(sceneId: string): Promise<string | undefined> {
  return atomic(['scenes', 'texts', 'markers'], async () => {
    const scene = await db.scenes.get(sceneId)
    if (!scene) return
    const siblings = alive(await db.scenes.where('chapterId').equals(scene.chapterId).toArray()).sort((a, b) => a.order - b.order)
    const prev = siblings[siblings.indexOf(siblings.find((s) => s.id === sceneId)!) - 1]
    if (!prev) return
    const [a, b] = await Promise.all([db.texts.get(prev.id), db.texts.get(sceneId)])
    const content = {
      type: 'doc',
      content: [
        ...(((a?.content as { content?: unknown[] })?.content ?? []) as unknown[]),
        ...(((b?.content as { content?: unknown[] })?.content ?? []) as unknown[]),
      ],
    }
    const wordCount = (a?.wordCount ?? 0) + (b?.wordCount ?? 0)
    if (a) await save<SceneText>('texts', { ...a, content, wordCount })
    await save<Scene>('scenes', {
      ...prev,
      wordCount,
      charCount: (prev.charCount ?? 0) + (scene.charCount ?? 0),
      beats: [...prev.beats, ...scene.beats],
      eventMoment: eventMomentOf(prev) ?? eventMomentOf(scene),
      lineIds: [...new Set([...(prev.lineIds ?? []), ...(scene.lineIds ?? [])])],
      characterIds: [...new Set([...(prev.characterIds ?? []), ...(scene.characterIds ?? [])])],
    })
    for (const m of alive(await db.markers.where('projectId').equals(scene.projectId).toArray())) {
      if (m.setupSceneId === sceneId || m.payoffSceneId === sceneId) {
        await save<Marker>('markers', {
          ...m,
          setupSceneId: m.setupSceneId === sceneId ? prev.id : m.setupSceneId,
          payoffSceneId: m.payoffSceneId === sceneId ? prev.id : m.payoffSceneId,
        })
      }
    }
    await remove('scenes', sceneId)
    await remove('texts', sceneId)
    return prev.id
  })
}

/**
 * Merge a duplicate character into another: scenes, quotes and notes move over, the notes about them
 * are appended, and the duplicate is removed.
 */
export async function mergeCharacters(fromId: string, intoId: string) {
  return atomic(['characters', 'scenes', 'notes'], async () => {
    if (fromId === intoId) return
    const [from, into] = await Promise.all([db.characters.get(fromId), db.characters.get(intoId)])
    if (!from || !into) return
    const swap = (ids?: string[]) => (ids?.includes(fromId) ? [...new Set(ids.map((x) => (x === fromId ? intoId : x)))] : ids)
    for (const s of alive(await db.scenes.where('projectId').equals(from.projectId).toArray())) {
      if (s.characterIds?.includes(fromId)) await save<Scene>('scenes', { ...s, characterIds: swap(s.characterIds) })
    }
    for (const n of alive(await db.notes.toArray())) {
      if (n.characterIds?.includes(fromId)) await save<Note>('notes', { ...n, characterIds: swap(n.characterIds) })
    }
    const about = [into.about, from.about].map((x) => x.trim()).filter(Boolean).join('\n\n')
    const appearance = [into.appearance, from.appearance].map((x) => x?.trim()).filter(Boolean).join('\n\n')
    await save<Character>('characters', { ...into, about, appearance: appearance || undefined, portrait: into.portrait ?? from.portrait })
    await remove('characters', fromId)
  })
}

/**
 * One-time tidy-up for books imported before scenes had excerpts: a title that is just the
 * first words of the text is dropped (the card shows "Сцена N" + the excerpt instead), and a
 * song line at the top becomes the epigraph.
 */
export async function tidyImportedScenes(projectId: string) {
  const flag = `tidy.untitled.${projectId}`
  if (await db.meta.get(flag)) return
  const scenes = alive(await db.scenes.where('projectId').equals(projectId).toArray())
  for (const s of scenes) {
    if (s.excerpt !== undefined) continue
    const t = await db.texts.get(s.id)
    const paras = docParagraphs(t?.content).map((p) => p.trim()).filter(Boolean)
    const first = paras[0] ?? ''
    const epigraph = isEpigraph(first) ? first : undefined
    const body = paras.slice(epigraph ? 1 : 0)
    const stem = s.title.replace(/…$/, '').replace(/^Сцена \d+:\s*/, '').trim()
    const bodyStart = (body[0] ?? '').replace(/^[—–-]\s*/, '')
    const auto = !!stem && (first === s.title || bodyStart.startsWith(stem) || first.replace(/^[—–-]\s*/, '').startsWith(stem))
    await save<Scene>('scenes', {
      ...s,
      title: auto ? '' : s.title,
      epigraph: s.epigraph ?? epigraph,
      excerpt: makeExcerpt(body),
    })
  }
  await db.meta.put({ key: flag, value: true })
}

/**
 * Early imports counted words their own way (a hyphenated word as two), so the first edit of such a
 * scene looked like lost words. Recount once with the editor's counter.
 */
export async function recountWords(projectId: string) {
  const flag = `recount.${projectId}`
  if (await db.meta.get(flag)) return
  const scenes = alive(await db.scenes.where('projectId').equals(projectId).toArray())
  for (const s of scenes) {
    const t = await db.texts.get(s.id)
    if (!t) continue
    const n = docWordCount(t.content)
    if (t.wordCount !== n) await save<SceneText>('texts', { ...t, wordCount: n })
    if (s.wordCount !== n) await save<Scene>('scenes', { ...s, wordCount: n })
  }
  await db.meta.put({ key: flag, value: true })
}

/** Scenes saved before characters were counted get their count once. */
export async function recountChars(projectId: string) {
  const scenes = alive(await db.scenes.where('projectId').equals(projectId).toArray()).filter((s) => s.charCount === undefined)
  for (const s of scenes) {
    const t = await db.texts.get(s.id)
    await save<Scene>('scenes', { ...s, charCount: t ? docCharCount(t.content) : 0 })
  }
}
