import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { WIN_CONTROL_TYPE } from '../desktop/ax-windows.mjs'
import { createTargetReader } from '../desktop/ax-windows-targets.mjs'
import { action, observedLabel } from '../src/actions.mjs'
import { createControlObserver } from '../src/local-evidence.mjs'
import { evaluateApproval } from '../src/safety-floor.mjs'
import { Session } from '../src/session.mjs'
import { t } from '../ui/language.mjs'

const area = { x: 0, y: 0, width: 1001, height: 1001 }
const autoRun = { desktop: true, mode: 'vision', brain: 'single', askPolicy: 'turbo', turbo: true, axTree: false, localAx: true }
const done = { name: 'done', text: 'ok' }
const click = (x, y, more) => action({ name: 'click', x, y, ...more })
const type = action({ name: 'type', text: 'hello' })
const key = (name) => action({ name: 'key', key: name })

// A stand-in for Windows: nested controls of [type, name, [x, y, width, height], extra, children].
// The deepest control under a point is what Windows reports, whether or not it has a name.
function windows(tree, { broken = false } = {}) {
  let open = 0
  const all = []
  const add = ([controlType, name, box, extra = {}, children = []], parent) => {
    const [x, y, width, height] = box
    const node = { controlType: WIN_CONTROL_TYPE[controlType], name, parent, rect: { x, y, width, height }, ...extra }
    all.push(node)
    node.children = children.map((child) => add(child, node))
    return node
  }
  add(['WINDOW', 'Files', [0, 0, 1001, 1001], {}, tree], null)
  const ref = (node) => (node ? (open++, { node }) : null)
  const inside = ({ rect }, x, y) => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height
  return {
    get open() {
      return open
    },
    elementFromPoint: (x, y) => (broken ? { ref: null } : { ref: ref(all.findLast((node) => inside(node, x, y))) }),
    getFocusedElement: () => ({ ref: broken ? null : ref(all.find((node) => node.focused)) }),
    getElementInfo: ({ node }) => ({ isPassword: false, isEnabled: true, processId: 5000, ...node }),
    getName: ({ node }) => node.name,
    getParent: ({ node }) => ref(node.parent),
    getChildren: ({ node }) => node.children.map(ref),
    readTextState: ({ node }) => ({ ok: node.editable === true }),
    release: () => open--,
  }
}

const observer = (api, options) => createControlObserver({ getArea: () => area, retryDelay: 0, read: (request) => createTargetReader(api).describe({ ...request, excludePid: 1 }), ...options })
async function decide(a, api, context = {}) {
  const evidence = await observer(api)(a, new AbortController().signal)
  assert.equal(api.open, 0, 'every Windows object is released')
  return evaluateApproval(a, autoRun, { focus: 'w', ...context, ...evidence })
}
async function asks(a, api, why, context) {
  const decision = await decide(a, api, context)
  assert.equal(decision.requiresReview, true, JSON.stringify(a))
  assert.equal(decision.safetyFloor, why, JSON.stringify(a))
  assert.ok(decision.reviewReason)
}
async function runs(a, api, context) {
  assert.equal((await decide(a, api, context)).autoAllowed, true, JSON.stringify(a))
}

const row = (name, y, children = []) => ['LIST_ITEM', name, [0, y, 900, 40], {}, [['TEXT', name, [10, y + 10, 200, 20]], ...children]]

test('Auto-run asks before a click on something without a name', async () => {
  const api = windows([['BUTTON', 'Save', [100, 100, 80, 30]], ['BUTTON', '', [300, 100, 30, 30]]])
  await runs(click(120, 110), api)
  await asks(click(310, 110), api, 'risk-unknown')
  await asks(click(700, 700), api, 'risk-unknown')
  assert.match(t((await decide(click(310, 110), api)).reviewReason), /a button has no name/)
  await asks(action({ name: 'doubleClick', x: 310, y: 110 }), api, 'risk-unknown')
  await asks(action({ name: 'rightClick', x: 700, y: 700 }), api, 'risk-unknown')
  await asks(click(120, 110), windows([], { broken: true }), 'risk-unknown')
  // Text that happens to be read off the screen nearby is not the name of the button.
  await asks(click(310, 110), api, 'risk-unknown', { observedLabel: 'Invoice' })
})

