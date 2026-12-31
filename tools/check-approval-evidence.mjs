#!/usr/bin/env node
// Windows only. Opens a small test window under a click-through one, like the app's own pointer layer,
// asks Windows about it through the app's real reader, and checks what Auto-run would do on each spot.
// It never clicks, types or calls a model.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { createAxCollector } from '../desktop/ax.mjs'
import { action } from '../src/actions.mjs'
import { createControlObserver } from '../src/local-evidence.mjs'
import { evaluateApproval } from '../src/safety-floor.mjs'

const WINDOW = `
$ProgressPreference = 'SilentlyContinue'
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
public class ClickThrough : System.Windows.Forms.Form {
  protected override bool ShowWithoutActivation { get { return true; } }
  protected override System.Windows.Forms.CreateParams CreateParams {
    get { var p = base.CreateParams; p.ExStyle |= 0x80000 | 0x20 | 0x8000000 | 0x8; return p; }
  }
}
'@
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form -Property @{ Text = 'Approval check'; StartPosition = 'Manual'; Left = 60; Top = 60; Width = 560; Height = 560; TopMost = $true }
function Add($type, $key, $text, $left, $top) {
  $control = New-Object "Windows.Forms.$type" -Property @{ Text = $text; Left = $left; Top = $top; Width = 200; Height = 34; Tag = $key }
  $form.Controls.Add($control); $control
}
$null = Add Button save 'Save' 30 20
$null = Add Button nameless '' 30 70
$null = Add Button pay 'Pay $12' 30 120
$null = Add Button delete 'Delete' 260 20
$null = Add Button deleteAgain 'Delete' 260 70
$null = Add TextBox subject '' 30 170
$null = (Add TextBox password '' 30 220).UseSystemPasswordChar = $true
$null = Add RichTextBox editor '' 30 270
$null = (Add RichTextBox page '' 30 320).ReadOnly = $true
$list = Add ListBox list '' 30 370
$list.Height = 60
$null = $list.Items.Add('Invoice A')
$slider = Add TrackBar slider '' 260 370
$slider.AccessibleName = 'Volume'
$layer = New-Object ClickThrough -Property @{ FormBorderStyle = 'None'; StartPosition = 'Manual'; Left = 0; Top = 0; Width = 900; Height = 700; TopMost = $true; Opacity = 0.05; ShowInTaskbar = $false }
$form.Add_Shown({
  $layer.Show()
  $form.Activate()
  ($form.Controls | Where-Object Tag -eq $env:CHECK_FOCUS).Select()
  $spots = @{}
  foreach ($control in $form.Controls) {
    $box = $control.RectangleToScreen($control.ClientRectangle)
    $spots[$control.Tag] = @{ x = $box.X + $box.Width / 2; y = $box.Y + $(if ($control.Tag -eq 'list') { 8 } else { $box.Height / 2 }) }
  }
  $empty = $form.PointToScreen((New-Object Drawing.Point 480, 480))
  $spots['empty'] = @{ x = $empty.X; y = $empty.Y }
  $screen = [Windows.Forms.Screen]::PrimaryScreen.Bounds
  [Console]::Out.WriteLine((@{ width = $screen.Width; height = $screen.Height; spots = $spots } | ConvertTo-Json -Compress -Depth 4))
})
[Windows.Forms.Application]::Run($form)
`

const autoRun = { desktop: true, mode: 'vision', brain: 'single', askPolicy: 'turbo', turbo: true, localAx: true, axTree: false }

async function check(focused, expected) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOW, 'utf16le').toString('base64')],
    { env: { ...process.env, CHECK_FOCUS: focused }, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  const collector = createAxCollector()
  const failures = []
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line', { signal: AbortSignal.timeout(60000) })
    const { width, height, spots } = JSON.parse(line)
    const area = { x: 0, y: 0, width, height }
    const display = { id: 1, bounds: area, scaleFactor: 1, physicalOrigin: { x: 0, y: 0 } }
    let last
    const observe = createControlObserver({
      getArea: () => area,
      read: async (request, signal) => (last = await collector.describe({ ...request, display, excludePid: process.pid, budgetMs: 500 }, signal)),
    })
    const place = (spot) => ({ x: Math.round((spots[spot].x / (width - 1)) * 1000), y: Math.round((spots[spot].y / (height - 1)) * 1000) })
    const inputs = {
      typing: () => action({ name: 'type', text: 'hello' }),
      space: () => action({ name: 'key', key: 'space' }),
      dragSlider: () => action({ name: 'drag', ...place('slider'), x2: place('slider').x + 20, y2: place('slider').y }),
      dragToDelete: () => action({ name: 'drag', ...place('list'), x2: place('delete').x, y2: place('delete').y }),
    }
    // Give the window time to come to the front.
    await new Promise((resolve) => setTimeout(resolve, 1500))
    for (const [spot, outcome] of Object.entries(expected)) {
      const a = inputs[spot]?.() ?? action({ name: 'click', ...place(spot) })
      const evidence = await observe(a, AbortSignal.timeout(10000))
      const decision = evaluateApproval(a, autoRun, { focus: 'w', ...evidence })
      const actual = decision.autoAllowed ? 'runs' : decision.safetyFloor
      const seen = evidence.axCandidate ?? evidence.axFocusedControl
      console.log(`${actual === outcome ? 'ok  ' : 'FAIL'} ${focused} focused, ${spot}: ${actual}, ${seen ? `${seen.role} "${seen.name}"` : 'nothing named'}, ${last.stats?.elapsedMs} ms`)
      if (actual !== outcome) failures.push(`${spot}: ${actual}, expected ${outcome}`)
    }
  } finally {
    child.kill()
    await collector.close()
  }
  return failures
}

if (process.platform !== 'win32') throw Error('This check needs Windows')
const failures = [
  ...(await check('subject', {
    save: 'runs',
    nameless: 'risk-unknown',
    pay: 'high-risk-action',
    delete: 'high-risk-action',
    deleteAgain: 'high-risk-action',
    list: 'runs',
    empty: 'risk-unknown',
    password: 'protected-rect',
    dragSlider: 'runs',
    dragToDelete: 'risk-unknown',
    typing: 'runs',
  })),
  ...(await check('password', { typing: 'sensitive-field', space: 'sensitive-field' })),
  ...(await check('editor', { typing: 'runs' })),
  ...(await check('page', { typing: 'risk-unknown' })),
  ...(await check('nameless', { space: 'risk-unknown', typing: 'risk-unknown' })),
]
assert.deepEqual(failures, [])
console.log('Auto-run asks where it should')
