import { createAxContext, pointInRawRect, toPoint } from './actions.mjs'

// Inputs that Auto-run may send without asking, so what they land on has to be known.
export const EVIDENCE_ACTIONS = new Set(['click', 'doubleClick', 'rightClick', 'type', 'key', 'drag'])

// Turns this PC's own reading of the front window into approval evidence for one planned input.
// Without a usable reading only `needsEvidence` is returned, so the approval rules ask first.
// The result is for the approval decision alone. Never copy it onto the action, the history or a model request.
export function localEvidence(observation, a) {
  const evidence = { needsEvidence: true }
  if (!observation || observation.readOnly === true || observation.occlusionVerified === false) return evidence
  let reading
  try {
    reading = createAxContext(observation)
  } catch {
    return evidence
  }
  if (reading.sensitiveFocused) evidence.sensitiveFocused = true
  if (reading.sensitiveBoundaryUnknown) return evidence

  if (a.name === 'type' || a.name === 'key') {
    const focused = observation.candidates.filter((c) => c?.focused === true)
    if (focused.length === 1) evidence.axFocusedControl = describeControl(focused[0])
    return evidence
  }

  const area = reading.scope.area
  if (!area) return evidence
  const point = toPoint(a, area)
  if (
    reading.hitsProtected(point) ||
    (a.name === 'drag' && reading.hitsProtectedDrag(point, toPoint({ x: a.x2, y: a.y2 }, area)))
  ) {
    evidence.protectedHit = true
  }
  // Controls nest, such as a link in a list row. The smallest one under the point receives the click.
  let target = null
  let smallest = Infinity
  for (const candidate of observation.candidates) {
    const rect = observation.bindings[candidate?.id]?.rawRect
    if (!pointInRawRect(point, rect) || rect.width * rect.height >= smallest) continue
    target = candidate
    smallest = rect.width * rect.height
  }
  if (target) {
    evidence.axCandidate = describeControl(target)
    evidence.controlLabel = evidence.axCandidate.name
  }
  return evidence
}

const describeControl = ({ role = '', name = '', context = '' }) => ({ role, name, context })

// Some programs, such as Chromium browsers, only list their controls after the first request.
export function createControlObserver({ snapshot, retryDelay = 120 }) {
  return async (a, signal) => {
    let evidence
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, retryDelay))
      signal.throwIfAborted()
      const reading = await snapshot({ controlNumbers: true }, signal).catch(() => null)
      signal.throwIfAborted()
      evidence = localEvidence(reading?.ok ? reading.observation : null, a)
      if (evidence.protectedHit || evidence.sensitiveFocused || a.name === 'key') break
      if (a.name === 'type' ? evidence.axFocusedControl : evidence.controlLabel) break
    }
    return evidence
  }
}
