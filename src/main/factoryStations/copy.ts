// The Copy station of an adopted repository (docs/research/software-factory-adopt.md §2.1): the base commit that `factory
// adopt` fetched and checked becomes the app's checkout, with no `.git` in the folder. Nothing is read from the source here.
import type { StationRunner } from '../factory'
import type { StationKit } from './kit'

export const copyStation =
  (kit: StationKit): StationRunner =>
  async ({ app }) => {
    const base = app.source?.baseCommit
    if (!base) return { outcome: 'hold', reason: 'This app has no commit to copy.', reopenWhen: 'The repository is adopted again.' }
    await kit.git(app).checkoutAt(base)
    return { outcome: 'pass', note: `Copied ${base.slice(0, 12)} of ${app.source?.base}.` }
  }
