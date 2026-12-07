# The model router

Status: a design, with its first slice built (section 20.5: the "Auto" choice in the New workspace dialog and Opus taking
over when checks fail after Haiku). Everything else here is not built. Decisions still open are marked **Undecided**.
Reviewed by GPT-6.2 Astra on 7 Dec 2026; section 19 lists every finding and what was done with it.

The router picks the model and effort a new Claude Code chat starts on, so that the work costs less money overall, then
takes less time, while its quality stays at a level the person chose. It starts with one family (Claude: Fable, Opus,
Sonnet, Haiku) and is built so that another agent's models are another pool, not another router.

> **Superseded in part on 7 Dec 2026 by section 20:** the person's history is almost all Opus, so Shadow can't come
> first. Auto starts from public SWE-bench results instead, as an entry in the model picker, and the prompt writer
> reports the facts it needs. The box below is the plan before that.
>
> **Version 1, after review.** What gets built first is much smaller than the full design:
>
> - **Opt-in, local Shadow only**, for eligible starts: a new Claude Code chat in a local workspace that starts with a
>   prompt, not forked, not a flow step, employee or schedule.
> - The scorer computes and logs **every** option (Fable, Opus, Sonnet, Haiku with their efforts), but the evaluation
>   starts with **one pair: Sonnet 5.5 · high against Opus 5.5 · medium**, where most of the money is.
> - **No probe.** No extra model call; free signals only, frozen at the moment and revision of the decision.
> - **No assumed climb.** A failure is priced as what happens today: the person notices it, or a check or auto-fix shows
>   it (section 8.3).
> - **Spend from Foreman's usage attribution**, never by adding up `costUsd` (it is a running total, section 7.1).
> - **An acceptance label** with a stated definition, including a one-click "right first time?" on a sample of finished
>   chats, the only label that doesn't come from a proxy (section 7.2).
> - **Promotion to Suggest only through a paired evaluation**: the same tasks on both options, through Compare
>   (section 4.3). Auto comes after Suggest has run.

