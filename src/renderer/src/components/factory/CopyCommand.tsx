// The command line's way to do what a Factory screen's button does (decision 2026-12-25): this writes the command to the
// clipboard and changes nothing.
import { Check, Copy } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useT } from '../../i18n'
import { Button } from '../../ui'

export function CopyCommand({ command, forRef }: { command: string; forRef: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  return (
    <Button
      size="sm"
      variant="ghost"
      icon={copied ? <Check size={12} /> : <Copy size={12} />}
      aria-label={t('factory.copy.for', { ref: forRef })}
      title={command}
      onClick={() => {
        void navigator.clipboard.writeText(command).then(() => {
          setCopied(true)
          clearTimeout(timer.current)
          timer.current = setTimeout(() => setCopied(false), 1500)
        })
      }}
    >
      {copied ? t('factory.copied') : t('factory.copy')}
    </Button>
  )
}
