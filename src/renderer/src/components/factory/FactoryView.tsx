// The Factory page (docs/research/software-factory-impl-2.md §5.2): what needs you, then the floor, a board of the work
// orders by station. It acts (decision 2026-12-25): every action is a button in the desktop window, each carried out by the
// method `foreman factory` calls, with the command still beside it. A browser, or a window on another computer, only reads.
import { Factory, Settings2, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { FactoryAppView, FactoryDetail } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { api, closeFactory, openFactory, useStore } from '../../store'
import { ActionRow, Button, Callout, IconButton, Select, Spinner, Status, Tab, TabList, TabPanel, Tabs, Tag } from '../../ui'
import { FactoryFoot, useCanAct, useSetup } from './act'
import { CopyCommand } from './CopyCommand'
import { CheckHead, FactorySetup } from './FactorySetup'
import { AppPacket } from './AppPacket'
import { FactoryBoard } from './FactoryBoard'
import { FactoryLine } from './FactoryLine'
import { HaltButton, HaltedBanner } from './FloorActions'
import { FactoryRecords } from './FactoryRecords'
import { OrderPage } from './OrderStrip'
import { RepoApp } from './RepoApp'
import { SetupView } from './SetupView'
import { ShapeOutput } from './ShapeOutput'
import { StartApp } from './StartApp'
import { UsageLimit } from './UsageLimit'
import { STATION_WORD, STATUS_TONE, STATUS_WORD, askWords, shownStatus } from './words'
import '../../styles/factory.css'

interface Ask {
  key: string
  appId: string
  orderId?: string
  ref: string
  title?: string
  status: Parameters<typeof shownStatus>[0]
  station: string
  detail: string
  command?: string
  // Shape's questions still wait for an answer.
  unanswered?: boolean
}

function asks(apps: readonly FactoryAppView[]): Ask[] {
  const out: Ask[] = []
  for (const { app, orders, command, questions } of apps) {
    // An app's line says what its current work order asks: Open goes to that order, where it can be done.
    const about = orders.find((o) => o.needsYou === app.needsYou && !o.discarded)
    const unanswered = Boolean(questions?.some((q) => q.answer === undefined))
    if (app.needsYou) out.push({ key: app.id, appId: app.id, orderId: about?.id, ref: app.name, status: app, station: app.station, detail: app.needsYou, command, unanswered })
    for (const o of orders) if (o.needsYou && !o.discarded) out.push({ key: o.id, appId: app.id, orderId: o.id, ref: o.ref, title: o.title, status: o, station: o.station, detail: o.needsYou, command: o.command })
  }
  return out
}

type Page = 'board' | 'app' | 'records' | 'line'

/** The app's own pages, the records, scorecard and line of one app, asked again whenever the factory changes. */
function AppPages({ apps, selectedId, page }: { apps: readonly FactoryAppView[]; selectedId: string | null | undefined; page: 'app' | 'records' | 'line' }) {
  const t = useT()
  const factory = useStore((s) => s.factory)
  const [picked, setPicked] = useState<string | null>(null)
  const view = apps.find((a) => a.app.id === (picked ?? selectedId)) ?? apps[0]
  const appId = view?.app.id
  const [loaded, setLoaded] = useState<FactoryDetail | null>(null)
  useEffect(() => {
    if (!appId) return
    let live = true
    api
      .factoryDetail({ appId })
      .then((d) => {
        if (live) setLoaded(d)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [appId, factory])
  if (!view) return <p className="faint">{t('factory.apps.empty')}</p>
  const ready = loaded?.app?.app.id === view.app.id ? loaded : null
  return (
    <div className="factory-section">
      <div className="factory-floor-head">
        <Select
          label={t('factory.records.app')}
          value={view.app.id}
          options={apps.map((a) => ({ value: a.app.id, label: a.app.name }))}
          onChange={setPicked}
        />
      </div>
      {!ready ? (
        <Spinner label={t('factory.loading')} />
      ) : page === 'app' && ready.app && ready.page ? (
        <>
          {/* Keyed, so what was typed for one app never carries to another. */}
          {ready.page.repo && <RepoApp key={ready.app.app.id} view={ready.app} repo={ready.page.repo} />}
          {/* The approval first once nothing is left to answer; Shape's questions and files first until then. */}
          {ready.page.shape && ready.app.app.station !== 'shape' && ready.app.app.station === 'approve' && ready.page.open === 0 && <AppPacket view={ready.app} page={ready.page} />}
          {ready.page.shape && <ShapeOutput view={ready.app} page={ready.page} />}
          {ready.page.shape && ready.app.app.station !== 'shape' && !(ready.app.app.station === 'approve' && ready.page.open === 0) && <AppPacket view={ready.app} page={ready.page} />}
          {ready.app.app.station === 'setup' && <SetupView view={ready.app} page={ready.page} />}
          {!ready.page.shape && !ready.page.repo && <p className="faint">{t('factory.shape.none')}</p>}
        </>
      ) : page === 'line' && ready.line ? (
        <FactoryLine line={ready.line} />
      ) : page === 'records' && ready.records && ready.scorecard ? (
        <FactoryRecords appId={view.app.id} appName={view.app.name} records={ready.records} scorecard={ready.scorecard} />
      ) : null}
    </div>
  )
}

export function FactoryView() {
  const t = useT()
  const flows = useStore((s) => Boolean(s.snapshot?.settings.flows))
  const factory = useStore((s) => s.factory)
  const route = useStore((s) => s.factoryView)
  const apps = factory?.apps ?? []
  const waiting = asks(apps)
  const [page, setPage] = useState<Page>('board')
  const canAct = useCanAct()
  const [setup, reload] = useSetup()
  // Where a page's decision bar is drawn (act.tsx, FootBar).
  const [foot, setFoot] = useState<HTMLDivElement | null>(null)
  // Until it has been passed once, setup is the page; after that it opens from the title bar.
  const [starting, setStarting] = useState(false)
  // The app's page opens below what needs you: Open brings it into view, with the keyboard on its tab.
  const pages = useRef<HTMLDivElement>(null)
  const [showApp, setShowApp] = useState(0)
  useEffect(() => {
    if (!showApp) return
    pages.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
    pages.current?.scrollIntoView?.({ block: 'start' })
  }, [showApp])
  // A work order's page stands alone (mock 17), so it opens at its top.
  const onOrder = Boolean(route?.appId && route.orderId)
  const setupShown = canAct && setup !== null && (route?.setup === true || !setup.done)
  return (
    <div className="factory-view">
      <header className="titlebar drag factory-head">
        <span className="factory-title" role="heading" aria-level={1}>
          <Factory size={15} aria-hidden /> {t('factory.title')}
        </span>
        <span className="factory-head-end">
          {flows && factory?.halted && <Status tone="warn" label={t('factory.halt.state')} />}
          {setup && flows && !setupShown && (
            <>
              <span className="factory-head-check">
                {!factory?.halted && <CheckHead status={setup} compact />}
              </span>
              <Button size="sm" variant="ghost" icon={<Settings2 size={13} />} onClick={() => openFactory({ appId: route?.appId ?? null, setup: true })}>
                {t('factory.head.setup')}
              </Button>
            </>
          )}
          {flows && factory && <HaltButton halted={Boolean(factory.halted)} />}
          <IconButton label={t('factory.close')} onClick={closeFactory}>
            <X size={15} />
          </IconButton>
        </span>
      </header>
      <div className="factory-body">
        <FactoryFoot.Provider value={foot}>
        {setupShown ? (
          <FactorySetup status={setup} reload={reload} onDone={setup.done ? () => openFactory({ appId: route?.appId ?? null }) : undefined} />
        ) : !flows ? (
          <Callout tone="info">{t('factory.off')}</Callout>
        ) : !factory ? (
          <Spinner label={t('factory.loading')} />
        ) : (
          <>
            {factory.halted && <HaltedBanner halted={factory.halted} />}
            {!canAct && <Callout tone="info">{t('factory.elsewhere')}</Callout>}
            {!onOrder && (
            <>
            <section className="factory-section" aria-labelledby="factory-needs">
              <h2 id="factory-needs" className="factory-heading">
                {t('factory.needs.heading')}
              </h2>
              {waiting.length === 0 ? (
                <p className="faint">{t('factory.needs.none')}</p>
              ) : (
                <ul className="factory-asks" aria-labelledby="factory-needs">
                  {waiting.map((a) => {
                    const status = shownStatus(a.status)
                    return (
                      <li key={a.key}>
                        <ActionRow
                          card
                          className="factory-ask"
                          actions={
                            <>
                              {a.command && <CopyCommand command={a.command} forRef={a.ref} />}
                              <Button
                                size="sm"
                                aria-label={t('factory.needs.openFor', { ref: a.ref })}
                                onClick={() => {
                                  openFactory({ appId: a.appId, ...(a.orderId ? { orderId: a.orderId } : {}) })
                                  if (!a.orderId) {
                                    setPage('app')
                                    setShowApp((n) => n + 1)
                                  }
                                }}
                              >
                                {t('factory.needs.open')}
                              </Button>
                            </>
                          }
                        >
                          <span className="factory-ask-text">
                            <span className="factory-ask-name">
                              <Status tone={STATUS_TONE[status]} label={t(STATUS_WORD[status])} />
                              <span className="mono">{a.ref}</span>
                              {a.title && <span>{a.title}</span>}
                              <Tag>{t(STATION_WORD[a.station])}</Tag>
                            </span>
                            {/* A recorded reason is in English, like the CLI's output. */}
                            <span className="faint small">{askWords(t, a.detail, a.unanswered)}</span>
                          </span>
                        </ActionRow>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
            <UsageLimit apps={apps} />
            </>
            )}
            {route?.appId && route.orderId ? (
              <OrderPage appId={route.appId} orderId={route.orderId} />
            ) : (
              <div ref={pages}>
              <Tabs value={page} onChange={(v) => setPage(v as Page)}>
                <TabList label={t('factory.pages.label')}>
                  <Tab value="board">{t('factory.pages.board')}</Tab>
                  <Tab value="app">{t('factory.pages.app')}</Tab>
                  <Tab value="records">{t('factory.pages.records')}</Tab>
                  <Tab value="line">{t('factory.pages.line')}</Tab>
                </TabList>
                <TabPanel value="board" className="factory-packet-panel">
                  <FactoryBoard apps={apps} selectedId={route?.appId} onPage={setPage} onNewApp={canAct ? () => setStarting(true) : undefined} setup={setup} />
                </TabPanel>
                <TabPanel value="app" className="factory-packet-panel">
                  <AppPages key={route?.appId ?? ''} apps={apps} selectedId={route?.appId} page="app" />
                </TabPanel>
                <TabPanel value="records" className="factory-packet-panel">
                  <AppPages apps={apps} selectedId={route?.appId} page="records" />
                </TabPanel>
                <TabPanel value="line" className="factory-packet-panel">
                  <AppPages apps={apps} selectedId={route?.appId} page="line" />
                </TabPanel>
              </Tabs>
              </div>
            )}
          </>
        )}
        {starting && <StartApp setup={setup} onClose={() => setStarting(false)} />}
        </FactoryFoot.Provider>
      </div>
      <div ref={setFoot} className="factory-foot" />
    </div>
  )
}
