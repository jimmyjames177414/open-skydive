#!/usr/bin/env node
// Windows only. Opens a small test window and reads it with the app's real control reader,
// then checks what Auto-run would do on each spot. It never clicks, types or calls a model.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { createAxCollector, createLocalAxAccess } from '../desktop/ax.mjs'
import { action } from '../src/actions.mjs'
import { createControlObserver } from '../src/local-evidence.mjs'
import { evaluateApproval } from '../src/safety-floor.mjs'

const WINDOW = `
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form -Property @{ Text = 'Approval check'; StartPosition = 'Manual'; Left = 60; Top = 60; Width = 520; Height = 420; TopMost = $true }
function Add($type, $key, $text, $top) {
  $control = New-Object "Windows.Forms.$type" -Property @{ Text = $text; Left = 30; Top = $top; Width = 200; Height = 34; Tag = $key }
  $form.Controls.Add($control); $control
}
$null = Add Button save 'Save' 20
$null = Add Button nameless '' 70
$null = Add Button pay 'Pay $12' 120
$subject = Add TextBox subject '' 170
$password = Add TextBox password '' 220
$password.UseSystemPasswordChar = $true
$form.Add_Shown({
  $form.Activate()
  if ($env:CHECK_FOCUS -eq 'password') { $password.Select() } else { $subject.Select() }
  $spots = @{}
  foreach ($control in $form.Controls) {
    $box = $control.RectangleToScreen($control.ClientRectangle)
    $spots[$control.Tag] = @{ x = $box.X + $box.Width / 2; y = $box.Y + $box.Height / 2 }
  }
  $empty = $form.PointToScreen((New-Object Drawing.Point 400, 330))
  $spots['empty'] = @{ x = $empty.X; y = $empty.Y }
  $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  [Console]::Out.WriteLine((@{ focus = "$($form.Handle):$PID"; width = $screen.Width; height = $screen.Height; spots = $spots } | ConvertTo-Json -Compress -Depth 4))
})
[Windows.Forms.Application]::Run($form)
`

const autoRun = { desktop: true, mode: 'vision', brain: 'single', askPolicy: 'turbo', turbo: true, localAx: true, axTree: false }

async function check(focused, expected) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOW, 'utf16le').toString('base64')],
    { env: { ...process.env, CHECK_FOCUS: focused }, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const collector = createAxCollector()
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line', { signal: AbortSignal.timeout(60000) })
    const { focus, width, height, spots } = JSON.parse(line)
    const area = { x: 0, y: 0, width, height }
    const access = createLocalAxAccess({
      getConfig: () => autoRun,
      hasControl: () => true,
      getFocusToken: () => focus,
      getArea: () => area,
      getPanels: () => [],
      getDisplay: () => ({ id: 1, bounds: area, scaleFactor: 1, physicalOrigin: { x: 0, y: 0 } }),
      getCollector: () => collector,
    })
    let reading
    for (let i = 0; i < 40 && !reading?.ok; i++) {
      await new Promise((resolve) => setTimeout(resolve, 250))
      reading = await access.snapshot({ controlNumbers: true })
    }
    assert.ok(reading.ok, `Could not read the test window: ${reading.reason}`)
    console.log(`${focused} focused: read ${reading.observation.candidates.length} controls in ${reading.stats.elapsedMs} ms`)

    const observe = createControlObserver(access)
    for (const [spot, outcome] of Object.entries(expected)) {
      const at = spots[spot]
      const a = at
        ? action({ name: 'click', x: Math.round((at.x / (width - 1)) * 1000), y: Math.round((at.y / (height - 1)) * 1000) })
        : action({ name: 'type', text: 'hello' })
      const evidence = await observe(a, AbortSignal.timeout(10000))
      const decision = evaluateApproval(a, autoRun, { focus, ...evidence })
      const actual = decision.autoAllowed ? 'runs' : decision.safetyFloor
      console.log(`  ${spot}: ${actual}${evidence.controlLabel ? ` (${evidence.controlLabel})` : ''}`)
      assert.equal(actual, outcome, `${focused} focused, ${spot}`)
    }
  } finally {
    child.kill()
    await collector.close()
  }
}

if (process.platform !== 'win32') throw Error('This check needs Windows')
await check('subject', {
  save: 'runs',
  nameless: 'risk-unknown',
  pay: 'high-risk-action',
  empty: 'risk-unknown',
  password: 'protected-rect',
  typing: 'runs',
})
await check('password', { typing: 'sensitive-field', save: 'sensitive-field' })
console.log('Auto-run asks where it should')
