# About The Line

The Line is a modified copy of [Valen-Team/valen-skydive](https://github.com/Valen-Team/valen-skydive) (Apache-2.0), which was called Open Skydive until version 0.7.1. Windows is the only platform built and released here.

## What differs from upstream

| Change | Where | Guarded by |
| --- | --- | --- |
| Finished replies are read aloud with an installed voice | `ui/speak-replies.mjs`, plus small hooks in `ui/app.mjs`, `ui/media.mjs`, `ui/index.html`, `ui/language.mjs`, `ui/pt-br.mjs`, and the file lists in `tools/stage-app.mjs`, `tools/demo.mjs` and `tools/check-incremental-ui.mjs` | `tests/speak-replies.test.mjs`, `tests/media.test.mjs`, `tests/packaging-manifest.test.mjs` |
| Updates and install scripts use this fork's releases | `desktop/updater.mjs`, `scripts/install.*`, `tools/install-update.py` | `tests/fork-release.test.mjs`, `tests/updater.test.mjs` |
| On Windows, Auto-run asks before a click, drag, typing or Space when the PC can't name what it would act on. Names are read locally for that decision and never sent to the model | `src/local-evidence.mjs` and `desktop/ax-windows-targets.mjs`, plus small hooks in `src/safety-floor.mjs`, `src/session.mjs`, `desktop/main.mjs`, `desktop/ax.mjs`, `desktop/ax-worker.mjs` and `desktop/ax-windows.mjs`, the words of the question in `ui/language.mjs` and `ui/pt-br.mjs`, and the file lists in `tools/stage-app.mjs` and `tools/demo.mjs` | `tests/local-evidence.test.mjs`, and `tools/check-approval-evidence.mjs` on a real window in **Fork build** |
| The app is called The Line: window, tray and message text, and the Windows installer, folder, program file and shortcuts. It still reads its settings from `%APPDATA%\Open Skydive`. The macOS and Linux packages, `skydive_*` tool names and `SKYDIVE_*` settings keep upstream's names | `ui/`, `desktop/`, `desktop/start.mjs`, `package.json`, `tools/windows.nsi`, `buildWindows` in `tools/build-installers.mjs`, `scripts/install.ps1` | `tests/fork-name.test.mjs` |
| Building, releasing and following upstream | `.github/workflows/fork-build.yml`, `.github/workflows/upstream-watch.yml`, `tools/fork-release.mjs`, `tools/fork-sync.sh` | `tests/fork-release.test.mjs` |

Add a row when you add a change. Put new code in new files where you can and keep edits to upstream's files small, because those are what conflict later. The licence asks for a note in every file of theirs that you change: add a line that starts with `Fork change`.

## Bring in an upstream release

**Upstream watch** checks daily and opens an issue when Valen Team publishes a release this fork lacks. Then:

1. Run `tools/fork-sync.sh`, signed in to `gh` with an account that can push here. It merges the release into a branch and opens a pull request. If files conflict, it stops and prints what to do.
   New upstream text can bring the old name back. `tests/fork-name.test.mjs` fails and names the file; change it to The Line there.
2. Wait for the checks to pass, and read what changed. This app can control the PC it runs on.
3. Merge with **Create a merge commit**, never squash. Squashing hides the merge from git, and the next sync would conflict with changes that are already in.

## Publish a release

Run **Actions → Fork build → Run workflow** on `main` with **publish** ticked, or:

```sh
gh workflow run fork-build.yml --repo jimmyjames177414/the-line --ref main -f publish=true
```

It refuses a commit whose **CI** has not passed. Otherwise it builds the installer with the speech pack, installs and launches it on a Windows machine, then publishes it. Installed copies offer the update at their next daily check, or from **Settings → Check for updates**. The installer is unsigned.

**Versions:** the app needs plain `X.Y.Z` numbers, so the last part is 1000 + upstream's patch × 100 + this fork's build. The first build on upstream 0.7.0 is 0.7.1001, and the first on 0.7.1 is 0.7.1101. The number is set during the build. Leave `package.json` at upstream's version, and don't push upstream's `v*` tags here.

Run the tests with Node 24, as GitHub does. On Node 22 some of upstream's tests are cancelled.

## Repository settings

These live on GitHub, not in the code:

- Upstream's **Installers**, **Issue first** and **Contributor cards** workflows are switched off. The first needs Valen Team's signing accounts; the other two only run in their repository.
- `main` takes changes through pull requests with passing checks, and can't be force-pushed or deleted. All four checks are required: both **CI** jobs, **Build fork installer** and **Install and launch fork on Windows**.
- GitHub pauses the daily check after 60 days without activity here. Turn it back on under **Actions → Upstream watch**.
