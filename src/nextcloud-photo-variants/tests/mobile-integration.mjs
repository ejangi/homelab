// Exercise real authenticated DAV SEARCH, pagination and Files requests.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const base = process.env.NEXTCLOUD_BASE_URL?.replace(/\/$/, '') || `https://${process.env.N8N_HOST}/cloud`
const user = process.env.NEXTCLOUD_TEST_USER || 'admin'
const password = process.env.NEXTCLOUD_TEST_PASSWORD || process.env.NEXTCLOUD_ADMIN_PASSWORD
assert(password && process.env.PHOTO_VARIANTS_SAMPLE_DIR)
const folder = 'Photos/Photo Variants Prototype'
const ua = 'Mozilla/5.0 (iOS) Nextcloud-iOS/35.2.2'
const auth = `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
const fixture = (await readFile(new URL('./fixtures/ios-media-search.xml', import.meta.url), 'utf8')).replace('TEST_USER', user)
const manifest = JSON.parse(await readFile(`${process.env.PHOTO_VARIANTS_SAMPLE_DIR}/verified-pairs.json`, 'utf8'))
const originals = manifest.pairs.map((pair) => pair.original)
const expected = [...manifest.pairs.map((pair) => pair.edited), 'prototype-unedited-control.PNG'].sort()
const occ = (...args) => execFileSync('docker', ['compose', 'exec', '-T', '-u', 'www-data', 'nextcloud', 'php', 'occ', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const previous = occ('config:app:get', 'photo_variants', 'ios_media_scopes')
const configured = JSON.parse(previous || '{}')
const setScopes = (scopes) => occ('config:app:set', 'photo_variants', 'ios_media_scopes', '--value', JSON.stringify(scopes))
const url = (path) => `${base}/remote.php/dav/files/${encodeURIComponent(user)}/${path.split('/').map(encodeURIComponent).join('/')}`
const names = (xml) => [...xml.matchAll(/<d:response>([\s\S]*?)<\/d:response>/g)].map(([, block]) => {
  const href = block.match(/<d:href>([\s\S]*?)<\/d:href>/)[1]
  return decodeURIComponent(href.replace(/&amp;/g, '&').split('/').filter(Boolean).at(-1))
})
async function search(body = fixture, agent = ua, headers = {}) {
  const response = await fetch(`${base}/remote.php/dav/`, { method: 'SEARCH', body,
    headers: { Authorization: auth, 'Content-Type': 'application/xml', 'User-Agent': agent, ...headers }, signal: AbortSignal.timeout(45000) })
  const xml = await response.text()
  assert.equal(response.status, 207, `SEARCH failed: ${xml.slice(0, 600)}`)
  return { names: names(xml), headers: response.headers }
}
async function fileRequest(method, path, body, headers = {}, allowed = [200, 201, 204, 207]) {
  const response = await fetch(url(path), { method, body,
    headers: { Authorization: auth, 'User-Agent': ua, ...headers }, signal: AbortSignal.timeout(45000) })
  assert(allowed.includes(response.status), `${method} failed: ${response.status}`)
  return response
}
async function waitForPolicy(mode) {
  const deadline = Date.now() + 5000
  do {
    const result = await search()
    if (result.headers.get('x-photo-variants-media') === mode) return result
    await new Promise((resolve) => setTimeout(resolve, 100))
  } while (Date.now() < deadline)
  assert.fail(`Mobile policy did not reach ${mode}`)
}
try {
  const disabled = { ...configured }; delete disabled[user]
  setScopes(disabled)
  assert.equal((await waitForPolicy('disabled')).names.length, 5, 'Disabled accounts must not be filtered')
  setScopes({ ...configured, [user]: [folder] })
  const preferred = await waitForPolicy('applied')
  assert.equal(preferred.headers.get('x-photo-variants-media'), 'applied')
  assert.deepEqual(preferred.names.sort(), expected, 'Native Media must show edits and unpaired originals')
  assert.equal((await search(fixture, 'ordinary-webdav-test')).names.length, 5, 'Other clients must not be filtered')
  for (const parent of ['/Photos', '/']) {
    const result = await search(fixture.replace('/Photos/Photo Variants Prototype', parent))
    assert.equal(result.headers.get('x-photo-variants-media'), 'applied', 'Ancestor Media searches must apply the scoped index')
    for (const original of originals) assert(!result.names.includes(original), 'Ancestor searches must exclude scoped originals')
    for (const edited of expected) assert(result.names.includes(edited), 'Ancestor searches must retain edits and unpaired files')
  }
  assert.equal((await search(fixture.replaceAll('d:gte', 'd:gt'))).names.length, 5, 'Other search shapes must not be filtered')
  const paged = []
  for (let offset = 0; offset < 3; offset++) {
    const body = fixture.replace('<d:nresults>200</d:nresults>', '<d:nresults>1</d:nresults>').replace('<ns:firstresult>0</ns:firstresult>', `<ns:firstresult>${offset}</ns:firstresult>`)
    const page = await search(body)
    assert.equal(page.names.length, 1, 'Filtering must happen before the XML limit')
    paged.push(...page.names)
  }
  assert.deepEqual(paged.sort(), expected)
  const cacheHeaders = { 'X-NC-Paginate': 'true', 'X-NC-Paginate-Count': '1', 'X-NC-Paginate-Offset': '0' }
  const unfiltered = await search(fixture, 'ordinary-webdav-test', cacheHeaders)
  const oldToken = unfiltered.headers.get('x-nc-paginate-token')
  assert(oldToken, 'Create an unfiltered cache snapshot')
  const filteredPages = []
  for (let offset = 0; offset < 3; offset++) {
    const page = await search(fixture, ua, { ...cacheHeaders, 'X-NC-Paginate-Offset': String(offset), 'X-NC-Paginate-Token': oldToken })
    assert.equal(page.names.length, 1, 'Header pagination must count only preferred results')
    filteredPages.push(...page.names)
  }
  assert.deepEqual(filteredPages.sort(), expected, 'An old unfiltered token must not restore originals')
  const listing = await fileRequest('PROPFIND', folder, '<d:propfind xmlns:d="DAV:"><d:prop><d:getcontenttype/></d:prop></d:propfind>', { Depth: '1', 'Content-Type': 'application/xml' })
  const files = names(await listing.text())
  for (const original of originals) assert(files.includes(original), 'Files must still list originals')
  for (const pair of manifest.pairs) {
    const bytes = Buffer.from(await (await fileRequest('GET', `${folder}/${pair.original}`)).arrayBuffer())
    assert.equal(createHash('sha256').update(bytes).digest('hex'), pair.original_sha256)
  }
  const outside = 'Photos/Photo Variants Outside Scope'
  const outsidePair = manifest.pairs[1]
  await fileRequest('MKCOL', outside, undefined, {}, [201, 405])
  const relocated = []
  try {
    for (const name of [outsidePair.original, outsidePair.edited]) {
      await fileRequest('MOVE', `${folder}/${name}`, undefined, { Destination: url(`${outside}/${name}`), Overwrite: 'F' })
      relocated.push(name)
    }
    const broader = await search(fixture.replace('/Photos/Photo Variants Prototype', '/Photos'))
    for (const name of relocated) assert(broader.names.includes(name), 'A valid pair outside the opted-in folder must remain fully visible')
    assert(!broader.names.includes(originals[0]), 'The in-scope original must still be excluded')
  } finally {
    for (const name of relocated.reverse()) {
      await fileRequest('MOVE', `${outside}/${name}`, undefined, { Destination: url(`${folder}/${name}`), Overwrite: 'F' })
    }
    await fileRequest('DELETE', outside)
  }
  assert.deepEqual((await search()).names.sort(), expected)
  console.log('PASS scoped iOS Media filtering, other clients/searches, XML/header pagination, old-token isolation, Files listing and original downloads.')
  const pair = manifest.pairs[0]
  const bytes = await readFile(`${process.env.PHOTO_VARIANTS_SAMPLE_DIR}/${pair.edited}`)
  try {
    await fileRequest('PUT', `${folder}/${pair.edited}`, Buffer.alloc(0))
    assert((await search()).names.includes(pair.original), 'Empty edit must immediately reveal its original')
  } finally {
    await fileRequest('PUT', `${folder}/${pair.edited}`, bytes)
  }
  assert(!(await search()).names.includes(pair.original))
  await fileRequest('MKCOL', `${folder}/mobile-check`, undefined, {}, [201, 405])
  let moved = false
  try {
    await fileRequest('MOVE', `${folder}/${pair.edited}`, undefined, { Destination: url(`${folder}/mobile-check/${pair.edited}`), Overwrite: 'F' })
    moved = true
    assert((await search()).names.includes(pair.original), 'Moving the edit must reveal its original')
  } finally {
    if (moved) await fileRequest('MOVE', `${folder}/mobile-check/${pair.edited}`, undefined, { Destination: url(`${folder}/${pair.edited}`), Overwrite: 'F' })
    await fileRequest('DELETE', `${folder}/mobile-check`)
  }
  let deleted = false
  try {
    await fileRequest('DELETE', `${folder}/${pair.edited}`)
    deleted = true
    assert((await search()).names.includes(pair.original), 'Deleting an edit must reveal its original')
  } finally {
    if (deleted) {
      await fileRequest('PUT', `${folder}/${pair.edited}`, bytes)
      occ('photo-variants:pair', user, `${folder}/${pair.original}`, `${folder}/${pair.edited}`, pair.original_sha256, pair.edited_sha256)
    }
  }
  assert.deepEqual((await search()).names.sort(), expected)
  console.log('PASS empty/moved/deleted counterpart fallback, restoration and re-pairing.')
} finally {
  if (previous) occ('config:app:set', 'photo_variants', 'ios_media_scopes', '--value', previous)
  else occ('config:app:delete', 'photo_variants', 'ios_media_scopes')
}
