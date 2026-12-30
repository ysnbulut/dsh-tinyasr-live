import assert from 'node:assert/strict'
import { createLiveDraft } from '../src/live-draft.js'

function harness(initial = '', selection) {
  const state = { draft: initial, draftRev: 0, phase: 'plain', attachmentIds: [], occurrences: [] }
  const writes = []
  let caret = selection?.() ?? { start: state.draft.length, end: state.draft.length }
  const captureInsertion = () => ({ ...caret, draftRev: state.draftRev })
  const live = createLiveDraft(() => state, (text, span) => {
    writes.push({ text, span: { ...span } })
    if (state.draftRev !== span.draftRev) return false
    state.draft = state.draft.slice(0, span.start) + text + state.draft.slice(span.end)
    state.draftRev++
    caret = { start: span.start + text.length, end: span.start + text.length }
    return true
  }, captureInsertion)
  return { state, live, writes }
}

{
  const { state, live, writes } = harness()
  assert.equal(live.begin(), true)
  assert.equal(live.replace('mer'), true)
  assert.equal(live.replace('merhaba'), true)
  assert.equal(live.replace('merhaba dünya'), true)
  assert.equal(state.draft, 'merhaba dünya')
  assert.equal(writes.length, 3)
  assert.deepEqual(writes.map(write => write.span), [
    { start: 0, end: 0, draftRev: 0 },
    { start: 0, end: 3, draftRev: 1 },
    { start: 0, end: 7, draftRev: 2 },
  ])
  assert.equal(live.finish('Merhaba dünya.'), true)
  assert.equal(state.draft, 'Merhaba dünya.')
  assert.equal(live.active, false)
}

{
  const { state, live } = harness()
  live.begin(); live.replace('taslak')
  state.draft = 'Kullanıcı metni'; state.draftRev++
  assert.equal(live.replace('yeni'), false)
  assert.equal(live.replace('yeni'), false)
  assert.equal(live.finish('final'), false)
  assert.equal(state.draft, 'Kullanıcı metni')
}

{
  const { state, live } = harness()
  live.begin(); live.replace('önizleme')
  state.occurrences = [{ offset: 0, length: 1 }]; state.draftRev++
  assert.equal(live.replace('yeni'), false)
  assert.equal(state.draft, 'önizleme')
}

{
  const { state, live } = harness()
  live.begin(); live.replace('geçici')
  assert.equal(live.cancel(), true)
  assert.equal(state.draft, '')
  assert.equal(live.cancel(), true)
}

{
  const { state, live } = harness('Dolu taslak')
  assert.equal(live.begin(), false)
  assert.equal(state.draft, 'Dolu taslak')
}

{
  const { state, live } = harness()
  state.attachmentIds = ['file']
  assert.equal(live.begin(), false)
}

{
  const { state, live } = harness('', () => ({ start: 2, end: 2, draftRev: 0 }))
  state.draft = 'ab'; state.draftRev = 1
  // Begin requires an empty draft; this checks no implicit setDraft fallback exists.
  assert.equal(live.begin(), false)
  assert.equal(state.draft, 'ab')
}

console.log('PASS live draft guards: owned-span replacements, revisions, edits, references, attachments, cancel, final')
