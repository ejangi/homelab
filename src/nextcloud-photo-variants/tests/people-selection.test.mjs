import { test } from 'node:test'
import assert from 'node:assert/strict'
import { attachPersonSelectionFix, prunePersonSelection } from '../src/people-selection.js'
function fixture() {
  const calls = [], watches = [], hooks = []
  const vm = {
    $options: { name: 'FaceContent' }, faceFileIds: ['1', '2'], selection: { 1: true, 2: true, 9: false }, showMoveModal: true,
    onUncheckFiles(ids) { for (const id of ids) this.selection[id] = false },
    async handleMove(target, ids) { calls.push({ target, ids }); this.faceFileIds = this.faceFileIds.filter(id => !ids.includes(id)); watches.forEach(callback => callback()); return 'moved' },
    $watch(getter, callback, options) { watches.push(callback); if (options.immediate) callback(); return () => {} },
    $once(event, callback) { hooks.push([event, callback]) },
  }
  return { vm, calls, watches, hooks }
}
test('successful moves clear selections and the next move excludes the hidden photo', async () => {
  const { vm, calls } = fixture()
  assert.equal(attachPersonSelectionFix(vm), true)
  await vm.handleMove('target', ['1'])
  assert.equal(vm.selection[1], false)
  assert.equal(vm.selection[2], true)
  await vm.handleMove('target', ['1', '2'])
  assert.deepEqual(calls.map(call => call.ids), [['1'], ['2']])
})
test('partial completion clears only completed selections as pending moves finish', () => {
  const { vm, watches } = fixture(); attachPersonSelectionFix(vm)
  vm.faceFileIds = ['2']; watches.forEach(callback => callback())
  assert.equal(vm.selection[1], false); assert.equal(vm.selection[2], true)
  vm.faceFileIds = []; watches.forEach(callback => callback())
  assert.equal(vm.selection[2], false)
})
test('stale-only requests do not dispatch a move; duplicate file IDs are submitted once', async () => {
  const { vm, calls } = fixture(); attachPersonSelectionFix(vm)
  await vm.handleMove('target', ['5', '5'])
  assert.equal(calls.length, 0); assert.equal(vm.showMoveModal, false)
  await vm.handleMove('target', [2, '2'])
  assert.deepEqual(calls[0].ids, ['2'])
})
test('cleans up on mount and attaches once, without changing memberships or detections', () => {
  const { vm, watches, hooks } = fixture(); vm.selection[3] = true
  const before = [...vm.faceFileIds]
  attachPersonSelectionFix(vm); attachPersonSelectionFix(vm)
  assert.equal(vm.selection[3], false); assert.deepEqual(vm.faceFileIds, before)
  assert.equal(watches.length, 1); assert.equal(hooks[0][0], 'hook:beforeDestroy')
})
test('preserves valid selected files and ignores unrelated components', () => {
  const { vm } = fixture()
  assert.deepEqual(prunePersonSelection(vm), [])
  assert.equal(vm.selection[1], true)
  vm.$options.name = 'DifferentComponent'
  assert.equal(attachPersonSelectionFix(vm), false)
})
