import {
  WIN_CONTROL_TYPE,
  dipPointToPhysical,
  isSensitiveControl,
  mapRole,
  physicalRectToDip,
  readActionableName,
  releaseAll,
  readChildren,
  sanitizeText,
} from './ax-windows.mjs'

// Asks Windows directly what lies under a point and what has the keyboard focus. The list of a
// window's controls can't answer that safely: it leaves out nameless, repeated, clipped and very
// deep controls, so a click on one of them would look like a click on the named row around it.
const MAX_HOPS = 8
const MAX_CONTEXT_CHARS = 80
const EVERYWHERE = { x: -1e6, y: -1e6, width: 2e6, height: 2e6 }
const { TEXT, THUMB, IMAGE, GROUP, PANE, CUSTOM, DOCUMENT } = WIN_CONTROL_TYPE
const DECORATION = new Set([IMAGE, GROUP, PANE, CUSTOM])
// Pressing anywhere inside one of these presses the control itself. A row or a field can hold a
// button of its own that Windows only reports as a picture or a group.
const ONE_ACTION_ROLES = new Set(['button', 'checkbox', 'combobox', 'link', 'menuitem', 'radio', 'switch', 'tab'])

function describePoint(api, point, { mapping, excludePid, budget }) {
  const physical = dipPointToPhysical(point, mapping)
  let current = physical && api.elementFromPoint(physical.x, physical.y)?.ref
  const passed = []
  let decorated = false
  try {
    for (let hop = 0; hop < MAX_HOPS && current && !budget.expired(); hop++) {
      const info = api.getElementInfo(current)
      if (!info || info.accessDenied || info.processId === excludePid) return null
      if (isSensitiveControl(info)) return { sensitive: true }
      const role = mapRole(info.controlType, info.ariaRole)
      if (role) {
        if (decorated && !ONE_ACTION_ROLES.has(role)) return null
        const { refs, timedOut } = readChildren(api, current, budget)
        try {
          const name = timedOut
            ? ''
            : readActionableName(api, current, info, role, EVERYWHERE, [], mapping, MAX_CONTEXT_CHARS, budget, refs)
          return { role, name, context: sanitizeText(passed.join(' '), MAX_CONTEXT_CHARS), rect: physicalRectToDip(info.rect, mapping) }
        } finally {
          releaseAll(api, refs)
        }
      }
      if (DECORATION.has(info.controlType)) decorated = true
      else if (info.controlType !== TEXT && info.controlType !== THUMB) return null
      passed.push(api.getName(current))
      const parent = api.getParent(current)
      api.release(current)
      current = parent
    }
    return null
  } finally {
    if (current) api.release(current)
  }
}

function describeFocus(api, { excludePid }) {
  const ref = api.getFocusedElement()?.ref
  if (!ref) return null
  try {
    const info = api.getElementInfo(ref)
    if (!info || info.accessDenied || info.processId === excludePid) return null
    if (isSensitiveControl(info)) return { sensitive: true }
    // Editors such as Word and Notepad are documents, and so is a web page that can't be typed into.
    // This check reads at most one character, and only its yes or no leaves this function.
    const editor = info.controlType === DOCUMENT && api.readTextState(ref, { authorized: true, maxLength: 1 }).ok
    const role = editor ? 'textbox' : mapRole(info.controlType, info.ariaRole)
    return role && { role, name: sanitizeText(api.getName(ref), MAX_CONTEXT_CHARS), context: '' }
  } finally {
    api.release(ref)
  }
}

// `points` are in the same logical pixels as the capture area. An entry is null when Windows can't say.
export function createTargetReader(api, now = () => performance.now()) {
  return {
    describe({ points = [], display = null, displays = null, excludePid = process.pid, budgetMs = 150 } = {}) {
      const startedAt = now()
      const budget = { expired: () => now() - startedAt >= budgetMs }
      const scope = { mapping: { display, displays }, excludePid, budget }
      const focused = describeFocus(api, scope)
      const targets = points.map((point) => describePoint(api, point, scope))
      const result = budget.expired() ? { ok: false, reason: 'timeout' } : { ok: true, focused, targets }
      return { ...result, stats: { elapsedMs: Math.round((now() - startedAt) * 100) / 100 } }
    },
  }
}
