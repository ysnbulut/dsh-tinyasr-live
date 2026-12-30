// Replace only the dictation-owned TokenSpan. Never setDraft: it rebuilds the
// Lexical root. captureInsertion() reads DSH's synchronous revision and caret.
export function createLiveDraft(getInput, insertText, captureInsertion) {
  let preview = ''
  let span
  let active = false

  function begin() {
    const state = getInput()
    if (state?.phase !== 'plain' || state.draft !== '' ||
        (state.attachmentIds?.length ?? 0) !== 0 || (state.occurrences?.length ?? 0) !== 0 ||
        typeof insertText !== 'function') return false
    preview = ''
    span = captureInsertion()
    active = true
    return true
  }

  function replace(text) {
    if (!active) return false
    const current = captureInsertion()
    // Content edits fail the revision CAS. A moved caret also ends ownership;
    // otherwise the next write would yank the user's editing position.
    if (current.draftRev !== span.draftRev || current.start !== span.end || current.end !== span.end) {
      active = false
      return false
    }
    if (text === preview) return true
    if (!insertText(text, span)) { active = false; return false }
    const caret = captureInsertion()
    if (caret.draftRev <= span.draftRev || caret.start !== caret.end || caret.end !== span.start + text.length) {
      active = false
      return false
    }
    preview = text
    span = { start: span.start, end: caret.end, draftRev: caret.draftRev }
    return true
  }

  function finish(text) {
    const result = replace(text)
    active = false
    return result
  }

  function cancel() {
    if (!active) return true
    const removed = replace('')
    active = false
    preview = ''
    span = undefined
    return removed
  }

  return {
    begin,
    replace,
    finish,
    cancel,
    get active() { return active },
    get text() { return preview },
  }
}
