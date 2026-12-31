import electron from 'electron'
import { join } from 'node:path'

// Fork change: the app is now called The Line, but it keeps using the folder it had as Open Skydive.
// Otherwise a renamed copy would start without its saved settings, keys and workflows.
const { app } = electron
if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), 'Open Skydive'))

await import('./main.mjs')
