import { ClipboardPaste, Code, Copy, ExternalLink, Link, Reply, Scissors, Search, Sparkles, TextQuote, TextSelect } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { useT } from '../i18n'
import { formatChord, shortcutHint } from '../shortcuts'
import { fillComposer, sendUiCommand, showToast, useStore } from '../store'
import { openAskWith } from '../stt'
import { formatAsCode, formatAsQuote, oneLine, quoteLines } from '../textMenu'
import { ContextMenu, MenuItem, MenuSeparator } from '../ui'

// The right-click menu for text: a text field (Cut, Copy, Paste, Select all, and Format as code / quote in a Markdown
// field such as the composer), selected words anywhere (Copy; in a chat also Quote in reply, Ask about this, Find in
// chat) and a link (Open link, Copy link). Without it Electron shows nothing on a right-click. One listener on the
// window, so it runs after React's handlers: anything with a menu of its own (sidebar rows, tabs, the terminal,
// changed files) calls preventDefault first and keeps it.

type Field = HTMLInputElement | HTMLTextAreaElement

/** What was under the pointer, read when the menu opens: by the time an item is chosen the selection may be gone. */
interface Target {
  x: number
  y: number
  field?: { el: Field; start: number; end: number; readOnly: boolean; secret: boolean; markdown: boolean }
  // A contenteditable editor (the Markdown editor, the code editor), with its selection.
  editable?: { el: HTMLElement; range: Range | null; text: string }
  // Selected words outside a field.
  selection: string
  link?: HTMLAnchorElement
  chat?: { workspaceId: string; sessionId: string }
}

const TEXT_INPUTS = new Set(['text', 'search', 'url', 'email', 'tel', 'password'])

function fieldOf(el: Element): Field | null {
  if (el instanceof HTMLTextAreaElement) return el
  if (el instanceof HTMLInputElement && TEXT_INPUTS.has(el.type)) return el
  return null
}

/** The target, or null when the menu has nothing to offer there (no field, no selection, no link). */
export function readTarget(event: MouseEvent): Target | null {
  const node = event.target
  if (!(node instanceof Element)) return null
  // The terminal's own text area (xterm) and our own menus are left alone.
  if (node.closest('.xterm, .terminal, .ui-menu')) return null
  let { clientX: x, clientY: y } = event
  // From the keyboard (Shift+F10, the Menu key) there is no pointer: the menu opens under the element.
  if (!x && !y) {
    const box = node.getBoundingClientRect()
    x = box.left + 8
    y = Math.min(box.bottom, box.top + 24)
  }
  const chatRoot = node.closest<HTMLElement>('[data-chat-session]')
  const chat =
    chatRoot && node.closest('.chat-scroll') ? { workspaceId: chatRoot.dataset.chatWorkspace ?? '', sessionId: chatRoot.dataset.chatSession ?? '' } : undefined

  const input = fieldOf(node)
  if (input) {
    if (input.disabled) return null
    const start = input.selectionStart ?? 0
    const end = input.selectionEnd ?? start
    return {
      x,
      y,
      field: { el: input, start, end, readOnly: input.readOnly, secret: input instanceof HTMLInputElement && input.type === 'password', markdown: input.hasAttribute('data-markdown') },
      selection: ''
    }
  }

  const selection = window.getSelection()
  const editableRoot = node instanceof HTMLElement && node.isContentEditable ? (node.closest<HTMLElement>('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') ?? node) : null
  if (editableRoot) {
    const range = selection && selection.rangeCount && editableRoot.contains(selection.anchorNode) ? selection.getRangeAt(0).cloneRange() : null
    return { x, y, editable: { el: editableRoot, range, text: range ? range.toString() : '' }, selection: '' }
  }

  // Selected words count when the right-click lands on them.
  const selected = selection && !selection.isCollapsed && selection.rangeCount && selection.getRangeAt(0).intersectsNode(node) ? selection.toString() : ''
  const link = node.closest<HTMLAnchorElement>('a[href]') ?? undefined
  if (!selected.trim() && !link) return null
  return { x, y, selection: selected, link, chat }
}

/** True when it went; Cut deletes the words only then. */
async function copy(text: string, failed: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    showToast(failed, 'error')
    return false
  }
}

/** Put the field's saved selection back and type `text` over it: execCommand keeps the field's undo and React's onChange. */
function replaceIn(el: Field, start: number, end: number, text: string): void {
  el.focus()
  el.setSelectionRange(start, end)
  if (text) document.execCommand('insertText', false, text)
  else document.execCommand('delete')
}

function replaceInEditable(el: HTMLElement, range: Range | null, text: string): void {
  el.focus()
  if (range) {
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }
  if (text) document.execCommand('insertText', false, text)
  else document.execCommand('delete')
}

