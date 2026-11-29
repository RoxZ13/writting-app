import { expect, test, type Locator, type Page } from '@playwright/test'
import type { Chapter, Scene } from '../src/db/db'
import { aliveRows, openWorkspaceTab, setChapterMaximum, startStory } from './helpers'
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
  await expect(montage.getByPlaceholder('Новая сцена', { exact: true })).toHaveCount(2)
  await montage.getByRole('button', { name: 'Хронология событий' }).click()
  await expect(montage.getByText('Пока нет событий')).toBeVisible()
  await montage.getByRole('button', { name: 'К главам' }).click()
  await montage.getByRole('textbox', { name: 'Новая сцена в главе «Глава 2»' }).fill('Письмо на пороге')
  await montage.getByRole('button', { name: 'Хронология событий' }).click()
  await expect(montage.locator('.montage-unplaced')).toContainText('Письмо на пороге')
  await montage.getByRole('button', { name: 'Порядок чтения' }).click()
  await expect(montage.locator('.card-scene')).toContainText('Письмо на пороге')
  await montage.locator('.card-scene').click()
  const sheet = page.getByRole('dialog', { name: 'Сцена', exact: true })
  await sheet.getByText('Переместить сцену', { exact: true }).click()
  const firstChapter = (await aliveRows<Chapter>(page, 'chapters')).find((chapter) => chapter.title === 'Глава 1')!
  await sheet.getByLabel('Куда').selectOption(firstChapter.id)
  await sheet.getByRole('button', { name: 'Перенести', exact: true }).click()
  await expect.poll(async () => (await aliveRows<Scene>(page, 'scenes')).find((scene) => scene.title === 'Письмо на пороге')?.chapterId).toBe(firstChapter.id)
  await sheet.getByRole('button', { name: /^(Закрыть|Готово)$/ }).click()
  await expect(montage.getByRole('region', { name: 'Глава 1' }).locator('.card-scene')).toBeVisible()
  await page.locator('.board-filter-fold > summary').click()
  await page.getByRole('button', { name: '+ линия', exact: true }).click()
  await page.getByPlaceholder('Например, «линия второго героя»').fill('Семья')
  await page.getByPlaceholder('Например, «линия второго героя»').press('Enter')
  await expect(montage.getByRole('region', { name: 'Вся книга' }).locator('.montage-map-label')).toHaveText('Семья')
  expect(await page.locator('body').evaluate((body) => body.scrollWidth <= innerWidth + 1)).toBe(true)
})

async function drag(page: Page, source: Locator, destination: Locator) {
  await source.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }))
  const from = (await source.boundingBox())!
  const x = from.x + from.width / 2
  const y = from.y + from.height / 2
  expect(await source.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), { x, y })).toBe(true)
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 12, y, { steps: 3 })
  await expect(destination).toBeVisible()
  const to = (await destination.boundingBox())!
  await page.mouse.move(to.x + to.width / 2, to.y + to.height * .38, { steps: 12 })
  await page.mouse.up()
}

test('the desktop board drags unplaced scenes and chapters, checks broken links and places undated events', async ({ page, isMobile }) => {
  test.skip(isMobile, 'pointer board')
  await startStory(page)
  await openWorkspaceTab(page, 'Доска')
  const board = page.getByRole('region', { name: 'Монтажная' })
  await board.getByRole('button', { name: '+ Глава' }).click()
  const first = board.locator('.column[data-chapter-id]').filter({ has: page.getByLabel('Новая сцена в главе «Глава 1»') })
  const second = board.locator('.column[data-chapter-id]').filter({ has: page.getByLabel('Новая сцена в главе «Глава 2»') })
  await board.getByLabel('Новая сцена в главе «Глава 1»').fill('Совет')
  await board.getByLabel('Новая сцена в главе «Глава 2»').fill('Побег')
  await board.getByLabel('Сцена без главы').fill('Встреча')
  await board.getByLabel('Сцена без главы').press('Enter')
  await drag(page, board.locator('.montage-pool .card-scene').filter({ hasText: 'Встреча' }), second.getByLabel('Новая сцена в главе «Глава 2»'))
  await expect(second.locator('.card-scene')).toHaveText(['Побег', 'Встреча'])

  const escape = second.locator('.card-scene').filter({ hasText: 'Побег' })
  await escape.click()
  const sheet = page.getByRole('dialog', { name: 'Сцена', exact: true })
  await sheet.getByPlaceholder('Кратко: что происходит, что меняется').fill('Героиня выходит через ворота.')
  await sheet.getByText('Связи в порядке чтения').click()
  const council = (await aliveRows<Scene>(page, 'scenes')).find((item) => item.title === 'Совет')!
  await sheet.getByLabel('Связанная сцена').selectOption(council.id)
  await sheet.getByRole('button', { name: 'Закрепить связь' }).click()
  await expect(sheet.getByText('После «Совет»')).toBeVisible()
  await sheet.getByRole('button', { name: 'Закрыть', exact: true }).click()

  await drag(page, second.getByRole('button', { name: 'Перетащить главу «Глава 2»' }), first)
  const conflict = page.getByRole('dialog', { name: 'Перенос нарушает связь' })
  await expect(conflict).toContainText('«Побег» должна идти после «Совет».')
  await conflict.getByRole('button', { name: 'Изменить связь' }).click()
  await expect(sheet.getByText('После «Совет»')).toBeVisible()
  await sheet.getByRole('button', { name: 'Снять связь со сценой «Совет»' }).click()
  await expect(sheet.getByText('После «Совет»')).toHaveCount(0)
  await sheet.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await drag(page, second.getByRole('button', { name: 'Перетащить главу «Глава 2»' }), first)
  await expect(board.locator('.montage-columns .column-title').first()).toHaveValue('Глава 2')

  await board.getByRole('button', { name: 'Хронология событий' }).click()
  const unplaced = board.locator('.montage-unplaced')
  await drag(page, unplaced.getByRole('button', { name: /Встреча/ }), board.getByText('Первое событие', { exact: true }))
  await expect(board.locator('.montage-moment')).toContainText('Встреча')
  await expect(unplaced).toContainText('Побег')
  await drag(page, unplaced.getByRole('button', { name: /Побег/ }), board.locator('.montage-moment-drop').filter({ hasText: /^Одновременно$/ }))
  await expect(board.locator('.montage-moment .montage-event-card')).toHaveCount(2)
})

