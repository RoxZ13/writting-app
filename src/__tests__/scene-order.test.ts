import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { db, ManuscriptDB, useDatabase, type Scene } from '../db/db'
import { changeSceneOrderRule, createChapter, createProject, createScene, movePlannedChapter, movePlannedScene, patch, placeSceneEvent } from '../db/repo'

let nextDb = 0
beforeEach(async () => {
  const fresh = new ManuscriptDB(`scene-order-${++nextDb}`)
  useDatabase(fresh)
  await fresh.open()
})

async function setup() {
  const project = await createProject('История')
  const first = (await db.chapters.where('projectId').equals(project.id).first())!
  const second = await createChapter(project.id, 'Глава 2')
  const third = await createChapter(project.id, 'Глава 3')
  const council = await createScene(project.id, first.id, 'Совет')
  const escape = await createScene(project.id, second.id, 'Побег')
  const meeting = await createScene(project.id, third.id, 'Встреча')
  return { first, second, third, council, escape, meeting }
}

it('protects only an explicit relationship on a described scene and leaves other moves free', async () => {
  const { first, second, third, council, escape, meeting } = await setup()
  expect(await changeSceneOrderRule(escape.id, council.id, 'after')).toBe('incomplete')
  await patch<Scene>('scenes', escape.id, { goal: 'Героиня выходит через ворота' })
  expect(await changeSceneOrderRule(escape.id, council.id, 'after')).toBe('saved')
  const conflict = { conflict: { ownerId: escape.id, anchorId: council.id, position: 'after' } }
  expect(await movePlannedScene(escape.id, { chapterId: first.id, slot: { before: council.id } })).toEqual(conflict)
  expect(await movePlannedChapter(second.id, first.id)).toEqual(conflict)
  expect(await movePlannedScene(council.id, { chapterId: 'pool', slot: 'end' })).toEqual(conflict)
  expect((await db.scenes.get(escape.id))?.chapterId).toBe(second.id)
  expect((await db.chapters.where('projectId').equals(first.projectId).toArray()).some((chapter) => chapter.pool)).toBe(false)
  expect(await movePlannedScene(meeting.id, { chapterId: first.id, slot: 'start' })).toBe('moved')
  expect(await movePlannedScene(escape.id, { chapterId: third.id, slot: 'end' })).toBe('moved')
  await placeSceneEvent(escape.id, { position: 'first' })
  await placeSceneEvent(council.id, { position: 'after', anchorId: escape.id })
  expect((await db.scenes.get(escape.id))?.eventMoment?.order).toBeLessThan((await db.scenes.get(council.id))!.eventMoment!.order)
  expect(await changeSceneOrderRule(escape.id, council.id)).toBe('saved')
  expect(await movePlannedScene(escape.id, { chapterId: first.id, slot: 'start' })).toBe('moved')
})

it('rejects circular rules and lets the author repair a conflict already in the manuscript', async () => {
  const { first, second, third, council, escape, meeting } = await setup()
  await patch<Scene>('scenes', council.id, { goal: 'Совет собирается' })
  await patch<Scene>('scenes', escape.id, { goal: 'Героиня выходит' })
  expect(await changeSceneOrderRule(council.id, escape.id, 'after')).toBe('saved')
  expect(await changeSceneOrderRule(escape.id, council.id, 'after')).toBe('cycle')
  expect(await movePlannedChapter(third.id, second.id)).toBe('moved')
  expect(await movePlannedChapter(first.id, second.id)).toBe('moved')
  expect(await movePlannedScene(meeting.id, { chapterId: 'pool', slot: 'end' })).toBe('moved')
  expect(await movePlannedChapter(second.id, first.id)).toMatchObject({ conflict: { ownerId: council.id } })
})
