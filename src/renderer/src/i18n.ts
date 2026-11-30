// The renderer's side of i18n (see shared/i18n): the locale from Settings →
// General → Language, a `t` that re-renders components when it changes, and
// <html lang> kept in step. Switching applies at once; no restart.
import { createContext, createElement, Fragment, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { createT, isLocaleLoaded, loadAllLocales, loadLocale, resolveLocale, translateRich, type Locale, type MessageKey, type ParamValue, type TFunction } from '../../shared/i18n'
import { getState, useStore } from './store'

/** The OS's preferred languages, as Chromium reports them. */
export function systemLanguages(): readonly string[] {
  return navigator.languages?.length ? navigator.languages : [navigator.language]
}

export interface RendererT extends TFunction {
  /** A string whose placeholders take React nodes, e.g. `t.rich('…', { code: <code>code</code> })`. */
  rich: (key: MessageKey, nodes: Record<string, ParamValue | ReactNode>) => ReactNode[]
  locale: Locale
}

function rendererT(locale: Locale): RendererT {
  return Object.assign(createT(locale), {
    // Each part gets a keyed Fragment: the result is rendered as an array, and callers pass bare elements.
    rich: (key: MessageKey, nodes: Record<string, ParamValue | ReactNode>) =>
      translateRich<ReactNode>(locale, key, nodes).map((part, i) => createElement(Fragment, { key: i }, part)),
    locale
  })
}

// One `t` per locale, so every component gets the same function (and memo'd ones see no change).
const byLocale = new Map<Locale, RendererT>()
function tFor(locale: Locale): RendererT {
  let t = byLocale.get(locale)
  if (!t) byLocale.set(locale, (t = rendererT(locale)))
  return t
}

// The `t` for the language setting, provided once at the root (LocaleProvider): nearly every component translates, and a
// store subscription in each (every chat row among them) made each store event read the setting thousands of times.
const LocaleContext = createContext<RendererT | null>(null)

/** Around the whole app (main.tsx): the one place that follows the language setting, for every `useT` below it. */
export function LocaleProvider({ children }: { children?: ReactNode }): ReactNode {
  const setting = useStore((s) => s.snapshot?.settings.language)
  const locale = resolveLocale(setting, systemLanguages())
  const loaded = useLocaleLoaded(locale)
  // A language still loading shows the last one that was ready, rather than English for a moment.
  const [shown, setShown] = useState(locale)
  if (loaded && shown !== locale) setShown(locale)
  return createElement(LocaleContext.Provider, { value: tFor(loaded ? locale : shown) }, children)
}

/** Whether `locale`'s catalogue is here, loading it if not; true once it has come in. */
function useLocaleLoaded(locale: Locale): boolean {
  const [, setVersion] = useState(0)
  const loaded = isLocaleLoaded(locale)
  useEffect(() => {
    if (loaded) return
    let live = true
    loadLocale(locale).then(
      () => live && setVersion((v) => v + 1),
      (err: unknown) => console.error(`Could not load the ${locale} translations:`, err)
    )
    return () => {
      live = false
    }
  }, [locale, loaded])
  return loaded
}

/** The window's language before the first render (main.tsx), so the first paint is in it. A failure leaves English. */
export function loadCurrentLocale(): Promise<void> {
  return loadLocale(currentLocale()).catch((err: unknown) => console.error('Could not load the translations:', err))
}

/** Every language's catalogue (the language picker shows how much of each is translated); re-renders when they're in. */
export function useAllLocales(): void {
  const [, setDone] = useState(false)
  useEffect(() => {
    let live = true
    loadAllLocales().then(
      () => live && setDone(true),
      (err: unknown) => console.error('Could not load the translations:', err)
    )
    return () => {
      live = false
    }
  }, [])
}

/** `const t = useT()` in a component; it re-renders when the language changes. */
export function useT(): RendererT {
  // Outside a LocaleProvider (a component rendered on its own, as in a test): the language as it is at this render.
  return useContext(LocaleContext) ?? tFor(currentLocale())
}

export function useLocale(): Locale {
  return useT().locale
}

function currentLocale(): Locale {
  return resolveLocale(getState().snapshot?.settings.language, systemLanguages())
}

/**
 * Outside React (toasts from the store, event handlers): the current language at
 * call time. Components should use useT() so they update when it changes.
 */
export const t: TFunction = (key, ...args) => createT(currentLocale())(key, ...args)

/** Rendered once next to <App />; keeps <html lang> on the UI language (screen readers, hyphenation). */
export function LocaleSync(): null {
  const locale = useLocale()
  useLayoutEffect(() => {
    document.documentElement.lang = locale
  }, [locale])
  return null
}
