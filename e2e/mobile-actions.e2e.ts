import { expect, test, type Locator, type Page } from '@playwright/test'
import { aliveRows, openWorkspaceTab as openTab, startStory, waitSaveTick } from './helpers'

// These scenarios also cover the existing layout as an explicit preference.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('manuscript.planLayout', 'columns'))
})

async function hold(locator: Locator) {
  await locator.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 180, clientY: 300 })
  await locator.page().waitForTimeout(480)
  await locator.dispatchEvent('pointerup', { pointerType: 'touch', clientX: 180, clientY: 300 })
}

async function openOnlySceneCard(page: Page, chapterName = 'Глава 1') {
  const chapter = page.locator('.tl-chapter').filter({ hasText: chapterName }).locator('.tl-head')
  await hold(chapter)
  const actions = page.getByRole('dialog', { name: `Действия с главой «${chapterName}»` })
  await actions.getByRole('button', { name: 'Карточка текста' }).click()
  return page.getByRole('dialog', { name: 'Сцена' })
}

async function exposeSceneRows(page: Page, chapterName = 'Глава 1') {
  const chapter = page.locator('.tl-chapter').filter({ hasText: chapterName }).locator('.tl-head')
  await hold(chapter)
  await page.getByRole('dialog', { name: `Действия с главой «${chapterName}»` }).getByRole('button', { name: '+ Сцена в этой главе' }).click()
}

