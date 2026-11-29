import { expect, test, type Locator } from '@playwright/test'
import type { Chapter, Scene } from '../src/db/db'
import { aliveRows, openWorkspaceTab, startStory } from './helpers'
import { asFile, generateBook } from './volume-helpers'

test.setTimeout(60_000)

test('a short empty plan leads straight to the chapters and grows a map when a line is added', async ({ page, isMobile }) => {
  await page.setViewportSize({ width: isMobile ? 375 : 700, height: 810 })
  await startStory(page)
  await openWorkspaceTab(page, 'Доска')
  const montage = page.getByRole('region', { name: 'Монтажная' })
  await montage.getByRole('button', { name: '+ Глава' }).click()
  await expect(montage.getByRole('region', { name: 'Вся книга' })).toHaveCount(0)
  await expect(montage.locator('.montage-columns > .column')).toHaveCount(2)
  await expect(montage.getByPlaceholder('Новая сцена')).toHaveCount(2)
  await montage.getByRole('button', { name: 'Хронология событий' }).click()
  await expect(montage.getByText('Пока нет событий')).toBeVisible()
  await montage.getByRole('button', { name: 'К главам' }).click()
  await montage.getByRole('textbox', { name: 'Новая сцена в главе «Глава 2»' }).fill('Письмо на пороге')
  await montage.getByRole('button', { name: 'Добавить сцену в главу «Глава 2»' }).click()
  await expect(montage.locator('.card-scene')).toContainText('Письмо на пороге')
  await page.locator('.board-filter-fold > summary').click()
  await page.getByRole('button', { name: '+ линия', exact: true }).click()
  await page.getByPlaceholder('Например, «линия второго героя»').fill('Семья')
  await page.getByPlaceholder('Например, «линия второго героя»').press('Enter')
  await expect(montage.getByRole('region', { name: 'Вся книга' }).locator('.montage-map-label')).toHaveText('Семья')
  expect(await page.locator('body').evaluate((body) => body.scrollWidth <= innerWidth + 1)).toBe(true)
})

test('Montage navigates a long book and saves simultaneous events separately from reading order', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  const book = generateBook({ seed: 3, parts: 18, scenesPerPart: 2, wordsPerScene: 30 })
  await page.locator('input[type="file"][accept*="docx"]').setInputFiles(asFile('montage.txt', book.text))
  await page.getByRole('dialog', { name: 'Импорт истории' }).getByRole('button', { name: 'Импортировать' }).click()
  await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 30_000 })
  await page.waitForURL((url) => url.hash.startsWith('#/text'))
  await openWorkspaceTab(page, 'Доска')

  const chapters = (await aliveRows<Chapter>(page, 'chapters')).filter((chapter) => !chapter.pool).sort((a, b) => a.order - b.order)
  const scenes = (await aliveRows<Scene>(page, 'scenes')).sort((a, b) => a.order - b.order)
  const seventh = chapters[6]
  const eighth = chapters[7]
  const ninth = chapters[8]
  const a = scenes.find((scene) => scene.chapterId === seventh.id)!
  const b = scenes.find((scene) => scene.chapterId === eighth.id)!
  const montage = page.getByRole('region', { name: 'Монтажная' })
  await expect(montage).toBeVisible()
  const jump = montage.getByRole('combobox', { name: 'К главе' })
  await expect(jump.locator('option')).toHaveCount(18)
  await expect(montage.locator('.montage-columns > .column')).toHaveCount(3)
  await jump.selectOption(eighth.id)
  await expect(montage.getByText('Главы 7–9 из 18')).toBeVisible()
  const sheet = page.getByRole('dialog', { name: 'Сцена', exact: true })
  const openCard = async (chapter: Chapter) => {
    const column = montage.locator(`[data-chapter-id="${chapter.id}"]`)
    await column.locator('.card-scene').first().click()
    await expect(sheet).toBeVisible()
    const part = sheet.locator('.scene-chronology')
    await part.locator('summary').click()
    return part
  }
  const place = async (section: Locator, relation?: string) => {
    if (relation) {
      await section.getByRole('combobox', { name: 'Когда происходит' }).selectOption(relation)
      await section.getByRole('combobox', { name: 'Момент для привязки' }).selectOption(a.id)
      await section.getByRole('button', { name: 'Поставить в хронологию' }).click()
    } else {
      await section.getByRole('button', { name: 'Поставить первой' }).click()
    }
    await expect(section.locator('summary')).toContainText('Момент 1')
    await sheet.getByRole('button', { name: 'Закрыть' }).click()
  }
  const first = await openCard(seventh)
  await sheet.getByText('Линии', { exact: true }).click()
  for (const title of ['Подделка', 'Доверие']) {
    await sheet.getByRole('button', { name: '+ линия', exact: true }).click()
    await sheet.getByPlaceholder('Название линии').fill(title)
    await sheet.getByPlaceholder('Название линии').press('Enter')
    await expect(sheet.getByRole('button', { name: title, exact: true })).toHaveClass(/on/)
  }
  await place(first)
  const card = montage.locator(`[data-chapter-id="${seventh.id}"] .card-scene`).first()
  await expect(card.locator('.montage-branches')).toContainText('Подделка')
  await expect(card.locator('.montage-branches')).toContainText('Доверие')
  if (isMobile) {
    await card.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 160, clientY: 260 })
    const actions = page.getByRole('dialog', { name: /Действия со сценой/ })
    await expect(actions.getByRole('button', { name: 'Придумать переход' })).toBeVisible()
    await card.dispatchEvent('pointerup', { pointerType: 'touch', clientX: 160, clientY: 260 })
    await actions.getByRole('button', { name: 'Закрыть действия' }).click()
  }
  await expect(montage.locator('.montage-map-row').filter({ hasText: /Подделка|Доверие/ }).locator('.montage-map-hit')).toHaveCount(2)
  await place(await openCard(eighth), 'together')
  const shared = await openCard(eighth)
  const momentName = shared.getByLabel('Название момента')
  await momentName.fill('Ночь у гавани')
  await momentName.press('Enter')
  await expect(shared.locator('summary')).toContainText('Ночь у гавани')
  await sheet.getByRole('button', { name: 'Закрыть' }).click()
  await place(await openCard(ninth), 'before')
  await montage.getByRole('button', { name: 'Хронология событий' }).click()
  const moments = montage.locator('.montage-moment')
  await expect(moments).toHaveCount(2)
  await expect(moments.first()).toContainText(ninth.title)
  await expect(moments.nth(1)).toContainText('Ночь у гавани')
  await expect(moments.nth(1)).toContainText('Одновременно')
  await expect(moments.nth(1).locator('.montage-event-card')).toHaveCount(2)
  await expect(moments.nth(1)).toContainText(seventh.title)
  await expect(moments.nth(1)).toContainText(eighth.title)

  await page.reload()
  await montage.getByRole('button', { name: 'Хронология событий' }).click()
  await expect(montage.locator('.montage-moment .montage-event-card')).toHaveCount(3)
  const saved = await aliveRows<Scene>(page, 'scenes')
  expect(saved.find((scene) => scene.id === b.id)).toMatchObject({ chapterId: b.chapterId, order: b.order, eventMoment: saved.find((scene) => scene.id === a.id)!.eventMoment })
  expect(await page.locator('body').evaluate((body) => body.scrollWidth <= innerWidth + 1)).toBe(true)
})
