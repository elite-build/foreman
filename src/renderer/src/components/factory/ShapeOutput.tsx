// Shape's output and questions on one page (docs/research/software-factory-impl-2.md §5.2, mocks 10 A and 16 B): its open
// questions beside what it wrote: spec.md, target.md, features.md (the work orders with their scenarios) and changes.md, and where
// each heading of the plan went. A file's text is
// shown only while the file in the folder is still the one Shape wrote; features.md is the work orders themselves.
import { shownPath, type FactoryAppPageView, type FactoryAppView } from '../../../../shared/factoryView'
import { useT } from '../../i18n'
import { useStore } from '../../store'
import { Callout, Card, Disclosure, Tag } from '../../ui'
import { OrderQuestions } from './OrderQuestions'
import '../../styles/factory.css'

export function Scenarios({ scenarios }: { scenarios: { id: string; kind: 'new' | 'keep'; text: string }[] }) {
  const t = useT()
  return (
    <ul className="factory-scenarios">
      {scenarios.map((s) => (
        <Card as="li" key={s.id} className="factory-scenario">
          <span className="mono">{s.id}</span>
          <Tag>{t(s.kind === 'new' ? 'factory.packet.kind.new' : 'factory.packet.kind.keep')}</Tag>
          {/* The order's own scenario text, as the spec states it. */}
          <span className="factory-scenario-text">{s.text}</span>
        </Card>
      ))}
    </ul>
  )
}

export function ShapeOutput({ view, page }: { view: FactoryAppView; page: FactoryAppPageView }) {
  const t = useT()
  const home = useStore((s) => s.snapshot?.homeDir)
  const { shape, packet } = page
  const added = packet.orders.reduce((n, o) => n + o.scenarios.filter((s) => s.kind === 'new').length, 0)
  const kept = packet.orders.reduce((n, o) => n + o.scenarios.filter((s) => s.kind === 'keep').length, 0)
  return (
    <section className="factory-section" aria-labelledby="factory-shape">
      <h2 id="factory-shape" className="factory-heading">
        {t('factory.shape.heading', { app: view.app.name })}
      </h2>
      {!shape ? (
        <p className="faint">{t('factory.shape.none')}</p>
      ) : (
        <>
          <p className="faint small">{t('factory.shape.intro', { plan: shownPath(page.plan.path, { folder: page.folder, home }), folder: shownPath(page.folder, { home }) })}</p>
          {page.open === 0 && <p className="faint small">{t('factory.shape.answered')}</p>}
          <div className={page.open > 0 ? 'factory-shape-beside' : 'factory-section'}>
          {page.open > 0 && <OrderQuestions view={view} />}
          <div className="factory-section">
          <h3 className="factory-subheading">{t('factory.shape.files')}</h3>
          <ul className="factory-files">
            {shape.files.map((f) => (
              <Card as="li" key={f.name} className="factory-file">
                <Disclosure label={<Tag mono>{f.path}</Tag>}>
                  {f.text !== undefined ? <pre className="mono small factory-prewrap">{f.text}</pre> : <p className="faint small">{t('factory.shape.changed')}</p>}
                </Disclosure>
                <span className="faint small">{t(`factory.shape.file.${f.name}` as const)}</span>
              </Card>
            ))}
            <Card as="li" className="factory-file">
              <Disclosure label={<Tag mono>factory/features.md</Tag>} defaultOpen>
                <p className="faint small">{t('factory.shape.features', { count: packet.orders.length, new: added, keep: kept })}</p>
                <ol className="factory-feature-list">
                  {packet.orders.map((o) => (
                    <li key={o.seq}>
                      <Disclosure
                        label={
                          <>
                            <span className="mono">{o.ref}</span> {o.title}
                          </>
                        }
                      >
                        <Scenarios scenarios={o.scenarios} />
                      </Disclosure>
                    </li>
                  ))}
                </ol>
              </Disclosure>
              <span className="faint small">{t('factory.shape.file.features')}</span>
            </Card>
          </ul>
          {shape.estimate?.turns !== undefined && <Callout tone="info">{t('factory.shape.estimate', { turns: shape.estimate.turns })}</Callout>}
          {shape.coverage.length > 0 && (
            <>
              <h3 className="factory-subheading">{t('factory.shape.coverage')}</h3>
              <ul className="factory-names">
                {shape.coverage.map((c) => (
                  <li key={c.heading}>
                    <Tag mono>{c.heading}</Tag> <Tag tone={c.where === 'missing' ? 'warn' : 'neutral'}>{t(`factory.shape.where.${c.where}` as const)}</Tag>
                  </li>
                ))}
              </ul>
            </>
          )}
          </div>
          </div>
        </>
      )}
    </section>
  )
}
