import { test } from 'node:test'
import assert from 'node:assert/strict'
import { previewFileId, currentViewer } from '../src/originals.js'

test('recognises local preview IDs and rejects cross-origin and non-file IDs', () => {
  const origin = 'https://photos.example'
  assert.equal(previewFileId('/cloud/core/preview?fileId=123', origin), 123)
  assert.equal(previewFileId('/cloud/index.php/apps/memories/api/image/preview/456?x=1', origin), 456)
  assert.equal(previewFileId('/cloud/apps/memories/api/image/decodable/789', origin), 789)
  assert.equal(previewFileId('https://other.example/core/preview?fileId=123', origin), null)
  assert.equal(previewFileId('/cloud/core/preview?fileId=not-a-file', origin), null)
})
test('never mistakes a People route face ID for a photo ID', () => {
  global.window = { location: { origin: 'https://photos.example', hash: '#v/123/999' } }
  const document = { querySelector(selector) { return selector.includes('memories-viewer') ? {} : null } }
  assert.equal(currentViewer(document), null)
})
test('uses the current core Viewer file rather than a stale opening file', () => {
  const viewer = { __vue__: { $parent: { currentFile: { fileid: 456 } } }, querySelectorAll() { return [] } }
  const document = { querySelector(selector) { return selector === '#viewer' ? viewer : null } }
  assert.equal(currentViewer(document).id, 456)
})
test('uses Memories active photo file ID with blob previews and People keys', () => {
  const memories = {}
  globalThis._m = { viewer: { photoswipe: { currSlide: { data: { photo: { fileid: 456, key: 999 } }, holderElement: { classList: { contains: () => true } } } } } }
  const document = { querySelector(selector) { return selector.includes('memories-viewer') ? memories : null } }
  assert.equal(currentViewer(document).id, 456)
  globalThis._m.viewer.photoswipe.currSlide.data.photo.fileid = 789
  assert.equal(currentViewer(document).id, 789)
  delete globalThis._m
})
