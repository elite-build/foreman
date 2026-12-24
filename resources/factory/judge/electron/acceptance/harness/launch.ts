import { chromium, test as base, expect, type Browser, type Page } from '@playwright/test'
import dns from 'node:dns/promises'

// The built Electron app runs in a container of its own (Foreman starts it, as another user), and this harness, in the judge's
// container, attaches to its windows over DevTools by address. `app` is the connection and `window` its first window. Each test
// gets a fresh app: the container starts Electron again when a test ends. There is no main-process access (no `app.evaluate`)
// and no video: a test sees the app only as a user does, through its windows.
const host = process.env['FACTORY_APP_HOST'] ?? ''
const port = process.env['FACTORY_APP_CDP_PORT'] ?? ''
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

// DevTools answers only to an address, never a name.
async function endpoint(): Promise<string> {
  if (!host || !port) throw new Error('FACTORY_APP_HOST and FACTORY_APP_CDP_PORT are not set: the judge was started without an app to test.')
  return `http://${(await dns.lookup(host, { family: 4 })).address}:${port}`
}

async function webSocketUrl(url: string): Promise<string | undefined> {
  try {
    const res = await fetch(`${url}/json/version`, { signal: AbortSignal.timeout(2000) })
    return ((await res.json()) as { webSocketDebuggerUrl?: string }).webSocketDebuggerUrl
  } catch {
    return undefined
  }
}

export async function connectApp(): Promise<Browser> {
  const url = await endpoint()
  const deadline = Date.now() + 60_000
  let last = ''
  while (Date.now() < deadline) {
    if (await webSocketUrl(url)) {
      try {
        return await chromium.connectOverCDP(url)
      } catch (e) {
        last = e instanceof Error ? e.message : String(e)
      }
    }
    await sleep(250)
  }
  throw new Error(`The app did not open DevTools at ${url} within 60 seconds${last ? ` (${last})` : ''}.`)
}

async function firstWindow(browser: Browser): Promise<Page> {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const page = browser
      .contexts()
      .flatMap((c) => c.pages())
      .find((p) => !p.url().startsWith('devtools://'))
    if (page) return page
    await sleep(100)
  }
  throw new Error('The app opened no window within 30 seconds.')
}

// Closes the app (its container starts Electron again) and waits until the old one is gone.
async function restart(browser: Browser): Promise<void> {
  const url = await endpoint()
  const old = await webSocketUrl(url)
  try {
    await (await browser.newBrowserCDPSession()).send('Browser.close')
  } catch {
    // Already closed.
  }
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline && old !== undefined && (await webSocketUrl(url)) === old) await sleep(100)
  await browser.close().catch(() => undefined)
}

export const test = base.extend<{ app: Browser; window: Page }>({
  // eslint-disable-next-line no-empty-pattern
  app: async ({}, use) => {
    const browser = await connectApp()
    await use(browser)
    await restart(browser)
  },
  window: async ({ app }, use) => {
    const window = await firstWindow(app)
    await window.waitForLoadState('domcontentloaded')
    await use(window)
  }
})

export { expect }