Diagrams were drawn for this design; they are kept outside the repository (drawings and mocks don't go into `main`), and
section 17 says what they show.

## Where to look

| You want | Read |
| --- | --- |
| What gets built first | The box at the top, then 14 |
| What it is and isn't | 1 |
| Where the idea comes from | 2 |
| The words used here | 3 |
| **Shadow mode** | 4 |
| **How much quality to trade for money** | 5 |
| What the router looks at before deciding | 6 |
| How it learns whether it was right | 7 |
| The prices and the cost formula | 8 |
| The decision, step by step | 9 |
| "Improve the sidebar" worked through | 10 |
| Where it lives in Foreman | 11 |
| Learning from data, and new models | 12 |
| How a person uses it | 13 |
| The build, in pull requests | 14 |
| Tests | 15 |
| Risks and open questions | 16 |
| Diagrams | 17 |
| Sources | 18 |
| **The review, finding by finding** | 19 |
| **Auto, SWE-bench evidence and the prompt writer (newest)** | 20 |

## 1. What the router is

- **One decision, when a chat starts.** A new workspace or a new chat in a workspace; later, perhaps, a flow step or an
  employee run. Never per message: a chat that changes model mid-way throws away its warm prompt cache and re-reads its
  whole context at full price (section 8.4).
- **Only eligible starts.** Version 1 routes a new Claude Code chat in a local workspace that starts with a prompt. A
  blank tab is decided at its first real message or not at all; forked chats, imports, flow steps, employees and
  scheduled runs are left out until each has been thought through. Cloud workspaces are left out because the signals
  read the worktree, and a background read must not wake a sleeping sandbox.
- **It picks an option: a model and an effort.** `Opus 5.5 · medium` and `Opus 5.5 · low` are different options.
  Lowering effort on one model is often cheaper than moving to a smaller one, and keeps one cache.
- **One pool for now: Claude Code.** Fable 5.2, Opus 5.5, Sonnet 5.5 and Haiku 5.5. A pool is data (a list of options
  with prices); a Codex pool later is a new list, not new code paths.
- **Quality first, then money, then speed.** The person's quality constraint removes options first (section 5); among
  the rest the router minimises money, the equivalent API price of the whole task. On a subscription the money isn't
  charged per token; it shows up as headroom before the usage limit, which this figure approximates but doesn't measure.
  Speed only breaks near-ties, within a premium the person can see (section 9).

What it is **not**:

- **Not the prompt writer.** The prompt writer (`docs/prompt-writer.md`) words a prompt for the model shown in the
  dialog and, for a staged prompt, splits the work into roles below that lead. So **the router runs first**, on the
  person's own words, and the writer then writes for the routed model. The router never reads the writer's output (its
  model names would leak the previous choice into the signals). Neither calls the other.
- **Not a per-request router** like OpenRouter's auto mode. Those choose per API call, need their own endpoint and key
  (so they can't route a Claude Code login), and in the talk's comparison sat on or below the band of random routers.
- **Not a fallback.** Refusals, outages and usage limits keep their existing paths (limit holds, `continueOnAccount`).
- **Not a retry policy.** The router chooses where a chat starts. It doesn't climb, retry or hand work on; what happens
  after a failure is whatever happens today (section 8.3).

## 2. Where the idea comes from

Philip Kiely, "Inference Engineering for Coding Agents", AI Engineer Code Summit, 10 Nov 2026
(https://youtu.be/u-Gy1PQ4dYw, 2:22-14:23). What carries over:

1. **Route before optimising anything else.** The wrong model costs more than any later saving recovers.
2. **Real routers choose between two or three models,** not dozens.
3. **Score = predicted success − λ × predicted cost, with cost per task, not per token.** A model that uses ten times the
   tokens at a tenth of the price costs the same per task.
4. **Noise is the hidden problem.** The same model passes a task on one run and fails it on the next (label noise), and a
   random router can look good by luck (selection noise). They ran every task 4 times on Opus and 8 on the cheap model,
   which raised the signal-to-noise ratio from 0.27 to 1.51.
5. **Prove it against random routing.** Every coin-flip mix of the two models lies on a band between "always cheap" and
   "always strong"; a router has learned something only if it lands clearly above that band.
6. **Which signals worked.** Structured task attributes (scope, domain knowledge needed, ambiguity) and task category
   did. Text embeddings let the router learn which benchmark a task came from (89% accuracy) instead of how hard it was,
   a shortcut. The cheap model's internal activations predicted how many steps a task would take (Spearman ≈ 0.6), but
   only an open model exposes them. Predicting success and cost separately and routing on both beat either alone.
7. **Result:** 72% cheaper than always using Opus ($0.38 against $1.34 per task) for 0.8 points of pass rate (69.6%
   against 70.4%), at a cost of about 430 ms per decision (p95).
8. **Production is harder:** requests are vaguer ("fix this" and a stack trace), success has to be read from the session
   (did the person correct the agent, was the code kept), and tasks run over many turns, so switching models mid-task
   forfeits the warm cache.

The router below keeps 2, 3, 4, 5, 6 and 8, and adapts 7's process to one person's data.

## 3. Words used here

| Word | Meaning |
| --- | --- |
| **Option** | A model and an effort, such as `Sonnet 5.5 · high`. |
| **Pool** | The options the router may choose from, with their prices. One pool per agent; Claude's is the only one now. |
| **Signal** | A fact known before the decision that changes how likely an option is to succeed or what it costs. Also called a feature. |
| **Label** | A fact known after the work that says how it went: succeeded or not, what it cost, how long it took. |
| **Probe** | One cheap Haiku call that would read the request and return structured attributes. Not in version 1 (section 6.2). |
| **Prior** | A starting guess for an option's success rate and token profile in a class of task, written down before any data. |
| **Class** | A kind of task, from a few signals. Version 1 has four (section 12.2). Estimates are kept per class and option. Earlier drafts called it a bucket. |
| **p and q** | `p`: the chance the first attempt is right. `q`: eventual acceptance, after any fix turns. The quality budget is measured on `q` (section 8.3). |
| **Policy** | What happens after a failure: A (nothing automatic), A′ (fix turns in the same chat), B (an owned climb, not built). Section 8.3. |
| **Intent** | Why a chat started on its model: untouched default, explicit pick, template, accepted suggestion, explicit Auto (section 11.2). |
| **Paired evaluation** | The same tasks run on both options and graded, the only test that can promote the router (section 4.3). |
| **Rung** | An option's place on the ladder Haiku → Sonnet → Opus → Fable. Climbing means moving up one rung after a failure; the router doesn't climb (section 8.3). |
| **Caught / uncaught failure** | A failure that checks reveal automatically / one that looks fine until a person notices. |
| **U, Uc** | Optional: what one uncaught (U) or caught (Uc) failure is worth to the person in dollars (section 5.2). |
| **M** | The quality budget: how many points of eventual acceptance the person will give up against Opus 5.5 · medium (section 5.3). |
| **Mode** | Off, Shadow, Suggest or Auto (section 4.4). |
| **Regret** | How much more an option cost than the cheapest option that would have succeeded. Rarely observable (section 4.2). |

## 4. Shadow mode

### 4.1 What it is

In shadow mode the router **decides but does not act**. Every time an eligible chat starts, it works out what it would
have picked, and Foreman stores that next to what the person actually picked and, later, how the work went. The chat
starts on the person's choice exactly as it does today. Nothing the person sees changes except, if they look, a report.

It is the same idea as a new driver sitting in the passenger seat calling out the turns they would take, while the
instructor drives: you learn how often they would have turned differently before you hand them the wheel. And, as with
the driver, agreeing with the instructor's turns doesn't prove the passenger would have driven well.

Per eligible start it records (section 11.4 has the full record):

1. the **signals** (section 6), frozen as they were at that moment and revision;
2. the **effective settings** (floors, quality budget, U, the price table and the prior version);
3. the **router's pick**, every option it considered, and each one's estimates;
4. the **person's pick** and its **intent**: an untouched default, a model chosen in the picker, a template's start
   model, or (later) an accepted suggestion or explicit Auto;
5. later, the **outcome** (section 7): whole-task spend, time, acceptance, the events seen, and what is unknown.

### 4.2 What it can show, and what it can't

It **can** show, as plain description:

- **Coverage:** how many eligible starts were logged, how many outcomes closed, how much spend could be attributed.
- **Agreement:** how often the router's pick matches the person's.
- **Disagreement, and in which direction:** "on 18 of 60 starts it would have picked something cheaper; on 3,
  something stronger."
- **What the person's own picks cost and how they went,** by kind of task.

It **cannot** show, in either direction, whether the router was right. That needs a run that didn't happen:

- If tasks the router wanted on Opus went badly on Sonnet, Opus might have failed too.
- If tasks the router wanted on Sonnet went well on Opus, Sonnet might have failed.
- And the person's choices are not random: they pick by urgency, hidden difficulty and what they know about the
  repository, so even comparing similar tasks across options compares different kinds of work.

So any "Auto would have saved about $14" is an **estimate from the router's own model**, and the screen says so. Real
evidence comes only from the paired evaluation (4.3) and, later, from consented random assignment (section 12.4).

### 4.3 When to leave shadow mode

Two separate questions, answered separately.

**Is Shadow working?** (an engineering check, from the logs)

1. At least 90% of eligible starts produce a decision record.
2. At least 80% of decisions reach a closed outcome inside the observation window (section 7.2), and the rest are
   reported as open or unknown, never dropped.
3. Whole-task spend is attributed for at least 90% of closed decisions.

**Should Suggest be offered?** (a paired evaluation, never from Shadow's own sample)

1. **A task set held apart from fitting.** Task cards (section 12.3) split by task into a fitting half and an
   evaluation half. Nothing learned from the evaluation half changes the priors before the result is read.
2. **Both options on every evaluation task.** Each card runs on Sonnet 5.5 · high and on Opus 5.5 · medium, through
   Compare's checkpoint-and-sibling runs, at least twice each. At least 20 distinct tasks, not 20 repeats of a few.
3. **One outcome per run,** graded by the person without seeing which model made it where that is practical:
   accepted or not, plus whole-task spend.
4. **A rule written before the run:** the router's choice per task (cheaper where it predicts it can be) must cost at
   least 20% less than always Opus 5.5 · medium, while its acceptance rate is no more than M points lower, with 80%
   confidence (the lower end of the difference above −M). M is the person's quality budget (section 5.3).
5. **Three possible answers:** promote, don't promote, or inconclusive. Inconclusive means more tasks, not a softer
   rule.

The earlier draft also said "if the person's cheaper picks did as well, lower the priors and look again". That is
gone: adjusting the model on the same sample that judges it would always pass.

### 4.4 The four modes

| Mode | Decides | Shows | Starts the chat on | Outcomes |
| --- | --- | --- | --- | --- |
| **Off** | No | Nothing | The person's pick | No |
| **Shadow** | Yes | A report on the Usage page | The person's pick | Yes |
| **Suggest** | Yes | A line under the model: the pick, why, the expected spend, one action to use it | The person's pick; the suggestion only if they take it | Yes |
| **Auto** | Yes | **Auto → option** in the model picker, with the reason | The router's pick when nothing outranks it (section 11.2) | Yes |

**Moving up** is the person's choice, offered when 4.3 has passed for that step.

**Moving down** has two triggers, and they mean different things:

- **An alarm**, automatic: in the last 20 decisions taken in Auto, more than 4 had a redo event (section 7.3). Auto drops
  to Suggest and says why. Twenty decisions is far too few to prove anything (zero redos in 20 still leaves a 95% upper
  bound of 13.9% on the true rate), so the alarm is a tripwire, not a measurement.
- **The quality budget**, measured only by the paired evaluation in 4.3, rerun every 3 months or when a model in the
  pair changes. If it fails, Suggest and Auto stop until it passes again.

The router never blocks a start. Section 9.2 says what happens when it can't decide.

## 5. How much quality to trade for money

### 5.1 What a failure costs

A failed first attempt costs two things:

- **Money:** the failed attempt, plus whatever the recovery costs (the person's follow-ups, or Foreman's auto-fix turns
  when CI fails on a watched pull request).
- **The person's time:** noticing that it failed, explaining, waiting, checking again.

Checks change the second much more than the first. A failure a check catches is noticed at once and comes with its
own explanation; a failure nobody catches costs the person's time later, sometimes after merging. That is why
**checkability** still matters, even though the router no longer assumes any automatic climb (section 8.3).

So the question behind "how much quality will you trade" is:

> **How much more redone or rejected work will you accept in return for a lower bill?**

### 5.2 Quality first, then money

The person's answer is applied in two different ways, and they must not be confused:

1. **A constraint, first.** Floors (section 5.3 C) and the quality budget M (5.3 B) remove options. What is left is
   eligible; the router never trades quality below this line for money.
2. **A valuation, second and optional.** Among eligible options, the router ranks by expected whole-task spend plus,
   if the person sets one, **U**: what one failure is worth to them in dollars (their time to notice, explain and get
   it fixed). Ten minutes at $60 an hour is $10.

U never enforces quality. It treats a cosmetic correction, a defect nobody notices and a broken migration as the same
loss; that is why floors and the budget come first. The report keeps three numbers apart: **API spend**, the **person's
time** (as far as it can be measured) and the **chance of failure that remains**.

### 5.3 Three ways to say it

| Form | Example | Good | Bad |
| --- | --- | --- | --- |
| **A. One setting, cheaper ↔ safer** | Five steps that set U to $2, $5, $10, $20, $50 | One control, easy to change | A ranking, not a guarantee; hard to know what a step means until there is data |
| **B. A quality budget M** | "Acceptance no more than 5 points below always using Opus 5.5 · medium" | Says the quality cost in plain terms | Can only be measured by the paired evaluation (4.3); needs tasks and money |
| **C. Floors** | "Mocks never below Opus. Sign-in, stored data, migrations never below Opus. Unknown risk counts as risk. Never Fable unless chosen." | Certain once the triggering fact is known; explainable; no data needed | Only as good as the facts that trigger it; ignores money where a floor is too cautious |

**The one definition of B:** the comparator is **Opus 5.5 · medium**; the outcome is **acceptance** (section 7.2); the
population is the **evaluation task set**; the follow-up is the **observation window**; overrides are counted against
whichever option actually ran. Nothing else is called "the budget".

**Recommendation (Undecided):** C from day one, B as the gate for Suggest and Auto, and A later, once each step's
effect can be shown ("about 3 more rejected per 100, about 30% cheaper"). The talk's reference point for scale: 0.8
points of pass rate for 72% less money.

### 5.4 Measuring quality

Quality is read from outcomes (section 7), and every outcome can be **unknown**:

| Measure | Definition | Reliability |
| --- | --- | --- |
| **Acceptance** | The person kept the work: it merged, or they marked it accepted, with no restore of that work and no rejection inside the window | The main outcome. Unknown when the work is still open, or was a review or research chat with nothing to merge |
| **Right first time** | The person's one-click answer on a sampled finished chat (section 7.2) | The only label that isn't a proxy; small sample |
| First-attempt check result | The first check run after the chat's first turn, on that tree | A proxy; only where checks exist and the run can be tied to the chat |
| Redo events | A restore, a change to a stronger model, an archive without merging after several turns | Proxies with other explanations (a planned change of phase, a change of mind); used for the alarm, never as proof |
| Whole-task spend | All spend attributed to the chat's turns in the window, including work later restored | Reliable once attribution is right (section 7.1) |
| Active agent time / elapsed time | Agent turn time; start to acceptance | Both reported; "speed" means elapsed time to acceptance |

Small samples prove little: zero failures in 20 still allows a true rate of 13.9% (95% upper bound). Every rate on
the report carries its range.

## 6. Signals

### 6.1 What makes a good signal

1. **Known before the decision.** A signal learned halfway through is for climbing, not routing.
2. **It predicts the gap between options, not just difficulty.** An easy task succeeds on every option, so pick the
   cheapest. A task nobody can do fails on every option, so pick the cheapest (or ask first). Spending more only pays
   in between, where the strong option succeeds and the cheap one doesn't.
3. **Cheap compared with the saving.** Version 1's signals cost nothing but a little time; a model call would have to
   earn its cost (section 6.2).
4. **Not a shortcut.** "This repository always gets Opus", learned because the person always picked Opus there, copies a
   habit, not the task. Signals that identify the person's past choices instead of the task are left out of the scorer.
5. **Stable.** The same request in the same repository gets the same decision.

### 6.2 The catalogue

**Rules for every signal.** It is frozen at the moment of the decision and at the revision the chat starts from. It may
use only facts known then: past decisions that had already closed, and paths the request names, never files the task
later changed. Anything that records the person's own choice (a template's start model, the model they usually pick,
the origin of the start) is kept with the decision as **provenance**, and never fed to the scorer. Declared facts (the
person said so) are kept apart from guesses (a word list matched).

**A. Free at the start.** Version 1 uses these, computed in main without a model call.

| Signal | How it is computed | Effect |
| --- | --- | --- |
| `verb` | First verb of the request: fix, rename, move, add, remove / improve, redesign, rethink, explore (a word list per locale) | Open verbs lower the cheap options' success |
| `concrete` | Count of file paths, component names, numbers and quoted strings in the request | More concrete means less ambiguity |
| `attachments` | How many files are attached and their kinds by extension (image, html, text); an issue or pull request link | A guess, not a fact: an `.html` file is not known to be a picked mock unless the person says so (a later "this is the agreed design" mark) |
| `areaSize` | Files matching the names in the request (e.g. "sidebar": 56 `.tsx`, 27 `.css` in this repository), read at the start revision, capped at 2 seconds | Wide areas need judgement across files |
| `guards` | Whether checks or tests cover the named area | Strict rules add ways to fail, and catch them |
| `risk` | Paths named in the request that touch sign-in, secrets, payments, stored data, migrations, IPC or a depended-on interface | A floor; **unknown counts as risk** for floors marked so |
| `contextSize` | Tokens of `AGENTS.md`/`CLAUDE.md` plus the named area's files, estimated from bytes | Haiku 5.5's price rises 5× once a request passes 100K tokens, cached ones included |
| `history` | Closed decisions in this repository for similar requests: what ran, spend, acceptance | A prior for this area, once there is data |

**B. The probe, later and only if it earns its cost.** One Haiku 5.5 call that reads the request and returns structured
attributes (phase, scope, ambiguity, judged by, domain, risk). It is out of version 1 because:

- it sends the person's words to a model, which Foreman treats as an `admin` action (`writePrompt` is `admin` in
  `METHOD_SCOPES` in `src/shared/api.ts`), and has to respect privacy mode and run on the person's chosen account;
- `oneShot` returns only text and takes no cancellation, so its cost can't be recorded and a timeout can leave a
  billed request running;
- a dialog preview can be edited and retried, so one start can pay for several probes, or none.

It comes back only if, on the paired evaluation, decisions with it beat decisions without it by more than it costs,
with a cancellable call that returns its usage, one probe per start, and its free-text answer kept out of reports.

**C. Left out.**

- **Internal activations** were the talk's strongest signal. Closed models don't expose them.
- **Text embeddings as predictors** caused the talk's shortcut. Using them to find similar past tasks (for `history`)
  is a different use and may come later.

## 7. Labels

### 7.1 What Foreman already records, and its catches

| Record | Where | Catch for the router |
| --- | --- | --- |
| Cost, time, turns | The `result` chat item: `costUsd`, `durationMs`, `turns` | For Claude, `costUsd` is the SDK's `total_cost_usd`, **a running total for the conversation**: adding results up counts the same money again. The Usage report already turns totals into per-turn cost (`collectTurns` in `src/shared/usageReport.ts`), handling several results in one turn and duplicates from forks and imports; the router reuses it |
| Tokens by kind, subagent models | Not on Claude's `result` item; the Claude transcript mirror has them per call (`docs/telemetry.md`) | Needed for token profiles (section 12.2); read from the mirror |
| A change of model in a chat | `updateSession` calls `markModelChange` (`src/main/sessions.ts`), which leaves a `notice` with `divider.kind === 'model'` (`src/shared/switchAgent.ts`) | Already recorded. An empty chat gets none, and a change undone before the next turn replaces the previous divider. Effort changes are applied separately and leave no divider |
| A change of agent | The `notice` item with `switched` | Out of the Claude pool; ends the decision's attribution |
| Check results | `ws.checks.results`, replaced **by check name per workspace** (`put` in `src/main/checks.ts`); the `checks` table is rewritten per workspace | No history, and not per chat: the first check result after a chat's first turn is lost once checks run again |
| Restores | `restoreCheckpoint(sessionId, turnId)` | Per chat; a restore can undo good work after a change of direction |
| Merged, archived, PR state | The workspace record; `prWatch` | Per workspace, and `prWatch` only follows watched workspaces and stops at archive |

### 7.2 What has to be added

- **Check runs captured when they happen,** with a run id, the tree they ran on, and the chat that owned the last turn
  before it (or `shared` when several chats were active). This is new: today's results are overwritten.
- **Outcome events with stable ids.** Every event (check run, restore, model divider, merge, archive, grade) gets an id
  from its source, and writes are idempotent, so a repeated delivery can't change a rate.
- **One observation window:** 14 days from the start. Outcomes arriving later are still recorded, marked late. Decisions
  still open at the end are reported as open (censored), never dropped and never counted as success.
- **Acceptance**, per decision: `accepted`, `rejected` or `unknown`. Accepted means the work merged or the person marked
  it accepted, with no restore of that work and no rejection inside the window. Review and research chats with nothing
  to merge are `unknown` unless graded.
- **"Right first time?",** one click, offered on a random 1 in 5 finished eligible chats, never more than once a day:
  yes, no, or skip. It is the only independent label and the one used to check how far the proxies can be trusted.
- **Whole-task spend** from the Usage attribution, including work later restored or thrown away, and the models that
  actually answered (subagents included, from the mirror).
- **Correcting follow-ups** ("no", "that's not it", "still broken", "revert", per locale): reported as a count, never
  used to rank options. Kept only if the graded sample shows they track rejection.

### 7.3 Reading the proxies

| Pattern | Possible reading | Also possible |
| --- | --- | --- |
| Changed to a stronger model, restored, or archived unmerged after several turns | The first option was too weak | A planned move from planning to building; availability; a change of mind |
| Accepted in one or two turns on Opus or Fable with a small diff | A cheaper option might have done it | It was hard and the strong model made it look easy. Only a paired run can tell |
| First check failed, then passed after fix turns | A caught failure: recovery spend and some time | Flaky check |
| Accepted, then a fix in the same files within the window | Possibly an uncaught failure | An unrelated later change; needs the person's grade before it counts |

Redo events feed the alarm in 4.4; none of them is treated as proof of failure.

## 8. Prices and the cost formula

### 8.1 Prices

Anthropic's list prices per 1M tokens, from the pricing page (checked 7 Dec 2026). They live in one table in
`src/shared/router/prices.ts` with that date, so a change is one edit and every decision records which table it used.

| Model | Input | Cache write, 5 min | Cache write, 1 hour | Cache read | Output |
| --- | --- | --- | --- | --- | --- |
| Fable 5.2 | $8.00 | $10.00 | $16.00 | $0.20 | $40.00 |
| Opus 5.5 | $4.00 | $5.00 | $8.00 | $0.20 | $20.00 |
| Sonnet 5.5 | $2.00 | $2.50 | $4.00 | $0.10 | $10.00 |
| Haiku 5.5, request ≤ 100K tokens | $0.10 | $0.125 | $0.20 | $0.01 | $0.50 |
| Haiku 5.5, request > 100K tokens | $0.50 | $0.625 | $1.00 | $0.05 | $2.50 |

Three facts follow. **Fable and Opus cost the same to read cached context**, so the gap between them is almost all
output. **Haiku is twenty times cheaper than Sonnet on output** while its requests stay under 100K tokens. And **that
threshold is per request and counts every input token, cache reads and writes included**: a request over it pays the
higher prices for all of its input, even the cached part.

Fast mode (Opus 5.5 at $8 / $40, Fable 5.2 at $16 / $80) is not an option in the pool: it buys speed at twice the price.

### 8.2 The cost of one attempt

Cost is summed **per request**, each request priced by its own model, tier and cache lifetime, then added up:

```
cost(request) = ( input × in + cacheWrite5m × w5 + cacheWrite1h × w1 + cacheRead × r + output × out ) / 1,000,000
C(attempt)    = Σ cost(request)   over every request in the attempt, subagents included, each at its own model's prices
```

Once there is data, `C` is not forecast from a formula: it is the observed whole-task spend for that kind of task and
option. Before there is data, a planning estimate uses a typical profile:

```
C ≈ n × ( ctx × r + new × w5 + out × outPrice ) / 1,000,000
```

with `n` steps, `ctx` cached tokens read per step, `new` tokens added per step and `out` output per step. That shortcut
assumes a warm cache and even steps; it ignores the first cold request, cache expiry, compaction, effort changes (which
can invalidate cached blocks) and the fact that long runs also tend to have larger contexts. Forecasts are shown with
how much they move if the cache starts cold or a Haiku run crosses 100K tokens.

### 8.3 What happens after a failure: three policies

The first draft priced every caught failure as a climb to the next model, recursively up to Fable. Nobody in Foreman
does that for an ordinary chat: the prompt writer's climb applies to staged prompts' slices only, after a second failed
check, one rung, then stops. So the router now scores the continuation that actually happens, and says which one.

Write `C` for the attempt's cost, `p` for the chance **the first attempt is right**, `d` for the chance a failure is
caught by a check (a range until it is measured), `U` for what an uncaught failure is worth to the person, and `Uc` for
what a caught one is worth (smaller: it is noticed at once and explains itself). **Eventual acceptance** `q` is what the
quality budget is measured on (section 5.3): under policy A, `q = p`; under A′, `q = p + (1 − p) × d × f`, where `f` is
the chance a fix turn succeeds.

**Policy A, nothing automatic (version 1's default).** Every failure is the person's to deal with, caught or not:

```
E = C + (1 − p) × U
```

**Policy A′, checks and fix turns (when the repository has checks, or auto-fix is on).** A caught failure is sent back
to the **same** chat (by the person, or by Foreman's auto-fix for CI on a watched pull request, which tries at most 2
times per commit and 5 per pull request), costing a fix turn `R` and a little of the person's time:

```
E = C + (1 − p) × [ d × (Uc + R) + (1 − d) × U ]
```

**Policy B, an owned climb (not built).** Only if Foreman one day owns retrying on a stronger model, with a trigger, a
hand-off, a stop and attribution across chats. Then:

```
E(option) = C + (1 − p) × [ d × E(next | this failed) + (1 − d) × U ]
```

and `E(next | this failed)` must use the next option's success **on the tasks this one failed**, not its overall rate.
If Sonnet accepts 75 of 100 tasks and Opus accepts those 75 plus 10 more, Opus succeeds on 10 of Sonnet's 25
failures: 40%, not 85%.

Whichever policy is used, real data replaces the formula: the observed whole-task spend already contains the recovery
that happened, so nothing is counted twice (the earlier draft's separate "correction turns" term is gone for that
reason).

### 8.4 Why not switch mid-chat

Switching model means the new model reads the whole context once without the cache, at its write price. At 60K tokens
that is about $0.30 on Opus, $0.15 on Sonnet. Not ruinous, but it is a cost the router would impose without being asked,
and the whole point of deciding once is that the chat then keeps its cache. So the router never switches a running chat.
The person still can, and that change is recorded (section 7.1).

### 8.5 Break-even

Under policy A, starting on a cheaper option is worth it when

```
C(cheap) + (1 − p_cheap) × U  <  C(strong) + (1 − p_strong) × U
⇔   p_strong − p_cheap  <  ( C(strong) − C(cheap) ) / U
```

**Each dollar saved per task buys 1/U of success-rate gap.** With the sidebar build numbers (Sonnet $1.30, Opus $2.10)
and U = $10, Sonnet is worth starting on if it is accepted no more than 8 points less often than Opus. With the assumed
75% against 85% (10 points), Opus wins; with U = $5 the allowance doubles to 16 points and Sonnet wins.

Under policy A′ a caught failure costs `Uc + R` instead of U, so the allowance grows with `d`: **checks make it safe to
start cheaper**, because the failures they catch cost the person little. That is where checkability enters now, as a
measured `d` per kind of task, not as an assumed climb.

The earlier draft's "Sonnet first beats Opus above 62%" and "Haiku first above 5%" compared against a single Opus
attempt under an assumed climb; both are withdrawn.

## 9. The decision, step by step

```ts
// src/shared/router/decide.ts — pure, no I/O, everything it needs is passed in.
function decide(input: RouterInput, pool: Pool, estimates: Estimates, settings: RouterSettings): RouterDecision
```

### 9.1 The steps

1. **Eligibility.** Not an eligible start (section 1)? Record nothing; the chat starts as today.
2. **Candidates.** The pool's options that the person's account offers now: Haiku · medium, Sonnet · medium,
   Sonnet · high, Opus · low, Opus · medium, Fable · high. (Effort levels come from the model catalogue.)
3. **Floors.** Remove options below a floor that applies, counting unknown risk as risk where the floor says so.
   Fable is removed unless the person allows it as a start.
4. **Class.** Map the signals to one of a few coarse task classes (section 12.2).
5. **Estimates.** For each candidate: acceptance `p` and whole-task spend `C` with their ranges, from the class
   (prior blended with data), and `d` where the policy uses it.
6. **Quality constraint.** Remove a candidate whose estimated eventual acceptance `q` is more than M below the
   comparator's. Shadow and Suggest use the point estimate and mark the pick unsure when the range crosses the line;
   Auto uses the pessimistic end of the range.
7. **Pick.** The candidate with the lowest expected cost under the stated policy (8.3).
8. **Speed.** If another candidate's expected cost is within 10% and it is faster (elapsed time to acceptance), take it,
   and record the premium paid. The person can set that tolerance to zero.
9. **Confidence.** Fewer than 5 closed decisions **for that option** in the class means low confidence. In Suggest, a
   low-confidence pick is shown as "unsure" or not at all; in Auto, it abstains (9.2).
10. **Explain** with reason codes and numbers (rendered in the active locale): the two signals that moved the pick
    most, the pick's expected spend and the comparator's. The one-line reason shows **expected whole-task spend**, the
    quantity the router actually ranked on, never a single attempt's cost.
11. **Record** the decision (section 11.4), whatever the mode.

### 9.2 When it can't decide

| Situation | Shadow | Suggest | Auto |
| --- | --- | --- | --- |
| Not an eligible start | Nothing recorded | No line | The person's pick or the default |
| Every candidate removed by floors or the budget | Recorded as "abstained: none eligible" | No line | Abstains: the person's pick or default, and the picker says Auto couldn't choose |
| The floored model isn't offered by the account | Recorded | No line | Abstains |
| Low confidence | Recorded | "Unsure" or no line | Abstains |
| A signal can't be computed | Recorded as unknown; risk floors treat it as risk | As usual, with fewer signals | As usual, with fewer signals |
| The scorer throws | Recorded as failed | No line | Abstains |
| The person picks another model | Recorded as override | — | Recorded as override |

Abstaining always leaves the start under the person's control; the router never blocks a start and never guesses
below a floor.

## 10. Worked example: "Improve the sidebar"

All numbers here are **assumptions** for illustration, not measurements from this repository. Real numbers come from
the labels once the router is logging.

### 10.1 The task in phases

The person works in phases, and each usually starts a new chat, which is exactly where routing is safe.

| Phase | Signals | Route (U = $10) | Why |
| --- | --- | --- | --- |
| **1. Mocks** | Open request, judged by looks, not checkable, output-heavy | **Opus 5.5 · medium** under every policy | No check catches a bad mock, so failures cost U whatever the policy (10.4) |
| 2. Pick a mock | The person | No model | |
| **3. Build the picked mock** | The agreed mock attached, checks cover it, but 56 + 27 files and strict design-system rules | **Opus 5.5 · medium** under policy A; **Sonnet 5.5 · high** under policy A′ | The decision turns on whether failures are caught and fixed in the same chat (10.3) |
| 4. Screens and check | Mechanical, checked by images | Sonnet or Haiku | Clear pass or fail |

A narrow variant, "move the gear from the sidebar footer to the rail header", is one area, an existing pattern and
checkable, so it routes cheaper under A′: Sonnet 5.5 · medium, or Haiku when the area is small.

### 10.2 The build phase, one attempt

Assumed profile: 40 tool steps on Opus, 60K tokens of cached context per step, 2K new tokens and 1.5K output per step.
Stronger models take fewer steps. Planning formula from section 8.2 (the `/ 1,000,000` is applied).

| Option | Steps | Cache reads | New input (5-min writes) | Output | **≈ per attempt** (exact) |
| --- | --- | --- | --- | --- | --- |
| Fable 5.2 | 32 (2K output each) | $0.38 | $0.64 | $2.56 | **$3.60** ($3.584) |
| Opus 5.5 · medium | 40 | $0.48 | $0.40 | $1.20 | **$2.10** ($2.080) |
| Sonnet 5.5 · high | 50 | $0.30 | $0.25 | $0.75 | **$1.30** ($1.300) |
| Haiku 5.5 | 64 | $0.04 | $0.02 | $0.05 | **$0.10** ($0.1024) |

Haiku's figure holds only while every request stays under 100K tokens. At 100K cached plus 2K new per step, every
request crosses the line and the same 64 steps cost about **$0.64**. The tables below use the rounded figures; the
code keeps full precision until display. Sonnet · medium and Opus · low are candidates too but have no assumed
profile here, so they are left out of the example.

### 10.3 The build phase, expected cost under each policy

Assumed acceptance for "agreed mock attached, checkable, one wide area": Haiku 0.35, Sonnet 0.75, Opus 0.85, Fable 0.90.

**Policy A, nothing automatic:** `E = C + (1 − p) × U`.

| | U = $5 | U = $10 (default) | U = $20 |
| --- | --- | --- | --- |
| Fable | 4.10 | 4.60 | 5.60 |
| Opus | 2.85 | **3.60** | **5.10** |
| Sonnet | **2.55** | 3.80 | 6.30 |
| Haiku | 3.35 | 6.60 | 13.10 |
| **Pick** | **Sonnet** | **Opus** | **Opus** |

Crossovers: Haiku → Sonnet at U = $3, Sonnet → Opus at **$8**, Opus → Fable at $30.

**Policy A′, checks catch 80% (`d = 0.8`) and a fix turn in the same chat costs half an attempt (`R = 0.5 × C`); a
caught failure costs the person a quarter of U (`Uc = U / 4`):**

| | U = $5 | U = $10 (default) | U = $20 |
| --- | --- | --- | --- |
| Fable | 3.94 | 4.14 | 4.54 |
| Opus | 2.53 | 2.83 | 3.43 |
| Sonnet | 1.93 | **2.43** | 3.43 (tie) |
| Haiku | **1.43** | 2.73 | 5.33 |
| **Pick** | **Haiku** | **Sonnet** | Sonnet / Opus tie |

Crossovers: Haiku → Sonnet at about U = $8, Sonnet → Opus at about $20.

Those are the picks **before** the quality constraint. With fix turns succeeding 80% of the time (`f = 0.8`), eventual
acceptance is about 0.95 for Opus, 0.91 for Sonnet and 0.77 for Haiku. With a 5-point budget, Haiku is removed (18
points below Opus) and Sonnet stays (about 4 below), so at U = $5 the pick is **Sonnet**, not Haiku. Quality first, then
money.

**The lesson for learning:** the same task flips from Opus to Sonnet when failures are caught and fixed in the same
chat. Checkability isn't a detail; it is most of the decision. That is why version 1 measures `d` and the recovery
spend instead of assuming them.

(The earlier draft's tables under policy B, the assumed climb, gave Haiku at $5 and Sonnet at $10 and $20: 1.84 / 2.64
/ 4.25 for Haiku, 2.10 / 2.39 / 2.97 for Sonnet, 2.74 / 2.95 / 3.37 for Opus, 4.10 / 4.60 / 5.60 for Fable. Astra
recomputed and confirmed them; they are kept only as the illustration of a policy nobody runs.)

### 10.4 The mock phase, where failures aren't caught

Assumed per attempt (output-heavy): Haiku $0.15, Sonnet $1.60, Opus $2.60, Fable $4.60. Acceptance: Haiku 0.10, Sonnet
0.45, Opus 0.70, Fable 0.80. Checks catch almost nothing (`d = 0.1`), so policies A and A′ barely differ.

| Policy A | U = $5 | U = $10 (default) | U = $20 |
| --- | --- | --- | --- |
| Fable | 5.60 | 6.60 | 8.60 (tie) |
| Opus | **4.10** | **5.60** | **8.60** (tie) |
| Sonnet | 4.35 | 7.10 | 12.60 |
| Haiku | 4.65 | 9.15 | 18.15 |
| **Pick** | **Opus** | **Opus** | Opus / Fable tie |

At U = $20 Opus and Fable cost the same in expectation, so the 10% speed rule decides, and Fable is only eligible if the
person allows it as a start. When failures go uncaught, cheap options lose, and the higher U is, the closer the top
rung gets.

### 10.5 What the decision record looks like

This one is the build phase under policy A′ at U = $10, where the router picks Sonnet and the person, untouched,
started on their default, Opus.

```json
{
  "id": "rd_01J…",
  "at": "2026-12-07T10:42:00Z",
  "mode": "shadow",
  "eligible": true,
  "workspaceId": "ws_…",
  "sessionId": "s_…",
  "firstTurnId": null,
  "revision": "d7c72077",
  "signals": {
    "verb": "build", "concrete": 3, "attachments": { "count": 1, "kinds": ["html"], "declaredDesign": true },
    "areaSize": 83, "guards": ["design-system", "typecheck"], "risk": [], "riskUnknown": false, "contextSize": 58000
  },
  "provenance": { "origin": "dialog", "templateId": null },
  "class": "build/specified/checkable",
  "settings": { "policy": "A-prime", "U": 10, "Uc": 2.5, "fixSuccess": 0.8, "budgetM": 5, "floors": ["mocks>=opus", "risk>=opus"], "allowFable": false, "speedTolerance": 0.1 },
  "candidates": [
    { "option": "claude-sonnet-5-5/high", "p": [0.62, 0.75, 0.86], "q": [0.84, 0.91, 0.96], "C": 1.30, "d": [0.6, 0.8, 0.9], "E": 2.43, "eligible": true },
    { "option": "claude-opus-5-5/medium", "p": [0.74, 0.85, 0.93], "q": [0.90, 0.95, 0.98], "C": 2.10, "E": 2.83, "eligible": true, "comparator": true },
    { "option": "claude-haiku-5-5/medium", "p": [0.2, 0.35, 0.5], "q": [0.62, 0.77, 0.88], "C": 0.10, "E": 2.73, "eligible": false, "removedBy": "budget" }
  ],
  "pick": "claude-sonnet-5-5/high",
  "personPick": { "option": "claude-opus-5-5/medium", "intent": "default-untouched" },
  "executed": "claude-opus-5-5/medium",
  "reason": { "codes": ["declared-design", "checks-cover-area"], "pickE": 2.43, "comparatorE": 2.83 },
  "confidence": "low",
  "priceTable": "2026-12-07",
  "priors": 2,
  "scorer": "1.0.0"
}
```

The reason is stored as codes and numbers and rendered in the person's locale when shown; no English sentence is
stored. `firstTurnId` is filled when the first real message is sent, which ties the decision to the chat's spend.

## 11. Where it lives in Foreman

### 11.1 Modules

| Part | Path | Does |
| --- | --- | --- |
| Pool and prices | `src/shared/router/pool.ts`, `prices.ts` | The options, their ladder order, and the dated price table |
| Scorer | `src/shared/router/decide.ts`, `cost.ts` | Section 9. Pure, no I/O, tested without Electron |
| Classes and priors | `src/shared/router/classes.ts`, `priors.ts` | Signals → class; the written-down starting guesses; blending with data |
| Reasons | `src/shared/router/reasons.ts` | Reason codes → text through `src/shared/i18n` |
| Outcomes | `src/shared/router/outcomes.ts` | Events → acceptance, spend, time, unknowns; pure |
| Report | `src/shared/router/report.ts` | Coverage, agreement, disagreement, spend and outcomes with ranges; estimates marked as estimates |
| Service | `src/main/router.ts` | Collects free signals at the start revision, calls `decide`, writes decisions and events, captures check runs |
| Storage | `src/main/db.ts` (new migration) | `router_decisions`, `router_events` |
| Settings | the typed `Settings` and its defaults in `src/main/store.ts`; a Settings → Router page registered in `src/shared/settingsRegistry.ts` for navigation and search | `router.mode`, `router.policy`, `router.u`, `router.floors`, `router.budgetM`, `router.allowFable`, `router.speedTolerance` |
| UI | `WorkspaceModelSelect` in `NewWorkspaceDialog.tsx`; `components/settings/UsagePage.tsx`; the Settings page | Suggest line, Auto entry, report, settings |

The service is composed in `src/main/core.ts` like the other services; anything that would call a model is injected,
so tests never call a real one.

### 11.2 Where the decision plugs in

`chooseStartLoadout(explicit, template)` in `src/shared/startModel.ts` orders an explicit choice, then a template's
start model, then the default. The catch: the New workspace dialog sends its `loadout` whenever there is no template
model, even when the person never touched the picker (`sendLoadout` in `NewWorkspaceDialog.tsx`), so main can't tell an
untouched default from a real choice.

So the request carries **intent**, and main resolves it once, against the final request, keeping the agent and account:

| Intent | Meaning | Precedence |
| --- | --- | --- |
| `explicit` | The person chose a model in the picker | 1: always wins |
| `auto-explicit` | The person chose **Auto** in the picker | 1: asks the router, and wins over a template |
| `accepted-suggestion` | The person took the Suggest line | 1: as explicit, linked to its decision |
| `template` | A template's start model | 2: outranks implicit Auto |
| `default-untouched` | Nothing was chosen | 3: the router in Auto mode; otherwise the default |

The returned `source` gains `'router'`. A preview decision shown in the dialog is reused only while its inputs (prompt,
attachments, repository, revision, account) are unchanged; otherwise main decides again at start.

**Order with the prompt writer:** the router decides on the person's words before Write a full prompt runs, and the
writer then writes for the routed model and account.

### 11.3 API

Version 1 adds **no new renderer method**: the decision is made in main inside `createWorkspace` (and a new chat's first
send), from the request plus its intent, and shadow decisions are never shown at start. The Shadow report is a section
of the existing `usageReport`, which is a read; it carries no prompt text, no file names and no free text, only codes,
counts and numbers.

When Suggest arrives, a preview method (`routePreview`) is added the way every method is (`API_METHODS`,
`METHOD_SCOPES`, which also drives the preload, and the renderer caller). Without a probe it reads only the repository,
so it is `read`-scoped. If the probe ever comes back, the preview sends the person's words to a model and becomes
`admin`, like `writePrompt`, respecting privacy mode and the chosen account.

### 11.4 Storage

A new migration appended to `SCHEMA` in `src/main/db.ts` (never editing a shipped one):

```sql
CREATE TABLE router_decisions (id TEXT PRIMARY KEY, workspace_id TEXT, session_id TEXT, first_turn_id TEXT,
  at TEXT NOT NULL, closed_at TEXT, json TEXT NOT NULL);
CREATE INDEX router_decisions_workspace ON router_decisions (workspace_id);
CREATE TABLE router_events (id TEXT PRIMARY KEY, decision_id TEXT NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL,
  json TEXT NOT NULL);
CREATE INDEX router_events_decision ON router_events (decision_id);
```

- **A decision is immutable** once written, except for `first_turn_id` and `closed_at`. It holds everything needed to
  replay it: signals, effective settings, candidates with their estimates and the continuation policy, the pick, the
  person's pick and intent, and what actually ran.
- **Events have stable ids from their source** (a check run id, a turn id, a divider id), and writes are
  `INSERT OR IGNORE`, so a repeated delivery can't change a rate. `kind` is one of `check-run`, `model-divider`,
  `restore`, `merged`, `archived`, `grade`, `closed`.
- **Spend and time are read** from the Usage attribution when the decision closes, not copied per turn.
- **Deleting** follows the existing conventions: forgetting a workspace removes its decisions and events with it.
  Decisions older than a year are deleted.

Nothing here is a secret, and no prompt text, file name or free text is stored: only derived signals and codes.

### 11.5 Privacy and cost of the router itself

- Version 1 makes **no model call**: signals are computed on the computer from the request and the worktree.
- If the probe ever returns, it sends the request to Anthropic through the person's chosen Claude account, with the
  same rules as Write a full prompt (`admin`, privacy mode respected). That is a transmission to the provider, separate
  from the optional Langfuse export, which sends only what its own settings allow.
- Any future probe's cost is recorded per decision, including probes for starts that never happened, so the router's
  own spend is never hidden in a saving.

### 11.6 Failure behaviour

Section 9.2 is the one table for every case. In short: a signal that can't be computed is unknown (and counts as risk
for risk floors), and anything else that goes wrong makes the router abstain, leaving the start exactly as it is today.

## 12. Learning from data

### 12.1 Priors

A table in `src/shared/router/priors.ts`, versioned, one row per class and option: acceptance, token profile, `d`.
Written down from the reasoning in section 10, not fitted. Every decision records the prior version, so a later change
doesn't rewrite the past. Priors are fitted only on the fitting half of the task cards (section 12.3).

### 12.2 Blending priors with data

**Few classes.** Version 1 has four classes, not a grid: `mocks or looks`, `build with checks`, `build without checks`,
`other`. Six phases × three ambiguity levels × two checkability states × three scopes would be 108 classes and 648
class-option cells before repositories and versions, far beyond one person's data.

**Acceptance per class and option** starts from the prior worth 10 decisions and keeps its uncertainty:

```
a = accepted + 10 × p_prior        b = rejected + 10 × (1 − p_prior)        p ~ Beta(a, b)
```

Only decisions with a known outcome count; unknowns are reported, never treated as either. The count that matters is
**per option**: five closed decisions in a class that all ran on Opus say nothing about Sonnet.

**Costs are never stored in dollars.** Each class and option keeps a **token profile** (requests, tokens by kind, models
that answered), and cost is computed from it with the current price table. A price change then costs nothing to
absorb (section 12.6). The spread of spend is kept as well as its mean.

**Time.** Each observation's weight halves every 90 days (`w = 0.5 ^ (age / 90 days)`), continuously, so old data fades
instead of keeping half weight forever.

**Repositories.** A class pools all repositories, and a repository's own data is mixed in gradually, in proportion to
how many closed decisions it has (full weight at 20), so there's no jump when it crosses a threshold.

Until the paired evaluation has run, all of this is **descriptive**: it fills the report and the scorer's estimates in
Shadow, and nothing acts on it.

### 12.3 The calibration set (task cards)

The only way to see the counterfactual at a price one person can pay:

1. **Cards.** Real past tasks in this repository, each with its starting commit and a pass condition: checks, plus, for
   work judged by looks, a short rubric. Aim for 40 distinct tasks over time, not 10 repeated many times: ten tasks
   run twelve times are still ten tasks.
2. **Split by task**, not by run: a fitting half that sets the priors, an evaluation half that only judges (4.3).
3. **Runs** through Compare (`src/main/compare.ts`), which already starts sibling workspaces from a checkpoint with other
   models. At least two runs per option per card, for the pair first (Sonnet 5.5 · high, Opus 5.5 · medium).
4. **Grading.** Every run that is judged by looks is graded by the person, where practical without knowing which model
   made it; a rubric written once still needs a grade per result.
5. **Uncertainty by task:** results are summarised per task first, so a few easy cards can't dominate.

At the assumed costs, 20 cards × 2 options × 2 runs is about 20 × 2 × ($1.30 + $2.10) ≈ **$136 at API prices**, plus the
person's grading time. It runs only when the person starts it, with the estimate shown first. It is a script
(`scripts/router-calibrate.mjs`) driving Compare, not a feature in the app.

### 12.4 Consented random assignment (optional, off by default)

In Suggest, the person can agree once in Settings to let the router choose between two eligible options at random on a
small share of starts (at most 1 in 10), never below a floor and never in Auto. Each such decision logs the assignment,
its probability, whether the person accepted or overrode it, and the outcome. This is the only way everyday work can
add evidence about the option that wasn't chosen; it is optional because it asks the person to accept a coin flip.

### 12.5 Proving it beats random

On the **same evaluation tasks**: compare net spend at matched acceptance for the router, for always Opus 5.5 · medium,
for always Sonnet 5.5 · high, for the person's own default, and for random mixes of the pair. "Beating random" means
the router's point sits below the line joining always Sonnet and always Opus on a chart of spend against rejection
rate: for the same rejection rate it costs less than mixing the two at random. Suggests and Auto runs alone can't draw
this chart, because "always Opus" never ran on those tasks.

### 12.6 When a new model arrives

`ModelCatalogService` (`src/main/models.ts`) asks each agent which models it offers and refreshes that list in the
background. It is keyed by agent, keeps the previous list if a refresh fails, and has a built-in fallback, so a model in
the list is not proof the chosen account can use it now. The router therefore checks eligibility for the actual
account at decision time (section 9.1, step 2).

| Case | Example | What the router does |
| --- | --- | --- |
| Price change only | Opus 5.5 came in cheaper than Opus 5 | Update the dated price table; estimates follow, because costs come from token profiles |
| Next version in a known line | Sonnet 5.5 → Sonnet 5.6 | A weak prior from the predecessor, then probation |
| A new line | Something between Sonnet and Opus | No inherited estimate; probation from the most pessimistic prior in the pool |
| Retired | Sonnet 5.5 leaves the catalogue | Leaves the pool; its decisions stay as history. If it was in the evaluated pair, Suggest and Auto pause until the pair is evaluated again |
| No price yet | In the picker, not in the price table | Not in the pool: no price, no cost. A person can still pick it by hand, and those runs are recorded |

Rules:

1. **Identity is stored as resolved**: provider, model id, version and effort as they actually ran, with the alias the
   person picked (`claude-sonnet-5-5` from "Sonnet"). The prompt writer's matching (`promptTargetFor`, a substring of
   the profile name with a family fallback) doesn't read versions, so the router keeps its own small, tested parser for
   line and version.
2. **A predecessor gives a weak prior only**, worth 3 decisions, with its token profile marked unsure. A new version can
   change the tokenizer (the Opus 4.7 tokenizer used up to 1.35× the tokens of earlier ones), the default effort (Opus
   5.5 defaults to medium where Opus 5 defaulted to high) and what each effort spends (Sonnet 5.5 recalibrated them).
   That is why every option names its effort.
3. **A lower price is not a better model.** A new line is placed on the ladder by price for display only; its prior is
   the pool's most pessimistic, so it can't win on price before it has results.
4. **Probation ends on evidence, not a count of starts:** the new option joins the paired evaluation (4.3), on the
   evaluation cards, and must meet the same rule against the comparator. Until then Shadow scores it, Suggest may show
   it marked "new" and unsure, and Auto never picks it.

What the person sees, in Settings → Router and on the Usage page: "Sonnet 5.6 is new. The router won't pick it until
it has been tried on your task cards (about $40). You can still choose it yourself."

## 13. How a person uses it

All UI is composed from the design system (`docs/design-system.md`), with every word through `src/shared/i18n`, numbers
in the active locale, and reasons rendered from codes. If a part needs a component that isn't in `ui/index.ts` on
`main`, the build stops and asks for it first, as `AGENTS.md` says.

| Where | What the person sees | What they can do |
| --- | --- | --- |
| **Settings → Router** | Mode; quality budget M; floors; "What is one failure worth to you?" (U), optional; allow Fable as a start; speed tolerance; consented random assignment | Change any of them |
| **Usage page** (Shadow and up) | Coverage; agreement and disagreement; the person's own picks' spend and acceptance with ranges; any saving clearly marked as an estimate; open and unknown outcomes | Open the decisions behind each number |
| **A finished chat, sometimes** | "Was this right first time?" Yes / No / Skip, on 1 in 5 finished chats at most once a day | Answer or skip |
| **New workspace** (Suggest, later) | Under the model in `WorkspaceModelSelect`: "Suggested: Sonnet 5.5 · high. The agreed design is attached and checks cover this area. Expected about $2.43 for the whole task, against $2.83 on Opus." | Use it, or ignore it |
| **New workspace** (Auto, later) | **Auto → Sonnet 5.5 · high** with the same reason, or "Auto couldn't choose" | Pick any other model; that is recorded as an override |
| **CLI, later** | `foreman router explain <workspace>` prints the decision record | |

## 14. The build, in pull requests

Version 1 is the first three; each later step starts only when the one before has shown it is worth it.

| # | Pull request | Contains | Starts working |
| --- | --- | --- | --- |
| 1 | **Shadow, opt-in** | Settings (Off by default, Shadow); the pure scorer with the pool, prices, four classes and priors; the migration; decisions on eligible starts with intent and frozen free signals; outcome events with ids (model dividers, restores, merge, archive); check runs captured when they happen; spend from Usage attribution; the observation window | Shadow logs |
| 2 | **Shadow report and grades** | The router section of `usageReport` and the Usage page card (coverage, agreement, spend and acceptance with ranges); the one-click "right first time?" | Shadow is readable |
| 3 | **Task cards and paired evaluation** | `scripts/router-calibrate.mjs` driving Compare; card format; fitting and evaluation halves; the promotion rule | The first real answer: does Sonnet · high hold up against Opus · medium for this person? |
| 4 | **Suggest** | `routePreview` (`read`), the line in `WorkspaceModelSelect`, accepted suggestions as intent | Suggest |
| 5 | **Auto** | `auto-explicit` and `default-untouched` intents, the Auto entry, abstaining, the alarm | Auto |
| 6 | **More options** | Haiku and Fable in the evaluated set, Sonnet · medium and Opus · low, per-repository mixing | Wider routing |
| 7 | **Probe (only if it earns it)** | A cancellable, usage-returning one-shot path; `admin` scope; privacy mode | Better signals |

Later, outside this guide: flow steps and employee runs as starts; a Codex pool; consented random assignment; feeding
outcomes back into the prompt writer's ladder.

## 15. Tests

- **Pure parts** (`src/shared/router/`): every formula against hand-worked numbers, including section 10's tables at
  full precision; the per-request Haiku 100K rule with cached tokens counted; floors always win; unknown risk counts as
  risk; every row of section 9.2.
- **Intent and precedence:** an untouched default is not explicit; explicit and `auto-explicit` win; a template beats
  implicit Auto; a preview is reused only while its inputs match.
- **Outcomes:** `costUsd` totals turned into per-turn spend without double counting (several results in one turn, forks,
  imports); duplicate events ignored; the window, late outcomes and censoring; a model divider read from the existing
  notice, including coalesced changes; check runs tied to the right chat or marked shared.
- **Service:** a temporary database through `tests/helpers.ts`; injected clock; no real model call; no read of a cloud
  worktree.
- **Migration:** upgrade from the current schema and a new install, as `db.ts` requires.
- **UI:** accessible names, keyboard paths, every locale's keys, reasons rendered from codes.

## 16. Risks and open questions

- **Undecided: the quality settings.** M, the floors, and whether U is used at all (section 5.3).
- **Undecided: the default policy.** Policy A is the honest default today; A′ applies where checks run and fixes happen
  in the same chat. The sidebar build flips between them (10.3).
- **Undecided: the default U,** if any. $10 (ten minutes at $60 an hour) is a guess.
- **Subscription limits per model** aren't modelled. The router compares by equivalent API price, which approximates
  but doesn't measure headroom.
- **Grading load.** The paired evaluation and the one-click grades need the person's time; without them the router has
  only proxies.
- **Thin, noisy data.** One person, selection by habit, few tasks. Hence few classes, ranges on every number, paired
  evaluation and abstaining.
- **The prompt writer.** Its staged prompts put subagents on other models, which changes spend and outcome. Decisions
  record whether the writer was used, and whole-task spend includes the subagents.
- **Flows.** `docs/decisions.md`, "A flow branches on a fact's kind, never on an agent's words" (2026-11-06), already lets
  a flow step run on a smaller model because routing isn't the step's job. Flow steps as starts should keep that.

## 17. Diagrams

Seven diagrams were drawn for this design with Archify, kept outside the repository with the mocks. **Those after the
first were drawn before the review** and still show the probe, the assumed climb or the old build order where marked.

| Diagram | Shows | After the review |
| --- | --- | --- |
| Architecture | The router's parts in Foreman | Still right, except the Haiku probe is now "later" |
| Decision sequence | One New workspace start in Suggest | Outdated: shows the probe and the expected costs from the assumed climb |
| Modes lifecycle | Off → Shadow → Suggest → Auto | Mostly right; the gate is now the paired evaluation |
| Learning data flow | Events → outcomes → estimates → scorer | Mostly right; add check runs captured when they happen, and the grades |
| Scoring workflow | Section 9's steps | Outdated: the probe fallback and the climb formula |
| Build order | The pull requests | Outdated: the order is now section 14's |
| Sidebar phases | One route per sidebar phase | Outdated: the build pick now depends on the policy |

## 18. Sources

- Philip Kiely, "Inference Engineering for Coding Agents", AI Engineer Code Summit, 10 Nov 2026,
  https://youtu.be/u-Gy1PQ4dYw. Results and noise figures from the slides at 7:10-13:00.
- Anthropic pricing, https://platform.claude.com/docs/en/about-claude/pricing, read 7 Dec 2026 (Fable 5.2, Opus 5.5,
  Sonnet 5.5, Haiku 5.5, the Haiku 100K rule).
