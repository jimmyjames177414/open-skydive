// Fork only: version numbers and the update manifest for this fork's Windows releases. See FORK.md.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const BUILDS = 100

// The app only accepts X.Y.Z and installs whatever compares higher, so the fork's build number lives in Z:
// 1000 + upstream patch * 100 + build. Upstream 0.7.0 gives 0.7.1001, 0.7.1002; upstream 0.7.1 gives 0.7.1101.
export function forkVersion(upstream, tags) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(upstream)
  if (!match) throw Error('Invalid upstream version: ' + upstream)
  const [, major, minor, patch] = match
  if (Number(patch) >= 1000) throw Error('Already a fork version: ' + upstream)
  const base = 1000 + Number(patch) * BUILDS
  const builds = tags
    .map((tag) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag))
    .filter((tag) => tag && tag[1] === major && tag[2] === minor)
    .map((tag) => Number(tag[3]) - base)
    .filter((build) => build > 0 && build < BUILDS)
  const build = Math.max(0, ...builds) + 1
  if (build >= BUILDS) throw Error('No fork build numbers left for upstream ' + upstream)
  return `${major}.${minor}.${base + build}`
}

export function windowsManifest({ version, repo, sha256, size }) {
  const releases = `https://github.com/${repo}/releases`
  const name = `Open-Skydive-${version}-windows-x64.exe`
  return {
    version,
    tag: 'v' + version,
    releaseUrl: `${releases}/tag/v${version}`,
    assets: { 'win32-x64-installer': { name, url: `${releases}/download/v${version}/${name}`, sha256, size } },
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, ...args] = process.argv.slice(2)
  if (command === 'version') {
    const { version } = JSON.parse(readFileSync('package.json', 'utf8'))
    console.log(forkVersion(version, readFileSync(0, 'utf8').split('\n')))
  } else if (command === 'manifest' && args.length === 3) {
    const [dir, version, repo] = args
    const installer = readFileSync(join(dir, `Open-Skydive-${version}-windows-x64.exe`))
    const sha256 = createHash('sha256').update(installer).digest('hex')
    const manifest = windowsManifest({ version, repo, sha256, size: installer.length })
    writeFileSync(join(dir, 'latest.json'), JSON.stringify(manifest, null, 2) + '\n')
  } else {
    throw Error('Usage: fork-release.mjs version < tags | fork-release.mjs manifest <dir> <version> <owner/repo>')
  }
}
