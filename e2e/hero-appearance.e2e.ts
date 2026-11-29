import { expect, test } from '@playwright/test'
import { aliveRows, openWorkspaceTab, startStory } from './helpers'
import type { Character } from '../src/db/db'

test('a hero keeps an appearance and a portrait, then returns to an initial when the portrait is removed', async ({ page, isMobile }) => {
  await startStory(page)
  await openWorkspaceTab(page, 'Герои')
  await page.getByRole('button', { name: 'Добавить героя' }).click()
  await page.getByPlaceholder('Имя нового героя').fill('Арина')
  await page.getByRole('button', { name: 'Добавить', exact: true }).click()
  const row = page.getByRole('button', { name: 'Арина', exact: true })
  await row.click()
  const profile = page.locator('.hero-profile')
  const appearance = profile.getByLabel('Описание внешности')
  await appearance.fill('Серый плащ, шрам у левого виска.')
  await appearance.blur()
  await profile.locator('input[type=file]').setInputFiles('public/icon-192.png')
  await expect(profile.locator('.avatar img')).toHaveAttribute('src', /^data:image\/jpeg;base64,/)
  if (isMobile) await page.getByRole('button', { name: '← Все герои' }).click()
  await expect(page.locator('.hero-row img')).toBeVisible()
  const [stored] = await aliveRows<Character>(page, 'characters')
  expect(stored).toMatchObject({ name: 'Арина', appearance: 'Серый плащ, шрам у левого виска.' })
  await page.reload()
  if (!(await appearance.isVisible())) await row.click()
  await expect(appearance).toHaveValue('Серый плащ, шрам у левого виска.')
  await profile.getByRole('button', { name: 'Убрать портрет' }).click()
  await expect(profile.locator('.avatar img')).toHaveCount(0)
  await expect(profile.locator('.avatar')).toHaveText('А')
})