- `docs/prompt-writer.md`: roles, the ladder and the climb. `docs/telemetry.md`: the Claude transcript mirror.
- `docs/decisions.md`, 2026-11-06: a flow branches on a fact's kind.
- Code: `src/shared/startModel.ts`, `src/shared/agents.ts` (`Loadout`), `src/main/agents/types.ts` (`OneShotOptions`),
  `src/main/agents/claude/index.ts` (the `result` item, `oneShot`), `src/shared/usageReport.ts` (`collectTurns`),
  `src/main/sessions.ts` (`markModelChange`), `src/shared/switchAgent.ts` (dividers), `src/main/checks.ts`,
  `src/main/prWatch.ts`, `src/main/compare.ts`, `src/shared/autoFix.ts`, `src/main/models.ts`,
  `src/shared/promptWriter.ts` (`promptTargetFor`), `src/shared/api.ts` (`METHOD_SCOPES`),
  `src/renderer/src/components/NewWorkspaceDialog.tsx` (`WorkspaceModelSelect`, `sendLoadout`).

## 19. Review log

GPT-6.2 Astra reviewed the guide on 7 Dec 2026 (read-only, high effort, checking claims against the code). Its verdict:
approve a local, observation-only Shadow pilot; hold Auto. Each finding, with the verdict given here and why. Code
claims were checked before accepting them.

