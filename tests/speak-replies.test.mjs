import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseVoice, createReplySpeaker, replyOf, speakableText } from '../ui/speak-replies.mjs'

const local = { name: 'Zira', lang: 'en-US', localService: true }
const cloud = { name: 'Cloud', lang: 'en-US', localService: false, default: true }
const settle = () => new Promise((resolve) => setImmediate(resolve))

function setup({ voices = [local], ...options } = {}) {
  const spoken = []
  const values = new Map()
  const listeners = new Set()
  const synth = {
    voices,
    cancels: 0,
    getVoices: () => synth.voices,
    speak: (utterance) => spoken.push(utterance),
    cancel: () => synth.cancels++,
    addEventListener: (_, fn) => listeners.add(fn),
    removeEventListener: (_, fn) => listeners.delete(fn),
    voicesChanged: () => [...listeners].forEach((fn) => fn()),
  }
  const clock = { now: 1000 }
  const speaker = createReplySpeaker({
    synth,
    Utterance: class {
      constructor(text) {
        this.text = text
      }
    },
    storage: { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) },
    now: () => clock.now,
    ...options,
  })
  return { speaker, spoken, synth, clock }
}

test('only finished replies, follow-up answers and errors are read out', () => {
  assert.equal(replyOf({ phase: 'done', text: 'Done', answer: 'Paris' }), 'Paris')
  assert.equal(replyOf({ phase: 'done', text: '完成' }, () => 'Done'), 'Done')
  assert.equal(replyOf({ phase: 'error', text: 'Failed' }), 'Failed')
  assert.equal(replyOf({ phase: 'paused', followUp: true, text: 'Because' }), 'Because')
  for (const phase of ['idle', 'thinking', 'running', 'review', 'paused'])
    assert.equal(replyOf({ phase, text: 'Working' }), '')
})

test('undo and usage suffixes do not stop a status from being translated', () => {
  const t = (text) => (text === '已完成' ? 'Done' : text)
  assert.equal(replyOf({ phase: 'done', text: '已完成 · /undo Notepad #1 · scroll (0, 600)' }, t), 'Done')
  assert.equal(replyOf({ phase: 'done', text: '已完成 · 2k', report: { budget: '2k' } }, t), 'Done')
  assert.equal(
    replyOf({ phase: 'done', text: '已完成 · 2k · /undo Notepad #1', report: { budget: '2k' } }, t),
    'Done',
  )
})

test('a reply that arrives while the user is talking is not spoken', async () => {
  const { speaker, spoken } = setup({ userTalking: () => true })
  speaker.onState({ phase: 'done', answer: 'Four' })
  await settle()
  assert.equal(spoken.length, 0)
  assert.equal(speaker.holdsMic(), false)
})

test('markup and links are dropped and long replies end at a sentence', () => {
  assert.equal(speakableText('## Hi\n- **See** [docs](https://a.b/c) `x` https://a.b'), 'Hi See docs x')
  const long = speakableText('One short sentence here. '.repeat(60))
  assert.ok(long.length <= 600 && long.endsWith('here.'))
})

test('a cloud voice is never chosen, even as the default', () => {
  assert.equal(chooseVoice([cloud, local], 'Hello', 'en'), local)
  assert.equal(chooseVoice([cloud], 'Hello', 'en'), null)
  const zh = { lang: 'zh-CN', localService: true }
  assert.equal(chooseVoice([local, zh], '你好', 'en'), zh)
  assert.equal(chooseVoice([local, zh], 'Hello', 'es'), null)
})

test('a reply rendered twice is spoken once, and again after new work', async () => {
  const { speaker, spoken } = setup()
  const done = { phase: 'done', answer: 'Four' }
  speaker.onState(done)
  speaker.onState(done)
  await settle()
  assert.deepEqual(spoken.map((u) => [u.text, u.voice]), [['Four', local]])
  speaker.onState({ phase: 'thinking' })
  speaker.onState(done)
  await settle()
  assert.equal(spoken.length, 2)
  speaker.stop()
})

test('new work cancels the voice, while a return to idle lets it finish', async () => {
  const { speaker } = setup()
  speaker.onState({ phase: 'done', answer: 'Four' })
  await settle()
  speaker.onState({ phase: 'idle' })
  assert.equal(speaker.holdsMic(), true)
  speaker.onState({ phase: 'thinking' })
  assert.equal(speaker.holdsMic(), true, 'echo tail')
})

test('the mic is held while speaking and briefly after, but not when the user takes it', async () => {
  const { speaker, spoken, clock } = setup()
  assert.equal(speaker.holdsMic(), false)
  await speaker.speak('Hello')
  assert.equal(speaker.holdsMic(), true)
  spoken[0].onend()
  assert.equal(speaker.holdsMic(), true)
  clock.now += 400
  assert.equal(speaker.holdsMic(), false)
  await speaker.speak('Again')
  speaker.yieldToMic()
  assert.equal(speaker.holdsMic(), false)
})

test('a late end event from a cancelled reply does not stop the next one', async () => {
  const { speaker, spoken, clock } = setup()
  await speaker.speak('First')
  await speaker.speak('Second')
  spoken[0].onerror()
  clock.now += 5000
  assert.equal(speaker.holdsMic(), true)
  speaker.stop()
})

test('a lost end event cannot hold the mic for ever', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { speaker, clock } = setup()
  await speaker.speak('Hello')
  t.mock.timers.tick(5000 + 5 * 250)
  clock.now += 400
  assert.equal(speaker.holdsMic(), false)
})

test('voices that load late are waited for, and a stop meanwhile wins', async () => {
  const { speaker, spoken, synth } = setup({ voices: [] })
  const first = speaker.speak('Hello')
  synth.voices = [local]
  synth.voicesChanged()
  assert.equal(await first, true)
  assert.equal(spoken.length, 1)
  synth.voices = []
  const second = speaker.speak('Never')
  speaker.stop()
  synth.voices = [local]
  synth.voicesChanged()
  await second
  assert.equal(spoken.length, 1)
})

test('switched off or without a local voice, nothing is spoken', async () => {
  const off = setup()
  assert.equal(off.speaker.enabled(), true)
  off.speaker.setEnabled(false)
  off.speaker.onState({ phase: 'done', answer: 'Four' })
  await settle()
  assert.equal(off.spoken.length, 0)
  const cloudOnly = setup({ voices: [cloud] })
  assert.equal(await cloudOnly.speaker.speak('Hello'), false)
  assert.equal(cloudOnly.speaker.holdsMic(), false)
  assert.equal(await setup({ synth: null }).speaker.speak('Hello'), false)
})
