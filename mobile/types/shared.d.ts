// The desktop's src/shared is type-checked here because the app imports its API types (import type only; nothing from it
// is bundled). Two things it uses come from the desktop's build, not from React Native: Vite's ?raw imports and Node's Buffer.
declare module '*.md?raw' {
  const text: string
  export default text
}
type Buffer = Uint8Array
