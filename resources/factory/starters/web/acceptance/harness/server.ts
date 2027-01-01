// Shared by the smoke test and the acceptance runs: the built app, served on 127.0.0.1.
// It needs `npm run build` first; the build check comes before any run.
export const PORT = 3100
export const baseURL = `http://127.0.0.1:${PORT}`

export const webServer = {
  command: `npm run start -- --hostname 127.0.0.1 --port ${PORT}`,
  url: baseURL,
  reuseExistingServer: false,
  timeout: 60_000
}