test.describe('mobile actions stay reachable', () => {
  test.beforeEach(async ({ isMobile }) => test.skip(!isMobile, 'phone layout'))

  test('a hero is added with a visible button, not only the keyboard Enter key', async ({ page }) => {
    await startStory(page)
    await openTab(page, 'Герои')
    await page.getByRole('button', { name: 'Добавить героя' }).click()
    await page.getByPlaceholder('Имя нового героя').fill('Арина')
    await page.getByRole('button', { name: 'Добавить', exact: true }).click()
    await expect(page.locator('.hero-row').filter({ hasText: 'Арина' })).toBeVisible()
    await expect(page.getByPlaceholder('Имя нового героя')).toHaveCount(0)
    await expect.poll(async () => (await aliveRows<any>(page, 'characters')).map((c) => c.name)).toContain('Арина')
  })

  test('a hero mention links to its scene and can be added to its cast explicitly', async ({ page }) => {
    const editor = await startStory(page)
    await editor.fill('Арина остановилась у двери. В руке она держала письмо.')
    await expect.poll(async () => (await aliveRows<any>(page, 'scenes'))[0]?.wordCount).toBeGreaterThan(0)
    await openTab(page, 'Герои')
    await page.getByRole('button', { name: 'Добавить героя' }).click()
    await page.getByPlaceholder('Имя нового героя').fill('Арина')
    await page.getByRole('button', { name: 'Добавить', exact: true }).click()
    await page.locator('.hero-row').filter({ hasText: 'Арина' }).click()
    const found = page.locator('.hero-profile .where-found')
    await found.locator(':scope > summary').click()
    await expect(found.locator('.wf-title')).toHaveText('Глава 1')
    await found.getByRole('button', { name: 'Добавить в состав сцены' }).click()
    await expect(found.getByText('В составе сцены')).toBeVisible()
    await found.locator('.wf-scene .link-plain').click()
    await expect(editor).toContainText('Арина остановилась у двери')
  })

  test('heroes are a compact list and only the selected hero exposes editable details', async ({ page }) => {
    await startStory(page)
    await openTab(page, 'Герои')
    for (const name of ['Арина', 'Макс', 'Наставник']) {
      await page.getByRole('button', { name: 'Добавить героя' }).click()
      await page.getByPlaceholder('Имя нового героя').fill(name)
      await page.getByRole('button', { name: 'Добавить', exact: true }).click()
    }
    await expect(page.locator('.hero-row')).toHaveCount(3)
    await expect(page.getByRole('textbox', { name: 'Имя героя' })).toHaveCount(0)
    await page.locator('.hero-row').filter({ hasText: 'Арина' }).click()
    await expect(page.getByRole('textbox', { name: 'Имя героя' })).toHaveValue('Арина')
    await expect(page.getByRole('textbox', { name: 'Имя героя' })).toHaveCount(1)
  })

  test('book parameters no longer occupy a bottom navigation slot', async ({ page }) => {
    await startStory(page)
    await expect(page.locator('.tabs').getByText('История', { exact: true })).toHaveCount(0)
    await page.getByRole('button', { name: /^Все истории ·/ }).click()
    await expect(page.getByRole('heading', { name: 'Истории' })).toBeVisible()
    await hold(page.locator('.story-title').first())
    await page.getByRole('button', { name: 'Параметры книги' }).click()
    await expect(page.locator('.book-page')).toBeVisible()
    await expect(page.locator('.book-hero')).toBeHidden()
    await expect(page.locator('.book-section-list > details')).toHaveCount(6)
    await expect(page.getByText('План', { exact: true })).toBeVisible()
    await page.getByText('Замысел', { exact: true }).click()
    const premise = page.getByRole('textbox', { name: 'О чём история' })
    await expect(premise).toBeVisible()
    await premise.fill('Героиня пытается вернуть украденную память')
    await premise.blur()
    await expect.poll(async () => (await aliveRows<any>(page, 'projects')).some((project) => project.premise === 'Героиня пытается вернуть украденную память')).toBe(true)
    await page.getByRole('button', { name: 'Закрыть настройки книги' }).click({ position: { x: 10, y: 10 } })
    await page.locator('summary', { hasText: 'О книге' }).click()
    const title = page.getByRole('textbox', { name: 'Название истории' })
    await title.fill('Новая книга')
    await title.blur()
    await expect.poll(async () => (await aliveRows<any>(page, 'projects')).some((project) => project.title === 'Новая книга')).toBe(true)
    await page.mouse.click(12, 12)
    await expect(page.getByRole('button', { name: 'Закрыть настройки книги' })).toBeHidden()
    await page.locator('.tabs-mobile > button').filter({ hasText: 'Заметки' }).click()
    await expect(page.getByRole('heading', { name: 'Заметки' })).toBeVisible()
  })

  test('the chapter picker opens on request and controls fit a narrow phone', async ({ page }) => {
    // Narrower than current iPhones: if it fits here, ordinary phones have room too.
    const viewport = { width: 320, height: 700 }
    await page.setViewportSize(viewport)
    await startStory(page)
    const documents = page.locator('.chapter-documents')
    await expect(documents).toBeHidden()
    await assertNoOverlap(page.locator('.write-top').getByRole('button'))
    await page.getByRole('button', { name: 'Главы', exact: true }).click()
    await expect(documents.getByRole('button', { name: 'Глава 1', exact: true })).toBeVisible()
    expect(await page.locator('body').evaluate((body) => body.scrollWidth)).toBeLessThanOrEqual(viewport.width)
    await assertNoOverlap(page.locator('.tabs-mobile > button'))
  })

  test('rewriting keeps the new page first and opens the old text as a bottom sheet', async ({ page }) => {
    const editor = await startStory(page)
    await editor.fill('Старый текст сцены.')
    await waitSaveTick(page)
    await page.locator('.write-top').getByRole('button', { name: 'Ещё' }).click()
    await page.getByRole('button', { name: 'Переписать' }).click()
    await page.getByRole('dialog', { name: 'Переписать сцену' }).getByRole('button', { name: 'С чистого листа' }).click()

    await expect(editor).toBeVisible()
    await expect(page.getByRole('button', { name: 'Было', exact: true })).toBeVisible()
    await expect(page.locator('.old-text')).toHaveCount(0)
    await page.getByRole('button', { name: 'Было', exact: true }).click()
    const old = page.getByRole('dialog', { name: 'Прежний текст сцены' })
    await expect(old).toContainText('Старый текст сцены')
    await expect(old.getByRole('button', { name: 'Готово, оставить новый' })).toBeDisabled()
    const box = await old.boundingBox()
    expect(box!.y).toBeGreaterThan(150)

    await old.getByRole('button', { name: 'скрыть' }).click()
    await editor.fill('Новая версия сцены.')
    await page.getByRole('button', { name: 'Было', exact: true }).click()
    await expect(old.getByRole('button', { name: 'Готово, оставить новый' })).toBeEnabled()
  })
})

