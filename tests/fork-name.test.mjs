import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const read = (file) => readFileSync(new URL(file, root), 'utf8')

// These lines name files or folders that keep upstream's name on purpose.
const kept = [
  ['desktop/start.mjs', /as Open Skydive\.$/],
  ['desktop/start.mjs', /app\.setPath\('userData', join\(app\.getPath\('appData'\), 'Open Skydive'\)\)$/],
  ['desktop/main.mjs', /app\.setPath\('userData', join\(app\.getPath\('appData'\), 'Open Skydive'\)\)$/],
  ['desktop/updater.mjs', /Open Skydive\.(?:update-|app)/],
]

// An upstream merge can bring one of its names in without a conflict.
test('the app and its Windows installer show the name The Line', () => {
  const files = ['ui/', 'desktop/'].flatMap((dir) =>
    readdirSync(new URL(dir, root), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(?:mjs|html|py)$/.test(entry.name))
      .map((entry) => dir + entry.name),
  )
  files.push('package.json', 'tools/windows.nsi', 'tools/demo.mjs', 'scripts/install.ps1')
  const found = files.flatMap((file) =>
    read(file)
      .split(/\r?\n/)
      .filter((line) => /(?:Open|Valen) Skydive/.test(line) && !line.includes('CompanyName'))
      .filter((line) => !kept.some(([name, pattern]) => name === file && pattern.test(line)))
      .map((line) => file + ': ' + line.trim()),
  )
  assert.deepEqual(found, [])
  assert.equal(JSON.parse(read('package.json')).productName, 'The Line')
})

test('a renamed copy keeps the settings folder it had as Open Skydive', () => {
  const start = read('desktop/start.mjs')
  const pin = start.indexOf("app.setPath('userData', join(app.getPath('appData'), 'Open Skydive'))")
  assert.ok(pin > 0 && pin < start.indexOf("import('./main.mjs')"), 'set the folder before the app loads')
})
