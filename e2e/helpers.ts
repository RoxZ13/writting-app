import { expect, type Page } from '@playwright/test'

/** Raw rows of one IndexedDB table, read straight from the browser (no Dexie needed in the test). */
export async function dbAll<T = any>(page: Page, table: string): Promise<T[]> {
  return page.evaluate(
    (table) =>
      new Promise<any[]>(async (resolve, reject) => {
        const names = ((await indexedDB.databases?.()) ?? []).map((d) => d.name ?? '')
        const name = names.find((n) => n === 'manuscript') ?? names.find((n) => n.includes('manuscript')) ?? 'manuscript'
        const open = indexedDB.open(name)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          try {
            const rq = db.transaction(table, 'readonly').objectStore(table).getAll()
            rq.onsuccess = () => {
              db.close()
              resolve(rq.result)
            }
            rq.onerror = () => {
              db.close()
              reject(rq.error)
            }
          } catch (e) {
            db.close()
            reject(e)
          }
        }
      }),
    table,
  )
}

export const aliveRows = async <T extends { deleted?: boolean }>(page: Page, table: string) =>
  (await dbAll<T>(page, table)).filter((r) => !r.deleted)

/** Plain text of a TipTap JSON document: paragraphs joined by a newline. */
export function docText(content: any): string {
  const walk = (n: any): string => {
    if (!n) return ''
    if (typeof n.text === 'string') return n.text
    const inner = (n.content ?? []).map(walk)
    return n.type === 'doc' ? inner.join('\n') : inner.join('')
  }
  return walk(content)
}

/** Open the app on an empty database, press «Начать историю», wait for the editor. Returns the editor locator. */
export async function startStory(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Начать историю' }).click()
  await page.getByRole('button', { name: 'Писать главу' }).click()
  const editor = page.locator('.ProseMirror')
  await expect(editor).toBeVisible()
  // The editor appears as soon as the story exists, while «create» is still finishing and then calls go('#/text'):
  // wait for that, or a quick click on a tab gets overridden by it.
  await page.waitForFunction(() => location.hash.startsWith('#/text'))
  return editor
}

export async function openChapterPlan(page: Page) {
  const shortcut = page.locator('.plan-tool')
  if (await shortcut.isVisible()) {
    await shortcut.click()
  } else {
    await page.locator('.write-top').getByRole('button', { name: 'Ещё', exact: true }).click()
    await page.getByRole('button', { name: 'О главе', exact: true }).click()
  }
  const plan = page.getByRole('region', { name: 'О главе', exact: true })
  await expect(plan).toBeVisible()
  return plan
}

export async function openWorkspaceTab(page: Page, name: 'Текст' | 'Доска' | 'Герои' | 'Заметки') {
  const label = name === 'Доска' ? /^(Доска|Сюжет)$/ : new RegExp(`^${name}(?:$|[0-9 ])`)
  const button = page.locator('.tabs:visible').getByRole('button', { name: label })
  if (await button.isVisible()) {
    await button.click()
    return
  }
  const plot = page.locator('.write-plot-tool:visible')
  if (name === 'Доска' && await plot.isVisible()) {
    await plot.click()
    return
  }
  const menu = page.locator('.write-menu')
  const more = page.locator('.write-top').getByRole('button', { name: 'Ещё', exact: true })
  await more.click()
  await menu.getByRole('button', { name: label }).click()
}

export async function openChapterProgress(page: Page) {
  await page.locator('.write-top').getByRole('button', { name: 'Ещё', exact: true }).click()
  await page.getByRole('button', { name: 'Объём и готовность', exact: true }).click()
  const panel = page.getByRole('dialog', { name: 'Объём текста' })
  await expect(panel).toBeVisible()
  return panel
}

export async function setChapterMaximum(page: Page, max?: number) {
  const panel = await openChapterProgress(page)
  await panel.getByRole('button', { name: 'Цели', exact: true }).click()
  const goals = page.getByRole('dialog', { name: 'Цели книги и главы' })
  const field = goals.locator('details').filter({ hasText: 'Общий ориентир главы' }).getByLabel('Максимум, знаков')
  if (!(await field.isVisible())) await goals.getByText('Общий ориентир главы', { exact: true }).click()
  await field.fill(max === undefined ? '' : String(max))
  await field.blur()
  await goals.getByRole('button', { name: 'Закрыть цели' }).click()
  await panel.getByRole('button', { name: 'Закрыть', exact: true }).click()
}

/** Click into the editor and type with the real keyboard. */
export async function typeInEditor(page: Page, text: string, opts: { end?: boolean } = {}) {
  const editor = page.locator('.ProseMirror')
  await editor.click()
  if (opts.end) await page.keyboard.press('Control+End')
  await page.keyboard.type(text)
}

/** The "saved" tick next to the editor: no «Сохраняю…» any more. */
export async function waitSaveTick(page: Page) {
  await expect(page.locator('.save-state')).not.toHaveClass(/busy/, { timeout: 10_000 })
}

/** All scene texts currently in IndexedDB, joined (alive only). */
export async function allTexts(page: Page): Promise<{ id: string; text: string }[]> {
  const rows = await aliveRows<any>(page, 'texts')
  return rows.map((r) => ({ id: r.id, text: docText(r.content) }))
}

/** Poll IndexedDB until some scene text contains `needle`. */
export async function waitTextInDb(page: Page, needle: string, timeout = 10_000) {
  await expect
    .poll(async () => (await allTexts(page)).some((t) => t.text.includes(needle)), { timeout, message: `«${needle}» is in IndexedDB texts` })
    .toBe(true)
}

/** Id of the first alive scene of the (only) story. */
export async function firstSceneId(page: Page): Promise<string> {
  const scenes = (await aliveRows<any>(page, 'scenes')).sort((a, b) => a.order - b.order)
  return scenes[0].id
}

export const wordsIn = (s: string) => (s.match(/[\p{L}\p{N}]+/gu) ?? []).length
