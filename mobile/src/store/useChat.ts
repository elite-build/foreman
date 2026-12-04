// A chat's items, live: loaded with the reply still being written, then kept current by chat-item, chat-append and
// chat-reset for this chat only (the link's view names it while the screen is open).
import { appendToItems } from '@shared/chatAppend'
import type { ChatItem } from '@shared/types'
import { useEffect, useState } from 'react'
import type { ComputerLink } from '../api/connection'

export interface ChatState {
  items: ChatItem[]
  loading: boolean
  error: string | null
}

export function useChat(link: ComputerLink | null, sessionId: string | undefined): ChatState {
  const [state, setState] = useState<ChatState>({ items: [], loading: true, error: null })
  const live = link?.status === 'live'

  useEffect(() => {
    if (!link || !sessionId) return
    let cancelled = false
    link.view({ sessionId })
    const off = link.onEvent((event) => {
      if (!('sessionId' in event) || event.sessionId !== sessionId) return
      if (event.type === 'chat-reset') setState((s) => ({ ...s, items: event.items }))
      else if (event.type === 'chat-item') {
        setState((s) => {
          const index = s.items.findIndex((i) => i.id === event.item.id)
          if (index === -1) return { ...s, items: [...s.items, event.item] }
          const items = s.items.slice()
          items[index] = event.item
          return { ...s, items }
        })
      } else if (event.type === 'chat-append') {
        setState((s) => {
          const items = appendToItems(s.items, event)
          return items ? { ...s, items } : s
        })
      }
    })
    if (live) {
      setState((s) => ({ ...s, loading: s.items.length === 0, error: null }))
      link.call('getChat', sessionId, true)
        .then((items) => { if (!cancelled) setState({ items, loading: false, error: null }) })
        .catch((err: Error) => { if (!cancelled) setState((s) => ({ ...s, loading: false, error: err.message })) })
    }
    return () => {
      cancelled = true
      off()
      link.view(null)
    }
  }, [link, sessionId, live])

  return state
}