export function TextContextMenu() {
  const t = useT()
  const platform = useStore((s) => s.snapshot?.platform)
  const askOn = useStore((s) => Boolean(s.snapshot?.settings.assistantEnabled))
  const [target, setTarget] = useState<Target | null>(null)

  useEffect(() => {
    const onMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return
      const found = readTarget(event)
      if (!found) return
      event.preventDefault()
      setTarget(found)
    }
    window.addEventListener('contextmenu', onMenu)
    return () => window.removeEventListener('contextmenu', onMenu)
  }, [])

  if (!target) return null
  const close = () => setTarget(null)
  const key = (code: string) => formatChord(`mod+${code}`, platform)
  const copyFailed = t('terminalChat.copyFailed')
  const pasteFailed = t('terminalChat.pasteFailed')
  const { field, editable, chat, link, selection } = target

  const paste = async (put: (text: string) => void) => {
    try {
      const text = await navigator.clipboard.readText()
      if (text) put(text)
    } catch {
      showToast(pasteFailed, 'error')
    }
  }

  const items: ReactNode[][] = []

  if (field) {
    const { el, start, end, readOnly, secret, markdown } = field
    const selected = el.value.slice(start, end)
    const has = start !== end
    items.push([
      <MenuItem key="cut" icon={<Scissors size={14} />} hint={key('KeyX')} disabled={!has || readOnly || secret} onSelect={() => void copy(selected, copyFailed).then((ok) => ok && replaceIn(el, start, end, ''))}>
        {t('menu.role.cut')}
      </MenuItem>,
      <MenuItem key="copy" icon={<Copy size={14} />} hint={key('KeyC')} disabled={!has || secret} onSelect={() => void copy(selected, copyFailed)}>
        {t('menu.role.copy')}
      </MenuItem>,
      <MenuItem key="paste" icon={<ClipboardPaste size={14} />} hint={key('KeyV')} disabled={readOnly} onSelect={() => void paste((text) => replaceIn(el, start, end, text))}>
        {t('menu.role.paste')}
      </MenuItem>
    ])
    if (markdown && has && !readOnly) {
      items.push([
        <MenuItem key="code" icon={<Code size={14} />} onSelect={() => replaceIn(el, start, end, formatAsCode(selected))}>
          {t('textMenu.formatCode')}
        </MenuItem>,
        <MenuItem key="quote" icon={<TextQuote size={14} />} onSelect={() => replaceIn(el, start, end, formatAsQuote(el.value.slice(0, start), selected, el.value.slice(end)))}>
          {t('textMenu.formatQuote')}
        </MenuItem>
      ])
    }
    items.push([
      <MenuItem
        key="all"
        icon={<TextSelect size={14} />}
        hint={key('KeyA')}
        onSelect={() => {
          el.focus()
          el.select()
        }}
      >
        {t('menu.role.selectAll')}
      </MenuItem>
    ])
  } else if (editable) {
    const { el, range, text } = editable
    const has = Boolean(text)
    items.push([
      <MenuItem key="cut" icon={<Scissors size={14} />} hint={key('KeyX')} disabled={!has} onSelect={() => void copy(text, copyFailed).then((ok) => ok && replaceInEditable(el, range, ''))}>
        {t('menu.role.cut')}
      </MenuItem>,
      <MenuItem key="copy" icon={<Copy size={14} />} hint={key('KeyC')} disabled={!has} onSelect={() => void copy(text, copyFailed)}>
        {t('menu.role.copy')}
      </MenuItem>,
      <MenuItem key="paste" icon={<ClipboardPaste size={14} />} hint={key('KeyV')} onSelect={() => void paste((pasted) => replaceInEditable(el, range, pasted))}>
        {t('menu.role.paste')}
      </MenuItem>
    ])
    items.push([
      <MenuItem
        key="all"
        icon={<TextSelect size={14} />}
        hint={key('KeyA')}
        onSelect={() => {
          el.focus()
          document.execCommand('selectAll')
        }}
      >
        {t('menu.role.selectAll')}
      </MenuItem>
    ])
  } else {
    if (link) {
      items.push([
        <MenuItem key="open" icon={<ExternalLink size={14} />} onSelect={() => link.click()}>
          {t('textMenu.openLink')}
        </MenuItem>,
        <MenuItem key="link" icon={<Link size={14} />} onSelect={() => void copy(link.href, copyFailed)}>
          {t('textMenu.copyLink')}
        </MenuItem>
      ])
    }
    const has = Boolean(selection.trim())
    if (has || link) {
      items.push([
        <MenuItem key="copy" icon={<Copy size={14} />} hint={key('KeyC')} disabled={!has} onSelect={() => void copy(selection, copyFailed)}>
          {t('menu.role.copy')}
        </MenuItem>
      ])
    }
    if (has && chat?.workspaceId && chat.sessionId) {
      items.push([
        <MenuItem key="reply" icon={<Reply size={14} />} onSelect={() => fillComposer(chat.workspaceId, chat.sessionId, `${quoteLines(selection)}\n\n`)}>
          {t('textMenu.quoteReply')}
        </MenuItem>,
        <MenuItem
          key="ask"
          icon={<Sparkles size={14} />}
          disabled={!askOn}
          reason={askOn ? undefined : t('textMenu.askOff')}
          onSelect={() => void openAskWith(t('textMenu.askPrefill', { text: oneLine(selection, 300) }))}
        >
          {t('textMenu.ask')}
        </MenuItem>,
        <MenuItem key="find" icon={<Search size={14} />} hint={shortcutHint('chat.find', platform)} onSelect={() => sendUiCommand('find-in-chat', chat.workspaceId, oneLine(selection, 200))}>
          {t('chatFind.label')}
        </MenuItem>
      ])
    }
  }

  return (
    <ContextMenu x={target.x} y={target.y} label={t('textMenu.label')} onClose={close}>
      {items.flatMap((group, n) => (n ? [<MenuSeparator key={`sep-${n}`} />, ...group] : group))}
    </ContextMenu>
  )
}