test('a button inside a row is never taken for the row', async () => {
  const api = windows([
    row('Invoice A', 200, [['BUTTON', '', [800, 205, 30, 30]], ['BUTTON', 'Delete', [840, 205, 50, 30]]]),
    row('Invoice B', 250, [['IMAGE', '', [800, 255, 30, 30]], ['BUTTON', 'Delete', [840, 255, 50, 30]]]),
    row('Invoice C', 300, [['TEXT', 'Delete', [840, 305, 50, 30]]]),
  ])
  await runs(click(50, 220), api)
  await asks(click(815, 220), api, 'risk-unknown')
  await asks(click(815, 270), api, 'risk-unknown')
  await asks(click(860, 220), api, 'high-risk-action')
  await asks(click(860, 270), api, 'high-risk-action')
  await asks(click(860, 320), api, 'high-risk-action')
})

test('the name Windows gives decides, not what the model says about the click', async () => {
  const api = windows([['BUTTON', 'Pay now', [100, 400, 100, 30], {}, [['IMAGE', '', [105, 405, 20, 20]]]]])
  await asks(click(150, 410), api, 'high-risk-action')
  await asks(click(110, 410, { note: 'Open the invoice' }), api, 'high-risk-action')
})

test('password fields stop clicks, drags, typing and keys', async () => {
  const field = ['EDIT', 'Password', [100, 300, 200, 30], { isPassword: true }]
  const idle = windows([field, ['EDIT', 'User name', [100, 200, 200, 30], { focused: true }]])
  await asks(click(150, 310), idle, 'protected-rect')
  await asks(action({ name: 'drag', x: 150, y: 210, x2: 150, y2: 310 }), idle, 'protected-rect')
  await runs(type, idle)
  const focused = windows([[...field.slice(0, 3), { isPassword: true, focused: true }]])
  await asks(type, focused, 'sensitive-field')
  await asks(key('tab'), focused, 'sensitive-field')
})

test('typing needs a text field, and an editor counts as one', async () => {
  const box = [100, 200, 400, 30]
  const focused = (controlType, name, extra) => windows([[controlType, name, box, { focused: true, ...extra }]])
  await runs(type, focused('EDIT', ''))
  await runs(type, focused('DOCUMENT', 'Letter', { editable: true }))
  await asks(type, focused('DOCUMENT', 'Web page'), 'risk-unknown')
  await asks(type, focused('BUTTON', 'Save'), 'risk-unknown')
  await asks(type, windows([]), 'risk-unknown')
  await asks(type, focused('EDIT', 'Card number'), 'sensitive-field')
})

test('Space asks before it presses a button nobody can name', async () => {
  const focused = (name) => windows([['BUTTON', name, [100, 200, 60, 30], { focused: true }]])
  await runs(key('space'), focused('Mute'))
  await runs(key('tab'), focused(''))
  await asks(key('space'), focused(''), 'risk-unknown')
  await asks(key('space'), windows([]), 'risk-unknown')
  await asks(key('space'), focused('Delete'), 'high-risk-action')
})

test('a drag runs only inside one named control', async () => {
  const drag = (x, y, x2, y2) => action({ name: 'drag', x, y, x2, y2 })
  const api = windows([['SLIDER', 'Volume', [100, 100, 300, 20], {}, [['THUMB', '', [100, 100, 20, 20]]]], row('report.docx', 200), row('Archive', 250)])
  await runs(drag(110, 110, 300, 110), api)
  await asks(drag(50, 220, 50, 270), api, 'risk-unknown')
  await asks(drag(50, 220, 700, 700), api, 'risk-unknown')
  await asks(drag(700, 700, 50, 220), api, 'risk-unknown')
})

