// Synthetic files only. Drive the installed Photos components without changing
// any user data; pass the matching Vue runtime and exported TiledLayout/Scroller.
export async function mountScrollFixture({ Vue, T, V, patch }) {
  if (patch) patch(T)
  const errors = []
  const previousHandler = Vue.config.errorHandler
  Vue.config.errorHandler = (error, vm, info) => errors.push({ message: error.message, info })
  const items = Array.from({ length: 400 }, (_, i) => ({ id: String(i), width: 200, height: 200, ratio: 1 }))
  for (let i = 15; i < items.length; i += 16) items[i] = { ...items[i - 1] }
  const original = JSON.stringify(items)
  const sections = T.computed.tiledSections.call({ sections: [{ id: '', items }], containerWidth: 800, baseHeight: 200 })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = new Vue({
    data: () => ({ selected: [] }),
    render(h) {
      const tiles = ({ visibleSections }) => visibleSections.map(section => h('div', { key: section.id }, [
        h('ul', { style: { padding: 0, margin: 0, display: 'flex', flexWrap: 'wrap' } },
          section.rows.flatMap(row => row.items.map(item => h('li', {
            key: item.key,
            attrs: { 'data-item': item.id },
            style: { width: `${item.width}px`, height: `${item.height}px`, listStyle: 'none' },
          }, [h('button', { on: { click: () => { this.selected = [item.id] } } }, [`Photo ${item.id}`])])))),
      ]))
      return h('div', { style: { position: 'fixed', inset: '30px', zIndex: 999999, background: 'white', color: 'black' } }, [
        h('button', { attrs: { id: 'pv-move-menu' } }, ['Move to other person']),
        h(V, { ref: 'scroll', style: { height: '500px', overflowY: 'auto' }, props: { sections }, scopedSlots: { default: tiles } }),
      ])
    },
  }).$mount(host)
  root.$refs.scroll.containerHeight = 500
  await Vue.nextTick()
  return {
    root,
    errors,
    async exercise() {
      const scroller = root.$refs.scroll
      for (let repeat = 0; repeat < 5; repeat++) {
        for (const top of [0, 800, 1600, 2500, 4000, 7000, 9000]) {
          scroller.scrollPosition = top
          await Vue.nextTick()
        }
        const button = scroller.$el.querySelector('li button')
        if (!button) throw new Error('No tiles after scrolling down')
        button.click()
        const selected = root.selected[0]
        for (const top of [4000, 2000, 500, 0]) {
          scroller.scrollPosition = top
          await Vue.nextTick()
        }
        if (root.selected[0] !== selected) throw new Error('Selection lost on return to top')
        if (!document.getElementById('pv-move-menu')?.isConnected) throw new Error('Move menu disappeared')
      }
      const rendered = [...scroller.$el.querySelectorAll('[data-item]')].map(el => el.dataset.item)
      return { errors, sourceEntries: items.length,
        layoutEntries: sections[0].rows.flatMap(row => row.items).length,
        sourceUnchanged: JSON.stringify(items) === original,
        duplicateVisibleIds: rendered.length - new Set(rendered).size,
        selected: root.selected.length, visibleTiles: rendered.length }
    },
    cleanup() { root.$destroy(); root.$el.remove(); Vue.config.errorHandler = previousHandler },
  }
}
