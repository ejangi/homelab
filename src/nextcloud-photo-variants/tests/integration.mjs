// Run against a disposable sample folder on an existing Nextcloud instance.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright-core'

const base = process.env.NEXTCLOUD_BASE_URL?.replace(/\/$/, '')
  || `https://${process.env.N8N_HOST}/cloud`
const user = process.env.NEXTCLOUD_TEST_USER || 'admin'
const password = process.env.NEXTCLOUD_TEST_PASSWORD || process.env.NEXTCLOUD_ADMIN_PASSWORD
const samples = process.env.PHOTO_VARIANTS_SAMPLE_DIR
assert(password && samples, 'Set Nextcloud credentials and PHOTO_VARIANTS_SAMPLE_DIR')
const folder = 'Photos/Photo Variants Prototype'
const dav = `${base}/remote.php/dav/files/${encodeURIComponent(user)}`
const auth = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
const pathURL = (path) => `${dav}/${path.split('/').map(encodeURIComponent).join('/')}`
const sha = (data) => createHash('sha256').update(data).digest('hex')
const waitForVisibility = async (count) => {
  const deadline = Date.now() + 5000
  do {
    if ((await listing(true)).filter((file) => file.hidden).length === count) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  } while (Date.now() < deadline)
  assert.fail('App enable/disable state did not reach DAV within five seconds')
}
const manifest = JSON.parse(await readFile(`${samples}/verified-pairs.json`, 'utf8'))
assert.equal(manifest.version, 1)
const names = manifest.pairs.flatMap((pair) => [pair.original, pair.edited])
assert.equal(names.length, 4, 'Use exactly two sample pairs')
const originals = names.filter((name) => !name.includes('-edited.'))
const edits = names.filter((name) => name.includes('-edited.'))
assert.equal(originals.length, 2)
assert.equal(edits.length, 2)
const data = new Map(await Promise.all(names.map(async (name) => [name, await readFile(`${samples}/${name}`)])))
for (const pair of manifest.pairs) {
  assert.equal(sha(data.get(pair.original)), pair.original_sha256)
  assert.equal(sha(data.get(pair.edited)), pair.edited_sha256)
}
const control = 'prototype-unedited-control.PNG'
data.set(control, data.get(originals.find((name) => /\.png$/i.test(name))))

async function request(method, path, body, extra = {}, expected = [200, 201, 204, 207]) {
  const response = await fetch(pathURL(path), { method, headers: { Authorization: auth, ...extra }, body, signal: AbortSignal.timeout(45000) })
  assert(expected.includes(response.status), `${method} returned ${response.status}`)
  return response
}

async function listing(optIn, first = 0, limit = 200) {
  const marker = optIn ? '<nc:photo-variants-prefer-edited/>' : ''
  const xml = `<?xml version="1.0"?><d:searchrequest xmlns:d="DAV:" xmlns:nc="http://nextcloud.org/ns" xmlns:oc="http://owncloud.org/ns" xmlns:ns="https://github.com/icewind1991/SearchDAV/ns"><d:basicsearch><d:select><d:prop><d:displayname/><oc:fileid/><nc:hidden/>${marker}</d:prop></d:select><d:from><d:scope><d:href>${pathURL(folder)}</d:href><d:depth>infinity</d:depth></d:scope></d:from><d:where><d:not><d:eq><d:prop><d:getcontenttype/></d:prop><d:literal>httpd/unix-directory</d:literal></d:eq></d:not></d:where><d:orderby><d:order><d:prop><d:displayname/></d:prop><d:ascending/></d:order></d:orderby><d:limit><d:nresults>${limit}</d:nresults><ns:firstresult>${first}</ns:firstresult></d:limit></d:basicsearch></d:searchrequest>`
  const response = await fetch(`${base}/remote.php/dav/`, {
    method: 'SEARCH', headers: { Authorization: auth, 'Content-Type': 'application/xml' }, body: xml, signal: AbortSignal.timeout(45000),
  })
  const xmlBody = await response.text()
  assert.equal(response.status, 207, `DAV SEARCH must succeed: ${xmlBody.slice(0, 700)}`)
  return [...xmlBody.matchAll(/<d:response>([\s\S]*?)<\/d:response>/g)].map(([, block]) => ({
    name: block.match(/<d:displayname>([\s\S]*?)<\/d:displayname>/)?.[1],
    id: Number(block.match(/<oc:fileid>(\d+)<\/oc:fileid>/)?.[1]),
    hidden: /<nc:hidden>(true|1)<\/nc:hidden>/.test(block),
  }))
}

