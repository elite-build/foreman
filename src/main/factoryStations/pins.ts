// The one scripts pin (docs/research/software-factory-impl-2.md §4.4, §4.5): Tests records it in the baseline, and Build and
// Verify compare a candidate's `package.json#scripts` against it.
import { createHash } from 'node:crypto'
import { scriptsPinText } from '../../shared/factoryVerify'

/** sha256 of `package.json#scripts` with sorted keys; `{}` when there is none. */
export const scriptsHash = (packageJson: string | undefined): string => createHash('sha256').update(scriptsPinText(packageJson)).digest('hex')
