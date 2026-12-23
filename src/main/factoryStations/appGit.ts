// Git on an app's folder, through a hardened runner (docs/research/software-factory-impl-2.md §4.2). A stub until A3
// replaces this file whole, interface included.
export interface AppGit {
  readonly folder: string
}

export function createAppGit(_folder: string): AppGit {
  throw new Error('App git is not built yet.')
}
