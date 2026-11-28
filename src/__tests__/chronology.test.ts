import 'fake-indexeddb/auto'
import { beforeEach, expect, it } from 'vitest'
import { db, ManuscriptDB, useDatabase, type Scene } from '../db/db'
import { createChapter, createProject, createScene, moveScene, patch, placeSceneEvent, remove, renameSceneMoment } from '../db/repo'
import { makeBackup, parseBackupText, restoreBackup } from '../lib/backup'
import { chronologyOf } from '../lib/chronology'
import { clearHistory, redo, undo, undoable } from '../lib/undo'

let nextDb = 0
beforeEach(async () => {
  const fresh = new ManuscriptDB(`chronology-${++nextDb}`)
  useDatabase(fresh)
  await fresh.open()
  clearHistory()
})

async function story() {
  const project = await createProject('История')
  const first = (await db.chapters.where('projectId').equals(project.id).first())!
  const second = await createChapter(project.id, 'Глава 2')
  const a = await createScene(project.id, first.id, 'Совет')
  const b = await createScene(project.id, second.id, 'Гавань')
  const c = await createScene(project.id, second.id, 'Подмена')
  const moments = async () => chronologyOf(await db.scenes.bulkGet([a.id, b.id, c.id]).then((rows) => rows.filter((row): row is Scene => !!row)))
  return { a, b, c, first, moments }
}

it('keeps older scenes unplaced and separates flashbacks and simultaneous scenes from the reading order', async () => {
  const { a, b, c, first, moments } = await story()
  expect((await moments()).unplaced).toEqual([a, b, c])
  await placeSceneEvent(a.id, { position: 'first' })
  await placeSceneEvent(b.id, { position: 'together', anchorId: a.id })
  await placeSceneEvent(c.id, { position: 'before', anchorId: a.id })
  expect((await moments()).moments.map((moment) => moment.scenes.map((scene) => scene.id))).toEqual([[c.id], [a.id, b.id]])
  expect(await db.scenes.get(c.id)).toMatchObject({ chapterId: c.chapterId, order: c.order })

  await moveScene(c.id, first.id, 0)
  expect((await moments()).moments[0].scenes[0].id).toBe(c.id)
  await undoable('убрать время', () => placeSceneEvent(c.id, { position: 'unset' }))
  expect((await moments()).unplaced.map((scene) => scene.id)).toEqual([c.id])
  expect(await undo()).toBe(true)
  expect((await moments()).moments[0].scenes[0].id).toBe(c.id)
  expect(await redo()).toBe(true)
  expect((await moments()).unplaced.map((scene) => scene.id)).toEqual([c.id])
})

it('keeps distinct moments at the same rank separate and inserts between them without losing either', async () => {
  const { a, b, c, moments } = await story()
  await patch<Scene>('scenes', a.id, { eventMoment: { id: 'a', order: 1 } })
  await patch<Scene>('scenes', b.id, { eventMoment: { id: 'b', order: 1 } })
  expect((await moments()).moments.map((moment) => moment.id)).toEqual(['a', 'b'])
  await placeSceneEvent(c.id, { position: 'before', anchorId: b.id })
  expect((await moments()).moments.map((moment) => moment.scenes[0].id)).toEqual([a.id, c.id, b.id])
})

it('protects a scene from stale anchors and restores assigned moments from backups', async () => {
  const { a, b, c } = await story()
  await placeSceneEvent(a.id, { position: 'first' })
  await placeSceneEvent(b.id, { position: 'together', anchorId: a.id })
  const id = (await db.scenes.get(b.id))!.eventMoment!.id
  expect(await renameSceneMoment(b.id, id, 'Ночь перед советом')).toBe(true)
  expect((await db.scenes.get(a.id))?.eventMoment?.label).toBe('Ночь перед советом')
  const saved = parseBackupText(JSON.stringify(await makeBackup()))
  const moment = (await db.scenes.get(a.id))!.eventMoment
  await remove('scenes', a.id)
  await expect(placeSceneEvent(c.id, { position: 'after', anchorId: a.id })).resolves.toBe('unavailable')
  expect((await db.scenes.get(c.id))?.eventMoment).toBeUndefined()
  await restoreBackup(saved)
  expect((await db.scenes.get(a.id))?.eventMoment).toEqual(moment)
  expect((await db.scenes.get(b.id))?.eventMoment).toEqual(moment)
})
