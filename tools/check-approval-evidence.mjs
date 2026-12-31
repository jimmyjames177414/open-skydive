#!/usr/bin/env node
// Windows only. Opens a small test window under a click-through one, like the app's own pointer layer,
// and then a test page in Edge. Asks Windows about both through the app's real reader, and checks what
// Auto-run would do on each spot. It never clicks, types or calls a model.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { chromium } from 'playwright-core'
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

const PAGE = `<!doctype html><title>Approval check</title><body style="margin:0;font:16px sans-serif">
<ul style="margin:0;padding:0;list-style:none">
  <li style="display:flex;gap:40px;height:60px"><span id="row">Invoice A</span><button id="nameless"><svg width="24" height="24"><circle cx="12" cy="12" r="9"/></svg></button><div id="picture" onclick="1"><svg width="24" height="24"><circle cx="12" cy="12" r="9"/></svg></div><button id="delete">Delete</button></li>
  <li style="display:flex;gap:40px;height:60px"><span>Invoice B</span><button id="deleteAgain">Delete</button></li>
</ul>
<p><a id="link" href="#help">Help</a></p>
<p><label>Subject <input id="subject"></label> <label>Password <input id="password" type="password"></label></p>
<div id="editor" contenteditable role="textbox" aria-label="Message" style="border:1px solid;height:60px;width:300px"></div>`

const tally = []

async function check(where, { width, height, spots }, expected) {
  const collector = createAxCollector()
  const area = { x: 0, y: 0, width, height }
  const display = { id: 1, bounds: area, scaleFactor: 1, physicalOrigin: { x: 0, y: 0 } }
  // Like the app, start the reader before the first question. A busy PC can need longer for that than an answer may take.
  collector.warmup()
  for (const end = Date.now() + 30000; !collector.status().warmed; await new Promise((resolve) => setTimeout(resolve, 50)))
    if (Date.now() > end) throw Error('The reader did not start within 30 seconds')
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
  try {
    for (const [spot, outcome] of Object.entries(expected)) {
      const a = inputs[spot]?.() ?? action({ name: 'click', ...place(spot) })
      const evidence = await observe(a, AbortSignal.timeout(10000))
      const decision = evaluateApproval(a, autoRun, { focus: 'w', ...evidence })
      const actual = decision.autoAllowed ? 'runs' : decision.safetyFloor
      const seen = evidence.axCandidate ?? evidence.axFocusedControl
      tally.push({ line: `${where}, ${spot}: ${actual}, ${seen ? `${seen.role} "${seen.name}"` : 'nothing named'}, ${last.reason ? last.reason + ', ' : ''}${last.stats?.elapsedMs} ms`, ok: actual === outcome, outcome })
      console.log(`${tally.at(-1).ok ? 'ok  ' : 'FAIL'} ${tally.at(-1).line}`)
    }
  } finally {
    await collector.close()
  }
}

// Give a window time to come to the front.
const settle = () => new Promise((resolve) => setTimeout(resolve, 1500))

async function checkWindow(focused, expected) {
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(WINDOW, 'utf16le').toString('base64')],
    { env: { ...process.env, CHECK_FOCUS: focused }, stdio: ['ignore', 'pipe', 'ignore'] },
  )
  try {
    const [line] = await once(createInterface({ input: child.stdout }), 'line', { signal: AbortSignal.timeout(60000) })
    await settle()
    await check(`window, ${focused} focused`, JSON.parse(line), expected)
  } finally {
    child.kill()
  }
}

async function checkPage(cases) {
  const browser = await chromium.launch({ channel: 'msedge', headless: false, args: ['--window-position=40,40', '--window-size=900,640'] })
  try {
    const page = await browser.newPage({ viewport: null })
    await page.setContent(PAGE)
    await page.bringToFront()
    await settle()
    const layout = await page.evaluate(() => {
      const border = (outerWidth - innerWidth) / 2
      const top = screenY + outerHeight - innerHeight - border
      const spots = {}
      for (const element of document.querySelectorAll('[id]')) {
        const box = element.getBoundingClientRect()
        spots[element.id] = { x: screenX + border + box.x + box.width / 2, y: top + box.y + box.height / 2 }
      }
      spots.empty = { x: screenX + border + 600, y: top + 400 }
      return { width: screen.width, height: screen.height, spots }
    })
    for (const [focused, expected] of cases) {
      await page.evaluate((id) => (id ? document.getElementById(id).focus() : document.activeElement?.blur()), focused)
      await check(`page, ${focused ?? 'nothing'} focused`, layout, expected)
    }
  } finally {
    await browser.close()
  }
}

if (process.platform !== 'win32') throw Error('This check needs Windows')
await checkWindow('subject', {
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
})
await checkWindow('password', { typing: 'sensitive-field', space: 'sensitive-field' })
await checkWindow('editor', { typing: 'runs' })
await checkWindow('nameless', { space: 'risk-unknown', typing: 'risk-unknown' })
await checkPage([
  [
    null,
    {
      row: 'runs',
      nameless: 'risk-unknown',
      picture: 'risk-unknown',
      delete: 'high-risk-action',
      deleteAgain: 'high-risk-action',
      link: 'runs',
      empty: 'risk-unknown',
      password: 'protected-rect',
      typing: 'risk-unknown',
    },
  ],
  ['subject', { typing: 'runs' }],
  ['editor', { typing: 'runs' }],
  ['password', { typing: 'sensitive-field' }],
  ['nameless', { space: 'risk-unknown' }],
])
assert.deepEqual(tally.filter(({ ok }) => !ok).map(({ line, outcome }) => `${line}. Expected: ${outcome}`), [])
console.log(`Auto-run asks where it should, in all ${tally.length} cases`)
