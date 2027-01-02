// Which runs a round is made of. Pure.

export const defaultRound = (now = new Date()) => now.toISOString().slice(0, 7)
/** A frontier model plans and a flash model builds: `partner` is the other half of that pair, the same for every model compared. */
export function planJobs(cards, { model, role, against, partner, only }) {
  if (!model) throw new Error('Which model? Give --model <id>.')
  if (role !== 'frontier' && role !== 'flash') throw new Error('Give --role frontier (it plans and reviews) or --role flash (it builds).')
  const unknown = only?.filter((c) => !cards[c])
  if (unknown?.length) throw new Error(`No card called ${unknown.join(', ')}. There are: ${Object.keys(cards).join(', ')}.`)
  const compared = [...new Set([model, against].filter(Boolean))]
  const other = role === 'frontier' ? 'flash' : 'frontier'
  const wanted = (id) => !only || only.includes(id)
  const job = (card, m, r, repeat = 1) => ({ id: `${card}-${m}-${repeat}`, card, model: m, role: r, repeat })
  const jobs = Object.values(cards).filter((c) => c.id !== 'plan' && c.id !== 'planned-build' && wanted(c.id))
    .flatMap((c) => Array.from({ length: c.repeats }, (_, i) => compared.map((m) => job(c.id, m, role, i + 1))).flat())
  const pairs = compared.map((m) => (role === 'frontier' ? [m, partner] : [partner, m]))
  // A build needs its plan, so asking for one brings the other.
  if (wanted('plan') || wanted('planned-build')) for (const p of new Set(pairs.map(([p]) => p))) jobs.push(job('plan', p, role === 'frontier' ? role : other))
  if (wanted('planned-build')) for (const [planner, builder] of pairs) {
    jobs.push({ id: `planned-build-${planner}--${builder}`, card: 'planned-build', model: builder, role: role === 'flash' ? role : other, repeat: 1, planner, planRun: `plan-${planner}-1` })
  }
  return jobs
}