test('Montage navigates a long book and saves simultaneous events separately from reading order', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  const book = generateBook({ seed: 3, parts: 18, scenesPerPart: 2, wordsPerScene: 30 })
  await page.locator('input[type="file"][accept*="docx"]').setInputFiles(asFile('montage.txt', book.text))
  await page.getByRole('dialog', { name: 'Импорт истории' }).getByRole('button', { name: 'Импортировать' }).click()
  await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 30_000 })
  await page.waitForURL((url) => url.hash.startsWith('#/text'))
  if (isMobile) await setChapterMaximum(page, 5000)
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
  if (isMobile) {
    const chapter = montage.getByRole('region', { name: eighth.title, exact: true })
    const volume = chapter.getByRole('progressbar', { name: `Заполнение главы «${eighth.title}»` })
    await expect(volume).toBeHidden()
    await chapter.getByText('Объём и готовность', { exact: true }).click()
    await expect(volume).toBeVisible()
    await chapter.getByText('Объём и готовность', { exact: true }).click()
  }
  const sheet = page.getByRole('dialog', { name: 'Сцена', exact: true })
  const openEvent = async (chapter: Chapter, scope = montage.locator('.montage-unplaced')) => {
    await scope.locator('.montage-event-card').filter({ hasText: chapter.title }).first().click()
    await expect(sheet).toBeVisible()
    const part = sheet.locator('.scene-chronology')
    await expect(part).toHaveAttribute('open', '')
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
    await sheet.getByRole('button', { name: /^(Закрыть|Готово)$/ }).click()
  }
  const seventhColumn = montage.locator(`[data-chapter-id="${seventh.id}"]`)
  const expand = seventhColumn.getByRole('button', { name: 'Развернуть главу' })
  if (await expand.isVisible()) await expand.click()
  await seventhColumn.locator('.card-scene').first().click()
  await expect(sheet.locator('.scene-chronology')).toHaveCount(0)
  await sheet.getByText('Линии', { exact: true }).click()
  for (const title of ['Подделка', 'Доверие']) {
    await sheet.getByRole('button', { name: '+ линия', exact: true }).click()
    await sheet.getByPlaceholder('Название линии').fill(title)
    await sheet.getByPlaceholder('Название линии').press('Enter')
    await expect(sheet.getByRole('button', { name: title, exact: true })).toHaveClass(/on/)
  }
  await sheet.getByRole('button', { name: /^(Закрыть|Готово)$/ }).click()
  const card = montage.locator(`[data-chapter-id="${seventh.id}"] .card-scene`).first()
  await expect(card.locator('.montage-branches')).toContainText('Подделка')
  await expect(card.locator('.montage-branches')).toContainText('Доверие')
  await expect(montage.locator('.montage-map-row').filter({ hasText: /Подделка|Доверие/ }).locator('.montage-map-hit')).toHaveCount(2)
  await montage.getByRole('button', { name: 'Хронология событий' }).click()
  await place(await openEvent(seventh))
  await place(await openEvent(eighth), 'together')
  const shared = await openEvent(eighth, montage.locator('.montage-moment'))
  const momentName = shared.getByLabel('Название момента')
  await momentName.fill('Ночь у гавани')
  await momentName.press('Enter')
  await expect(shared.locator('summary')).toContainText('Ночь у гавани')
  await sheet.getByRole('button', { name: /^(Закрыть|Готово)$/ }).click()
  await place(await openEvent(ninth), 'before')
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

