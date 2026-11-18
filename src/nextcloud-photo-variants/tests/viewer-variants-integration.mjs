import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
const fixture = JSON.parse(await readFile(process.env.PHOTO_VARIANTS_REVIEW_FIXTURE, 'utf8'))
const base = `https://${process.env.N8N_HOST}/cloud`
const browser = await chromium.launch({ executablePath: '/opt/brave.com/brave/brave', headless: true, args: ['--disable-dev-shm-usage'] })
const page = await browser.newPage()
const errors = []; page.on('pageerror', error => errors.push(error.message))
try {
  await page.goto(`${base}/login`)
  await page.locator('input[name="user"]').fill('admin')
  await page.locator('input[name="password"]').fill(process.env.NEXTCLOUD_ADMIN_PASSWORD)
  await page.locator('button[type="submit"], input[type="submit"]').first().click()
  await page.waitForURL(url => !url.pathname.endsWith('/login'))
  await page.goto(`${base}/apps/photos/`)
  await page.waitForFunction(id => document.querySelector('#content-vue')?.__vue__?.$store?.state.files.files[id], fixture.ids[0], { timeout: 45000 })
  // Open the real Viewer service with the file already returned by Photos.
  // The admin account's saved timeline scope excludes this disposable folder.
  await page.evaluate(id => {
    const file = document.querySelector('#content-vue').__vue__.$store.state.files.files[id]
    const info = { fileid: file.fileid, basename: file.basename, filename: file.path,
      mime: file.mime, mtime: file.mtime, ownerId: file.owner, source: file.source,
      hasPreview: true, etag: file.attributes.etag, permissions: 'RGDNVW',
      previewUrl: `${window.location.origin}/cloud/index.php/core/preview?fileId=${id}&x=1600&y=1600&a=1` }
    window.OCA.Viewer.open({ fileInfo: info, list: [info] })
  }, fixture.ids[0])
  await page.locator('#viewer').getByRole('button', { name: 'View variants · 2', exact: true }).click()
  let panel = page.getByRole('dialog', { name: 'Photo variants', exact: true })
  await panel.locator('.pv-photo').nth(1).waitFor()
  await page.keyboard.press('Escape')
  await panel.waitFor({ state: 'detached' })
  assert.ok(await page.locator('#viewer').isVisible(), 'Closing stack must retain Photos viewer')
  await page.keyboard.press('Escape')
  await page.goto(`${base}/apps/memories/folders/${fixture.folder.split('/').map(encodeURIComponent).join('/')}/Originals`)
  await page.locator('.img-outer').filter({ has: page.locator(`.memories-thumb-${fixture.ids[0]}`) }).click({ timeout: 45000 })
  await page.locator('.memories-viewer.fully-opened').getByRole('button', { name: 'View variants · 2', exact: true }).click()
  panel = page.getByRole('dialog', { name: 'Photo variants', exact: true })
  await panel.locator('.pv-photo').nth(1).waitFor()
  await panel.getByRole('button', { name: 'Close', exact: true }).click()
  await panel.waitFor({ state: 'detached' })
  assert.ok(await page.locator('.memories-viewer.fully-opened').isVisible(), 'Closing stack must retain Memories viewer')
  assert.deepEqual(errors, [])
  console.log('PASS Photos and Memories View variants controls, confirmed members, Escape handling and return to existing viewer')
} catch (error) {
  console.error(await page.evaluate(id => {
    const file = document.querySelector('#content-vue')?.__vue__?.$store?.state.files.files[id]
    return { fixtureFile: file ? { id: file.fileid, hidden: file.hidden, filename: file.filename, basename: file.basename, metadata: file.metadata } : null,
      fixtureLinks: [...document.querySelectorAll('a[href]')].map(a => a.getAttribute('href')).filter(href => href.includes('original.png')),
      fileTiles: document.querySelectorAll('a.file').length }
  }, fixture.ids[0]))
  throw error
} finally { await browser.close() }
