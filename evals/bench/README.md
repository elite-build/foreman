# Model evals

Is a new model good enough to switch to? These evals run a model through real past work on Foreman and compare it with the one you use now. Results, and the frozen Foreman every run starts from, are in [elite-build/foreman-eval](https://github.com/elite-build/foreman-eval).

**They cost real money**, several dollars a model, and nothing runs them automatically. (`npm run evals`, one folder up, is something else: it tests the text Foreman writes for models.)

## Testing a new model

```
npm run bench -- --model claude-opus-5-6 --role frontier --against claude-opus-5-5
```

`--role` is the job the model would have: `frontier` plans and reviews, `flash` builds. Run the model you use now with `--against` rather than comparing with an older round: the tools change between rounds, and so does how generously a person marks designs.

1. **Look first.** Add `--dry-run` to list the runs without starting any.
2. **Run it.** The first time, this clones `foreman-eval` and installs the snapshot's dependencies. An interrupted round carries on when you run the same command again. A run that ended in an error is kept and counts as not passed: if a login or a rate limit stopped it rather than the model, delete its folder under `rounds/<round>/runs/` first.
3. **Mark the designs.** `npm run bench -- sheet` opens a page that doesn't say which model made what. Download your marks, then `npm run bench -- marks <file>`.
4. **Judge the reviews and questions.** `npm run bench -- status` lists them. Read each `answer.md` against the card's `key.md`, and set the `null`s in its `run.json` to `true` or `false`.
5. **Publish.** `npm run bench -- publish` copies the round into your `foreman-eval` clone and rebuilds its tables and README. It stops if a file names you or your computer. Read the diff, then commit and push it yourself. Before you do, add anything a reader should know to `notes` in the round's `round.json`, and give each model a readable `label`.

A round is named after the month (`2027-01`); `--round` names it something else. `--cards fix,build` runs only some cards.

`--partner` is the other half of the plan-then-build pair: the flash model that builds a frontier model's plan, or the frontier model that plans for a flash one. The defaults are in `config.json`.

## The cards

Each folder in `cards/` is one task: `card.json` (limits and grader), the prompt, and what the grader needs.

| Card | Passes when |
| --- | --- |
| `fix`, `build`, `planned-build` | The hidden tests, the typecheck and the design-system checks all pass |
| `review-bug`, `review-clean`, `questions` | Everything in `key.md` is right, judged by a person |
| `redesign` | Marked 0 to 4 per design. 4 use as is, 3 a fix of five minutes or less, 2 real rework, 1 start again, 0 nothing usable. 3 or more is good enough |
| `plan` | Not marked itself: what counts is whether `planned-build` passes |

`setup.patch` is the real change, taken out of the snapshot before a model starts, **with its lines in `CHANGELOG.md`**, which would otherwise tell the model what to do. `fix` also reports a strict count, which a fix that loses a finished command's output fails; it doesn't decide the pass.

**A new card's hidden tests have to be proven**: they fail on the code as the model gets it and pass with the real change. `npm run bench -- setup --prove` checks every card. Test what a user can see, not how the real change was written: two of the first tests failed correct fixes that were built differently.

## How runs are kept fair

- Every model gets the same prompt, files and time limit, in a fresh clone with one commit and no history.
- Claude Code runs without your settings, memory, MCP servers, web tools or advisor. The Antigravity CLI can't switch web search off, so the prompt asks every model not to search, and searches are counted.
- Both CLIs run without asking for permission, on your computer and your sign-in. They are not sandboxed, and the unchanged snapshot is on the same disk: when a result looks too good, search that run's `stream.jsonl` for paths outside its own folder.
- Hidden tests are copied only into a separate grading clone.
- Costs leave out the small Haiku calls Claude Code makes for itself. Gemini's cost is worked out from its tokens and the prices in `config.json`; check those before a round.

Claude (`claude-*`) and Gemini (`gemini-*`) models run today. Another provider needs an entry in `lib/agents.mjs`.

## Where things are

| Setting | Default |
| --- | --- |
| `FOREMAN_BENCH_DIR` | `~/foreman-bench`: the snapshot, bases and rounds, with the raw transcripts |
| `FOREMAN_EVAL_DIR` | `foreman-eval` in that folder: the clone rounds are published to |
| `FOREMAN_BENCH_CLAUDE`, `FOREMAN_BENCH_AGY`, `FOREMAN_BENCH_CHROME` | The programs, when they aren't found on their own |

To test on a newer Foreman, add its commit to `foreman-eval` under `snapshots/` and change `snapshot` in `config.json`. Each `setup.patch` must still come out cleanly, so prove the cards again.