| # | Finding | Verdict | Why, and what changed |
| --- | --- | --- | --- |
| 1 | The scorer priced a climb nobody owns | **Accepted** | True: only staged-prompt slices climb. Section 8.3 now names three policies; v1 uses A |
| 2 | No observable definition of success | **Accepted** | Acceptance, unknown, and a graded sample defined (5.4, 7.2); `d` is a range |
| 3 | Shadow's exit made a causal claim from the person's choices | **Accepted, scaled to one person** | Shadow now proves only that logging works; promotion needs paired cards through Compare; random assignment is opt-in (4.3, 12.4) |
| 4 | The redo budget had three definitions | **Accepted** | One definition (5.3); the alarm is separate from the budget (4.4) |
| 5 | `costUsd` is a running total; tokens aren't on Claude's result | **Accepted, verified** | `costUsd: message.total_cost_usd`; spend now from Usage attribution and the mirror (7.1) |
| 6 | The paid probe crosses a privacy and scope boundary | **Accepted, verified** | `writePrompt` is `admin`; the probe moved out of v1 and comes back `admin` (6.2, 11.3, 11.5) |
| 7 | `chooseStartLoadout` can't see an untouched default | **Accepted, verified** | The dialog sends `loadout` whenever no template model is set; requests now carry intent (11.2) |
| 8 | U doesn't enforce quality; double counting | **Accepted** | Quality constraint first, U optional (5.2); the correction-turn term dropped (8.3) |
| 9 | Break-even used the wrong denominator; success after a failure differs | **Accepted** | 8.5 rewritten; conditional success in policy B |
| 10 | The attempt formula was too simple; Haiku 100K is per request | **Accepted, verified** | Pricing page confirms the rule and Haiku's $0.01 / $0.05 cache reads; per-request pricing (8.1, 8.2); $0.64 above 100K (10.2) |
| 11 | Tables need full precision; Fable inside the tie-break; missing efforts | **Accepted** | Exact figures shown; ties and omissions stated (10.2-10.4) |
| 12 | Checks, merges and archives belong to the workspace | **Accepted, verified** | Check results are replaced by name per workspace; runs are now captured when they happen; a fixed window (7.2) |
| 13 | A model change already leaves a chat item | **Accepted, verified; I was wrong** | `markModelChange` leaves a `divider.kind === 'model'` notice; 7.1 uses it |
| 14 | Signals leak the person's choice or later facts | **Accepted** | Provenance kept out of the scorer; frozen at decision time and revision; `.html` is not a declared design (6.2) |
| 15 | Floors and failures need one decision table | **Accepted** | Section 9.2; unknown risk counts as risk; abstain |
| 16 | Too many buckets for the data | **Accepted** | Four classes; per-option counts; continuous decay; gradual repository mixing (12.2) |
| 17 | Calibration fits and evaluates on too little | **Accepted** | Split by task, Compare, grading per result, 40 cards over time (12.3, 12.5) |
| 18 | Discovery, identity and probation are different problems | **Accepted, verified** | `promptTargetFor` matches substrings, no versions; identity stored as resolved; probation ends on evaluation (12.6) |
| 19 | The probe can't report its cost or be cancelled | **Accepted, verified** | `oneShot` returns `Promise<string>`; probe out of v1 (6.2) |
| 20 | Routing and prompt writing depend on order | **Accepted** | The router decides first, on the person's words (1, 11.2) |
| 21 | The report mixed four quantities | **Accepted** | The reason shows expected whole-task spend; quantities kept apart (5.2, 9.1) |
| 22 | Records couldn't replay or deduplicate | **Accepted** | Immutable decisions with settings and policy; event ids, idempotent writes, deletion (11.4); settings wired through `Settings` and `Store` (11.1) |
| 23 | The build order activated behaviour before safeguards; too big a first step | **Partly accepted** | v1 is opt-in Shadow (14). Kept: the scorer logs all four models, because the person asked for the whole family and logging is free; evaluation starts with one pair |
| 24 | UI pointers, stored English, absolute diagram paths | **Accepted in part** | `WorkspaceModelSelect`, `UsagePage`, reason codes (11.1, 10.5). The diagrams stay outside the repository on purpose: mocks and drawings are kept out of `main` (`scripts/check-push.mjs`) |

