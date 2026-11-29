import { expect, test, type Locator } from '@playwright/test'
import type { Chapter, Note, Project, Scene } from '../src/db/db'
import { aliveRows, startStory } from './helpers'

type EditorElement = HTMLElement & { editor: { state: { selection: { head: number } }; commands: { setTextSelection: (position: number) => boolean } } }

async function setCaret(editor: Locator, position: number) {
  await editor.evaluate((element: EditorElement, position) => element.editor.commands.setTextSelection(position), position)
}

test('opening a book resumes the last edit, even after browsing another chapter and visiting the plot', async ({ page, isMobile }) => {
  const editor = await startStory(page)
  await editor.fill('Алиса нашла письмо.')
  await setCaret(editor, 7)
  await page.keyboard.insertText(' утром')
  await expect(editor.locator('p').first()).toHaveText('Алиса  утромнашла письмо.')
  const chaptersLink = page.getByRole('button', { name: 'Главы', exact: true })
  await chaptersLink.click()
  const [project] = await aliveRows<Project>(page, 'projects')
  expect(project.lastWriting?.position).toBe(13)
  await expect(page.getByRole('button', { name: /Продолжить писать/ })).toContainText('Глава 1')
  await page.getByRole('button', { name: '+ Глава', exact: true }).click()
  await page.getByRole('textbox', { name: 'Название главы' }).fill('Улица')
  await page.getByRole('button', { name: 'Открыть черновик' }).click()
  await expect(editor).toBeVisible()
  await expect(editor).not.toContainText('Алиса')
  await chaptersLink.click()
  if (!isMobile) {
    await page.getByRole('button', { name: 'Доска сюжета' }).click()
    await expect(page.getByRole('region', { name: 'Монтажная' })).toBeVisible()
  }
  await page.locator('.project-home').click()
  await expect(page.getByRole('heading', { name: 'Истории' })).toBeVisible()
  await expect(page.locator('.lib-back, .app-header')).toHaveCount(0)
  await page.locator('.story-title').first().click()
  await expect(editor).toContainText('Алиса')
  await expect.poll(() => editor.evaluate((element: EditorElement) => element.editor.state.selection.head)).toBe(13)
})

test('notes can be sorted into a chapter, then inserted at the cursor as plain text', async ({ page, isMobile }) => {
  const editor = await startStory(page)
  await editor.fill('Лево Право')
  await page.getByRole('button', { name: '+ Заметка', exact: true }).click()
  const capture = page.getByRole('dialog', { name: 'Быстрая заметка' })
  await expect(capture.getByRole('textbox')).toHaveCount(1)
  const phrase = '<луна>'
  await capture.getByRole('textbox', { name: 'Текст заметки' }).fill(phrase)
  await capture.getByRole('button', { name: 'Во входящие' }).click()
  await expect(capture).toBeHidden()
  await page.getByRole('button', { name: 'Главы', exact: true }).click()
  await expect(page.locator('.chapter-document-preview').first()).toContainText('Лево Право')
  if (isMobile) {
    await page.locator('.tabs-mobile').getByText('Заметки', { exact: true }).click()
    await page.getByRole('button', { name: 'Разложить по главам' }).click()
  } else await page.getByRole('button', { name: 'Разобрать заметки' }).click()
  const unfiled = page.getByRole('region', { name: 'Входящие', exact: true })
  const chapter = page.getByRole('region', { name: 'Глава 1', exact: true })
  const note = unfiled.locator('.desk-note').filter({ hasText: phrase })
  if (isMobile) {
    await note.getByRole('button', { name: 'Куда?' }).click()
    const move = page.getByRole('dialog', { name: 'Переместить заметку' })
    const option = move.getByRole('radio', { name: 'Глава 1' })
    await expect(option.locator('..')).toContainText('Лево Право')
    await option.check()
    await move.getByRole('button', { name: 'Переместить', exact: true }).click()
  } else {
    await note.dragTo(chapter)
  }
  await expect(chapter.locator('.desk-note')).toContainText(phrase)
  await expect(unfiled.locator('.desk-note')).toHaveCount(0)
  await page.getByRole('button', { name: '← Главы' }).click()
  await page.getByRole('button', { name: 'Глава 1', exact: true }).click()
  await expect(editor).toHaveText('Лево Право')
  await page.getByRole('button', { name: /Заметки к главе/ }).click()
  if (isMobile) await editor.tap()
  await setCaret(editor, 6)
  await page.getByRole('button', { name: 'Вставить в текст' }).click()
  await expect(editor).toHaveText('Лево <луна>Право')
  await expect(page.getByText('Вставлено в текст', { exact: true }).first()).toBeVisible()
  const [saved] = await aliveRows<Note>(page, 'notes')
  const [firstChapter] = await aliveRows<Chapter>(page, 'chapters')
  expect(saved).toMatchObject({ text: phrase, chapterIds: [firstChapter.id], used: true })
  await page.reload()
  await expect(editor).toHaveText('Лево <луна>Право')
})

