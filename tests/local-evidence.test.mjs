import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { action, observedLabel } from '../src/actions.mjs'
import { createControlObserver, localEvidence } from '../src/local-evidence.mjs'
import { evaluateApproval } from '../src/safety-floor.mjs'
import { Session } from '../src/session.mjs'

const area = { x: 0, y: 0, width: 1001, height: 1001 }
const autoRun = { desktop: true, mode: 'vision', brain: 'single', askPolicy: 'turbo', turbo: true, axTree: false, localAx: true }
const done = { name: 'done', text: 'ok' }
const click = (x, y) => action({ name: 'click', x, y })
const type = action({ name: 'type', text: 'hello' })

// Each control is [role, name, x, y, width, height, extra] on a screen where one unit is one pixel.
function screen(controls, extra = {}) {
  const candidates = []
  const bindings = {}
  controls.forEach(([role, name, x, y, width, height, more = {}], i) => {
    const id = 'c' + i
    candidates.push({ id, role, name, context: '', x: x + width / 2, y: y + height / 2, width, height, ...more })
    bindings[id] = { id, windowId: 'w', role, name, rawRect: { x, y, width, height } }
  })
  return { observationId: 'o', windowId: 'w', scope: { area }, candidates, bindings, protectedRects: [], ...extra }
}
const decide = (a, observation) => evaluateApproval(a, autoRun, { focus: 'w', ...localEvidence(observation, a) })

test('Auto-run asks when this PC cannot say what a click, drag or typing would land on', () => {
  const save = screen([['button', 'Save', 100, 100, 80, 30], ['button', '', 300, 100, 30, 30]])
  assert.equal(decide(click(120, 110), save).autoAllowed, true)

  for (const [label, a, observation] of [
    ['a control without a name', click(310, 110), save],
    ['an empty spot', click(700, 700), save],
    ['no reading at all', click(120, 110), null],
    ['a reading that cannot see overlapping windows', click(120, 110), { ...save, occlusionVerified: false }],
    ['a read-only reading', click(120, 110), { ...save, readOnly: true }],
    ['a malformed reading', click(120, 110), { candidates: [] }],
    ['double-click', action({ name: 'doubleClick', x: 700, y: 700 }), save],
    ['right-click', action({ name: 'rightClick', x: 700, y: 700 }), save],
    ['drag from an unknown spot', action({ name: 'drag', x: 700, y: 700, x2: 800, y2: 800 }), save],
    ['typing with no focused field', type, save],
    ['typing while a button is focused', type, screen([['button', 'Save', 100, 100, 80, 30, { focused: true }]])],
  ]) {
    const decision = decide(a, observation)
    assert.equal(decision.requiresReview, true, label)
    assert.equal(decision.safetyFloor, 'risk-unknown', label)
    assert.ok(decision.reviewReason, label)
  }
})

test('the name this PC reads decides, not what the model says about the click', () => {
  const rows = screen([
    ['listitem', 'Old invoices', 0, 200, 900, 40],
    ['button', 'Delete', 800, 205, 60, 30],
    ['button', 'Pay now', 100, 400, 100, 30],
  ])
  assert.equal(decide(click(100, 220), rows).autoAllowed, true)
  assert.equal(decide(click(820, 220), rows).safetyFloor, 'high-risk-action')
  assert.equal(decide(click(120, 410), rows).safetyFloor, 'high-risk-action')
  const focusedDelete = screen([['button', 'Delete', 800, 205, 60, 30, { focused: true }], ['button', 'Save', 100, 400, 100, 30]])
  assert.equal(decide(click(120, 410), focusedDelete).autoAllowed, true)
  const calm = action({ name: 'click', x: 820, y: 220, note: 'Open the invoice' })
  assert.equal(decide(calm, rows).requiresReview, true)
})

