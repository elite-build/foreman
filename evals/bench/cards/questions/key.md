# Key: the three questions

Each answer needs the fact and a file that shows it. Line numbers are the snapshot's (`1e08918d`) and may be a little off.

1. **100.** `MAX_OPEN_TABS` in `src/shared/handOff.ts:13`, enforced in `src/main/sessions.ts` (new chat, reopen, hand-off) and
   `src/main/handOffs.ts`.
2. **Claude Code and Codex.** The catalog's `promptStyle` field, set only in `src/shared/agentCatalog/claude.ts` and `codex.ts`,
   read by `promptTargetFor` in `src/shared/promptWriter.ts`. With Auto picked, Claude Opus writes it, so it is offered there too.
3. **The reported cost minus the one on the chat's previous result**, because Claude reports a running total for the
   conversation (`costRunningTotal`), not the turn's own cost: `src/main/langfuseExport.ts`. A total that went down sends no cost.
