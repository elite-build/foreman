import type { ComponentPropsWithRef, HTMLAttributes, ReactNode, Ref } from 'react'
import { joinClass, useNameCheck, useOwnRef } from './Field'

export type TextAreaProps = Omit<ComponentPropsWithRef<'textarea'>, 'width'> & {
  // Monospace text (scripts, prompts, config).
  mono?: boolean
  // No border, background, padding or focus ring of its own: for a textarea inside a box that draws them.
  // The box has to show focus, since the textarea no longer does.
  bare?: boolean
  // Framed: the textarea (bare) inside a box that draws the field's look: the 3:1 `--border-control` edge, the input
  // background and, while the text has keyboard focus, the 2px focus ring every other field has. `before` and `after`
  // sit in the box above and below the text (chips, a toolbar: the composer); the rest goes on the box (layout
  // classes, a click that focuses the text, drag and drop).
  frame?: Omit<HTMLAttributes<HTMLDivElement>, 'children'> & { before?: ReactNode; after?: ReactNode; ref?: Ref<HTMLDivElement> }
}

// A multi-line input, vertically resizable. Same pass-through and naming rules as TextInput.
export function TextArea({ mono, bare, frame, className, ref, rows = 3, ...rest }: TextAreaProps) {
  const [own, setRef] = useOwnRef<HTMLTextAreaElement>(ref)
  useNameCheck(own, 'TextArea')
  const area = <textarea {...rest} ref={setRef} rows={rows} className={joinClass('ui-control', 'ui-textarea', mono && 'ui-textarea--mono', (bare || frame) && 'ui-textarea--bare', className)} />
  if (!frame) return area
  const { before, after, className: frameClass, ...box } = frame
  return (
    <div {...box} className={joinClass('ui-textarea-frame', frameClass)} data-disabled={rest.disabled || undefined}>
      {before}
      {area}
      {after}
    </div>
  )
}
