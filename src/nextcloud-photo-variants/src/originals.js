// SPDX-License-Identifier: AGPL-3.0-or-later
import { generateUrl } from '@nextcloud/router'
import { api, button, showStack } from './variants-ui.js'

export function previewFileId(source, origin = window.location.origin) {
  try {
    const url = new URL(source, origin)
    if (url.origin !== origin) return null
    const query = url.searchParams.get('fileId') || url.searchParams.get('fileid')
    if (query && /^\d+$/.test(query)) return Number(query)
    const match = url.pathname.match(/\/apps\/memories\/api\/image\/(?:preview|decodable)\/(\d+)(?:\/|$)/)
    return match ? Number(match[1]) : null
  } catch { return null }
}

export function currentViewer(document) {
  const memories = document.querySelector('.memories-viewer.fully-opened')
  if (memories) {
    // Memories exposes its active PhotoSwipe instance. Use the photo's real
    // file ID; People routes use face-detection IDs and preview URLs are blobs.
    const active = globalThis._m?.viewer?.photoswipe?.currSlide
    const fileId = Number(active?.data?.photo?.fileid)
    if (Number.isSafeInteger(fileId) && fileId > 0 && active.holderElement?.classList.contains('active')) {
      return { element: memories, id: fileId }
    }
    // Fallback for versions using ordinary preview URLs.
    const slide = document.querySelector('.pswp--open .pswp__item[aria-hidden="false"]')
    const ids = new Set([...slide?.querySelectorAll('img, video[poster]') || []]
      .map((element) => previewFileId(element.currentSrc || element.src || element.poster))
      .filter(Boolean))
    return ids.size === 1 ? { element: memories, id: [...ids][0] } : null
  }
  const viewer = document.querySelector('#viewer')
  if (!viewer) return null
  // The core Viewer exposes the active File through its Vue component; its
  // public service's fileInfo can still refer to the initially opened image.
  for (const element of [viewer, ...viewer.querySelectorAll('.viewer__file--active')]) {
    let component = element.__vue__ || element.__vueParentComponent?.proxy
    for (let depth = 0; component && depth < 8; depth++, component = component.$parent) {
      const id = component.currentFile?.fileid
      if (Number.isSafeInteger(Number(id)) && Number(id) > 0) return { element: viewer, id: Number(id) }
    }
  }
  const ids = new Set([...viewer.querySelectorAll('.viewer__file--active img')]
    .map((image) => previewFileId(image.currentSrc || image.src)).filter(Boolean))
  return ids.size === 1 ? { element: viewer, id: [...ids][0] } : null
}

export function startOriginalControls() {
  let current = null
  let panel = null
  let abort = null
  let scheduled = false
  const update = async () => {
    scheduled = false
    const context = currentViewer(document)
    if (context?.id === current?.id && context?.element === current?.element) return
    abort?.abort()
    panel?.remove()
    panel = null
    current = context
    if (!context) return
    abort = new AbortController()
    const signal = abort.signal
    try {
      const [response, stack] = await Promise.all([fetch(generateUrl(`/apps/photo_variants/originals/${context.id}`), {
        credentials: 'same-origin', headers: { Accept: 'application/json' }, signal,
      }), api(`/stacks/${context.id}`, null, signal)])
      if (!response.ok) return
      const { originals = [] } = await response.json()
      if (signal.aborted || context !== current || !context.element.isConnected || stack.members.length < 2) return
      panel = document.createElement('div')
      panel.className = 'pv-original-controls'
      panel.setAttribute('role', 'group')
      panel.setAttribute('aria-label', 'Photo variants and original downloads')
      panel.append(button(`View variants · ${stack.members.length}`, () => showStack(context.id)))
      for (const original of originals) {
        const url = new URL(original.url, window.location.origin)
        if (url.origin !== window.location.origin) continue
        const link = document.createElement('a')
        link.href = url.href
        link.download = original.name
        link.textContent = original.isRaw
          ? `Download original RAW (${original.extension})`
          : `Download original (${original.extension})`
        link.title = original.name
        link.dataset.originalFileId = String(original.id)
        panel.appendChild(link)
      }
      if (panel.children.length) context.element.appendChild(panel)
    } catch (error) {
      if (error.name !== 'AbortError') panel?.remove()
    }
  }
  const schedule = () => {
    if (!scheduled) { scheduled = true; requestAnimationFrame(update) }
  }
  new MutationObserver(schedule).observe(document.documentElement, {
    childList: true, subtree: true, attributes: true,
    attributeFilter: ['src', 'srcset', 'aria-hidden', 'class'],
  })
  window.addEventListener('hashchange', schedule)
  document.addEventListener('photo-variants:changed', () => { current = null; schedule() })
  schedule()
}