for (const path of ['Photos', folder]) {
  await request('MKCOL', path, undefined, {}, [201, 405])
}
for (const [name, bytes] of data) {
  await request('PUT', `${folder}/${name}`, bytes)
}
console.log('Uploaded two real original/edit pairs and one unedited control.')
for (const pair of manifest.pairs) {
  const args = ['compose', 'exec', '-T', '-u', 'www-data', 'nextcloud', 'php', 'occ',
    'photo-variants:pair', user, `${folder}/${pair.original}`, `${folder}/${pair.edited}`,
    pair.original_sha256, pair.edited_sha256]
  const badArgs = [...args]
  badArgs[badArgs.length - 1] = '0'.repeat(64)
  assert.throws(() => execFileSync('docker', badArgs, { stdio: ['ignore', 'pipe', 'pipe'] }), 'Reject a mismatched rendition before storing a pair')
  execFileSync('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] })
}
const ordinary = await listing(false)
const preferred = await listing(true)
assert.equal(ordinary.length, 5)
assert(ordinary.every((file) => !file.hidden), 'Ordinary DAV must expose all sample files')
assert.equal(preferred.length, 5, 'Do not remove records from paginated DAV results')
assert.deepEqual(preferred.filter((file) => file.hidden).map((file) => file.name).sort(), originals.sort())
const paged = []
for (let offset = 0; offset < 6; offset += 2) paged.push(...await listing(true, offset, 2))
assert.deepEqual(paged, preferred, 'Small pages must neither skip nor duplicate records')
for (const [name, bytes] of data) {
  const downloaded = Buffer.from(await (await request('GET', `${folder}/${name}`)).arrayBuffer())
  assert.equal(sha(downloaded), sha(bytes), 'Stored bytes must match the downloaded originals/edits')
}
console.log('PASS DAV opt-in, pagination, unpaired control, and byte-for-byte original access.')

const edited = edits[0]
const original = originals.find((name) => name.split('.')[0] === edited.split('-edited.')[0])
assert(original)
try {
  await request('PUT', `${folder}/${edited}`, Buffer.alloc(0))
  assert(!(await listing(true)).find((file) => file.name === original).hidden, 'Empty edit must reveal original')
} finally {
  await request('PUT', `${folder}/${edited}`, data.get(edited))
}
await request('MKCOL', `${folder}/counterpart-check`, undefined, {}, [201, 405])
let moved = false
try {
  await request('MOVE', `${folder}/${edited}`, undefined, { Destination: pathURL(`${folder}/counterpart-check/${edited}`), Overwrite: 'F' })
  moved = true
  assert(!(await listing(true)).find((file) => file.name === original).hidden, 'Moved edit must reveal original')
} finally {
  if (moved) await request('MOVE', `${folder}/counterpart-check/${edited}`, undefined, { Destination: pathURL(`${folder}/${edited}`), Overwrite: 'F' })
  await request('DELETE', `${folder}/counterpart-check`)
}
assert((await listing(true)).find((file) => file.name === original).hidden, 'Restored edit must hide original again')
console.log('PASS fallback for empty/moved counterparts and automatic recovery.')

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH || '/opt/brave.com/brave/brave',
  headless: true, args: ['--disable-dev-shm-usage'],
})
const page = await browser.newPage()
try {
  const appErrors = []
  page.on('pageerror', (error) => appErrors.push(error.message))
  await page.goto(`${base}/login`)
  await page.locator('input[name="user"]').fill(user)
  await page.locator('input[name="password"]').fill(password)
  await page.locator('button[type="submit"], input[type="submit"]').first().click()
  await page.waitForURL((url) => !url.pathname.endsWith('/login'), { timeout: 30000 })
  const searches = []
  page.on('request', (req) => { if (req.method() === 'SEARCH') searches.push(req.postData()) })
  await page.goto(`${base}/apps/photos/`)
  await page.waitForFunction(() => {
    const root = document.querySelector('#content-vue')?.__vue__
    const registry = window._nc_files_scope?.v4_0?.davProperties
    return root?.$store && registry?.includes('nc:photo-variants-prefer-edited')
  })
  await page.waitForFunction((expectedIds) => {
    const files = document.querySelector('#content-vue')?.__vue__?.$store?.state.files.files || {}
    return expectedIds.every((id) => files[id])
  }, preferred.filter((file) => !file.hidden).map((file) => file.id), { timeout: 30000 })
  const storedIds = await page.evaluate(() => Object.keys(document.querySelector('#content-vue').__vue__.$store.state.files.files).map(Number))
  for (const file of preferred) {
    assert.equal(storedIds.includes(file.id), !file.hidden, 'Photos store must contain edited renditions and omit originals')
  }
  assert(searches.length > 0 && searches.every((xml) => xml.includes('nc:hidden') && xml.includes('nc:photo-variants-prefer-edited')),
    'The first real Photos request must contain the opt-in properties')
  assert.deepEqual(appErrors, [], 'Photos must have no uncaught browser errors')
  const scripts = await page.locator('script[src]').evaluateAll((elements) => elements.map((el) => el.src))
  assert(scripts.findIndex((src) => src.includes('photo_variants/js/bootstrap')) < scripts.findIndex((src) => src.includes('photos-main')),
    'Bootstrap must precede Photos main')
  console.log('PASS actual browser login, first-request registration, script ordering, and Photos gallery store.')
  for (const file of preferred.filter((file) => !file.hidden)) {
    const preview = await page.request.get(`${base}/index.php/core/preview?fileId=${file.id}&x=256&y=256`)
    assert.equal(preview.status(), 200, 'Each preferred rendition must have a working thumbnail')
    assert(preview.headers()['content-type']?.startsWith('image/'))
  }
  assert(await page.locator('[data-test="media"] a.file').count() > 0, 'Gallery must render photo tiles')
  console.log('PASS rendered gallery tiles and thumbnails for both edited formats and the unedited control.')
  const toggle = (action) => execFileSync('docker', ['compose', 'exec', '-T', '-u', 'www-data', 'nextcloud', 'php', 'occ', `app:${action}`, 'photo_variants'], { stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    toggle('disable')
    await waitForVisibility(0)
    assert((await listing(true)).every((file) => !file.hidden), 'Disabling the app must restore all originals')
    await page.reload()
    await page.waitForFunction(() => document.querySelector('#content-vue')?.__vue__?.$store?.state.files.files)
    assert.equal(await page.locator('script[src*="photo_variants/js/bootstrap"]').count(), 0)
  } finally {
    toggle('enable')
  }
  await waitForVisibility(2)
  assert.equal((await listing(true)).filter((file) => file.hidden).length, 2, 'Re-enabling must preserve associations')
  console.log('PASS disable/re-enable rollback with associations preserved.')
} catch (error) {
  console.error('Browser diagnostics:', await page.evaluate(() => ({ title: document.title, ids: [...document.querySelectorAll('[id]')].map((el) => el.id).filter((id) => /content|photos/.test(id)), registry: window._nc_files_scope?.v4_0?.davProperties })))
  throw error
} finally {
  await browser.close()
}