What Astra said to keep: one choice at the start of eligible work with the person's choice first; model **and** effort
as the unit; Shadow before Suggest before Auto; whole-task economics with dated prices; a pure scorer with injected model
calls, append-only migrations and the existing UI and i18n rules; paired real tasks with repeat runs.

## 20. Auto, and what it asks of the prompt writer

Added 7 Dec 2026, after the review. **This section changes the direction of sections 4, 8.3 and 14 where they
disagree;** everything else (intent and precedence in 11.2, records in 11.4, outcomes in 7, floors, prices) still holds.
The mock of Auto is kept outside the repository with the other mocks.

### 20.1 Why Shadow isn't the first step any more

The person's history is almost all Opus, so Shadow would watch one option and learn nothing about the others. The
comparison it was meant to supply exists in public instead: SWE-bench publishes results **per task** for Haiku 4.5,
Sonnet 4.5 and Opus 4.5 (all at high effort), run with the same agent (mini-SWE-agent 2.0.0, 17 Feb 2026) on the same
500 tasks of SWE-bench Verified, with each task's cost and number of calls (`swe-bench/experiments`,
`evaluation/verified/20260217_mini-v2.0.0_claude-4-5-*`). That is a paired comparison, for free.

Repriced to today's 5.5 prices, assuming the 5.5 models use the same tokens (Haiku × 0.1, Sonnet × 2/3, Opus × 0.8):

