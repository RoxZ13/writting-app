import { expect, test } from '@playwright/test'
import { openChapterProgress } from './helpers'

test('a new story opens a page you can type into, with typography', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Начать историю' }).click()
  await page.getByRole('button', { name: 'Писать главу' }).click()
  const editor = page.locator('.ProseMirror')
  await expect(editor).toBeVisible()
  await expect(page.locator('.scene-head-title')).toHaveCount(0)
  await expect(page.locator('.scene-head-chapter')).toHaveCount(0)
  await expect(page.locator('input[value="Первая сцена"]')).toHaveCount(0)
  await expect(page.locator('.chapter-hub-tool')).toContainText('Главы')
  await expect(page.locator('.volume-trigger')).toHaveCount(0)
  await editor.click()
  await page.keyboard.type('- Привет... "Тест" -- проверка')
  await expect(page.locator('.volume-trigger')).toHaveCount(0)
  const progress = await openChapterProgress(page)
  await expect(progress.getByRole('button', { name: 'Отметить главу готовой' })).toBeVisible()
  await progress.getByRole('button', { name: 'Закрыть', exact: true }).click()
  await expect(editor.locator('p').first()).toHaveText('— Привет… «Тест» — проверка')
})

test('a new author can start in Montage and sees the empty idea pool', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Начать историю' }).click()
  await expect(page.getByRole('button', { name: 'Писать главу' })).toBeVisible()
  await page.getByRole('button', { name: 'Разложить по сценам' }).click()
  await expect(page.getByRole('region', { name: 'Монтажная' })).toBeVisible()
  await expect(page.getByText('Пока без места', { exact: false }).first()).toBeVisible()
})
