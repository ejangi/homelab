import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

test('built bootstrap opts in using the same DAV property registry as Photos', async () => {
  const source = await readFile(new URL('../js/bootstrap.mjs', import.meta.url), 'utf8')
  const storage = { getItem() { return null }, setItem() {}, removeItem() {}, length: 0 }
  const window = {
    _nc_files_scope: { v4_0: { davProperties: ['oc:fileid'], davNamespaces: { nc: 'http://nextcloud.org/ns', oc: 'http://owncloud.org/ns' } } },
    addEventListener() {},
    _oc_config: { loglevel: 4 },
    localStorage: storage,
    sessionStorage: storage,
  }
  const document = { getElementById() { return null }, querySelector() { return null }, readyState: 'complete', getElementsByTagName() { return [] }, removeEventListener() {}, addEventListener() {} }
  const context = vm.createContext({ window, document, console, URL, setTimeout, clearTimeout, btoa, atob, MutationObserver: class { observe() {} }, requestAnimationFrame() { return 0 } })
  vm.runInContext(source, context)
  const properties = window._nc_files_scope.v4_0.davProperties
  assert.deepEqual([...properties], ['oc:fileid', 'nc:hidden', 'nc:photo-variants-prefer-edited'])
})