| Policy | Solved | Cost per task |
| --- | --- | --- |
| Always Opus | 76.8% | $0.603 |
| Always Sonnet | 71.4% | $0.439 |
| Always Haiku | 66.6% | $0.033 |
| **Haiku, then Opus when the tests fail** | **79.0%** | **$0.311** |
| Sonnet, then Opus when the tests fail | 79.0% | $0.689 |
| Hindsight: the cheapest model that solves each task | 80.6% | $0.280 |

What it says:

- **Haiku first, Opus when the tests fail, solves more than Opus alone for about half the money,** when every miss is
  caught (SWE-bench's hidden tests catch all of them). This is the talk's two-model router: a cheap model and a frontier
  one.
- **Sonnet is squeezed out.** It costs 73% of Opus per task, because Opus needs fewer calls (33 against 48), yet solves
  fewer. Of the tasks Sonnet failed, Opus solved 26.6%; of the tasks Haiku failed, Opus solved 37.1% and Sonnet only
  22.2%.
- **Without a check, Opus wins** once a miss is worth more than about $5.60 to the person (policy A, section 8.5); Sonnet
  beats Opus only below about $3.

The limits, stated wherever these numbers are shown: Python bug fixes, not Foreman's TypeScript and UI work; the 4.5
models, not 5.5; Haiku 5.5's price rises 5× on requests above 100K tokens, so $0.033 is a floor; Foreman's checks catch
fewer misses than hidden tests. The person's own results, recorded from the first Auto chat, show whether it holds.
Running the same comparison on the 5.5 models (about 100 tasks × Haiku and Opus, roughly $65, plus Docker to grade) was
considered and **skipped**: the rules rely on the public data, and the person's own results (20.4, pull request 6) say
whether they hold.

### 20.2 Auto, as the person sees it

- **Two ways in, and in both Foreman decides; the person is never asked to choose:**
  - **Your own prompt with Auto:** Auto does whatever it has to. It picks the model and effort from your words and the
    repository's checks, sends your words unchanged with the repository's check commands attached as context, runs
    the work, and hands it to Opus once if the checks fail after Haiku. No questions, no extra call.
  - **Write a full prompt with Auto:** the prompt writer decides. It asks its questions if it needs to, reports the
    facts, picks the model by Auto's rules, and has Opus write the prompt for that model (20.3, item 3).
- **Auto is an entry in the model picker,** at the top of Claude Code's models: "Haiku for checked work, Opus otherwise.
  Opus takes over if checks fail." It can be the default for new chats.
- **It decides once per chat, at the first message,** from the person's words, the repository's checks and the facts
  the prompt writer reports (20.3). No extra model call. Same request, same repository, same pick.
- **The rule:** checks cover what the request names, and no floor applies → **Haiku 5.5 · Medium**. Anything else
  (judged by looks, risky, unsure, no checks) → **Opus 5.5 · Medium**. Sonnet is not used by Auto; it stays in the
  picker.
- **One automatic move, owned and specified** (this is policy B for one rung, with what the review asked for):
  - *trigger:* the repository's checks run after Haiku's turn and fail;
  - *hand-off:* Foreman restores the chat to its starting checkpoint, keeps Haiku's attempt as a checkpoint, changes the
    chat to Opus 5.5 · Medium and sends the original request with a short note of what failed;
  - *stop:* once per chat; if Opus fails too, it stays with Opus and the person;
  - *attribution:* the same chat and the same decision, so the spend of both attempts is one task's.
- **The chat then stays on its model** for every follow-up. A chat on Auto never changes model on its own except for
  that one move; a new chat gets its own decision.
- **Auto doesn't break a task down.** Splitting work into slices on faster models is the prompt writer's staged prompt;
  Auto picks the lead it runs under.
- **The person always wins:** picking any model takes Auto out of that chat, recorded as an override.

### 20.3 What changes in the prompt writer

Ranked by payoff. 1, 2 and 5 are proposed outright; 3 and 4 change established choices and wait for a decision or for
data.

1. **The writer is told the repository's checks.** Today nothing about the repository is sent
   (`docs/prompt-writer.md`, "How it works"). Add the names and commands of the repository's checks (the structured
   `checks` repository setting) to what is sent: metadata only, no code. The rules then say: "Done when" names the
   checks that cover the change and that they pass; if none covers it, say what would, and report that the work is
   judged by looks. A request that comes out checkable can start on Haiku, so every one the writer converts is money
   saved. This sends check names to the provider, inside a call that is already `admin` and already respects privacy
   mode.
