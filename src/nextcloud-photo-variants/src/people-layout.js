// SPDX-License-Identifier: AGPL-3.0-or-later
import { loadState } from '@nextcloud/initial-state'
import { generateFilePath } from '@nextcloud/router'
import { attachPersonSelectionFix } from './people-selection.js'

const patched = new WeakSet()
const patchedInstances = new WeakSet()

/** A gallery tile represents a file; several face detections can share it. */
export function uniquePhotoSections(sections) {
  let changed = false
  const result = sections.map((section) => {
    const seen = new Set()
    const items = section.items.filter((item) => {
      const id = String(item.id)
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
    if (items.length === section.items.length) return section
    changed = true
    return { ...section, items }
  })
  return changed ? result : sections
}

/** Change only layout input, never Vuex file lists or recognition metadata. */
export function patchTiledLayout(options) {
  if (options?.name !== 'TiledLayout' || typeof options.computed?.tiledSections !== 'function') return false
  if (patched.has(options)) return true
  const original = options.computed.tiledSections
  options.computed.tiledSections = function () {
    const sections = uniquePhotoSections(this.sections)
    if (sections === this.sections) return original.call(this)
    // Photos 8's getter reads only these three layout inputs. Do not mutate
    // props: the source lists also drive face moves and must stay intact.
    return original.call({ sections, containerWidth: this.containerWidth, baseHeight: this.baseHeight })
  }
  patched.add(options)
  return true
}

export async function startPeopleLayoutFix() {
  try {
    const config = loadState('photo_variants', 'photos-layout-compat', null)
    if (config?.version !== '8.0.0' || !/^fileFetcher-[\w-]+\.chunk\.mjs$/.test(config.chunk)) return
    const { T: layout } = await import(/* @vite-ignore */ generateFilePath('photos', '', `js/${config.chunk}`))
    if (!patchTiledLayout(layout)) return
    for (const ctor of Object.values(layout._Ctor || {})) patchTiledLayout(ctor.options)
    // A route may mount before the dynamic import completes. Update its lazy
    // computed watcher too; future instances use the patched component options.
    const scan = () => {
      for (const element of document.querySelectorAll('.face')) attachPersonSelectionFix(element.__vue__)
      for (const element of document.querySelectorAll('.tiled-container')) {
        const instance = element.__vue__
        if (!instance || patchedInstances.has(instance) || !patchTiledLayout(instance.$options)) continue
        const watcher = instance._computedWatchers?.tiledSections
        if (!watcher) continue
        watcher.getter = instance.$options.computed.tiledSections
        watcher.update()
        instance.$forceUpdate()
        patchedInstances.add(instance)
      }
    }
    new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true })
    scan()
  } catch {
    console.warn('Photo Variants: Photos layout compatibility adapter unavailable')
  }
}