test('phone chapters show their position, allow a document move and remember a finished chapter', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone layout')
  const editor = await startStory(page)
  await page.evaluate(() => document.documentElement.style.setProperty('--app-safe-top', '61px'))
  await expect(page.locator('.write-top').getByRole('button', { name: 'Главы', exact: true })).toHaveCount(0)
  const chapters = page.locator('.tabs-mobile').getByRole('button', { name: 'Главы', exact: true })
  await expect(chapters).toBeVisible()
  await expect(page.locator('.tabs-mobile').getByRole('button', { name: 'Сюжет' })).toHaveCount(0)
  await editor.fill('Первая строка.')
  await chapters.tap()

  const first = page.getByRole('region', { name: 'Глава 1', exact: true })
  await first.getByRole('button', { name: 'Новый документ в «Глава 1»' }).tap()
  await editor.fill('Текст для переноса.')
  await chapters.tap()
  const add = async (title: string) => {
    await page.getByRole('button', { name: '+ Глава', exact: true }).tap()
    await page.getByLabel('Название главы').fill(title)
    await page.getByRole('button', { name: 'Открыть черновик' }).tap()
    await expect(editor).toBeVisible()
    await chapters.tap()
  }
  await add('Улица')
  await add('Глава 9')
  await expect(page.getByRole('region', { name: 'Глава 3', exact: true })).toBeVisible()
  const source = first.getByRole('button', { name: 'Сцена 2', exact: true })
  const second = page.getByRole('region', { name: 'Глава 2 · Улица', exact: true })
  await expect(source.locator('.chapter-document-head')).toHaveText('Глава 1')
  await expect(source).toHaveCSS('user-select', 'none')
  const hold = async () => {
    await source.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 90, clientY: 300 })
    const dialog = page.getByRole('dialog', { name: 'Документ «Сцена 2»' })
    await expect(dialog).toBeVisible()
    await source.dispatchEvent('pointerup', { pointerType: 'touch', clientX: 90, clientY: 300 })
    return dialog
  }

  let dialog = await hold()
  await dialog.getByRole('button', { name: 'Редактировать карточку' }).tap()
  await dialog.getByLabel('Описание').fill('Описание переезда')
  await dialog.getByRole('button', { name: 'Сохранить' }).tap()
  await expect(dialog).toBeHidden()

  dialog = await hold()
  await dialog.getByRole('button', { name: 'Перенести', exact: true }).tap()
  await dialog.getByLabel('Куда').selectOption({ label: 'Глава 2 · Улица' })
  await dialog.getByLabel('Место').selectOption({ label: 'Перед «Сцена 1»' })
  await dialog.getByRole('button', { name: 'Перенести', exact: true }).tap()
  const moved = second.getByRole('button', { name: 'Сцена 1', exact: true })
  await expect(moved).toContainText('Текст для переноса.')
  await expect(moved.locator('.chapter-document-head')).toHaveText('Глава 2 · Улица')
  await expect(first.getByRole('button', { name: 'Сцена 2', exact: true })).toHaveCount(0)
  expect((await aliveRows<Scene>(page, 'scenes')).find((scene) => scene.goal === 'Описание переезда')?.order).toBe(0)

  await first.getByRole('button', { name: 'Действия с главой «Глава 1»' }).tap()
  await first.getByRole('button', { name: 'Отметить главу дописанной' }).tap()
  await expect(first).toHaveAttribute('data-draft-complete', 'true')
  await expect(page.locator('.document-tally')).toHaveText('1 из 3 дописано')
  await page.goto('/#/board')
  await expect(page).toHaveURL(/#\/chapters$/)
  await expect(page.getByRole('region', { name: 'Монтажная' })).toHaveCount(0)
  await expect(first).toHaveAttribute('data-draft-complete', 'true')
})

test('chapter title sits next to the document icon and the storage badge explains itself', async ({ page, isMobile }) => {
  const editor = await startStory(page)
  if (isMobile) await expect(editor).toHaveCSS('user-select', 'text')
  await page.locator('.data-safety').click()
  const status = page.getByRole('dialog', { name: 'Синхронизация' })
  await expect(status).toContainText('Сохранено')
  await status.getByRole('button', { name: 'Готово', exact: true }).click()
  await editor.fill('Первая строка главы.')
  await page.getByRole('button', { name: 'Главы', exact: true }).click()
  const chapter = page.getByRole('button', { name: 'Глава 1', exact: true })
  await expect(chapter.locator('.chapter-document-head')).toHaveText('Глава 1')
  await expect(chapter.locator('.chapter-document-preview > p')).toHaveText('Первая строка главы.')
})