2. **The writer reports the facts Auto needs.** The answer goes to version 4 and adds one field, checked in
   `parsePromptWriterAnswer` and in Codex's schema:

   ```json
   "routing": { "checks": ["typecheck", "test: usageReport"], "judgedBy": "tests", "scope": "one-area", "risk": [] }
   ```

   `judgedBy` is `tests`, `looks` or `opinion`; `scope` is `one-file`, `one-area` or `cross-cutting`; `risk` uses the
   floor names. No model names, so the writer's output can't carry the person's usual choice into the decision. Auto
   treats these as declared facts; without the writer it uses its free signals alone.
3. **The order of calls (decided 7 Dec 2026: the writer decides).** When the person asks for a written prompt, the
   writer owns the whole choice, with no question to the person: its first call returns its questions (if any) and the
   routing facts; the model is picked from those facts by the same rules and floors as Auto (code, not the model's
   say-so, so a floor can't be talked past); and the prompt is then written **by Opus 5.5, in the picked model's
   profile**, so a Haiku-led task still gets a prompt written by the strong model. This replaces "the target writes
   for itself" in `docs/prompt-writer.md` when Auto is selected; with a named model, nothing changes. The draft shows
   the pick and its reason above the prompt, and the chat starts on it. When the writer would have drafted at once with
   no questions, this is one extra call, a few cents and a few seconds.
4. **The role ladder (Undecided, wait for the 5.5 run).** From 20.1: slices that need judgement on **Opus · low or
   medium** instead of Sonnet, and the climb from **Haiku straight to Opus**, skipping Sonnet. Explore on Haiku, plan
   and verify on Opus are unchanged.
5. **An eval in money.** Today's 24 evals check the prompt's form. Add one that runs the same SWE-bench tasks on Haiku
   twice, with the raw issue and with the writer's prompt, through mini-SWE-agent: 50 tasks × 2 × about $0.03, a few
   dollars plus Docker. Every point the writer adds to Haiku's 66.6% is a task that doesn't need Opus; the difference,
   priced, is what the writer is worth, set against what its own call costs.

### 20.4 The build, revised

| # | Pull request | Contains |
| --- | --- | --- |
| 1 | ~~5.5 comparison~~ | **Skipped, 7 Dec 2026.** The rules rely on the public 4.5 results (20.1). A run on the 5.5 models would only confirm them, for about $64 and a lot of disk; it can be added later if the person's own results (pull request 6) disagree |
| 2 | **Auto** | The picker entry, intents (11.2), the decision at the first message from free signals and floors, records and outcomes (7, 11.4), Settings |
| 3 | **Opus takes over** | The one owned move in 20.2: trigger, hand-off, stop, attribution |
| 4 | **Prompt writer: checks and facts** | 20.3 items 1 and 2; the order of calls once item 3 is decided |
| 5 | **Prompt writer: ladder and money eval** | 20.3 items 4 and 5, after pull request 1's numbers |
| 6 | **Your results** | The Usage section: Auto's chats, how many Opus took over, spend against all-Opus (marked as an estimate) |

### 20.5 What is built (7 Dec 2026)

The narrow first slice of pull requests 2 and 3 together, because Haiku without the takeover has no safety net (policy A:
Opus wins above about $8 per miss).

- **Where Auto applies:** a new workspace made from the New workspace dialog, on a local workspace, with the Claude agent
  and a plain first message (no attachments, no issue or pull request link). Everything else keeps its model: the
  composer picker, new tabs, flows, schedules, employees, Compare, the CLI, forks and cloud workspaces. (In a cloud
  workspace, or with attachments or a link, an Auto choice still starts, on Opus, and says why.)
- **The choice:** "Auto" is the first entry among Claude Code's models in the dialog's Model select, with a one-line
  explanation under it. It is an explicit choice, so it outranks a template's start model. Picking any other model, or a
  Terminal agent, turns it off. Unavailable when the sign-in doesn't offer Opus. "Write a full prompt" under Auto writes
  for Opus (the writer deciding is 20.3 item 3, not built).
- **The rule** (`src/shared/router/auto.ts`, pure): Haiku 5.5 · medium only for a request that names a mechanical change
  (fix, rename, typo, failing test, lint, …), has no look, planning or risk words, and the repository has checks that
  are all approved to run; otherwise Opus 5.5 · medium, with one reason (not plain, risk, looks, unsure, no checks, checks
  not approved, no Haiku). English words only: another language falls to "unsure", which is Opus.
- **The takeover** (`src/main/autoStart.ts`): after a Haiku chat's first turn completes, the checks run (waiting for a
  run already going); if any fails, the files and chat go back to before the first message, the chat moves to Opus 5.5 ·
  medium, and the original message goes again with the names of the failing checks. Haiku's end state stays saved as
  that turn's end checkpoint. It acts once (saved on the chat as `took-over`), only on a completed first turn, only if
  nothing has been sent or queued since (checked again before the rollback), and only with a checkpoint to roll back to.
  If the checks pass or can't run it does nothing; if the rollback fails it says so and sends nothing.
- **What the chat shows:** one line when Auto chooses (why, in the person's language, all eight locales) and one when it
  takes over.
- **Recorded:** `Session.auto` (`pick`, `reason`, `takeover`), in the chat's own record: no migration.

**Not built:** the Settings page and "Start new chats on Auto", the "your results" report, Auto in the composer or for
new tabs, the prompt writer changes (20.3), and the Auto choice for the "existing worktree" mode's reopen path (a
reopened workspace gets a fresh tab with the message unsent, so nothing decides there).

**Known limits:** the words that mean "mechanical", "looks" and "risk" are a short English list that will need tuning on
real requests. "Checks cover the request" is approximated by "the repository has approved checks": it does not know which
files the checks touch. A takeover re-runs the checks even if "run checks after each turn" already ran them.
