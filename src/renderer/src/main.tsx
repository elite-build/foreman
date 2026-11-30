import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import '@xterm/xterm/css/xterm.css'
import './styles.css'
import { App } from './App'
// After App, and so after every feature stylesheet it pulls in: ui/ wins where both style a control.
import './ui/ui.css'
import { AccessibilitySync } from './accessibility'
import { AppearanceSync } from './appearance'
import { loadCurrentLocale, LocaleProvider, LocaleSync } from './i18n'
import { BatterySync } from './components/KeepAwakeChip'
import { initStore } from './store'
import { loadWorkspacePeople } from './workspacePeople'

// Dev-only: main loads the page with ?screens only for a screenshot run (FOREMAN_SCREENSHOTS=1, main/screenshots.ts).
// The hook pins the clock, so it goes in before the store's first render.
const query = new URLSearchParams(location.search)
const screens = query.has('screens') ? import('./screens').then((m) => m.installScreens()) : undefined
// Dev-only: the demo's first window opens on its scenario's screen (`npm run dev demo <scenario>`, main/index.ts). Once
// for the window: a reload while developing stays where you were.
const open = import.meta.env.DEV && !sessionStorage.getItem('foreman.demo.opened') ? query.get('open') : null
if (open) {
  sessionStorage.setItem('foreman.demo.opened', '1')
  void import('./screens').then((m) => m.openScreen(open, JSON.parse(query.get('fixture') ?? '{}')))
}

// The language is known once the store has the settings; its translations come in before the first paint.
void Promise.resolve(screens).then(initStore).then(loadCurrentLocale).then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      {/* The language for every useT below, followed in this one place rather than by each component. */}
      <LocaleProvider>
        <AppearanceSync />
        <AccessibilitySync />
        <LocaleSync />
        <BatterySync />
        <App />
      </LocaleProvider>
    </StrictMode>
  )
  // Not needed for the first paint, so fetched once the window is idle (renderer/src/workspacePeople.ts).
  requestIdleCallback(() => void loadWorkspacePeople(), { timeout: 5000 })
})
