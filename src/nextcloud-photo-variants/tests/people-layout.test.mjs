import { test } from 'node:test'
import assert from 'node:assert/strict'
import { uniquePhotoSections, patchTiledLayout } from '../src/people-layout.js'

test('renders a photo once per section without changing source face lists', () => {
  const source = [{ id: '', items: [{ id: 1 }, { id: '1' }, { id: 2 }, { id: 2 }] }]
  const before = structuredClone(source)
  const result = uniquePhotoSections(source)
  assert.deepEqual(result[0].items.map(x => x.id), [1, 2])
  assert.deepEqual(source, before)
  assert.strictEqual(result[0].items[0], source[0].items[0])
})
test('unique layouts retain references and separate sections retain their photos', () => {
  const source = [{ id: 'a', items: [{ id: 1 }] }, { id: 'b', items: [{ id: 1 }] }]
  assert.strictEqual(uniquePhotoSections(source), source)
})
test('patches only the expected layout getter and preserves dimensions and source data', () => {
  let calls = 0
  const options = { name: 'TiledLayout', computed: { tiledSections() { calls++; return [this.sections, this.containerWidth, this.baseHeight] } } }
  const original = options.computed.tiledSections
  assert.equal(patchTiledLayout(options), true)
  const getter = options.computed.tiledSections
  patchTiledLayout(options)
  assert.strictEqual(options.computed.tiledSections, getter)
  const context = { sections: [{ id: '', items: [{ id: 1 }, { id: 1 }] }], containerWidth: 900, baseHeight: 200 }
  const result = getter.call(context)
  assert.equal(result[0][0].items.length, 1)
  assert.deepEqual(result.slice(1), [900, 200])
  assert.equal(context.sections[0].items.length, 2)
  assert.equal(calls, 1)
  assert.equal(patchTiledLayout({ name: 'DifferentComponent', computed: { tiledSections: original } }), false)
})