async function touchAt(source: Locator, kind: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', x: number, y: number) {
  await source.evaluate((target, { kind, x, y }) => {
    const point = { identifier: 1, target, clientX: x, clientY: y, pageX: x + scrollX, pageY: y + scrollY }
    const touches = kind === 'touchend' || kind === 'touchcancel' ? [] : [point]
    const event = new TouchEvent(kind, { bubbles: true, cancelable: true })
    Object.defineProperties(event, { touches: { value: touches }, targetTouches: { value: touches }, changedTouches: { value: [point] } })
    target.dispatchEvent(event)
  }, { kind, x, y })
}

test('mobile story can be planned from scratch, arranged by touch and resumed from the library', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'touch planning')
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Начать историю' }).tap()
  await page.getByRole('button', { name: 'Разложить по сценам' }).tap()
  const board = page.getByRole('region', { name: 'Монтажная' })
  await expect(page.getByRole('heading', { name: 'Сюжет', exact: true })).toBeVisible()
  await expect(board.getByRole('button', { name: /Начало · Середина · Финал/ })).toBeVisible()
  await board.getByRole('button', { name: 'Замысел' }).tap()
  const premise = page.getByRole('dialog', { name: 'Замысел' })
  await premise.getByLabel('О чём история').fill('Украденное письмо возвращается к адресату.')
  await premise.getByRole('button', { name: 'Готово' }).tap()
  await expect(board.getByRole('button', { name: /Замысел.*Украденное письмо/ })).toBeVisible()

  await board.getByRole('button', { name: '+ Сцена', exact: true }).tap()
  const input = board.getByRole('textbox', { name: 'Сцена без главы' })
  await expect(input).toBeFocused()
  await input.fill('Письмо на столе')
  await input.press('Enter')
  await input.fill('Встреча у реки')
  await input.press('Enter')
  const pool = board.locator('.montage-pool')
  const source = pool.getByRole('button', { name: 'Перенести сцену «Письмо на столе»' })
  await expect(source).toBeVisible()
  await board.getByRole('button', { name: /Начало · Середина · Финал/ }).tap()
  const middle = board.getByRole('region', { name: 'Середина', exact: true })
  await expect(middle).toBeVisible()
  await source.scrollIntoViewIfNeeded()
  await middle.evaluate((element) => window.scrollTo(0, Math.max(0, element.getBoundingClientRect().top + scrollY - innerHeight * .6)))
  const box = (await source.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  const activeCard = source.locator('..')
  await touchAt(source, 'touchstart', x, y)
  await touchAt(source, 'touchmove', x, y - 45)
  await touchAt(source, 'touchend', x, y - 45)
  await expect(activeCard).not.toHaveAttribute('data-dragging', 'true')
  await expect(page.getByRole('dialog', { name: /Действия со сценой/ })).toHaveCount(0)

  await touchAt(source, 'touchstart', x, y)
  await expect(activeCard).toHaveAttribute('data-dragging', 'true')
  const target = (await middle.boundingBox())!
  const tx = target.x + target.width / 2
  const ty = target.y + target.height / 2
  await touchAt(source, 'touchmove', tx, ty)
  await expect(middle).toHaveClass(/over/)
  await touchAt(source, 'touchend', tx, ty)
  await expect(middle.getByRole('button', { name: 'Письмо на столе', exact: true })).toBeVisible()
  await expect(page.getByRole('dialog', { name: /Действия со сценой/ })).toHaveCount(0)

  await middle.getByRole('button', { name: 'Перенести сцену «Письмо на столе»' }).tap()
  const sheet = page.getByRole('dialog', { name: 'Сцена', exact: true })
  await expect(sheet.getByLabel('Куда')).toBeVisible()
  await sheet.getByRole('button', { name: 'Готово', exact: true }).tap()
  await page.locator('.project-home').tap()
  await expect(page.getByRole('heading', { name: 'Истории', exact: true })).toBeVisible()
  await expect(page.locator('.lib-back')).toHaveCount(0)
  await page.locator('.story-title').first().tap()
  await expect(page.getByRole('heading', { name: 'Главы', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Доска сюжета' }).tap()
  await expect(board.getByRole('button', { name: /Замысел.*Украденное письмо/ })).toBeVisible()
  await expect(middle.getByRole('button', { name: 'Письмо на столе', exact: true })).toBeVisible()
  await expect(pool.getByRole('button', { name: 'Встреча у реки', exact: true })).toBeVisible()
})
