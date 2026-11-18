import { api, node, button, photoCard, showStack } from './variants-ui.js'

const root = document.getElementById('pv-review-app')
let status = 'pending'
let offset = 0
let generation = 0
const toolbar = node('div', null, 'pv-toolbar')
const filter = node('select')
filter.setAttribute('aria-label', 'Review status')
for (const [value, label] of [['pending', 'Suggested'], ['skipped', 'Skipped'], ['rejected', 'Different photos'], ['confirmed', 'Confirmed suggestions']]) {
  const option = node('option', label); option.value = value; filter.append(option)
}
filter.addEventListener('change', () => { status = filter.value; offset = 0; void load() })
toolbar.append(filter, button('Refresh', () => { offset = 0; void load() }))
const progress = node('p')
const message = node('p', null, 'pv-message')
const list = node('div')
const navigation = node('div', null, 'pv-toolbar')
root.replaceChildren(toolbar, progress, message, list, navigation)

function suggestion(item) {
  const card = node('section', null, 'pv-suggestion')
  card.dataset.reviewKey = `${item.a.id}:${item.b.id}`
  card.append(node('h2', status === 'pending' ? 'Possible versions of the same photo' : 'Reviewed suggestion'),
    node('p', `${item.reason}. Visual fingerprint difference: ${item.distance}/64 bits. This is a suggestion, not proof.`))
  const grid = node('div', null, 'pv-grid')
  const members = [...new Map([...item.left.members, ...item.right.members].map(photo => [photo.id, photo])).values()]
  const groupName = `preferred-${item.a.id}-${item.b.id}`
  let preferredId = members.find(photo => photo.canPrefer)?.id || 0
  for (const photo of members) {
    const member = photoCard(photo)
    if (status === 'pending' && photo.canPrefer) {
      const label = node('label', null, 'pv-preference')
      const radio = node('input'); radio.type = 'radio'; radio.name = groupName; radio.value = String(photo.id)
      radio.checked = preferredId === photo.id
      radio.addEventListener('change', () => { preferredId = photo.id })
      label.append(radio, document.createTextNode(' Display this version after linking'))
      member.append(label)
    }
    grid.append(member)
  }
  card.append(grid)
  const actions = node('div', null, 'pv-toolbar')
  const decide = async action => {
    for (const control of card.querySelectorAll('button, input')) control.disabled = true
    try {
      await api('/suggestions', { a: item.a.id, b: item.b.id, etagA: item.a.etag, etagB: item.b.etag,
        revisionA: item.left.revision, revisionB: item.right.revision, action, preferredId })
      offset = 0; await load()
    } catch (error) {
      card.prepend(node('p', error.message, 'pv-error'))
      for (const control of card.querySelectorAll('button, input')) control.disabled = false
    }
  }
  if (status === 'pending') actions.append(button('Link as variants', () => decide('confirm'), 'primary'),
    button('Different photos', () => decide('reject')), button('Skip', () => decide('skip')))
  else if (status === 'confirmed') actions.append(button('View stack', () => showStack(item.a.id)))
  else actions.append(button('Review again', () => decide('restore')))
  card.append(actions)
  return card
}
async function load() {
  const request = ++generation
  message.textContent = 'Loading…'
  try {
    const data = await api(`/suggestions?status=${status}&offset=${offset}`)
    if (request !== generation) return
    list.replaceChildren(...data.items.map(suggestion))
    message.textContent = data.items.length ? `${data.items.length} suggestions on this page. Linking never deletes files.`
      : data.hasMore ? 'No current suggestions on this page. Continue to the next page.' : 'No suggestions here. New matches appear as background indexing progresses.'
    progress.textContent = `${data.detector.indexed || 0} images processed${data.detector.unavailable ? ` · ${data.detector.unavailable} previews unavailable` : ''}. ${data.detector.initialIndexComplete ? 'Initial index complete.' : 'Background indexing continues.'}`
    navigation.replaceChildren()
    if (offset > 0) navigation.append(button('Previous', () => { offset = Math.max(0, offset - 25); void load() }))
    if (data.hasMore) navigation.append(button('Next', () => { offset = data.nextOffset; void load() }))
  } catch (error) { if (request === generation) message.textContent = error.message }
}
void load()
