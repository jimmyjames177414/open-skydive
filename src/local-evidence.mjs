import { toPoint } from './actions.mjs'
import { isEditableRole } from './safety-floor.mjs'

// Inputs that Auto-run may send without asking, so what they land on has to be known.
export const EVIDENCE_ACTIONS = new Set(['click', 'doubleClick', 'rightClick', 'type', 'key', 'drag'])

const describe = ({ role = '', name = '', context = '' }) => ({ role, name, context })
const sameRect = (a, b) => ['x', 'y', 'width', 'height'].every((side) => a?.[side] != null && a[side] === b?.[side])

// Turns what this PC says about one planned input into facts for the approval rules.
// `targetKnown: false` makes them ask. The names are for that decision alone: never copy
// them onto the action, the history or a model request.
export function localEvidence(reading, a) {
  const { focused, targets = [] } = reading?.ok ? reading : {}
  const [start, end] = targets
  const evidence = {}
  if (focused?.sensitive) evidence.sensitiveFocused = true
  if (start?.sensitive || end?.sensitive) evidence.protectedHit = true

  if (a.name === 'type' || a.name === 'key') {
    if (focused && !focused.sensitive) evidence.axFocusedControl = describe(focused)
    const editable = isEditableRole(focused?.role)
    // Space presses whatever has the focus. The other keys that act on it, such as Enter, already ask.
    evidence.targetKnown = a.name === 'type' ? editable : a.key !== 'space' || editable || Boolean(focused?.name)
    return evidence
  }

  if (start && !start.sensitive) {
    evidence.axCandidate = describe(start)
    evidence.controlLabel = start.name
  }
  evidence.targetKnown = Boolean(start?.name)
  // Moving a slider stays inside one control. Dropping one thing on another can move or delete it.
  if (a.name === 'drag') evidence.targetKnown &&= sameRect(start.rect, end?.rect)
  return evidence
}

// Some programs, such as Chromium browsers, only describe their controls after the first request.
export function createControlObserver({ getArea, read, retryDelay = 120 }) {
  return async (a, signal) => {
    let evidence
    for (let attempt = 0; attempt < 2 && !evidence?.targetKnown; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, retryDelay))
      signal.throwIfAborted()
      const area = getArea()
      const points = area && a.x != null ? [toPoint(a, area)] : []
      if (points.length && a.name === 'drag') points.push(toPoint({ x: a.x2, y: a.y2 }, area))
      const reading = await (async () => read({ points }, signal))().catch(() => null)
      signal.throwIfAborted()
      evidence = localEvidence(reading, a)
      if (evidence.protectedHit || evidence.sensitiveFocused) break
    }
    return evidence
  }
}
