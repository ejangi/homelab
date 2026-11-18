import { generateUrl } from '@nextcloud/router'

export function formatFileSize(bytes) {
  const size = Number(bytes)
  if (!Number.isFinite(size) || size < 0) return 'Unknown size'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  const unit = size < 1000 ? 0 : Math.min(Math.floor(Math.log(size) / Math.log(1000)), units.length - 1)
  const value = size / (1000 ** unit)
  return `${new Intl.NumberFormat(undefined, { maximumFractionDigits: unit === 0 ? 0 : value < 10 ? 2 : 1 }).format(value)} ${units[unit]}`
}

export function node(tag, text, className) {
  const element = document.createElement(tag)
  if (text != null) element.textContent = text
  if (className) element.className = className
  return element
}
export async function api(path, data, signal) {
  const response = await fetch(generateUrl(`/apps/photo_variants${path}`), {
    method: data ? 'POST' : 'GET', credentials: 'same-origin', signal,
    headers: { Accept: 'application/json', ...(data ? {
      'Content-Type': 'application/json', requesttoken: globalThis.OC?.requestToken || document.head?.dataset.requesttoken || '',
    } : {}) },
    ...(data ? { body: JSON.stringify(data) } : {}),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.message || 'Unable to load photo variants')
  return result
}
export function button(label, action, className) {
  const element = node('button', label, className)
  element.type = 'button'
  element.addEventListener('click', action)
  return element
}
export function openDialog(title) {
  const dialog = node('dialog', null, 'pv-dialog')
  dialog.setAttribute('aria-label', title)
  const header = node('header')
  header.append(node('h2', title), button('Close', () => dialog.close()))
  dialog.append(header)
  dialog.addEventListener('keydown', event => {
    event.stopPropagation()
    if (event.key === 'Escape') { event.preventDefault(); dialog.close() }
  })
  dialog.addEventListener('keyup', event => event.stopPropagation())
  const previous = document.activeElement
  const escape = event => {
    const open = [...document.querySelectorAll('dialog.pv-dialog[open]')]
    if (event.key === 'Escape' && open.at(-1) === dialog) {
      event.preventDefault(); event.stopImmediatePropagation(); dialog.close()
    }
  }
  document.addEventListener('keydown', escape, true)
  dialog.addEventListener('close', () => {
    document.removeEventListener('keydown', escape, true)
    dialog.remove(); if (previous?.isConnected) previous.focus()
  }, { once: true })
  document.body.append(dialog)
  dialog.showModal()
  return dialog
}
export function photoCard(photo, preferred = false) {
  const card = node('article', null, 'pv-photo')
  const image = node('img')
  image.src = photo.preview
  image.alt = photo.name
  image.loading = 'lazy'
  const zoom = button('', () => {
    const dialog = openDialog(photo.name)
    const large = node('img', null, 'pv-large-image')
    large.src = photo.preview; large.alt = photo.name
    dialog.append(large, node('p', photo.path))
  }, 'pv-preview-button')
  zoom.setAttribute('aria-label', `Enlarge ${photo.name}`)
  zoom.append(image)
  image.addEventListener('error', () => { zoom.replaceChildren(node('span', 'Preview unavailable — original is still downloadable')) }, { once: true })
  card.append(zoom, node('h3', photo.name))
  if (preferred) card.append(node('strong', 'Displayed version', 'pv-badge'))
  const size = node('p', `${photo.isRaw ? 'RAW · ' : ''}${photo.format} · ${formatFileSize(photo.size)}`)
  size.title = `${new Intl.NumberFormat().format(photo.size)} bytes`
  card.append(size)
  if (photo.width && photo.height) card.append(node('p', `${photo.width} × ${photo.height}`))
  if (photo.captureTime) card.append(node('p', new Date(photo.captureTime * 1000).toLocaleString()))
  card.append(node('p', photo.path, 'pv-path'))
  const download = node('a', photo.isRaw ? 'Download original RAW' : 'Download this version')
  download.href = photo.download; download.download = photo.name
  card.append(download)
  return card
}
export async function showStack(fileId) {
  const dialog = openDialog('Photo variants')
  const content = node('div', 'Loading variants…')
  dialog.append(content)
  let stack
  let busy = false
  const render = () => {
    content.replaceChildren(node('p', 'Every file is preserved. Changing the displayed version updates the gallery after refresh.'))
    const grid = node('div', null, 'pv-grid')
    for (const photo of stack.members) {
      const card = photoCard(photo, photo.id === stack.preferredId)
      if (photo.canPrefer && photo.id !== stack.preferredId) card.append(button('Display this version', () => change('prefer', photo.id)))
      if (photo.id !== stack.preferredId) card.append(button('Unlink from stack', () => change('unlink', stack.preferredId, photo.id)))
      grid.append(card)
    }
    content.append(grid)
    const review = node('a', 'Review suggested variants')
    review.href = generateUrl('/apps/photo_variants/')
    content.append(review)
  }
  const change = async (action, preferredId, removeId = 0) => {
    if (busy) return
    if (action === 'unlink' && !window.confirm('Unlink this version? Both files will remain, and it will appear separately in the gallery.')) return
    busy = true
    for (const control of content.querySelectorAll('button')) control.disabled = true
    try {
      stack = await api(`/stacks/${fileId}`, { revision: stack.revision, action, preferredId, removeId })
      fileId = stack.preferredId
      if (!dialog.isConnected) return
      render()
      dialog.querySelector('header button')?.focus()
      document.dispatchEvent(new CustomEvent('photo-variants:changed'))
    } catch (error) { if (dialog.isConnected) content.prepend(node('p', error.message, 'pv-error')) }
    finally { busy = false; for (const control of content.querySelectorAll('button')) control.disabled = false }
  }
  try { stack = await api(`/stacks/${fileId}`); if (dialog.isConnected) render() }
  catch (error) { if (dialog.isConnected) content.textContent = error.message }
}
