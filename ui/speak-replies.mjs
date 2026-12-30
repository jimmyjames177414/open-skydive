// Added in the jimmyjames177414/open-skydive fork: reads finished replies aloud.
// Only voices installed on this computer are used, so no reply text leaves the machine.

const STORAGE_KEY = 'speakReplies'
const MAX_CHARS = 600
const VOICES_TIMEOUT_MS = 2000
// Room echo outlasts the voice; without this tail the open mic can hear the last word.
const ECHO_TAIL_MS = 400
const CJK = /[\u3400-\u9fff]/

export function speakableText(text) {
  const plain = String(text ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*(?:#{1,6}|[-*+]|>)\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= MAX_CHARS) return plain
  const cut = plain.slice(0, MAX_CHARS)
  const sentence = Math.max(...['. ', '! ', '? ', '。', '！', '？'].map((mark) => cut.lastIndexOf(mark)))
  if (sentence > MAX_CHARS / 2) return cut.slice(0, sentence + 1)
  const space = cut.lastIndexOf(' ')
  return space > MAX_CHARS / 2 ? cut.slice(0, space) : cut
}

export function chooseVoice(voices, text, uiLang) {
  const wanted = CJK.test(text) ? 'zh' : uiLang === 'zh' ? 'en' : uiLang
  const matches = voices.filter(
    (voice) => voice.localService === true && voice.lang.toLowerCase().split(/[-_]/)[0] === wanted,
  )
  return matches.find((voice) => voice.default) || matches[0] || null
}

// The host appends an undo command and a usage total. Neither is speech, and either one hides the
// fixed Chinese status from the translator.
function withoutSuffixes({ text = '', report }) {
  const status = text.replace(/ · \/undo .*$/s, '')
  const budget = report?.budget ? ' · ' + report.budget : ''
  return budget && status.endsWith(budget) ? status.slice(0, -budget.length) : status
}

// What a session state should have read out, or '' for progress, approvals and plain pauses.
export function replyOf(state, translate = (text) => text) {
  if (!state) return ''
  if (state.phase === 'done') return state.answer || translate(withoutSuffixes(state))
  if (state.phase === 'error') return translate(state.text || '')
  if (state.phase === 'paused' && state.followUp) return state.answer || state.text || ''
  return ''
}

export function createReplySpeaker({
  synth = globalThis.speechSynthesis,
  Utterance = globalThis.SpeechSynthesisUtterance,
  storage = globalThis.localStorage,
  uiLang = 'en',
  translate,
  userTalking = () => false,
  now = Date.now,
} = {}) {
  let run = 0
  let speaking = false
  let quietUntil = 0
  let lastReply = ''
  let watchdog = null

  const enabled = () => storage?.getItem(STORAGE_KEY) !== 'off'

  function stop() {
    run++
    clearTimeout(watchdog)
    if (speaking) quietUntil = now() + ECHO_TAIL_MS
    speaking = false
    synth?.cancel()
  }

  // Chromium fills the voice list in the background, so the first call can return nothing.
  function loadVoices() {
    const voices = synth.getVoices()
    if (voices.length) return Promise.resolve(voices)
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        synth.removeEventListener('voiceschanged', finish)
        resolve(synth.getVoices())
      }
      const timer = setTimeout(finish, VOICES_TIMEOUT_MS)
      synth.addEventListener('voiceschanged', finish)
    })
  }

  // Resolves to false only when this computer cannot speak the text.
  async function speak(text) {
    stop()
    if (!synth || !Utterance) return false
    const words = speakableText(text)
    if (!words) return true
    const mine = run
    const voices = await loadVoices()
    if (mine !== run) return true
    const voice = chooseVoice(voices, words, uiLang)
    if (!voice) return false
    const utterance = new Utterance(words)
    utterance.voice = voice
    utterance.lang = voice.lang
    utterance.onend = utterance.onerror = () => {
      if (mine === run) stop()
    }
    speaking = true
    // A lost end event must not leave the microphone silenced.
    watchdog = setTimeout(stop, 5000 + words.length * 250)
    synth.speak(utterance)
    return true
  }

  return {
    enabled,
    stop,
    speak,
    setEnabled(on) {
      storage?.setItem(STORAGE_KEY, on ? 'on' : 'off')
      if (!on) stop()
    },
    // The same state is rendered more than once; each reply is read once.
    onState(state) {
      const reply = replyOf(state, translate)
      if (!reply) {
        lastReply = ''
        // The host returns to idle by itself after a finished task: let the voice finish.
        if (state?.phase !== 'idle') stop()
        return
      }
      if (reply === lastReply) return
      lastReply = reply
      // Speaking now would silence the rest of the user's sentence; the reply stays on screen.
      if (enabled() && !userTalking()) void speak(reply)
    },
    // While true, microphone samples are the computer's own voice.
    holdsMic: () => speaking || now() < quietUntil,
    // The user is about to talk: stop, and do not clip their first word.
    yieldToMic() {
      stop()
      quietUntil = 0
    },
  }
}
