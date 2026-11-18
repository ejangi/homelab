// Real authenticated browser/HTTP checks against a private RAW/edit fixture.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { chromium } from 'playwright-core'
const fixture = JSON.parse(await readFile(process.env.PHOTO_VARIANTS_RAW_FIXTURE, 'utf8'))
const base = process.env.NEXTCLOUD_BASE_URL || `https://${process.env.N8N_HOST}/cloud`
const browser = await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/opt/brave.com/brave/brave',headless:true,args:['--disable-dev-shm-usage']})
const page = await browser.newPage()
const errors=[];page.on('pageerror',e=>errors.push(e.message))
try {
 await page.goto(`${base}/login`)
 await page.locator('input[name="user"]').fill('admin')
 await page.locator('input[name="password"]').fill(process.env.NEXTCLOUD_ADMIN_PASSWORD)
 await page.locator('button[type="submit"], input[type="submit"]').first().click()
 await page.waitForURL(url=>!url.pathname.endsWith('/login'))
 const info = await page.request.get(`${base}/apps/photo_variants/originals/${fixture.edited.id}`)
 assert.equal(info.status(),200)
 const {originals}=await info.json()
 assert.equal(originals.length,1);assert.equal(originals[0].id,fixture.original.id);assert.equal(originals[0].isRaw,true)
 const response=await page.request.get(new URL(originals[0].url,new URL(base).origin).href)
 assert.equal(response.status(),200);assert.match(response.headers()['content-disposition'],/^attachment;/)
 assert.equal(createHash('sha256').update(await response.body()).digest('hex'),fixture.original.sha256)
 assert.equal((await page.request.get(`${base}/apps/photo_variants/originals/${fixture.edited.id}/${fixture.original.id+1}/download`)).status(),404)
 // Another user's real file ID cannot be accessed from this pair.
 assert.equal((await page.request.get(`${base}/apps/photo_variants/originals/${fixture.edited.id}/${fixture.otherUserId}/download`)).status(),404)
 const guest=await browser.newContext();const denied=await guest.request.get(`${base}/apps/photo_variants/originals/${fixture.edited.id}/${fixture.original.id}/download`,{maxRedirects:0});assert.notEqual(denied.status(),200);await guest.close()
 console.log('PASS authenticated original RAW download, exact SHA-256, attachment headers, unrelated ID/cross-user and anonymous denial.')
 await page.goto(`${base}/apps/memories/folders/Photos/Photo%20Variants%20RAW%20Smoke`)
 await page.locator('.img-outer').filter({has:page.locator(`.memories-thumb-${fixture.edited.id}`)}).click({timeout:30000})
 await page.locator('.memories-viewer.fully-opened').waitFor({timeout:45000})
 await page.locator('.pv-original-controls a').waitFor({timeout:15000})
 const link=page.locator('.pv-original-controls a')
 assert.match(await link.textContent(),/^Download original RAW \((NEF|CR2)\)$/)
 assert.equal(await link.getAttribute('data-original-file-id'),String(fixture.original.id))
 const [downloaded]=await Promise.all([page.waitForEvent('download'),link.click()])
 assert.equal(downloaded.suggestedFilename(),fixture.original.name)
 console.log('PASS Memories viewer original RAW download control and correct current-file association.')
 await page.keyboard.press('Escape');await page.locator('.pv-original-controls').waitFor({state:'detached'})
 await page.goto(`${base}/apps/photos/`)
 await page.waitForFunction(id=>document.querySelector('#content-vue')?.__vue__?.$store?.state.files.files[id],fixture.edited.id,{timeout:45000})
 await page.locator(`a.file[href$="/${fixture.edited.name}"]`).click()
 await page.locator('#viewer .pv-original-controls a').waitFor({timeout:20000})
 assert.match(await page.locator('#viewer .pv-original-controls a').textContent(),/^Download original RAW/)
 await page.keyboard.press('Escape')
 await page.locator('#viewer').waitFor({state:'detached'})
 await page.locator('a.file[href$="/IMG_0306-edited.heic"]').click()
 const normal=page.locator('#viewer .pv-original-controls a')
 await normal.waitFor()
 assert.equal(await normal.textContent(),'Download original (HEIC)')
 const oldId=await normal.getAttribute('data-original-file-id')
 await page.keyboard.press('ArrowRight')
 await page.waitForFunction(old => {
   const viewer=document.querySelector('#viewer')
   let component=viewer?.__vue__
   while(component && !component.currentFile)component=component.$parent
   const id=Number(component?.currentFile?.fileid)
   const link=viewer?.querySelector('.pv-original-controls a')
   return id && (!link || link.dataset.originalFileId !== old)
 },oldId)
 assert.deepEqual(errors,[])
 console.log('PASS core Photos viewer original download control and no browser errors.')
}finally{await browser.close()}
