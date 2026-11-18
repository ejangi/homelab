// Exercise the installed Photos handleMove and FilesSelectionMixin against a
// synthetic store. No DAV calls or real face memberships are changed.
export async function runSelectionFixture({ Vue, FaceContent, attach }) {
  const moves = []
  const selectionMixin = FaceContent.mixins.find(mixin => mixin.name === 'FilesSelectionMixin')
  if (!selectionMixin) throw new Error('Photos selection mixin changed')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const vm = new Vue({
    name: 'FaceContent', mixins: [selectionMixin],
    data: () => ({ faceFileIds: ['1', '2'], faceName: 'source', loadingCount: 0, showMoveModal: true }),
    methods: { handleMove: FaceContent.methods.handleMove },
    render: h => h('div', { class: 'face' }, ['Synthetic People selection test']),
  }).$mount(host)
  vm.$store = { async dispatch(name, payload) {
    if (name !== 'moveFilesToFace') throw new Error('Unexpected action')
    moves.push([...payload.fileIdsToMove])
    for (const id of payload.fileIdsToMove) {
      if (!vm.faceFileIds.includes(id)) throw new Error(`No face detection found for synthetic photo ${id}`)
      vm.faceFileIds = vm.faceFileIds.filter(fileId => fileId !== id)
    }
    await Vue.nextTick()
  } }
  await attach(vm)
  vm.onFileSelectToggle({ id: '1', value: true })
  await vm.handleMove('destination', vm.selectedFileIds)
  vm.onFileSelectToggle({ id: '2', value: true })
  await vm.handleMove('destination', vm.selectedFileIds)
  await Vue.nextTick()
  const result = { moves, remainingSelection: vm.selectedFileIds, loadingCount: vm.loadingCount }
  vm.$destroy(); vm.$el.remove()
  return result
}