test.describe('legacy board at narrow desktop widths', () => {
  test.beforeEach(async ({ page, isMobile }) => {
    test.skip(isMobile, 'desktop planning board')
    await page.setViewportSize({ width: 700, height: 812 })
  })

  test('a hero and a line typed inside a scene stay attached after Enter and reload', async ({ page }) => {
    await startStory(page)
    await openTab(page, 'Доска')
    const addScene = page.getByPlaceholder('Новая сцена').first()
    await addScene.fill('Сцена со связями')
    await addScene.press('Enter')
    const sheet = await openOnlySceneCard(page)

    const lines = sheet.locator('details.sheet-ref-fold').filter({ hasText: 'Линии' })
    await lines.locator('summary').click()
    await lines.getByRole('button', { name: '+ линия' }).click()
    await lines.getByPlaceholder('Название линии').fill('Расследование')
    await lines.getByPlaceholder('Название линии').press('Enter')
    await expect(lines.locator('.ref-chip.on').filter({ hasText: 'Расследование' })).toBeVisible()

    const people = sheet.locator('details.sheet-ref-fold').filter({ hasText: 'Герои' })
    await people.locator('summary').click()
    await people.getByRole('button', { name: '+ герой' }).click()
    await people.getByPlaceholder('Имя героя').fill('Арина')
    await people.getByPlaceholder('Имя героя').press('Enter')
    await expect(people.locator('.ref-chip.on').filter({ hasText: 'Арина' })).toBeVisible()

    await sheet.getByRole('button', { name: 'Готово', exact: true }).click()
    await page.reload()
    const reopened = await openOnlySceneCard(page)
    await expect(reopened.locator('summary').filter({ hasText: 'Линии' })).toContainText('Расследование')
    await expect(reopened.locator('summary').filter({ hasText: 'Герои' })).toContainText('Арина')

    const scenes = await aliveRows<any>(page, 'scenes')
    const characters = await aliveRows<any>(page, 'characters')
    const storyLines = await aliveRows<any>(page, 'lines')
    const scene = scenes.find((item) => item.title === 'Сцена со связями')
    expect(scene.characterIds).toEqual([characters.find((item) => item.name === 'Арина').id])
    expect(scene.lineIds).toEqual([storyLines.find((item) => item.name === 'Расследование').id])
  })

  test('holding a scene opens actions without a visible ellipsis, and duplication is undoable', async ({ page }) => {
    await startStory(page)
    await openTab(page, 'Доска')
    const add = page.getByPlaceholder('Новая сцена').first()
    await add.fill('Поворот сюжета')
    await add.press('Enter')
    await exposeSceneRows(page)
    const row = page.locator('.tl-scene').filter({ hasText: 'Поворот сюжета' })
    await expect(row).not.toContainText('⋯')
    await hold(row)
    const actions = page.getByRole('dialog', { name: 'Действия со сценой «Поворот сюжета»' })
    await expect(actions).toBeVisible()
    await expect(page.locator('.modal-back')).toHaveCount(0)
    const rowBox = await row.boundingBox()
    const actionBox = await actions.boundingBox()
    expect(actionBox!.y).toBeGreaterThanOrEqual(rowBox!.y)
    await actions.getByRole('button', { name: /Дублировать/ }).click()
    await expect.poll(async () => (await aliveRows<any>(page, 'scenes')).filter((scene) => scene.title.startsWith('Поворот сюжета')).length).toBe(2)
    await page.getByRole('button', { name: 'Отменить' }).click()
    await expect.poll(async () => (await aliveRows<any>(page, 'scenes')).filter((scene) => scene.title.startsWith('Поворот сюжета')).length).toBe(1)
  })

  test('a scene can be deleted directly from its phone sheet', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept())
    await startStory(page)
    await openTab(page, 'Доска')
    const add = page.getByPlaceholder('Новая сцена').first()
    await add.fill('Лишняя сцена')
    await add.press('Enter')
    const sheet = await openOnlySceneCard(page)
    await sheet.locator('details.sheet-more > summary').click()
    await sheet.getByRole('button', { name: 'Удалить сцену', exact: true }).click()
    await expect(sheet).toBeHidden()
    await expect.poll(async () => (await aliveRows<any>(page, 'scenes')).some((s) => s.title === 'Лишняя сцена')).toBe(false)
  })

  test('a scene can be deleted from the hold menu itself', async ({ page }) => {
    await startStory(page)
    await openTab(page, 'Доска')
    const add = page.getByPlaceholder('Новая сцена').first()
    await add.fill('Удалить удержанием')
    await add.press('Enter')
    await exposeSceneRows(page)
    const row = page.locator('.tl-scene').filter({ hasText: 'Удалить удержанием' })
    await hold(row)
    const actions = page.getByRole('dialog', { name: 'Действия со сценой «Удалить удержанием»' })
    await actions.getByRole('button', { name: 'Удалить сцену' }).click()
    await actions.getByRole('button', { name: 'Удалить', exact: true }).click()
    await expect(row).toHaveCount(0)
    await expect.poll(async () => (await aliveRows<any>(page, 'scenes')).some((s) => s.title === 'Удалить удержанием')).toBe(false)
  })

  test('a chapter has a touch menu and can be deleted', async ({ page }) => {
    page.on('dialog', (dialog) => void dialog.accept())
    await startStory(page)
    await openTab(page, 'Доска')
    await page.getByRole('button', { name: '+ Глава', exact: true }).click()
    const chapter = page.locator('.tl-chapter').filter({ hasText: 'Глава 2' }).locator('.tl-head')
    await expect(chapter).not.toContainText('⋯')
    await chapter.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 180, clientY: 300 })
    await page.waitForTimeout(480)
    await chapter.dispatchEvent('pointerup', { pointerType: 'touch', clientX: 180, clientY: 300 })
    const dialog = page.getByRole('dialog', { name: 'Действия с главой «Глава 2»' })
    await expect(page.locator('.modal-back')).toHaveCount(0)
    await dialog.getByRole('button', { name: 'Удалить главу' }).click()
    await dialog.getByRole('button', { name: 'Удалить', exact: true }).click()
    await expect(dialog).toBeHidden()
    await expect.poll(async () => (await aliveRows<any>(page, 'chapters')).filter((c) => !c.pool).length).toBe(1)
  })

  test('leaving a half-written scene does not create an accidental duplicate', async ({ page }) => {
    await startStory(page)
    await openTab(page, 'Доска')
    const before = (await aliveRows<any>(page, 'scenes')).length
    const add = page.getByPlaceholder('Новая сцена').first()
    await add.fill('Черновик, который пока не добавляем')
    await page.getByRole('button', { name: 'Герои', exact: true }).click()
    await expect.poll(async () => (await aliveRows<any>(page, 'scenes')).length).toBe(before)
  })
})

async function assertNoOverlap(locator: Locator) {
  const boxes = (await locator.evaluateAll((nodes) =>
    nodes
      .filter((node) => {
        const r = node.getBoundingClientRect()
        const style = getComputedStyle(node)
        return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
      })
      .map((node) => {
        const r = node.getBoundingClientRect()
        return { x: r.x, y: r.y, right: r.right, bottom: r.bottom, text: node.getAttribute('aria-label') || node.textContent || '' }
      }),
  )) as { x: number; y: number; right: number; bottom: number; text: string }[]
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      const overlaps = a.x < b.right - 1 && a.right > b.x + 1 && a.y < b.bottom - 1 && a.bottom > b.y + 1
      expect(overlaps, `«${a.text.trim()}» overlaps «${b.text.trim()}»`).toBe(false)
    }
  }
}