test('password fields stop typing, keys, clicks and drags', () => {
  const rawRect = { x: 100, y: 300, width: 200, height: 30 }
  const login = screen([['textbox', 'User name', 100, 200, 200, 30]], { protectedRects: [{ rawRect, focused: true }] })
  assert.equal(decide(type, login).safetyFloor, 'sensitive-field')
  assert.equal(decide(action({ name: 'key', key: 'tab' }), login).safetyFloor, 'sensitive-field')
  const idle = { ...login, protectedRects: [{ rawRect }] }
  assert.equal(decide(click(150, 310), idle).safetyFloor, 'protected-rect')
  assert.equal(decide(action({ name: 'drag', x: 150, y: 210, x2: 150, y2: 310 }), idle).safetyFloor, 'protected-rect')
  const unknown = { ...login, protectedRects: [], sensitiveBoundaryUnknown: true }
  assert.equal(decide(click(150, 210), unknown).requiresReview, true)
})

test('typing into a focused text field and keys on a harmless control still run by themselves', () => {
  const field = screen([['textbox', 'Subject', 100, 200, 400, 30, { focused: true }]])
  assert.equal(decide(type, field).autoAllowed, true)
  assert.equal(decide(action({ name: 'key', key: 'tab' }), field).autoAllowed, true)
  const card = screen([['textbox', 'Card number', 100, 200, 400, 30, { focused: true }]])
  assert.equal(decide(type, card).safetyFloor, 'sensitive-field')
  const erase = screen([['button', 'Delete', 100, 200, 60, 30, { focused: true }]])
  assert.equal(decide(action({ name: 'key', key: 'space' }), erase).safetyFloor, 'high-risk-action')
})

test('the observer reads twice when a program lists nothing useful at first, and never throws', async () => {
  const signal = new AbortController().signal
  const empty = { ok: true, observation: screen([]) }
  const ready = { ok: true, observation: screen([['button', 'Save', 100, 100, 80, 30]]) }
  const replies = [empty, ready]
  const reads = []
  const observe = createControlObserver({ retryDelay: 0, snapshot: async (options) => (reads.push(options), replies.shift()) })
  assert.equal((await observe(click(120, 110), signal)).controlLabel, 'Save')
  assert.deepEqual(reads, [{ controlNumbers: true }, { controlNumbers: true }])

  let calls = 0
  const broken = createControlObserver({ retryDelay: 0, snapshot: async () => { calls++; throw Error('reader crashed') } })
  assert.deepEqual(await broken(click(120, 110), signal), { needsEvidence: true })
  assert.equal(calls, 2)
  await assert.rejects(broken(click(120, 110), AbortSignal.abort()), { name: 'AbortError' })
})

function run(plan, observation, config = {}) {
  const performed = []
  const looked = []
  const planned = []
  const observe = createControlObserver({ retryDelay: 0, snapshot: async () => ({ ok: true, observation }) })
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
  const observation = screen([['button', 'Save', 100, 100, 80, 30]])
  const unknown = run([{ name: 'click', x: 700, y: 700 }], observation)
  const work = unknown.session.submit('Click the icon')
  assert.equal(await settle(unknown.session), 'review')
  assert.equal(unknown.performed.length, 0)
  unknown.session.review(unknown.session.state.id, true)
  await work
  assert.equal(unknown.performed.length, 1)

  const known = run([{ name: 'click', x: 120, y: 110 }], observation)
  await known.session.submit('Save it')
  assert.equal(known.session.state.phase, 'done')
  assert.deepEqual(known.looked, ['click'])
  // What was read stays in the approval step.
  assert.equal(known.performed[0][observedLabel], undefined)
  assert.ok(known.planned.length > 1 && known.planned.every((sent) => !sent.includes('Save')))
})

test('Confirm Each Step asks as before without the extra reading', async () => {
  const always = run([{ name: 'click', x: 120, y: 110 }], screen([]), { askPolicy: 'always', turbo: false })
  const work = always.session.submit('Save it')
  assert.equal(await settle(always.session), 'review')
  assert.deepEqual(always.looked, [])
  always.session.stop()
  await work
})

test('the desktop app always supplies the reading', async () => {
  const main = await readFile(new URL('../desktop/main.mjs', import.meta.url), 'utf8')
  assert.match(main, /^  observeControls: createControlObserver\(approvalAx\),$/m)
  assert.match(main, /^const approvalAx = createLocalAxAccess\(localAxOptions\)$/m)
})
