import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareVersions, createUpdater } from '../desktop/updater.mjs'
import { forkVersion, windowsManifest } from '../tools/fork-release.mjs'

test('fork versions count up per upstream version and always sort above it', () => {
  assert.equal(forkVersion('0.7.0', []), '0.7.1001')
  assert.equal(forkVersion('0.7.0', ['v0.7.0', 'v0.7.1001', 'v0.7.1002', 'v0.6.1709', 'junk', '']), '0.7.1003')
  assert.equal(forkVersion('0.7.1', ['v0.7.1001', 'v0.7.1002']), '0.7.1101')
  const order = ['0.7.0', '0.7.1001', '0.7.1002', '0.7.1101', '0.8.0', '0.8.1001']
  for (let i = 1; i < order.length; i++) assert.equal(compareVersions(order[i], order[i - 1]), 1)
  assert.throws(() => forkVersion('0.7.1001', []), /Already a fork version/)
  assert.throws(() => forkVersion('0.7.0', ['v0.7.1099']), /No fork build numbers left/)
})

test('an installed app is offered the fork release from the fork repository', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'fork-release-'))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const repo = 'jimmyjames177414/the-line'
  const manifest = windowsManifest({ version: '0.7.1001', repo, sha256: 'a'.repeat(64), size: 1 })
  const requested = []
  const updater = createUpdater({
    currentVersion: '0.7.0',
    directory,
    platform: 'win32',
    arch: 'x64',
    env: {},
    fetchImpl: async (url) => {
      requested.push(String(url))
      return new Response(JSON.stringify(manifest))
    },
  })
  const state = await updater.check({ notifyOnly: true })
  assert.deepEqual(requested, [`https://github.com/${repo}/releases/latest/download/latest.json`])
  assert.equal(state.phase, 'available')
  assert.equal(state.latestVersion, '0.7.1001')
  assert.equal(state.releaseUrl, `https://github.com/${repo}/releases/tag/v0.7.1001`)
})

// An upstream merge can put these back without a conflict, which would replace the fork with upstream's build.
test('every install and update path points at the fork', () => {
  for (const file of ['desktop/updater.mjs', 'scripts/install.ps1', 'scripts/install.sh', 'tools/install-update.py']) {
    const source = readFileSync(new URL('../' + file, import.meta.url), 'utf8')
    assert.match(source, /jimmyjames177414\/the-line/, file)
    assert.doesNotMatch(source, /Valen-Team\/(?:open|valen)-skydive/i, file)
  }
})