test('the observer reads twice when a program says nothing at first, and never throws', async () => {
  const signal = new AbortController().signal
  const replies = [{ ok: true, targets: [null] }, { ok: true, targets: [{ role: 'button', name: 'Save' }] }]
  const observe = createControlObserver({ getArea: () => area, retryDelay: 0, read: async () => replies.shift() })
  assert.equal((await observe(click(120, 110), signal)).targetKnown, true)

  for (const read of [() => { throw Error('display is gone') }, async () => { throw Error('reader crashed') }, async () => ({ ok: false, reason: 'timeout' }), () => undefined]) {
    const broken = createControlObserver({ getArea: () => area, retryDelay: 0, read })
    assert.equal((await broken(click(120, 110), signal)).targetKnown, false)
    assert.equal((await broken(type, signal)).targetKnown, false)
    await assert.rejects(broken(click(120, 110), AbortSignal.abort()), { name: 'AbortError' })
  }
})

function run(plan, api, { config = {}, host = {} } = {}) {
  const performed = []
  const looked = []
  const planned = []
  const observe = observer(api)
  const session = new Session(
    {
      perform: (a) => performed.push(a),
      focusToken: () => 'w',
      focusName: () => 'Editor',
      observeControls: (a, signal) => (looked.push(a.name), observe(a, signal)),
      async plan(task) {
        await task.observeAfterInput(async () => 'screen-' + task.history.length, String)
        planned.push(JSON.stringify(task.history))
        return task.history.length ? [done] : plan
      },
      ...host,
    },
    () => {},
  )
  session.config = { ...session.config, ...autoRun, countdown: false, quick: false, ...config }
  return { session, performed, looked, planned }
}
async function settle(session) {
  for (let i = 0; i < 100 && !['review', 'done', 'error'].includes(session.state.phase); i++) await new Promise((r) => setTimeout(r, 5))
  return session.state.phase
}

test('a running task pauses on an unknown target and carries on alone for a known one', async () => {
  const api = windows([['BUTTON', 'Save', [100, 100, 80, 30]]])
  const unknown = run([{ name: 'click', x: 700, y: 700 }], api)
  const work = unknown.session.submit('Click the icon')
  assert.equal(await settle(unknown.session), 'review')
  assert.equal(unknown.performed.length, 0)
  unknown.session.review(unknown.session.state.id, true)
  await work
  assert.equal(unknown.performed.length, 1)

  const known = run([{ name: 'click', x: 120, y: 110 }], api)
  await known.session.submit('Save it')
  assert.equal(known.session.state.phase, 'done')
  assert.deepEqual(known.looked, ['click'])
  // What was read stays in the approval step.
  assert.equal(known.performed[0][observedLabel], undefined)
  assert.ok(known.planned.length > 1 && known.planned.every((sent) => !sent.includes('Save')))
})

test('typing is checked again at the last moment, in case the focus moved to another field', async () => {
  const field = { axFocusedControl: { role: 'textbox', name: 'Subject' }, targetKnown: true }
  const answers = [field, { sensitiveFocused: true, targetKnown: false }]
  const moved = run([{ name: 'type', text: 'hello' }], null, { host: { observeControls: async () => answers.shift() ?? answers.at(-1) ?? { sensitiveFocused: true, targetKnown: false } } })
  const work = moved.session.submit('Type hello')
  assert.equal(await settle(moved.session), 'review')
  assert.equal(moved.performed.length, 0)
  moved.session.stop()
  await work
})

test('Confirm Each Step asks as before without the extra reading', async () => {
  const always = run([{ name: 'click', x: 120, y: 110 }], windows([]), { config: { askPolicy: 'always', turbo: false } })
  const work = always.session.submit('Save it')
  assert.equal(await settle(always.session), 'review')
  assert.deepEqual(always.looked, [])
  always.session.stop()
  await work
})

test('the Windows app supplies the reading', async () => {
  const main = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /process\.platform === 'win32' && \{\s+observeControls: createControlObserver\(/)
})
