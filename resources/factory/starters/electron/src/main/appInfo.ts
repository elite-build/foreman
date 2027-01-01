/** What the window shows about the app. Pure, so a unit test can reach it without Electron. */
export interface AppInfo {
  name: string
  version: string
  title: string
}

export function describeApp(name: string, version: string): AppInfo {
  return { name, version, title: `${name} ${version}` }
}
