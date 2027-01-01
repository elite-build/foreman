import { _electron as electron, test as base, expect, type ElectronApplication, type Page } from '@playwright/test'
import path from 'node:path'

// The built app (npm run build first), launched the way the factory's container needs: Chromium's own sandbox can't start there,
// and the container is the sandbox; there is no GPU and /dev/shm is small. These flags are for this harness only, never the app's.
export const LAUNCH_ARGS = ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']
const ROOT = path.resolve(__dirname, '..', '..')

export async function launchApp(videoDir?: string): Promise<ElectronApplication> {
  return electron.launch({
    args: [...LAUNCH_ARGS, '.'],
    cwd: ROOT,
    env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' },
    ...(videoDir ? { recordVideo: { dir: videoDir } } : {})
  })
}

// `app` and `window` for a test: the app is closed after it, and a video of the window is kept under test-results/.
export const test = base.extend<{ app: ElectronApplication; window: Page }>({
  // eslint-disable-next-line no-empty-pattern
  app: async ({}, use, info) => {
    const app = await launchApp(info.outputPath('video'))
    await use(app)
    await app.close()
  },
  window: async ({ app }, use) => {
    const window = await app.firstWindow()
    await window.waitForLoadState('domcontentloaded')
    await use(window)
  }
})

export { expect }
