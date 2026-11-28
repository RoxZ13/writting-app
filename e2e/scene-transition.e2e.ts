import { expect, test, type Page } from '@playwright/test'
import type { Chapter, Note, Scene } from '../src/db/db'
import { aliveRows, openWorkspaceTab } from './helpers'
import { asFile, smallBook } from './volume-helpers'

async function openTransition(page: Page, mobile: boolean, chapterTitle: string) {
  if (mobile) {
    const chapter = page.locator('.tl-chapter').filter({ has: page.getByText(chapterTitle, { exact: true }) })
    const heading = chapter.locator('.tl-head')
    if (await heading.getAttribute('aria-expanded') === 'false') await heading.click()
    const card = chapter.locator('.tl-scene').first()
    await card.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 180, clientY: 300 })
    const actions = page.getByRole('dialog', { name: /Действия со сценой/ })
    await expect(actions).toBeVisible()
    await card.dispatchEvent('pointerup', { pointerType: 'touch', clientX: 180, clientY: 300 })
    await actions.getByRole('button', { name: 'Придумать переход' }).click()
  } else {
    await page.locator('article.card-scene').first().click()
    const scene = page.getByRole('dialog', { name: 'Сцена', exact: true })
    await scene.locator('.sheet-more > summary').click()
    await scene.getByRole('button', { name: 'Придумать переход' }).click()
  }
  const transition = page.getByRole('dialog', { name: 'Придумать переход' })
  await expect(transition).toBeVisible()
  return transition
}

test('a board transition saves ideas as a question or inserts the chosen scene with undo', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 375, height: 812 })
  await page.addInitScript(() => localStorage.setItem('manuscript.boardView', 'columns'))
  await page.goto('/')
  await page.locator('input[type="file"][accept*="docx"]').setInputFiles(asFile('small.txt', smallBook().text))
  await page.getByRole('dialog', { name: 'Импорт истории' }).getByRole('button', { name: 'Импортировать' }).click()
  await expect(page.locator('.ProseMirror')).toBeVisible()
  await page.waitForURL((url) => url.hash.startsWith('#/text'))
  await openWorkspaceTab(page, 'Доска')
  const [chapter] = (await aliveRows<Chapter>(page, 'chapters')).filter((item) => !item.pool).sort((a, b) => a.order - b.order)
  const order = async () => (await aliveRows<Scene>(page, 'scenes')).filter((item) => item.chapterId === chapter.id).sort((a, b) => a.order - b.order)
  const original = await order()
  const [, second] = original

  let dialog = await openTransition(page, isMobile, chapter.title)
  await dialog.getByRole('combobox', { name: 'Вторая сцена' }).selectOption(second.id)
  await dialog.getByRole('textbox', { name: 'Описание перехода' }).fill('Свидетель меняет показания')
  await dialog.getByRole('button', { name: 'Сохранить вопрос' }).click()
  await expect(dialog).toBeHidden()
  expect((await aliveRows<Note>(page, 'notes')).some((note) => note.kind === 'question' && note.text.includes('Свидетель меняет показания'))).toBe(true)

  dialog = await openTransition(page, isMobile, chapter.title)
  await dialog.getByRole('combobox', { name: 'Вторая сцена' }).selectOption(second.id)
  await dialog.getByRole('textbox', { name: 'Описание перехода' }).fill('Свидетель меняет показания')
  await dialog.getByRole('button', { name: '+ Ещё вариант' }).click()
  const title = 'Героиня находит второе письмо'
  await dialog.getByRole('textbox', { name: 'Описание варианта 2' }).fill(title)
  await expect(dialog.getByRole('checkbox', { name: 'Поставить перед второй сценой' })).toBeChecked()
  await dialog.getByRole('button', { name: 'Создать сцену' }).click()
  await expect(dialog).toBeHidden()
  const inserted = await order()
  expect(inserted[1].title).toBe(title)
  expect(inserted[2].id).toBe(second.id)
  await page.getByRole('status').getByRole('button', { name: 'Отменить' }).click()
  await expect.poll(async () => (await order()).map((scene) => scene.id)).toEqual(original.map((scene) => scene.id))
})
