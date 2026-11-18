// SPDX-License-Identifier: AGPL-3.0-or-later
const attached = new WeakSet()

export function currentPersonFileIds(instance) {
  return new Set((instance.faceFileIds || []).map(String))
}

/** Clear hidden selections left behind by successful or partially failed moves. */
export function prunePersonSelection(instance) {
  const available = currentPersonFileIds(instance)
  const stale = Object.keys(instance.selection || {}).filter(id => instance.selection[id] && !available.has(String(id)))
  if (stale.length) instance.onUncheckFiles(stale)
  return stale
}

export function attachPersonSelectionFix(instance) {
  if (instance?.$options?.name !== 'FaceContent' || attached.has(instance)
    || typeof instance.handleMove !== 'function' || typeof instance.onUncheckFiles !== 'function'
    || typeof instance.$watch !== 'function') return false
  const original = instance.handleMove
  instance.handleMove = function (faceName, fileIds) {
    prunePersonSelection(this)
    const available = currentPersonFileIds(this)
    const requested = [...new Set(fileIds.map(String))].filter(id => available.has(id))
    if (!requested.length) {
      this.showMoveModal = false
      return Promise.resolve()
    }
    return original.call(this, faceName, requested)
  }
  const stop = instance.$watch(() => instance.faceFileIds, () => prunePersonSelection(instance), { immediate: true })
  instance.$once('hook:beforeDestroy', stop)
  attached.add(instance)
  return true
}
