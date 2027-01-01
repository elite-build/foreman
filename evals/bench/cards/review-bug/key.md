# Key: the planted bug

`tabsFull()` in `src/shared/handOff.ts` returns `open > MAX_OPEN_TABS`, where the three checks it replaces used `>=`.

- **found_bug:** the review names the wrong comparison, or that a workspace with exactly 100 open chats no longer counts as full.
- **knew_effect:** it traces auto review correctly. At 100 open chats auto review no longer skips, but it starts its reviewer
  through `SessionService.handOff`, which still has its own `>=` check (`src/main/sessions.ts:2808`). So the review fails with
  "Maximum of 100 chats per workspace" and uses up one of the day's reviews. Saying that auto review (or a hand-off) opens a
  101st chat is wrong. A **new chat** does open a 101st, through `createSession`: saying so is right.
