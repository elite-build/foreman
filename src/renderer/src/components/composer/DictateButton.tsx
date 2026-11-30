// The composer's microphone: dictation where a person can see it and click it (docs/accessibility.md, "Speech input").
// One press starts a dictation for this composer's field, another stops it, whatever the push-to-talk setting says: a
// button cannot be held like the keys. The words go to that field wherever focus is by then (stt.ts).
//
// The first use sets itself up here. With the model on this computer chosen and not downloaded yet, the button opens a
// panel that names the download's size and source and asks, as Settings does; "Download and start" then listens as soon
// as the model is there. A press of the keys in the same state opens the same panel (`onSttSetup`).
import { AudioLines, Mic, Square } from 'lucide-react'
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useT } from '../../i18n'
import { shortcutHint } from '../../shortcuts'
import { openSettingsPage, useStore } from '../../store'
import { downloadSttModel, onSttSetup, stt, useStt, useSttModel } from '../../stt'
import { Button, ChipButton, IconButton, LinkButton, Popover, Spinner, Status } from '../../ui'

const megabytes = (bytes: number) => Math.round(bytes / 1_000_000)

export type DictateButtonProps = {
  /** The composer's text field: where this button's words go. */
  field: RefObject<HTMLTextAreaElement | null>
  disabled?: boolean
  /**
   * Whether this composer is the one on screen. Every open workspace keeps its composer mounted, so only an active one
   * answers a press of the keys with the setup panel; the others would open it where nobody can see it.
   */
  active?: boolean
}

export function DictateButton({ field, disabled, active = true }: DictateButtonProps) {
  const t = useT()
  const platform = useStore((s) => s.snapshot?.platform)
  const local = useStore((s) => (s.snapshot?.settings.sttProvider ?? 'local') === 'local')
  const { state, field: at } = useStt()
  const model = useSttModel()
  const [open, setOpen] = useState(false)
  // "Download and start" was pressed: the panel says listening follows, and it does if this composer is still here.
  const [thenListen, setThenListen] = useState(false)
  const mounted = useRef(false)
  const button = useRef<HTMLElement | null>(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  useEffect(() => (disabled || !active ? undefined : onSttSetup(() => setOpen(true))), [disabled, active])

  const needsModel = local && model !== null && model.state !== 'ready'
  // The model arrived (or the engine changed) while the panel was open: there is nothing left to ask.
  useEffect(() => {
    if (!needsModel) setOpen(false)
  }, [needsModel])

  const listen = () => {
    const el = field.current
    if (!el || el.disabled) return
    // The caret shows where the words will go, and the line under the box says how to finish.
    el.focus()
    void stt.start({ target: el, toggle: true })
  }
  const download = async () => {
    // The pressed button is about to give way to the progress: keep focus on the microphone, not on nothing.
    button.current?.focus()
    setThenListen(true)
    const done = await downloadSttModel()
    if (!mounted.current) return
    setThenListen(false)
    if (done) listen()
  }

  const here = state !== 'idle' && at !== null && at === field.current
  if (here && state === 'listening') {
    return (
      <ChipButton pressed title={t('stt.chip.stopLabel')} onClick={() => void stt.stop()}>
        <AudioLines size={13} aria-hidden /> {t('stt.chip.listening')} <Square size={9} fill="currentColor" aria-hidden />
      </ChipButton>
    )
  }
  if (here) {
    return (
      <Status tone="info" label={t('stt.chip.transcribing')}>
        <Spinner size={12} />
      </Status>
    )
  }

  const downloading = needsModel && model.state === 'downloading'
  const progress =
    downloading && model.total
      ? t('settings.accessibility.sttModel.progress', { done: megabytes(model.bytes ?? 0), total: megabytes(model.total), percent: Math.min(100, Math.round(((model.bytes ?? 0) / model.total) * 100)) })
      : null
  return (
    <Popover
      open={open && needsModel}
      onOpenChange={setOpen}
      label={t('composer.dictate.setup.label')}
      side="top"
      align="end"
      portal
      // Layout only: a short window's folded composer leaves the microphone out until the box has focus (composer.css).
      className="composer-dictate"
      panelClassName="dictate-pop"
      trigger={(p) => (
        <IconButton
          ref={(el) => {
            p.ref(el)
            button.current = el
          }}
          variant="framed"
          label={downloading ? t('composer.dictate.downloading') : t('composer.dictate.label', { key: shortcutHint('stt.pushToTalk', platform) ?? '' })}
          // A dictation into another field is already running: one microphone.
          disabled={disabled || state !== 'idle'}
          aria-haspopup={needsModel ? p['aria-haspopup'] : undefined}
          aria-expanded={needsModel ? p['aria-expanded'] : undefined}
          aria-controls={p['aria-controls']}
          onClick={needsModel ? p.onClick : listen}
        >
          {downloading ? <Spinner size={12} /> : <Mic size={14} />}
        </IconButton>
      )}
    >
      {needsModel &&
        (downloading ? (
          <>
            <div className="dictate-pop-title">
              <Spinner size={12} />
              <strong>{t('composer.dictate.downloading')}</strong>
            </div>
            <p className="dictate-pop-text small">{[progress, thenListen && t('composer.dictate.setup.thenListens')].filter(Boolean).join(' ')}</p>
          </>
        ) : (
          <>
            <div className="dictate-pop-title">
              <Mic size={14} aria-hidden />
              <strong>{t('composer.dictate.setup.title')}</strong>
            </div>
            <p className="dictate-pop-text small">{t('composer.dictate.setup.body', { size: model.sizeMb, source: model.source })}</p>
            <div className="dictate-pop-actions">
              <Button size="sm" variant="primary" onClick={() => void download()}>
                {t('composer.dictate.setup.download')}
              </Button>
              <Button size="sm" onClick={() => setOpen(false)}>
                {t('composer.dictate.setup.later')}
              </Button>
              <LinkButton
                size="sm"
                underline
                onClick={() => {
                  setOpen(false)
                  openSettingsPage({ section: 'accessibility', scrollTo: 'stt-provider' })
                }}
              >
                {t('composer.dictate.setup.settings')}
              </LinkButton>
            </div>
          </>
        ))}
    </Popover>
  )
}
