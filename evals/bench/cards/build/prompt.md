Right-clicking text in Foreman does nothing useful today: there's no menu for copy and paste in the message box, and nothing for words selected in a chat. Add a right-click menu for text. Follow AGENTS.md and the design system (use the existing `ContextMenu` and `Menu` components from `src/renderer/src/ui/`), and put every string through i18n in all eight locales.

What it must do:

1. One component, `TextContextMenu`, exported from `src/renderer/src/components/TextContextMenu.tsx`, takes no props and is mounted once in `App.tsx`. It listens for right-clicks (`contextmenu`) on the document. If the event was already handled (`defaultPrevented`, i.e. the element shows a menu of its own), it does nothing. On plain text with nothing selected it does nothing and doesn't prevent the browser's default.
2. **A text field** (textarea or text input): Cut, Copy, Paste, Select all. Cut and Copy are disabled when nothing is selected. In a password input, Cut and Copy are always disabled.
3. **A Markdown field**, marked with a `data-markdown` attribute (add it to the composer's message box): Cut, Copy, Paste, Format as code, Format as quote, Select all. Format as code and Format as quote first put back the field's selection (the menu took focus), then replace it with `document.execCommand('insertText', false, text)` so undo can take it back. Format as code wraps words on one line in backticks (`withRetry` becomes `` `withRetry` ``); Format as quote puts "> " before each line.
4. **Words selected in a chat.** A chat's root element carries `data-chat-workspace` and `data-chat-session` attributes (add them in `ChatView`). Items: Copy, Quote in reply, Ask about this, Find in chat.
   - Quote in reply calls the store's `fillComposer(workspaceId, sessionId, '> <the words>\n\n')`.
   - Find in chat calls `sendUiCommand('find-in-chat', workspaceId, <the words>)`. Add `'find-in-chat'` to `UiCommand`, give `sendUiCommand` and `onUiCommand` an optional third `text` argument, and make the chat's find bar open with that text as its query.
   - Ask about this calls a new `openAskWith(text)` exported from `src/renderer/src/stt.ts` (open Ask Foreman with `text` at the end of its field, not sent; false when Ask is off) with `About “<the words>”: `. When Ask Foreman is off (`settings.assistantEnabled` false), the item is disabled and shows the reason "Ask Foreman is off in Settings".
5. **A link**: Open link, Copy link, Copy (Copy disabled when nothing is selected). Open link activates the link as a click would.
6. **`ContextMenu`**: today any scroll elsewhere closes it. Change it so a scroll of something beside where it opened (such as a chat still streaming) leaves it open, while a scroll of an element that holds the point it opened at still closes it. Keep everything else it does.

Done when: the behaviour above works, there are tests for it, and `npm run typecheck` and `npm run check:ui` pass.
